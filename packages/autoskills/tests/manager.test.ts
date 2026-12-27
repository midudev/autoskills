import { afterEach, beforeEach, describe, it } from "node:test";
import { ok, deepStrictEqual, strictEqual, match } from "node:assert/strict";
import { join } from "node:path";
import { existsSync, readFileSync, rmSync, symlinkSync, mkdirSync } from "node:fs";
import { run as runCli } from "./run-cli.ts";
import { addWorkspace, useTmpDir, writeFile, writeJson, writePackageJson } from "./helpers.ts";
import { SKILLS_MAP, COMBO_SKILLS_MAP, detectTechnologies, detectCombos } from "../lib.ts";
import { projectReport } from "../manager.ts";
import { recommend } from "../recommendations.ts";
import { digest, inspectBundle } from "../integrity.ts";
import { lineChanges } from "../changes.ts";
import { installSkill, loadRegistry, securityCheckForSkillPath } from "../installer.ts";

describe("detector coverage", () => {
  const tmp = useTmpDir();
  for (const tech of SKILLS_MAP) {
    it("recognizes " + tech.id + " independently", () => {
      const d = tech.detect;
      if (d.packages?.length)
        writePackageJson(tmp.path, { dependencies: { [d.packages[0]]: "1.0.0" } });
      else if (d.configFiles?.length) writeFile(tmp.path, d.configFiles[0]);
      else if (d.gems?.length) writeFile(tmp.path, "Gemfile", "gem '" + d.gems[0] + "'");
      else if (d.fileExtensions?.length) writeFile(tmp.path, "example" + d.fileExtensions[0]);
      else if (d.packagePatterns)
        writePackageJson(tmp.path, {
          dependencies: {
            [tech.id === "azure" ? "@azure/storage-blob" : "@aws-sdk/client-s3"]: "1.0.0",
          },
        });
      else if (tech.id === "winforms")
        writeFile(
          tmp.path,
          "App.csproj",
          "<Project><UseWindowsForms>true</UseWindowsForms></Project>",
        );
      else {
        const rule = Array.isArray(d.configFileContent)
          ? d.configFileContent[0]
          : d.configFileContent!;
        writeFile(
          tmp.path,
          rule.files?.[0] ?? (rule.scanGradleLayout ? "build.gradle.kts" : "App.csproj"),
          rule.patterns[0],
        );
      }
      ok(detectTechnologies(tmp.path).detected.some((t) => t.id === tech.id));
    });
  }
  for (const combo of COMBO_SKILLS_MAP) {
    it("requires every signal for " + combo.id, () => {
      ok(combo.requires.every((id) => SKILLS_MAP.some((t) => t.id === id)));
      ok(detectCombos(combo.requires).includes(combo));
      for (const id of combo.requires)
        ok(!detectCombos(combo.requires.filter((t) => t !== id)).includes(combo));
    });
  }
  it("does not promote skipped reviews", () => {
    for (const entry of Object.values(loadRegistry()!.skills)) {
      if (entry.review.summary.includes("review skipped")) {
        strictEqual(entry.review.status, "pending");
        strictEqual(securityCheckForSkillPath(entry.skillPath)?.status, "pending");
      }
    }
  });
  it("keeps CF and Vite scoped and respects framework versions", () => {
    writePackageJson(tmp.path, { workspaces: ["apps/*"] });
    addWorkspace(tmp.path, "apps/web", {
      dependencies: { vue: "3.0.0", vite: "8.0.0", tailwindcss: "3.4.0" },
    });
    writeJson(tmp.path, "apps/web/components.json", {});
    addWorkspace(tmp.path, "apps/api", { devDependencies: { cf: "1.0.0", wrangler: "4.0.0" } });
    writeFile(tmp.path, "apps/api/cloudflare.config.ts", "export default {}");
    const { items } = recommend(tmp.path);
    deepStrictEqual(items.get("cloudflare")?.workspaces, ["apps/api"]);
    ok(
      !items.has("wrangler") && !items.has("migrate-to-vinext") && !items.has("tailwind-v4-shadcn"),
    );
    strictEqual(items.get("vue")?.essential, true);
    strictEqual(items.get("vue-debug-guides")?.essential, false);
  });
  it("distinguishes Node tooling from server code", () => {
    writeFile(tmp.path, "pnpm-lock.yaml");
    strictEqual(recommend(tmp.path).items.get("nodejs-best-practices")?.tier, "optional");
    writeFile(tmp.path, "src/server.ts", 'import {createServer} from "node:http"');
    strictEqual(recommend(tmp.path).items.get("nodejs-best-practices")?.tier, "recommended");
  });
  it("only suggests upgrades for a relevant intent", () => {
    writePackageJson(tmp.path, {
      dependencies: { stripe: "20.0.0", react: "19.0.0", next: "15.0.0" },
    });
    strictEqual(recommend(tmp.path).items.get("upgrade-stripe")?.tier, "specialized");
    ok(!recommend(tmp.path).items.has("next-cache-components-adoption"));
    ok(recommend(tmp.path, "performance").items.has("web-perf"));
    ok(recommend(tmp.path, "testing").items.has("playwright-best-practices"));
    ok(recommend(tmp.path, "migration").items.has("upgrade-stripe"));
    ok(recommend(tmp.path, "accessibility").items.has("accessibility"));
    writeFile(tmp.path, "deploy.sh");
    ok(recommend(tmp.path, "security").items.has("bash-defensive-patterns"));
  });
});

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
  it("does not modify an extra file or allow a different owner", async () => {
    legacy();
    writeFile(tmp.path, ".agents/skills/astro/notes.md", "custom");
    strictEqual((await run(["audit"])).skills[0].status, "modified");
    match((await run(["update", "-y"], 1)).error, /protected/);
    match((await run(["remove", "astro", "-y"], 1)).error, /protected/);
    match((await run(["add", "other/repo/astro", "-y"], 1)).error, /Unknown/);
    strictEqual(readFileSync(join(dir(), "notes.md"), "utf8"), "custom");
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
    const bad = JSON.parse(readFileSync(lock(), "utf8"));
    bad.skills.astro.computedHash = "0".repeat(64);
    writeJson(tmp.path, "skills-lock.json", bad);
    strictEqual((await run(["check"], 1)).skills[0].status, "modified");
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
    for (const invalid of [
      { version: 3, skills: {} },
      { version: "2", skills: {} },
      { version: 2, skills: { astro: [] } },
      { version: 2, skills: { "../astro": {} } },
    ]) {
      writeJson(tmp.path, "skills-lock.json", invalid);
      match((await run(["add", "astro", "-y"], 1)).error, /Invalid skills-lock/);
      strictEqual(readFileSync(lock(), "utf8"), JSON.stringify(invalid));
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
  it("limits diffs and retains inserted and deleted line numbers", () => {
    deepStrictEqual(lineChanges("a\nb\nc", "a\nd\nc"), ["- 2  b", "+ 2  d"]);
    strictEqual(lineChanges("x\n".repeat(2000), "y\n".repeat(2000)), null);
  });
});
