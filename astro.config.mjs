// @ts-check
import { defineConfig } from "astro/config";

import tailwindcss from "@tailwindcss/vite";

// https://astro.build/config
export default defineConfig({
  build: {
    // Single page: inlining the CSS removes a render-blocking request.
    inlineStylesheets: "always",
  },
  vite: {
    // public/_headers restricts executable scripts to same-origin files.
    build: { assetsInlineLimit: 0 },
    plugins: [tailwindcss()],
  },
});
