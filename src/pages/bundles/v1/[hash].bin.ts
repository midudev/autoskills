import type { APIRoute } from "astro";
import { resolve } from "node:path";
import { MIN_PACK_FILES, packBundle } from "../../../../packages/autoskills/bundles.ts";
import { HASH } from "../../../../packages/autoskills/registry-files.ts";
import { skills } from "../../../../packages/autoskills/skills-registry/index.json";
import type { RegistryEntry } from "../../../../packages/autoskills/installer.ts";

const registry = resolve("packages/autoskills/skills-registry");

export function getStaticPaths() {
  const seen = new Set<string>();
  return Object.entries(skills).flatMap(([name, entry]) => {
    const hash = entry.bundleHash;
    if (typeof hash !== "string" || !HASH.test(hash))
      throw new Error("Invalid bundle hash for " + name);
    if (entry.files.length < MIN_PACK_FILES || seen.has(hash)) return [];
    seen.add(hash);
    return [{ params: { hash }, props: { name, entry } }];
  });
}

export const GET: APIRoute<{ name: string; entry: RegistryEntry }> = ({ props }) =>
  new Response(packBundle(registry, props.name, props.entry), {
    headers: { "Content-Type": "application/octet-stream" },
  });
