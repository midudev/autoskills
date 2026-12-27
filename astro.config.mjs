// @ts-check
import { defineConfig } from "astro/config";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

import tailwindcss from "@tailwindcss/vite";

// https://astro.build/config
export default defineConfig({
  build: {
    inlineStylesheets: "always",
  },
  integrations: [
    {
      name: "inline-style-policy",
      hooks: {
        // Hash the final, minified CSS. The static host sends this policy with
        // the document, before the browser sees any of the page's markup.
        "astro:build:done": async ({ dir }) => {
          const page = await readFile(new URL("index.html", dir), "utf8");
          const hashes = [...page.matchAll(/<style(?:\s[^>]*)?>([\s\S]*?)<\/style>/g)].map(
            ([, css]) => "'sha256-" + createHash("sha256").update(css).digest("base64") + "'",
          );
          const file = new URL("_headers", dir);
          const headers = await readFile(file, "utf8");
          const directive = "style-src 'self';";
          if (!headers.includes(directive)) throw new Error("Missing CSP style-src in _headers");
          if (hashes.length) {
            const policy = "style-src 'self' " + hashes.join(" ") + ";";
            await writeFile(file, headers.replace(directive, policy));
          }
        },
      },
    },
  ],
  vite: {
    // public/_headers restricts executable scripts to same-origin files.
    build: { assetsInlineLimit: 0 },
    plugins: [tailwindcss()],
  },
});
