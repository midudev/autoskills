import { basename, join } from "node:path";
import { readdirSync } from "node:fs";
import { inspectBundle, lockedBundleHash, readLock, checkDrawer } from "./integrity.ts";
import { loadRegistry, securityCheckForEntry } from "./installer.ts";
import { scanInstalledSkills, type InstalledSkill } from "./inventory.ts";
import { recommend, type Intent } from "./recommendations.ts";
import type { detectProjects } from "./lib.ts";

const scripts = /\.(?:[cm]?[jt]s|py|rb|sh|bash|ps1|cmd|bat|exe|pl|php|wasm)$/i;

function externalCommands(body: string) {
  const found = new Set<string>();
  const pattern = /(?:^|[\s`$])(curl|wget|npx|pnpm dlx|bunx|gh api)\s/gm;
  for (const match of body.matchAll(pattern)) found.add(match[1]);
  return [...found];
}

export function contextReport(inventory: InstalledSkill[]) {
  const unique = new Map<string, InstalledSkill>();
  for (const item of inventory) {
    if (item.scope !== "project" || item.broken) continue;
    if (!unique.has(item.contentId) || !item.linkTarget) unique.set(item.contentId, item);
  }
  const entries = [...unique.values()]
    .map((item) => ({
      name: item.name,
      agent: item.agent,
      ...item.tokens,
    }))
    .sort((a, b) => b.instructions - a.instructions);
  const names = new Map<string, number>();
  for (const entry of entries) names.set(entry.name, (names.get(entry.name) ?? 0) + 1);
  const overlaps = [
    ["nodejs-backend-patterns", "nodejs-best-practices"],
    ["vue", "vue-best-practices"],
    ["fastapi", "fastapi-python"],
    ["django-patterns", "django-expert"],
    ["prisma-database-setup", "prisma-postgres"],
  ].filter((group) => group.every((id) => names.has(id)));
  const duplicates = [...names.keys()].filter((name) => names.get(name)! > 1);
  return {
    entries,
    duplicates,
    overlaps,
    description: entries.reduce((n, e) => n + e.description, 0),
    instructions: entries.reduce((n, e) => n + e.instructions, 0),
  };
}

interface ReportOptions {
  inventory?: InstalledSkill[];
  includeFiles?: boolean;
  projects?: ReturnType<typeof detectProjects>;
  /** A direct action only needs these registry names or full skill paths. */
  targets?: ReadonlySet<string> | "locked";
}

export function projectReport(
  projectDir: string,
  intent?: Intent,
  { inventory, includeFiles = true, projects, targets }: ReportOptions = {},
) {
  const registry = loadRegistry();
  if (!registry) throw new Error("Missing skills registry");
  const hasSharedDirectory = checkDrawer(projectDir, ".agents");
  const lock = readLock(projectDir);
  const { items, workspaces } = recommend(projectDir, intent, projects);
  const entries = Object.entries(registry.skills).filter(
    ([name, entry]) =>
      !targets ||
      (targets === "locked"
        ? lock && Object.hasOwn(lock.skills, name)
        : targets.has(name) || targets.has(entry.skillPath)),
  );
  const selected = targets ? new Set(entries.map(([name]) => name)) : undefined;
  const local = inventory
    ? inventory.filter(
        (s) => s.scope === "project" && (!selected || selected.has(basename(s.path))),
      )
    : scanInstalledSkills(
        { projectDir, homeDir: projectDir },
        { lock, includeFiles, names: selected },
      ).skills;
  const placements = new Map<string, InstalledSkill[]>();
  for (const skill of local) {
    const name = basename(skill.path);
    const copies = placements.get(name);
    if (copies) copies.push(skill);
    else placements.set(name, [skill]);
  }
  const shared = join(projectDir, ".agents", "skills");
  const names = hasSharedDirectory
    ? new Set(readdirSync(shared).map((name) => name.toLowerCase()))
    : null;
  const context = contextReport(local);
  const broken = local.filter((s) => s.broken).map((s) => s.path);
  const catalog = entries.map(([name, entry]) => {
    const suggestion = items.get(name);
    const record = lock?.skills[name];
    const managed = record?.sourceType === "autoskills-registry";
    const lockedHash = lockedBundleHash(lock, name);
    const verifyPortable = managed && lock?.version === 2 && !!record.bundleHash;
    const copies = placements.get(name) ?? [];
    let bundle: ReturnType<typeof inspectBundle> = null;
    let problem = "";
    let body = "";
    try {
      if (names?.has(name.toLowerCase())) {
        bundle = inspectBundle(join(shared, name), verifyPortable, (text) => {
          body = text;
        });
      }
    } catch (err) {
      problem = (err as Error).message;
      body = "";
    }
    const status =
      problem && managed
        ? "modified"
        : record && (!managed || record.source !== entry.source)
          ? "external"
          : !managed
            ? bundle || copies.some((s) => !s.broken)
              ? "external"
              : "available"
            : !bundle
              ? "missing"
              : bundle.hash !== lockedHash ||
                  (verifyPortable && bundle.portableHash !== record.computedHash)
                ? "modified"
                : lockedHash !== entry.bundleHash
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
    const security = securityCheckForEntry(name, entry);
    const canonical = copies.find((s) => s.drawer === ".agents");
    const allowedTools = canonical?.frontmatter["allowed-tools"];
    return {
      name,
      skill: entry.skillPath,
      source: entry.source,
      commit: entry.commitSha,
      status,
      managed,
      problem: managed ? problem : "",
      installed: !!bundle,
      lockedHash,
      registryHash: entry.bundleHash,
      localHash: bundle?.hash,
      allowedTools,
      networkHints: externalCommands(body),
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
  const byName = new Map(catalog.map((entry) => [entry.name, entry]));
  const recommended = [...items.keys()].flatMap((name) => byName.get(name) ?? []);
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
    .filter((s) => !s.managed && !byName.has(basename(s.path)))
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
