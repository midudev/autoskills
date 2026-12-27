import { gunzipSync } from "node:zlib";
import { MAX_BUNDLE_BYTES, MAX_BUNDLE_FILES, MAX_FILE_BYTES } from "../integrity.ts";
import { assertSkillName, validatePaths } from "../registry-files.ts";

// Inspect regular files in memory. Upstream archive metadata must never
// create directories, links, device nodes or executable files on this host.
export async function archiveFiles(compressed) {
  const raw = gunzipSync(compressed, { maxOutputLength: 2 * MAX_BUNDLE_BYTES });
  const archive = new Bun.Archive(raw, { format: "tar" });
  const files = await archive.files();
  const tree = [];
  let prefix;
  for (const [path, file] of files) {
    const root = path.slice(0, path.indexOf("/") + 1);
    prefix ??= root;
    if (!prefix || root !== prefix) throw new Error("Unexpected archive root");
    tree.push({ path: path.slice(prefix.length), size: file.size, file });
  }
  return tree;
}

export function gitFiles(output) {
  // git ls-tree -rz emits NUL-separated paths, including spaces, verbatim.
  return output.split("\0").flatMap((line) => {
    const path = /^100(?:644|755) blob [a-f0-9]+\t([\s\S]+)$/.exec(line)?.[1];
    return path ? [{ path }] : [];
  });
}

function checkedSource(path) {
  if (
    typeof path !== "string" ||
    path.length > 4096 ||
    /[\\\p{Cc}]/u.test(path) ||
    path
      .split("/")
      .some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git")
  )
    throw new Error("Invalid upstream path");
  return path;
}

// Match the directory exclusions used when walking a downloaded repository.
const ignored = new Set([
  ".git",
  ".github",
  ".vscode",
  ".idea",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  "__pycache__",
  ".turbo",
  ".cache",
  ".next",
  ".nuxt",
  ".output",
  ".svelte-kit",
  "tests",
  "test",
  "__tests__",
  "fixtures",
  "examples",
  "example",
]);

// Select the nearest matching skill directory once, independently of how
// GitHub delivered the tree. Root-only mode never copies unrelated repo files.
export function selectSkills(tree, names, rootOnly = true) {
  const candidates = new Map();
  for (const { path } of tree) {
    if (!/(^|\/)SKILL\.md$/i.test(path)) continue;
    const parts = checkedSource(path).split("/");
    parts.pop();
    if (!rootOnly && (parts.length > 10 || parts.some((part) => ignored.has(part)))) continue;
    const dir = parts.join("/");
    const keys = [parts.at(-1)];
    if (parts.length > 1 && parts.at(-1) === "skills") keys.push(parts.at(-2));
    for (const key of keys) {
      if (!candidates.has(key) || dir.length < candidates.get(key).length) candidates.set(key, dir);
    }
  }
  const skills = new Map();
  for (const name of names) {
    assertSkillName(name);
    const dir = candidates.get(name) ?? candidates.get(undefined);
    if (dir === undefined) continue;
    const prefix = dir ? dir + "/" : "";
    const files = [];
    let remaining = MAX_BUNDLE_BYTES;
    for (const blob of tree) {
      if (!blob.path.startsWith(prefix) || (!dir && rootOnly && blob.path !== "SKILL.md")) continue;
      const rel = checkedSource(blob.path).slice(prefix.length);
      if (/\.zip$/i.test(rel) || rel.split("/").some((part) => part.startsWith("."))) continue;
      if (blob.size !== undefined) {
        remaining -= blob.size;
        if (
          !Number.isSafeInteger(blob.size) ||
          blob.size < 0 ||
          blob.size > MAX_FILE_BYTES ||
          remaining < 0
        )
          throw new Error("Upstream skill is too large: " + name);
      }
      if (files.length >= MAX_BUNDLE_FILES) throw new Error("Too many upstream files: " + name);
      files.push({ ...blob, rel });
    }
    validatePaths(files.map(({ rel }) => rel));
    files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    skills.set(name, { dir, files });
  }
  return skills;
}

export async function readSelectedFiles(files, read) {
  const pending = files.entries();
  const results = new Array(files.length);
  let remaining = MAX_BUNDLE_BYTES;
  const controller = new AbortController();
  async function worker() {
    for (const [i, file] of pending) {
      if (controller.signal.aborted) return;
      const buf = await read(file, controller.signal);
      remaining -= buf.length;
      if (buf.length > MAX_FILE_BYTES || remaining < 0) throw new Error("Upstream file too large");
      if (file.size !== undefined && file.size !== buf.length)
        throw new Error("Unexpected file size");
      results[i] = { rel: file.rel, buf };
    }
  }
  const workers = Array.from({ length: Math.min(8, files.length) }, worker);
  try {
    await Promise.all(workers);
    return results;
  } catch (error) {
    controller.abort();
    await Promise.allSettled(workers);
    throw error;
  }
}
