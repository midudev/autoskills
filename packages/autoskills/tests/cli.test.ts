import { describe, it } from "node:test";
import { deepStrictEqual, ok, strictEqual } from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { useTmpDir, writePackageJson, writeFile, writeJson, addWorkspace } from "./helpers.ts";
import { run } from "./run-cli.ts";

describe("CLI", () => {
  const tmp = useTmpDir();

  it("keeps terminal controls out of skill labels and preserves the data in JSON", async () => {
    const name = "test\u001b[2Jvalue\u202efile";
    writeFile(tmp.path, ".agents/skills/sample/SKILL.md", "---\nname: " + name + "\n---\nBody");
    const output = await run(["context"], tmp.path);
    ok(output.includes("testvalue file"), output);
    ok(!output.includes("\u001b[2J") && !output.includes("\u202e"));
    strictEqual(JSON.parse(await run(["context", "--json"], tmp.path)).entries[0].name, name);
  });

  it("retains unmanaged scripts for text audits and every JSON diagnostic", async () => {
    writeFile(tmp.path, ".agents/skills/sample/SKILL.md", "# Sample");
    writeFile(tmp.path, ".agents/skills/sample/scripts/task.sh", "# example");
    ok((await run(["audit"], tmp.path)).includes("scripts/task.sh"));
    for (const command of ["doctor", "check", "audit"]) {
      const report = JSON.parse(await run([command, "--json"], tmp.path));
      deepStrictEqual(report.unmanaged[0].scripts, ["scripts/task.sh"]);
    }
  });

  it("fits narrow terminals and keeps both token estimates visible", async () => {
    writePackageJson(tmp.path, { dependencies: { astro: "7.5.0", tailwindcss: "4.3.5" } });
    writeFile(
      tmp.path,
      ".agents/skills/typescript-advanced-types/SKILL.md",
      "---\nname: typescript-advanced-types\ndescription: Four\n---\n\nBody",
    );
    const columns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
    try {
      for (const width of [32, 62, 80, 120]) {
        Object.defineProperty(process.stdout, "columns", { value: width, configurable: true });
        for (const command of ["doctor", "--dry-run", "--help", "context"]) {
          const output = stripVTControlCharacters(await run([command], tmp.path));
          for (const line of output.split("\n"))
            ok([...line].length < width, command + " overflows " + width + " columns · " + line);
          if (command === "context")
            ok(/typescript-advanced-types[\s━─]+1\s+16\b/.test(output), output);
        }
      }
    } finally {
      if (columns) Object.defineProperty(process.stdout, "columns", columns);
      else Reflect.deleteProperty(process.stdout, "columns");
    }
  });

  it("shows help with --help", async () => {
    const output = await run(["--help"], tmp.path);
    ok(output.includes("autoskills"));
    ok(output.includes("--dry-run"));
    ok(output.includes("--clear-cache"));
    ok(output.includes("--yes"));
    ok(output.includes("--agent"));
    ok(output.includes("autoskills ui"));
    ok(output.includes("--no-open"));
  });

  it("prints the CLI version without a project scan or update prompt", async () => {
    const version = (await run(["--version"], tmp.path)).trim();
    ok(/^\d+\.\d+\.\d+/.test(version));
    ok(JSON.parse(await run(["-V", "--json"], tmp.path)).version === version);
    ok((await run(["doctor", "--no-update-check"], tmp.path)).includes("Project"));
  });

  it("shows help with -h", async () => {
    const output = await run(["-h"], tmp.path);
    ok(output.includes("autoskills"));
  });

  describe("--dry-run", () => {
    async function dryRun(...args: string[]) {
      return stripVTControlCharacters(await run(["--dry-run", ...args], tmp.path));
    }

    it("warns when no technologies are detected", async () => {
      writePackageJson(tmp.path);

      const output = await dryRun();
      ok(output.includes("No supported technologies"));
    });

    it("shows skills grouped by source technology", async () => {
      writePackageJson(tmp.path, {
        devDependencies: { tailwindcss: "^4", typescript: "^5" },
      });
      writeFile(tmp.path, "tsconfig.json", "{}");

      const output = await dryRun();

      ok(output.includes("tailwind-css-patterns"));
      ok(output.includes("typescript-advanced-types"));
      ok(output.includes("Tailwind CSS"));
      ok(output.includes("TypeScript"));
    });

    it("detects technologies from config files only", async () => {
      writePackageJson(tmp.path);
      writeFile(tmp.path, "next.config.mjs", "export default {}");

      const output = await dryRun();

      ok(output.includes("Next.js"));
    });

    it("detects Bash scripts and suggests defensive patterns", async () => {
      writePackageJson(tmp.path);
      writeFile(tmp.path, "scripts/deploy.sh", "#!/usr/bin/env bash\nset -euo pipefail\n");

      const output = await dryRun();

      ok(output.includes("Bash"));
      ok(output.includes("bash-defensive-patterns"));
    });

    it("detects InstantDB and suggests the official skill", async () => {
      writePackageJson(tmp.path, { dependencies: { "@instantdb/react": "^0.21.0" } });

      const output = await dryRun();

      ok(output.includes("InstantDB"));
      ok(output.includes("instantdb"));
    });

    it("detects Astro from package.json", async () => {
      writePackageJson(tmp.path, { dependencies: { astro: "^5" } });

      const output = await dryRun();

      ok(output.includes("Astro"));
      ok(output.includes("astro"));
    });

    it("detects Astro from config file", async () => {
      writePackageJson(tmp.path);
      writeFile(tmp.path, "astro.config.mjs", "export default {}");

      const output = await dryRun();

      ok(output.includes("Astro"));
    });

    it("detects oxlint from package.json", async () => {
      writePackageJson(tmp.path, { devDependencies: { oxlint: "^0.16" } });

      const output = await dryRun();

      ok(output.includes("oxlint"));
    });

    it("detects oxlint from config file", async () => {
      writePackageJson(tmp.path);
      writeFile(tmp.path, ".oxlintrc.json", "{}");

      const output = await dryRun();

      ok(output.includes("oxlint"));
    });

    it("detects Pinia from package.json", async () => {
      writePackageJson(tmp.path, { dependencies: { pinia: "^2" } });
      const output = await dryRun();
      ok(output.includes("Pinia"));
      ok(output.includes("vue-pinia-best-practices"));
    });

    it("detects GSAP from package.json", async () => {
      writePackageJson(tmp.path, { dependencies: { gsap: "^3" } });
      const output = await dryRun();
      ok(output.includes("GSAP"));
      ok(output.includes("gsap-core"));
      ok(output.includes("gsap-scrolltrigger"));
    });

    it("detects GSAP + React combo", async () => {
      writePackageJson(tmp.path, {
        dependencies: { gsap: "^3", react: "^19", "react-dom": "^19" },
      });
      const output = await dryRun();
      ok(output.includes("GSAP"));
      ok(output.includes("React"));
      ok(output.includes("GSAP + React"));
      ok(output.includes("gsap-react"));
    });

    it("detects Tailwind + shadcn/ui combo", async () => {
      writePackageJson(tmp.path, { devDependencies: { tailwindcss: "^4" } });
      writeFile(tmp.path, "components.json", "{}");
      const output = await dryRun();
      ok(output.includes("Tailwind CSS"));
      ok(output.includes("shadcn/ui"));
      ok(output.includes("Tailwind CSS + shadcn/ui"));
      ok(output.includes("tailwind-v4-shadcn"));
    });

    it("detects Cloudflare base skills from wrangler package", async () => {
      writePackageJson(tmp.path, { devDependencies: { wrangler: "^3" } });
      const output = await dryRun();
      ok(output.includes("Cloudflare"));
      ok(output.includes("cloudflare"));
      ok(output.includes("wrangler"));
      ok(!output.includes("cloudflare/skills/cloudflare"));
      ok(output.includes("workers-best-practices"));
    });

    it("detects Cloudflare from wrangler.json config file", async () => {
      writePackageJson(tmp.path);
      writeJson(tmp.path, "wrangler.json", { name: "my-worker" });
      const output = await dryRun();
      ok(output.includes("Cloudflare"));
    });

    it("detects Durable Objects from wrangler.json content", async () => {
      writePackageJson(tmp.path);
      writeJson(tmp.path, "wrangler.json", {
        name: "my-worker",
        durable_objects: { bindings: [{ name: "MY_DO", class_name: "MyDO" }] },
      });
      const output = await dryRun();
      ok(output.includes("Durable Objects"));
      ok(output.includes("durable-objects"));
      ok(!output.includes("cloudflare/skills/durable-objects"));
    });

    it("detects Cloudflare AI from wrangler.json content", async () => {
      writePackageJson(tmp.path);
      writeJson(tmp.path, "wrangler.json", { name: "my-worker", ai: { binding: "AI" } });
      const output = await dryRun();
      ok(output.includes("Cloudflare AI"));
      ok(output.includes("agents-sdk"));
    });

    it("detects Cloudflare Agents from agents package", async () => {
      writePackageJson(tmp.path, { dependencies: { agents: "^1" } });
      const output = await dryRun();
      ok(output.includes("Cloudflare Agents"));
      ok(output.includes("agents-sdk"));
      ok(output.includes("sandbox-stable"));
    });

    it("detects Cloudflare + Vite combo for vinext", async () => {
      writePackageJson(tmp.path, {
        devDependencies: { wrangler: "^3", vite: "^6", next: "16.0.0" },
      });
      const output = await dryRun();
      ok(output.includes("Cloudflare"));
      ok(output.includes("Vite"));
      ok(output.includes("Cloudflare + Vite"));
      ok(output.includes("migrate-to-vinext"));
    });

    it("detects Vercel deploy from .vercel directory", async () => {
      writePackageJson(tmp.path);
      writeFile(tmp.path, ".vercel/.gitkeep");
      const output = await dryRun();
      ok(output.includes("Vercel"));
      ok(output.includes("deploy-to-vercel"));
    });

    it("detects Vercel deploy from @astrojs/vercel adapter", async () => {
      writePackageJson(tmp.path, { dependencies: { astro: "^5", "@astrojs/vercel": "^8" } });
      const output = await dryRun();
      ok(output.includes("Vercel"));
      ok(output.includes("deploy-to-vercel"));
    });

    it("detects Cloudflare from @astrojs/cloudflare adapter", async () => {
      writePackageJson(tmp.path, { dependencies: { astro: "^5", "@astrojs/cloudflare": "^12" } });
      const output = await dryRun();
      ok(output.includes("Cloudflare"));
      ok(output.includes("cloudflare"));
      ok(!output.includes("cloudflare/skills/cloudflare"));
      ok(output.includes("workers-best-practices"));
    });

    it("detects Bun from bun.lockb", async () => {
      writePackageJson(tmp.path);
      writeFile(tmp.path, "bun.lockb");
      const output = await dryRun();
      ok(output.includes("Bun"));
      ok(output.includes("midudev"));
      ok(output.includes("bun"));
      ok(!output.includes("https://bun.sh/docs"));
    });

    it("detects Bun from bunfig.toml", async () => {
      writePackageJson(tmp.path);
      writeFile(tmp.path, "bunfig.toml", "[install]");
      const output = await dryRun();
      ok(output.includes("Bun"));
    });

    it("detects Node.js from package-lock.json", async () => {
      writePackageJson(tmp.path);
      writeFile(tmp.path, "package-lock.json", "{}");
      const output = await dryRun();
      ok(output.includes("Node.js"));
      ok(output.includes("nodejs-backend-patterns"));
      ok(output.includes("nodejs-best-practices"));
    });

    it("detects Node.js + Express combo", async () => {
      writePackageJson(tmp.path, { dependencies: { express: "^4" } });
      writeFile(tmp.path, "package-lock.json", "{}");
      const output = await dryRun();
      ok(output.includes("Node.js"));
      ok(output.includes("Express"));
      ok(output.includes("Node.js + Express"));
      ok(output.includes("nodejs-express-server"));
    });

    it("shows Go curated skills in declared order", async () => {
      writePackageJson(tmp.path);
      writeFile(tmp.path, "go.mod", "module example.com/test\n\ngo 1.24.0\n");
      const output = await dryRun();
      ok(output.includes("Go"));
      ok(output.includes("golang-patterns"));
      ok(output.includes("golang-testing"));
      ok(output.indexOf("golang-patterns") < output.indexOf("golang-testing"));
      ok(!output.includes("No skills available for your stack yet."));
      ok(output.includes("nothing was installed"));
    });

    it("detects WordPress from wp-config.php", async () => {
      writePackageJson(tmp.path);
      writeFile(tmp.path, "wp-config.php", "<?php // WP config");
      const output = await dryRun();
      ok(output.includes("WordPress"));
      ok(output.includes("wp-plugin-development"));
      ok(output.includes("wp-rest-api"));
      ok(output.includes("wp-performance"));
    });

    it("detects WordPress from @wordpress npm packages", async () => {
      writePackageJson(tmp.path, { devDependencies: { "@wordpress/scripts": "^30" } });
      const output = await dryRun();
      ok(output.includes("WordPress"));
      ok(output.includes("wp-block-development"));
    });

    it("detects WordPress from composer.json with wpackagist", async () => {
      writePackageJson(tmp.path);
      writeJson(tmp.path, "composer.json", {
        require: { "wpackagist-plugin/advanced-custom-fields": "^6" },
      });
      const output = await dryRun();
      ok(output.includes("WordPress"));
    });

    it("detects WordPress from style.css theme header", async () => {
      writePackageJson(tmp.path);
      writeFile(tmp.path, "style.css", "/*\nTheme Name: My Theme\nAuthor: Test\n*/");
      const output = await dryRun();
      ok(output.includes("WordPress"));
      ok(output.includes("wp-block-themes"));
    });

    it("detects Rust from Cargo.toml", async () => {
      writeFile(tmp.path, "Cargo.toml", '[package]\nname = "my-crate"\nversion = "0.1.0"');
      const output = await dryRun();
      ok(output.includes("Rust"));
      ok(output.includes("rust-best-practices"));
    });

    it("detects web frontend from .html files and installs web fundamentals", async () => {
      writeFile(tmp.path, "public/index.html", "<html></html>");
      const output = await dryRun();
      ok(output.includes("Web frontend detected"));
      ok(output.includes("frontend-design"));
      ok(output.includes("accessibility"));
      ok(output.includes("seo"));
    });

    it("detects web frontend from .tpl files (PrestaShop)", async () => {
      writeFile(tmp.path, "themes/classic/templates/index.tpl", "{block name='content'}{/block}");
      const output = await dryRun();
      ok(output.includes("Web frontend detected"));
      ok(output.includes("frontend-design"));
    });

    it("detects web frontend from .twig files (Symfony/PHP)", async () => {
      writeFile(tmp.path, "templates/base.html.twig", "{% block body %}{% endblock %}");
      const output = await dryRun();
      ok(output.includes("Web frontend detected"));
    });

    it("detects web frontend from .blade.php files (Laravel)", async () => {
      writeFile(tmp.path, "resources/views/app.blade.php", "@yield('content')");
      const output = await dryRun();
      ok(output.includes("Web frontend detected"));
    });

    it("detects web frontend from .css files", async () => {
      writeFile(tmp.path, "assets/main.css", "body { margin: 0 }");
      const output = await dryRun();
      ok(output.includes("Web frontend detected"));
    });

    it("does NOT detect web frontend from .php files alone", async () => {
      writeFile(tmp.path, "src/index.php", "<?php echo 'hello';");
      writeFile(tmp.path, "src/controller.php", "<?php class Controller {}");
      const output = await dryRun();
      ok(output.includes("No supported technologies"));
    });

    it("detects technologies from monorepo workspaces with --dry-run", async () => {
      writePackageJson(tmp.path, {
        devDependencies: { typescript: "^5" },
        workspaces: ["packages/*", "apps/*"],
      });
      writeFile(tmp.path, "tsconfig.json", "{}");
      addWorkspace(tmp.path, "packages/ui", { dependencies: { react: "^19", tailwindcss: "^4" } });
      addWorkspace(tmp.path, "apps/web", { dependencies: { next: "^15" } });
      const output = await dryRun();
      ok(output.includes("TypeScript"), "root tech detected");
      ok(output.includes("React"), "workspace tech detected");
      ok(output.includes("Next.js"), "workspace tech detected");
      ok(output.includes("Tailwind"), "workspace tech detected");
      ok(output.includes("nothing was installed"));
    });

    it("detects technologies from pnpm monorepo with --dry-run", async () => {
      writePackageJson(tmp.path);
      writeFile(tmp.path, "pnpm-workspace.yaml", "packages:\n  - packages/*\n");
      addWorkspace(tmp.path, "packages/api", { dependencies: { express: "^4" } });
      writeFile(tmp.path, "package-lock.json", "{}");
      const output = await dryRun();
      ok(output.includes("Express"), "workspace tech detected via pnpm");
      ok(output.includes("Node.js"));
    });

    it("detects technologies from Gradle multi-module project with --dry-run", async () => {
      writePackageJson(tmp.path);
      writeFile(
        tmp.path,
        "settings.gradle.kts",
        'rootProject.name = "my-app"\ninclude("adapters:web")',
      );
      writeFile(tmp.path, "build.gradle.kts", "sourceCompatibility = JavaVersion.VERSION_17");
      writeFile(
        tmp.path,
        "adapters/web/build.gradle.kts",
        'plugins { id("org.springframework.boot") }',
      );
      writeFile(tmp.path, "src/main/resources/application.properties", "server.port=8080");
      const output = await dryRun();
      ok(output.includes("Java"));
      ok(output.includes("Spring Boot"));
    });

    it("adds web fundamentals when npm frontend is detected too", async () => {
      writePackageJson(tmp.path, { dependencies: { react: "^19", next: "^15" } });
      const output = await dryRun();
      ok(output.includes("React"));
      ok(output.includes("frontend-design"));
      ok(output.includes("accessibility"));
      ok(output.includes("seo"));
    });

    it("shows auto-detected agents in dry-run output", async () => {
      writePackageJson(tmp.path, { dependencies: { react: "^19" } });
      const output = await dryRun();
      ok(output.includes("Agents:"));
      ok(output.includes("universal"));
    });

    it("shows user-specified agents instead of auto-detected", async () => {
      writePackageJson(tmp.path, { dependencies: { react: "^19" } });
      const output = await dryRun("-a", "cursor");
      ok(output.includes("Agents: cursor"));
      ok(!output.includes("universal"));
    });

    it("shows why flagged skills have security warnings or notes", async () => {
      writePackageJson(tmp.path, { dependencies: { expo: "^54", "react-native": "^0.81" } });
      const output = await dryRun();

      const { choices } = JSON.parse(await run(["--dry-run", "--json"], tmp.path));
      const flagged = choices.filter((s: { security: { status: string } }) =>
        ["info", "warning"].includes(s.security.status),
      );
      ok(flagged.length > 0);
      const checks = output.split("Security checks")[1]?.replace(/\s+/g, " ");
      ok(checks);
      for (const { name, security } of flagged) {
        const tag = security.status === "warning" ? "! Warning" : "i Note";
        ok(checks.includes(tag + " " + name), "missing review for " + name);
        for (const finding of security.findings)
          ok(checks.includes(finding), "missing finding for " + name);
      }
    });
  });
});
