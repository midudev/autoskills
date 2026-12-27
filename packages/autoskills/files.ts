import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

/** A failed listing doesn't establish that a directory is empty. */
export function entriesIn(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
}

/** Strict descendant. Check canonical paths as well when following user links. */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

export function realChild(parent: string, child: string): string | null {
  if (!isInside(parent, child)) return null;
  try {
    const path = realpathSync.native(child);
    return isInside(realpathSync.native(parent), path) ? path : null;
  } catch {
    return null;
  }
}

export function pointsToSkill(path: string, canonicalDir: string) {
  const link = readlinkSync(path);
  const from = dirname(path);
  const target = resolve(canonicalDir);
  if (link === target || link === relative(from, target)) return true;
  // Resolving a non-normal path in memory can hide an intermediate symlink.
  // A drawer can also link directly to the real path of another linked skill.
  try {
    return realpathSync.native(path) === realpathSync.native(target);
  } catch {
    return false;
  }
}

// Inspect the opened descriptor and never read past the size we checked. In
// particular, opening a FIFO in a checkout must not block a scan indefinitely.
export function readRegularFile(path: string, maxBytes: number, truncate = false): Buffer {
  if (!constants.O_NOFOLLOW && !lstatSync(path).isFile())
    throw new Error("Expected a regular file: " + path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (!truncate && stat.size > maxBytes))
      throw new Error("Invalid file or file too large: " + path);
    const data = Buffer.allocUnsafe(Math.min(stat.size, maxBytes));
    let offset = 0;
    while (offset < data.length) {
      const read = readSync(fd, data, offset, data.length - offset, null);
      if (!read) throw new Error("File changed while reading: " + path);
      offset += read;
    }
    return data;
  } finally {
    closeSync(fd);
  }
}
