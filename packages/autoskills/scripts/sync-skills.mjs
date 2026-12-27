#!/usr/bin/env node
// Sync script: downloads skills from upstream GitHub repos, reviews each one
// with Claude for supply-chain / prompt-injection safety, and stores the
// approved files inside `packages/autoskills/skills-registry/`.
//
// Meant to be run by maintainers only — never by end users.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, lstatSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { archiveFiles, gitFiles, readSelectedFiles, selectSkills } from "./sync-files.mjs";
import { readRegularFile, realChild } from "../files.ts";
import { responseBytes } from "../downloads.ts";
import { digest, MAX_FILE_BYTES } from "../integrity.ts";
import {
  assertSkillName,
  manifestFiles,
  readRegistryFiles,
  verifyBundleHash,
} from "../registry-files.ts";
import { prepareRegistry } from "./registry-update.mjs";

import Anthropic from "@anthropic-ai/sdk";

import { SKILLS_MAP, COMBO_SKILLS_MAP, FRONTEND_BONUS_SKILLS } from "../skills-map.ts";
import { parseSkillPath } from "../lib.ts";
import { bold, cyan, dim, green, log, red, yellow, terminalText } from "../colors.ts";
import { REVIEW_PROMPT_VERSION, isTextFile, reviewModels, reviewSkill } from "./skill-review.mjs";

// ── Config ───────────────────────────────────────────────────

const __dirname = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(__dirname, "..");
const REGISTRY_DIR = join(PKG_ROOT, "skills-registry");
const MANIFEST_PATH = join(REGISTRY_DIR, "index.json");
const REPORT_PATH = join(__dirname, "sync-skills.report.json");
const envFile = join(PKG_ROOT, ".env");
if (lstatSync(envFile, { throwIfNoEntry: false })?.isFile()) process.loadEnvFile(envFile);

const concurrency = Number(process.env.AUTOSKILLS_REVIEW_CONCURRENCY);
const REVIEW_CONCURRENCY = Number.isSafeInteger(concurrency) && concurrency > 0 ? concurrency : 8;
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";

const SKIP_NAMES = new Set();

// ── CLI args ─────────────────────────────────────────────────

const args = process.argv.slice(2);
const FLAGS = {
  dryRun: args.includes("--dry-run"),
  noReview: args.includes("--no-review"),
  retryFailed: args.includes("--retry-failed"),
  rereview: args.includes("--rereview"),
  only: (() => {
    const i = args.indexOf("--only");
    if (i === -1 || !args[i + 1]) return null;
    return new Set(
      args[i + 1]
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean),
    );
  })(),
  verbose: args.includes("-v") || args.includes("--verbose"),
};

if (FLAGS.only && FLAGS.retryFailed) {
  log(red("✘ --only and --retry-failed cannot be used together"));
  process.exit(1);
}

if (args.includes("-h") || args.includes("--help")) {
  log(`
  ${bold("sync-skills")} — Download, audit, and persist skills locally

  ${bold("Usage:")}
    node scripts/sync-skills.mjs [flags]

  ${bold("Flags:")}
    --dry-run       Fetch and review, don't write files
    --no-review     Skip the Claude review (dev only)
    --only <names>  Sync only these skills (comma-separated names)
    --retry-failed  Sync only skills from the last report that failed or were blocked
    --rereview      Review the files already in the registry again, without fetching
                    upstream (e.g. after a review prompt change; combine with --only)
    -v, --verbose   Show per-file details
    -h, --help      Show this help
`);
  process.exit(0);
}

// ── Skill collection ─────────────────────────────────────────

function collectAllSkillPaths() {
  const out = new Set();
  for (const tech of SKILLS_MAP) for (const s of tech.skills) out.add(s);
  for (const c of COMBO_SKILLS_MAP) for (const s of c.skills) out.add(s);
  for (const s of FRONTEND_BONUS_SKILLS) out.add(s);
  return [...out];
}

function getSkillName(skillPath) {
  try {
    const { skillName } = parseSkillPath(skillPath);
    if (skillName) return skillName;
  } catch {
    // Reports may be edited manually; fall back to the final path segment.
  }
  return skillPath.split("/").filter(Boolean).at(-1) || skillPath;
}

function collectRetryFailedSkillNames() {
  if (!existsSync(REPORT_PATH)) {
    throw new Error(`retry report not found: ${REPORT_PATH}`);
  }

  const report = JSON.parse(readRegularFile(REPORT_PATH, 8 * 1024 * 1024).toString("utf8"));
  const retry = new Set();
  const add = (entry) => {
    const skill = typeof entry === "string" ? entry : entry?.skill;
    if (skill) retry.add(getSkillName(skill));
  };

  for (const entry of report.flagged || []) {
    if (entry?.accepted) continue;
    add(entry);
  }
  for (const entry of report.rejected || []) add(entry);
  for (const entry of report.missing || []) add(entry);
  for (const entry of report.errors || []) add(entry);

  return retry;
}

function groupSkillsByRepo(skills, retryFailed = null) {
  const byRepo = new Map();
  for (const full of skills) {
    const { repo, skillName } = parseSkillPath(full);
    if (!skillName || SKIP_NAMES.has(skillName)) continue;
    if (FLAGS.only && !FLAGS.only.has(skillName)) continue;
    if (retryFailed && !retryFailed.has(skillName)) continue;
    assertSkillName(skillName);
    if (!/^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(repo)) throw new Error("Invalid upstream repository");
    if (!byRepo.has(repo)) byRepo.set(repo, []);
    byRepo.get(repo).push({ full, skillName });
  }
  return byRepo;
}

// ── GitHub helpers ───────────────────────────────────────────

async function ghFetch(url, bytes, signal = AbortSignal.timeout(30_000)) {
  const { origin } = new URL(url);
  if (
    ![
      "https://api.github.com",
      "https://codeload.github.com",
      "https://raw.githubusercontent.com",
    ].includes(origin)
  )
    throw new Error("Unexpected upstream origin");
  const headers = { "User-Agent": "autoskills-sync" };
  if (origin === "https://api.github.com") {
    headers.Accept = "application/vnd.github+json";
    headers["X-GitHub-Api-Version"] = "2022-11-28";
  }
  if (GITHUB_TOKEN) headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
  const res = await fetch(url, { headers, signal, redirect: "error" });
  if (!res.ok) {
    await res.body?.cancel();
    const resetAt = Number(res.headers.get("x-ratelimit-reset") || 0) * 1000;
    const resetSuffix =
      resetAt > 0 && resetAt < 8.64e15 ? ` (resets ${new Date(resetAt).toISOString()})` : "";
    if (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0") {
      throw new Error(
        `GitHub 403 rate limit exceeded${resetSuffix} for ${url}. Set GITHUB_TOKEN or GH_TOKEN to increase the limit.`,
      );
    }
    throw new Error(`GitHub ${res.status} ${res.statusText} for ${url}`);
  }
  return responseBytes(res, bytes);
}

function resolveRepoHead(repo) {
  const result = spawnSync(
    "git",
    ["ls-remote", "--symref", `https://github.com/${repo}.git`, "HEAD"],
    {
      encoding: "utf-8",
      timeout: 30_000,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `git ls-remote failed for ${repo}: ${result.stderr?.trim() || "unknown error"}`,
    );
  }

  let defaultBranch = "main";
  let sha = "";
  for (const line of result.stdout.split("\n")) {
    const symref = line.match(/^ref:\s+refs\/heads\/(.+)\s+HEAD$/);
    if (symref) {
      defaultBranch = symref[1];
      continue;
    }
    const head = line.match(/^([0-9a-f]{40})\s+HEAD$/i);
    if (head) sha = head[1];
  }

  if (!sha) {
    throw new Error(`could not resolve HEAD for ${repo}`);
  }

  return { defaultBranch, sha };
}

async function fetchSkills(repo, sha, names) {
  const api = "https://api.github.com/repos/" + repo;
  if (typeof Bun !== "undefined" && Bun.Archive) {
    const info = JSON.parse((await ghFetch(api, 1024 * 1024)).toString("utf8"));
    if (Number.isSafeInteger(info.size) && info.size < 50_000) {
      const url = "https://codeload.github.com/" + repo + "/tar.gz/" + sha;
      const compressed = await ghFetch(url, 64 * 1024 * 1024, AbortSignal.timeout(180_000));
      const tree = await archiveFiles(compressed);
      return {
        selected: selectSkills(tree, names, false),
        read: async ({ file }) => Buffer.from(await file.arrayBuffer()),
      };
    }
  }

  const url = api + "/git/trees/" + sha + "?recursive=1";
  const data = JSON.parse((await ghFetch(url, 32 * 1024 * 1024)).toString("utf8"));
  if (data.truncated || !Array.isArray(data.tree))
    throw new Error("Incomplete git tree for " + repo);
  const tree = data.tree.filter((t) => t.type === "blob" && ["100644", "100755"].includes(t.mode));
  return {
    selected: selectSkills(tree, names),
    read({ path }, signal) {
      const suffix = path.split("/").map(encodeURIComponent).join("/");
      const raw = "https://raw.githubusercontent.com/" + repo + "/" + sha + "/" + suffix;
      return ghFetch(raw, MAX_FILE_BYTES, AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
    },
  };
}

function runGit(args, label) {
  const result = spawnSync("git", args, {
    encoding: "utf-8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 180_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(`${label} failed: ${result.stderr?.trim() || "unknown error"}`);
  }
  return result.stdout;
}

function sparseSkills(repo, head, names, destRoot) {
  const repoDir = join(destRoot, "repo");
  runGit(
    [
      "clone",
      "--depth",
      "1",
      "--filter=blob:none",
      "--sparse",
      "--branch",
      head.defaultBranch,
      "--",
      "https://github.com/" + repo + ".git",
      repoDir,
    ],
    "git clone " + repo,
  );
  if (runGit(["-C", repoDir, "rev-parse", "HEAD"], "git rev-parse").trim() !== head.sha)
    throw new Error("Upstream changed during sync: " + repo);
  const tree = gitFiles(runGit(["-C", repoDir, "ls-tree", "-rz", "HEAD"], "git ls-tree " + repo));
  const selected = selectSkills(tree, names);
  const dirs = new Set([...selected.values()].map(({ dir }) => dir).filter(Boolean));
  if (dirs.size) {
    runGit(
      ["-C", repoDir, "sparse-checkout", "set", "--cone", "--", ...dirs],
      "git sparse-checkout " + repo,
    );
  }
  return {
    selected,
    read({ path }) {
      const source = realChild(repoDir, join(repoDir, path));
      if (!source) throw new Error("Invalid sparse checkout path");
      return readRegularFile(source, MAX_FILE_BYTES);
    },
  };
}

// ── Review queue ─────────────────────────────────────────────

function createLimiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || queue.length === 0) return;
    active++;
    const { task, resolve, reject } = queue.shift();
    task()
      .then(resolve, reject)
      .finally(() => {
        active--;
        next();
      });
  };
  return (task) =>
    new Promise((resolve, reject) => {
      queue.push({ task, resolve, reject });
      next();
    });
}

// ── Manifest ─────────────────────────────────────────────────

function reviewerInfo() {
  const { triage, adjudicator } = reviewModels();
  return { model: triage, adjudicator, promptVersion: REVIEW_PROMPT_VERSION };
}

let registryUpdate;

function loadManifest() {
  const root = lstatSync(REGISTRY_DIR, { throwIfNoEntry: false });
  if (root && !root.isDirectory()) throw new Error("Unsafe registry directory");
  if (!lstatSync(MANIFEST_PATH, { throwIfNoEntry: false })) {
    return {
      version: 1,
      generatedAt: new Date().toISOString(),
      reviewer: reviewerInfo(),
      skills: {},
    };
  }
  const manifest = JSON.parse(readRegularFile(MANIFEST_PATH, 32 * 1024 * 1024).toString("utf8"));
  if (!manifest?.skills || typeof manifest.skills !== "object" || Array.isArray(manifest.skills))
    throw new Error("Invalid registry. Refusing to overwrite the previous manifest");
  return manifest;
}

function writeSkillToRegistry(manifest, skill) {
  const entry = {
    source: skill.repo,
    skillPath: skill.full,
    commitSha: skill.sha,
    files: skill.relFiles.map((f) => f.rel),
    sha256: skill.shaMap,
    bundleHash: skill.bundleHash,
    review: {
      status:
        skill.review.model === "none"
          ? "pending"
          : skill.review.warnings.length > 0
            ? "flagged"
            : "approved",
      flags: skill.review.warnings,
      summary: skill.review.summary,
      model: skill.review.model,
      promptVersion: REVIEW_PROMPT_VERSION,
      reviewedAt: new Date().toISOString(),
    },
    securityCheck: {
      status: skill.review.securityStatus,
      findings: skill.review.warnings,
      summary: skill.review.summary || "The sync review did not find security issues.",
      checkedAt: new Date().toISOString(),
    },
  };
  if (!FLAGS.rereview) {
    const contents = new Map(skill.relFiles.map(({ rel, buf }) => [rel, buf]));
    registryUpdate.stage(skill.skillName, entry, contents);
  }
  manifest.skills[skill.skillName] = entry;
}

// Scripts are reviewed too: an attack can live in any file the agent may run.
function filesForReview(relFiles) {
  return relFiles
    .filter((f) => isTextFile(f.buf))
    .map((f) => ({ rel: f.rel, content: f.buf.toString("utf-8") }));
}

// Loads a skill as stored in the registry, checking every file against its hash
// so a re-review never runs on files that differ from what users install.
function readRegistrySkill(skillName, entry) {
  const files = manifestFiles(skillName, entry);
  verifyBundleHash(files, entry.bundleHash);
  const relFiles = [];
  readRegistryFiles(join(REGISTRY_DIR, skillName), files, (buf, rel) =>
    relFiles.push({ rel, buf }),
  );
  return {
    repo: entry.source,
    full: entry.skillPath,
    skillName,
    sha: entry.commitSha,
    relFiles,
    shaMap: entry.sha256,
    bundleHash: entry.bundleHash,
  };
}

async function reviewAndStore(skill, files, manifest, report) {
  let review;
  try {
    review = await reviewSkill(skill.full, files, { skip: FLAGS.noReview });
  } catch (err) {
    // A bad key fails every skill the same way: stop instead of logging N errors.
    if (
      err instanceof Anthropic.AuthenticationError ||
      err instanceof Anthropic.PermissionDeniedError
    ) {
      throw err;
    }
    log(red(`   ✘ ${skill.full}`) + dim(` — review error: ${terminalText(err.message)}`));
    report.errors.push({ skill: skill.full, reason: err.message });
    return;
  }

  if (review.decision === "block") {
    log(red(`   ✘ ${skill.full}`) + dim(` — blocked: ${terminalText(review.summary)}`));
    report.totals.rejected++;
    report.rejected.push({ skill: skill.full, summary: review.summary, model: review.model });
    return;
  }

  if (!FLAGS.dryRun) writeSkillToRegistry(manifest, { ...skill, review });
  const written = FLAGS.dryRun ? "would write" : `${skill.relFiles.length} file(s)`;
  if (review.securityStatus === "pending") {
    report.totals.pending++;
    log(yellow("   ? " + skill.full + " — review pending, " + written));
  } else if (review.securityStatus === "warning") {
    report.totals.warned++;
    report.warned.push({ skill: skill.full, warnings: review.warnings, summary: review.summary });
    log(
      yellow(`   ⚠ ${skill.full}`) +
        dim(` — allowed with warnings, ${written}: ${terminalText(review.warnings.join("; "))}`),
    );
  } else if (review.securityStatus === "info") {
    report.totals.noted++;
    report.noted.push({ skill: skill.full, notes: review.warnings, summary: review.summary });
    log(
      cyan(`   ℹ ${skill.full}`) +
        dim(` — allowed with notes, ${written}: ${terminalText(review.warnings.join("; "))}`),
    );
  } else {
    report.totals.approved++;
    log(
      green(`   ✔ ${skill.full}`) +
        dim(` — approved${review.escalated ? " after escalation" : ""}, ${written}`),
    );
  }
}

function getManifestRepoSha(manifest, repo, skills) {
  const shas = new Set();
  for (const s of skills) {
    const prev = manifest.skills[s.skillName];
    if (!prev || prev.source !== repo || prev.skillPath !== s.full || !prev.commitSha) {
      return null;
    }
    shas.add(prev.commitSha);
  }
  return shas.size === 1 ? [...shas][0] : null;
}

// ── Main ─────────────────────────────────────────────────────

async function main() {
  log(cyan("◆ ") + bold("autoskills sync"));
  log(
    dim(
      `   review: ${reviewModels().triage} → ${reviewModels().adjudicator} (${REVIEW_CONCURRENCY} in parallel)  registry: ${relative(process.cwd(), REGISTRY_DIR)}`,
    ),
  );
  if (FLAGS.dryRun) log(dim("   --dry-run: no files will be written"));
  if (FLAGS.noReview) log(yellow("   --no-review: skipping Claude audit"));
  if (FLAGS.rereview) log(dim("   --rereview: reviewing registry files, upstream is not fetched"));
  log();

  const allSkills = collectAllSkillPaths();
  const retryFailed = FLAGS.retryFailed ? collectRetryFailedSkillNames() : null;
  if (retryFailed) {
    if (retryFailed.size === 0) {
      log(green("No failed or blocked skills found in the last report."));
      process.exit(0);
    }
    log(
      dim(
        `   --retry-failed: retrying ${retryFailed.size} skill${retryFailed.size === 1 ? "" : "s"}`,
      ),
    );
    log();
  }

  const byRepo = groupSkillsByRepo(allSkills, retryFailed);
  if (FLAGS.retryFailed && byRepo.size === 0) {
    log(green("No retryable skills from the last report are present in the current skills map."));
    process.exit(0);
  }

  const manifest = loadManifest();
  if (!FLAGS.dryRun) registryUpdate = prepareRegistry(REGISTRY_DIR);
  manifest.reviewer = reviewerInfo();

  const report = {
    generatedAt: new Date().toISOString(),
    totals: {
      repos: byRepo.size,
      skills: 0,
      approved: 0,
      pending: 0,
      noted: 0,
      warned: 0,
      rejected: 0,
      unchanged: 0,
      missing: 0,
    },
    rejected: [],
    noted: [],
    warned: [],
    missing: [],
    errors: [],
  };
  // Reviews run in the background while the next repos are downloaded.
  const reviewLimit = createLimiter(REVIEW_CONCURRENCY);
  const reviews = [];
  let fatalError = null;
  const queueReview = (skill) => {
    reviews.push(
      reviewLimit(() =>
        reviewAndStore(skill, filesForReview(skill.relFiles), manifest, report),
      ).catch((err) => {
        fatalError ??= err;
      }),
    );
  };

  for (const [repo, skills] of byRepo) {
    if (fatalError) break;
    log(bold(repo) + dim(` (${skills.length} skill${skills.length === 1 ? "" : "s"})`));

    if (FLAGS.rereview) {
      for (const { full, skillName } of skills) {
        report.totals.skills++;
        const entry = manifest.skills[skillName];
        if (!entry) {
          log(red(`   ✘ ${skillName}`) + dim(" — not in the registry yet"));
          report.totals.missing++;
          report.missing.push(full);
          continue;
        }
        try {
          queueReview(readRegistrySkill(skillName, entry));
        } catch (err) {
          log(red(`   ✘ ${skillName}`) + dim(` — ${terminalText(err.message)}`));
          report.errors.push({ skill: full, reason: err.message });
        }
      }
      continue;
    }

    let sha;
    let upstream;
    const tmpDir = mkdtempSync(join(tmpdir(), "autoskills-sync-"));

    try {
      const head = resolveRepoHead(repo);
      sha = head.sha;

      const manifestSha = getManifestRepoSha(manifest, repo, skills);
      if (manifestSha === sha) {
        for (const { skillName } of skills) {
          log(dim(`   · ${skillName} — unchanged`));
          report.totals.skills++;
          report.totals.unchanged++;
        }
        rmSync(tmpDir, { recursive: true, force: true });
        continue;
      }

      const names = skills.map((skill) => skill.skillName);
      upstream = GITHUB_TOKEN
        ? await fetchSkills(repo, sha, names)
        : sparseSkills(repo, head, names, tmpDir);
    } catch (err) {
      log(red(`   ✘ repo fetch failed: ${terminalText(err.message)}`));
      for (const s of skills) {
        report.errors.push({ skill: s.full, reason: err.message });
      }
      rmSync(tmpDir, { recursive: true, force: true });
      continue;
    }

    for (const { full, skillName } of skills) {
      report.totals.skills++;
      const selection = upstream.selected.get(skillName);
      if (!selection) {
        log(red(`   ✘ ${skillName}`) + dim(` — SKILL.md not found in ${repo}`));
        report.totals.missing++;
        report.missing.push(full);
        continue;
      }

      let relFiles;
      try {
        relFiles = await readSelectedFiles(selection.files, upstream.read);
      } catch (err) {
        log(red("   ✘ " + skillName + " — " + terminalText(err.message)));
        report.errors.push({ skill: full, reason: err.message });
        continue;
      }
      const shaMap = Object.fromEntries(relFiles.map(({ rel, buf }) => [rel, digest(buf)]));
      const bundleHash = digest(
        relFiles
          .map((f) => `${f.rel}:${shaMap[f.rel]}`)
          .sort()
          .join("\n"),
      );

      const prev = manifest.skills[skillName];
      if (prev && prev.review?.status !== "pending" && prev.bundleHash === bundleHash) {
        log(dim(`   · ${skillName} — unchanged`));
        report.totals.unchanged++;
        continue;
      }

      queueReview({ repo, full, skillName, sha, relFiles, shaMap, bundleHash });
    }

    rmSync(tmpDir, { recursive: true, force: true });
  }

  if (reviews.length > 0) {
    log();
    log(dim(`   waiting for ${reviews.length} review(s)…`));
  }
  await Promise.all(reviews);
  if (fatalError) throw fatalError;

  if (!FLAGS.dryRun) {
    manifest.generatedAt = new Date().toISOString();
    registryUpdate.commit(manifest);
    const temp = REPORT_PATH + "." + randomUUID();
    try {
      writeFileSync(temp, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
      renameSync(temp, REPORT_PATH);
    } finally {
      rmSync(temp, { force: true });
    }
  }

  log();
  log(bold("Summary"));
  log(
    `   ${green(`${report.totals.approved} approved`)}` +
      `  ${yellow(`${report.totals.pending} pending`)}` +
      `  ${cyan(`${report.totals.noted} with notes`)}` +
      `  ${yellow(`${report.totals.warned} with warnings`)}` +
      `  ${red(`${report.totals.rejected} blocked`)}` +
      `  ${dim(`${report.totals.unchanged} unchanged`)}` +
      `  ${dim(`${report.totals.missing} missing`)}` +
      `  ${dim(`${report.errors.length} errors`)}`,
  );
  if (!FLAGS.dryRun) log(dim(`   report: ${relative(process.cwd(), REPORT_PATH)}`));
  log();

  const exitBad =
    report.totals.rejected > 0 || report.totals.missing > 0 || report.errors.length > 0;
  process.exitCode = exitBad ? 1 : 0;
}

main()
  .finally(() => registryUpdate?.close())
  .catch((err) => {
    log(red(`\n✘ Fatal: ${terminalText(err.message)}\n`));
    if (FLAGS.verbose) console.error(err);
    process.exit(1);
  });
