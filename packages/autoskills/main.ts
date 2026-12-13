import { runCli } from "./cli.ts";
import { log, write, SHOW_CURSOR } from "./colors.ts";

process.on("SIGINT", () => {
  write(SHOW_CURSOR + "\n");
  process.exit(130);
});

process.exitCode = await runCli(process.argv.slice(2), {
  cwd: process.cwd(),
  tty: !!process.stdin.isTTY && !!process.stdout.isTTY,
  log,
});
