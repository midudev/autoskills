import { randomUUID } from "node:crypto";
import { lstatSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRegularFile } from "./files.ts";

const SECTION_START = "<!-- autoskills:start -->";
const SECTION_END = "<!-- autoskills:end -->";

export interface CleanupResult {
  cleaned: boolean;
  deleted: boolean;
}

export function cleanupClaudeMd(projectDir: string): CleanupResult {
  const outputPath = join(projectDir, "CLAUDE.md");

  const stat = lstatSync(outputPath, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024) {
    return { cleaned: false, deleted: false };
  }

  const existing = readRegularFile(outputPath, 4 * 1024 * 1024).toString("utf8");
  const startIdx = existing.indexOf(SECTION_START);
  const endIdx = existing.indexOf(SECTION_END, startIdx + SECTION_START.length);

  if (startIdx === -1 || endIdx === -1) {
    return { cleaned: false, deleted: false };
  }

  const before = existing.slice(0, startIdx);
  const after = existing.slice(endIdx + SECTION_END.length);
  const remaining = (before + after).replace(/\n{3,}/g, "\n\n").trim();

  if (!remaining || remaining === "# CLAUDE.md") {
    unlinkSync(outputPath);
    return { cleaned: true, deleted: true };
  }

  const temp = outputPath + "." + randomUUID();
  try {
    writeFileSync(temp, remaining + "\n", { flag: "wx", mode: stat.mode & 0o777 });
    renameSync(temp, outputPath);
  } finally {
    rmSync(temp, { force: true });
  }
  return { cleaned: true, deleted: false };
}
