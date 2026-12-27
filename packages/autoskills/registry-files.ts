import { lstatSync } from "node:fs";
import { join } from "node:path";
import { readRegularFile } from "./files.ts";
import { digest, MAX_BUNDLE_BYTES, MAX_BUNDLE_FILES, MAX_FILE_BYTES } from "./integrity.ts";
import type { RegistryEntry } from "./installer.ts";

export const HASH = /^[a-f0-9]{64}$/;
const device = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const sourcePath = /^[\w-][\w.-]*\/[\w-][\w.-]*$/;

export function assertSkillName(name: string) {
  if (
    !/^[\w-][\w.-]*$/.test(name) ||
    name.endsWith(".") ||
    device.test(name) ||
    name === "__proto__"
  )
    throw new Error("Invalid registry skill name");
}

export function registryPath(input: string): string {
  if (typeof input !== "string" || input.length > 4096) throw new Error("Invalid registry path");
  const file = input.replaceAll("\\", "/");
  const parts = file.split("/");
  if (
    parts.length > 65 ||
    parts.some(
      (part) =>
        !part ||
        part.startsWith(".") ||
        /[. ]$|[<>:"|?*\p{Cc}\p{Bidi_Control}]/u.test(part) ||
        device.test(part),
    )
  )
    throw new Error("Invalid registry path");
  if (/\.zip$/i.test(file))
    throw new Error("refusing to download disallowed skill archive: " + file);
  return file;
}

/** Validate catalog metadata before using it in a report or addressing a skill. */
export function checkEntry(name: string, entry: RegistryEntry) {
  assertSkillName(name);
  if (
    !entry ||
    typeof entry.source !== "string" ||
    !sourcePath.test(entry.source) ||
    entry.skillPath !== entry.source + "/" + name ||
    !Array.isArray(entry.files) ||
    !entry.files.length ||
    entry.files.length > MAX_BUNDLE_FILES ||
    typeof entry.bundleHash !== "string" ||
    !HASH.test(entry.bundleHash)
  ) {
    throw new Error("Invalid registry entry for " + name);
  }
}

/** Validate every file before addressing the filesystem or network. */
export function manifestFiles(name: string, entry: RegistryEntry) {
  checkEntry(name, entry);
  return checkedPaths(entry.files, entry.sha256);
}

export function checkedPaths(paths: string[], sha256: Record<string, string>) {
  const files = new Map<string, string>();
  const normalized = validatePaths(paths);
  for (const [i, file] of normalized.entries()) {
    const hash = sha256?.[paths[i]] ?? sha256?.[file];
    if (typeof hash !== "string" || !HASH.test(hash))
      throw new Error("no recorded hash for " + file);
    files.set(file, hash);
  }
  return files;
}

export function validatePaths(paths: string[]) {
  if (!paths.length || paths.length > MAX_BUNDLE_FILES) throw new Error("Invalid file count");
  const names = new Set<string>();
  const directories = new Set<string>();
  return paths.map((raw) => {
    const file = registryPath(raw);
    const key = file.normalize("NFC").toLowerCase();
    if (names.has(key) || directories.has(key)) throw new Error("Duplicate registry path: " + file);
    names.add(key);
    for (let i = key.indexOf("/"); i >= 0; i = key.indexOf("/", i + 1)) {
      const parent = key.slice(0, i);
      if (names.has(parent)) throw new Error("Conflicting registry path: " + file);
      directories.add(parent);
    }
    if (names.size + directories.size > MAX_BUNDLE_FILES)
      throw new Error("Too many registry entries");
    return file;
  });
}

export function verifyBundleHash(files: ReadonlyMap<string, string>, expected: string) {
  const actual = digest(
    Array.from(files, ([file, sha]) => file + ":" + sha)
      .sort()
      .join("\n"),
  );
  if (actual !== expected) throw new Error("bundle hash mismatch");
}

// Verify only declared files. Maintainer checkouts can contain extra files,
// which must never be copied into an installation or a published bundle.
export function readRegistryFiles(
  dir: string,
  files: ReadonlyMap<string, string>,
  visit?: (data: Buffer, file: string) => void,
) {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
    throw new Error("missing directory " + dir);
  let bytesLeft = MAX_BUNDLE_BYTES;
  const checked = new Set<string>();
  for (const [file, hash] of files) {
    for (let i = file.indexOf("/"); i >= 0; i = file.indexOf("/", i + 1)) {
      const parent = file.slice(0, i);
      if (!checked.has(parent)) {
        if (!lstatSync(join(dir, parent), { throwIfNoEntry: false })?.isDirectory())
          throw new Error("missing or unsafe directory " + parent);
        checked.add(parent);
      }
    }
    const path = join(dir, file);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
      throw new Error("missing file " + file);
    const data = readRegularFile(path, Math.min(MAX_FILE_BYTES, bytesLeft));
    if (digest(data) !== hash) throw new Error("hash mismatch for " + file);
    bytesLeft -= data.length;
    visit?.(data, file);
  }
}
