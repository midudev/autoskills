import { describe, it } from "node:test";
import { ok, deepStrictEqual, strictEqual, match } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { existsSync, readFileSync, rmSync, symlinkSync, mkdirSync } from "node:fs";
import { addWorkspace, useTmpDir, writeFile, writeJson, writePackageJson } from "./helpers.ts";
import { SKILLS_MAP, COMBO_SKILLS_MAP, detectTechnologies, detectCombos } from "../lib.ts";
import { projectReport } from "../manager.ts";
import { recommend } from "../recommendations.ts";
import { inspectBundle } from "../integrity.ts";
import { lineChanges } from "../changes.ts";
import { loadRegistry, securityCheckForSkillPath } from "../installer.ts";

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
  const cli = resolve(import.meta.dirname!, "..", "index.mjs");
  function run(args: string[], status = 0) {
    const res = spawnSync(process.execPath, [cli, ...args, "--json"], {
      cwd: tmp.path,
      encoding: "utf8",
      env: {
        ...process.env,
        AUTOSKILLS_CACHE_DIR: join(tmp.path, "cache"),
        FORCE_COLOR: "1",
        AUTOSKILLS_REGISTRY_BASE_URL: "http://127.0.0.1:1",
      },
    });
    strictEqual(res.status, status, res.stderr + " " + res.stdout.slice(0, 200));
    return JSON.parse(res.stdout);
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
  it("previews by default, applies a minimal workspace and emits parseable JSON", () => {
    writePackageJson(tmp.path, { workspaces: ["apps/*"] });
    addWorkspace(tmp.path, "apps/shop", { dependencies: { astro: "7.0.0" } });
    const args = ["--minimal", "--workspace", "apps/shop"];
    deepStrictEqual(run(args).selected, ["astro"]);
    ok(!existsSync(join(tmp.path, "apps/shop/skills-lock.json")));
    strictEqual(run([...args, "-y"]).installed, 1);
    ok(existsSync(join(tmp.path, "apps/shop/skills-lock.json")));
    ok(!existsSync(lock()));
    strictEqual(run(["check", ...args]).ok, true);
    match(run(["--workspace", "../"], 1).error, /Unknown workspace/);
  });
  it("checks drift, previews actual lines, updates and restores previous bytes", () => {
    legacy();
    const before = readFileSync(join(dir(), "SKILL.md"), "utf8");
    strictEqual(run(["check"], 1).counts.updates, 1);
    strictEqual(run(["update", "astro", "--dry-run"]).choices[0].status, "update");
    const diff = run(["update", "astro", "--diff"]);
    ok(diff[0].files.some((f: { file: string }) => f.file === "SKILL.md"));
    strictEqual(readFileSync(join(dir(), "SKILL.md"), "utf8"), before);
    strictEqual(run(["update", "astro", "-y"]).installed, 1);
    strictEqual(run(["doctor"]).counts.current, 1);
    strictEqual(run(["restore", "astro", "-y"]).installed, 1);
    strictEqual(readFileSync(join(dir(), "SKILL.md"), "utf8"), before);
    strictEqual(run(["remove", "astro", "-y"]).removed.length, 1);
    ok(!existsSync(dir()));
  });
  it("does not modify an extra file or allow a different owner", () => {
    legacy();
    writeFile(tmp.path, ".agents/skills/astro/notes.md", "custom");
    strictEqual(run(["audit"]).skills[0].status, "modified");
    match(run(["update", "-y"], 1).error, /protected/);
    match(run(["remove", "astro", "-y"], 1).error, /protected/);
    match(run(["add", "other/repo/astro", "-y"], 1).error, /Unknown/);
    strictEqual(readFileSync(join(dir(), "notes.md"), "utf8"), "custom");
  });
  it("never overwrites a conflicting agent directory on install or removal", () => {
    const args = ["add", "astro", "-y", "-a", "claude-code"];
    writeFile(tmp.path, ".claude/skills/astro/SKILL.md", "manual");
    match(run(args, 1).error, /protected/);
    ok(!existsSync(dir()));
    ok(!existsSync(lock()));
    legacy();
    strictEqual(run(["remove", "astro", "-y"]).removed.length, 1);
    strictEqual(readFileSync(join(tmp.path, ".claude/skills/astro/SKILL.md"), "utf8"), "manual");
  });
  it("recreates a lock exactly, rejects missing locks and unavailable pins", () => {
    const args = ["install", "--frozen-lockfile"];
    match(run(args, 1).error, /Missing/);
    strictEqual(run(["add", "astro", "-y", "-a", "universal"]).installed, 1);
    const before = readFileSync(lock(), "utf8");
    rmSync(dir(), { recursive: true });
    strictEqual(run(["doctor"]).counts.issues, 1);
    strictEqual(run(args).installed, 1);
    strictEqual(readFileSync(lock(), "utf8"), before);
    const bad = JSON.parse(before);
    bad.skills.astro.computedHash = "0".repeat(64);
    writeJson(tmp.path, "skills-lock.json", bad);
    rmSync(dir(), { recursive: true });
    strictEqual(run(args, 1).failed, 1);
    ok(!existsSync(dir()));
  });
  it("preserves unrelated lock entries and ignores external skills for updates", () => {
    writeJson(tmp.path, "skills-lock.json", {
      version: 1,
      skills: { astro: { source: "my/repo", sourceType: "github", computedHash: "x" } },
    });
    strictEqual(run(["doctor"]).skills[0].status, "external");
    strictEqual(run(["update", "-y"]).installed, 0);
    match(run(["add", "astro", "-y"], 1).error, /protected/);
  });
  it("detects broken links and excludes repeated symlinks from context", () => {
    legacy();
    const folder = join(tmp.path, ".claude", "skills");
    mkdirSync(folder, { recursive: true });
    symlinkSync(dir(), join(folder, "astro"), "junction");
    strictEqual(run(["context"]).entries.length, 1);
    rmSync(dir(), { recursive: true });
    strictEqual(projectReport(tmp.path).broken.length, 1);
  });
  it("installs only manifest files and exposes scripts", () => {
    strictEqual(run(["add", "deploy-to-vercel", "-y"]).installed, 1);
    const skill = run(["audit"]).skills[0];
    strictEqual(skill.localScripts.length, 2);
    strictEqual(skill.localHash, skill.registryHash);
    ok(!existsSync(join(tmp.path, ".agents/skills/deploy-to-vercel/Archive.zip")));
  });
  it("limits diffs and retains inserted and deleted line numbers", () => {
    deepStrictEqual(lineChanges("a\nb\nc", "a\nd\nc"), ["- 2  b", "+ 2  d"]);
    strictEqual(lineChanges("x\n".repeat(2000), "y\n".repeat(2000)), null);
  });
});
