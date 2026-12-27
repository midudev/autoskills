import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeBundle } from "../cache.ts";
import { manifestFiles, readRegistryFiles, verifyBundleHash } from "../registry-files.ts";

// Keep reviewed files out of the live registry until every review finishes.
// The manifest is the last file published. Keep backups if rollback fails.
export function prepareRegistry(root) {
  mkdirSync(root, { recursive: true });
  if (!lstatSync(root).isDirectory()) throw new Error("Unsafe registry directory");
  const tmp = mkdtempSync(join(root, ".autoskills-sync-"));
  const staged = new Set();
  let keepBackup = false;
  return {
    stage(name, entry, contents) {
      const files = manifestFiles(name, entry);
      verifyBundleHash(files, entry.bundleHash);
      if (contents.size !== files.size || [...files.keys()].some((path) => !contents.has(path)))
        throw new Error("Unexpected registry contents for " + name);
      const dir = join(tmp, "new-" + name);
      mkdirSync(dir);
      writeBundle(dir, contents);
      readRegistryFiles(dir, files);
      staged.add(name);
    },
    commit(manifest) {
      const index = join(tmp, "index.json");
      writeFileSync(index, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
      const undo = [];
      try {
        for (const name of staged) {
          const dest = join(root, name);
          const prev = join(tmp, "old-" + name);
          const stat = lstatSync(dest, { throwIfNoEntry: false });
          if (stat) {
            if (!stat.isDirectory()) throw new Error("Unsafe registry skill: " + name);
            renameSync(dest, prev);
            undo.push(() => renameSync(prev, dest));
          }
          const next = join(tmp, "new-" + name);
          renameSync(next, dest);
          undo.push(() => renameSync(dest, next));
        }
        renameSync(index, join(root, "index.json"));
      } catch (error) {
        keepBackup = true;
        for (const revert of undo.reverse()) revert();
        keepBackup = false;
        throw error;
      }
    },
    close() {
      if (!keepBackup) rmSync(tmp, { recursive: true, force: true });
    },
  };
}
