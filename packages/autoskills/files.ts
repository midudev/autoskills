import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";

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

// Inspect the opened descriptor and never read past the size we checked. In
// particular, opening a FIFO in a checkout must not block a scan indefinitely.
export function readRegularFile(path: string, maxBytes: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes)
      throw new Error("Invalid file or file too large: " + path);
    const data = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const read = readSync(fd, data, offset, stat.size - offset, null);
      if (!read) throw new Error("File changed while reading: " + path);
      offset += read;
    }
    return data;
  } finally {
    closeSync(fd);
  }
}
