import { describe, it } from "node:test";
import { ok, strictEqual, deepStrictEqual, match } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { useTmpDir, writePackageJson, writeFile, addWorkspace } from "./helpers.ts";

// Keep end-to-end coverage of the package entry point and OS exit codes.
function runBin(args: string[], cwd: string, expectedStatus = 0) {
  const cli = join(import.meta.dirname, "..", "index.mjs");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AUTOSKILLS_CACHE_DIR: join(cwd, "cache"),
    AUTOSKILLS_REGISTRY_BASE_URL: "http://127.0.0.1:1",
  };
  if (args.includes("--json")) env.FORCE_COLOR = "1";
  else {
    delete env.FORCE_COLOR;
    env.NO_COLOR = "1";
  }
  const { status, error, stderr, stdout } = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 10_000,
    env,
  });
  if (error) throw error;
  strictEqual(status, expectedStatus, stderr + stdout.slice(0, 200));
  return stdout;
}

describe("CLI executable", () => {
  const tmp = useTmpDir();

  it("clears the autoskills cache with --clear-cache", () => {
    const cacheDir = join(tmp.path, "cache");
    writeFile(tmp.path, "cache/bundle/SKILL.md", "# cached");

    const output = runBin(["--clear-cache"], tmp.path);

    ok(output.includes("Cleared autoskills cache"));
    ok(output.includes(cacheDir));
    ok(!existsSync(cacheDir));
  });

  it("shows detected technologies without installing", () => {
    writePackageJson(tmp.path, {
      dependencies: { react: "^19", next: "^15" },
      devDependencies: { typescript: "^5" },
    });
    writeFile(tmp.path, "tsconfig.json", "{}");

    const output = runBin(["--dry-run"], tmp.path);

    ok(output.includes("React"));
    ok(output.includes("Next.js"));
    ok(output.includes("TypeScript"));
    ok(output.includes("--dry-run"));
    ok(output.includes("nothing was installed"));
  });

  it("previews by default, applies a minimal workspace and emits parseable JSON", () => {
    writePackageJson(tmp.path, { workspaces: ["apps/*"] });
    addWorkspace(tmp.path, "apps/shop", { dependencies: { astro: "7.0.0" } });
    const run = (args: string[], status = 0) =>
      JSON.parse(runBin([...args, "--json"], tmp.path, status));
    const args = ["--minimal", "--workspace", "apps/shop"];
    deepStrictEqual(run(args).selected, ["astro"]);
    ok(!existsSync(join(tmp.path, "apps/shop/skills-lock.json")));
    strictEqual(run([...args, "-y"]).installed, 1);
    ok(existsSync(join(tmp.path, "apps/shop/skills-lock.json")));
    ok(!existsSync(join(tmp.path, "skills-lock.json")));
    strictEqual(run(["check", ...args]).ok, true);
    match(run(["--workspace", "../"], 1).error, /Unknown workspace/);
  });
});
