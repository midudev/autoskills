import { readRegularFile } from "./files.ts";
import { join } from "node:path";
import { resolveBundle } from "./installer.ts";
import { loadRegistry } from "./registry.ts";
import { checkDrawer, inspectBundle } from "./integrity.ts";
import type { Candidate } from "./manager.ts";

// Strip common edges before LCS. Bound memory on generated or unusually large files.
export function lineChanges(before: string, after: string, limit = Infinity) {
  const a = before.split("\n"),
    b = after.split("\n");
  let start = 0,
    endA = a.length,
    endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start,
    m = endB - start;
  if ((n + 1) * (m + 1) > 2_000_000) return null;
  const table = new Uint32Array((n + 1) * (m + 1));
  const index = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      table[index(i, j)] =
        a[start + i] === b[start + j]
          ? table[index(i + 1, j + 1)] + 1
          : Math.max(table[index(i + 1, j)], table[index(i, j + 1)]);
    }
  const lines: string[] = [];
  let i = 0,
    j = 0;
  while ((i < n || j < m) && lines.length < limit) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      i++;
      j++;
    } else if (j === m || (i < n && table[index(i + 1, j)] >= table[index(i, j + 1)]))
      lines.push("- " + (start + i + 1) + "  " + a[start + i++]);
    else lines.push("+ " + (start + j + 1) + "  " + b[start + j++]);
  }
  return lines;
}
export async function changes(dir: string, item: Candidate) {
  const entry = loadRegistry()?.skills[item.name];
  if (!entry || item.status !== "update") throw new Error("No update available");
  const source = await resolveBundle(item.name, entry);
  const local = join(dir, ".agents", "skills", item.name);
  checkDrawer(dir, ".agents");
  if (inspectBundle(local)?.hash !== item.lockedHash) throw new Error("Local changes protected");
  return item.changedFiles.map(({ file, change }, i) => {
    const before =
      i < 10 && change !== "added"
        ? readRegularFile(join(local, file), 1_200_000, true).toString("utf8")
        : "";
    const after =
      i < 10 && change !== "deleted" ? source.get(file)!.toString("utf8", 0, 1_200_000) : "";
    const diff =
      i < 10 && before.length + after.length < 300000 && !(before + after).includes("\0")
        ? lineChanges(before, after, 121)
        : null;
    return { file, change, lines: diff?.slice(0, 120), truncated: !diff || diff.length > 120 };
  });
}
