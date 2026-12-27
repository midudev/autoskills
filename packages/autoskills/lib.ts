import { readFileSync, existsSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve, relative, isAbsolute, sep } from "node:path";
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

const AGENT_FOLDER_ENTRIES = Object.entries(AGENT_FOLDER_MAP);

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

const _gradleCache = new Map<string, string[]>();

function gradleLayoutCandidatePaths(projectDir: string): string[] {
  const cached = _gradleCache.get(projectDir);
  if (cached) return cached;

  const candidates: string[] = [];
  const seen = new Set<string>();

  function add(filePath: string): void {
    if (!seen.has(filePath)) {
      candidates.push(filePath);
      seen.add(filePath);
    }
  }

  for (const f of GRADLE_SCAN_ROOT_FILES) {
    add(join(projectDir, f));
  }
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(projectDir, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".") || SCAN_SKIP_DIRS.has(e.name)) continue;
    for (const g of ["build.gradle.kts", "build.gradle"]) {
      add(join(projectDir, e.name, g));
    }
  }

  for (const settingsFile of ["settings.gradle.kts", "settings.gradle"]) {
    const settingsPath = join(projectDir, settingsFile);
    let content: string;
    try {
      content = readFileSync(settingsPath, "utf-8");
    } catch {
      continue;
    }
    for (const modulePath of parseSettingsGradleModules(content)) {
      for (const g of ["build.gradle.kts", "build.gradle"]) {
        add(join(projectDir, modulePath, g));
      }
    }
    break;
  }

  _gradleCache.set(projectDir, candidates);
  return candidates;
}

// ── .NET Scanning ────────────────────────────────────────────

const _dotNetCache = new Map<string, string[]>();

function dotNetLayoutCandidatePaths(projectDir: string): string[] {
  const cached = _dotNetCache.get(projectDir);
  if (cached) return cached;

  const candidates: string[] = [];
  const seen = new Set<string>();

  function add(filePath: string): void {
    if (!seen.has(filePath)) {
      candidates.push(filePath);
      seen.add(filePath);
    }
  }

  for (const f of DOTNET_SCAN_ROOT_FILES) {
    add(join(projectDir, f));
  }

  function scan(dir: string, depth: number): void {
    if (depth > 4) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const e of entries) {
      if (e.isFile()) {
        const lower = e.name.toLowerCase();
        if (
          lower.endsWith(".sln") ||
          lower.endsWith(".slnx") ||
          lower.endsWith(".csproj") ||
          lower.endsWith(".fsproj") ||
          lower.endsWith(".vbproj") ||
          lower === "directory.build.props"
        ) {
          add(join(dir, e.name));
        }
      } else if (e.isDirectory() && !e.name.startsWith(".") && !SCAN_SKIP_DIRS.has(e.name)) {
        scan(join(dir, e.name), depth + 1);
      }
    }
  }

  scan(projectDir, 0);

  _dotNetCache.set(projectDir, candidates);
  return candidates;
}

function resolveConfigFileContentPaths(
  projectDir: string,
  config: ConfigFileContentBlock,
): string[] {
  if (config.scanGradleLayout) {
    return gradleLayoutCandidatePaths(projectDir);
  }
  if (config.scanDotNetLayout) {
    return dotNetLayoutCandidatePaths(projectDir);
  }
  return (config.files || []).map((f) => join(projectDir, f));
}

// ── Project File Scanning ────────────────────────────────────

function hasFileWithExtension(
  projectDir: string,
  extensions: string[],
  maxDepth: number = 4,
  excluded?: Set<string>,
): boolean {
  const normalized = new Set(
    extensions.map((ext) => (ext.startsWith(".") ? ext : `.${ext}`).toLowerCase()),
  );
  const normalizedExtensions = [...normalized];

  function scan(dir: string, depth: number): boolean {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }

    for (const entry of entries) {
      if (entry.isFile()) {
        const lowerName = entry.name.toLowerCase();
        if (normalizedExtensions.some((ext) => lowerName.endsWith(ext))) return true;
      } else if (entry.isDirectory() && depth < maxDepth) {
        if (SCAN_SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        if (!excluded?.has(join(dir, entry.name)) && scan(join(dir, entry.name), depth + 1))
          return true;
      }
    }

    return false;
  }

  return scan(projectDir, 0);
}

// ── Frontend File Scanning ───────────────────────────────────

export function hasWebFrontendFiles(
  projectDir: string,
  maxDepth: number = 3,
  excluded?: Set<string>,
): boolean {
  function scan(dir: string, depth: number): boolean {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }

    for (const entry of entries) {
      if (entry.isFile()) {
        const name = entry.name;
        if (name.endsWith(".blade.php")) return true;

        const dot = name.lastIndexOf(".");
        if (dot !== -1 && WEB_FRONTEND_EXTENSIONS.has(name.slice(dot))) return true;
      } else if (entry.isDirectory() && depth < maxDepth) {
        if (SCAN_SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        if (!excluded?.has(join(dir, entry.name)) && scan(join(dir, entry.name), depth + 1))
          return true;
      }
    }

    return false;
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

  for (const pattern of patterns) {
    if (pattern.includes("*")) {
      const parent = join(projectDir, pattern.replace(/\/?\*.*$/, ""));
      let entries: import("node:fs").Dirent[];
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
      if (existsSync(join(wsDir, "package.json"))) {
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
  const pnpmPath = join(projectDir, "pnpm-workspace.yaml");
  if (existsSync(pnpmPath)) {
    try {
      const content = readFileSync(pnpmPath, "utf-8");
      const patterns = parsePnpmWorkspaceYaml(content);
      if (patterns.length > 0) {
        return expandWorkspacePatterns(projectDir, patterns).filter(
          (d) => resolve(d) !== resolve(projectDir),
        );
      }
    } catch {}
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
      return expandWorkspacePatterns(projectDir, patterns).filter(
        (d) => resolve(d) !== resolve(projectDir),
      );
    }
  }

  return [];
}

// ── Detection ─────────────────────────────────────────────────

export function readGemfile(dir: string): string[] {
  const gemfilePath = join(dir, "Gemfile");
  if (!existsSync(gemfilePath)) return [];

  try {
    const content = readFileSync(gemfilePath, "utf-8");
    const gems: string[] = [];
    const gemRegex = /^\s*gem\s+['"]([^'"]+)['"]/gm;
    let match;
    while ((match = gemRegex.exec(content)) !== null) {
      gems.push(match[1]);
    }
    return gems;
  } catch {
    return [];
  }
}

export function readPackageJson(dir: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf-8"));
  } catch {
    return null;
  }
}

export function getAllPackageNames(pkg: Record<string, unknown> | null): string[] {
  if (!pkg) return [];

  return [
    ...Object.keys((pkg.dependencies as Record<string, string>) || {}),
    ...Object.keys((pkg.devDependencies as Record<string, string>) || {}),
  ];
}

interface DetectInDirOptions {
  excluded?: Set<string>;
  pkg?: Record<string, unknown> | null;
}

interface DetectInDirResult {
  detected: Technology[];
  isFrontendByPackages: boolean;
  isFrontendByFiles: boolean;
}

function detectTechnologiesInDir(
  dir: string,
  { excluded, pkg: preloadedPkg }: DetectInDirOptions = {},
): DetectInDirResult {
  const pkg = preloadedPkg !== undefined ? preloadedPkg : readPackageJson(dir);
  const allDepsArray = getAllPackageNames(pkg);
  const allDepsSet = new Set(allDepsArray);
  let gemNames: string[] | undefined;
  const detected: Technology[] = [];
  const fileContentCache = new Map<string, string | null>();
  const existsCache = new Map<string, boolean>();
  const fileExtensionCache = new Map<string, boolean>();
  // Skip absent config names in one pass. Confirm matches on disk for case-sensitive
  // volumes, nested paths and dangling symlinks. Never reuse this index across scans.
  let rootNames: Set<string> | undefined;
  try {
    rootNames = new Set(readdirSync(dir).map((name) => name.toLowerCase()));
  } catch {
    // A searchable directory may not be listable.
  }

  function hasConfig(file: string) {
    if (rootNames && !rootNames.has(file.split("/", 1)[0].toLowerCase())) return false;
    return cachedExists(join(dir, file));
  }

  function cachedRead(filePath: string): string | null {
    if (fileContentCache.has(filePath)) return fileContentCache.get(filePath)!;
    // Most projects have only a handful of the candidate manifests.
    if (!cachedExists(filePath)) return null;
    let content: string | null = null;
    try {
      content = readFileSync(filePath, "utf-8");
    } catch {}
    fileContentCache.set(filePath, content);
    return content;
  }

  function cachedExists(filePath: string): boolean {
    if (existsCache.has(filePath)) return existsCache.get(filePath)!;
    const result = existsSync(filePath);
    existsCache.set(filePath, result);
    return result;
  }

  for (const tech of SKILLS_MAP) {
    let found = false;

    if (tech.detect.packages) {
      found = tech.detect.packages.some((p) => allDepsSet.has(p));
    }

    if (!found && tech.detect.packagePatterns) {
      found = tech.detect.packagePatterns.some((pattern) =>
        allDepsArray.some((p) => pattern.test(p)),
      );
    }

    if (!found && tech.detect.configFiles) {
      found = tech.detect.configFiles.some(hasConfig);
    }

    if (!found && tech.detect.fileExtensions) {
      const key = tech.detect.fileExtensions.join("\0");
      if (!fileExtensionCache.has(key)) {
        fileExtensionCache.set(
          key,
          hasFileWithExtension(dir, tech.detect.fileExtensions, 4, excluded),
        );
      }
      found = fileExtensionCache.get(key)!;
    }

    if (!found && tech.detect.gems) {
      if (gemNames === undefined) gemNames = readGemfile(dir);
      found = tech.detect.gems.some((g) => gemNames!.includes(g));
    }

    if (!found && tech.detect.configFileContent) {
      const configs = Array.isArray(tech.detect.configFileContent)
        ? tech.detect.configFileContent
        : [tech.detect.configFileContent];
      for (const cfg of configs) {
        const paths = resolveConfigFileContentPaths(dir, cfg);
        const { patterns } = cfg;
        for (const filePath of paths) {
          const content = cachedRead(filePath);
          if (content === null) continue;
          const searchable = cfg.scanDotNetLayout
            ? content
                .replace(/<!--[\s\S]*?-->/g, "")
                // Ignore literal false conditions without evaluating MSBuild expressions.
                .replace(
                  /<(PropertyGroup|ItemGroup|UseWindowsForms|Reference)(?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s+Condition\s*=\s*(?:"\s*false\s*"|'\s*false\s*')(?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*(?:\/>|>[\s\S]*?<\/\1\s*>)/gi,
                  "",
                )
            : content;
          if (
            patterns.some((p) => (typeof p === "string" ? content.includes(p) : p.test(searchable)))
          ) {
            found = true;
            break;
          }
        }
        if (found) break;
      }
    }

    if (found) {
      detected.push(tech);
    }
  }

  const isFrontendByPackages = allDepsArray.some((p) => FRONTEND_PACKAGES.has(p));
  const isFrontendByFiles = isFrontendByPackages ? false : hasWebFrontendFiles(dir, 3, excluded);

  return { detected, isFrontendByPackages, isFrontendByFiles };
}

export interface DetectResult {
  detected: Technology[];
  isFrontend: boolean;
  combos: ComboSkill[];
}

export function workspaceDirs(projectDir: string, preloaded?: PreloadedManifests) {
  const root = realpathSync(projectDir);
  return [...new Set(resolveWorkspaces(projectDir, preloaded))].filter((dir) => {
    const rel = relative(root, realpathSync(dir));
    return rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
  });
}

export function detectProjects(projectDir: string) {
  const rootPkg = readPackageJson(projectDir);
  const workspaces = workspaceDirs(projectDir, { pkg: rootPkg });
  const excluded = new Set(workspaces);
  return [projectDir, ...workspaces].map((dir) => {
    const pkg = dir === projectDir ? rootPkg : readPackageJson(dir);
    const result = detectTechnologiesInDir(dir, { pkg, excluded });
    const detected = result.detected;
    const combos = detectCombos(detected.map((t) => t.id));
    return {
      dir,
      pkg,
      detected,
      combos,
      isFrontend: result.isFrontendByPackages || result.isFrontendByFiles,
    };
  });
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
    const lock = JSON.parse(readFileSync(join(projectDir, "skills-lock.json"), "utf-8"));
    if (lock?.skills && typeof lock.skills === "object") {
      return new Set(Object.keys(lock.skills));
    }
  } catch {}

  try {
    const entries = readdirSync(join(projectDir, ".agents", "skills"), { withFileTypes: true });
    return new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name));
  } catch {}

  return new Set();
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
