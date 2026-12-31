import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { isInside, readRegularFile } from "./files.ts";
import { HASH, inspectBundle } from "./integrity.ts";
import { assertSkillName, checkedPaths, verifyBundleHash } from "./registry-files.ts";
import { MAX_PACK_BYTES, unpackBundle } from "./bundles.ts";

export function getAutoskillsCacheDir() {
  return resolve(
    process.env.AUTOSKILLS_CACHE_DIR || join(homedir(), ".cache", "autoskills", "skills-registry"),
  );
}

export function checkCacheDirectory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error("Unsafe cache directory: " + path);
  return !!stat;
}

export function clearAutoskillsCache() {
  const cacheDir = getAutoskillsCacheDir();
  if (!checkCacheDirectory(cacheDir)) return { cacheDir, removed: false };
  const root = realpathSync.native(cacheDir);
  if (
    [process.cwd(), homedir()].some((path) => {
      const target = realpathSync.native(path);
      return root === target || isInside(root, target);
    })
  )
    throw new Error("Unsafe cache directory: " + cacheDir);

  // An override might point at a directory the CLI does not own. Never
  // recursively remove the configured directory or unrelated files in it.
  const entries = readdirSync(cacheDir, { withFileTypes: true });
  if (!entries.length && process.env.AUTOSKILLS_CACHE_DIR) return { cacheDir, removed: false };
  for (const entry of entries) {
    if (entry.isDirectory() && HASH.test(entry.name)) {
      const dir = join(cacheDir, entry.name);
      const children = readdirSync(dir, { withFileTypes: true });
      if (
        children.every((child) =>
          child.isFile()
            ? child.name.startsWith(".pack-v1-")
            : child.isDirectory() &&
              !child.name.startsWith(".") &&
              (lstatSync(join(dir, child.name, "SKILL.md"), { throwIfNoEntry: false })?.isFile() ||
                inspectBundle(join(dir, child.name))?.hash === entry.name),
        )
      )
        continue;
    }
    if (entry.isFile() && /^cli-check-\d+\.\d+\.\d+$/.test(entry.name)) continue;
    throw new Error("Refusing to clear unrelated files in " + cacheDir);
  }
  for (const entry of entries)
    rmSync(join(cacheDir, entry.name), { recursive: entry.isDirectory() });
  rmdirSync(cacheDir);
  return { cacheDir, removed: true };
}

export function cachedBundle(name: string, hash: string) {
  assertSkillName(name);
  if (typeof hash !== "string" || !HASH.test(hash)) throw new Error("Invalid locked bundle hash");
  const root = getAutoskillsCacheDir();
  const dir = join(root, hash);
  const dest = join(dir, name);
  if (checkCacheDirectory(root) && checkCacheDirectory(dir)) checkCacheDirectory(dest);
  return dest;
}

// Keep the verified index alongside the compressed bytes so older pins are
// usable offline after the installed CLI's manifest changes. Neither the cache
// nor its index is trusted. The lock or registry supplies the expected hash.
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
function packPath(name: string, hash: string) {
  return join(dirname(cachedBundle(name, hash)), ".pack-v1-" + name);
}

export function readCachedPack(name: string, hash: string) {
  const path = packPath(name, hash);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return null;
  try {
    const data = readRegularFile(path, MAX_INDEX_BYTES + MAX_PACK_BYTES + 4);
    const boundary = 4 + data.readUInt32BE();
    if (boundary > MAX_INDEX_BYTES + 4 || boundary >= data.length) return null;
    const index = JSON.parse(data.toString("utf8", 4, boundary));
    const files = checkedPaths(Object.keys(index), index);
    verifyBundleHash(files, hash);
    return unpackBundle(data.subarray(boundary), files);
  } catch {
    return null;
  }
}

export function savePack(
  name: string,
  hash: string,
  files: ReadonlyMap<string, string>,
  packed: Buffer,
) {
  const path = packPath(name, hash);
  const index = Buffer.from(JSON.stringify(Object.fromEntries(files)));
  if (index.length > MAX_INDEX_BYTES) throw new Error("Cache index too large");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(index.length);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + "." + randomUUID();
  try {
    writeFileSync(temp, Buffer.concat([header, index, packed]), { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Publish only complete bundles. A failed transfer leaves the prior cache alone. */
export function cacheBundle(name: string, hash: string, populate: (stage: string) => void) {
  const dest = cachedBundle(name, hash);
  const root = dirname(dest);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const temp = mkdtempSync(join(root, ".autoskills-"));
  const stage = join(temp, "new");
  const previous = join(temp, "previous");
  let keepBackup = false;
  try {
    mkdirSync(stage);
    populate(stage);
    if (cachedBundle(name, hash) !== dest || !checkCacheDirectory(temp))
      throw new Error("Cache changed during installation");
    if (inspectBundle(stage)?.hash !== hash) throw new Error("Could not verify cached bundle");
    const replace = checkCacheDirectory(dest);
    if (replace) renameSync(dest, previous);
    try {
      renameSync(stage, dest);
    } catch (error) {
      if (replace) {
        keepBackup = true;
        renameSync(previous, dest);
        keepBackup = false;
      }
      throw error;
    }
    return dest;
  } finally {
    if (
      !keepBackup &&
      checkCacheDirectory(dirname(root)) &&
      checkCacheDirectory(root) &&
      checkCacheDirectory(temp)
    )
      rmSync(temp, { recursive: true, force: true });
  }
}

export function writeBundle(stage: string, contents: ReadonlyMap<string, Buffer>) {
  const directories = new Set<string>();
  for (const [file, data] of contents) {
    const path = join(stage, file);
    const dir = dirname(path);
    if (!directories.has(dir)) {
      mkdirSync(dir, { recursive: true });
      directories.add(dir);
    }
    writeFileSync(path, data, { flag: "wx" });
  }
}
