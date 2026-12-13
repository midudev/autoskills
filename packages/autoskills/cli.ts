import { resolve, dirname, join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createInterface } from "node:readline/promises";
import { detectAgents, workspaceDirs, AGENT_FOLDER_MAP } from "./lib.ts";
import { projectReport, type Candidate, type Report } from "./manager.ts";
import { intents, type Intent } from "./recommendations.ts";
import { removeInstalledSkills, skillIdForPath } from "./inventory.ts";
import { changes } from "./changes.ts";
import { readLock } from "./integrity.ts";

import { bold, dim, green, yellow, cyan, red, pink, gray, muted } from "./colors.ts";
import { printBanner, multiSelect, formatTime } from "./ui.ts";
import { offerCliUpdate, shouldCheckCliUpdate } from "./cli-update.ts";
import { clearAutoskillsCache, getAutoskillsCacheDir, installAll } from "./installer.ts";
import type { InstallSecurityCheck } from "./installer.ts";
import { cleanupClaudeMd } from "./claude.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const { version: VERSION, packageDir } = (() => {
  for (const base of [__dirname, resolve(__dirname, "..")]) {
    const p = join(base, "package.json");
    if (!existsSync(p)) continue;
    try {
      const pkg = JSON.parse(readFileSync(p, "utf-8"));
      if (pkg.name === "autoskills" && typeof pkg.version === "string")
        return { version: pkg.version, packageDir: base };
    } catch {}
  }
  return { version: "0.0.0", packageDir: __dirname };
})();
const ISSUES_URL = "https://github.com/midudev/autoskills/issues";

// ── CLI ──────────────────────────────────────────────────────

const commands = [
  "install",
  "doctor",
  "check",
  "audit",
  "context",
  "update",
  "restore",
  "search",
  "add",
  "remove",
  "ui",
];
interface CliOptions {
  cwd: string;
  tty: boolean;
  log: (line?: string) => void;
}

type Log = CliOptions["log"];

function showHelp(log: Log) {
  log(`
  autoskills — Manage project skills

    npx autoskills                       Review the project and choose changes
    npx autoskills doctor                Diagnose installation and recommendations
    npx autoskills check --json          Check project drift in CI
    npx autoskills audit                 Inspect hashes, scripts and registry reviews
    npx autoskills context               Estimate description and SKILL.md tokens
    npx autoskills search [query]        Browse the registry
    npx autoskills add <name...>         Install specific registry skills
    npx autoskills update [name...]      Update managed skills
    npx autoskills restore <name>        Restore the cached previous bundle
    npx autoskills remove <name...>      Remove managed project skills
    npx autoskills install --frozen-lockfile   Reproduce locked bundles
    npx autoskills ui [--port N] [--no-open]  Open the local desk

    --diff                    Preview changed lines on update (may download to cache)
    --minimal                 Essential skills only
    --for <intent>            ${Object.keys(intents).join(", ")}
    --workspace <path>        Target a declared workspace
    -a, --agent <agents...>   Target specific agents
    -y, --yes                 Apply without prompting (review checks still apply)
    --allow-warnings          Accept skills with security warnings
    --allow-pending           Accept bundles without a completed review
    --dry-run                 Preview without writing
    --json                    Machine-readable output
    --clear-cache             Delete cached downloads and rollback bundles
    -v, --verbose             Show install trace
    --no-update-check         Skip the interactive CLI update check
    -V, --version             Show the CLI version
    -h, --help                Show help
  `);
}

function parseArgs(argv: string[], cwd: string) {
  const args = [...argv];
  const names: string[] = [],
    agents: string[] = [];
  let command = "",
    workspace = "",
    intent: Intent | undefined,
    port: number | undefined;
  const flags = new Set<string>();
  while (args.length) {
    const arg = args.shift()!;
    const value = () => {
      if (!args[0] || args[0].startsWith("-")) throw new Error("Missing value for " + arg);
      return args.shift()!;
    };
    if (arg === "--workspace") workspace = value();
    else if (arg === "--for") {
      const key = value();
      if (!Object.hasOwn(intents, key)) throw new Error("Unknown intent: " + key);
      intent = key as Intent;
    } else if (arg === "--port" || arg === "-p") {
      port = Number(value());
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port");
    } else if (arg === "-a" || arg === "--agent") {
      do {
        agents.push(value());
      } while (args[0] && !args[0].startsWith("-"));
    } else if (
      [
        "--diff",
        "-y",
        "--yes",
        "--allow-warnings",
        "--allow-pending",
        "--json",
        "--minimal",
        "--dry-run",
        "--frozen-lockfile",
        "-v",
        "--verbose",
        "--no-open",
        "--no-update-check",
        "--version",
        "-V",
        "--clear-cache",
        "-h",
        "--help",
      ].includes(arg)
    )
      flags.add(arg);
    else if (arg.startsWith("-")) throw new Error("Unknown option: " + arg);
    else if (!command) command = arg;
    else names.push(arg);
  }
  if (flags.has("--diff") && command !== "update") throw new Error("Use update --diff");
  if (flags.has("--clear-cache") && command) throw new Error("Use --clear-cache separately");
  if (command && !commands.includes(command)) throw new Error("Unknown command: " + command);
  if (names.length && !["search", "update", "add", "remove", "restore"].includes(command))
    throw new Error("Unexpected skill name");
  if (["add", "remove", "restore"].includes(command) && !names.length)
    throw new Error("Provide a skill name");
  if (flags.has("--frozen-lockfile") && (command !== "install" || intent || flags.has("--minimal")))
    throw new Error("Use install --frozen-lockfile without filters");
  if (
    (intent || flags.has("--minimal")) &&
    !["", "install", "doctor", "check", "search"].includes(command)
  )
    throw new Error("Filters are not supported for " + command);
  for (const agent of agents)
    if (!["universal", "codex", "cursor", ...Object.values(AGENT_FOLDER_MAP)].includes(agent))
      throw new Error("Unknown agent: " + agent);
  const projectDir = resolve(cwd, workspace);
  if (workspace && projectDir !== cwd && !workspaceDirs(cwd).includes(projectDir))
    throw new Error("Unknown workspace: " + workspace);
  return {
    command,
    projectDir,
    intent,
    port,
    names: [...new Set(names)],
    agents: agents.length ? agents : detectAgents(),
    flags,
  };
}

function formatSkillLabel(skill: string, { styled = false }: { styled?: boolean } = {}): string {
  if (/^https?:\/\//i.test(skill)) {
    return styled ? cyan(skill) : skill;
  }

  const parts = skill.split("/");
  if (parts.length !== 3) {
    return styled ? cyan(skill) : skill;
  }

  const [author, , skillName] = parts;
  if (!styled) {
    return `${author} › ${skillName}`;
  }

  return `${muted(author)} ${gray("›")} ${cyan(bold(skillName))}`;
}

function securityTag(check: InstallSecurityCheck | null): { plain: string; styled: string } {
  if (check?.status === "pending")
    return { plain: " (review pending)", styled: yellow(" (review pending)") };
  if (check?.status === "warning") {
    const plain = " (security check ⚠)";
    return { plain, styled: yellow(plain) };
  }
  if (check?.status === "info") {
    const plain = " (security note)";
    return { plain, styled: dim(plain) };
  }
  return { plain: "", styled: "" };
}

function formatSecurityDetail(check: InstallSecurityCheck, width: number): string[] {
  const indent = "       ";
  const textWidth = Math.max(20, width - indent.length - 2);
  const lines = [
    check.status === "pending"
      ? yellow("     ? Review pending for " + check.name)
      : check.status === "warning"
        ? yellow(`     ⚠ Security check for ${check.name}:`)
        : cyan(`     ℹ Security note for ${check.name}:`),
  ];

  for (const finding of check.findings.map((f) => f.trim()).filter(Boolean)) {
    const [first, ...rest] = wrapText(finding, textWidth);
    lines.push(`${indent}• ${first}`);
    for (const line of rest) lines.push(`${indent}  ${line}`);
  }

  const summary = check.summary.trim();
  if (summary) {
    for (const line of wrapText(summary, textWidth + 2)) lines.push(dim(`${indent}${line}`));
  }
  lines.push("");
  return lines;
}

function stripAnsi(str: string): string {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\[[0-9;]*m/g, "");
}

function extractErrorLines(stderr: string, output: string): string[] {
  const raw = stderr?.trim() || output?.trim() || "";
  const noisePatterns = [
    /^npm\s+(warn|notice|http)\b/i,
    /^npm\s+error\s*$/i,
    /^\s*$/,
    /^>\s/,
    /^added\s+\d+\s+packages/i,
    /^up to date/i,
    /^npm error A complete log of this run/i,
    /^npm error\s+[\w/\\:.-]+debug-\d+\.log$/i,
  ];

  return stripAnsi(raw)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !noisePatterns.some((p) => p.test(l)));
}

function briefErrorReason(stderr: string, output: string): string {
  const lines = extractErrorLines(stderr, output);
  if (lines.length === 0) return "Unknown error";
  const line = lines[0];
  return line.length > 80 ? line.slice(0, 77) + "..." : line;
}

function visiblePad(value: string, width: number): string {
  return value + " ".repeat(Math.max(0, width - stripAnsi(value).length));
}

function truncateVisible(value: string, width: number): string {
  const plain = stripAnsi(value);
  if (plain.length <= width) return value;
  if (width <= 1) return "…";
  return plain.slice(0, width - 1) + "…";
}

function wrapText(value: string, width: number): string[] {
  if (width <= 0) return [value];
  const words = value.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];

  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (word.length > width) {
      if (line) {
        lines.push(line);
        line = "";
      }
      for (let i = 0; i < word.length; i += width) {
        lines.push(word.slice(i, i + width));
      }
      continue;
    }

    const next = line ? `${line} ${word}` : word;
    if (next.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }

  if (line) lines.push(line);
  return lines;
}

function formatSecurityFindings(check: InstallSecurityCheck): string | null {
  const findings = check.findings.map((finding) => finding.trim()).filter(Boolean);
  if (findings.length === 0) return null;

  const summary = check.summary.trim();
  return [summary, findings.join("; ")].filter(Boolean).join(" ");
}

function printSecurityChecks(log: Log, checks: InstallSecurityCheck[]): void {
  const checksWithFindings = checks
    .map((check) => ({ check, findings: formatSecurityFindings(check) }))
    .filter((entry): entry is { check: InstallSecurityCheck; findings: string } =>
      Boolean(entry.findings),
    );
  if (checksWithFindings.length === 0) return;

  const sorted = checksWithFindings.sort((a, b) => a.check.name.localeCompare(b.check.name));
  const skillWidth = Math.min(34, Math.max(5, ...sorted.map(({ check }) => check.name.length)));
  const checkWidth = 7;
  const terminalWidth = process.stdout.columns || 100;
  const findingsWidth = Math.max(40, terminalWidth - skillWidth - checkWidth - 16);

  log();
  log(cyan("   ◆ ") + bold("Security checks"));
  log();
  log(
    dim(
      `   | ${visiblePad("Skill", skillWidth)} | ${visiblePad("Check", checkWidth)} | ${visiblePad("Findings", findingsWidth)} |`,
    ),
  );
  log(
    dim(
      `   | ${"-".repeat(skillWidth)} | ${"-".repeat(checkWidth)} | ${"-".repeat(findingsWidth)} |`,
    ),
  );

  for (const { check, findings } of sorted) {
    const status =
      check.status === "pending"
        ? yellow("pending")
        : check.status === "warning"
          ? yellow("warning")
          : check.status === "info"
            ? cyan("info")
            : green("ok");
    const lines = wrapText(findings, findingsWidth);
    log(
      `   | ${visiblePad(truncateVisible(check.name, skillWidth), skillWidth)} | ${visiblePad(status, checkWidth)} | ${visiblePad(lines[0], findingsWidth)} |`,
    );
    for (const line of lines.slice(1)) {
      log(
        `   | ${visiblePad("", skillWidth)} | ${visiblePad("", checkWidth)} | ${visiblePad(line, findingsWidth)} |`,
      );
    }
  }
}

interface SummaryOptions {
  installed: number;
  failed: number;
  errors: {
    name: string;
    output: string;
    stderr: string;
    exitCode: number | null;
    command: string;
  }[];
  elapsed: number;
  verbose: boolean;
}

function printSummary(
  log: Log,
  { installed, failed, errors, elapsed, verbose }: SummaryOptions,
): void {
  log();

  if (failed === 0) {
    log(
      green(
        bold(
          `   ✔ Done! ${installed} skill${installed !== 1 ? "s" : ""} installed in ${formatTime(elapsed)}.`,
        ),
      ),
    );
  } else {
    log(
      yellow(
        `   Done: ${green(`${installed} installed`)}, ${red(`${failed} failed`)} in ${formatTime(elapsed)}.`,
      ),
    );

    if (errors.length > 0) {
      log();
      log(bold(red("   Errors:")));
      for (const { name, output, stderr, exitCode, command } of errors) {
        log(red(`     ✘ ${name}`));

        if (verbose) {
          if (exitCode !== undefined && exitCode !== null) {
            log(dim(`       exit code ${exitCode}`));
          }

          const errorLines = extractErrorLines(stderr, output);
          if (errorLines.length > 0) {
            log();
            for (const line of errorLines.slice(0, 20)) {
              log(dim(`       ${line}`));
            }
            if (errorLines.length > 20) {
              log(dim(`       … (${errorLines.length - 20} more lines)`));
            }
          }

          if (command) {
            log();
            log(dim(`       command: ${command}`));
          }
          log();
        } else {
          const reason = briefErrorReason(stderr, output);
          log(dim(`       ${reason}`));
        }
      }
      log();
      if (!verbose) {
        log(dim("   Run again with --verbose to see the full error details."));
      }
      log(dim(`   If it looks like an autoskills bug, please create an issue: ${ISSUES_URL}`));
    }
  }

  log();
  log(pink("   Enjoyed autoskills? Consider sponsoring → https://github.com/sponsors/midudev"));
  log();
}

function overview(log: Log, report: Report) {
  for (const w of report.workspaces) {
    const title = w.path === "." ? "Project" : w.path;
    log(cyan("   ◆ " + title + "  ") + [...w.technologies, ...w.combos].join(" · "));
    if (!w.technologies.length && w.isFrontend) log("     Web frontend detected");
  }
  if (!report.workspaces.some((w) => w.technologies.length || w.isFrontend))
    log("   No supported technologies detected.");
  const c = report.counts;
  log(
    bold(
      `   ${c.current} current · ${c.updates} updates · ${c.available} available · ${c.issues} issues\n`,
    ),
  );
}

function showContext(log: Log, { context: c }: Report) {
  log(bold("   Estimated project tokens (~4 characters/token)"));
  log(`   Descriptions: ${c.description} · Full SKILL.md files: ${c.instructions}\n`);
  for (const e of c.entries)
    log(
      `   ${e.name.padEnd(32)} ${String(e.description).padStart(6)}  ${String(e.instructions).padStart(7)}  ${cyan("▰".repeat(Math.ceil((16 * e.instructions) / (c.entries[0].instructions || 1))))}`,
    );
  for (const group of c.overlaps) log(yellow("   Possible overlap: " + group.join(", ")));
  for (const name of c.duplicates) log(yellow("   Duplicate: " + name));
}

function label(s: Candidate) {
  return formatSkillLabel(s.skill, { styled: true }) + securityTag(s.security).styled;
}
function list(log: Log, items: Candidate[], details = true) {
  for (const item of items) {
    log(
      "   " +
        label(item) +
        dim(
          "  · " +
            [
              item.status,
              item.tier,
              ...item.reasons,
              ...item.workspaces.filter((w) => w !== "."),
            ].join(" · "),
        ),
    );
    if (item.changedFiles.length && details)
      log(
        dim(
          "     " +
            item.changedFiles.length +
            " files differ · " +
            item.changedFiles
              .slice(0, 5)
              .map((f) => f.change + " " + f.file)
              .join(", "),
        ),
      );
  }
  if (details)
    printSecurityChecks(
      log,
      items.map((c) => c.security).filter((c) => c.status !== "ok"),
    );
}
function diagnose(log: Log, report: Report, audit: boolean) {
  if (audit) {
    for (const s of report.skills) {
      log(
        bold("   " + s.name) +
          " · " +
          (s.managed && s.localHash && s.localHash === s.lockedHash
            ? "matches lock"
            : "unverified") +
          " · " +
          s.status,
      );
      log(
        "     Registry: " +
          s.source +
          " @ " +
          s.commit.slice(0, 10) +
          " · review " +
          s.security.status,
      );
      if (s.localHash !== s.registryHash)
        log(yellow("     Review applies only to the registry bundle."));
      if (s.allowedTools) log("     Declared tools: " + s.allowedTools);
      if (s.networkHints.length)
        log("     Possible external commands: " + s.networkHints.join(", "));
      if (s.localScripts.length) log("     Local scripts: " + s.localScripts.join(", "));
      if (s.scripts.length) log("     Registry scripts: " + s.scripts.join(", "));
      if (s.security.status !== "ok")
        log("     " + [s.security.summary, ...s.security.findings].join(" "));
    }
    for (const s of report.unmanaged)
      log("   " + s.name + " · unmanaged · " + s.agent + " " + s.scripts.join(", "));
  } else {
    overview(log, report);
    list(
      log,
      [...report.skills, ...report.recommended.filter((s) => s.status === "available")],
      false,
    );
    for (const name of report.unmatched) log(yellow("   Outside detected stack: " + name));
    for (const name of report.context.duplicates) log(yellow("   Duplicate: " + name));
    for (const group of report.context.overlaps)
      log(yellow("   Possible overlap: " + group.join(", ")));
    if (report.counts.updates) log(cyan("\n   Review updates with autoskills update --dry-run"));
  }
  for (const issue of report.issues) log(red("   ! " + issue));
}

async function ask(question: string) {
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await reader.question(question)).trim();
  } finally {
    reader.close();
  }
}
async function choose(items: Candidate[], defaults: Candidate[]) {
  if (!items.length) return [];
  return multiSelect(items, {
    labelFn: label,
    hintFn: (s) => [s.status, ...s.reasons].join(" · "),
    groupFn: (s) => s.tier,
    detailFn: (s, _i, width) => [
      ...(s.changedFiles.length
        ? [
            "     " +
              s.changedFiles.length +
              " files differ · " +
              s.changedFiles
                .slice(0, 3)
                .map((f) => f.file)
                .join(", "),
          ]
        : []),
      ...(s.security.status === "ok" ? [] : formatSecurityDetail(s.security, width)),
    ],
    initialSelected: items.map((s) => defaults.includes(s)),
    shortcuts: [
      { key: "n", label: "new", fn: (rows) => rows.map((s) => s.status === "available") },
      { key: "u", label: "updates", fn: (rows) => rows.map((s) => s.status === "update") },
      { key: "r", label: "recommended", fn: (rows) => rows.map((s) => defaults.includes(s)) },
    ],
  });
}

export async function runCli(argv: string[], options: CliOptions): Promise<number> {
  const json = argv.includes("--json");
  try {
    return (await execute(argv, options, json)) ?? 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    options.log(json ? JSON.stringify({ error: message }) : red("   " + message));
    return 1;
  }
}

async function execute(argv: string[], { cwd, tty: terminal, log }: CliOptions, json: boolean) {
  const tty = terminal && !json;
  const { command, projectDir, port, agents, intent, names, flags } = parseArgs(argv, cwd);
  const dry = flags.has("--dry-run"),
    yes = flags.has("-y") || flags.has("--yes"),
    frozen = flags.has("--frozen-lockfile");
  const verbose = flags.has("-v") || flags.has("--verbose");
  if (flags.has("-h") || flags.has("--help")) return showHelp(log);
  if (flags.has("--version") || flags.has("-V"))
    return log(json ? JSON.stringify({ version: VERSION }) : VERSION);
  if (shouldCheckCliUpdate(command, flags, tty)) {
    const exitCode = await offerCliUpdate(VERSION, packageDir, getAutoskillsCacheDir(), ask, argv);
    if (exitCode !== undefined) return exitCode;
  }
  if (flags.has("--clear-cache")) {
    if (dry) return log(json ? '{"dryRun":true}' : "   Cache unchanged.");
    const result = clearAutoskillsCache();
    return log(
      json
        ? JSON.stringify(result)
        : (result.removed ? "Cleared autoskills cache: " : "No autoskills cache found: ") +
            result.cacheDir,
    );
  }
  async function ui() {
    if (json || dry) throw new Error("ui requires a live server without --json or --dry-run");
    const { runDesk } = await import("./desk.ts");
    await runDesk({
      projectDir,
      port,
      open: !flags.has("--no-open") && process.env.AUTOSKILLS_UI_NO_OPEN !== "1",
    });
  }
  if (command === "ui") return ui();
  const report = projectReport(projectDir, intent);
  const { catalog, skills, context } = report;
  const recommendations = report.recommended.filter((s) => !flags.has("--minimal") || s.essential);
  report.counts.available = recommendations.filter((s) => s.status === "available").length;
  if (!json && !command) await printBanner(VERSION, log, tty);
  if (command === "context") return json ? log(JSON.stringify(context)) : showContext(log, report);
  if (["doctor", "check", "audit"].includes(command)) {
    const missing = recommendations
      .filter((s) => s.tier === "recommended" && s.status === "available")
      .map((s) => s.name);
    const ok = !report.issues.length && !missing.length && !report.counts.updates;
    if (json) {
      log(
        JSON.stringify({
          ...report,
          catalog: undefined,
          recommended: recommendations,
          missing,
          ok,
        }),
      );
    } else {
      diagnose(log, { ...report, recommended: recommendations }, command === "audit");
      if (command === "check")
        log(ok ? green("   Checks passed") : yellow("   Project drift detected"));
    }
    return command === "check" && !ok ? 1 : 0;
  }
  let action = command || "install";
  let query = names.join(" ");
  const interactive = tty && !yes && !dry && !frozen;
  if (!json && action === "install" && !frozen) overview(log, report);
  if (!command && interactive && !intent && !flags.has("--minimal")) {
    log(
      "   1  Review changes\n   2  Apply recommended changes\n   3  Explore skills\n   4  Run diagnostics\n   5  Open dashboard\n",
    );
    const answer = await ask("   Choose [1] or q to quit › ");
    if (answer === "5") return ui();
    if (answer === "4") return diagnose(log, report, false);
    if (answer === "3") action = "search";
    else if (answer === "2") action = "apply";
    else if (answer && answer !== "1") return;
  }
  const lookup = (name: string) => {
    const item = catalog.find((c) => c.name === name || c.skill === name);
    if (!item) throw new Error("Unknown registry skill: " + name);
    return item;
  };
  let choices: Candidate[] = [];
  if (action === "search") {
    if (!query && interactive)
      query = await ask("   Search name, author or technology (Enter for all) › ");
    choices = (intent || flags.has("--minimal") ? recommendations : catalog).filter((s) =>
      [s.skill, ...s.sources].join(" ").toLowerCase().includes(query.toLowerCase()),
    );
    if (!interactive) {
      if (json) return log(JSON.stringify(choices));
      list(log, choices, false);
      return log("   " + choices.length + " matches");
    }
    choices = choices.filter((s) => ["available", "update", "missing"].includes(s.status));
  } else if (frozen) {
    const lock = readLock(projectDir);
    if (!lock) throw new Error("Missing skills-lock.json");
    choices = Object.keys(lock.skills).map(lookup);
    if (choices.some((s) => !s.managed || s.status === "modified" || s.status === "external"))
      throw new Error("Cannot reproduce modified or external skills");
  } else if (action === "update") {
    choices = names.length
      ? names.map(lookup)
      : skills.filter(
          (s) => s.managed && ["update", "missing", "modified", "external"].includes(s.status),
        );
    if (choices.some((s) => !s.managed))
      throw new Error("Only AutoSkills-managed skills can be updated");
  } else if (action === "remove" || action === "restore" || action === "add") {
    choices = names.map(lookup);
    if (action !== "add" && choices.some((s) => !s.managed || !s.installed))
      throw new Error(
        "Only installed AutoSkills-managed skills can be " +
          (action === "remove" ? "removed" : "restored"),
      );
    if (action === "restore" && choices.some((s) => !s.previousHash))
      throw new Error("No previous version recorded");
  } else {
    choices = recommendations
      .slice()
      .sort(
        (a, b) =>
          ["recommended", "optional", "specialized"].indexOf(a.tier) -
          ["recommended", "optional", "specialized"].indexOf(b.tier),
      );
  }
  // A registry review covers only the exact bytes that were reviewed.
  if (frozen || action === "restore") {
    choices = choices.map((s) => {
      const target = frozen ? s.lockedHash : s.previousHash;
      if (target === s.registryHash) return s;
      return {
        ...s,
        security: {
          name: s.name,
          status: "pending",
          summary: "The registry review does not cover this bundle.",
          findings: [],
        },
      };
    });
  }
  const blocked = choices.filter((s) => s.status === "modified" || s.status === "external");
  if (blocked.length && !["install", "apply"].includes(action))
    throw new Error(
      "Local changes or another source protected: " + blocked.map((s) => s.name).join(", "),
    );
  const actionable = choices.filter(
    (s) =>
      !blocked.includes(s) &&
      (frozen || s.status !== "current" || ["add", "restore", "remove"].includes(action)),
  );
  const defaults = actionable.filter((s) =>
    action === "search"
      ? false
      : action === "install" || action === "apply"
        ? frozen || s.tier === "recommended"
        : true,
  );
  const preview = dry || (!tty && !yes && !frozen);
  if (flags.has("--diff")) {
    const diffs = [];
    for (const item of choices.filter((c) => c.status === "update")) {
      const files = await changes(projectDir, item);
      diffs.push({ name: item.name, files });
      if (!json)
        for (const file of files) {
          log(bold(item.name + "/" + file.file) + " · " + file.change);
          for (const line of file.lines ?? [])
            log((line.startsWith("+") ? green : red)(line.replace(/\p{Cc}/gu, " ")));
          if (file.truncated) log(dim("… preview limited"));
        }
    }
    if (json) return log(JSON.stringify(diffs));
    if (!diffs.length) log("   No updates");
    return;
  }
  if (preview) {
    if (json)
      return log(
        JSON.stringify({
          action,
          agents,
          workspaces: report.workspaces,
          dryRun: true,
          choices,
          selected: defaults.map((s) => s.name),
        }),
      );
    list(log, choices);
    log(dim("   Agents: " + agents.join(", ")));
    return log(
      dim(
        dry
          ? "   --dry-run: nothing was installed."
          : "   Preview only. Use --yes to apply changes without a terminal.",
      ),
    );
  }
  if (!json && blocked.length)
    log(yellow("   Skipping protected skills: " + blocked.map((s) => s.name).join(", ")));
  if (interactive && action !== "apply" && actionable.length)
    log(
      bold(
        "   " +
          ({
            remove: "Remove from project",
            restore: "Restore previous bundles",
            update: "Update managed skills",
            search: "Add from catalog",
          }[action] ?? "Review skills to install or update"),
      ),
    );
  const selected =
    interactive && action !== "apply" ? await choose(actionable, defaults) : defaults;
  const skipped = blocked.map((s) => s.name);
  if (!selected.length)
    return log(
      json
        ? JSON.stringify({ action, installed: 0, failed: 0, skipped })
        : "   No changes selected.",
    );
  if (!json) {
    log(
      bold(
        "   " +
          (frozen
            ? "Frozen install"
            : action === "remove"
              ? "Remove"
              : action === "restore"
                ? "Restore"
                : "Install or update"),
      ),
    );
    list(log, selected);
  }
  if (action === "remove") {
    const ids = selected.map((s) => skillIdForPath(join(projectDir, ".agents", "skills", s.name)));
    const result = removeInstalledSkills(ids, { projectDir, homeDir: projectDir });
    log(
      json
        ? JSON.stringify(result)
        : `   Removed ${result.removed.length}. ${result.errors.map((e) => e.error).join(", ")}`,
    );
    return result.errors.length ? 1 : 0;
  }
  // Check the whole selection before writing any skill, including in frozen installs.
  const approvals = [];
  for (const [status, flag] of [
    ["warning", "--allow-warnings"],
    ["pending", "--allow-pending"],
  ] as const) {
    if (flags.has(flag)) continue;
    const names = selected.filter((s) => s.security.status === status).map((s) => s.name);
    if (names.length) approvals.push(names.join(", ") + " (" + flag + ")");
  }
  if (approvals.length) {
    const message = "Review required before installing: " + approvals.join(", ");
    if (!interactive) throw new Error(message);
    if ((await ask("   " + message + ". Continue? [y/N] ")).toLowerCase() !== "y") return;
  }
  const start = Date.now();
  const result = await installAll(selected, agents, {
    projectDir,
    verbose: verbose && !json,
    quiet: json,
    frozen,
    restore: action === "restore",
  });
  if (result.installed && !frozen && ["install", "apply"].includes(action))
    cleanupClaudeMd(projectDir);
  if (json) log(JSON.stringify({ action, skipped, ...result }));
  else printSummary(log, { ...result, elapsed: Date.now() - start, verbose });
  return result.failed ? 1 : 0;
}
