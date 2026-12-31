import { runCli } from "./cli.ts";
import { log, write, SHOW_CURSOR } from "./colors.ts";

function stop(status: number) {
  if (process.stdout.isTTY) write(SHOW_CURSOR + "\n");
  process.exit(status);
}

process.on("SIGINT", () => stop(130));
process.on("SIGTERM", () => stop(143));

process.exitCode = await runCli(process.argv.slice(2), {
  cwd: process.cwd(),
  tty: !!process.stdin.isTTY && !!process.stdout.isTTY,
  log,
});
