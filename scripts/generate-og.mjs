#!/usr/bin/env node

// Run with bun run og and the agent-browser CLI installed. No project data is read.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LOGO_LINES } from "../src/logo.js";

const temp = mkdtempSync(join(tmpdir(), "autoskills-og-"));
const page = join(temp, "index.html");
const dest = fileURLToPath(new URL("../public/og.jpg", import.meta.url));
const template = readFileSync(new URL("./generate-og.html", import.meta.url), "utf8");
const font = readFileSync(
  new URL("../public/fonts/GeistMono-Variable.woff2", import.meta.url),
  "base64",
);
const html = template.replace("FONT_DATA", font).replace("ASCII_LOGO", LOGO_LINES);
const browser = (...args) =>
  execFileSync("agent-browser", ["--session", "autoskills-og-" + process.pid, ...args]);

try {
  writeFileSync(page, html);
  browser("set", "viewport", "1200", "630");
  browser("open", pathToFileURL(page).href);
  browser("eval", "document.fonts.ready.then(() => document.fonts.check('600 30px Geist'))");
  browser("screenshot", dest, "--screenshot-format", "jpeg", "--screenshot-quality", "93");
} finally {
  rmSync(temp, { recursive: true, force: true });
  browser("close");
}
