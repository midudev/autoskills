import { describe, it } from "node:test";
import { deepStrictEqual, notEqual, equal, match, ok, throws } from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import {
  agentTargets,
  buildLibrary,
  isSafeSkillPath,
  parseFrontmatter,
  readSkillDetail,
  readSkillFile,
  removeInstalledSkills,
  scanInstalledSkills,
  setSkillAgent,
  skillIdForPath,
  uninstallSkills,
} from "../inventory.ts";
import { contextReport } from "../manager.ts";
import { inspectBundle } from "../integrity.ts";
import { useTmpDir, writeFile, writeJson } from "./helpers.ts";

function writeSkill(
  root: string,
  relDir: string,
  name: string,
  description = "A test skill",
): string {
  const dir = join(root, relDir, name);
  writeFile(dir, "SKILL.md", `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`);
  writeFile(dir, "references/notes.md", "notes");
  return dir;
}

describe("parseFrontmatter", () => {
  it("reads name, description, and body", () => {
    const { frontmatter, body } = parseFrontmatter(
      "---\nname: zod\ndescription: Schema validation\n---\n\n# Body\n",
    );
    equal(frontmatter.name, "zod");
    equal(frontmatter.description, "Schema validation");
    match(body, /# Body/);
  });

  it("folds block descriptions", () => {
    const { frontmatter } = parseFrontmatter(
      "---\nname: x\ndescription: >\n  hello\n  world\n---\n",
    );
    equal(frontmatter.description, "hello world");
  });

  it("unquotes values", () => {
    const { frontmatter } = parseFrontmatter(
      `---\nname: "x"\ndescription: "Use \\"this\\" one"\nnote: 'It''s "fine"'\n---\n`,
    );
    equal(frontmatter.name, "x");
    equal(frontmatter.description, 'Use "this" one');
    equal(frontmatter.note, 'It\'s "fine"');
  });

  it("returns the raw document when frontmatter is missing", () => {
    const { frontmatter, body } = parseFrontmatter("# just markdown");
    equal(Object.keys(frontmatter).length, 0);
    equal(body, "# just markdown");
  });
});

describe("scanInstalledSkills", () => {
  const tmp = useTmpDir();

  it("refreshes linked skills and preserves the exact file list in a targeted lookup", () => {
    const opts = { projectDir: tmp.path, homeDir: tmp.path };
    const skill = writeSkill(tmp.path, ".agents/skills", "original");
    const link = join(tmp.path, ".claude/skills/alias");
    mkdirSync(join(tmp.path, ".claude/skills"), { recursive: true });
    symlinkSync(skill, link, "junction");
    const id = skillIdForPath(link);
    const before = readSkillDetail(id, opts);
    ok(before);
    equal(before.name, "original");
    equal(before.contentId, readSkillDetail(skillIdForPath(skill), opts)?.contentId);
    equal(readSkillFile(id, "references\\notes.md", opts)?.content, "notes");
    writeFile(skill, "SKILL.md", "# Edited");
    writeFile(skill, "references/new.md", "new");
    const after = readSkillDetail(id, opts);
    equal(after?.body, "# Edited");
    equal(after?.name, "alias");
    ok(after?.files.includes("references/new.md"));
    equal(scanInstalledSkills(opts, { includeFiles: false }).skills[0].files.length, 0);
    ok(scanInstalledSkills(opts).skills[0].files.includes("references/new.md"));
  });

  it("keeps file previews inside the selected skill and out of hidden directories", () => {
    const opts = { projectDir: tmp.path, homeDir: tmp.path };
    const skill = writeSkill(tmp.path, ".agents/skills", "preview");
    const id = skillIdForPath(skill);
    writeFile(tmp.path, "outside.md", "unrelated");
    writeFile(skill, ".notes/private.md", "private");
    symlinkSync(join(tmp.path, "outside.md"), join(skill, "unrelated.md"));
    symlinkSync(join(skill, ".notes/private.md"), join(skill, "private.md"));
    for (const path of [
      "../outside.md",
      "unrelated.md",
      ".notes/private.md",
      "private.md",
      "/SKILL.md",
      "C:\\file",
      "references//notes.md",
    ]) {
      equal(readSkillFile(id, path, opts), null);
    }
    const other = join(tmp.path, ".agents/skills/other");
    mkdirSync(other);
    symlinkSync(join(tmp.path, "outside.md"), join(other, "SKILL.md"));
    equal(readSkillDetail(skillIdForPath(other), opts), null);
    equal(readSkillFile(skillIdForPath(other), "SKILL.md", opts), null);
  });

  it("reuses linked Markdown contents without treating a different extension as a skill", () => {
    const opts = { projectDir: tmp.path, homeDir: tmp.path };
    const source = join(tmp.path, ".agents/skills/standalone.md");
    const drawer = join(tmp.path, ".claude/skills");
    writeFile(tmp.path, ".agents/skills/standalone.md", "# Local skill");
    mkdirSync(drawer, { recursive: true });
    symlinkSync(source, join(drawer, "alias.md"), "file");
    symlinkSync(source, join(drawer, "other.txt"), "file");
    const { skills } = scanInstalledSkills(opts);
    equal(skills.length, 2);
    equal(skills[0].contentId, skills[1].contentId);
    equal(skills[1].kind, "symlink");
    equal(readSkillDetail(skills[1].id, opts)?.body, "# Local skill");
    equal(readSkillFile(skills[1].id, "other.txt", opts), null);
  });

  it("resolves links with an intermediate directory before reusing a cached skill", () => {
    const opts = { projectDir: tmp.path, homeDir: tmp.path };
    const shared = join(tmp.path, ".agents/skills");
    const agent = join(tmp.path, ".claude/skills");
    writeSkill(tmp.path, ".agents/skills", "original", "Shared");
    writeSkill(tmp.path, "other", "original", "Actual target");
    mkdirSync(join(tmp.path, "other/subdir"), { recursive: true });
    mkdirSync(agent, { recursive: true });
    symlinkSync(join(tmp.path, "other/subdir"), join(shared, "nested"), "junction");
    // Keep the literal parent component. Resolving it lexically would choose
    // the already scanned .agents/skills/original instead of other/original.
    const link = join(agent, "alias");
    symlinkSync("../../.agents/skills/nested/../original", link, "dir");
    const alias = scanInstalledSkills(opts).skills.find((s) => s.drawer === ".claude");
    // Let the platform resolve parent components (Windows can normalize earlier).
    const actual = readFileSync(join(realpathSync.native(link), "SKILL.md"), "utf8");
    equal(alias?.description, parseFrontmatter(actual).frontmatter.description);
  });

  it("counts linked files once and keeps same-name global and project removals separate", () => {
    const projectDir = join(tmp.path, "project");
    const homeDir = join(tmp.path, "home");
    const opts = { projectDir, homeDir };
    const project = writeSkill(projectDir, ".agents/skills", "shared", "Project");
    const global = writeSkill(homeDir, ".agents/skills", "shared", "Global skill");
    mkdirSync(join(projectDir, ".claude/skills"), { recursive: true });
    const link = join(projectDir, ".claude/skills/shared");
    symlinkSync(project, link);
    const { skills } = scanInstalledSkills(opts);
    const local = skills.find((s) => s.path === project);
    const alias = skills.find((s) => s.path === link);
    const system = skills.find((s) => s.path === global);
    ok(local && alias && system);
    equal(local.contentId, alias.contentId);
    notEqual(system.contentId, local.contentId);
    equal(system.tokens.description, 3);
    equal(contextReport(skills).description, 2);
    equal(
      contextReport(skills).instructions,
      Math.ceil(readFileSync(join(project, "SKILL.md"), "utf8").length / 4),
    );
    equal(removeInstalledSkills([alias.id], opts).removed.length, 1);
    ok(existsSync(project));
    equal(removeInstalledSkills([system.id], opts).removed.length, 1);
    ok(!existsSync(global));
    ok(existsSync(project));
    equal(removeInstalledSkills([local.id], opts).removed.length, 1);
    equal(scanInstalledSkills(opts).skills.length, 0);
  });

  it("finds project folder, file, and symlink skills", () => {
    const project = join(tmp.path, "project");
    const home = join(tmp.path, "home");
    mkdirSync(project, { recursive: true });
    mkdirSync(home, { recursive: true });

    writeSkill(project, ".agents/skills", "folder-skill", "Folder copy");
    writeFile(
      project,
      ".agents/skills/file-skill.md",
      "---\nname: file-skill\ndescription: File copy\n---\n",
    );
    mkdirSync(join(project, ".claude", "skills"), { recursive: true });
    symlinkSync(
      join(project, ".agents", "skills", "folder-skill"),
      join(project, ".claude", "skills", "folder-skill"),
    );
    writeJson(project, "skills-lock.json", {
      version: 1,
      skills: { "folder-skill": { sourceType: "autoskills-registry" } },
    });

    const inventory = scanInstalledSkills({ projectDir: project, homeDir: home });
    const names = inventory.skills.map((skill) => skill.name).sort();
    ok(names.includes("folder-skill"));
    ok(names.includes("file-skill"));

    const folder = inventory.skills.find((skill) =>
      skill.path.endsWith(`${join(".agents", "skills", "folder-skill")}`),
    );
    ok(folder);
    equal(folder?.scope, "project");
    equal(folder?.kind, "folder");
    equal(folder?.managed, true);
    ok(folder?.files.includes("references/notes.md"));

    const file = inventory.skills.find((skill) => skill.name === "file-skill");
    equal(file?.kind, "file");

    const link = inventory.skills.find((skill) => skill.drawer === ".claude");
    equal(link?.kind, "symlink");
    ok(link?.linkTarget);
  });

  it("finds system drawers and plugin skills", () => {
    const project = join(tmp.path, "empty-project");
    const home = join(tmp.path, "home");
    mkdirSync(project, { recursive: true });

    writeSkill(home, ".claude/skills", "user-claude");
    const custom = writeSkill(home, ".warp/skills", "warp-skill");
    writeSkill(home, ".cursor/plugins/demo/skills", "plugin-skill");

    const opts = { projectDir: project, homeDir: home };
    const inventory = scanInstalledSkills(opts);
    equal(
      inventory.skills.every((skill) => skill.scope === "system"),
      true,
    );

    const names = new Set(inventory.skills.map((skill) => skill.name));
    ok(names.has("user-claude"));
    ok(names.has("warp-skill"));
    ok(names.has("plugin-skill"));
    equal(readSkillDetail(skillIdForPath(custom), opts)?.drawer, ".warp");

    // Agent discovery belongs to this scan, even if a drawer appeared later.
    const added = writeSkill(project, ".agents/skills", "new-project-skill");
    equal(scanInstalledSkills(opts).skills[0].path, added);

    const plugin = inventory.skills.find((skill) => skill.name === "plugin-skill");
    equal(plugin?.drawer, ".cursor/plugins/demo");
    ok(inventory.drawers.some((drawer) => drawer.label === "cursor · demo"));
  });
});

describe("isSafeSkillPath", () => {
  const tmp = useTmpDir();

  it("only allows children of a skills drawer under project or home", () => {
    const project = join(tmp.path, "project");
    const home = join(tmp.path, "home");
    const skill = writeSkill(project, ".agents/skills", "safe");

    ok(isSafeSkillPath(skill, { projectDir: project, homeDir: home }));
    equal(
      isSafeSkillPath(join(project, ".agents", "skills"), { projectDir: project, homeDir: home }),
      false,
    );
    equal(
      isSafeSkillPath(join(project, "src", "index.ts"), { projectDir: project, homeDir: home }),
      false,
    );
    equal(isSafeSkillPath("/etc/passwd", { projectDir: project, homeDir: home }), false);
  });
});

describe("removeInstalledSkills", () => {
  const tmp = useTmpDir();

  it("deduplicates work and protects plugin files and redirected drawers", () => {
    const opts = { projectDir: tmp.path, homeDir: tmp.path };
    const local = writeSkill(tmp.path, ".agents/skills", "local");
    const plugin = writeSkill(tmp.path, ".cursor/plugins/example/skills", "plugin");
    const copy = writeSkill(tmp.path, "other/skills", "copy");
    symlinkSync(join(tmp.path, "other"), join(tmp.path, ".claude"), "junction");
    const id = skillIdForPath(local);
    const result = removeInstalledSkills(
      [id, id, skillIdForPath(plugin), skillIdForPath(join(tmp.path, ".claude/skills/copy"))],
      opts,
    );
    deepStrictEqual(result.removed, [id]);
    equal(result.errors.length, 2);
    ok(existsSync(plugin));
    ok(existsSync(copy));
  });

  it("deletes a project skill, its agent link, and the lock entry", () => {
    const project = join(tmp.path, "project");
    const home = join(tmp.path, "home");
    const skillDir = writeSkill(project, ".agents/skills", "gone");
    mkdirSync(join(project, ".claude", "skills"), { recursive: true });
    symlinkSync(skillDir, join(project, ".claude", "skills", "gone"));
    writeJson(project, "skills-lock.json", {
      version: 1,
      skills: { gone: { sourceType: "autoskills-registry" } },
    });

    const id = skillIdForPath(skillDir);
    const result = removeInstalledSkills([id], { projectDir: project, homeDir: home });
    equal(result.removed.length, 1);
    equal(existsSync(skillDir), false);
    equal(existsSync(join(project, ".claude", "skills", "gone")), false);

    const lock = JSON.parse(readFileSync(join(project, "skills-lock.json"), "utf-8"));
    equal(lock.skills.gone, undefined);
  });

  it("restores shared originals before touching their links when a bulk lock write fails", () => {
    const opts = { projectDir: tmp.path, homeDir: tmp.path };
    const paths = ["one", "two"].map((name) => writeSkill(tmp.path, ".agents/skills", name));
    const ids = paths.map(skillIdForPath);
    const link = join(tmp.path, ".claude/skills/one");
    mkdirSync(join(tmp.path, ".claude/skills"), { recursive: true });
    symlinkSync(paths[0], link, "junction");
    const pin = (path: string) => ({
      sourceType: "autoskills-registry",
      computedHash: inspectBundle(path)!.hash,
    });
    const lock = { version: 1, skills: { one: pin(paths[0]), two: pin(paths[1]) } };
    writeJson(tmp.path, "skills-lock.json", lock);
    writeFile(tmp.path, "skills-lock.json.autoskills.tmp", "unrelated");
    for (const remove of [removeInstalledSkills, uninstallSkills]) {
      const { removed, errors } = remove(ids, opts);
      deepStrictEqual(removed, []);
      deepStrictEqual(
        errors.map((e) => e.id),
        ids,
      );
      equal(readFileSync(join(tmp.path, "skills-lock.json"), "utf8"), JSON.stringify(lock));
      equal(readFileSync(join(tmp.path, "skills-lock.json.autoskills.tmp"), "utf8"), "unrelated");
      ok(existsSync(link));
      deepStrictEqual(paths.map(pin), Object.values(lock.skills));
    }
  });

  it("preserves a skill that no longer has the reviewed pin on removal", () => {
    const opts = { projectDir: tmp.path, homeDir: tmp.path };
    const path = writeSkill(tmp.path, ".agents/skills", "edited");
    const edited = { sourceType: "autoskills-registry", computedHash: inspectBundle(path)!.hash };
    const pins = new Map([["edited", "0".repeat(64)]]);
    for (const skills of [{}, { edited }]) {
      writeJson(tmp.path, "skills-lock.json", { version: 1, skills });
      const result = removeInstalledSkills([skillIdForPath(path)], opts, "uninstall", pins);
      match(result.errors[0].error, /changed since review/);
      ok(existsSync(path));
    }
  });

  it("returns an error for unknown ids and leaves files in place", () => {
    const project = join(tmp.path, "project");
    const home = join(tmp.path, "home");
    const skillDir = writeSkill(project, ".agents/skills", "stays");
    const result = removeInstalledSkills(["missing"], { projectDir: project, homeDir: home });
    equal(result.removed.length, 0);
    equal(result.errors[0].error, "skill not found");
    ok(existsSync(skillDir));
  });
});

describe("library", () => {
  const tmp = useTmpDir();

  function setup() {
    const opts = { projectDir: join(tmp.path, "project"), homeDir: join(tmp.path, "home") };
    mkdirSync(opts.projectDir, { recursive: true });
    mkdirSync(join(opts.homeDir, ".claude"), { recursive: true });
    return { ...opts, opts, library: () => buildLibrary(scanInstalledSkills(opts).skills, opts) };
  }

  it("shows a skill once per scope, whatever the number of links", () => {
    const { projectDir, homeDir, library } = setup();
    writeSkill(projectDir, ".agents/skills", "seo");
    const global = writeSkill(homeDir, ".grok/skills", "seo");
    mkdirSync(join(homeDir, ".claude/skills"));
    symlinkSync(global, join(homeDir, ".claude/skills/seo"));

    const skills = library();
    equal(skills.length, 2);
    const system = skills.find((s) => s.scope === "system")!;
    equal(system.id, skillIdForPath(global));
    deepStrictEqual(
      system.placements.map((p) => p.drawer),
      [".grok", ".claude"],
    );
  });

  it("finds who made a skill from lockfiles, frontmatter or the plugin", () => {
    const { projectDir, homeDir, library } = setup();
    writeSkill(projectDir, ".agents/skills", "locked");
    writeJson(projectDir, "skills-lock.json", {
      version: 1,
      skills: { locked: { source: "owner/repo", sourceType: "github" } },
    });
    writeSkill(homeDir, ".agents/skills", "global");
    writeSkill(homeDir, ".claude/skills", "unrelated");
    const installedAt = "2026-03-30T11:44:54.264Z";
    const entry = { source: "acme/skills", installedAt };
    writeJson(homeDir, ".agents/.skill-lock.json", {
      version: 3,
      skills: { global: entry, unrelated: entry },
    });
    writeFile(
      homeDir,
      ".claude/skills/declared/SKILL.md",
      '---\nname: declared\nlicense: MIT\nmetadata:\n  author: Ada\n  version: "1.1"\n---\n',
    );
    writeSkill(homeDir, ".cursor/plugins/demo/skills", "bundled");
    writeJson(homeDir, ".cursor/plugins/demo/.cursor-plugin/plugin.json", {
      author: { name: "Demo Inc" },
    });
    const origins = Object.fromEntries(library().map((s) => [s.name, s.origin]));
    equal(origins.locked.creator, "owner");
    equal(origins.locked.repo, "owner/repo");
    equal(origins.global.creator, "acme");
    equal(origins.global.installedAt, installedAt);
    equal(origins.unrelated.creator, null);
    equal(origins.declared.creator, "Ada");
    equal(origins.declared.version, "1.1");
    equal(origins.declared.license, "MIT");
    equal(origins.bundled.creator, "Demo Inc");
  });

  it("ignores marketplace catalogs and plugins installed for another project", () => {
    const { projectDir, homeDir, library } = setup();
    const cache = ".claude/plugins/cache/market";
    writeSkill(homeDir, ".claude/plugins/marketplaces/market/skills", "catalog");
    for (const name of ["user", "mine", "other", "stale"])
      writeSkill(homeDir, `${cache}/${name}/1.0.0/skills`, name);
    const installPath = (name: string) => join(homeDir, cache, name, "1.0.0");
    writeJson(homeDir, ".claude/plugins/installed_plugins.json", {
      version: 2,
      plugins: {
        "user@market": [{ scope: "user", installPath: installPath("user") }],
        "mine@market": [
          { scope: "local", projectPath: projectDir, installPath: installPath("mine") },
        ],
        "other@market": [
          { scope: "project", projectPath: "/elsewhere", installPath: installPath("other") },
        ],
      },
    });
    deepStrictEqual(
      library().map((s) => [s.name, s.plugin]),
      [
        ["mine", "mine"],
        ["user", "user"],
      ],
    );
  });

  it("links and unlinks an agent without touching the files", () => {
    const { projectDir, opts, library } = setup();
    const dir = writeSkill(projectDir, ".agents/skills", "seo");
    const link = join(projectDir, ".claude/skills/seo");
    const [{ id }] = library();

    setSkillAgent(id, ".claude", true, opts);
    setSkillAgent(id, ".claude", true, opts);
    ok(lstatSync(link).isSymbolicLink());
    ok(existsSync(join(link, "SKILL.md")));
    equal(library().length, 1);

    setSkillAgent(id, ".claude", false, opts);
    equal(lstatSync(link, { throwIfNoEntry: false }), undefined);
    ok(existsSync(join(dir, "SKILL.md")));
  });

  it("can link a skill to an agent known only from a different project skill", () => {
    const { projectDir, opts, library } = setup();
    const skill = writeSkill(projectDir, ".agents/skills", "seo");
    const other = writeSkill(projectDir, ".custom/skills", "other");
    const id = skillIdForPath(skill);
    setSkillAgent(id, ".custom", true, opts);
    equal(library().find((s) => s.id === id)?.placements.length, 2);
    setSkillAgent(id, ".custom", false, opts);
    ok(existsSync(other));
    ok(!existsSync(join(projectDir, ".custom/skills/seo")));
    deepStrictEqual(uninstallSkills([], opts), { removed: [], errors: [] });
  });

  it("never replaces or deletes real files when changing agents", () => {
    const { projectDir, homeDir, opts, library } = setup();
    writeSkill(projectDir, ".agents/skills", "seo");
    const copy = writeSkill(projectDir, ".claude/skills", "seo", "Another copy");
    const [{ id }] = library();
    setSkillAgent(id, ".claude", true, opts);
    ok(!lstatSync(copy).isSymbolicLink());
    throws(() => setSkillAgent(id, ".claude", false, opts), /own files/);
    throws(() => setSkillAgent(id, ".agents", false, opts), /own files/);
    throws(() => setSkillAgent(id, "../outside", true, opts), /Unknown agent/);
    ok(existsSync(join(copy, "SKILL.md")));

    symlinkSync(homeDir, join(projectDir, ".junie"));
    mkdirSync(join(homeDir, ".junie"));
    throws(() => setSkillAgent(id, ".junie", true, opts), /Unsafe/);
  });

  it("protects a different same-name agent link when disabling or removing a skill", () => {
    const { projectDir, opts, library } = setup();
    const original = writeSkill(projectDir, ".agents/skills", "seo");
    const other = writeSkill(projectDir, "other", "seo", "Keep this");
    const pin = { sourceType: "autoskills-registry", computedHash: inspectBundle(original)!.hash };
    writeJson(projectDir, "skills-lock.json", { version: 1, skills: { seo: pin } });
    const link = join(projectDir, ".claude/skills/seo");
    mkdirSync(join(projectDir, ".claude/skills"), { recursive: true });
    symlinkSync(other, link, "junction");
    const [{ id }] = library();
    throws(() => setSkillAgent(id, ".claude", false, opts), /protected/);
    match(uninstallSkills([id], opts).errors[0].error, /protected/);
    ok(existsSync(original));
    deepStrictEqual(removeInstalledSkills([id], opts), { removed: [id], errors: [] });
    ok(!existsSync(original));
    equal(realpathSync.native(link), realpathSync.native(other));
  });

  it("can turn off a link to the real source of a linked skill", () => {
    const { projectDir, opts, library } = setup();
    const source = writeSkill(projectDir, "other", "seo");
    mkdirSync(join(projectDir, ".agents/skills"), { recursive: true });
    const original = join(projectDir, ".agents/skills/seo");
    symlinkSync(source, original, "junction");
    const [{ id }] = library();
    setSkillAgent(id, ".claude", true, opts);
    setSkillAgent(id, ".claude", false, opts);
    ok(!existsSync(join(projectDir, ".claude/skills/seo")));
    ok(existsSync(original));
    ok(existsSync(source));
  });

  it("offers known agents only in the scopes where they read skills", () => {
    const { projectDir, homeDir, opts } = setup();
    mkdirSync(join(projectDir, ".github"));
    writeSkill(projectDir, ".opencode/skills", "seo");
    const targets = agentTargets(scanInstalledSkills(opts).skills, opts);
    deepStrictEqual(
      targets.map((a) => [a.drawer, a.scopes.length]),
      [
        [".agents", 2],
        [".claude", 2],
        [".opencode", 1],
      ],
    );
    ok(existsSync(homeDir));
  });

  it("uninstalls the original and every link and copy, but not plugin skills", () => {
    const { homeDir, opts, library } = setup();
    writeSkill(homeDir, ".claude/skills/synced/account", "docs");
    equal(library()[0].plugin, "claude.ai");
    writeSkill(homeDir, ".agents/skills", "seo");
    writeSkill(homeDir, ".cursor/skills", "seo", "Another copy");
    writeSkill(homeDir, ".cursor/plugins/demo/skills", "plugin-skill");
    const seo = library().find((s) => s.name === "seo")!;
    setSkillAgent(seo.id, ".claude", true, opts);
    const plugin = library().find((s) => s.plugin === "demo")!;

    const result = uninstallSkills([seo.id, plugin.id], opts);
    deepStrictEqual(result.removed, [seo.id]);
    equal(result.errors[0].id, plugin.id);
    deepStrictEqual(
      library().map((s) => s.name),
      ["docs", "plugin-skill"],
    );
  });

  it("keeps the links of a skill whose local edits are protected", () => {
    const { projectDir, opts, library } = setup();
    writeSkill(projectDir, ".agents/skills", "seo");
    writeJson(projectDir, "skills-lock.json", {
      version: 1,
      skills: { seo: { sourceType: "autoskills-registry", computedHash: "old" } },
    });
    const [{ id }] = library();
    setSkillAgent(id, ".claude", true, opts);
    match(uninstallSkills([id], opts).errors[0].error, /Local changes/);
    equal(library()[0].placements.length, 2);
  });

  it("checks all agent copies before uninstalling a managed skill", () => {
    const { projectDir, opts, library } = setup();
    const original = writeSkill(projectDir, ".agents/skills", "seo");
    const copy = writeSkill(projectDir, ".cursor/skills", "seo", "Local edit");
    const pin = { sourceType: "autoskills-registry", computedHash: inspectBundle(original)!.hash };
    const lock = { version: 1, skills: { seo: pin } };
    writeJson(projectDir, "skills-lock.json", lock);
    const [{ id }] = library();
    setSkillAgent(id, ".claude", true, opts);
    match(uninstallSkills([id], opts).errors[0].error, /Local changes/);
    deepStrictEqual(JSON.parse(readFileSync(join(projectDir, "skills-lock.json"), "utf8")), lock);
    equal(library()[0].placements.length, 3);
    ok(existsSync(original));
    match(readFileSync(join(copy, "SKILL.md"), "utf8"), /Local edit/);
    writeFile(copy, "SKILL.md", readFileSync(join(original, "SKILL.md"), "utf8"));
    deepStrictEqual(uninstallSkills([id], opts), { removed: [id], errors: [] });
    equal(library().length, 0);
  });
});
