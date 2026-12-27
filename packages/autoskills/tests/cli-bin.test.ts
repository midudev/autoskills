import { describe, it } from "node:test";
import { ok, strictEqual, deepStrictEqual, match } from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createTmpDir, writePackageJson, writeFile, addWorkspace } from "./helpers.ts";

// Keep end-to-end coverage of the package entry point and OS exit codes.
function runBin(args: string[], cwd: string, expectedStatus = 0) {
  const cli = join(import.meta.dirname, "..", "index.mjs");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: cwd,
    USERPROFILE: cwd,
    AUTOSKILLS_NO_UPDATE_CHECK: "1",
    AUTOSKILLS_CACHE_DIR: join(cwd, "cache"),
    AUTOSKILLS_REGISTRY_BASE_URL: "http://127.0.0.1:1",
  };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  if (args.includes("--json")) env.FORCE_COLOR = "1";
  else {
    delete env.FORCE_COLOR;
    env.NO_COLOR = "1";
  }
  const options = { cwd, env, timeout: 10_000 };
  return new Promise<string>((resolve, reject) => {
    execFile(process.execPath, [cli, ...args], options, (error, stdout, stderr) => {
      if (error && error.code !== expectedStatus) return reject(error);
      if (!error && expectedStatus !== 0)
        return reject(
          new Error(`Expected exit ${expectedStatus}, got 0: ${stderr}${stdout.slice(0, 200)}`),
        );
      resolve(stdout);
    });
  });
}

describe("CLI executable", { concurrency: true }, () => {
  it("clears the autoskills cache with --clear-cache", async (t) => {
    const cwd = createTmpDir(t);
    const cacheDir = join(cwd, "cache");
    writeFile(cwd, "cache/" + "a".repeat(64) + "/bundle/SKILL.md", "# cached");
    writeFile(cwd, "cache/cli-check-1.0.0");

    const output = await runBin(["--clear-cache"], cwd);

    ok(output.includes("Cleared autoskills cache"));
    ok(output.includes(cacheDir));
    ok(!existsSync(cacheDir));
  });

  it("shows detected technologies without installing", async (t) => {
    const cwd = createTmpDir(t);
    writePackageJson(cwd, {
      dependencies: { react: "^19", next: "^15" },
      devDependencies: { typescript: "^5" },
    });
    writeFile(cwd, "tsconfig.json", "{}");

    const output = await runBin(["--dry-run"], cwd);

    ok(output.includes("React"));
    ok(output.includes("Next.js"));
    ok(output.includes("TypeScript"));
    ok(output.includes("--dry-run"));
    ok(output.includes("nothing was installed"));
  });

  it("previews by default, applies a minimal workspace and emits parseable JSON", async (t) => {
    const cwd = createTmpDir(t);
    writePackageJson(cwd, { workspaces: ["apps/*"] });
    addWorkspace(cwd, "apps/shop", { dependencies: { astro: "7.0.0" } });
    const run = async (args: string[], status = 0) =>
      JSON.parse(await runBin([...args, "--json"], cwd, status));
    const args = ["--minimal", "--workspace", "apps/shop"];
    deepStrictEqual((await run(args)).selected, ["astro"]);
    ok(!existsSync(join(cwd, "apps/shop/skills-lock.json")));
    strictEqual((await run([...args, "-y"])).installed, 1);
    ok(existsSync(join(cwd, "apps/shop/skills-lock.json")));
    ok(!existsSync(join(cwd, "skills-lock.json")));
    const [check, invalid] = await Promise.all([
      run(["check", ...args]),
      run(["--workspace", "../"], 1),
    ]);
    strictEqual(check.ok, true);
    match(invalid.error, /Unknown workspace/);
  });
});
