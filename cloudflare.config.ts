import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "autoskills",
    compatibilityDate: "2026-11-13",
    workersDev: false,
    previewUrls: false,
    observability: {
      enabled: true,
    },
    assets: {
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "none",
    },
    domains: ["autoskills.sh"],
  },
});
