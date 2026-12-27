import {
  copyFileSync,
  existsSync,
  mkdirSync,
  lstatSync,
  mkdtempSync,
  renameSync,
  readlinkSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";

import { dirname, join, relative, resolve } from "node:path";

import { packageDir, VERSION } from "./package-info.ts";
import { readRegularFile } from "./files.ts";

import { checkDrawer, inspectBundle, lockedBundleHash, readLock, saveLock } from "./integrity.ts";
import { parseSkillPath } from "./lib.ts";
import {
  checkEntry,
  manifestFiles,
  readRegistryFiles,
  verifyBundleHash,
} from "./registry-files.ts";
import { cacheBundle, cachedBundle, readCachedPack, savePack, writeBundle } from "./cache.ts";
export { cachedBundle, getAutoskillsCacheDir, clearAutoskillsCache } from "./cache.ts";
import { downloadFiles } from "./downloads.ts";
import type { SkillEntry } from "./lib.ts";
import { AGENT_FOLDER_MAP } from "./skills-map.ts";
import {
  log,
  write,
  dim,
  green,
  cyan,
  red,
  HIDE_CURSOR,
  SHOW_CURSOR,
  SPINNER,
  terminalText,
} from "./colors.ts";

// ── Registry ─────────────────────────────────────────────────

const DEFAULT_REGISTRY_RAW_BASE_URL_PREFIX = "https://raw.githubusercontent.com/midudev/autoskills";

export interface RegistryEntry {
  source: string;
  skillPath: string;
  commitSha: string;
  files: string[];
  sha256: Record<string, string>;
  bundleHash: string;
  review: {
    status: "approved" | "flagged" | "pending";
    flags: string[];
    summary: string;
    model: string;
    promptVersion: string;
    reviewedAt: string;
  };
  securityCheck?: {
    status: "ok" | "info" | "warning" | "pending";
    findings: string[];
    summary: string;
    checkedAt: string;
  };
}

export interface Registry {
  version: number;
  generatedAt: string;
  reviewer: { model: string; promptVersion: string };
  skills: Record<string, RegistryEntry>;
}

let _cachedRegistry: Registry | null | undefined;
let _cachedRegistryDir: string | null = null;

export function getRegistryDir(): string {
  return _cachedRegistryDir ?? join(packageDir, "skills-registry");
}

export function loadRegistry(): Registry | null {
  if (_cachedRegistry !== undefined) return _cachedRegistry;
  const manifestPath = join(getRegistryDir(), "index.json");
  try {
    const body = JSON.parse(
      readRegularFile(manifestPath, 32 * 1024 * 1024).toString("utf8"),
    ) as Registry;
    if (!body?.skills || typeof body.skills !== "object" || Array.isArray(body.skills))
      throw new Error("Invalid registry");
    for (const [name, entry] of Object.entries(body.skills)) checkEntry(name, entry);
    _cachedRegistry = body;
    return body;
  } catch {
    _cachedRegistry = null;
    return null;
  }
}

/** @internal — exported for testing only */
export function _setRegistryDir(dir: string | null): void {
  _cachedRegistryDir = dir;
  _cachedRegistry = undefined;
}

// ── Integrity ────────────────────────────────────────────────

export function verifyRegistryEntry(
  skillName: string,
  entry: RegistryEntry,
  registryDir: string = getRegistryDir(),
): { ok: boolean; reason?: string } {
  try {
    const files = manifestFiles(skillName, entry);
    readRegistryFiles(join(registryDir, skillName), files);
    verifyBundleHash(files, entry.bundleHash);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
}

// ── Install ──────────────────────────────────────────────────

export interface InstallResult {
  success: boolean;
  output: string;
  stderr: string;
  exitCode: number | null;
  command: string;
  securityCheck?: InstallSecurityCheck;
}

export interface InstallSecurityCheck {
  name: string;
  status: "ok" | "info" | "warning" | "pending";
  summary: string;
  findings: string[];
}

interface InstallOptions {
  /** Leave the agents of an installed skill as they are instead of linking `agents` again. */
  keepAgents?: boolean;
  frozen?: boolean;
  /** Bind a frozen or restore action to the exact pin in the reviewed plan. */
  reviewedPins?: ReadonlyMap<string, string | undefined>;
  restore?: boolean;
  quiet?: boolean;
  projectDir?: string;
  registryDir?: string;
  registryBaseUrl?: string;
  fetchImpl?: typeof fetch;
  verbose?: boolean;
  onTrace?: (message: string) => void;
}

function relPathFromTo(from: string, to: string): string {
  const rel = relative(from, to);
  return rel.split("\\").join("/");
}

function getRegistryRawBaseUrls(opts: InstallOptions): string[] {
  const configured = opts.registryBaseUrl || process.env.AUTOSKILLS_REGISTRY_BASE_URL;
  if (configured) return [configured.replace(/\/+$/, "")];

  return [
    `${DEFAULT_REGISTRY_RAW_BASE_URL_PREFIX}/v${VERSION}/packages/autoskills/skills-registry`,
    `${DEFAULT_REGISTRY_RAW_BASE_URL_PREFIX}/main/packages/autoskills/skills-registry`,
  ];
}

function getInstallRegistryDir(opts: InstallOptions): string {
  return opts.registryDir || getRegistryDir();
}

function stringList(value: unknown) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function securityCheckForEntry(
  skillName: string,
  entry: RegistryEntry,
): InstallSecurityCheck {
  if (
    !entry.review ||
    !["approved", "flagged"].includes(entry.review.status) ||
    !stringList(entry.review.flags) ||
    typeof entry.review.summary !== "string" ||
    typeof entry.review.model !== "string" ||
    !entry.review.model.trim() ||
    (entry.securityCheck &&
      (!["ok", "info", "warning", "pending"].includes(entry.securityCheck.status) ||
        typeof entry.securityCheck.summary !== "string" ||
        !stringList(entry.securityCheck.findings))) ||
    entry.review.model === "none" ||
    entry.review.summary?.includes("review skipped")
  ) {
    return {
      name: skillName,
      status: "pending",
      summary: "AI review pending. Integrity checks still apply.",
      findings: [],
    };
  }
  // Older approved reviews can include notes. Only a flagged review
  // contradicts an explicit "ok" from the second pass.
  if (entry.securityCheck?.status === "ok" && entry.review.status === "flagged") {
    return {
      name: skillName,
      status: "warning",
      summary: entry.review.summary,
      findings: [...new Set([...entry.review.flags, ...entry.securityCheck.findings])],
    };
  }
  if (entry.securityCheck) {
    return {
      name: skillName,
      status: entry.securityCheck.status,
      summary: entry.securityCheck.summary,
      findings: entry.securityCheck.findings,
    };
  }

  return {
    name: skillName,
    status: entry.review.status === "flagged" ? "warning" : "ok",
    summary:
      entry.review?.summary ||
      (entry.review?.status === "flagged"
        ? "The sync review found issues that should be checked."
        : "The sync review did not find security issues."),
    findings: entry.review?.flags || [],
  };
}

export function securityCheckForSkillPath(skillPath: string): InstallSecurityCheck | null {
  const { skillName } = parseSkillPath(skillPath);
  if (!skillName) return null;

  const registry = loadRegistry();
  const entry =
    registry && Object.hasOwn(registry.skills, skillName) ? registry.skills[skillName] : null;
  if (!entry || entry.skillPath !== skillPath) return null;

  return securityCheckForEntry(skillName, entry);
}

export async function resolveBundle(name: string, entry: RegistryEntry, opts: InstallOptions = {}) {
  const files = manifestFiles(name, entry);
  verifyBundleHash(files, entry.bundleHash);
  return resolveFiles(name, entry.bundleHash, files, opts);
}

async function resolveFiles(
  name: string,
  hash: string,
  files: ReadonlyMap<string, string>,
  opts: InstallOptions,
) {
  for (const source of [
    () => join(getInstallRegistryDir(opts), name),
    () => cachedBundle(name, hash),
  ]) {
    const dir = source();
    if (!existsSync(dir)) continue;
    try {
      const contents = new Map<string, Buffer>();
      readRegistryFiles(dir, files, (data, file) => contents.set(file, data));
      opts.onTrace?.("verified bundle: " + dir);
      return contents;
    } catch (error) {
      opts.onTrace?.("Ignoring invalid registry copy: " + (error as Error).message);
    }
  }
  const cached = readCachedPack(name, hash);
  if (cached) return cached;
  const { contents, packed } = await downloadFiles(name, hash, files, {
    mirrors: getRegistryRawBaseUrls(opts),
    official: !(opts.registryBaseUrl || process.env.AUTOSKILLS_REGISTRY_BASE_URL),
    fetchImpl: opts.fetchImpl,
    onTrace: opts.onTrace,
  });
  if (packed) savePack(name, hash, files, packed);
  else cacheBundle(name, hash, (stage) => writeBundle(stage, contents));
  opts.onTrace?.("cached verified bundle: " + hash);
  return contents;
}

function rememberBundle(name: string, hash: string, dir: string) {
  if (readCachedPack(name, hash) || inspectBundle(cachedBundle(name, hash))?.hash === hash) return;
  cacheBundle(name, hash, (stage) => copyDir(dir, stage));
}

function copyDir(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  for (const e of readdirSync(src, { withFileTypes: true })) {
    const s = join(src, e.name);
    const d = join(dest, e.name);
    if (e.isDirectory()) {
      copyDir(s, d);
    } else if (e.isFile()) {
      copyFileSync(s, d);
    } else throw new Error("Unexpected link or special file in " + src);
  }
}

export function agentFolderFor(agent: string): string | null {
  for (const [folder, name] of Object.entries(AGENT_FOLDER_MAP)) {
    if (name === agent) return folder;
  }
  return null;
}

export async function installSkill(
  skillPath: string,
  agents: string[] = [],
  opts: InstallOptions = {},
): Promise<InstallResult> {
  const projectDir = opts.projectDir || process.cwd();
  const command = `autoskills add ${skillPath}`;

  const fail = (msg: string): InstallResult => ({
    success: false,
    output: msg,
    stderr: msg,
    exitCode: 1,
    command,
  });

  const { skillName } = parseSkillPath(skillPath);
  if (!skillName) return fail(`invalid skill path: ${skillPath}`);
  opts.onTrace?.(`resolving ${skillPath}`);

  const registry = loadRegistry();
  if (!registry) {
    return fail(
      `skills-registry index not found. Run 'bun run sync:skills' in the autoskills package.`,
    );
  }

  const entry = Object.hasOwn(registry.skills, skillName) ? registry.skills[skillName] : null;
  if (!entry || entry.skillPath !== skillPath)
    return fail("skill '" + skillName + "' not found in registry (unaudited).");
  let securityCheck: InstallSecurityCheck | undefined;
  const done = (): InstallResult => ({
    success: true,
    output: `installed ${skillName} into .agents/skills/${skillName}`,
    stderr: "",
    exitCode: 0,
    command,
    securityCheck,
  });
  try {
    const files = manifestFiles(skillName, entry);
    verifyBundleHash(files, entry.bundleHash);
    const canonicalDir = join(projectDir, ".agents", "skills", skillName);
    checkDrawer(projectDir, ".agents");
    const lock = readLock(projectDir);
    const old = lock?.skills[skillName];
    const oldHash = lockedBundleHash(lock, skillName);
    const current = inspectBundle(canonicalDir, lock?.version === 2);
    if (old && (old.sourceType !== "autoskills-registry" || old.source !== entry.source))
      throw new Error("Different source. Existing skill protected.");
    if (
      current &&
      (current.hash !== (oldHash ?? entry.bundleHash) ||
        (lock?.version === 2 && old?.bundleHash && current.portableHash !== old.computedHash))
    )
      throw new Error("Local changes protected");
    const target = opts.restore ? old?.previousHash : opts.frozen ? oldHash : entry.bundleHash;
    if (!target) throw new Error("No locked version available");
    if (opts.reviewedPins && opts.reviewedPins.get(skillName) !== target)
      throw new Error("Locked version changed since review. Review the plan again.");
    securityCheck =
      target === entry.bundleHash ? securityCheckForEntry(skillName, entry) : undefined;
    opts.onTrace?.("target bundle: " + target);
    const replace = current?.hash !== target;
    let source: string | Map<string, Buffer> = canonicalDir;
    if (replace) {
      source =
        target === entry.bundleHash
          ? await resolveFiles(skillName, target, files, opts)
          : (readCachedPack(skillName, target) ?? cachedBundle(skillName, target));
      if (typeof source === "string" && inspectBundle(source)?.hash !== target)
        throw new Error(
          "Locked version unavailable. Use the matching autoskills version or restore its cache.",
        );
    }

    checkDrawer(projectDir, ".agents");
    const v2 = lock?.version === 2;
    const writeLock = !opts.frozen && (oldHash !== target || (v2 && !old?.bundleHash));
    const links: { folder: string; path: string; existing: boolean }[] = [];
    for (const [folder, agent] of Object.entries(AGENT_FOLDER_MAP)) {
      const requested = agents.includes(agent) && !(opts.keepAgents && old && current);
      const path = join(projectDir, folder, "skills", skillName);
      if (!requested && !old) continue;
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!requested && !stat) continue;
      checkDrawer(projectDir, folder);
      if (
        stat?.isSymbolicLink() &&
        resolve(dirname(path), readlinkSync(path)) === resolve(canonicalDir)
      )
        continue;
      if (stat && (!old || !stat.isDirectory() || inspectBundle(path)?.hash !== oldHash)) {
        if (requested) throw new Error("Existing agent skill protected: " + path);
        continue;
      }
      links.push({ folder, path, existing: !!stat });
    }

    if (!replace && !links.length && !writeLock) return done();
    if (current && replace) rememberBundle(skillName, current.hash, canonicalDir);
    mkdirSync(dirname(canonicalDir), { recursive: true });
    const temp = mkdtempSync(join(dirname(canonicalDir), ".autoskills-"));
    const undo: (() => void)[] = [];
    try {
      const staged = join(temp, "new");
      let verified = current;
      if (replace) {
        if (typeof source === "string") copyDir(source, staged);
        else writeBundle(staged, source);
        verified = inspectBundle(staged, v2);
        if (verified?.hash !== target) throw new Error("Staged bundle hash mismatch");
      }
      const portable = verified?.portableHash;
      if (v2 && opts.frozen && old?.bundleHash && portable !== old.computedHash)
        throw new Error("Locked v2 content hash mismatch");
      // Verify the live destinations after all expensive reads and staging.
      // Other workers may have finished writes to unrelated lock entries.
      checkDrawer(projectDir, ".agents");
      const latest = readLock(projectDir) ?? { version: 1, skills: {} };
      if (
        latest.version !== (lock?.version ?? 1) ||
        JSON.stringify(latest.skills[skillName]) !== JSON.stringify(old) ||
        (replace && inspectBundle(canonicalDir)?.hash !== current?.hash)
      )
        throw new Error("Skill changed during installation");
      if (replace) {
        if (current) {
          renameSync(canonicalDir, join(temp, "old"));
          undo.push(() => renameSync(join(temp, "old"), canonicalDir));
        }
        renameSync(staged, canonicalDir);
        undo.push(() => rmSync(canonicalDir, { recursive: true, force: true }));
      }
      for (const [i, { folder, path, existing }] of links.entries()) {
        checkDrawer(projectDir, folder);
        mkdirSync(dirname(path), { recursive: true });
        const stat = lstatSync(path, { throwIfNoEntry: false });
        if (existing ? !stat?.isDirectory() || inspectBundle(path)?.hash !== oldHash : stat)
          throw new Error("Existing agent skill protected: " + path);
        if (existing) {
          const backup = join(temp, String(i));
          renameSync(path, backup);
          undo.push(() => renameSync(backup, path));
        }
        try {
          symlinkSync(relPathFromTo(dirname(path), canonicalDir), path, "dir");
          undo.push(() => rmSync(path, { force: true }));
        } catch {
          // On platforms without link privileges, publish a private copy.
          // Never copy through a path created after the preflight check.
          const copy = join(temp, "copy-" + i);
          copyDir(canonicalDir, copy);
          if (lstatSync(path, { throwIfNoEntry: false }))
            throw new Error("Existing agent skill protected: " + path);
          renameSync(copy, path);
          undo.push(() => rmSync(path, { recursive: true, force: true }));
        }
      }
      if (writeLock) {
        const previousHash = replace ? current?.hash : old?.previousHash;
        latest.skills[skillName] = {
          source: entry.source,
          sourceType: "autoskills-registry",
          computedHash: portable ?? target,
          ...(v2 ? { bundleHash: target } : {}),
          ...(v2 && target === entry.bundleHash ? { commit: entry.commitSha } : {}),
          ...(previousHash ? { previousHash } : {}),
        };
        saveLock(projectDir, latest);
      }
    } catch (error) {
      for (const rollback of undo.reverse()) rollback();
      rmSync(temp, { recursive: true, force: true });
      throw error;
    }
    rmSync(temp, { recursive: true, force: true });
  } catch (err) {
    return fail((err as Error).message);
  }

  return done();
}

// ── Batch install (concurrent + spinner) ─────────────────────

function sortByRepo(skills: SkillEntry[]): SkillEntry[] {
  return [...skills].sort((a, b) => {
    const repoA = parseSkillPath(a.skill).repo;
    const repoB = parseSkillPath(b.skill).repo;
    return repoA.localeCompare(repoB);
  });
}

interface InstallAllResult {
  installed: number;
  failed: number;
  securityChecks: InstallSecurityCheck[];
  errors: {
    name: string;
    output: string;
    stderr: string;
    exitCode: number | null;
    command: string;
  }[];
}

export async function installAll(
  skills: SkillEntry[],
  agents: string[] = [],
  opts: InstallOptions = {},
): Promise<InstallAllResult> {
  if (opts.verbose) return installAllVerbose(skills, agents, opts);
  if (opts.quiet || !process.stdout.isTTY) return installBatch(skills, agents, opts);

  let frame = 0;
  let completed = 0;
  function render() {
    const count = completed + "/" + skills.length;
    const room = (process.stdout.columns || 80) - count.length - 6;
    const label = room >= 12 ? " Installing  " : " ";
    write("\r\x1b[2K  " + cyan(SPINNER[frame]) + label + count);
  }
  write(HIDE_CURSOR);
  render();
  const timer = setInterval(() => {
    frame = (frame + 1) % SPINNER.length;
    render();
  }, 80);
  try {
    return await installBatch(skills, agents, opts, () => {
      completed++;
      render();
    });
  } finally {
    clearInterval(timer);
    write("\r\x1b[2K" + SHOW_CURSOR);
  }
}

async function installAllVerbose(
  skills: SkillEntry[],
  agents: string[] = [],
  opts: InstallOptions = {},
): Promise<InstallAllResult> {
  const sorted = sortByRepo(skills);
  let installed = 0;
  let failed = 0;
  const errors: InstallAllResult["errors"] = [];
  const securityChecks: InstallSecurityCheck[] = [];

  for (const { skill } of sorted) {
    log(cyan(`   ◆ ${terminalText(skill)}`));
    const result = await installSkill(skill, agents, {
      ...opts,
      onTrace: (message) => log(dim(`     ${terminalText(message)}`)),
    });

    if (result.success) {
      log(green(`     ✔ installed`));
      installed++;
      if (result.securityCheck) securityChecks.push(result.securityCheck);
    } else {
      log(red(`     ✘ failed`) + dim(` — ${terminalText(result.output)}`));
      errors.push({
        name: skill,
        output: result.output,
        stderr: result.stderr,
        exitCode: result.exitCode,
        command: result.command,
      });
      failed++;
    }
    log();
  }

  return { installed, failed, errors, securityChecks };
}

async function installBatch(
  skills: SkillEntry[],
  agents: string[],
  opts: InstallOptions,
  onProgress?: () => void,
): Promise<InstallAllResult> {
  const CONCURRENCY = 6;
  const sorted = sortByRepo(skills);
  let installed = 0;
  let failed = 0;
  const errors: InstallAllResult["errors"] = [];
  const securityChecks: InstallSecurityCheck[] = [];
  let nextIdx = 0;

  async function worker(): Promise<void> {
    while (nextIdx < sorted.length) {
      const idx = nextIdx++;
      const { skill } = sorted[idx];
      const result = await installSkill(skill, agents, opts);

      if (result.success) {
        if (!opts.quiet && !onProgress) log(green(`   ✔ ${terminalText(skill)}`));
        installed++;
        if (result.securityCheck) securityChecks.push(result.securityCheck);
      } else {
        if (!opts.quiet && !onProgress) log(red(`   ✘ ${terminalText(skill)}`) + dim(" — failed"));
        errors.push({
          name: skill,
          output: result.output,
          stderr: result.stderr,
          exitCode: result.exitCode,
          command: result.command,
        });
        failed++;
      }
      onProgress?.();
    }
  }

  const workers = Array.from({ length: Math.min(CONCURRENCY, sorted.length) }, () => worker());
  await Promise.all(workers);

  return { installed, failed, errors, securityChecks };
}

// ── Deprecated shim ──────────────────────────────────────────

/** @deprecated retained so that UI code keeps compiling; no longer used. */
export function resolveSkillsBin(): string | null {
  return null;
}
