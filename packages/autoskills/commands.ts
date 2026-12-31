import { join } from "node:path";
import { packageDir, VERSION } from "./package-info.ts";
import { AGENT_FOLDER_MAP, detectAgents, detectProjectsAsync, workspaceDirs } from "./lib.ts";
import { contextReport, projectReport, type Candidate, type Report } from "./manager.ts";
import type { CliOptions, ParsedArgs } from "./cli.ts";
import {
  agentLabel,
  buildLibrary,
  removeInstalledSkills,
  scanInstalledSkills,
  skillIdForPath,
  type LibrarySkill,
} from "./inventory.ts";
import { checkDrawer, readLock, type BundleChecks } from "./integrity.ts";

import { bold, dim, green, yellow, cyan, red, pink, terminalText } from "./colors.ts";
import { printBanner, multiSelect, actionMenu, formatTime } from "./ui.ts";
import {
  overview,
  list,
  contextView,
  section,
  paragraph,
  skillDetails,
  reviewLabel,
} from "./terminal.ts";
import { cleanupClaudeMd } from "./claude.ts";
import type { RunningDesk } from "./desk.ts";

const ISSUES_URL = "https://github.com/midudev/autoskills/issues";

type Log = CliOptions["log"];

export function validateTargets(
  agents: string[],
  cwd: string,
  projectDir: string,
  workspace: string,
) {
  const known = new Set(["universal", "codex", "cursor", ...Object.values(AGENT_FOLDER_MAP)]);
  for (const agent of agents) if (!known.has(agent)) throw new Error("Unknown agent: " + agent);
  if (workspace && projectDir !== cwd && !workspaceDirs(cwd).includes(projectDir))
    throw new Error("Unknown workspace: " + workspace);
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
      // The report checks ownership and both v2 hashes, including the portable one.
      const verified = s.status === "current" || s.status === "update";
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
  const selected = new Set(defaults);
  return multiSelect(items, {
    labelFn: (s) => bold(s.name),
    hintFn: (s) => reviewLabel(s) || s.status,
    groupFn: (s) => s.tier,
    detailFn: (s, _i, w) => skillDetails(s, w),
    initialSelected: items.map((s) => selected.has(s)),
    shortcuts: [
      { key: "n", label: "new", fn: (rows) => rows.map((s) => s.status === "available") },
      { key: "u", label: "updates", fn: (rows) => rows.map((s) => s.status === "update") },
      { key: "r", label: "recommended", fn: (rows) => rows.map((s) => selected.has(s)) },
    ],
  });
}

export async function execute(
  argv: string[],
  { command, projectDir, port, requestedAgents, intent, names, flags, checkUpdates }: ParsedArgs,
  { tty: terminal, log }: CliOptions,
) {
  const json = flags.has("--json");
  const tty = terminal && !json;
  const dry = flags.has("--dry-run"),
    yes = flags.has("-y") || flags.has("--yes"),
    frozen = flags.has("--frozen-lockfile");
  const verbose = flags.has("-v") || flags.has("--verbose");
  if (checkUpdates) {
    const { offerCliUpdate, getAutoskillsCacheDir } = await import("./operations.ts");
    const exitCode = await offerCliUpdate(VERSION, packageDir, getAutoskillsCacheDir(), ask, argv);
    if (exitCode !== undefined) return exitCode;
  }
  if (flags.has("--clear-cache")) {
    if (dry) return log(json ? '{"dryRun":true}' : "   Cache unchanged.");
    const { clearAutoskillsCache } = await import("./operations.ts");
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
  const lock = readLock(projectDir);
  const frozenLock = frozen ? lock : undefined;
  if (frozen && !frozenLock) throw new Error("Missing skills-lock.json");
  const checks: BundleChecks | undefined = frozen && !dry ? new Map() : undefined;
  // Keep the complete evidence in previews and interactive choices. Diffs
  // and explicit JSON mutations never display a recommendation or its rank.
  const diff = flags.has("--diff");
  const applyOnly =
    json && !dry && !diff && !diagnostics && command !== "search" && (yes || frozen);
  const needsEvidence = !diff && !(direct && applyOnly);
  // The text overview includes totals for every installed skill. A JSON
  // installation plan only returns its candidates, even in a large project.
  const onlySuggestions = json && (command === "" || command === "install");
  const projects = needsEvidence ? await detectProjectsAsync(projectDir) : [];
  let report = projectReport(projectDir, intent, {
    lock,
    checks,
    detail: applyOnly ? "apply" : command === "audit" || (json && !diff) ? "full" : "plan",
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
      report = projectReport(projectDir, intent, { projects, detail: "plan" });
      recommendations = report.recommended;
    }
    if (answer === "4") return diagnose(log, report, false, verbose, false);
    if (answer === "3") action = "search";
    else if (answer === "2") action = "apply";
    else if (answer && answer !== "1") return;
  }
  const { catalog, skills } = report;
  // A short name and its owner/repository path can refer to the same skill.
  const named = (keys = names) => {
    const byName = new Map<string, Candidate>();
    for (const item of catalog) {
      byName.set(item.name, item);
      byName.set(item.skill, item);
    }
    const result = new Set<Candidate>();
    for (const key of keys) {
      const item = byName.get(key);
      if (!item) throw new Error("Unknown registry skill: " + key);
      result.add(item);
    }
    return [...result];
  };
  let choices: Candidate[];
  if (action === "search") {
    if (!query && interactive)
      query = await ask("   Search name, author or technology (Enter for all) › ");
    const candidates = intent || flags.has("--minimal") ? recommendations : catalog;
    query = query.toLowerCase();
    choices = !query
      ? candidates
      : candidates.filter((s) => [s.skill, ...s.sources].join(" ").toLowerCase().includes(query));
    if (!interactive) {
      if (json) return log(JSON.stringify(choices));
      list(log, choices, "search", verbose);
      return log("   " + choices.length + " matches");
    }
    choices = choices.filter((s) => ["available", "update", "missing"].includes(s.status));
  } else if (frozenLock) {
    choices = named(Object.keys(frozenLock.skills));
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
  const protectedSkill = (s: Candidate) => s.status === "modified" || s.status === "external";
  const blocked = choices.filter(protectedSkill);
  if (blocked.length && !["install", "apply"].includes(action))
    throw new Error(
      "Local changes or another source protected: " + blocked.map((s) => s.name).join(", "),
    );
  const actionable = choices.filter(
    (s) =>
      !protectedSkill(s) &&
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
  if (diff) {
    const updates = choices.filter((c) => c.status === "update");
    if (!updates.length) return log(json ? "[]" : "   No updates");
    const { changes } = await import("./operations.ts");
    const diffs = [];
    for (const item of updates) {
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
  const { installAll } = await import("./operations.ts");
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
