import { strictEqual } from "node:assert/strict";
import { runCli } from "../cli.ts";

export async function run(args: string[], cwd: string, expectedStatus = 0) {
  let stdout = "";
  const status = await runCli(args, {
    cwd,
    tty: false,
    log(line = "") {
      stdout += line + "\n";
    },
  });
  strictEqual(status, expectedStatus, stdout.slice(0, 200));
  return stdout;
}
