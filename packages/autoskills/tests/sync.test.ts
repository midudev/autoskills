import { describe, it } from "node:test";
import { deepStrictEqual, ok, rejects, strictEqual, throws } from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { digest, MAX_FILE_BYTES } from "../integrity.ts";
import { gitFiles, readSelectedFiles, selectSkills } from "../scripts/sync-files.mjs";
import { prepareRegistry } from "../scripts/registry-update.mjs";
import { useTmpDir, writeFile } from "./helpers.ts";

describe("Maintainer registry sync", () => {
  const tmp = useTmpDir();

  it("uses regular blobs and the nearest directory without copying unrelated or hidden files", () => {
    const tree = gitFiles(
      [
        "100644 blob ab\tSKILL.md",
        "100644 blob ab\tnotes.txt",
        "100644 blob ab\tdeep/path/tool/SKILL.md",
        "100644 blob ab\ttool/SKILL.md",
        "100755 blob ab\ttool/scripts/check me.sh",
        "120000 blob ab\ttool/link",
        "160000 commit ab\ttool/submodule",
        "100644 blob ab\ttool/private.ZIP",
        "100644 blob ab\ttool/.config/settings",
      ].join("\0"),
    );
    const selected = selectSkills(tree, ["tool", "other"]);
    strictEqual(selected.get("tool").dir, "tool");
    deepStrictEqual(
      selected.get("tool").files.map((f: { rel: string }) => f.rel),
      ["SKILL.md", "scripts/check me.sh"],
    );
    deepStrictEqual(selected.get("other").files, [{ path: "SKILL.md", rel: "SKILL.md" }]);
  });

  it("keeps repository fixtures out of candidate discovery and includes root documentation", () => {
    const tree = [
      { path: "tests/tool/SKILL.md" },
      { path: "guides/tools/tool/SKILL.md" },
      { path: "guides/tools/tool/references/demo.md" },
    ];
    const selection = selectSkills(tree, ["tool"], false).get("tool");
    strictEqual(selection.dir, "guides/tools/tool");
    strictEqual(selection.files.length, 2);
    const root = selectSkills(
      [{ path: "SKILL.md" }, { path: "docs/guide.md" }],
      ["tool"],
      false,
    ).get("tool");
    strictEqual(root.files.length, 2);
  });

  it("validates all selected paths and declared sizes before reading any bytes", () => {
    const tool = { path: "tool/SKILL.md" };
    for (const path of [
      "tool/../outside",
      "tool//file",
      "tool/scripts\\test",
      "tool/tools:ads",
      "tool/aux.md",
      "tool/skill.md",
      "tool/SKILL.md/content",
    ]) {
      throws(() => selectSkills([tool, { path }], ["tool"]));
    }
    throws(() => selectSkills([tool], ["../tool"]));
    throws(() => selectSkills([{ ...tool, size: MAX_FILE_BYTES + 1 }], ["tool"]));
  });

  it("bounds upstream requests and keeps results in filename order", async () => {
    const files = Array.from({ length: 21 }, (_, i) => ({ rel: "file-" + i }));
    let active = 0,
      peak = 0;
    const read = async ({ rel }: { rel: string }) => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return Buffer.from(rel);
    };
    const result = await readSelectedFiles(files, read);
    ok(peak > 1 && peak <= 8);
    deepStrictEqual(
      result,
      files.map(({ rel }) => ({ rel, buf: Buffer.from(rel) })),
    );
    await rejects(readSelectedFiles([{ rel: "SKILL.md", size: 1 }], read), /size/);
  });

  function fixture(name: string) {
    const text = Buffer.from("new " + name);
    const hash = digest(text);
    return {
      entry: {
        source: "owner/repo",
        skillPath: "owner/repo/" + name,
        files: ["SKILL.md"],
        sha256: { "SKILL.md": hash },
        bundleHash: digest("SKILL.md:" + hash),
      },
      contents: new Map([["SKILL.md", text]]),
    };
  }

  it("rolls back earlier replacements if a later destination cannot be safely updated", () => {
    writeFile(tmp.path, "tool/SKILL.md", "original");
    writeFile(tmp.path, "other", "unrelated");
    writeFile(tmp.path, "index.json", "old index");
    const update = prepareRegistry(tmp.path);
    try {
      const skills = {};
      for (const name of ["tool", "other"]) {
        const { entry, contents } = fixture(name);
        update.stage(name, entry, contents);
        Object.assign(skills, { [name]: entry });
      }
      throws(() => update.commit({ skills }), /Unsafe/);
    } finally {
      update.close();
    }
    strictEqual(readFileSync(join(tmp.path, "tool/SKILL.md"), "utf8"), "original");
    strictEqual(readFileSync(join(tmp.path, "other"), "utf8"), "unrelated");
    strictEqual(readFileSync(join(tmp.path, "index.json"), "utf8"), "old index");
    deepStrictEqual(readdirSync(tmp.path).sort(), ["index.json", "other", "tool"]);
  });

  it("publishes only matching bytes and rejects extra files before staging", () => {
    const update = prepareRegistry(tmp.path);
    const { entry, contents } = fixture("tool");
    try {
      const extra = new Map(contents);
      extra.set("../other", Buffer.from("unrelated"));
      throws(() => update.stage("tool", entry, extra), /Unexpected/);
      update.stage("tool", entry, contents);
      ok(!existsSync(join(tmp.path, "tool")));
      update.commit({ skills: { tool: entry } });
    } finally {
      update.close();
    }
    deepStrictEqual(readdirSync(tmp.path).sort(), ["index.json", "tool"]);
    strictEqual(readFileSync(join(tmp.path, "tool/SKILL.md"), "utf8"), "new tool");
    const manifest = JSON.parse(readFileSync(join(tmp.path, "index.json"), "utf8"));
    deepStrictEqual(manifest.skills.tool, entry);
  });
});
