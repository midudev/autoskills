import { describe, it } from "node:test";
import { ok, strictEqual, deepStrictEqual } from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  detectProjects,
  detectProjectsAsync,
  detectTechnologies,
  resolveWorkspaces,
} from "../lib.ts";
import { recommend } from "../recommendations.ts";
import { useTmpDir, writePackageJson, writeFile, addWorkspace } from "./helpers.ts";

describe("resolveWorkspaces", () => {
  const tmp = useTmpDir();

  it("keeps manifest order and source evidence when several workspaces are scanned at once", async () => {
    const workspaces = Array.from({ length: 19 }, (_, i) => "apps/app-" + (18 - i));
    writePackageJson(tmp.path, { workspaces });
    for (const [i, path] of workspaces.entries()) {
      addWorkspace(tmp.path, path, { dependencies: { react: "19" } });
      writeFile(tmp.path, path + "/src/bin/index.ts", 'import "react/jsx-runtime";');
      writeFile(tmp.path, path + "/src/bin/ignored.csproj", "<Project/>");
      if (i % 3 === 0) writeFile(tmp.path, path + "/scripts/setup.sh", "# example");
    }
    const result = await detectProjectsAsync(tmp.path);
    deepStrictEqual(result, detectProjects(tmp.path));
    deepStrictEqual(
      result.slice(1).map((project) => project.dir),
      workspaces.map((path) => join(tmp.path, path)),
    );
    deepStrictEqual(result[1].sourceFiles, [join(tmp.path, workspaces[0], "src/bin/index.ts")]);
    ok(!result[1].detected.some((tech) => tech.id === "csharp"));
    ok(result[1].detected.some((tech) => tech.id === "bash"));
    ok(!result[2].detected.some((tech) => tech.id === "bash"));
    writeFile(tmp.path, workspaces[1] + "/setup.sh", "# new");
    ok((await detectProjectsAsync(tmp.path))[2].detected.some((tech) => tech.id === "bash"));
  });

  it("returns empty array for non-monorepo project", () => {
    writePackageJson(tmp.path, { name: "single" });
    deepStrictEqual(resolveWorkspaces(tmp.path), []);
  });

  it("ignores malformed dependency and script sections without losing valid evidence", () => {
    writePackageJson(tmp.path, { dependencies: { react: "19" } });
    const expected = recommend(tmp.path);
    writePackageJson(tmp.path, {
      dependencies: { react: "19" },
      devDependencies: ["astro", "next"],
      peerDependencies: "vue",
      optionalDependencies: null,
      scripts: ["node server.js"],
    });
    deepStrictEqual(recommend(tmp.path), expected);
  });

  it("returns empty array when no package.json exists", () => {
    deepStrictEqual(resolveWorkspaces(tmp.path), []);
  });

  it("detects npm/yarn workspaces (array format)", () => {
    writePackageJson(tmp.path, { workspaces: ["packages/*"] });
    addWorkspace(tmp.path, "packages/app-a");
    addWorkspace(tmp.path, "packages/app-b");
    const result = resolveWorkspaces(tmp.path);
    strictEqual(result.length, 2);
    ok(result.some((d) => d.includes("app-a")));
    ok(result.some((d) => d.includes("app-b")));
  });

  it("detects npm/yarn workspaces (object format with packages key)", () => {
    writePackageJson(tmp.path, { workspaces: { packages: ["packages/*"] } });
    addWorkspace(tmp.path, "packages/lib");
    const result = resolveWorkspaces(tmp.path);
    strictEqual(result.length, 1);
    ok(result[0].includes("lib"));
  });

  it("detects pnpm-workspace.yaml", () => {
    writePackageJson(tmp.path);
    writeFile(tmp.path, "pnpm-workspace.yaml", "packages:\n  - packages/*\n  - apps/*\n");
    addWorkspace(tmp.path, "packages/ui");
    addWorkspace(tmp.path, "apps/web");
    const result = resolveWorkspaces(tmp.path);
    strictEqual(result.length, 2);
    ok(result.some((d) => d.includes("ui")));
    ok(result.some((d) => d.includes("web")));
  });

  it("pnpm-workspace.yaml takes precedence over package.json workspaces", () => {
    writePackageJson(tmp.path, { workspaces: ["other/*"] });
    writeFile(tmp.path, "pnpm-workspace.yaml", "packages:\n  - packages/*\n");
    addWorkspace(tmp.path, "packages/core");
    addWorkspace(tmp.path, "other/ignored");
    const result = resolveWorkspaces(tmp.path);
    strictEqual(result.length, 1);
    ok(result[0].includes("core"));
  });

  it("skips directories without package.json", () => {
    writePackageJson(tmp.path, { workspaces: ["packages/*"] });
    addWorkspace(tmp.path, "packages/has-pkg");
    writeFile(tmp.path, "packages/no-pkg/.gitkeep");
    const result = resolveWorkspaces(tmp.path);
    strictEqual(result.length, 1);
    ok(result[0].includes("has-pkg"));
  });

  it("skips SCAN_SKIP_DIRS like node_modules", () => {
    writePackageJson(tmp.path, { workspaces: ["packages/*"] });
    addWorkspace(tmp.path, "packages/node_modules");
    addWorkspace(tmp.path, "packages/real-pkg");
    const result = resolveWorkspaces(tmp.path);
    strictEqual(result.length, 1);
    ok(result[0].includes("real-pkg"));
  });

  it("handles multiple patterns", () => {
    writePackageJson(tmp.path, { workspaces: ["packages/*", "apps/*", "tools/*"] });
    addWorkspace(tmp.path, "packages/ui");
    addWorkspace(tmp.path, "apps/web");
    strictEqual(resolveWorkspaces(tmp.path).length, 2);
  });

  it("handles exact directory references (no glob)", () => {
    writePackageJson(tmp.path, { workspaces: ["tools/special-tool"] });
    addWorkspace(tmp.path, "tools/special-tool");
    const result = resolveWorkspaces(tmp.path);
    strictEqual(result.length, 1);
    ok(result[0].includes("special-tool"));
  });

  it("handles pnpm-workspace.yaml with quoted patterns", () => {
    writeFile(tmp.path, "pnpm-workspace.yaml", "packages:\n  - 'packages/*'\n  - \"apps/*\"\n");
    addWorkspace(tmp.path, "packages/a");
    addWorkspace(tmp.path, "apps/b");
    strictEqual(resolveWorkspaces(tmp.path).length, 2);
  });

  it("returns empty for pnpm-workspace.yaml without packages key", () => {
    writeFile(tmp.path, "pnpm-workspace.yaml", "# empty config\nsome_other_key:\n  - foo\n");
    deepStrictEqual(resolveWorkspaces(tmp.path), []);
  });

  it("returns empty for empty workspaces array", () => {
    writePackageJson(tmp.path, { workspaces: [] });
    deepStrictEqual(resolveWorkspaces(tmp.path), []);
  });

  it("only scans real children, even with malformed patterns and linked parents", () => {
    const root = join(tmp.path, "root");
    addWorkspace(tmp.path, "root", {
      workspaces: [null, 3, "../external/*", "linked/*", "linked/app", "packages/*", "missing"],
    });
    addWorkspace(root, "packages/actual");
    addWorkspace(tmp.path, "external/app", { dependencies: { next: "16" } });
    symlinkSync(join(tmp.path, "external"), join(root, "linked"), "junction");
    deepStrictEqual(resolveWorkspaces(root), [join(root, "packages/actual")]);
    ok(!detectTechnologies(root).detected.some((tech) => tech.id === "nextjs"));
  });

  it("refreshes Gradle modules and nested .NET projects without restarting", () => {
    const ids = () => detectTechnologies(tmp.path).detected.map((tech) => tech.id);
    deepStrictEqual(ids(), []);
    writeFile(tmp.path, "settings.gradle.kts", 'include(":mobile:app")');
    writeFile(tmp.path, "mobile/app/build.gradle.kts", 'id("com.android.application")');
    writeFile(tmp.path, "api/Api.csproj", '<Project Sdk="Microsoft.NET.Sdk.Web" />');
    const added = ids();
    ok(added.includes("android"));
    ok(added.includes("aspnetcore"));
    writeFile(tmp.path, "settings.gradle.kts", "");
    ok(!ids().includes("android"));
  });

  it("keeps .NET recommendations in the workspace that contains the project", () => {
    writePackageJson(tmp.path, { workspaces: ["apps/*"] });
    addWorkspace(tmp.path, "apps/service");
    writeFile(tmp.path, "apps/service/Api.csproj", '<Project Sdk="Microsoft.NET.Sdk.Web" />');
    const projects = detectProjects(tmp.path);
    deepStrictEqual(
      projects.map((p) => p.detected.some((tech) => tech.id === "aspnetcore")),
      [false, true],
    );
  });

  it("keeps checking for a server after finding the last package import, including subpaths", () => {
    writePackageJson(tmp.path, { dependencies: { react: "19", "@prisma/client": "6" } });
    writeFile(tmp.path, "package-lock.json", "{}");
    writeFile(
      tmp.path,
      "src/app.ts",
      'import "react/jsx-runtime"; import "@prisma/client/runtime";',
    );
    const reasons = () => [...recommend(tmp.path).items.values()].flatMap((item) => item.reasons);
    const before = reasons();
    ok(before.includes("react 19 · imported"));
    ok(before.includes("@prisma/client 6 · imported"));
    ok(before.includes("Node tooling only"));
    writeFile(tmp.path, "server/main.ts", 'import { createServer } from "node:http";');
    const after = reasons();
    ok(!after.includes("Node tooling only"));
    ok(after.includes("package-lock.json"));
  });

  it("ignores external manifests and Gradle includes, while keeping local imports", () => {
    const root = join(tmp.path, "root");
    addWorkspace(tmp.path, "root", { dependencies: { react: "19" } });
    writeFile(tmp.path, "external/build.gradle.kts", 'id("com.android.application")');
    writeFile(root, "settings.gradle", "include '../external'");
    symlinkSync(join(tmp.path, "external/build.gradle.kts"), join(root, "build.gradle.kts"));
    writeFile(root, "src/app.tsx", 'import { useState } from "react"');
    ok(!detectTechnologies(root).detected.some((tech) => tech.id === "android"));
    ok(
      [...recommend(root).items.values()].some((item) =>
        item.reasons.includes("react 19 · imported"),
      ),
    );
  });
});
