import { dirname, basename } from "node:path";
import pkg from "./package.json" with { type: "json" };

// Source entry points are at the package root. All published chunks live
// directly in dist, including the deferred Desk module.
export const packageDir =
  basename(import.meta.dirname) === "dist" ? dirname(import.meta.dirname) : import.meta.dirname;
export const VERSION = pkg.version;
