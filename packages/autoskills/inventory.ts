import {
  existsSync,
  lstatSync,
  type Dirent,
  readlinkSync,
  rmSync,
  statSync,
  realpathSync,
  unlinkSync,
  mkdirSync,
  symlinkSync,
} from "node:fs";
import { backUp, ProjectEdits } from "./project-edits.ts";
import { homedir } from "node:os";
import { readLock, inspectBundle, checkDrawer, lockedBundleHash, digest } from "./integrity.ts";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";

import { entriesIn, isInside, pointsToSkill, realChild, readRegularFile } from "./files.ts";
import { AGENT_FOLDER_MAP } from "./skills-map.ts";
import { claudePlugins, hiddenSyncedSkills } from "./claude-settings.ts";

export type SkillScope = "project" | "system";
export type SkillKind = "folder" | "file" | "symlink";

export interface InstalledSkill {
  id: string;
  name: string;
  description: string;
  scope: SkillScope;
  drawer: string;
  agent: string;
  path: string;
  kind: SkillKind;
  linkTarget: string | null;
  broken: boolean;
  managed: boolean;
  contentId: string;
  tokens: { description: number; instructions: number };
  files: string[];
  frontmatter: Record<string, string>;
}

export interface SkillDetail extends InstalledSkill {
  body: string;
}

/** One place where an agent can find a skill. */
export interface Placement {
  id: string;
  drawer: string;
  path: string;
  kind: SkillKind;
  broken: boolean;
}

/** Who made a skill and where it came from, as far as local files tell. */
export interface SkillOrigin {
  creator: string | null;
  repo: string | null;
  version: string | null;
  license: string | null;
  installedAt: string | null;
  updatedAt: string | null;
}

/** A skill as people think of it, however many folders and links it is made of. */
export interface LibrarySkill {
  id: string;
  name: string;
  folder: string;
  description: string;
  scope: SkillScope;
  plugin: string | null;
  /** Claude Code plugin id, when the skill belongs to one. */
  pluginId: string | null;
  /** False when Claude Code settings turn off its plugin or the claude.ai skill. */
  enabled: boolean;
  tokens: { description: number; instructions: number };
  broken: boolean;
  origin: SkillOrigin;
  placements: Placement[];
}

export interface AgentTarget {
  drawer: string;
  label: string;
  readsShared: boolean;
  scopes: SkillScope[];
}

export interface InventoryOptions {
  projectDir: string;
  homeDir?: string;
}

export interface DrawerCount {
  id: string;
  label: string;
  scope: SkillScope;
  count: number;
}

export interface Inventory {
  projectDir: string;
  homeDir: string;
  skills: InstalledSkill[];
  drawers: DrawerCount[];
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  "__pycache__",
  ".cache",
]);

const SKIP_HOME_DOTDIRS = new Set([
  ".cache",
  ".npm",
  ".pnpm",
  ".yarn",
  ".local",
  ".Trash",
  ".docker",
  ".rustup",
  ".cargo",
  ".nvm",
  ".volta",
  ".sdkman",
  ".gradle",
  ".m2",
  ".bun",
  ".vscode",
]);

const SYNCED_DRAWER = ".claude/skills/synced";
const PLUGIN_WALK_ROOTS = [
  [".cursor", "plugins"],
  [".cursor", "extensions"],
  [".claude", "plugins"],
] as const;

const DRAWER_AGENTS: Record<string, string> = {
  ".agents": "universal",
  ".cursor": "cursor",
  ".codex": "codex",
  ".gemini": "gemini",
  ".windsurf": "windsurf",
  ".opencode": "opencode",
  ".github": "copilot",
  ".agent": "agent",
};

const MAX_BODY_CHARS = 400_000;
export const MAX_INSTRUCTION_BYTES = 4 * 1024 * 1024;
const MAX_SKILL_FILES = 80;
const MAX_PLUGIN_DEPTH = 6;

const agents: Record<string, string> = { ...DRAWER_AGENTS, ...AGENT_FOLDER_MAP };

export function skillIdForPath(skillPath: string): string {
  return digest(resolve(skillPath)).slice(0, 20);
}

export function parseFrontmatter(content: string): {
  frontmatter: Record<string, string>;
  body: string;
} {
  if (!content.startsWith("---")) {
    return { frontmatter: {}, body: content };
  }

  const end = content.indexOf("\n---", 3);
  if (end === -1) return { frontmatter: {}, body: content };

  const raw = content.slice(4, end).replace(/^\r?\n/, "");
  const body = content.slice(end + 4).replace(/^\r?\n/, "");
  const frontmatter: Record<string, string> = {};

  let currentKey: string | null = null;
  let currentValue: string[] = [];
  let folding = false;

  function commit(): void {
    if (!currentKey) return;
    const value = currentValue.join(folding ? " " : "\n").trim();
    frontmatter[currentKey] = value
      .replace(/^'(.*)'$/s, (_, text) => text.replaceAll("''", "'"))
      .replace(/^"(.*)"$/s, (_, text) => text.replace(/\\(["\\])/g, "$1"));
    currentKey = null;
    currentValue = [];
    folding = false;
  }

  for (const line of raw.split(/\r?\n/)) {
    const keyMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (keyMatch && !line.startsWith(" ") && !line.startsWith("\t")) {
      commit();
      currentKey = keyMatch[1];
      const rest = keyMatch[2];
      if (rest === ">" || rest === "|" || rest === ">-" || rest === "|-") {
        folding = rest.startsWith(">");
        currentValue = [];
      } else {
        currentValue = [rest];
      }
      continue;
    }

    if (currentKey && (line.startsWith(" ") || line.startsWith("\t"))) {
      currentValue.push(line.trim());
      continue;
    }

    commit();
  }
  commit();

  return { frontmatter, body };
}

function agentForDrawer(drawer: string): string {
  if (agents[drawer]) return agents[drawer];
  const top = drawer.split("/")[0];
  if (agents[top]) return agents[top];
  if (drawer.includes("/plugins")) return `${agents[top] || top.slice(1)}-plugin`;
  return top.replace(/^\./, "") || "unknown";
}

function drawerLabel(drawer: string): string {
  const mapped = agents[drawer];
  if (mapped === "universal") return "Universal";
  if (mapped) return mapped;
  if (drawer.includes("/plugins") || drawer.includes("/extensions")) {
    const parts = drawer.split("/").filter(Boolean);
    const tool = (parts[0] || "").replace(/^\./, "") || "plugin";
    const name = parts.slice(1).find((part) => !["plugins", "cache", "extensions"].includes(part));
    return name ? `${tool} · ${name}` : `${tool} plugin`;
  }
  return drawer.replace(/^\./, "") || drawer;
}

function listSkillFiles(skillPath: string, kind: SkillKind): string[] {
  if (kind === "file") return [skillPath.split(/[\\/]/).pop() || "SKILL.md"];

  const files: string[] = [];

  function walk(dir: string, rel: string, depth: number): void {
    if (files.length >= MAX_SKILL_FILES || depth > 4) return;
    for (const entry of entriesIn(dir) ?? []) {
      if (files.length >= MAX_SKILL_FILES) return;
      if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, nextRel, depth + 1);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        files.push(nextRel);
      }
    }
  }

  walk(skillPath, "", 0);
  return files.sort();
}

export function summarizeSkill(text: string) {
  const { frontmatter, body } = parseFrontmatter(text.slice(0, MAX_BODY_CHARS));
  const description = (frontmatter.description || "").trim();
  return {
    body,
    metadata: {
      frontmatter,
      description,
      tokens: {
        description: Math.ceil(description.length / 4),
        instructions: Math.ceil(text.length / 4),
      },
    },
  };
}

interface ScanOptions {
  /** Metadata from a full, successful inspection of this project's shared skills. */
  verified?: ReadonlyMap<string, ReturnType<typeof summarizeSkill>["metadata"]>;
  includeFiles?: boolean | ((name: string, managed: boolean) => boolean);
  ids?: ReadonlySet<string>;
  names?: ReadonlySet<string>;
  lock?: ReturnType<typeof readLock>;
}

interface SkillContents {
  isFile: boolean;
  data: Pick<InstalledSkill, "description" | "frontmatter" | "contentId" | "tokens">;
  files?: string[];
}

interface Scan {
  projectDir: string;
  homeDir: string;
  managed: Set<string>;
  skills: InstalledSkill[];
  remaining?: Set<string>;
  names?: ReadonlySet<string>;
  includeFiles: NonNullable<ScanOptions["includeFiles"]>;
  contents: Map<string, SkillContents>;
  verified?: ScanOptions["verified"];
  body?: string;
}

function readContents(path: string, kind: "file" | "folder", scan: Scan): SkillContents | null {
  const file = kind === "file" ? path : join(path, "SKILL.md");
  // A directory may itself be a linked skill. Its entry point must still
  // belong to that skill, not point to an unrelated file on the machine.
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  const target = stat.isSymbolicLink() ? realChild(path, file) : stat.isFile() ? file : null;
  if (!target) return null;
  const text = readRegularFile(target, MAX_INSTRUCTION_BYTES, true).toString("utf8");
  const { metadata, body } = summarizeSkill(text);
  const data = { contentId: skillIdForPath(target), ...metadata };
  const result = { isFile: kind === "file", data };
  scan.contents.set(path, result);
  if (scan.remaining?.size === 1) scan.body = body;
  return result;
}

function buildSkill(
  abs: string,
  realDir: string,
  id: string,
  entry: Dirent,
  scope: SkillScope,
  drawer: string,
  scan: Scan,
): InstalledSkill | null {
  const linked = entry.isSymbolicLink();
  let isFile = entry.isFile();
  if (!linked && !isFile && !entry.isDirectory()) return null;

  let linkTarget: string | null = null;
  const managed = scope === "project" && scan.managed.has(entry.name);
  let path = join(realDir, entry.name);
  let broken = false;
  if (linked) {
    try {
      linkTarget = readlinkSync(abs);
      // Reuse a known canonical target only for a direct, normalized link.
      // Paths such as link/../name must go through the filesystem.
      const target = resolve(realDir, linkTarget);
      path =
        scan.contents.has(target) &&
        (target === linkTarget || relative(realDir, target) === linkTarget)
          ? target
          : realpathSync.native(abs);
      // The shared directory is scanned first. Reuse its type as well as
      // its contents when a second agent points to the same skill.
      const cached = scan.contents.get(path);
      if (cached) isFile = cached.isFile;
      else {
        const stat = statSync(path);
        if (!stat.isFile() && !stat.isDirectory()) return null;
        isFile = stat.isFile();
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "ELOOP") return null;
      broken = true;
    }
  }

  let contents;
  if (broken) {
    contents = {
      contentId: id,
      frontmatter: {} as Record<string, string>,
      description: "",
      tokens: { description: 0, instructions: 0 },
      files: [],
    };
  } else {
    if (isFile) {
      if (extname(abs).toLowerCase() !== ".md" || extname(path).toLowerCase() !== ".md")
        return null;
      if (linked && scope === "project" && !realChild(scan.projectDir, abs)) return null;
    }
    try {
      const kind = isFile ? "file" : "folder";
      const cached = scan.contents.get(path) ?? readContents(path, kind, scan);
      if (!cached) return null;
      const include =
        typeof scan.includeFiles === "function"
          ? scan.includeFiles(entry.name, managed)
          : scan.includeFiles;
      contents = {
        ...cached.data,
        files: include ? (cached.files ??= listSkillFiles(path, kind)) : [],
      };
    } catch {
      return null;
    }
  }
  const skill: InstalledSkill = {
    ...contents,
    id,
    name: (contents.frontmatter.name || entry.name.replace(/\.md$/i, "")).trim(),
    scope,
    drawer,
    agent: agentForDrawer(drawer),
    path: abs,
    kind: linked ? "symlink" : isFile ? "file" : "folder",
    linkTarget,
    broken,
    managed,
  };
  return skill;
}

function scanSkillsDir(skillsDir: string, scope: SkillScope, drawer: string, scan: Scan): void {
  if (scan.remaining?.size === 0 || !existsSync(skillsDir)) return;
  let realDir;
  try {
    realDir =
      scope === "project" ? realChild(scan.projectDir, skillsDir) : realpathSync.native(skillsDir);
  } catch {
    return;
  }
  if (!realDir) return;
  for (const entry of entriesIn(realDir) ?? []) {
    if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
    if (scan.names && !scan.names.has(entry.name)) continue;
    const abs = join(skillsDir, entry.name);
    const id = skillIdForPath(abs);
    if (scan.remaining && !scan.remaining.has(id)) continue;
    if (scan.verified && scope === "project" && drawer === ".agents" && entry.isDirectory()) {
      const metadata = scan.verified.get(entry.name);
      if (metadata) {
        const path = join(realDir, entry.name);
        scan.contents.set(path, {
          isFile: false,
          data: { contentId: skillIdForPath(join(path, "SKILL.md")), ...metadata },
        });
      }
    }
    const skill = buildSkill(abs, realDir, id, entry, scope, drawer, scan);
    if (!skill) continue;
    scan.skills.push(skill);
    scan.remaining?.delete(id);
    if (scan.remaining && !scan.remaining.size) return;
  }
}

const CLAUDE_PLUGIN_VERSION = /^\.claude\/plugins\/cache\/[^/]+\/[^/]+\/[^/]+$/;

function walkPluginTree(
  absRoot: string,
  relBase: string,
  scope: SkillScope,
  scan: Scan,
  depth: number,
  active: Set<string> | null,
): void {
  if (depth > MAX_PLUGIN_DEPTH || scan.remaining?.size === 0) return;

  for (const entry of entriesIn(absRoot) ?? []) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;

    const abs = join(absRoot, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;

    if (entry.isSymbolicLink() && !realChild(absRoot, abs)) continue;
    // Marketplaces are catalogs of plugins you could install, not plugins you have.
    if (rel === ".claude/plugins/marketplaces") continue;
    if (active && CLAUDE_PLUGIN_VERSION.test(rel) && !active.has(resolve(abs))) continue;

    if (entry.name === "skills") {
      const drawer = relBase || rel;
      scanSkillsDir(abs, scope, drawer.startsWith(".") ? drawer : `.${drawer}`, scan);
      continue;
    }

    walkPluginTree(abs, rel, scope, scan, depth + 1, active);
  }
}

function loadManagedNames(projectDir: string, loaded?: ReturnType<typeof readLock>): Set<string> {
  try {
    const lock = loaded === undefined ? readLock(projectDir) : loaded;
    if (lock?.skills && typeof lock.skills === "object") {
      return new Set(
        Object.keys(lock.skills).filter(
          (k) => lock.skills[k]?.sourceType === "autoskills-registry",
        ),
      );
    }
  } catch {
    // A malformed lock cannot establish ownership.
  }
  return new Set();
}

const knownDrawers = Object.keys(agents);

function drawerNames(root: string) {
  return entriesIn(root)
    ?.filter((e) => e.name.startsWith(".") && (e.isDirectory() || e.isSymbolicLink()))
    .map((e) => e.name);
}

function scanRoot(root: string, scope: SkillScope, scan: Scan, projectDir: string): void {
  // Full scans need the listing for custom agents anyway. A targeted lookup
  // can finish in a known drawer without reading a large project or home.
  const drawers = scan.remaining ? undefined : drawerNames(root);
  const names = drawers && new Set(drawers.map((name) => name.toLowerCase()));
  const possible = (drawer: string) => !names || names.has(drawer);

  for (const drawer of knownDrawers) {
    if (!possible(drawer)) continue;
    scanSkillsDir(join(root, drawer, "skills"), scope, drawer, scan);
    if (scan.remaining?.size === 0) return;
  }

  // Claude keeps the skills of the signed-in claude.ai account one level deeper.
  const accounts =
    root === scan.homeDir && possible(".claude") ? entriesIn(join(root, SYNCED_DRAWER)) : null;
  for (const account of accounts ?? []) {
    if (!account.isDirectory() && !account.isSymbolicLink()) continue;
    const drawer = `${SYNCED_DRAWER}/${account.name}`;
    scanSkillsDir(join(root, drawer), scope, drawer, scan);
  }

  if (scan.remaining?.size === 0) return;
  for (const [drawer, folder] of PLUGIN_WALK_ROOTS) {
    if (!possible(drawer)) continue;
    const abs = join(root, drawer, folder);
    if (!existsSync(abs) || (scope === "project" && !realChild(root, abs))) continue;
    const plugins = drawer === ".claude" ? claudePlugins(root, projectDir) : null;
    const active = plugins && new Set(plugins.map((p) => p.path));
    walkPluginTree(abs, drawer + "/" + folder, scope, scan, 0, active);
    if (scan.remaining?.size === 0) return;
  }

  const custom = scan.remaining ? drawerNames(root) : drawers;
  for (const drawer of custom ?? []) {
    if (Object.hasOwn(agents, drawer) || (scope === "system" && SKIP_HOME_DOTDIRS.has(drawer)))
      continue;
    scanSkillsDir(join(root, drawer, "skills"), scope, drawer, scan);
    if (scan.remaining?.size === 0) return;
  }
}

function scanPaths(opts: InventoryOptions, options: ScanOptions) {
  const projectDir = resolve(opts.projectDir);
  const homeDir = resolveHomeDir(opts.homeDir);
  const scan: Scan = {
    projectDir,
    homeDir,
    managed: loadManagedNames(projectDir, options.lock),
    skills: [],
    remaining: options.ids && new Set(options.ids),
    names: options.names,
    includeFiles: options.includeFiles ?? true,
    verified: options.verified,
    contents: new Map(),
  };
  scanRoot(projectDir, "project", scan, projectDir);
  if (homeDir !== projectDir && scan.remaining?.size !== 0) {
    scanRoot(homeDir, "system", scan, projectDir);
  }
  return { projectDir, homeDir, skills: scan.skills, body: scan.body };
}

export function scanInstalledSkills(opts: InventoryOptions, options: ScanOptions = {}): Inventory {
  const { projectDir, homeDir, skills } = scanPaths(opts, options);
  skills.sort((a, b) => {
    if (a.scope !== b.scope) return a.scope === "project" ? -1 : 1;
    if (a.drawer !== b.drawer) return a.drawer.localeCompare(b.drawer);
    return a.name.localeCompare(b.name);
  });

  const drawerMap = new Map<string, DrawerCount>();
  for (const skill of skills) {
    const key = `${skill.scope}:${skill.drawer}`;
    const existing = drawerMap.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      drawerMap.set(key, {
        id: key,
        label: drawerLabel(skill.drawer),
        scope: skill.scope,
        count: 1,
      });
    }
  }

  return {
    projectDir,
    homeDir,
    skills,
    drawers: [...drawerMap.values()],
  };
}

const AGENT_LABELS: Record<string, string> = {
  ".agents": "Shared",
  ".claude": "Claude Code",
  ".codex": "Codex",
  ".cursor": "Cursor",
  ".gemini": "Gemini CLI",
  ".github": "Copilot",
  ".opencode": "OpenCode",
  ".windsurf": "Windsurf",
  ".kiro": "Kiro",
  ".kilocode": "Kilo Code",
  ".codebuddy": "CodeBuddy",
  ".roo": "Roo Code",
};

// These agents load .agents/skills themselves, so they need no link of their own.
const READS_SHARED = new Set([".codex", ".cursor", ".gemini", ".github", ".opencode"]);

// Their global skills live outside ~/<drawer>/skills, so a link there would do nothing.
const PROJECT_ONLY = new Set([".github", ".opencode", ".windsurf", ".agent"]);

export function agentLabel(drawer: string): string {
  const name = drawer.replace(/^\./, "");
  return AGENT_LABELS[drawer] || name.charAt(0).toUpperCase() + name.slice(1);
}

/** What installs and updates the skills of a drawer, when it is not the user. */
export function pluginName(drawer: string): string | null {
  if (drawer.startsWith(SYNCED_DRAWER)) return "claude.ai";
  const parts = drawer.split("/");
  const root = parts.findIndex((part) => part === "plugins" || part === "extensions");
  if (root < 1) return null;
  const rest = parts.slice(root + 1);
  // cache/<marketplace>/<plugin>/<version> and synced/<account>/<plugin>~<revision>
  const name = ["cache", "synced"].includes(rest[0]) ? rest[2] || rest.at(-1) : rest[0];
  return (name || "plugin").replace(/~[^~]*$/, "");
}

function placementRank(skill: InstalledSkill): number {
  if (skill.broken) return 3;
  if (skill.kind === "symlink") return 2;
  return skill.drawer === ".agents" ? 0 : 1;
}

type LockEntry = Partial<Record<"source" | "installedAt" | "updatedAt", unknown>>;

interface Metadata {
  skills?: Record<string, LockEntry>;
  author?: string | { name?: unknown };
  version?: unknown;
  license?: unknown;
}

function readJsonFile(path: string): Metadata | null {
  try {
    return JSON.parse(readRegularFile(path, 8 * 1024 * 1024).toString("utf8"));
  } catch {
    return null;
  }
}

function originOf(
  skill: InstalledSkill,
  locks: Partial<Record<SkillScope, Metadata | null>>,
  root: string,
  manifests: Map<string, Metadata | null>,
) {
  const { frontmatter, drawer } = skill;
  const metadata = Object.fromEntries(
    [...(frontmatter.metadata || "").matchAll(/^([\w-]+):\s*(.+)$/gm)].map(([, key, value]) => [
      key,
      value.trim().replace(/^(["'])(.*)\1$/, "$2"),
    ]),
  );
  let manifest;
  if (pluginName(drawer)) {
    const path = join(root, drawer, drawer.split("/")[0] + "-plugin", "plugin.json");
    if (!manifests.has(path)) manifests.set(path, readJsonFile(path));
    manifest = manifests.get(path);
  }
  // Both lockfiles only describe skills stored in .agents/skills.
  const entries = drawer === ".agents" ? locks[skill.scope]?.skills : null;
  const name = basename(skill.path);
  const entry: LockEntry = (entries && Object.hasOwn(entries, name) && entries[name]) || {};
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : null);

  const source = text(entry.source);
  const repo = source && /^[\w.-]+\/[\w.-]+$/.test(source) ? source : null;
  const author =
    text(frontmatter.author) ||
    text(metadata.author) ||
    (typeof manifest?.author === "object" && text(manifest.author?.name)) ||
    text(manifest?.author);
  return {
    creator: repo?.split("/")[0] || author?.replace(/^https:\/\/github\.com\//, "") || null,
    repo,
    version: text(frontmatter.version) || text(metadata.version) || text(manifest?.version) || null,
    license: text(frontmatter.license) || text(manifest?.license),
    installedAt: text(entry.installedAt),
    updatedAt: text(entry.updatedAt),
  };
}

// Group real files and links before adding display-only metadata. Mutations
// use exactly the same primary placement as the library, without loading
// other scopes' lockfiles, plugin manifests or Claude settings.
function groupPlacements(skills: InstalledSkill[]) {
  const groups = Map.groupBy(skills, (skill) =>
    JSON.stringify([skill.scope, pluginName(skill.drawer) && skill.drawer, basename(skill.path)]),
  );
  for (const placements of groups.values())
    placements.sort((a, b) => placementRank(a) - placementRank(b));
  return groups.values();
}

interface LibraryMetadata {
  projectLock?: Metadata | null;
  plugins?: NonNullable<ReturnType<typeof claudePlugins>>;
}

export function buildLibrary(
  skills: InstalledSkill[],
  opts: InventoryOptions,
  { projectLock, plugins }: LibraryMetadata = {},
): LibrarySkill[] {
  if (!skills.length) return [];
  const home = resolveHomeDir(opts.homeDir);
  const project = resolve(opts.projectDir);
  const locks: Partial<Record<SkillScope, Metadata | null>> = { project: projectLock };
  const manifests = new Map<string, Metadata | null>();
  let isHidden: ReturnType<typeof hiddenSyncedSkills> | undefined;
  return [...groupPlacements(skills)]
    .map((placements) => {
      const [source] = placements;
      if (source.drawer === ".agents" && locks[source.scope] === undefined)
        locks[source.scope] = readJsonFile(
          source.scope === "project"
            ? join(project, "skills-lock.json")
            : join(home, ".agents", ".skill-lock.json"),
        );
      const plugin = pluginName(source.drawer);
      if (plugin) plugins ??= claudePlugins(home, project) ?? [];
      const owner = plugin && plugins?.find((p) => isInside(p.path, source.path));
      if (!owner && plugin === "claude.ai") isHidden ??= hiddenSyncedSkills(home, project);
      return {
        id: source.id,
        name: source.name,
        folder: basename(source.path),
        description: source.description,
        scope: source.scope,
        plugin,
        pluginId: owner ? owner.id : null,
        enabled: owner ? owner.enabled : plugin !== "claude.ai" || !isHidden?.(source.name),
        tokens: source.tokens,
        broken: source.broken,
        origin: originOf(source, locks, source.scope === "project" ? project : home, manifests),
        placements: placements.map(({ id, drawer, path, kind, broken }) => ({
          id,
          drawer,
          path,
          kind,
          broken,
        })),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Agents present on this machine or in this project, with the scopes a skill can be linked in. */
export function agentTargets(skills: InstalledSkill[], opts: InventoryOptions): AgentTarget[] {
  const home = resolveHomeDir(opts.homeDir);
  const seen = new Set(
    skills.filter((s) => !pluginName(s.drawer)).map((s) => `${s.scope}:${s.drawer}`),
  );
  const drawers = new Set([
    ".agents",
    ...knownDrawers.filter((d) => !PROJECT_ONLY.has(d) && existsSync(join(home, d))),
    ...[...seen].map((key) => key.slice(key.indexOf(":") + 1)),
  ]);
  return [...drawers]
    .map((drawer) => ({
      drawer,
      label: agentLabel(drawer),
      readsShared: READS_SHARED.has(drawer),
      scopes: (["project", "system"] as const).filter(
        (scope) =>
          scope === "project" || !PROJECT_ONLY.has(drawer) || seen.has(`${scope}:${drawer}`),
      ),
    }))
    .sort(
      (a, b) =>
        Number(b.drawer === ".agents") - Number(a.drawer === ".agents") ||
        a.label.localeCompare(b.label),
    );
}

const placementOptions = { includeFiles: false, lock: null };

// Most desk actions address one opaque ID. Resolve it first, then read only
// the same-name placements needed to verify that it is still the primary one.
// Bulk actions retain the single full scan.
function selectedPlacements(opts: InventoryOptions, ids: string[]) {
  if (ids.length !== 1) return scanInstalledSkills(opts, placementOptions).skills;
  const [skill] = scanPaths(opts, { ...placementOptions, ids: new Set(ids) }).skills;
  if (!skill) return [];
  return scanInstalledSkills(opts, {
    ...placementOptions,
    names: new Set([basename(skill.path)]),
  }).skills;
}

/** Give one agent access to a skill with a link, or take that link away. Never touches files. */
export function setSkillAgent(
  id: string,
  drawer: string,
  enabled: boolean,
  opts: InventoryOptions,
): void {
  const skills = selectedPlacements(opts, [id]);
  const skill = groupPlacements(skills).find(([first]) => first.id === id)?.[0];
  if (!skill) throw new Error("Skill not found. Reload and try again");
  const plugin = pluginName(skill.drawer);
  if (plugin) throw new Error("Managed by " + plugin);
  const findTarget = (items: InstalledSkill[]) =>
    agentTargets(items, opts).find((a) => a.drawer === drawer && a.scopes.includes(skill.scope));
  // An agent may only be known from other skills in this project.
  const target =
    findTarget(skills) ?? findTarget(scanInstalledSkills(opts, placementOptions).skills);
  if (!target) throw new Error("Unknown agent: " + drawer);

  const root = skill.scope === "project" ? resolve(opts.projectDir) : resolveHomeDir(opts.homeDir);
  const path = join(root, drawer, "skills", basename(skill.path));
  checkDrawer(root, drawer);
  const stat = lstatSync(path, { throwIfNoEntry: false });

  if (!enabled) {
    if (!stat) return;
    if (!stat.isSymbolicLink())
      throw new Error(`${target.label} has its own files, not a link. Uninstall that copy instead`);
    if (path !== skill.path && !pointsToSkill(path, skill.path))
      throw new Error("Existing agent skill protected: " + path);
    unlinkSync(path);
    return;
  }
  if (skill.broken) throw new Error("The original files are missing");
  if (stat) {
    if (!stat.isSymbolicLink() || existsSync(path)) return;
    unlinkBrokenLink(path);
  }
  const source = skill.path;
  mkdirSync(dirname(path), { recursive: true });
  const isFile = statSync(source).isFile();
  // Directory junctions work on Windows without extra permissions, but need absolute targets.
  if (process.platform === "win32" && !isFile) symlinkSync(realpathSync(source), path, "junction");
  else
    symlinkSync(
      relative(realpathSync(dirname(path)), realpathSync(source)),
      path,
      isFile ? "file" : "dir",
    );
}

/** Remove skills completely: the original first, then whatever links or copies remain. */
export function uninstallSkills(ids: string[], opts: InventoryOptions): RemoveResult {
  if (!ids.length) return { removed: [], errors: [] };
  const skills = selectedPlacements(opts, ids);
  const library = new Map([...groupPlacements(skills)].map((group) => [group[0].id, group]));
  return removeSelection(new Set(ids), opts, "uninstall", (id) => {
    const group = library.get(id);
    if (!group) throw new Error("Skill not found. Reload and try again");
    const plugin = pluginName(group[0].drawer);
    if (plugin) throw new Error("Managed by " + plugin);
    return group;
  });
}

export function findInstalledSkill(id: string, opts: InventoryOptions): InstalledSkill | null {
  return scanPaths(opts, { ids: new Set([id]) }).skills[0] ?? null;
}

export function readSkillDetail(id: string, opts: InventoryOptions): SkillDetail | null {
  const { body, skills } = scanPaths(opts, { ids: new Set([id]) });
  return skills[0] ? { ...skills[0], body: body ?? "" } : null;
}

export function readSkillFile(id: string, relPath: string, opts: InventoryOptions) {
  const path = relPath.replaceAll("\\", "/");
  const parts = path.split("/");
  if (
    parts.some(
      (part) => !part || part.startsWith(".") || SKIP_DIRS.has(part) || /[:\p{Cc}]/u.test(part),
    )
  ) {
    return null;
  }
  const skill = findInstalledSkill(id, opts);
  if (!skill || skill.broken || skill.kind === "file") return null;
  const file = realChild(skill.path, join(skill.path, ...parts));
  if (!file) return null;
  try {
    const target = relative(realpathSync.native(skill.path), file);
    if (target.split(sep).some((part) => part.startsWith(".") || SKIP_DIRS.has(part))) return null;
    const content = readRegularFile(file, MAX_BODY_CHARS * 4, true)
      .toString("utf8")
      .slice(0, MAX_BODY_CHARS);
    return { path, content, files: skill.files };
  } catch {
    return null;
  }
}

export function isSafeSkillPath(skillPath: string, opts: InventoryOptions): boolean {
  const projectDir = resolve(opts.projectDir);
  const homeDir = resolve(opts.homeDir || homedir());
  const abs = resolve(skillPath);
  return [projectDir, homeDir].some((root) => {
    if (!isInside(root, abs)) return false;
    const parts = relative(root, abs).split(sep);
    return parts.length === 3 && parts[0].startsWith(".") && parts[1] === "skills";
  });
}

function removeProjectAgentLinks(
  projectDir: string,
  drawers: string[],
  name: string,
  canonical: string,
  hash?: string,
) {
  for (const drawer of drawers) {
    const path = join(projectDir, drawer, "skills", name);
    try {
      if (!checkDrawer(projectDir, drawer)) continue;
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink() && pointsToSkill(path, canonical)) rmSync(path, { force: true });
      else if (hash && stat?.isDirectory() && inspectBundle(path)?.hash === hash)
        rmSync(path, { force: true, recursive: true });
    } catch {
      /* Leave unrelated or inaccessible agent copies alone. */
    }
  }
}

export interface RemoveResult {
  removed: string[];
  errors: { id: string; error: string }[];
}

function unlinkBrokenLink(path: string) {
  // Recheck the entry after confirmation. A permission or I/O error is not a missing target.
  if (!lstatSync(path).isSymbolicLink()) throw new Error("No longer a link");
  try {
    statSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "ELOOP") throw error;
    unlinkSync(path);
    return;
  }
  throw new Error("Link target now exists");
}

function checkPlacement(skill: InstalledSkill, opts: InventoryOptions) {
  const plugin = pluginName(skill.drawer);
  const root = skill.scope === "project" ? resolve(opts.projectDir) : resolveHomeDir(opts.homeDir);
  if (!isInside(realpathSync.native(root), realpathSync.native(dirname(skill.path))))
    throw new Error("Outside project or home");
  if (plugin) throw new Error("Managed by " + plugin);
  if (!isSafeSkillPath(skill.path, opts))
    throw new Error("refusing to delete path outside a skills drawer");
  checkDrawer(root, skill.drawer);
  const stat = lstatSync(skill.path);
  const sameKind =
    skill.kind === "symlink"
      ? stat.isSymbolicLink() && readlinkSync(skill.path) === skill.linkTarget
      : skill.kind === "file"
        ? stat.isFile()
        : stat.isDirectory() && existsSync(join(skill.path, "SKILL.md"));
  if (!sameKind) throw new Error("Skill changed. Reload and try again");

  return stat;
}

function removeCopy(skill: InstalledSkill, opts: InventoryOptions, hash?: string) {
  const stat = checkPlacement(skill, opts);
  if (
    hash &&
    !stat.isSymbolicLink() &&
    (!stat.isDirectory() || inspectBundle(skill.path)?.hash !== hash)
  )
    throw new Error("Local changes protected: " + skill.path);
  if (stat.isDirectory()) rmSync(skill.path, { recursive: true });
  else unlinkSync(skill.path);
}

type RemoveMode = "uninstall" | "broken-links";

/** Publish removals before unlinking agent copies. An edited skill fails
 * independently; a failed lock replacement restores every staged original. */
function removeSelection(
  ids: ReadonlySet<string>,
  opts: InventoryOptions,
  mode: RemoveMode,
  placementsFor: (id: string) => InstalledSkill[],
  reviewedPins?: ReadonlyMap<string, string | undefined>,
): RemoveResult {
  const root = resolve(opts.projectDir);
  const batch = new ProjectEdits(root);
  let agentDrawers: string[] | undefined;
  const pending = new Map<string, { name: string; finish: () => void }>();
  const errors = new Map<string, string>();
  for (const id of ids) {
    try {
      const placements = placementsFor(id);
      const first = placements[0];
      if (mode === "broken-links") {
        const base = first.scope === "project" ? root : resolveHomeDir(opts.homeDir);
        if (!isInside(realpathSync.native(base), realpathSync.native(dirname(first.path))))
          throw new Error("Outside project or home");
        unlinkBrokenLink(first.path);
        continue;
      }

      const shared = placements.find((p) => p.scope === "project" && p.drawer === ".agents");
      const original = shared ?? first;
      const name = basename(original.path);
      const copies = placements.filter((p) => p !== original);
      const lock = shared ? batch.lock : null;
      const record = lock && Object.hasOwn(lock.skills, name) ? lock.skills[name] : null;
      const managed = record?.sourceType === "autoskills-registry";
      const hash = managed ? lockedBundleHash(lock, name) : undefined;
      if (reviewedPins && (!managed || !hash || reviewedPins.get(name) !== hash))
        throw new Error("Locked version changed since review. Review the plan again.");
      const finish = () => {
        if (shared) {
          // Discover installed agents once. Revalidate each directory before deletion.
          agentDrawers ??= knownDrawers.filter(
            (d) => d !== ".agents" && existsSync(join(root, d, "skills")),
          );
          removeProjectAgentLinks(root, agentDrawers, name, shared.path, hash);
        }
        for (const copy of copies) {
          if (lstatSync(copy.path, { throwIfNoEntry: false })) removeCopy(copy, opts, hash);
        }
      };
      if (!record) {
        removeCopy(original, opts);
        finish();
        continue;
      }

      batch.stage(name, (temp, undo) => {
        checkPlacement(original, opts);
        if (managed && (hash || lock?.version === 2)) {
          const portable = lock?.version === 2 && !!record.bundleHash;
          const current = inspectBundle(original.path, portable);
          if (
            !current ||
            current.hash !== hash ||
            (portable && current.portableHash !== record.computedHash)
          )
            throw new Error("Local changes protected");
        }
        // Independent copies may have been edited on hosts without symlink privileges.
        if (managed)
          for (const copy of copies) {
            checkPlacement(copy, opts);
            if (copy.kind === "symlink") {
              if (!pointsToSkill(copy.path, original.path))
                throw new Error("Existing agent skill protected: " + copy.path);
              continue;
            }
            if (!hash || copy.kind !== "folder" || inspectBundle(copy.path)?.hash !== hash)
              throw new Error("Local changes protected: " + copy.path);
          }
        backUp(original.path, join(temp, "original"), undo);
        return null;
      });
      pending.set(id, { name, finish });
    } catch (error) {
      errors.set(id, (error as Error).message);
    }
  }

  const failures = batch.commit();
  for (const [id, { name, finish }] of pending) {
    const error = failures.get(name);
    if (error) errors.set(id, error);
    else
      try {
        finish();
      } catch (error) {
        errors.set(id, (error as Error).message);
      }
  }
  const result: RemoveResult = { removed: [], errors: [] };
  for (const id of ids) {
    const error = errors.get(id);
    if (error) result.errors.push({ id, error });
    else result.removed.push(id);
  }
  return result;
}

export function removeInstalledSkills(
  ids: string[],
  opts: InventoryOptions,
  mode: RemoveMode = "uninstall",
  reviewedPins?: ReadonlyMap<string, string | undefined>,
): RemoveResult {
  const wanted = new Set(ids);
  const { skills } = scanPaths(opts, { ids: wanted, includeFiles: false, lock: null });
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  return removeSelection(
    wanted,
    opts,
    mode,
    (id) => {
      const skill = byId.get(id);
      if (!skill) throw new Error("skill not found");
      return [skill];
    },
    reviewedPins,
  );
}

export function resolveHomeDir(homeDir?: string): string {
  return resolve(homeDir || homedir());
}

/** @internal */
export function _isInside(parent: string, child: string): boolean {
  return isInside(parent, child);
}
