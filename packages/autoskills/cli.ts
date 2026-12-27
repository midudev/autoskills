import { resolve, join } from "node:path";
import { packageDir, VERSION } from "./package-info.ts";
import { detectAgents, detectProjectsAsync, workspaceDirs, AGENT_FOLDER_MAP } from "./lib.ts";
import { contextReport, projectReport, type Candidate, type Report } from "./manager.ts";
import { intents, type Intent } from "./recommendations.ts";
import {
  agentLabel,
  buildLibrary,
  removeInstalledSkills,
  scanInstalledSkills,
  skillIdForPath,
  type LibrarySkill,
} from "./inventory.ts";
import { changes } from "./changes.ts";
import { checkDrawer, readLock, type BundleChecks } from "./integrity.ts";

import { bold, dim, green, yellow, cyan, red, pink, terminalText } from "./colors.ts";
import { printBanner, multiSelect, actionMenu, formatTime } from "./ui.ts";
import { offerCliUpdate, shouldCheckCliUpdate } from "./cli-update.ts";
import { clearAutoskillsCache, getAutoskillsCacheDir, installAll } from "./installer.ts";
import {
  overview,
  list,
  contextView,
  section,
  paragraph,
  skillDetails,
  reviewLabel,
  width,
  wrapText,
} from "./terminal.ts";
import { cleanupClaudeMd } from "./claude.ts";
import type { RunningDesk } from "./desk.ts";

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
  "list",
];
interface CliOptions {
  cwd: string;
  tty: boolean;
  log: (line?: string) => void;
}

type Log = CliOptions["log"];

function showHelp(log: Log) {
  const help = `

    npx autoskills                       Review skills in the terminal or local dashboard
    npx autoskills doctor                Diagnose installation and recommendations
    npx autoskills check --json          Check project drift in CI
    npx autoskills audit                 Inspect hashes, scripts and registry reviews
    npx autoskills context               Estimate description and SKILL.md tokens
    npx autoskills list                  List installed skills by scope and agent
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
  `;
  log("  " + cyan(bold("autoskills")) + "  " + dim("v" + VERSION));
  for (const [index, group] of help
    .trim()
    .split(/\n\s*\n/)
    .entries()) {
    section(log, bold(index ? "Options" : "Commands"));
    for (const row of group.trim().split("\n")) {
      const [cmd, description] = row.trim().split(/\s{2,}/);
      const column = index ? 26 : 44;
      const available = width() - column - 2;
      if (available < 24) {
        paragraph(log, cmd, 2, cyan);
        paragraph(log, description);
      } else {
        const [first, ...rest] = wrapText(description, available);
        log("  " + cyan(cmd.padEnd(column)) + dim(first));
        for (const line of rest) log(" ".repeat(column + 2) + dim(line));
      }
    }
  }
  log();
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
    requestedAgents: agents,
    flags,
  };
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
    paragraph(
      log,
      `✓ ${installed} skill${installed === 1 ? "" : "s"} installed · ${formatTime(elapsed)}`,
      2,
      green,
    );
  } else {
    paragraph(log, `${installed} installed · ${failed} failed · ${formatTime(elapsed)}`, 2, yellow);
    if (errors.length > 0) {
      section(log, red("Errors"), errors.length);
      for (const { name, output, stderr, exitCode, command } of errors) {
        paragraph(log, "✘ " + name, 4, red);

        if (verbose) {
          if (exitCode !== undefined && exitCode !== null) {
            log(dim(`       exit code ${exitCode}`));
          }

          const errorLines = extractErrorLines(stderr, output);
          if (errorLines.length > 0) {
            log();
            for (const line of errorLines.slice(0, 20)) {
              paragraph(log, line, 6);
            }
            if (errorLines.length > 20) {
              log(dim(`       … (${errorLines.length - 20} more lines)`));
            }
          }

          if (command) {
            log();
            paragraph(log, "Command · " + command, 6);
          }
          log();
        } else {
          const reason = briefErrorReason(stderr, output);
          paragraph(log, reason, 6);
        }
      }
      log();
      if (!verbose) {
        paragraph(log, "Run again with --verbose for details.", 2);
      }
      paragraph(log, "Report a bug → " + ISSUES_URL, 2);
    }
  }

  log();
  paragraph(log, "Sponsor → https://github.com/sponsors/midudev", 2, pink);
  log();
}

function diagnose(log: Log, report: Report, audit: boolean, verbose = false, header = true) {
  if (audit) {
    for (const s of report.skills) {
      const verified = s.managed && s.localHash && s.localHash === s.lockedHash;
      section(log, bold(s.name));
      paragraph(
        log,
        [verified ? "matches lock" : "unverified", s.status, "review " + s.security.status].join(
          " · ",
        ),
        4,
        verified ? green : yellow,
      );
      paragraph(log, "Registry · " + s.source + " @ " + s.commit.slice(0, 10));
      if (s.localHash !== s.registryHash)
        paragraph(log, "Review applies only to the registry bundle.", 4, yellow);
      if (s.allowedTools) paragraph(log, "Declared tools · " + s.allowedTools);
      if (s.networkHints.length)
        paragraph(log, "Possible external commands · " + s.networkHints.join(", "));
      if (s.localScripts.length) paragraph(log, "Local scripts · " + s.localScripts.join(", "));
      if (s.scripts.length) paragraph(log, "Registry scripts · " + s.scripts.join(", "));
      if (s.security.status !== "ok")
        for (const note of [...s.security.findings, s.security.summary])
          paragraph(log, note, 4, yellow);
    }
    if (report.unmanaged.length) section(log, bold("Unmanaged"), report.unmanaged.length);
    for (const s of report.unmanaged) paragraph(log, [s.name, s.agent, ...s.scripts].join(" · "));
  } else {
    if (header) overview(log, report);
    list(
      log,
      [...report.skills, ...report.recommended.filter((s) => s.status === "available")],
      "diagnostics",
      verbose,
    );
    for (const name of report.unmatched)
      paragraph(log, "◇ Outside detected stack · " + name, 2, yellow);
    for (const name of report.context.duplicates)
      paragraph(log, "◇ Duplicate · " + name, 2, yellow);
    for (const group of report.context.overlaps) {
      paragraph(log, "◇ Possible overlap", 2, yellow);
      paragraph(log, group.join(" · "), 4);
    }
    if (report.counts.updates) {
      log();
      paragraph(log, "→ autoskills update --dry-run", 2, cyan);
    }
  }
  for (const issue of report.issues) paragraph(log, "! " + issue, 2, red);
  log();
}

function listInstalled(log: Log, library: LibrarySkill[]) {
  const groups: [string, LibrarySkill[]][] = [
    ["This project", library.filter((s) => !s.plugin && s.scope === "project")],
    ["Global", library.filter((s) => !s.plugin && s.scope === "system")],
    ["Plugins and synced", library.filter((s) => s.plugin)],
  ];
  for (const [title, skills] of groups) {
    if (!skills.length) continue;
    section(log, bold(title), skills.length);
    for (const s of skills) {
      const agents = s.placements.filter((p) => !p.broken).map((p) => agentLabel(p.drawer));
      const where =
        s.plugin === "claude.ai"
          ? "Synced from claude.ai"
          : s.plugin
            ? s.plugin + " plugin"
            : agents.join(", ") || "Broken link";
      paragraph(
        log,
        s.name +
          (s.enabled ? "" : yellow(" off")) +
          (s.origin.creator ? dim(" by " + s.origin.creator) : ""),
        2,
      );
      paragraph(log, where, 4, s.broken ? yellow : dim);
      if (!s.broken)
        paragraph(
          log,
          `~${s.tokens.description} tokens per session · ~${s.tokens.instructions} when used`,
          4,
        );
    }
  }
  if (!library.length) paragraph(log, "No skills installed yet.", 2);
  log();
}

async function ask(question: string) {
  const { createInterface } = await import("node:readline/promises");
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
    labelFn: (s) => bold(s.name),
    hintFn: (s) => reviewLabel(s) || s.status,
    groupFn: (s) => s.tier,
    detailFn: (s, _i, w) => skillDetails(s, w),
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
    if (json) options.log(JSON.stringify({ error: message }));
    else paragraph(options.log, "! " + message, 2, red);
    return 1;
  }
}

async function execute(argv: string[], { cwd, tty: terminal, log }: CliOptions, json: boolean) {
  const tty = terminal && !json;
  const { command, projectDir, port, requestedAgents, intent, names, flags } = parseArgs(argv, cwd);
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
            terminalText(result.cacheDir),
    );
  }
  const deskOptions = { projectDir, port, open: !flags.has("--no-open") };
  async function ui(active?: RunningDesk) {
    if (json || dry) throw new Error("ui requires a live server without --json or --dry-run");
    const { runDesk } = await import("./desk.ts");
    await runDesk(deskOptions, active, log);
  }
  if (command === "ui") return ui();
  if (command === "list") {
    const library = buildLibrary(
      // The library reads origin metadata only for drawers that use it.
      scanInstalledSkills({ projectDir }, { includeFiles: false, lock: null }).skills,
      { projectDir },
    );
    return json ? log(JSON.stringify(library)) : listInstalled(log, library);
  }
  if (command === "context") {
    checkDrawer(projectDir, ".agents");
    const lock = readLock(projectDir);
    const { skills } = scanInstalledSkills(
      { projectDir, homeDir: projectDir },
      { includeFiles: false, lock },
    );
    const context = contextReport(skills);
    return json ? log(JSON.stringify(context)) : contextView(log, { context });
  }
  const diagnostics = ["doctor", "check", "audit"].includes(command);
  const direct = frozen || ["add", "remove", "restore", "update"].includes(command);
  const frozenLock = frozen ? readLock(projectDir) : undefined;
  if (frozen && !frozenLock) throw new Error("Missing skills-lock.json");
  const checks: BundleChecks | undefined = frozen && !dry ? new Map() : undefined;
  // Keep the complete evidence in previews and interactive choices. Diffs
  // and explicit JSON mutations never display a recommendation or its rank.
  const needsEvidence = !flags.has("--diff") && !(direct && json && !dry && (yes || frozen));
  // The text overview includes totals for every installed skill. A JSON
  // installation plan only returns its candidates, even in a large project.
  const onlySuggestions = json && (command === "" || command === "install");
  const projects = needsEvidence ? await detectProjectsAsync(projectDir) : [];
  let report = projectReport(projectDir, intent, {
    lock: frozenLock,
    checks,
    // Locked operations use the canonical directory and the lock. The installer
    // validates agent destinations itself, right before publishing changes.
    inventory: !needsEvidence && command !== "add" ? [] : undefined,
    projects,
    targets: direct
      ? names.length
        ? new Set(names)
        : "locked"
      : onlySuggestions
        ? flags.has("--minimal")
          ? "essential"
          : "recommended"
        : undefined,
    includeFiles: command === "audit" || (json && diagnostics),
  });
  let recommendations = report.recommended.filter((s) => !flags.has("--minimal") || s.essential);
  report.counts.available = recommendations.filter((s) => s.status === "available").length;
  if (!json && !command) await printBanner(VERSION, log, tty);
  if (diagnostics) {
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
      diagnose(log, { ...report, recommended: recommendations }, command === "audit", verbose);
      if (command === "check")
        log(ok ? green("   Checks passed") : yellow("   Project drift detected"));
    }
    return command === "check" && !ok ? 1 : 0;
  }
  let action = command || "install";
  let query = names.join(" ");
  const interactive = tty && !yes && !dry && !frozen;
  if (!json && action === "install" && !frozen) {
    overview(log, report);
    if (interactive) log();
  }
  if (!command && interactive && !intent && !flags.has("--minimal")) {
    const actions = [
      "Review changes",
      "Apply recommendations",
      "Explore skills",
      "Run diagnostics",
      "Open dashboard",
    ];
    let active: RunningDesk | undefined;
    let changed = false;
    let answer: string;
    if (!process.env.CI) {
      try {
        const { startDesk, printDeskLink } = await import("./desk.ts");
        active = await startDesk({
          projectDir,
          port,
          open: false,
          onWrite: () => {
            changed = true;
          },
        });
        printDeskLink(active, log);
      } catch {
        log(yellow("  Dashboard unavailable. You can still review skills here."));
      }
    }
    try {
      answer = await actionMenu(actions);
      if (answer === "5") return await ui(active);
    } finally {
      await active?.close();
    }
    if (answer === "q") return;
    // Reuse stack detection, but refresh the inventory after a browser edit.
    if (changed) {
      report = projectReport(projectDir, intent, { projects, includeFiles: false });
      recommendations = report.recommended;
    }
    if (answer === "4") return diagnose(log, report, false, verbose, false);
    if (answer === "3") action = "search";
    else if (answer === "2") action = "apply";
    else if (answer && answer !== "1") return;
  }
  const { catalog, skills } = report;
  const lookup = (name: string) => {
    const item = catalog.find((c) => c.name === name || c.skill === name);
    if (!item) throw new Error("Unknown registry skill: " + name);
    return item;
  };
  // A short name and its owner/repository path can refer to the same skill.
  const named = () => [...new Set(names.map(lookup))];
  let choices: Candidate[];
  if (action === "search") {
    if (!query && interactive)
      query = await ask("   Search name, author or technology (Enter for all) › ");
    choices = (intent || flags.has("--minimal") ? recommendations : catalog).filter((s) =>
      [s.skill, ...s.sources].join(" ").toLowerCase().includes(query.toLowerCase()),
    );
    if (!interactive) {
      if (json) return log(JSON.stringify(choices));
      list(log, choices, "search", verbose);
      return log("   " + choices.length + " matches");
    }
    choices = choices.filter((s) => ["available", "update", "missing"].includes(s.status));
  } else if (frozenLock) {
    choices = Object.keys(frozenLock.skills).map(lookup);
    if (choices.some((s) => !s.managed || s.status === "modified" || s.status === "external"))
      throw new Error("Cannot reproduce modified or external skills");
  } else if (action === "update") {
    choices = names.length
      ? named()
      : skills.filter(
          (s) => s.managed && ["update", "missing", "modified", "external"].includes(s.status),
        );
    if (choices.some((s) => !s.managed))
      throw new Error("Only AutoSkills-managed skills can be updated");
  } else if (action === "remove" || action === "restore" || action === "add") {
    choices = named();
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
          log(bold(item.name + "/" + terminalText(file.file)) + " · " + file.change);
          for (const line of file.lines ?? [])
            log((line.startsWith("+") ? green : red)(terminalText(line)));
          if (file.truncated) log(dim("… preview limited"));
        }
    }
    if (json) return log(JSON.stringify(diffs));
    if (!diffs.length) log("   No updates");
    return;
  }
  const agents = requestedAgents.length ? requestedAgents : detectAgents();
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
    list(log, choices, "plan", verbose);
    paragraph(log, "Agents: " + agents.join(", "), 2);
    return paragraph(
      log,
      dry
        ? "--dry-run · nothing was installed."
        : "Preview only. Use --yes to apply changes without a terminal.",
      2,
      cyan,
    );
  }
  if (!json && blocked.length)
    paragraph(
      log,
      "Skipping protected skills · " + blocked.map((s) => s.name).join(", "),
      2,
      yellow,
    );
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
    const result = removeInstalledSkills(
      ids,
      { projectDir, homeDir: projectDir },
      "uninstall",
      new Map(selected.map((s) => [s.name, s.lockedHash])),
    );
    log(
      json
        ? JSON.stringify(result)
        : `   Removed ${result.removed.length}. ${result.errors.map((e) => terminalText(e.error)).join(", ")}`,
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
    paragraph(log, message, 2, yellow);
    if ((await ask("  Continue? [y/N] ")).toLowerCase() !== "y") return;
  }
  const start = Date.now();
  const result = await installAll(selected, agents, {
    projectDir,
    checks,
    verbose: verbose && !json,
    quiet: json,
    frozen,
    reviewedPins:
      frozen || action === "restore"
        ? new Map(selected.map((s) => [s.name, frozen ? s.lockedHash : s.previousHash]))
        : undefined,
    // Without an explicit --agent, an update must not bring back links the user removed.
    keepAgents: !requestedAgents.length && !frozen && action !== "add",
    restore: action === "restore",
  });
  if (result.installed && !frozen && ["install", "apply"].includes(action))
    cleanupClaudeMd(projectDir);
  if (json) log(JSON.stringify({ action, skipped, ...result }));
  else printSummary(log, { ...result, elapsed: Date.now() - start, verbose });
  return result.failed ? 1 : 0;
}
