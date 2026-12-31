import { basename, join } from "node:path";
import { readdirSync } from "node:fs";
import {
  inspectBundle,
  lockedBundleHash,
  readLock,
  checkDrawer,
  type BundleChecks,
} from "./integrity.ts";
import { loadRegistry, securityCheckForEntry, type Registry } from "./registry.ts";
import {
  scanInstalledSkills,
  summarizeSkill,
  MAX_INSTRUCTION_BYTES,
  type InstalledSkill,
  type InventoryOptions,
} from "./inventory.ts";
import { recommend, type Intent } from "./recommendations.ts";
import type { detectProjects } from "./lib.ts";

const scripts = /\.(?:[cm]?[jt]s|py|rb|sh|bash|ps1|cmd|bat|exe|pl|php|wasm)$/i;

export function scriptFiles(files: string[]) {
  return files.filter((file) => scripts.test(file));
}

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
  deferCatalogScripts?: boolean;
  inventory?: InstalledSkill[];
  includeFiles?: boolean | "all";
  /** Skip display-only fields. Every mode verifies local hashes and review status. */
  detail?: "full" | "plan" | "apply";
  projects?: ReturnType<typeof detectProjects>;
  lock?: ReturnType<typeof readLock>;
  checks?: BundleChecks;
  /** Omit unrelated bundles only when the caller doesn't need global diagnostics. */
  targets?: ReadonlySet<string> | "locked" | "recommended" | "essential";
}

function selectCandidates(
  registry: Registry,
  projectDir: string,
  intent: Intent | undefined,
  { targets, projects, lock, detail }: ReportOptions,
) {
  const all = Object.entries(registry.skills);
  let selected: Set<string> | undefined;
  if (targets === "locked") {
    selected = new Set(Object.keys(lock?.skills ?? {}));
  } else if (targets && typeof targets !== "string") {
    selected = new Set();
    for (const [name, entry] of all)
      if (targets.has(name) || targets.has(entry.skillPath)) selected.add(name);
  }
  const { items, workspaces } = recommend(projectDir, intent, projects, {
    targets: selected,
    explain: detail !== "apply",
  });
  if (targets === "recommended" || targets === "essential") {
    selected = new Set();
    for (const [name, item] of items)
      if (targets === "recommended" || item.essential) selected.add(name);
  }
  const entries = selected ? all.filter(([name]) => selected.has(name)) : all;
  return { entries, selected, items, workspaces };
}

export function projectReport(projectDir: string, intent?: Intent, options?: ReportOptions) {
  return projectSnapshot({ projectDir, homeDir: projectDir }, intent, options).report;
}

/** Build the catalog and inventory from one scan. Only the project affects diagnostics. */
export function projectSnapshot(
  { projectDir, homeDir }: InventoryOptions,
  intent?: Intent,
  {
    inventory,
    detail = "full",
    includeFiles = detail === "full",
    deferCatalogScripts = false,
    projects,
    targets,
    checks,
    lock = readLock(projectDir),
  }: ReportOptions = {},
) {
  const registry = loadRegistry();
  if (!registry) throw new Error("Missing or invalid skills registry");
  const hasSharedDirectory = checkDrawer(projectDir, ".agents");
  const { entries, selected, items, workspaces } = selectCandidates(registry, projectDir, intent, {
    targets,
    projects,
    lock,
    detail,
  });
  const verified = inventory
    ? undefined
    : new Map<string, ReturnType<typeof summarizeSkill>["metadata"]>();
  const shared = join(projectDir, ".agents", "skills");
  const names =
    hasSharedDirectory && entries.length
      ? new Set(readdirSync(shared).map((name) => name.toLowerCase()))
      : null;
  const catalog = entries.map(([name, entry]) => {
    const suggestion = items.get(name);
    const record = lock?.skills[name];
    const managed = record?.sourceType === "autoskills-registry";
    const lockedHash = lockedBundleHash(lock, name);
    const verifyPortable = managed && lock?.version === 2 && !!record.bundleHash;
    let bundle: ReturnType<typeof inspectBundle> = null;
    let problem = "";
    let networkHints: string[] = [];
    try {
      if (names?.has(name.toLowerCase())) {
        const path = join(shared, name);
        const inspectInstructions = (data: Buffer) => {
          // Audit the entire file. Inventory truncates by bytes before decoding,
          // even when a multibyte character crosses the boundary.
          const full = detail === "full" ? data.toString("utf8") : undefined;
          if (full) networkHints = externalCommands(full);
          if (!verified) return;
          const text =
            full !== undefined && data.length <= MAX_INSTRUCTION_BYTES
              ? full
              : data.toString("utf8", 0, MAX_INSTRUCTION_BYTES);
          verified.set(name, summarizeSkill(text).metadata);
        };
        bundle = inspectBundle(
          path,
          verifyPortable,
          detail === "full" || verified ? inspectInstructions : undefined,
        );
        if (checks && bundle)
          checks.set(path, { hash: bundle.hash, portableHash: bundle.portableHash });
      }
    } catch (err) {
      problem = (err as Error).message;
      networkHints = [];
      verified?.delete(name);
    }
    const status =
      problem && managed
        ? "modified"
        : record && (!managed || record.source !== entry.source)
          ? "external"
          : !managed
            ? bundle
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
      detail !== "apply" && bundle && status !== "current"
        ? [...new Set([...Object.keys(bundle.files), ...entry.files])]
            .filter((file) => bundle?.files[file] !== entry.sha256[file])
            .map((file) => ({
              file,
              change: !bundle?.files[file] ? "added" : !entry.sha256[file] ? "deleted" : "changed",
            }))
        : [];
    const security = securityCheckForEntry(name, entry);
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
      allowedTools: undefined as string | undefined,
      networkHints,
      previousHash: record?.previousHash,
      changedFiles,
      security,
      scripts:
        detail === "full" && !(deferCatalogScripts && status === "available")
          ? scriptFiles(entry.files)
          : [],
      localScripts: detail === "full" && bundle ? scriptFiles(Object.keys(bundle.files)) : [],
      agents: [] as string[],
      sources: suggestion?.sources ?? [],
      workspaces: suggestion?.workspaces ?? [],
      reasons: suggestion?.reasons ?? [],
      tier: suggestion?.tier ?? "catalog",
      essential: suggestion?.essential ?? false,
    };
  });
  const byName = new Map(catalog.map((entry) => [entry.name, entry]));
  const installed =
    inventory ??
    (selected?.size === 0
      ? []
      : scanInstalledSkills(
          { projectDir, homeDir },
          {
            lock,
            verified,
            names: selected,
            // Catalog candidates already get a full tree inspection above.
            includeFiles:
              includeFiles === "all" ||
              (includeFiles &&
                ((name, managed) => !managed && !Object.hasOwn(registry.skills, name))),
          },
        ).skills);
  const local =
    homeDir === projectDir && !inventory
      ? installed
      : installed.filter(
          (s) => s.scope === "project" && (!selected || selected.has(basename(s.path))),
        );
  const context = contextReport(local);
  const broken = local.filter((s) => s.broken).map((s) => s.path);
  for (const copy of local) {
    const item = byName.get(basename(copy.path));
    if (!item) continue;
    if (copy.drawer === ".agents") item.allowedTools = copy.frontmatter["allowed-tools"];
    if (copy.broken) continue;
    if (item.status === "available") {
      item.status = "external";
      // Its scripts were deferred while it still looked available.
      if (deferCatalogScripts) item.scripts = scriptFiles(registry.skills[item.name].files);
    }
    if (!item.agents.includes(copy.agent)) item.agents.push(copy.agent);
  }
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
      scripts: scriptFiles(s.files),
    }));
  const report = {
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
  return { report, installed };
}
export type Report = ReturnType<typeof projectReport>;
export type Candidate = Report["catalog"][number];
