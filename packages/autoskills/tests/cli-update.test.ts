import { describe, it } from "node:test";
import { deepStrictEqual, ok, strictEqual } from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { shouldCheckCliUpdate } from "../cli.ts";
import { newerRelease, offerCliUpdate } from "../cli-update.ts";
import { useTmpDir, writeFile, writeJson } from "./helpers.ts";

const day = 86_400_000;
function registry(latest = "1.10.0", age = 2 * day, deprecated = false) {
  return Response.json({
    "dist-tags": { latest },
    time: { [latest]: new Date(Date.now() - age).toISOString() },
    versions: { [latest]: { deprecated } },
  });
}

describe("CLI updates", () => {
  const tmp = useTmpDir();

  it("only checks in interactive sessions without automation or preview flags", () => {
    const allowed = (flag: string, env: NodeJS.ProcessEnv = {}) =>
      shouldCheckCliUpdate("", new Set([flag]), true, env);
    ok(allowed("--minimal"));
    for (const flag of [
      "-V",
      "--version",
      "-h",
      "--help",
      "--dry-run",
      "--json",
      "--diff",
      "--yes",
      "-y",
      "--no-update-check",
      "--frozen-lockfile",
      "--clear-cache",
    ])
      strictEqual(allowed(flag), false, flag);
    for (const env of [
      { CI: "1" },
      { AUTOSKILLS_NO_UPDATE_CHECK: "1" },
      { NO_UPDATE_NOTIFIER: "1" },
      { npm_config_offline: "true" },
    ])
      strictEqual(allowed("", env), false);
    strictEqual(shouldCheckCliUpdate("check", new Set(), true, {}), false);
    strictEqual(shouldCheckCliUpdate("", new Set(), false, {}), false);
  });

  it("compares numeric versions, ignores prereleases, downgrades and invalid tags", async () => {
    for (const tag of [
      "1.9.9",
      "1.8.12",
      "1.10.0-rc.1",
      "2.0.0+build",
      "2.0.0 --help",
      "01.9.10",
      "0.999.999",
    ]) {
      const result = await newerRelease(
        "1.9.9",
        join(tmp.path, String(tag.length), tag.replaceAll(" ", "_")),
        async () => registry(tag),
      );
      strictEqual(result, undefined, tag);
    }
    strictEqual(await newerRelease("1.9.9", tmp.path, async () => registry()), "1.10.0");
    strictEqual(await newerRelease("1.9.9-rc.1", tmp.path, async () => registry()), undefined);
  });

  it("skips new, deprecated or incomplete releases and retries once eligible", async () => {
    for (const response of [
      registry("1.10.0", day - 5000),
      registry("1.10.0", day, true),
      Response.json({}),
      new Response(null, { status: 503 }),
    ]) {
      strictEqual(await newerRelease("1.0.0", tmp.path, async () => response), undefined);
    }
    strictEqual(await newerRelease("1.0.0", tmp.path, async () => registry("2.0.0", day)), "2.0.0");
  });

  it("checks once per day per installed version even on decline", async (t) => {
    const request = t.mock.method(globalThis, "fetch", async () => registry());
    const ask = t.mock.fn(async () => "");
    const check = () => offerCliUpdate("1.0.0", tmp.path, tmp.path, ask, [], "npm");
    strictEqual(await check(), undefined);
    const stamp = join(tmp.path, "cli-check-1.0.0");
    // Repeat within the same millisecond, even on filesystems with sub-ms timestamps.
    const now = Math.floor(statSync(stamp).mtimeMs);
    t.mock.method(Date, "now", () => now);
    strictEqual(await check(), undefined);
    strictEqual(request.mock.callCount(), 1);
    strictEqual(ask.mock.callCount(), 1);
    utimesSync(stamp, 0, 0);
    await check();
    strictEqual(request.mock.callCount(), 2);
    strictEqual(ask.mock.callCount(), 2);
  });

  it("continues without prompting on network failure", async (t) => {
    t.mock.method(globalThis, "fetch", async () => {
      throw new Error("offline");
    });
    const ask = t.mock.fn(async () => "y");
    strictEqual(await offerCliUpdate("1.0.0", tmp.path, tmp.path, ask, []), undefined);
    strictEqual(ask.mock.callCount(), 0);
  });

  for (const global of [true, false]) {
    it(`restarts the ${global ? "global" : "temporary"} CLI with intact args and propagates its exit code`, async (t) => {
      t.mock.method(globalThis, "fetch", async () => registry());
      const root = join(tmp.path, "node_modules");
      const pkg = global ? join(root, "autoskills") : tmp.path;
      const npm = join(tmp.path, "npm.cjs");
      const trace = join(tmp.path, "trace.json");
      writeJson(pkg, "package.json", { name: "autoskills", version: "1.0.0" });
      const entry = `import { writeFileSync } from 'node:fs';
        writeFileSync(${JSON.stringify(trace)}, JSON.stringify({args:process.argv.slice(2), cwd:process.cwd(), skip:process.env.AUTOSKILLS_NO_UPDATE_CHECK, dir:import.meta.dirname}));
        process.exitCode = 7;`;
      writeFile(
        tmp.path,
        "npm.cjs",
        `
        const { mkdirSync, writeFileSync } = require("node:fs");
        const { join } = require("node:path");
        const args = process.argv.slice(2);
        if (args[0] === "root") {
          console.info(${JSON.stringify(root)});
          process.exit(0);
        }
        if (!args.includes("--ignore-scripts") || !args.includes("autoskills@1.10.0")) process.exit(1);
        const dir = args.includes("--global") ? ${JSON.stringify(pkg)} : join(args[2], "node_modules", "autoskills");
        mkdirSync(dir, {recursive:true});
        writeFileSync(join(dir,"package.json"), JSON.stringify({name:"autoskills",version:"1.10.0"}));
        writeFileSync(join(dir,"index.mjs"), ${JSON.stringify(entry)});
      `,
      );
      const args = ["search", "a b", "x & y"];
      const code = await offerCliUpdate(
        "1.0.0",
        pkg,
        tmp.path,
        async (prompt) => {
          ok(prompt.includes(global ? "global" : "temporarily"));
          return "Yes";
        },
        args,
        npm,
      );
      strictEqual(code, 7);
      const child = JSON.parse(readFileSync(trace, "utf8"));
      deepStrictEqual(child.args, args);
      strictEqual(child.cwd, process.cwd());
      strictEqual(child.skip, "1");
      if (global) strictEqual(realpathSync(child.dir), realpathSync(pkg));
      else {
        strictEqual(existsSync(child.dir), false);
        strictEqual(JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")).version, "1.0.0");
      }
    });
  }
});
