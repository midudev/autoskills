// Check the production assets as the browser and the CLI receive them.
import { doesNotMatch, ok, strictEqual } from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { MIN_PACK_FILES, unpackBundle } from "../packages/autoskills/bundles.ts";
import { manifestFiles, verifyBundleHash } from "../packages/autoskills/registry-files.ts";
import registry from "../packages/autoskills/skills-registry/index.json" with { type: "json" };

const dist = new URL("../dist/", import.meta.url);
const page = readFileSync(new URL("index.html", dist), "utf8");
const headers = readFileSync(new URL("_headers", dist), "utf8");
const policy = headers.match(/Content-Security-Policy: (.+)/)?.[1];
ok(policy, "Missing CSP");
doesNotMatch(policy, /'unsafe-(?:inline|eval)'/);
for (const [, css] of page.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
  const hash = createHash("sha256").update(css).digest("base64");
  ok(policy.includes("'sha256-" + hash + "'"), "Missing style hash in CSP");
}
doesNotMatch(page, /<[^>]+\s(?:style|on\w+)=["']/i, "Inline styles or event handlers violate CSP");
for (const [tag] of page.matchAll(/<script\b[^>]*>/g)) {
  ok(tag.includes('type="application/ld+json"') || tag.includes('src="/_astro/'), tag);
}

let count = 0;
for (const [name, entry] of Object.entries(registry.skills)) {
  if (entry.files.length < MIN_PACK_FILES) continue;
  const files = manifestFiles(name, entry);
  verifyBundleHash(files, entry.bundleHash);
  const asset = new URL("bundles/v1/" + entry.bundleHash + ".bin", dist);
  strictEqual(unpackBundle(readFileSync(asset), files).size, entry.files.length, name);
  count++;
}
console.info("Verified site CSP and " + count + " registry bundles.");
