import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { checkDrawer, readLock, updateLock, type Lock, type LockedSkill } from "./integrity.ts";

type Undo = () => void;

/** Leave both copies intact if a different file appeared during rollback. */
export function backUp(path: string, backup: string, undo: Undo[]) {
  renameSync(path, backup);
  undo.push(() => {
    if (lstatSync(path, { throwIfNoEntry: false }))
      throw new Error("Skill changed. Original retained at " + backup);
    renameSync(backup, path);
  });
}
// A replacement pin, deletion (null), or no lock change (undefined).
type Apply = (temp: string, undo: Undo[]) => LockedSkill | null | undefined;

interface Edit {
  name: string;
  temp: string;
  dev: number;
  ino: number;
  apply: Apply;
  undo: Undo[];
  pin?: LockedSkill | null;
  keep?: boolean;
}

/**
 * Stage downloads privately, then publish the independent successes in one
 * synchronous pass. Backups survive until the single lock replacement succeeds.
 * Each operation owns its snapshot. A new command always reads a fresh lock.
 */
export class ProjectEdits {
  readonly dir: string;
  private initial?: Lock | null;
  private readonly edits = new Map<string, Edit>();

  constructor(dir: string) {
    this.dir = dir;
  }

  get lock() {
    if (this.initial === undefined) this.initial = readLock(this.dir);
    return this.initial;
  }

  stage(name: string, apply: Apply, prepare?: (temp: string) => void) {
    if (this.edits.has(name)) throw new Error("Duplicate skill: " + name);
    if (this.initial === undefined) this.initial = readLock(this.dir);
    const shared = join(this.dir, ".agents", "skills");
    if (!checkDrawer(this.dir, ".agents")) mkdirSync(shared, { recursive: true });
    const temp = mkdtempSync(join(shared, ".autoskills-"));
    const { dev, ino } = lstatSync(temp);
    const edit: Edit = { name, temp, dev, ino, apply, undo: [] };
    try {
      prepare?.(temp);
      this.edits.set(name, edit);
    } catch (error) {
      this.clean(edit);
      throw error;
    }
  }

  private check(edit: Edit) {
    checkDrawer(this.dir, ".agents");
    const stat = lstatSync(edit.temp);
    if (!stat.isDirectory() || stat.dev !== edit.dev || stat.ino !== edit.ino)
      throw new Error("Staging directory changed: " + edit.temp);
  }

  private clean(edit: Edit) {
    this.check(edit);
    rmSync(edit.temp, { recursive: true });
  }

  private checkPin(lock: Lock | null, name: string) {
    if (
      (lock?.version ?? 1) !== (this.lock?.version ?? 1) ||
      !isDeepStrictEqual(lock?.skills[name], this.lock?.skills[name])
    )
      throw new Error("Skill changed during installation or removal: " + name);
  }

  /** Discard unpublished stages. Recovery backups always stay on disk. */
  discard(errors = new Map<string, string>()) {
    for (const edit of this.edits.values()) {
      if (edit.keep) continue;
      try {
        this.clean(edit);
      } catch (error) {
        errors.set(
          edit.name,
          (errors.get(edit.name) ?? "Could not clean staging directory") +
            ": " +
            (error as Error).message,
        );
      }
    }
    this.edits.clear();
    this.initial = undefined;
  }

  commit() {
    const errors = new Map<string, string>();
    if (!this.edits.size) return errors;
    const rollback = (edit: Edit, error: unknown) => {
      let message = error instanceof Error ? error.message : String(error);
      try {
        this.check(edit);
        for (const undo of edit.undo.reverse()) undo();
      } catch (failure) {
        edit.keep = true;
        message += ". Recovery failed: " + (failure as Error).message + ". Backup: " + edit.temp;
      }
      errors.set(edit.name, message);
    };
    try {
      const current = readLock(this.dir);
      let changed = false;
      for (const edit of this.edits.values()) {
        try {
          this.checkPin(current, edit.name);
          this.check(edit);
          edit.pin = edit.apply(edit.temp, edit.undo);
          if (edit.pin !== undefined) changed = true;
        } catch (error) {
          rollback(edit, error);
        }
      }
      if (changed) {
        // Preserve unrelated changes made during verification, and refuse to
        // overwrite another writer's change to any pin we are publishing.
        updateLock(this.dir, (latest) => {
          for (const { name, pin } of this.edits.values()) {
            if (pin === undefined) continue;
            this.checkPin(latest, name);
            if (pin === null) delete latest.skills[name];
            else latest.skills[name] = pin;
          }
        });
      }
    } catch (error) {
      for (const edit of this.edits.values()) if (!errors.has(edit.name)) rollback(edit, error);
    } finally {
      this.discard(errors);
    }
    return errors;
  }
}
