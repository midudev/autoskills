import { describe, it } from "node:test";
import { ok, deepStrictEqual, strictEqual } from "node:assert/strict";
import { addWorkspace, useTmpDir, writeFile, writeJson, writePackageJson } from "./helpers.ts";
import { SKILLS_MAP, COMBO_SKILLS_MAP, detectTechnologies, detectCombos } from "../lib.ts";
import { recommend } from "../recommendations.ts";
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
