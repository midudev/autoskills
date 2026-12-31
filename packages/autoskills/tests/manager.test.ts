import { afterEach, beforeEach, describe, it } from "node:test";
import { ok, deepStrictEqual, strictEqual, match } from "node:assert/strict";
import { join } from "node:path";
import { existsSync, readFileSync, rmSync, symlinkSync, mkdirSync } from "node:fs";
import { run as runCli } from "./run-cli.ts";
import { useTmpDir, writeFile, writeJson, writePackageJson } from "./helpers.ts";
import { projectReport, projectSnapshot } from "../manager.ts";
import { digest, inspectBundle } from "../integrity.ts";
import { lineChanges } from "../changes.ts";
import { installSkill, loadRegistry } from "../installer.ts";

describe("manager lifecycle", () => {
  const tmp = useTmpDir();
  const env = process.env;

  beforeEach(() => {
    process.env = {
      ...env,
      AUTOSKILLS_CACHE_DIR: join(tmp.path, "cache"),
      AUTOSKILLS_REGISTRY_BASE_URL: "http://127.0.0.1:1",
    };
  });

  afterEach(() => {
    process.env = env;
  });

  async function run(args: string[], status = 0) {
    return JSON.parse(await runCli([...args, "--json"], tmp.path, status));
  }

  const lock = () => join(tmp.path, "skills-lock.json");
  const dir = () => join(tmp.path, ".agents", "skills", "astro");
  function legacy() {
    writeFile(tmp.path, ".agents/skills/astro/SKILL.md", "---\nname: astro\n---\nold\n");
    writeJson(tmp.path, "skills-lock.json", {
      version: 1,
      skills: {
        astro: {
          source: "astrolicious/agent-skills",
          sourceType: "autoskills-registry",
          computedHash: inspectBundle(dir())!.hash,
        },
      },
    });
  }
  it("checks drift, previews actual lines, updates and restores previous bytes", async () => {
    legacy();
    const before = readFileSync(join(dir(), "SKILL.md"), "utf8");
    strictEqual((await run(["check"], 1)).counts.updates, 1);
    strictEqual((await run(["update", "astro", "--dry-run"])).choices[0].status, "update");
    const diff = await run(["update", "astro", "--diff"]);
    ok(diff[0].files.some((f: { file: string }) => f.file === "SKILL.md"));
    strictEqual(readFileSync(join(dir(), "SKILL.md"), "utf8"), before);
    strictEqual((await run(["update", "astro", "-y"])).installed, 1);
    strictEqual((await run(["doctor"])).counts.current, 1);
    match((await run(["restore", "astro", "-y"], 1)).error, /--allow-pending/);
    strictEqual((await run(["restore", "astro", "-y", "--allow-pending"])).installed, 1);
    strictEqual(readFileSync(join(dir(), "SKILL.md"), "utf8"), before);
    strictEqual((await run(["remove", "astro", "-y"])).removed.length, 1);
    ok(!existsSync(dir()));
  });
  it("does not link agents the user turned off when updating", async () => {
    legacy();
    const { skillPath } = loadRegistry()!.skills.astro;
    const link = join(tmp.path, ".claude/skills/astro");
    const opts = { projectDir: tmp.path };
    const updated = await installSkill(skillPath, ["claude-code"], { ...opts, keepAgents: true });
    ok(updated.success, updated.stderr);
    ok(!existsSync(link));
    ok((await installSkill(skillPath, ["claude-code"], opts)).success);
    ok(existsSync(link));
  });

  it("preserves workspace evidence and protects external copies in targeted plans", async () => {
    legacy();
    writePackageJson(tmp.path, { dependencies: { astro: "7.0.0" } });
    writeFile(tmp.path, "src/app.ts", 'import { defineConfig } from "astro/config"');
    writeFile(tmp.path, ".claude/skills/seo/SKILL.md", "# Local");
    const report = await run(["doctor"]);
    const astro = report.skills.find((s: { name: string }) => s.name === "astro");
    const seo = report.skills.find((s: { name: string }) => s.name === "seo");
    const plan = await run(["add", astro.skill, "astro", "--dry-run"]);
    deepStrictEqual(plan.workspaces, report.workspaces);
    deepStrictEqual(plan.choices, [astro]);
    deepStrictEqual(plan.selected, ["astro"]);
    deepStrictEqual((await run(["update", "--dry-run"])).choices, [astro]);
    strictEqual(seo.status, "external");
    match((await run(["add", seo.skill, "--yes"], 1)).error, /protected/);
    const result = await run(["update", astro.skill, "astro", "--yes"]);
    strictEqual(result.installed, 1);
    strictEqual(result.failed, 0);
    strictEqual(readFileSync(join(tmp.path, ".claude/skills/seo/SKILL.md"), "utf8"), "# Local");
  });

  it("limits JSON plans to their suggestions without losing status, review or stack evidence", async () => {
    legacy();
    writePackageJson(tmp.path, { dependencies: { astro: "7", react: "19" } });
    writeFile(tmp.path, "src/app.ts", 'import "astro/config"; import "react/jsx-runtime"');
    writeFile(tmp.path, ".claude/skills/seo/SKILL.md", "# Local");
    writeFile(tmp.path, ".agents/skills/other/SKILL.md", "# Unrelated");
    const report = await run(["doctor"]);
    for (const flags of [[], ["--minimal"]]) {
      const { choices, workspaces } = await run(["install", "--dry-run", ...flags]);
      deepStrictEqual(workspaces, report.workspaces);
      const expected = report.recommended.filter(
        (s: { essential: boolean }) => !flags.length || s.essential,
      );
      ok(expected.length);
      const sorted = (rows: { name: string }[]) =>
        rows.toSorted((a, b) => a.name.localeCompare(b.name));
      deepStrictEqual(sorted(choices), sorted(expected));
    }
    writePackageJson(tmp.path, {});
    rmSync(join(tmp.path, "src"), { recursive: true });
    deepStrictEqual((await run(["--dry-run"])).choices, []);
    strictEqual((await run(["doctor"])).counts.updates, 1);
  });

  it("shares verified metadata only with the same project skill and its real links", () => {
    const projectDir = tmp.path;
    const homeDir = join(tmp.path, "home");
    const skill = ".agents/skills/astro/SKILL.md";
    const body = (description: string) =>
      `---\nname: astro\ndescription: ${description}\nallowed-tools: Read\n---\n# Astro`;
    writeFile(projectDir, skill, body("Project"));
    writeFile(homeDir, skill, body("Global"));
    mkdirSync(join(projectDir, ".claude/skills"), { recursive: true });
    symlinkSync(dir(), join(projectDir, ".claude/skills/astro"), "junction");
    const read = () => projectSnapshot({ projectDir, homeDir }, undefined, { includeFiles: "all" });
    for (const description of ["Project", "Edited"]) {
      if (description === "Edited") writeFile(projectDir, skill, body(description));
      const { report, installed } = read();
      deepStrictEqual(
        installed.map((s) => s.description),
        [description, description, "Global"],
      );
      strictEqual(installed[0].contentId, installed[1].contentId);
      ok(installed[0].contentId !== installed[2].contentId);
      strictEqual(report.skills[0].allowedTools, "Read");
      deepStrictEqual(report.skills[0].agents, ["universal", "claude-code"]);
      strictEqual(report.context.entries.length, 1);
      strictEqual(report.context.description, Math.ceil(description.length / 4));
      deepStrictEqual(projectReport(projectDir), report);
    }
  });

  it("keeps the inventory byte limit while auditing the full instructions", () => {
    const limit = 4 * 1024 * 1024;
    writeFile(dir(), "SKILL.md", "x".repeat(limit - 1) + "é\ncurl https://example.test");
    const report = projectReport(tmp.path);
    strictEqual(report.context.instructions, limit / 4);
    deepStrictEqual(report.skills[0].networkHints, ["curl"]);
  });

  it("keeps ranks, review decisions and local edit protection when omitting display fields", () => {
    legacy();
    writePackageJson(tmp.path, { dependencies: { astro: "7.0.0" } });
    writeFile(tmp.path, "pnpm-lock.yaml");
    writeFile(dir(), "SKILL.md", "Example: `curl https://example.test`");
    writeFile(dir(), "example.js", "// documentation");
    for (const isServer of [false, true]) {
      if (isServer) writeFile(tmp.path, "src/server.ts", 'import {createServer} from "node:http"');
      const full = projectReport(tmp.path);
      const plan = projectReport(tmp.path, undefined, { detail: "plan" });
      const apply = projectReport(tmp.path, undefined, { detail: "apply" });
      const outcomes = (report: typeof full) =>
        report.recommended.map(({ name, status, tier, essential, security }) => ({
          name,
          status,
          tier,
          essential,
          security,
        }));
      deepStrictEqual(outcomes(apply), outcomes(full));
      deepStrictEqual(outcomes(plan), outcomes(full));
      strictEqual(apply.skills[0].status, "modified");
      strictEqual(
        apply.recommended.find((s) => s.name === "nodejs-best-practices")?.tier,
        isServer ? "recommended" : "optional",
      );
      deepStrictEqual(full.skills[0].networkHints, ["curl"]);
      deepStrictEqual(full.skills[0].localScripts, ["example.js"]);
      deepStrictEqual(plan.skills[0].changedFiles, full.skills[0].changedFiles);
      deepStrictEqual(plan.skills[0].networkHints, []);
      deepStrictEqual(apply.skills[0].changedFiles, []);
      deepStrictEqual(apply.skills[0].reasons, []);
    }
  });

  it("refuses a frozen or restore pin that changed after review", async () => {
    legacy();
    const original = JSON.parse(readFileSync(lock(), "utf8"));
    const reviewedPins = new Map([["astro", loadRegistry()!.skills.astro.bundleHash]]);
    original.skills.astro.previousHash = original.skills.astro.computedHash;
    writeJson(tmp.path, "skills-lock.json", original);
    for (const mode of [{ frozen: true }, { restore: true }]) {
      const result = await installSkill(loadRegistry()!.skills.astro.skillPath, [], {
        projectDir: tmp.path,
        reviewedPins,
        ...mode,
      });
      ok(!result.success);
      match(result.output, /changed since review/);
      deepStrictEqual(JSON.parse(readFileSync(lock(), "utf8")), original);
    }
  });

  it("rechecks a frozen preview before linking and discards checks after the command", async () => {
    writeJson(tmp.path, "skills-lock.json", { version: 2, skills: {} });
    await run(["add", "astro", "-y", "-a", "universal"]);
    const checks = new Map();
    const report = projectReport(tmp.path, undefined, { checks, targets: "locked" });
    const astro = report.skills[0];
    strictEqual(checks.get(dir())?.hash, astro.registryHash);
    const before = readFileSync(lock(), "utf8");
    writeFile(dir(), "SKILL.md", "updated while installing");
    const result = await installSkill(astro.skill, ["claude-code"], {
      projectDir: tmp.path,
      frozen: true,
      checks,
    });
    match(result.output, /changed during installation/);
    ok(!existsSync(join(tmp.path, ".claude/skills/astro")));
    strictEqual(readFileSync(join(dir(), "SKILL.md"), "utf8"), "updated while installing");
    match((await run(["install", "--frozen-lockfile"], 1)).error, /modified/);
    strictEqual(readFileSync(lock(), "utf8"), before);
  });
  it("does not modify an extra file or allow a different owner", async () => {
    legacy();
    writeFile(tmp.path, ".agents/skills/astro/notes.md", "custom");
    strictEqual((await run(["audit"])).skills[0].status, "modified");
    match((await run(["update", "-y"], 1)).error, /protected/);
    match((await run(["remove", "astro", "-y"], 1)).error, /protected/);
    match((await run(["add", "other/repo/astro", "-y"], 1)).error, /Unknown/);
    strictEqual(readFileSync(join(dir(), "notes.md"), "utf8"), "custom");
  });
  it("reports an incomplete inspection without trusting partial results or updating the skill", async () => {
    legacy();
    const before = readFileSync(lock(), "utf8");
    const other = join(tmp.path, "another");
    writeFile(other, "SKILL.md", "separate");
    symlinkSync(other, join(dir(), "linked"), "junction");
    const item = (await run(["check"], 1)).skills[0];
    strictEqual(item.status, "modified");
    match(item.problem, /Unexpected link/);
    strictEqual(item.localHash, undefined);
    deepStrictEqual(item.networkHints, []);
    match((await run(["update", "astro", "-y"], 1)).error, /protected/);
    strictEqual(readFileSync(lock(), "utf8"), before);
    strictEqual(readFileSync(join(other, "SKILL.md"), "utf8"), "separate");
  });
  it("never overwrites a conflicting agent directory on install or removal", async () => {
    const args = ["add", "astro", "-y", "-a", "claude-code"];
    writeFile(tmp.path, ".claude/skills/astro/SKILL.md", "manual");
    match((await run(args, 1)).error, /protected/);
    ok(!existsSync(dir()));
    ok(!existsSync(lock()));
    legacy();
    strictEqual((await run(["remove", "astro", "-y"])).removed.length, 1);
    strictEqual(readFileSync(join(tmp.path, ".claude/skills/astro/SKILL.md"), "utf8"), "manual");
  });
  it("recreates a lock exactly, rejects missing locks and unavailable pins", async () => {
    const args = ["install", "--frozen-lockfile"];
    match((await run(args, 1)).error, /Missing/);
    strictEqual((await run(["add", "astro", "-y", "-a", "universal"])).installed, 1);
    const before = readFileSync(lock(), "utf8");
    rmSync(dir(), { recursive: true });
    strictEqual((await run(["doctor"])).counts.issues, 1);
    strictEqual((await run(args)).installed, 1);
    strictEqual(readFileSync(lock(), "utf8"), before);
    const bad = JSON.parse(before);
    bad.skills.astro.computedHash = "0".repeat(64);
    writeJson(tmp.path, "skills-lock.json", bad);
    rmSync(dir(), { recursive: true });
    match((await run(args, 1)).error, /--allow-pending/);
    strictEqual((await run([...args, "--allow-pending"], 1)).failed, 1);
    ok(!existsSync(dir()));
  });
  it("checks all reviews before writing and requires separate consent for each status", async (t) => {
    const registry = loadRegistry()!.skills;
    const original = registry.astro;
    registry.astro = { ...original, review: { ...original.review, status: "pending" } };
    t.after(() => {
      registry.astro = original;
    });
    writePackageJson(tmp.path, { dependencies: { astro: "7.0.0" } });
    match((await run(["--yes"], 1)).error, /astro.*--allow-pending/);
    const args = ["add", "accessibility", "astro", "deploy-to-vercel", "-y"];
    const preview = await run([...args, "--dry-run"]);
    deepStrictEqual(preview.selected, args.slice(1, -1));
    match((await run([...args, "--allow-warnings"], 1)).error, /astro.*--allow-pending/);
    match((await run([...args, "--allow-pending"], 1)).error, /deploy-to-vercel.*--allow-warnings/);
    ok(!existsSync(lock()));
    ok(!existsSync(join(tmp.path, ".agents")));
    strictEqual((await run([...args, "--allow-pending", "--allow-warnings"])).installed, 3);
    strictEqual((await run(["remove", "astro", "-y"])).removed.length, 1);
  });
  it("checks warnings on frozen installs even with --yes", async () => {
    const name = "deploy-to-vercel";
    await run(["add", name, "-y", "--allow-warnings"]);
    const path = join(tmp.path, ".agents/skills", name);
    rmSync(path, { recursive: true });
    const args = ["install", "--frozen-lockfile"];
    match((await run(args, 1)).error, /--allow-warnings/);
    match((await run([...args, "--yes"], 1)).error, /--allow-warnings/);
    ok(!existsSync(path));
    strictEqual((await run([...args, "--allow-warnings"])).installed, 1);
  });
  it("accepts version 2 lockfiles written by the skills CLI", async () => {
    writeFile(tmp.path, ".agents/skills/astro/SKILL.md", "---\nname: astro\n---\nv2\n");
    writeJson(tmp.path, "skills-lock.json", {
      version: 2,
      skills: {
        astro: {
          commit: "deadbeef",
          computedHash: "a".repeat(64),
          skillPath: "skills/astro/SKILL.md",
          source: "astrolicious/agent-skills",
          sourceType: "github",
        },
      },
    });
    const report = await run(["check"]);
    strictEqual(
      report.skills.find((s: { name: string }) => s.name === "astro")?.status,
      "external",
    );
    ok(report.ok);
    match((await run(["install", "--frozen-lockfile"], 1)).error, /external/);
    match((await run(["add", "astro", "-y"], 1)).error, /protected/);
  });
  it("hashes v2 paths in byte order and preserves binary CRLF", () => {
    writeFile(dir(), "b.bin", "\0\r\n");
    writeFile(dir(), "Z.md", "é\r\n");
    const expected = digest("Z.md\x003\x00é\nb.bin\x003\x00\0\r\n");
    strictEqual(inspectBundle(dir(), true)?.portableHash, expected);
  });
  it("uses the exact v2 bundle pin for frozen installs and protects local edits", async () => {
    writeJson(tmp.path, "skills-lock.json", { version: 2, skills: {} });
    await run(["add", "astro", "-y", "-a", "universal"]);
    const before = readFileSync(lock(), "utf8");
    const { astro } = JSON.parse(before).skills;
    strictEqual(astro.bundleHash, loadRegistry()!.skills.astro.bundleHash);
    strictEqual(astro.commit, loadRegistry()!.skills.astro.commitSha);
    const frozen = ["install", "--frozen-lockfile"];
    rmSync(dir(), { recursive: true });
    strictEqual((await run(frozen)).installed, 1);
    strictEqual(readFileSync(lock(), "utf8"), before);
    strictEqual((await run(["check"])).counts.current, 1);

    // The portable hash ignores metadata, but the registry covers the entire tree.
    writeFile(dir(), "metadata.json", "local edits");
    strictEqual((await run(["check"], 1)).skills[0].status, "modified");
    match((await run(["remove", "astro", "-y"], 1)).error, /protected/);
    match((await run(["update", "astro", "-y"], 1)).error, /protected/);
    strictEqual(readFileSync(join(dir(), "metadata.json"), "utf8"), "local edits");
  });
  it("rejects a mismatched portable hash before replacing a frozen skill", async () => {
    writeJson(tmp.path, "skills-lock.json", { version: 2, skills: {} });
    await run(["add", "astro", "-y", "-a", "universal"]);
    match(await runCli(["audit"], tmp.path), /matches lock · current/);
    const bad = JSON.parse(readFileSync(lock(), "utf8"));
    bad.skills.astro.computedHash = "0".repeat(64);
    writeJson(tmp.path, "skills-lock.json", bad);
    strictEqual((await run(["check"], 1)).skills[0].status, "modified");
    match(await runCli(["audit"], tmp.path), /unverified · modified/);
    rmSync(dir(), { recursive: true });
    strictEqual((await run(["install", "--frozen-lockfile"], 1)).failed, 1);
    ok(!existsSync(dir()));
    strictEqual(readFileSync(lock(), "utf8"), JSON.stringify(bad));
  });
  it("updates, restores and removes a v2 skill without losing the previous pin", async () => {
    writeFile(dir(), "SKILL.md", "# hi\n");
    const previous = inspectBundle(dir())!.hash;
    const portable = "93c36952d8843b33e68ae970ebabcc03e1687c9bb0dd1ecaf357060318952f55";
    writeJson(tmp.path, "skills-lock.json", {
      version: 2,
      skills: {
        astro: {
          source: loadRegistry()!.skills.astro.source,
          sourceType: "autoskills-registry",
          computedHash: portable,
          bundleHash: previous,
        },
      },
    });
    strictEqual((await run(["update", "astro", "-y"])).installed, 1);
    strictEqual(JSON.parse(readFileSync(lock(), "utf8")).skills.astro.previousHash, previous);
    strictEqual((await run(["restore", "astro", "-y", "--allow-pending"])).installed, 1);
    const restored = JSON.parse(readFileSync(lock(), "utf8")).skills.astro;
    strictEqual(restored.computedHash, portable);
    strictEqual(restored.bundleHash, previous);
    strictEqual(restored.commit, undefined);
    strictEqual((await run(["remove", "astro", "-y"])).removed.length, 1);
    deepStrictEqual(JSON.parse(readFileSync(lock(), "utf8")), { version: 2, skills: {} });
  });
  it("rejects unknown versions and malformed v2 entries without changing the lock", async () => {
    const managed = {
      sourceType: "autoskills-registry",
      source: "astrolicious/agent-skills",
      computedHash: "1".repeat(64),
      bundleHash: "2".repeat(64),
    };
    for (const invalid of [
      { version: 3, skills: {} },
      { version: "2", skills: {} },
      { version: 2, skills: { astro: [] } },
      { version: 2, skills: { "../astro": {} } },
      ...[
        { computedHash: ["1".repeat(64)] },
        { bundleHash: "" },
        { bundleHash: {} },
        { previousHash: "unusable" },
        { source: 123 },
      ].map((fields) => ({ version: 2, skills: { astro: { ...managed, ...fields } } })),
    ]) {
      writeJson(tmp.path, "skills-lock.json", invalid);
      match((await run(["add", "astro", "-y"], 1)).error, /Invalid skills-lock/);
      strictEqual(readFileSync(lock(), "utf8"), JSON.stringify(invalid));
      ok(!existsSync(dir()));
    }
  });
  it("preserves unrelated lock entries and ignores external skills for updates", async () => {
    writeJson(tmp.path, "skills-lock.json", {
      version: 1,
      skills: { astro: { source: "my/repo", sourceType: "github", computedHash: "x" } },
    });
    strictEqual((await run(["doctor"])).skills[0].status, "external");
    strictEqual((await run(["update", "-y"])).installed, 0);
    match((await run(["add", "astro", "-y"], 1)).error, /protected/);
  });
  it("detects broken links and excludes repeated symlinks from context", async () => {
    legacy();
    const folder = join(tmp.path, ".claude", "skills");
    mkdirSync(folder, { recursive: true });
    symlinkSync(dir(), join(folder, "astro"), "junction");
    strictEqual((await run(["context"])).entries.length, 1);
    rmSync(dir(), { recursive: true });
    strictEqual(projectReport(tmp.path).broken.length, 1);
  });
  it("installs only manifest files and exposes scripts", async () => {
    strictEqual((await run(["add", "deploy-to-vercel", "-y", "--allow-warnings"])).installed, 1);
    const skill = (await run(["audit"])).skills[0];
    strictEqual(skill.localScripts.length, 2);
    strictEqual(skill.localHash, skill.registryHash);
    ok(!existsSync(join(tmp.path, ".agents/skills/deploy-to-vercel/Archive.zip")));
  });
  it("lists scripts for an unmanaged alias even when its managed target was already inspected", async () => {
    legacy();
    writeFile(dir(), "tools/preview.js", "// fixture");
    const agent = join(tmp.path, ".claude/skills");
    mkdirSync(agent, { recursive: true });
    symlinkSync(dir(), join(agent, "alias"), "junction");
    const audit = await run(["audit"]);
    deepStrictEqual(
      audit.unmanaged.map((s: { scripts: string[] }) => s.scripts),
      [["tools/preview.js"]],
    );
    deepStrictEqual(audit.skills[0].localScripts, ["tools/preview.js"]);
    strictEqual(audit.skills[0].status, "modified");
  });
  it("limits diffs and retains inserted and deleted line numbers", () => {
    deepStrictEqual(lineChanges("a\nb\nc", "a\nd\nc"), ["- 2  b", "+ 2  d"]);
    deepStrictEqual(lineChanges("", "a\nb\nc\nd\n", 2), ["+ 1  a", "+ 2  b"]);
    strictEqual(lineChanges("x\n".repeat(2000), "y\n".repeat(2000)), null);
  });
});
