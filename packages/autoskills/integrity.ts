import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readdirSync, renameSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readRegularFile } from "./files.ts";

export interface LockedSkill {
  source: string;
  sourceType: string;
  computedHash: string;
  bundleHash?: string;
  commit?: string;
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
  const lock = JSON.parse(readRegularFile(path, 8 * 1024 * 1024).toString("utf8"));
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
        typeof value !== "object" ||
        Array.isArray(value),
    )
  ) {
    throw new Error("Invalid skills-lock.json");
  }
  return lock;
}

// In v1 AutoSkills stored its exact registry pin in computedHash. In v2 that
// field belongs to the skills CLI, whose portable hash normalizes text files.
export function lockedBundleHash(lock: Lock | null, name: string) {
  const record = lock?.skills[name];
  if (lock?.version === 2 && record?.sourceType === "autoskills-registry") {
    return record.bundleHash ?? record.computedHash;
  }
  return record?.computedHash;
}

export function saveLock(dir: string, lock: Lock) {
  const path = join(dir, "skills-lock.json");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error("Expected a regular skills-lock.json");
  const temp = path + "." + randomUUID();
  lock.skills = Object.fromEntries(
    Object.keys(lock.skills)
      .sort()
      .map((k) => [k, lock.skills[k]]),
  );
  try {
    writeFileSync(temp, JSON.stringify(lock, null, 2) + "\n", {
      flag: "wx",
      mode: stat ? stat.mode & 0o777 : 0o644,
    });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function checkDrawer(dir: string, drawer: string) {
  for (const path of [join(dir, drawer), join(dir, drawer, "skills")]) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isDirectory()) throw new Error("Unsafe skills directory: " + path);
  }
  return true;
}

export function digest(data: Buffer | string) {
  return createHash("sha256").update(data).digest("hex");
}

// https://github.com/vercel-labs/skills#lock-file-content-hash
function portableBytes(content: Buffer) {
  if (content.includes(0) || !content.includes("\r\n")) return content;
  return Buffer.from(content.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
}

const excludedFromPortableHash =
  /(^|\/)(metadata\.json(\/|$)|\.git\/|__pycache__\/|__pypackages__\/)/;

// Hash the entire tree. Extra files and links must never be overwritten by an update.
export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_BUNDLE_BYTES = 128 * 1024 * 1024;
export const MAX_BUNDLE_FILES = 10000;

export function inspectBundle(
  dir: string,
  includePortableHash = false,
  onInstructions?: (body: string) => void,
) {
  const files: Record<string, string> = Object.create(null);
  const paths: { file: string; path: Buffer }[] = [];
  const portable = includePortableHash ? createHash("sha256") : undefined;
  let bytesLeft = MAX_BUNDLE_BYTES;
  let entriesLeft = MAX_BUNDLE_FILES;
  function read(file: string) {
    const data = readRegularFile(join(dir, file), Math.min(MAX_FILE_BYTES, bytesLeft));
    bytesLeft -= data.length;
    if (file === "SKILL.md" && onInstructions) onInstructions(data.toString("utf8"));
    return data;
  }
  function visit(base: string, depth: number) {
    if (depth > 64) throw new Error("Too many nested directories in " + dir);
    for (const entry of readdirSync(join(dir, base), { withFileTypes: true })) {
      if (--entriesLeft < 0) throw new Error("Too many entries in " + dir);
      const file = base ? base + "/" + entry.name : entry.name;
      if (entry.isDirectory()) visit(file, depth + 1);
      else if (entry.isFile()) {
        if (portable && !excludedFromPortableHash.test(file))
          paths.push({ file, path: Buffer.from(file.replaceAll("\\", "/")) });
        else files[file] = digest(read(file));
      } else throw new Error("Unexpected link or special file in " + dir);
    }
  }
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isDirectory()) throw new Error("Expected a skill directory: " + dir);
  visit("", 0);
  // Sort paths before reading so both digests need only one file in memory at a time.
  if (portable) {
    paths.sort((a, b) => Buffer.compare(a.path, b.path));
    for (const { file, path } of paths) {
      const content = read(file);
      files[file] = digest(content);
      const bytes = portableBytes(content);
      portable.update(path).update("\0").update(String(bytes.length)).update("\0").update(bytes);
    }
  }
  return {
    files,
    portableHash: portable?.digest("hex"),
    hash: digest(
      Object.entries(files)
        .map(([file, sha]) => file + ":" + sha)
        .sort()
        .join("\n"),
    ),
  };
}
