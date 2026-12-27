import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { digest, MAX_FILE_BYTES } from "./integrity.ts";
import { manifestFiles, readRegistryFiles, verifyBundleHash } from "./registry-files.ts";
import type { RegistryEntry } from "./installer.ts";

// A single raw file already takes only one request.
export const MIN_PACK_FILES = 2;
export const MAX_PACK_BYTES = 20 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 32 * 1024 * 1024;

// v1 contains only lengths (u32 big-endian) and bytes in sorted path order.
// The trusted manifest supplies every filename. There are no archive paths,
// permissions or symlinks to extract from the response.
export function packBundle(root: string, name: string, entry: RegistryEntry) {
  const files = manifestFiles(name, entry);
  verifyBundleHash(files, entry.bundleHash);
  const chunks: Buffer[] = [];
  const sorted = new Map([...files.keys()].sort().map((file) => [file, files.get(file)!]));
  readRegistryFiles(join(root, name), sorted, (data) => {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(data.length);
    chunks.push(header, data);
  });
  const raw = Buffer.concat(chunks);
  if (raw.length > MAX_UNPACKED_BYTES) throw new Error("Bundle too large to pack: " + name);
  const packed = gzipSync(raw);
  if (packed.length > MAX_PACK_BYTES) throw new Error("Packed bundle too large: " + name);
  return packed;
}

export function unpackBundle(packed: Buffer, files: ReadonlyMap<string, string>) {
  if (packed.length > MAX_PACK_BYTES) throw new Error("Packed bundle too large");
  const data = gunzipSync(packed, { maxOutputLength: MAX_UNPACKED_BYTES });
  const contents = new Map<string, Buffer>();
  let offset = 0;
  for (const file of [...files.keys()].sort()) {
    if (offset + 4 > data.length) throw new Error("Incomplete bundle");
    const size = data.readUInt32BE(offset);
    offset += 4;
    if (size > MAX_FILE_BYTES || offset + size > data.length)
      throw new Error("Invalid bundle length");
    const bytes = data.subarray(offset, offset + size);
    if (digest(bytes) !== files.get(file)) throw new Error("hash mismatch for " + file);
    contents.set(file, bytes);
    offset += size;
  }
  if (offset !== data.length) throw new Error("Unexpected data after bundle");
  return contents;
}
