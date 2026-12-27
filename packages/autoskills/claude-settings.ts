import {
  chmodSync,
  existsSync,
  mkdirSync,
  lstatSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { readRegularFile } from "./files.ts";
import { resolveTool, windowsCommand } from "./executables.ts";

/** A Claude Code plugin that applies to the current project. */
export interface ClaudePlugin {
  /** `name@marketplace`, the way Claude Code identifies it. */
  id: string;
  name: string;
  source: string;
  scope: "user" | "project" | "local" | "synced";
  version: string | null;
  enabled: boolean;
  path: string;
}

type Settings = Record<string, unknown>;

function isObject(value: unknown): value is Settings {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJson(path: string): Settings | null {
  try {
    if (!existsSync(path)) return null;
    const value = JSON.parse(
      readRegularFile(realpathSync.native(path), 8 * 1024 * 1024).toString("utf8"),
    );
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

const userSettingsPath = (homeDir: string) => join(homeDir, ".claude", "settings.json");

/** One settings key merged entry by entry. The local file wins over project, and project over user. */
function mergedSetting(key: string, homeDir: string, projectDir: string): Settings {
  return Object.assign(
    Object.create(null),
    ...[
      userSettingsPath(homeDir),
      join(projectDir, ".claude", "settings.json"),
      join(projectDir, ".claude", "settings.local.json"),
    ]
      .map((path) => readJson(path)?.[key])
      .filter(isObject),
  );
}

function contains(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return !rel.startsWith("..") && !isAbsolute(rel);
}

function subfolders(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => join(dir, entry.name));
  } catch {
    return [];
  }
}

/** Plugins active in this project, or null when Claude Code keeps no record of them. */
export function claudePlugins(homeDir: string, projectDir: string): ClaudePlugin[] | null {
  const root = join(homeDir, ".claude", "plugins");
  const switches = mergedSetting("enabledPlugins", homeDir, projectDir);
  const plugins: ClaudePlugin[] = [];

  const record = readJson(join(root, "installed_plugins.json"));
  for (const [id, installs] of Object.entries(isObject(record?.plugins) ? record.plugins : {})) {
    if (!Array.isArray(installs)) continue;
    for (const install of installs) {
      if (!install || typeof install !== "object") continue;
      const { scope, projectPath, installPath, version } = install;
      if (!["user", "project", "local"].includes(scope) || typeof installPath !== "string")
        continue;
      if (
        scope !== "user" &&
        !(typeof projectPath === "string" && projectPath && contains(projectPath, projectDir))
      )
        continue;
      const [name, source = ""] = id.split("@");
      plugins.push({
        id,
        name,
        source,
        scope,
        version: typeof version === "string" ? version : null,
        enabled: switches[id] === true,
        path: resolve(installPath),
      });
    }
  }

  for (const path of subfolders(join(root, "synced")).flatMap(subfolders)) {
    // Each sync leaves its revision in the folder name, like my-plugin~g3.
    const name = (path.split(/[\\/]/).pop() || "").replace(/~[^~]*$/, "");
    const id = `${name}@synced`;
    plugins.push({
      id,
      name,
      source: "claude.ai",
      scope: "synced",
      version: null,
      enabled: switches[id] !== false,
      path,
    });
  }
  return record || plugins.length ? plugins : null;
}

const syncedKey = (name: string) => "anthropic-skills:" + name;

/** Names of the claude.ai skills that settings keep out of Claude's context. */
export function hiddenSyncedSkills(homeDir: string, projectDir: string) {
  const overrides = mergedSetting("skillOverrides", homeDir, projectDir);
  const hidden = (value: unknown) => value === "off" || value === "user-invocable-only";
  return (name: string) => hidden(overrides[syncedKey(name)] ?? overrides[name]);
}

/** Turn claude.ai skills on or off for every project, in the user's Claude Code settings. */
export function setSyncedSkills(
  names: string[],
  enabled: boolean,
  homeDir: string,
  projectDir: string,
): void {
  const path = userSettingsPath(homeDir);
  let settings: Settings = {};
  if (lstatSync(path, { throwIfNoEntry: false })) {
    const current = readJson(path);
    // Never replace a file we could not understand.
    if (!current) throw new Error("Could not read " + path);
    settings = current;
  }
  if (settings.skillOverrides !== undefined && !isObject(settings.skillOverrides)) {
    throw new Error("Invalid skillOverrides in " + path);
  }
  const overrides: Settings = { ...settings.skillOverrides };
  for (const name of names) {
    if (enabled) delete overrides[syncedKey(name)];
    else overrides[syncedKey(name)] = "off";
  }
  if (Object.keys(overrides).length) settings.skillOverrides = overrides;
  else delete settings.skillOverrides;

  mkdirSync(dirname(path), { recursive: true });
  // Keep a settings file that is a link into a dotfiles folder as a link.
  const target = existsSync(path) ? realpathSync(path) : path;
  const mode = existsSync(target) ? statSync(target).mode & 0o777 : 0o600;
  const temp = `${target}.${randomUUID()}`;
  try {
    writeFileSync(temp, JSON.stringify(settings, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    chmodSync(temp, mode);
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }

  const isHidden = hiddenSyncedSkills(homeDir, projectDir);
  const stuck = names.filter((name) => isHidden(name) === enabled);
  if (stuck.length)
    throw new Error(`Another skillOverrides setting decides this for ${stuck.join(", ")}`);
}

export type ClaudeRunner = (args: string[], cwd: string) => Promise<void>;

const runClaude: ClaudeRunner = (args, cwd) =>
  new Promise((done, reject) => {
    const { file, env } = resolveTool("claude", cwd);
    // Windows npm shims require cmd.exe. Only pass known plugin tokens and
    // a quoted, absolute program path. Disable AutoRun and shell expansion.
    const shim = process.platform === "win32" && file.endsWith(".cmd");
    if (shim && (/["%!\p{Cc}]/u.test(file) || !args.every((arg) => /^[\w@.-]+$/.test(arg))))
      throw new Error("Unexpected Claude Code launch argument");
    execFile(
      shim ? windowsCommand() : file,
      shim ? ["/d", "/v:off", "/s", "/c", '""' + file + '" ' + args.join(" ") + '"'] : args,
      { cwd, env, timeout: 60_000, windowsVerbatimArguments: shim },
      (error, stdout, stderr) => {
        if (!error) return done();
        if (error.code === "ENOENT") return reject(new Error("Claude Code is not in your PATH"));
        reject(new Error((stderr || stdout || error.message).trim().split("\n")[0]));
      },
    );
  });

/** Let Claude Code itself change its plugins, so its own records stay right. */
export async function changePlugin(
  id: string,
  action: "enable" | "disable" | "uninstall",
  homeDir: string,
  projectDir: string,
  run: ClaudeRunner = runClaude,
): Promise<void> {
  const plugin = claudePlugins(homeDir, projectDir)?.find((p) => p.id === id);
  if (!plugin || !/^[\w][\w.-]*@[\w][\w.-]*$/.test(id)) throw new Error("Plugin not found");
  if (!["enable", "disable", "uninstall"].includes(action))
    throw new Error("Invalid plugin action");
  const synced = plugin.scope === "synced";
  if (synced && action === "uninstall")
    throw new Error("Remove this plugin from your claude.ai account");
  await run(["plugin", action, id, ...(synced ? [] : ["--scope", plugin.scope])], projectDir);
}
