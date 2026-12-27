import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import { homedir } from "node:os";
import { isInside } from "./files.ts";

// npx can prepend a project's node_modules/.bin to PATH. Reject relative
// entries, the checkout itself and links back into it, even for an
// interpreter started by a launcher (e.g. /usr/bin/env node).
export function resolveTool(
  name: "claude" | "xdg-open",
  projectDir: string,
  search = process.env.PATH ?? "",
) {
  const project = realpathSync.native(projectDir);
  const home = realpathSync.native(homedir());
  const roots = new Set([project, realpathSync.native(process.cwd())]);
  function local(path: string) {
    for (const root of roots) {
      if (root === path) return true;
      if (
        isInside(root, path) &&
        (root !== home || relative(root, path).startsWith("node_modules" + sep))
      )
        return true;
    }
    return false;
  }
  const paths: string[] = [];
  let file: string | undefined;
  for (const dir of search.split(delimiter)) {
    if (!isAbsolute(dir) || local(dir)) continue;
    try {
      if (local(realpathSync.native(dir))) continue;
    } catch {
      continue;
    }
    paths.push(dir);
    if (file) continue;
    for (const suffix of process.platform === "win32" ? [".exe", ".cmd"] : [""]) {
      const path = join(dir, name + suffix);
      try {
        accessSync(path, constants.X_OK);
        if (local(realpathSync.native(path)) || !statSync(path).isFile()) continue;
        file = path;
        break;
      } catch {
        // Continue looking in the other PATH entries.
      }
    }
  }
  if (!file) throw new Error(name + " is not available outside this project on PATH");
  return { file, env: { ...process.env, PATH: paths.join(delimiter) } };
}

export function windowsCommand() {
  const root = process.env.SystemRoot;
  if (!root || !isAbsolute(root)) throw new Error("Missing Windows system directory");
  return join(root, "System32", "cmd.exe");
}
