import { MIN_PACK_FILES, MAX_PACK_BYTES, unpackBundle } from "./bundles.ts";
import { digest, MAX_FILE_BYTES, MAX_BUNDLE_BYTES } from "./integrity.ts";

const RAW = "https://raw.githubusercontent.com";
const PARALLEL = 16;
const queue: (() => void)[] = [];
let active = 0;

// Share the limit across installs, including packed downloads.
async function withSlot<T>(fn: () => Promise<T>) {
  if (active < PARALLEL) active++;
  else await new Promise<void>((ready) => queue.push(ready));
  try {
    return await fn();
  } finally {
    const next = queue.shift();
    if (next) next();
    else active--;
  }
}

export async function responseBytes(response: Response, maxBytes: number) {
  // Content-Length is optional and may describe the compressed representation.
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw new Error("Response too large");
  }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  // Bound memory by bytes, even for streams that yield tiny fragments.
  // Grow geometrically and keep a single-chunk response at its exact size.
  let bytes = Buffer.alloc(0);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value.length) continue;
      const next = length + value.length;
      if (next > maxBytes) {
        await reader.cancel();
        throw new Error("Response too large");
      }
      if (next > bytes.length) {
        const capacity = Math.min(maxBytes, Math.max(next, bytes.length * 2));
        const larger = Buffer.allocUnsafe(capacity);
        bytes.copy(larger, 0, 0, length);
        bytes = larger;
      }
      bytes.set(value, length);
      length = next;
    }
  } finally {
    reader.releaseLock();
  }
  return bytes.subarray(0, length);
}

interface DownloadOptions {
  mirrors: string[];
  official: boolean;
  fetchImpl?: typeof fetch;
  onTrace?: (message: string) => void;
}

async function rawFile(
  name: string,
  file: string,
  expected: string,
  opts: DownloadOptions,
  signal: AbortSignal,
) {
  const errors = [];
  const suffix = [name, ...file.split("/")].map(encodeURIComponent).join("/");
  for (const base of opts.mirrors) {
    signal.throwIfAborted();
    const url = new URL(base + "/" + suffix);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error("Invalid registry URL");
    const label = opts.official ? url.href : url.origin + "/" + suffix;
    const headers: Record<string, string> = { "User-Agent": "autoskills" };
    if (opts.official && url.origin === RAW && url.pathname.startsWith("/midudev/autoskills/")) {
      const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
      if (token) headers.Authorization = "Bearer " + token;
    }
    opts.onTrace?.("GET " + label);
    const res = await (opts.fetchImpl ?? fetch)(url.href, {
      headers,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0") {
        const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000;
        const when =
          reset > 0 && reset < 8.64e15 ? " (resets " + new Date(reset).toISOString() + ")" : "";
        throw new Error(
          "GitHub rate limit exceeded" +
            when +
            ". Set GITHUB_TOKEN or GH_TOKEN to increase the limit.",
        );
      }
      errors.push(res.status + " from " + label);
      opts.onTrace?.("miss " + file + ": " + res.status + " from " + label);
      continue;
    }
    const bytes = await responseBytes(res, MAX_FILE_BYTES);
    if (digest(bytes) !== expected) {
      errors.push("hash mismatch from " + label);
      opts.onTrace?.("hash mismatch for " + file + " from " + label);
      continue;
    }
    opts.onTrace?.("downloaded " + file + " from " + label);
    return bytes;
  }
  throw new Error("download failed for " + file + ": " + errors.join("; "));
}

async function packedFiles(
  hash: string,
  files: ReadonlyMap<string, string>,
  opts: DownloadOptions,
) {
  const url = "https://autoskills.sh/bundles/v1/" + hash + ".bin";
  opts.onTrace?.("GET " + url);
  const response = await (opts.fetchImpl ?? fetch)(url, {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: { "User-Agent": "autoskills" },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Bundle unavailable");
  }
  const packed = await responseBytes(response, MAX_PACK_BYTES);
  return { packed, contents: unpackBundle(packed, files) };
}

export async function downloadFiles(
  name: string,
  hash: string,
  files: ReadonlyMap<string, string>,
  opts: DownloadOptions,
): Promise<{ contents: Map<string, Buffer>; packed?: Buffer }> {
  if (opts.official && files.size >= MIN_PACK_FILES) {
    // Older releases may be missing from the site. Always retain the pinned
    // raw mirrors, and never write any part of an invalid pack.
    const packed = await withSlot(() => packedFiles(hash, files, opts)).catch(() => null);
    if (packed) return packed;
    opts.onTrace?.("No verified bundle available. Trying individual files.");
  }

  const controller = new AbortController();
  const contents = new Map<string, Buffer>();
  const remaining = files.entries();
  let bytesLeft = MAX_BUNDLE_BYTES;
  async function worker() {
    while (!controller.signal.aborted) {
      const next = remaining.next();
      if (next.done) return;
      const [file, expected] = next.value;
      const data = await withSlot(() => rawFile(name, file, expected, opts, controller.signal));
      controller.signal.throwIfAborted();
      bytesLeft -= data.length;
      if (bytesLeft < 0) throw new Error("Bundle too large");
      contents.set(file, data);
    }
  }
  const workers = Array.from({ length: Math.min(files.size, PARALLEL) }, worker);
  try {
    await Promise.all(workers);
    return { contents };
  } catch (error) {
    controller.abort();
    await Promise.allSettled(workers);
    throw error;
  }
}
