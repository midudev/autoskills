import { describe, it } from "node:test";
import { deepStrictEqual, match, ok, strictEqual, throws } from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { readLock, updateLock } from "../integrity.ts";
import { backUp, ProjectEdits } from "../project-edits.ts";
import { useTmpDir, writeFile, writeJson } from "./helpers.ts";

describe("project edits", () => {
  const tmp = useTmpDir();
  const pin = {
    source: "owner/repo",
    sourceType: "autoskills-registry",
    computedHash: "1".repeat(64),
  };

  it("only discards its own staging directory on failure or cancellation", () => {
    const batch = new ProjectEdits(tmp.path);
    const skills = join(tmp.path, ".agents/skills");
    const apply = () => pin;
    throws(
      () =>
        batch.stage("first", apply, (temp) => {
          writeFile(temp, "new/SKILL.md");
          throw new Error("cancelled");
        }),
      /cancelled/,
    );
    deepStrictEqual(readdirSync(skills), []);

    let staging = "";
    batch.stage("second", apply, (temp) => {
      staging = temp;
      writeFile(temp, "new/SKILL.md", "staged");
    });
    renameSync(staging, staging + ".saved");
    writeFile(staging, "keep.md", "different directory");
    const errors = new Map<string, string>();
    batch.discard(errors);
    match(errors.get("second")!, /Staging directory changed/);
    strictEqual(readFileSync(join(staging, "keep.md"), "utf8"), "different directory");
    strictEqual(readFileSync(join(staging + ".saved", "new/SKILL.md"), "utf8"), "staged");
    strictEqual(readLock(tmp.path), null);
  });

  it("discards interrupted staging without publishing or touching another operation", () => {
    const batch = new ProjectEdits(tmp.path);
    const skills = join(tmp.path, ".agents/skills");
    writeFile(skills, ".autoskills-another/new/SKILL.md", "leave alone");
    writeFile(skills, "first/SKILL.md", "original");
    const lock = { version: 1, skills: { first: pin } };
    writeJson(tmp.path, "skills-lock.json", lock);
    for (const name of ["first", "second"])
      batch.stage(
        name,
        () => pin,
        (temp) => writeFile(temp, "new/SKILL.md", "new"),
      );
    batch.discard();
    strictEqual(batch.commit().size, 0);
    deepStrictEqual(readdirSync(skills).sort(), [".autoskills-another", "first"]);
    strictEqual(readFileSync(join(skills, "first/SKILL.md"), "utf8"), "original");
    deepStrictEqual(readLock(tmp.path), lock);
  });

  it("preserves unrelated lock entries added during publication", () => {
    const batch = new ProjectEdits(tmp.path);
    batch.stage("first", () => {
      writeJson(tmp.path, "skills-lock.json", { version: 1, skills: { another: pin } });
      return pin;
    });
    batch.stage("second", () => pin);
    strictEqual(batch.commit().size, 0);
    deepStrictEqual(readLock(tmp.path)?.skills, { another: pin, first: pin, second: pin });
    deepStrictEqual(readdirSync(join(tmp.path, ".agents/skills")), []);
  });

  it("never overwrites a new file to restore a backup", () => {
    const path = join(tmp.path, ".agents/skills/first");
    writeFile(path, "SKILL.md", "original");
    const lock = { version: 1, skills: { first: pin } };
    writeJson(tmp.path, "skills-lock.json", lock);
    const batch = new ProjectEdits(tmp.path);
    let backup = "";
    batch.stage("first", (temp, undo) => {
      backup = join(temp, "original");
      backUp(path, backup, undo);
      writeFile(path, "SKILL.md", "new");
      writeJson(tmp.path, "skills-lock.json", { version: 2, skills: {} });
      return null;
    });
    const error = batch.commit().get("first");
    ok(error?.includes(backup));
    match(error, /Recovery failed/);
    strictEqual(readFileSync(join(backup, "SKILL.md"), "utf8"), "original");
    strictEqual(readFileSync(join(path, "SKILL.md"), "utf8"), "new");
    strictEqual(readLock(tmp.path)?.version, 2);
    ok(!existsSync(join(tmp.path, "skills-lock.json.autoskills.tmp")));
  });

  it("detects an external lock replacement during the final write", () => {
    const added = { version: 2, skills: { another: pin } };
    throws(
      () =>
        updateLock(tmp.path, (lock) => {
          lock.skills.first = pin;
          writeJson(tmp.path, "skills-lock.json", added);
        }),
      /changed during update/,
    );
    deepStrictEqual(readLock(tmp.path), added);
    ok(!existsSync(join(tmp.path, "skills-lock.json.autoskills.tmp")));
  });

  it("does not publish or clean a temporary file swapped by another writer", () => {
    const temp = join(tmp.path, "skills-lock.json.autoskills.tmp");
    const lock = { version: 1, skills: {} };
    writeJson(tmp.path, "skills-lock.json", lock);
    throws(
      () =>
        updateLock(tmp.path, (current) => {
          current.skills.first = pin;
          renameSync(temp, temp + ".old");
          writeFile(tmp.path, "skills-lock.json.autoskills.tmp", "other writer");
        }),
      /changed during update/,
    );
    deepStrictEqual(readLock(tmp.path), lock);
    strictEqual(readFileSync(temp, "utf8"), "other writer");
    throws(() => updateLock(tmp.path, () => {}), /already in progress or interrupted/);
    strictEqual(readFileSync(temp, "utf8"), "other writer");
  });

  it("discards a failed edit without losing other successful changes", () => {
    const batch = new ProjectEdits(tmp.path);
    const undone: string[] = [];
    batch.stage("first", (_, undo) => {
      undo.push(() => undone.push("first"));
      undo.push(() => undone.push("second"));
      throw new Error("failed to publish first");
    });
    batch.stage("second", () => pin);
    const errors = batch.commit();
    strictEqual(errors.size, 1);
    strictEqual(errors.get("first"), "failed to publish first");
    deepStrictEqual(undone, ["second", "first"]);
    deepStrictEqual(readLock(tmp.path)?.skills, { second: pin });
    deepStrictEqual(readdirSync(join(tmp.path, ".agents/skills")), []);
  });
});
