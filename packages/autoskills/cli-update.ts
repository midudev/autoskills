import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { cyan, dim, green, log, yellow, terminalText } from "./colors.ts";
import { checkCacheDirectory } from "./cache.ts";
import { responseBytes } from "./downloads.ts";

const DAY = 24 * 60 * 60 * 1000;
const REGISTRY = "https://registry.npmjs.org";
const STABLE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function shouldCheckCliUpdate(
  command: string,
  flags: Set<string>,
  tty: boolean,
  env = process.env,
) {
  return (
    tty &&
    !env.CI &&
    !env.NO_UPDATE_NOTIFIER &&
    env.AUTOSKILLS_NO_UPDATE_CHECK !== "1" &&
    env.npm_config_offline !== "true" &&
    command !== "check" &&
    ![
      "--no-update-check",
      "--yes",
      "-y",
      "--dry-run",
      "--diff",
      "--frozen-lockfile",
      "--clear-cache",
      "--help",
      "-h",
      "--version",
      "-V",
      "--json",
    ].some((flag) => flags.has(flag))
  );
}

function stableParts(version: string) {
  if (typeof version !== "string" || !STABLE.test(version)) return;
  const parts = version.split(".").map(Number);
  if (parts.every(Number.isSafeInteger)) return parts;
}

export async function newerRelease(current: string, cacheDir: string, request = fetch) {
  const local = stableParts(current);
  if (!local) return;
  checkCacheDirectory(cacheDir);
  // Only persist the check time. Never use a cached version to choose what to install.
  const stamp = join(cacheDir, "cli-check-" + current);
  // Date.now() only has millisecond precision, but mtimeMs can include fractions.
  const age = Date.now() - Math.floor(statSync(stamp, { throwIfNoEntry: false })?.mtimeMs ?? 0);
  if (age >= 0 && age < DAY) return;
  const response = await request(REGISTRY + "/autoskills", {
    signal: AbortSignal.timeout(1500),
    redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel();
    return;
  }
  const data = JSON.parse((await responseBytes(response, 4 * 1024 * 1024)).toString("utf8"));
  const version: string = data?.["dist-tags"]?.latest;
  const remote = stableParts(version);
  if (!remote) return;
  const published = Date.parse(data.time?.[version]);
  if (!Number.isFinite(published) || !data.versions?.[version] || data.versions[version].deprecated)
    return;
  if (Date.now() - published < DAY) return;
  try {
    if (!checkCacheDirectory(cacheDir)) mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    if (lstatSync(stamp, { throwIfNoEntry: false })?.isFile()) unlinkSync(stamp);
    writeFileSync(stamp, "", { flag: "wx", mode: 0o600 });
  } catch {
    // A read-only cache must not prevent use of the CLI.
  }
  const differing = remote.findIndex((part, i) => part !== local[i]);
  if (differing >= 0 && remote[differing] > local[differing]) return version;
}

// Use the npm bundled with this Node installation, including on Windows.
// Avoid PATH lookups in a project that may put its own binaries first.
function npmCli() {
  const bin = dirname(process.execPath);
  return [
    join(bin, "node_modules/npm/bin/npm-cli.js"),
    resolve(bin, "../lib/node_modules/npm/bin/npm-cli.js"),
    resolve(bin, "../share/nodejs/npm/bin/npm-cli.js"),
  ].find((path) => existsSync(path));
}

function isGlobalNpm(npm: string, packageDir: string) {
  if (basename(dirname(packageDir)) !== "node_modules") return false;
  const root = spawnSync(process.execPath, [npm, "root", "--global"], {
    cwd: homedir(),
    encoding: "utf8",
    timeout: 3000,
  });
  if (root.status !== 0 || !root.stdout.trim()) return false;
  const globalDir = join(root.stdout.trim(), "autoskills");
  // A linked source checkout must never be replaced by a global install.
  try {
    return (
      !lstatSync(globalDir).isSymbolicLink() && realpathSync(globalDir) === realpathSync(packageDir)
    );
  } catch {
    return false;
  }
}

export function installAndRun(
  npm: string,
  packageDir: string,
  version: string,
  global: boolean,
  args: string[],
) {
  if (!stableParts(version)) throw new Error("Invalid CLI version");
  // For npx and project-local installs, keep the exact version isolated. Never
  // forward project arguments through a shell or edit the project's lockfile.
  const temp = global ? undefined : mkdtempSync(join(tmpdir(), "autoskills-cli-"));
  try {
    const install = spawnSync(
      process.execPath,
      [
        npm,
        "install",
        ...(temp ? ["--prefix", temp, "--no-save", "--global=false"] : ["--global"]),
        "autoskills@" + version,
        "--registry=" + REGISTRY,
        "--engine-strict",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--fetch-retries=1",
      ],
      { cwd: temp ?? homedir(), stdio: "inherit" },
    );
    if (install.signal) return install.signal === "SIGINT" ? 130 : 1;
    if (install.status !== 0) throw new Error("npm install failed");
    const dir = temp ? join(temp, "node_modules", "autoskills") : packageDir;
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (pkg.name !== "autoskills" || pkg.version !== version)
      throw new Error("Unexpected installed version");
    log(green("   Starting AutoSkills v" + version));
    const child = spawnSync(process.execPath, [join(dir, "index.mjs"), ...args], {
      stdio: "inherit",
      env: { ...process.env, AUTOSKILLS_NO_UPDATE_CHECK: "1" },
    });
    // Once handed off, never replay a failed command with the old CLI.
    return child.status ?? (child.signal === "SIGINT" ? 130 : 1);
  } finally {
    if (temp) {
      try {
        rmSync(temp, { recursive: true, force: true });
      } catch {
        log(yellow("   Could not remove temporary directory " + terminalText(temp)));
      }
    }
  }
}

export async function offerCliUpdate(
  current: string,
  packageDir: string,
  cacheDir: string,
  ask: (question: string) => Promise<string>,
  args: string[],
  npm = npmCli(),
) {
  const version = await newerRelease(current, cacheDir).catch(() => undefined);
  if (!version) return;
  log(cyan(`   AutoSkills update available · v${current} → v${version}`));
  if (!npm) {
    log(dim("   Try npx autoskills@" + version + " to run this release."));
    return;
  }
  const global = isGlobalNpm(npm, packageDir);
  const action = global
    ? "Update the global npm installation and restart"
    : "Run this command with the new version temporarily";
  if (!/^y(es)?$/i.test(await ask("   " + action + "? [y/N] "))) return;
  try {
    return installAndRun(npm, packageDir, version, global, args);
  } catch {
    log(yellow("   Could not start the new CLI. Try npx autoskills@" + version + "."));
    if (global) return 1;
    log(dim("   Continuing with v" + current));
  }
}
