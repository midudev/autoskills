import { basename, join } from "node:path";
import { readFileSync, realpathSync } from "node:fs";
import { inspectBundle, readLock, checkDrawer } from "./integrity.ts";
import { loadRegistry, securityCheckForSkillPath } from "./installer.ts";
import { scanInstalledSkills, type InstalledSkill } from "./inventory.ts";
import { recommend, type Intent } from "./recommendations.ts";

const scripts = /\.(?:[cm]?[jt]s|py|rb|sh|bash|ps1|cmd|bat|exe|pl|php|wasm)$/i;
const tokens = (text: string) => Math.ceil(text.length / 4);
export function contextReport(inventory: InstalledSkill[]) {
  const unique = new Map<string, InstalledSkill>();
  for (const item of inventory) {
    if (item.scope !== "project" || item.broken) continue;
    let target: string;
    try {
      target = realpathSync(item.path);
    } catch {
      continue;
    }
    if (!unique.has(target) || !item.linkTarget) unique.set(target, item);
  }
  const entries = [...unique]
    .map(([path, item]) => {
      let instructions = 0;
      try {
        instructions = tokens(
          readFileSync(path.endsWith(".md") ? path : join(path, "SKILL.md"), "utf8"),
        );
      } catch {
        /* inaccessible */
      }
      return {
        name: basename(path).replace(/\.md$/i, ""),
        agent: item.agent,
        description: tokens(item.description),
        instructions,
      };
    })
    .sort((a, b) => b.instructions - a.instructions);
  const names = new Set(entries.map((e) => e.name));
  const overlaps = [
    ["nodejs-backend-patterns", "nodejs-best-practices"],
    ["vue", "vue-best-practices"],
    ["fastapi", "fastapi-python"],
    ["django-patterns", "django-expert"],
    ["prisma-database-setup", "prisma-postgres"],
  ].filter((group) => group.every((id) => names.has(id)));
  const duplicates = [...names].filter((name) => entries.filter((e) => e.name === name).length > 1);
  return {
    entries,
    duplicates,
    overlaps,
    description: entries.reduce((n, e) => n + e.description, 0),
    instructions: entries.reduce((n, e) => n + e.instructions, 0),
  };
}

export function projectReport(
  projectDir: string,
  intent?: Intent,
  inventory = scanInstalledSkills({ projectDir, homeDir: projectDir }).skills,
) {
  const registry = loadRegistry();
  if (!registry) throw new Error("Missing skills registry");
  checkDrawer(projectDir, ".agents");
  const lock = readLock(projectDir);
  const { items, workspaces } = recommend(projectDir, intent);
  const local = inventory.filter((s) => s.scope === "project");
  const context = contextReport(local);
  const broken = local.filter((s) => s.broken).map((s) => s.path);
  const catalog = Object.entries(registry.skills).map(([name, entry]) => {
    const suggestion = items.get(name);
    const record = lock?.skills[name];
    const managed = record?.sourceType === "autoskills-registry";
    const path = join(projectDir, ".agents", "skills", name);
    const copies = local.filter((s) => basename(s.path) === name);
    let bundle: ReturnType<typeof inspectBundle> = null;
    let problem = "";
    try {
      bundle = inspectBundle(path);
    } catch (err) {
      problem = (err as Error).message;
    }
    const status = problem
      ? "modified"
      : record && (!managed || record.source !== entry.source)
        ? "external"
        : !managed
          ? bundle || copies.some((s) => !s.broken)
            ? "external"
            : "available"
          : !bundle
            ? "missing"
            : bundle.hash !== record.computedHash
              ? "modified"
              : record.computedHash !== entry.bundleHash
                ? "update"
                : "current";
    const changedFiles =
      bundle && status !== "current"
        ? [...new Set([...Object.keys(bundle.files), ...entry.files])]
            .filter((file) => bundle?.files[file] !== entry.sha256[file])
            .map((file) => ({
              file,
              change: !bundle?.files[file] ? "added" : !entry.sha256[file] ? "deleted" : "changed",
            }))
        : [];
    const security = securityCheckForSkillPath(entry.skillPath)!;
    const canonical = copies.find((s) => s.drawer === ".agents");
    const allowedTools = canonical?.frontmatter["allowed-tools"];
    const body = bundle?.files["SKILL.md"] ? readFileSync(join(path, "SKILL.md"), "utf8") : "";
    const networkHints = [
      ...new Set(
        [...body.matchAll(/(?:^|[\s`$])(curl|wget|npx|pnpm dlx|bunx|gh api)\s/gm)].map((m) => m[1]),
      ),
    ];
    return {
      name,
      skill: entry.skillPath,
      source: entry.source,
      commit: entry.commitSha,
      status,
      managed,
      problem,
      installed: !!bundle,
      lockedHash: record?.computedHash,
      registryHash: entry.bundleHash,
      localHash: bundle?.hash,
      allowedTools,
      networkHints,
      previousHash: record?.previousHash,
      changedFiles,
      security,
      scripts: entry.files.filter((f) => scripts.test(f)),
      localScripts: Object.keys(bundle?.files ?? {}).filter((f) => scripts.test(f)),
      agents: [...new Set(copies.filter((s) => !s.broken).map((s) => s.agent))],
      sources: suggestion?.sources ?? [],
      workspaces: suggestion?.workspaces ?? [],
      reasons: suggestion?.reasons ?? [],
      tier: suggestion?.tier ?? "catalog",
      essential: suggestion?.essential ?? false,
    };
  });
  const recommended = [...items.keys()].flatMap((name) => catalog.filter((c) => c.name === name));
  const skills = catalog.filter((c) => c.status !== "available");
  const unknown = Object.entries(lock?.skills ?? {})
    .filter(
      ([id, s]) => s.sourceType === "autoskills-registry" && !Object.hasOwn(registry.skills, id),
    )
    .map(([id]) => id);
  const issues = [
    ...broken,
    ...unknown,
    ...skills
      .filter(
        (s) =>
          s.status === "modified" ||
          s.status === "missing" ||
          (s.managed && s.status === "external"),
      )
      .map((s) => s.name + " · " + s.status),
  ];
  const unmatched = skills.filter((s) => s.tier === "catalog").map((s) => s.name);
  const counts = {
    current: skills.filter((s) => s.status === "current").length,
    updates: skills.filter((s) => s.status === "update").length,
    available: recommended.filter((s) => s.status === "available").length,
    issues: issues.length,
    pending: skills.filter((s) => s.security.status === "pending").length,
  };
  const unmanaged = local
    .filter((s) => !s.managed && !catalog.some((c) => basename(s.path) === c.name))
    .map((s) => ({
      name: s.name,
      agent: s.agent,
      scripts: s.files.filter((f) => scripts.test(f)),
    }));
  return {
    catalog,
    recommended,
    skills,
    counts,
    workspaces,
    broken,
    issues,
    unknown,
    unmatched,
    unmanaged,
    context,
  };
}
export type Report = ReturnType<typeof projectReport>;
export type Candidate = Report["catalog"][number];
