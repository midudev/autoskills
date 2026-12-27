#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { log, terminalText } from "../colors.ts";
import { windowsCommand } from "../executables.ts";
import { readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const REPO_ROOT = resolve(ROOT, "..", "..");
const PKG_PATH = resolve(ROOT, "package.json");
const CHANGELOG_PATH = resolve(ROOT, "CHANGELOG.md");

const VALID_BUMPS = ["patch", "minor", "major"];

/**
 * Normalizes repository URLs to a browser-safe HTTPS GitHub URL.
 * Supports git+https, SSH (git@github.com:owner/repo), and ssh://git@ URLs.
 * Falls back to the project default when input is missing or invalid.
 * @param {string | undefined} rawUrl
 * @returns {string}
 */
function normalizeRepoUrl(rawUrl) {
  const fallback = "https://github.com/midudev/autoskills";
  if (!rawUrl || typeof rawUrl !== "string") return fallback;

  let url = rawUrl.trim();

  // Convert git+https://... -> https://...
  if (url.startsWith("git+https://")) {
    url = url.replace(/^git\+/, "");
  }

  // Convert git@github.com:owner/repo(.git)? -> https://github.com/owner/repo
  if (/^git@github\.com:/.test(url)) {
    url = url.replace(/^git@github\.com:/, "https://github.com/");
  }

  // Convert ssh://git@github.com/owner/repo(.git)? -> https://github.com/owner/repo
  if (/^ssh:\/\/git@github\.com\//.test(url)) {
    url = url.replace(/^ssh:\/\/git@github\.com\//, "https://github.com/");
  }

  // Remove trailing .git and trailing slash
  url = url.replace(/\.git$/, "").replace(/\/+$/, "");

  // Allow only http/https browser-safe URLs
  if (!/^https?:\/\//.test(url)) {
    return fallback;
  }

  return url;
}

// Git tags and subjects come from the repository. Keep them out of the shell.
function git(args, cwd = REPO_ROOT) {
  return execFileSync("git", args, { encoding: "utf-8", cwd, stdio: "pipe" }).trim();
}

function runScript(name) {
  execFileSync("bun", ["run", name], { cwd: ROOT, stdio: "inherit" });
}

/**
 * Prints an error message and exits the process with code 1.
 * @param {string} msg - Error description.
 */
function fail(msg) {
  console.error(`\n❌ ${msg}`);
  process.exit(1);
}

/**
 * Increments a semver version string by the given bump type.
 * @param {string} version - Current version (e.g. `"1.2.3"`).
 * @param {"major"|"minor"|"patch"} type - Which segment to bump.
 * @returns {string} The new version string.
 */
function bumpVersion(version, type) {
  const [major, minor, patch] = version.split(".").map(Number);
  if (type === "major") return `${major + 1}.0.0`;
  if (type === "minor") return `${major}.${minor + 1}.0`;
  if (type === "patch") return `${major}.${minor}.${patch + 1}`;
}

/**
 * Returns the most recent git tag reachable from HEAD, or `null` if none exists.
 * @returns {string|null}
 */
function getLastTag() {
  try {
    return git(["describe", "--tags", "--abbrev=0"]);
  } catch {
    return null;
  }
}

/**
 * Collects commits affecting `packages/autoskills/` since the given tag.
 * @param {string|null} tag - Starting tag (all commits if `null`).
 * @returns {{ message: string, hash: string }[]}
 */
function getCommitsSinceTag(tag) {
  const range = tag ? "refs/tags/" + tag + "..HEAD" : "HEAD";
  const history = git([
    "log",
    "--no-merges",
    "--pretty=format:%s%x00%h",
    range,
    "--",
    "packages/autoskills/",
  ]);
  if (!history) return [];
  return history
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [message, hash] = line.split("\0");
      return { message: terminalText(message), hash };
    });
}

/**
 * Sorts commits into changelog categories: breaking, feat, fix, and other.
 * Uses prefix/keyword heuristics on the commit message.
 * @param {{ message: string, hash: string }[]} commits
 * @returns {{ breaking: object[], feat: object[], fix: object[], other: object[] }}
 */
function categorizeCommits(commits) {
  const categories = {
    breaking: [],
    feat: [],
    fix: [],
    other: [],
  };

  for (const { message, hash } of commits) {
    const lower = message.toLowerCase();
    if (lower.startsWith("feat") || lower.includes("add ") || lower.includes("add:")) {
      categories.feat.push({ message, hash });
    } else if (lower.startsWith("fix") || lower.includes("fix ") || lower.includes("fix:")) {
      categories.fix.push({ message, hash });
    } else if (lower.includes("breaking") || lower.includes("!:")) {
      categories.breaking.push({ message, hash });
    } else {
      categories.other.push({ message, hash });
    }
  }

  return categories;
}

/**
 * Generates a Markdown changelog section for a release.
 * @param {string} version - New version string.
 * @param {{ breaking: object[], feat: object[], fix: object[], other: object[] }} categories
 * @param {string} repoUrl - GitHub repo URL used for commit/release links.
 * @returns {string} Markdown-formatted changelog entry.
 */
function buildChangelog(version, categories, repoUrl) {
  const date = new Date().toISOString().split("T")[0];
  let md = `## [${version}](${repoUrl}/releases/tag/v${version}) (${date})\n\n`;

  if (categories.breaking.length) {
    md += `### ⚠️ Breaking Changes\n\n`;
    for (const { message, hash } of categories.breaking) {
      md += `- ${message} [\`${hash}\`](${repoUrl}/commit/${hash})\n`;
    }
    md += "\n";
  }

  if (categories.feat.length) {
    md += `### ✨ Features\n\n`;
    for (const { message, hash } of categories.feat) {
      md += `- ${message} [\`${hash}\`](${repoUrl}/commit/${hash})\n`;
    }
    md += "\n";
  }

  if (categories.fix.length) {
    md += `### 🐛 Bug Fixes\n\n`;
    for (const { message, hash } of categories.fix) {
      md += `- ${message} [\`${hash}\`](${repoUrl}/commit/${hash})\n`;
    }
    md += "\n";
  }

  if (categories.other.length) {
    md += `### 📦 Other Changes\n\n`;
    for (const { message, hash } of categories.other) {
      md += `- ${message} [\`${hash}\`](${repoUrl}/commit/${hash})\n`;
    }
    md += "\n";
  }

  return md;
}

/**
 * Prepends a new release entry to CHANGELOG.md.
 * Creates the file with a default header if it doesn't exist.
 * @param {string} newEntry - Markdown section to insert.
 */
function updateChangelog(newEntry) {
  if (existsSync(CHANGELOG_PATH)) {
    const existing = readFileSync(CHANGELOG_PATH, "utf-8");
    const headerEnd = existing.indexOf("\n## ");
    if (headerEnd !== -1) {
      const header = existing.slice(0, headerEnd + 1);
      const rest = existing.slice(headerEnd + 1);
      writeFileSync(CHANGELOG_PATH, `${header}${newEntry}${rest}`);
    } else {
      const lines = existing.split("\n");
      const headerLines = lines.slice(0, 2).join("\n") + "\n\n";
      writeFileSync(CHANGELOG_PATH, `${headerLines}${newEntry}`);
    }
  } else {
    writeFileSync(CHANGELOG_PATH, `# Changelog\n\n${newEntry}`);
  }
}

// --- Main ---

const bump = process.argv[2];

if (!bump || !VALID_BUMPS.includes(bump)) {
  fail(`Uso: bun scripts/release.mjs <${VALID_BUMPS.join("|")}>`);
}

const pkg = JSON.parse(readFileSync(PKG_PATH, "utf-8"));
const repoUrl = normalizeRepoUrl(pkg.repository?.url);
const currentVersion = pkg.version;
if (typeof currentVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(currentVersion))
  fail("La versión actual debe usar el formato major.minor.patch");
const newVersion = bumpVersion(currentVersion, bump);
const originalPkgContent = readFileSync(PKG_PATH, "utf-8");
const originalChangelogContent = existsSync(CHANGELOG_PATH)
  ? readFileSync(CHANGELOG_PATH, "utf-8")
  : null;
const releaseStartHead = git(["rev-parse", "HEAD"]);

let commitCreated = false;
let tagCreated = false;

/**
 * Restores local repository/files to the state before the release attempt.
 * This keeps failed releases from leaving bumped versions, tags or commits behind.
 */
function rollbackRelease() {
  log("\n↩️  Revirtiendo cambios locales de la release fallida...");

  if (tagCreated) {
    try {
      git(["tag", "-d", "v" + newVersion]);
      log(`✅ Tag v${newVersion} eliminado`);
    } catch {
      console.warn(`⚠️  No se pudo eliminar el tag v${newVersion}`);
    }
  }

  if (commitCreated) {
    try {
      git(["reset", "--keep", releaseStartHead]);
      log("✅ Commit de release revertido");
      return;
    } catch {
      console.warn("⚠️  No se pudo revertir el commit de release automáticamente");
      return;
    }
  }

  // If no release commit was created, restore touched files directly.
  try {
    writeFileSync(PKG_PATH, originalPkgContent);

    if (originalChangelogContent === null) {
      if (existsSync(CHANGELOG_PATH)) {
        rmSync(CHANGELOG_PATH);
      }
    } else {
      writeFileSync(CHANGELOG_PATH, originalChangelogContent);
    }

    git(["restore", "--staged", "--", "package.json", "CHANGELOG.md"], ROOT);
    log("✅ package.json y CHANGELOG.md restaurados");
  } catch {
    console.warn("⚠️  No se pudieron restaurar todos los archivos automáticamente");
  }
}

log(`\n📦 ${pkg.name} ${currentVersion} → ${newVersion} (${bump})\n`);

// 1. Ensure release is run only on main and from a fully clean working tree.
const currentBranch = git(["branch", "--show-current"]);
if (currentBranch !== "main") {
  fail(`La release solo se puede ejecutar en main. Rama actual: ${currentBranch}`);
}

const status = git(["status", "--porcelain", "--", "."]);
const dirtyFiles = status.split("\n").filter((f) => f.trim());
if (dirtyFiles.length) {
  fail(`Hay cambios sin commitear:\n${dirtyFiles.join("\n")}`);
}

// 2. Ensure every advertised skill is present and installable from the registry.
log("🧭 Validando skills registry...");
try {
  runScript("validate:registry");
} catch {
  fail(
    "El registry no coincide con skills-map. Ejecuta sync:skills y corrige el registry antes de publicar.",
  );
}

// 3. Run tests
log("🧪 Ejecutando tests...");
try {
  runScript("test");
  runScript("test:node");
} catch {
  fail("Los tests han fallado. Arregla los errores antes de publicar.");
}

// 4. Generate changelog
log("\n📝 Generando changelog...");
const lastTag = getLastTag();
const commits = getCommitsSinceTag(lastTag);

if (commits.length === 0) {
  fail("No hay commits nuevos desde el último tag.");
}

const categories = categorizeCommits(commits);
const changelogEntry = buildChangelog(newVersion, categories, repoUrl);

log(changelogEntry);

try {
  // 5. Update version in package.json
  pkg.version = newVersion;
  writeFileSync(PKG_PATH, JSON.stringify(pkg, null, 2) + "\n");
  log(`✅ package.json actualizado a ${newVersion}`);

  // 6. Update CHANGELOG.md
  updateChangelog(changelogEntry);
  log("✅ CHANGELOG.md actualizado");

  // 7. Git commit + tag
  log("\n🔖 Creando commit y tag...");
  git(["add", "--", "package.json", "CHANGELOG.md"], ROOT);
  git(["commit", "-m", "release: v" + newVersion]);
  commitCreated = true;
  git(["tag", "-a", "v" + newVersion, "-m", "v" + newVersion]);
  tagCreated = true;

  // 8. Build TypeScript
  log("\n🔨 Compilando TypeScript...");
  runScript("build");

  // 9. Publish to npm
  log("\n🚀 Publicando en npm...");
  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        !k.startsWith("npm_config_") ||
        k === "npm_config_registry" ||
        k.startsWith("npm_config_//"),
    ),
  );
  const windows = process.platform === "win32";
  execFileSync(
    windows ? windowsCommand() : "npm",
    windows ? ["/d", "/c", "npm publish --access public"] : ["publish", "--access", "public"],
    {
      cwd: ROOT,
      stdio: "inherit",
      env: cleanEnv,
    },
  );

  // 10. Push to GitHub
  log("\n📤 Pusheando a GitHub...");
  git(["push"]);
  git(["push", "--tags"]);
} catch (error) {
  rollbackRelease();
  const message = error instanceof Error ? error.message : String(error);
  fail(`La release falló. Comprueba el estado local antes de reintentar.\n${message}`);
}

// 11. Create GitHub release
log("\n🏷️  Creando GitHub Release...");
const releaseNotes = changelogEntry.replace(/^## .*\n\n/, "");
try {
  execFileSync(
    "gh",
    ["release", "create", "v" + newVersion, "--title", "v" + newVersion, "--notes-file", "-"],
    {
      cwd: ROOT,
      input: releaseNotes,
      stdio: "pipe",
    },
  );
  log(`✅ Release v${newVersion} creada en GitHub`);
} catch {
  console.warn(`⚠️  No se pudo crear la release en GitHub (¿tienes gh instalado y autenticado?)`);
  console.warn(`   Puedes crearla manualmente: ${repoUrl}/releases/new?tag=v${newVersion}`);
}

log(`\n🎉 ¡Release v${newVersion} completada!\n`);
