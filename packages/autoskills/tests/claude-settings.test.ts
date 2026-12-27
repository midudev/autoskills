import { describe, it } from "node:test";
import { deepStrictEqual, equal, ok, rejects, throws } from "node:assert/strict";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { resolveTool } from "../executables.ts";
import { changePlugin, claudePlugins, setSyncedSkills } from "../claude-settings.ts";
import { buildLibrary, scanInstalledSkills } from "../inventory.ts";
import { useTmpDir, writeFile, writeJson } from "./helpers.ts";

describe("Claude Code settings", () => {
  const tmp = useTmpDir();

  it("only resolves external tools outside the project, even through linked PATH entries", () => {
    const project = join(tmp.path, "checkout");
    const local = join(project, "node_modules/.bin");
    const alias = join(tmp.path, "alias");
    const trusted = join(tmp.path, "trusted bin");
    const file = process.platform === "win32" ? "claude.exe" : "claude";
    for (const dir of [local, trusted]) {
      writeFile(dir, file, "fixture only");
      chmodSync(join(dir, file), 0o755);
    }
    symlinkSync(local, alias, "junction");
    const unsafe = ["", ".", local, alias].join(delimiter);
    throws(() => resolveTool("claude", project, unsafe), /outside this project/);
    const resolved = resolveTool("claude", project, unsafe + delimiter + trusted);
    equal(resolved.file, join(trusted, file));
    equal(resolved.env.PATH, trusted);
  });

  function setup() {
    const homeDir = join(tmp.path, "home");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    const demo = join(homeDir, ".claude/plugins/cache/market/demo/1.0.0");
    writeFile(demo, "skills/tool/SKILL.md", "---\nname: tool\n---\n");
    writeFile(homeDir, ".claude/plugins/synced/acc/mine~g3/skills/own/SKILL.md", "# own");
    for (const name of ["pdf", "docs"])
      writeFile(homeDir, `.claude/skills/synced/acc/${name}/SKILL.md`, `---\nname: ${name}\n---\n`);
    writeJson(homeDir, ".claude/plugins/installed_plugins.json", {
      version: 2,
      plugins: {
        "demo@market": [{ scope: "user", installPath: demo, version: "1.0.0" }],
        "other@market": [{ scope: "local", projectPath: "/elsewhere", installPath: "/x" }],
      },
    });
    const settings = { model: "opus", enabledPlugins: { "demo@market": true } };
    writeJson(homeDir, ".claude/settings.json", settings);
    const enabled = () =>
      Object.fromEntries(
        buildLibrary(scanInstalledSkills({ projectDir, homeDir }).skills, {
          projectDir,
          homeDir,
        }).map((s) => [s.name, s.enabled]),
      );
    const read = () => JSON.parse(readFileSync(join(homeDir, ".claude/settings.json"), "utf8"));
    return { homeDir, projectDir, settings, enabled, read };
  }

  it("lists the plugins of this project and whether they are on", () => {
    const { homeDir, projectDir, enabled } = setup();
    writeJson(projectDir, ".claude/settings.local.json", {
      enabledPlugins: { "demo@market": false, "mine@synced": false },
    });
    deepStrictEqual(
      claudePlugins(homeDir, projectDir)!.map((p) => [p.id, p.scope, p.enabled]),
      [
        ["demo@market", "user", false],
        ["mine@synced", "synced", false],
      ],
    );
    deepStrictEqual(enabled(), { docs: true, own: false, pdf: true, tool: false });
  });

  it("turns claude.ai skills off and on without touching other settings", () => {
    const { homeDir, projectDir, settings, enabled, read } = setup();
    setSyncedSkills(["pdf"], false, homeDir, projectDir);
    deepStrictEqual(read(), { ...settings, skillOverrides: { "anthropic-skills:pdf": "off" } });
    equal(enabled().pdf, false);
    equal(enabled().docs, true);
    setSyncedSkills(["pdf"], true, homeDir, projectDir);
    deepStrictEqual(read(), settings);
  });

  it("keeps linked settings linked and refuses to replace a broken file", () => {
    const { homeDir, projectDir } = setup();
    const path = join(homeDir, ".claude/settings.json");
    const dotfile = join(homeDir, "dotfile.json");
    renameSync(path, dotfile);
    symlinkSync(dotfile, path);
    chmodSync(dotfile, 0o640);
    const { mode } = statSync(dotfile);
    setSyncedSkills(["pdf"], false, homeDir, projectDir);
    ok(lstatSync(path).isSymbolicLink());
    equal(statSync(dotfile).mode, mode);
    writeFileSync(dotfile, "{ // comment\n}");
    throws(() => setSyncedSkills(["pdf"], true, homeDir, projectDir), /Could not read/);
    equal(readFileSync(dotfile, "utf8"), "{ // comment\n}");
  });

  it("says when another settings file has the last word", () => {
    const { homeDir, projectDir } = setup();
    writeJson(projectDir, ".claude/settings.local.json", {
      skillOverrides: { "anthropic-skills:pdf": "off" },
    });
    throws(() => setSyncedSkills(["pdf"], true, homeDir, projectDir), /Another skillOverrides/);
  });

  it("asks Claude Code to change plugins, in the scope they were installed", async () => {
    const { homeDir, projectDir } = setup();
    const calls: string[][] = [];
    const change = (id: string, action: "disable" | "uninstall") =>
      changePlugin(id, action, homeDir, projectDir, async (args) => void calls.push(args));
    await change("demo@market", "uninstall");
    await change("mine@synced", "disable");
    await rejects(change("mine@synced", "uninstall"), /claude\.ai/);
    await rejects(change("other@market", "disable"), /not found/);
    deepStrictEqual(calls, [
      ["plugin", "uninstall", "demo@market", "--scope", "user"],
      ["plugin", "disable", "mine@synced"],
    ]);
  });
});
