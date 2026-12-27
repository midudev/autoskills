import { createHash, hash } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  renameSync,
  writeFileSync,
  rmSync,
  type Stats,
} from "node:fs";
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
  version: 1 | 2;
  skills: Record<string, LockedSkill>;
}

const MAX_LOCK_BYTES = 8 * 1024 * 1024;
export const HASH = /^[a-f0-9]{64}$/;

function validPin(value: unknown): value is string {
  return typeof value === "string" && HASH.test(value);
}

function validRecord(record: unknown, version: 1 | 2) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return false;
  const { sourceType, source, computedHash, bundleHash, previousHash } =
    record as Partial<LockedSkill>;
  // External tools own their metadata. Legacy v1 records can lack a pin.
  if (sourceType !== "autoskills-registry") return true;
  if (source !== undefined && (typeof source !== "string" || !source)) return false;
  if (previousHash !== undefined && !validPin(previousHash)) return false;
  if (version === 1)
    return computedHash === undefined || (typeof computedHash === "string" && !!computedHash);
  return !!source && validPin(computedHash) && (bundleHash === undefined || validPin(bundleHash));
}

export function readLock(dir: string): Lock | null {
  const path = join(dir, "skills-lock.json");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error("Expected a regular skills-lock.json");
  const lock = JSON.parse(readRegularFile(path, MAX_LOCK_BYTES).toString("utf8"));
  if (
    (lock?.version !== 1 && lock?.version !== 2) ||
    !lock.skills ||
    typeof lock.skills !== "object" ||
    Array.isArray(lock.skills)
  ) {
    throw new Error("Invalid skills-lock.json");
  }
  for (const name of Object.keys(lock.skills)) {
    if (
      !/^[\w.-]+$/.test(name) ||
      name === "." ||
      name === ".." ||
      !validRecord(lock.skills[name], lock.version)
    )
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

// Claim a single, exclusive temporary file before the last read. A second
// AutoSkills writer cannot silently replace a sibling's changes. Never remove
// a temporary file we didn't create, even if a stale one blocks the update.
export function updateLock(dir: string, edit: (lock: Lock) => void) {
  const path = join(dir, "skills-lock.json");
  const temp = path + ".autoskills.tmp";
  const before = lstatSync(path, { throwIfNoEntry: false });
  if (before && !before.isFile()) throw new Error("Expected a regular skills-lock.json");
  let fd: number;
  try {
    fd = openSync(temp, "wx", before ? before.mode & 0o777 : 0o644);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("Lock update already in progress or interrupted. Check " + temp, {
        cause: error,
      });
    throw error;
  }
  let own: Stats | undefined;
  let published = false;
  try {
    try {
      own = fstatSync(fd);
      const lock: Lock = readLock(dir) ?? { version: 1, skills: {} };
      edit(lock);
      lock.skills = Object.fromEntries(
        Object.keys(lock.skills)
          .sort()
          .map((name) => [name, lock.skills[name]]),
      );
      const data = JSON.stringify(lock, null, 2) + "\n";
      if (Buffer.byteLength(data) > MAX_LOCK_BYTES) throw new Error("skills-lock.json too large");
      writeFileSync(fd, data);
    } finally {
      closeSync(fd);
    }
    const after = lstatSync(path, { throwIfNoEntry: false });
    const staged = lstatSync(temp);
    if (
      after?.dev !== before?.dev ||
      after?.ino !== before?.ino ||
      after?.ctimeMs !== before?.ctimeMs ||
      after?.size !== before?.size ||
      staged.dev !== own.dev ||
      staged.ino !== own.ino ||
      staged.nlink !== 1
    )
      throw new Error("skills-lock.json changed during update");
    renameSync(temp, path);
    published = true;
  } finally {
    if (!published && own) {
      const current = lstatSync(temp, { throwIfNoEntry: false });
      if (current?.dev === own.dev && current.ino === own.ino) rmSync(temp, { force: true });
    }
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
  return hash("sha256", data, "hex");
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

/** Digests actually read in one command, keyed by the full local directory. */
export type BundleChecks = Map<string, { hash: string; portableHash?: string }>;

export function inspectBundle(
  dir: string,
  includePortableHash = false,
  onInstructions?: (body: string, byteLength: number) => void,
) {
  const files: Record<string, string> = Object.create(null);
  const paths: { file: string; path: Buffer }[] = [];
  const portable = includePortableHash ? createHash("sha256") : undefined;
  let bytesLeft = MAX_BUNDLE_BYTES;
  let entriesLeft = MAX_BUNDLE_FILES;
  function read(file: string) {
    const data = readRegularFile(join(dir, file), Math.min(MAX_FILE_BYTES, bytesLeft));
    bytesLeft -= data.length;
    if (file === "SKILL.md" && onInstructions) onInstructions(data.toString("utf8"), data.length);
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
