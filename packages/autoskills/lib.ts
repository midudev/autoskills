import { existsSync, readdir, readdirSync, type Dirent } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";
import { realChild, readRegularFile } from "./files.ts";
import { homedir } from "node:os";

import type { Technology, ComboSkill, ConfigFileContentBlock } from "./skills-map.ts";

export {
  SKILLS_MAP,
  COMBO_SKILLS_MAP,
  FRONTEND_PACKAGES,
  FRONTEND_BONUS_SKILLS,
  WEB_FRONTEND_EXTENSIONS,
  AGENT_FOLDER_MAP,
} from "./skills-map.ts";

export type { Technology, ComboSkill, ConfigFileContentBlock } from "./skills-map.ts";

import {
  SKILLS_MAP,
  COMBO_SKILLS_MAP,
  FRONTEND_PACKAGES,
  FRONTEND_BONUS_SKILLS,
  WEB_FRONTEND_EXTENSIONS,
  AGENT_FOLDER_MAP,
} from "./skills-map.ts";

// ── Internal Constants ───────────────────────────────────────

export const AGENT_FOLDER_ENTRIES = Object.entries(AGENT_FOLDER_MAP);

const SCAN_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "vendor",
  ".next",
  "dist",
  "build",
  ".output",
  ".nuxt",
  ".svelte-kit",
  "__pycache__",
  ".cache",
  "coverage",
  ".turbo",
  ".terraform",
  "var",
  "bin",
  "obj",
  ".vs",
]);

// The settings lookup uses the first readable settings file in this order.
const GRADLE_SCAN_ROOT_FILES = [
  "build.gradle.kts",
  "build.gradle",
  "settings.gradle.kts",
  "settings.gradle",
  "gradle/libs.versions.toml",
];

const DOTNET_SCAN_ROOT_FILES = [
  "global.json",
  "NuGet.Config",
  "Directory.Build.props",
  "Directory.Packages.props",
];

// ── Gradle Scanning ──────────────────────────────────────────

export function parseSettingsGradleModules(content: string): string[] {
  const modules: string[] = [];
  const includeRe = /include\s*\(?\s*([^)]+)/g;
  let includeMatch;
  while ((includeMatch = includeRe.exec(content)) !== null) {
    const args = includeMatch[1];
    const quotedRe = /['"]([^'"]+)['"]/g;
    let quotedMatch;
    while ((quotedMatch = quotedRe.exec(args)) !== null) {
      modules.push(quotedMatch[1].replace(/^:/, "").replace(/:/g, "/"));
    }
  }
  return modules;
}

// ── Project File Scanning ────────────────────────────────────

function manifest(dir: string, file: string): string | null {
  const path = join(dir, file);
  if (!existsSync(path)) return null;
  const target = realChild(dir, path);
  if (!target) return null;
  try {
    return readRegularFile(target, 4 * 1024 * 1024).toString("utf8");
  } catch {
    return null;
  }
}

function isWebFile(name: string) {
  const dot = name.lastIndexOf(".");
  return name.endsWith(".blade.php") || (dot >= 0 && WEB_FRONTEND_EXTENSIONS.has(name.slice(dot)));
}

function descend(entry: Dirent) {
  return entry.isDirectory() && !entry.name.startsWith(".") && !SCAN_SKIP_DIRS.has(entry.name);
}

function entriesIn(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
}

interface FileSignals {
  names: Set<string> | null;
  extensions: Set<string>;
  frontend: boolean;
  gradle: Set<string>;
  dotNet: Set<string>;
  sourceFiles: string[];
}

// Both the synchronous library API and the concurrent CLI drive the same
// traversal. Yield just the next directory to read, never the whole tree.
type DirectoryWalk<T = void> = Generator<string, T, Dirent[] | null>;

// Index only signals used by the detectors. Each directory is listed once per
// project, and the next invocation (including a Desk refresh) sees new files.
function* projectFiles(dir: string, excluded: Set<string>): DirectoryWalk<FileSignals> {
  const root = yield dir;
  const names = root && new Set(root.map((entry) => entry.name.toLowerCase()));
  const extensions = new Set<string>();
  const dotNet = new Set(DOTNET_SCAN_ROOT_FILES);
  const gradle = new Set(GRADLE_SCAN_ROOT_FILES);
  const sources = new Map(["src", "server", "app"].map((name) => [name, [] as string[]]));
  let frontend = false;

  function* visit(
    base: string,
    entries: Dirent[],
    depth: number,
    section?: string[],
    signals = true,
  ): DirectoryWalk {
    for (const entry of entries) {
      const name = entry.name;
      // Preserve source evidence order and budget even when src is listed last.
      if (section && section.length < 60) {
        section.push(entry.isFile() && /\.[cm]?[jt]sx?$/.test(name) ? join(dir, base, name) : "");
      }
      if (entry.isFile()) {
        if (!signals) continue;
        const lower = name.toLowerCase();
        const dot = lower.lastIndexOf(".");
        if (dot >= 0) {
          const ext = lower.slice(dot);
          if (extensionRules.has(ext)) extensions.add(ext);
        }
        if (depth <= 3 && isWebFile(name)) frontend = true;
        if (/\.(slnx?|[cf]sproj|vbproj)$/.test(lower) || lower === "directory.build.props") {
          dotNet.add(join(base, name));
        }
        if (depth === 1 && (lower === "build.gradle" || lower === "build.gradle.kts")) {
          gradle.add(join(base, lower));
        }
      } else if (depth < 4 && entry.isDirectory() && !name.startsWith(".")) {
        // Source hints historically include e.g. src/bin. Keep this evidence
        // without using generated or vendored files as technology signals.
        const childSignals = signals && !SCAN_SKIP_DIRS.has(name);
        const hints = depth ? section : sources.get(name);
        if (
          !childSignals &&
          (!hints || hints.length >= 60 || ["node_modules", "dist", "build"].includes(name))
        )
          continue;
        const child = join(base, name);
        const path = join(dir, child);
        if (!excluded.has(path)) {
          yield* visit(child, (yield path) ?? [], depth + 1, hints, childSignals);
        }
      }
    }
  }

  yield* visit("", root ?? [], 0);
  return {
    names,
    extensions,
    frontend,
    gradle,
    dotNet,
    sourceFiles: [...sources.values()].flat().slice(0, 60).filter(Boolean),
  };
}

export function hasWebFrontendFiles(
  projectDir: string,
  maxDepth: number = 3,
  excluded?: Set<string>,
): boolean {
  function scan(dir: string, depth: number): boolean {
    if (excluded?.has(dir) && depth) return false;
    return (entriesIn(dir) ?? []).some((entry) =>
      entry.isFile()
        ? isWebFile(entry.name)
        : depth < maxDepth && descend(entry) && scan(join(dir, entry.name), depth + 1),
    );
  }
  return scan(projectDir, 0);
}

// ── Workspace Resolution ──────────────────────────────────────

function parsePnpmWorkspaceYaml(content: string): string[] {
  const lines = content.split("\n");
  const patterns: string[] = [];
  let inPackages = false;

  for (const raw of lines) {
    const line = raw.trim();
    if (line === "packages:" || line === "packages :") {
      inPackages = true;
      continue;
    }
    if (inPackages) {
      if (line.startsWith("- ")) {
        patterns.push(
          line
            .slice(2)
            .trim()
            .replace(/^['"]|['"]$/g, ""),
        );
      } else if (line !== "" && !line.startsWith("#")) {
        break;
      }
    }
  }

  return patterns;
}

function expandWorkspacePatterns(projectDir: string, patterns: string[]): string[] {
  const dirs: string[] = [];

  for (const pattern of new Set(patterns)) {
    if (typeof pattern !== "string" || isAbsolute(pattern) || pattern.includes("\0")) continue;
    if (pattern.includes("*")) {
      const parent = join(projectDir, pattern.replace(/\/?\*.*$/, ""));
      if (resolve(parent) !== resolve(projectDir) && !realChild(projectDir, parent)) continue;
      let entries: Dirent[];
      try {
        entries = readdirSync(parent, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || SCAN_SKIP_DIRS.has(entry.name) || entry.name.startsWith("."))
          continue;
        const wsDir = join(parent, entry.name);
        if (existsSync(join(wsDir, "package.json"))) {
          dirs.push(wsDir);
        }
      }
    } else {
      const wsDir = join(projectDir, pattern);
      if (realChild(projectDir, wsDir) && existsSync(join(wsDir, "package.json"))) {
        dirs.push(wsDir);
      }
    }
  }

  return dirs;
}

interface PreloadedManifests {
  pkg?: Record<string, unknown> | null;
}

export function resolveWorkspaces(projectDir: string, preloaded?: PreloadedManifests): string[] {
  const pnpm = manifest(projectDir, "pnpm-workspace.yaml");
  if (pnpm) {
    const patterns = parsePnpmWorkspaceYaml(pnpm);
    if (patterns.length) return expandWorkspacePatterns(projectDir, patterns);
  }

  const pkg = preloaded?.pkg !== undefined ? preloaded.pkg : readPackageJson(projectDir);
  if (pkg) {
    const ws = (pkg as Record<string, unknown>).workspaces;
    const patterns = Array.isArray(ws)
      ? (ws as string[])
      : Array.isArray((ws as Record<string, unknown>)?.packages)
        ? (ws as Record<string, string[]>).packages
        : null;
    if (patterns && patterns.length > 0) {
      return expandWorkspacePatterns(projectDir, patterns);
    }
  }

  return [];
}

// ── Detection ─────────────────────────────────────────────────

export function readGemfile(dir: string): string[] {
  const content = manifest(dir, "Gemfile");
  if (!content) return [];
  const gems: string[] = [];
  const gemRegex = /^\s*gem\s+['"]([^'"]+)['"]/gm;
  let match;
  while ((match = gemRegex.exec(content)) !== null) {
    gems.push(match[1]);
  }
  return gems;
}

export function readPackageJson(dir: string): Record<string, unknown> | null {
  try {
    const content = manifest(dir, "package.json");
    const pkg = content ? JSON.parse(content) : null;
    return pkg && typeof pkg === "object" && !Array.isArray(pkg) ? pkg : null;
  } catch {
    return null;
  }
}

export function packageSection(pkg: Record<string, unknown> | null, key: string) {
  const value = pkg?.[key];
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function getAllPackageNames(pkg: Record<string, unknown> | null): string[] {
  return [
    ...Object.keys(packageSection(pkg, "dependencies")),
    ...Object.keys(packageSection(pkg, "devDependencies")),
  ];
}

// Index the static rules once. Each project only needs to look up the signals
// it actually contains. Several technologies can share a file or extension.
function indexRule<T>(index: Map<string, T[]>, key: string, rule: T) {
  const rules = index.get(key);
  if (rules) rules.push(rule);
  else index.set(key, [rule]);
}

function rootKey(file: string) {
  const slash = file.search(/[\\/]/);
  return (slash < 0 ? file : file.slice(0, slash)).toLowerCase();
}

const packageRules = new Map<string, Technology[]>();
const patternRules: { tech: Technology; patterns: RegExp[] }[] = [];
const configRules = new Map<string, { tech: Technology; file: string }[]>();
const extensionRules = new Map<string, Technology[]>();
const gemRules = new Map<string, Technology[]>();
type ContentRule = { tech: Technology; block: ConfigFileContentBlock };
const namedRules = new Map<string, ContentRule[]>();
const gradleRules: ContentRule[] = [];
const dotNetRules: ContentRule[] = [];
for (const tech of SKILLS_MAP) {
  const { packages, packagePatterns, configFiles, fileExtensions, gems } = tech.detect;
  for (const name of packages ?? []) indexRule(packageRules, name, tech);
  if (packagePatterns) patternRules.push({ tech, patterns: packagePatterns });
  for (const file of configFiles ?? []) indexRule(configRules, rootKey(file), { tech, file });
  for (const ext of fileExtensions ?? []) indexRule(extensionRules, ext.toLowerCase(), tech);
  for (const gem of gems ?? []) indexRule(gemRules, gem, tech);
  const blocks = tech.detect.configFileContent;
  if (!blocks) continue;
  for (const block of Array.isArray(blocks) ? blocks : [blocks]) {
    const rule = { tech, block };
    if (block.scanGradleLayout) gradleRules.push(rule);
    else if (block.scanDotNetLayout) dotNetRules.push(rule);
    else {
      for (const file of block.files ?? []) indexRule(namedRules, file, rule);
    }
  }
}

function activeMSBuild(content: string) {
  return (
    content
      .replace(/<!--[\s\S]*?-->/g, "")
      // Ignore literal false conditions without evaluating MSBuild expressions.
      .replace(
        /<(PropertyGroup|ItemGroup|UseWindowsForms|Reference)(?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s+Condition\s*=\s*(?:"\s*false\s*"|'\s*false\s*')(?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*(?:\/>|>[\s\S]*?<\/\1\s*>)/gi,
        "",
      )
  );
}

function detectTechnologiesInDir(
  dir: string,
  pkg: Record<string, unknown> | null,
  { names, extensions, frontend, gradle, dotNet, sourceFiles }: FileSignals,
) {
  const allDepsArray = getAllPackageNames(pkg);
  const matched = new Set<Technology>();

  function possible(file: string) {
    return !names || names.has(rootKey(file));
  }

  function match(index: Map<string, Technology[]>, keys: Iterable<string>) {
    for (const key of keys) {
      const rules = index.get(key);
      if (rules) for (const tech of rules) matched.add(tech);
    }
  }
  match(packageRules, allDepsArray);
  match(extensionRules, extensions);
  for (const { tech, patterns } of patternRules) {
    if (!matched.has(tech) && patterns.some((p) => allDepsArray.some((name) => p.test(name))))
      matched.add(tech);
  }
  for (const name of names ?? configRules.keys()) {
    const rules = configRules.get(name);
    if (!rules) continue;
    for (const { tech, file } of rules)
      if (!matched.has(tech) && existsSync(join(dir, file))) matched.add(tech);
  }
  if (possible("Gemfile")) match(gemRules, readGemfile(dir));

  function checkContent(file: string, rules: ContentRule[]) {
    const content = manifest(dir, file);
    if (content === null) return null;
    let xml: string | undefined;
    for (const { tech, block } of rules) {
      if (matched.has(tech)) continue;
      if (
        block.patterns.some((pattern) => {
          if (typeof pattern === "string") return content.includes(pattern);
          if (!block.scanDotNetLayout) return pattern.test(content);
          xml ??= activeMSBuild(content);
          return pattern.test(xml);
        })
      )
        matched.add(tech);
    }
    return content;
  }

  const pending = ({ tech }: ContentRule) => !matched.has(tech);
  for (const [file, rules] of namedRules) {
    if (possible(file) && rules.some(pending)) checkContent(file, rules);
  }
  for (const file of dotNet) {
    if (!possible(file)) continue;
    if (!dotNetRules.some(pending)) break;
    checkContent(file, dotNetRules);
  }
  let hasKotlinSettings = false;
  for (const file of gradle) {
    if (!possible(file)) continue;
    if (!gradleRules.some(pending)) break;
    const content = checkContent(file, gradleRules);
    if (content === null) continue;
    // Kotlin settings precede Groovy settings. Append declared modules to
    // this same ordered set, so a discovered build file is read only once.
    if (file === "settings.gradle.kts") hasKotlinSettings = true;
    else if (file !== "settings.gradle" || hasKotlinSettings) continue;
    for (const module of parseSettingsGradleModules(content)) {
      if (isAbsolute(module) || module.split(/[\\/]/).includes("..")) continue;
      gradle.add(join(module, "build.gradle.kts"));
      gradle.add(join(module, "build.gradle"));
    }
  }
  const detected = SKILLS_MAP.filter((tech) => matched.has(tech));
  const isFrontendByPackages = allDepsArray.some((p) => FRONTEND_PACKAGES.has(p));
  const isFrontendByFiles = !isFrontendByPackages && frontend;

  return { detected, isFrontendByPackages, isFrontendByFiles, sourceFiles };
}

export interface DetectResult {
  detected: Technology[];
  isFrontend: boolean;
  combos: ComboSkill[];
}

export function workspaceDirs(projectDir: string, preloaded?: PreloadedManifests) {
  return [...new Set(resolveWorkspaces(projectDir, preloaded))];
}

function planScans(projectDir: string) {
  const rootPkg = readPackageJson(projectDir);
  const workspaces = workspaceDirs(projectDir, { pkg: rootPkg });
  const excluded = new Set(workspaces);
  return [projectDir, ...workspaces].map((dir) => ({
    dir,
    pkg: dir === projectDir ? rootPkg : readPackageJson(dir),
    walk: projectFiles(dir, excluded),
  }));
}

type ProjectScan = ReturnType<typeof planScans>[number];

function finishScan({ dir, pkg }: ProjectScan, files: FileSignals) {
  const result = detectTechnologiesInDir(dir, pkg, files);
  return {
    dir,
    pkg,
    detected: result.detected,
    combos: detectCombos(result.detected.map((t) => t.id)),
    sourceFiles: result.sourceFiles,
    isFrontend: result.isFrontendByPackages || result.isFrontendByFiles,
  };
}

function scanSync(scan: ProjectScan) {
  let step = scan.walk.next();
  while (!step.done) step = scan.walk.next(entriesIn(step.value));
  return finishScan(scan, step.value);
}

export function detectProjects(projectDir: string) {
  return planScans(projectDir).map(scanSync);
}

export async function detectProjectsAsync(projectDir: string) {
  const scans = planScans(projectDir);
  const concurrency = 16;
  if (scans.length < concurrency) return scans.map(scanSync);

  // Overlap I/O across independent workspaces but retain manifest order.
  const results = new Array<ReturnType<typeof finishScan>>(scans.length);
  const jobs = scans.entries();
  async function worker() {
    for (const [i, scan] of jobs) {
      // One promise per workspace, even if it has thousands of directories.
      const files = await new Promise<FileSignals>((done, reject) => {
        function advance(
          error: NodeJS.ErrnoException | null = null,
          entries: Dirent[] | null = null,
        ) {
          try {
            const step = scan.walk.next(error ? null : entries);
            if (step.done) done(step.value);
            else readdir(step.value, { withFileTypes: true }, advance);
          } catch (error) {
            reject(error);
          }
        }
        advance();
      });
      results[i] = finishScan(scan, files);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}

export function detectTechnologies(projectDir: string): DetectResult {
  const projects = detectProjects(projectDir);
  return {
    detected: [...new Set(projects.flatMap((p) => p.detected))],
    isFrontend: projects.some((p) => p.isFrontend),
    combos: [...new Set(projects.flatMap((p) => p.combos))],
  };
}

export function detectCombos(detectedIds: string[]): ComboSkill[] {
  const idSet = detectedIds instanceof Set ? detectedIds : new Set(detectedIds);
  return COMBO_SKILLS_MAP.filter((combo) => combo.requires.every((id) => idSet.has(id)));
}

// ── Agent Detection ─────────────────────────────────────────

export function detectAgents(home: string = homedir()): string[] {
  const agents = ["universal"];

  for (const [folder, agentName] of AGENT_FOLDER_ENTRIES) {
    if (existsSync(join(home, folder, "skills"))) {
      agents.push(agentName);
    }
  }

  return agents;
}

// ── Helpers ──────────────────────────────────────────────────

export interface ParsedSkillPath {
  repo: string;
  skillName: string;
  full: string;
}

export function parseSkillPath(skill: string): ParsedSkillPath {
  if (skill.startsWith("http")) {
    return { repo: skill, skillName: "", full: skill };
  }

  const parts = skill.split("/");
  return {
    repo: parts.slice(0, 2).join("/"),
    skillName: parts.slice(2).join("/"),
    full: skill,
  };
}

// ── Installed Skills Detection ───────────────────────────────

export function getInstalledSkillNames(projectDir: string): Set<string> {
  try {
    const lock = JSON.parse(manifest(projectDir, "skills-lock.json") ?? "null");
    if (lock?.skills && typeof lock.skills === "object") {
      return new Set(Object.keys(lock.skills));
    }
  } catch {
    // Fall back to the local drawer when the lock is not readable.
  }

  try {
    const drawer = realChild(projectDir, join(projectDir, ".agents", "skills"));
    if (!drawer) return new Set();
    const entries = readdirSync(drawer, { withFileTypes: true });
    return new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name));
  } catch {
    return new Set();
  }
}

// ── Skill Collection ─────────────────────────────────────────

export interface SkillEntry {
  skill: string;
  sources: string[];
  installed: boolean;
}

interface CollectSkillsOptions {
  detected: Technology[];
  isFrontend: boolean;
  combos?: ComboSkill[];
  installedNames?: Set<string> | null;
}

export function collectSkills({
  detected,
  isFrontend,
  combos = [],
  installedNames = null,
}: CollectSkillsOptions): SkillEntry[] {
  const skillMap = new Map<string, SkillEntry>();
  const skills: SkillEntry[] = [];

  function addSkill(skill: string, source: string): void {
    const existing = skillMap.get(skill);
    if (!existing) {
      const installed = installedNames
        ? installedNames.has(parseSkillPath(skill).skillName)
        : false;
      const entry: SkillEntry = { skill, sources: [source], installed };
      skillMap.set(skill, entry);
      skills.push(entry);
    } else if (!existing.sources.includes(source)) {
      existing.sources.push(source);
    }
  }

  for (const tech of detected) {
    for (const skill of tech.skills) {
      addSkill(skill, tech.name);
    }
  }

  for (const combo of combos) {
    for (const skill of combo.skills) {
      addSkill(skill, combo.name);
    }
  }

  if (isFrontend) {
    for (const skill of FRONTEND_BONUS_SKILLS) {
      addSkill(skill, "Frontend");
    }
  }

  return skills;
}
