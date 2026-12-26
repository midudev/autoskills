import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, renameSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";

export interface LockedSkill {
  source: string;
  sourceType: string;
  computedHash: string;
  previousHash?: string;
}
export interface Lock {
  version: number;
  skills: Record<string, LockedSkill>;
}

export function readLock(dir: string): Lock | null {
  const path = join(dir, "skills-lock.json");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error("Expected a regular skills-lock.json");
  const lock = JSON.parse(readFileSync(path, "utf8"));
  // v2 is the format written by the open skills CLI; the lock shape is otherwise the same.
  if (
    (lock?.version !== 1 && lock?.version !== 2) ||
    !lock.skills ||
    typeof lock.skills !== "object" ||
    Array.isArray(lock.skills) ||
    Object.entries(lock.skills).some(
      ([name, value]) =>
        !/^[\w.-]+$/.test(name) ||
        name === "." ||
        name === ".." ||
        !value ||
        typeof value !== "object",
    )
  ) {
    throw new Error("Invalid skills-lock.json");
  }
  return lock;
}

export function saveLock(dir: string, lock: Lock) {
  const path = join(dir, "skills-lock.json");
  const temp = path + "." + randomUUID();
  lock.skills = Object.fromEntries(
    Object.keys(lock.skills)
      .sort()
      .map((k) => [k, lock.skills[k]]),
  );
  try {
    writeFileSync(temp, JSON.stringify(lock, null, 2) + "\n", { flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function checkDrawer(dir: string, drawer: string) {
  for (const path of [join(dir, drawer), join(dir, drawer, "skills")]) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error("Unsafe skills directory: " + path);
  }
}

export function digest(data: Buffer | string) {
  return createHash("sha256").update(data).digest("hex");
}

// Hash the entire tree. Extra files and links must never be overwritten by an update.
export function inspectBundle(dir: string) {
  const files: Record<string, string> = Object.create(null);
  function visit(base: string) {
    for (const entry of readdirSync(join(dir, base), { withFileTypes: true })) {
      const file = base ? base + "/" + entry.name : entry.name;
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) files[file] = digest(readFileSync(join(dir, file)));
      else throw new Error("Unexpected link or special file in " + dir);
    }
  }
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isDirectory()) throw new Error("Expected a skill directory: " + dir);
  visit("");
  return {
    files,
    hash: digest(
      Object.entries(files)
        .map(([file, sha]) => file + ":" + sha)
        .sort()
        .join("\n"),
    ),
  };
}
