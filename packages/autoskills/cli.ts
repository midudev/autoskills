import { resolve } from "node:path";
import { VERSION } from "./package-info.ts";
import { intents, type Intent } from "./intents.ts";
import { bold, cyan, dim, red } from "./colors.ts";
import { paragraph, section, width, wrapText } from "./terminal.ts";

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
export interface CliOptions {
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

const knownFlags = new Set([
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
]);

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

async function parseArgs(argv: string[], { cwd, tty }: CliOptions) {
  let index = 0;
  const names: string[] = [],
    agents: string[] = [];
  let command = "",
    workspace = "",
    intent: Intent | undefined,
    port: number | undefined;
  const flags = new Set<string>();
  while (index < argv.length) {
    const arg = argv[index++];
    const value = () => {
      if (!argv[index] || argv[index].startsWith("-")) throw new Error("Missing value for " + arg);
      return argv[index++];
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
      } while (argv[index] && !argv[index].startsWith("-"));
    } else if (knownFlags.has(arg)) flags.add(arg);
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
  const projectDir = resolve(cwd, workspace);
  if (agents.length || (workspace && projectDir !== cwd)) {
    const { validateTargets } = await import("./commands.ts");
    validateTargets(agents, cwd, projectDir, workspace);
  }
  return {
    command,
    checkUpdates: shouldCheckCliUpdate(command, flags, tty),
    projectDir,
    intent,
    port,
    names: [...new Set(names)],
    requestedAgents: agents,
    flags,
  };
}

export type ParsedArgs = Awaited<ReturnType<typeof parseArgs>>;

export async function runCli(argv: string[], options: CliOptions): Promise<number> {
  const json = argv.includes("--json");
  try {
    const args = await parseArgs(argv, options);
    const { flags } = args;
    if (flags.has("-h") || flags.has("--help")) {
      showHelp(options.log);
      return 0;
    }
    if (flags.has("--version") || flags.has("-V")) {
      options.log(json ? JSON.stringify({ version: VERSION }) : VERSION);
      return 0;
    }
    const { execute } = await import("./commands.ts");
    return (await execute(argv, args, options)) ?? 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (json) options.log(JSON.stringify({ error: message }));
    else paragraph(options.log, "! " + message, 2, red);
    return 1;
  }
}
