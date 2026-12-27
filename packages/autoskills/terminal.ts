import { stripVTControlCharacters } from "node:util";
import { bold, cyan, dim, gray, green, muted, red, yellow } from "./colors.ts";
import type { Candidate, Report } from "./manager.ts";

type Log = (line?: string) => void;
export const width = () => Math.min(120, (process.stdout.columns || 100) - 1);
const size = (text: string) => [...stripVTControlCharacters(text)].length;
const pad = (text: string, n: number) => text + " ".repeat(Math.max(0, n - size(text)));
const clean = (text: string) => stripVTControlCharacters(text).replace(/\p{Cc}/gu, " ");
const title = (text: string) => text[0].toUpperCase() + text.slice(1);

export function wrapText(text: string, limit: number): string[] {
  const lines: string[] = [];
  let line = "";
  const max = Math.max(1, limit);
  for (const word of clean(text).split(/\s+/).filter(Boolean)) {
    if (line && size(line) + 1 + size(word) > max) {
      lines.push(line);
      line = "";
    }
    const chars = [...word];
    let offset = 0;
    while (chars.length - offset > max) {
      lines.push(chars.slice(offset, offset + max).join(""));
      offset += max;
    }
    line += (line ? " " : "") + chars.slice(offset).join("");
  }
  if (line) lines.push(line);
  return lines;
}

export function paragraph(log: Log, text: string, indent = 4, paint = dim) {
  for (const line of wrapText(text, width() - indent)) log(" ".repeat(indent) + paint(line));
}

export function section(log: Log, label: string, count?: number) {
  const left = "  " + label + (count === undefined ? "" : muted("  " + count));
  log();
  if (size(left) > width() - 2) return paragraph(log, left, 2, bold);
  log(left + gray("  " + "─".repeat(Math.max(0, width() - size(left) - 3))));
}

export function overview(log: Log, report: Report) {
  for (const w of report.workspaces) {
    const stack = [...w.technologies, ...w.combos];
    if (!w.technologies.length && w.isFrontend) stack.push("Web frontend detected");
    const label = w.path === "." ? "Project" : clean(w.path);
    for (const line of wrapText(label, width() - 5)) log("  " + cyan("◆ ") + bold(line));
    let line = "";
    for (const name of stack) {
      if (line && size(line) + size(name) + 3 > width() - 4) {
        log("    " + muted(line));
        line = "";
      }
      if (size(name) > width() - 4) paragraph(log, name, 4, muted);
      else line += (line ? " · " : "") + name;
    }
    if (line) log("    " + muted(line));
  }
  if (!report.workspaces.some((w) => w.technologies.length || w.isFrontend))
    paragraph(log, "No supported technologies detected.");
  const c = report.counts;
  const counts = [
    green("✓ " + c.current + " current"),
    cyan("↑ " + c.updates + " update" + (c.updates === 1 ? "" : "s")),
    muted("+ " + c.available + " available"),
    c.issues ? red("! " + c.issues + " issue" + (c.issues === 1 ? "" : "s")) : dim("0 issues"),
  ];
  const pairs = [counts.slice(0, 2).join("   "), counts.slice(2).join("   ")];
  const row = pairs.join("   ");
  log();
  for (const part of size(row) <= width() - 2
    ? [row]
    : pairs.every((p) => size(p) <= width() - 2)
      ? pairs
      : counts)
    log("  " + part);
}

const groups: Record<string, [string, string, (s: string) => string]> = {
  modified: ["!", "Modified", red],
  missing: ["!", "Missing", red],
  update: ["↑", "Updates", cyan],
  available: ["+", "Available", muted],
  current: ["✓", "Current", green],
  external: ["◇", "External", muted],
};

export function reviewLabel(item: Candidate) {
  switch (item.security.status) {
    case "pending":
      return yellow("? Pending");
    case "warning":
      return yellow("! Warning");
    case "info":
      return muted("i Note");
    default:
      return "";
  }
}

function evidence(s: Candidate) {
  return clean([...s.reasons, ...s.workspaces.filter((w) => w !== ".")].join(" · "));
}

function changeSummary(s: Candidate) {
  return s.changedFiles.length === 1 ? "1 file differs" : s.changedFiles.length + " files differ";
}

export function skillDetails(s: Candidate, columns: number) {
  const detail = [s.name, s.source, title(s.tier), evidence(s)].filter(Boolean).join(" · ");
  const lines = wrapText(detail, columns - 4).map((l) => "    " + muted(l));
  if (s.changedFiles.length) {
    const files = s.changedFiles
      .slice(0, 3)
      .map((f) => f.file)
      .join(", ");
    lines.push(
      ...wrapText(changeSummary(s) + " · " + files, columns - 4).map((l) => "    " + dim(l)),
    );
  }
  if (s.security.status !== "ok") {
    lines.push("    " + reviewLabel(s));
    for (const note of [...s.security.findings, s.security.summary]) {
      lines.push(...wrapText(note, columns - 6).map((l) => "      " + l));
    }
  }
  return lines;
}

function reviews(log: Log, items: Candidate[]) {
  const flagged = items.filter((s) => s.security.status !== "ok");
  if (!flagged.length) return;
  section(log, bold("Security checks"), flagged.length);
  for (const s of flagged) {
    log("  " + reviewLabel(s));
    paragraph(log, s.name, 4, bold);
    for (const note of s.security.findings) paragraph(log, "• " + note, 4);
    if (s.security.summary) paragraph(log, s.security.summary, 4);
  }
}

export function list(
  log: Log,
  items: Candidate[],
  mode: "plan" | "diagnostics" | "search" = "plan",
  verbose = false,
) {
  if (!items.length) return;
  const byStatus = mode === "diagnostics";
  const author = (s: Candidate) => s.source.split("/")[0];
  const label = (s: Candidate) => {
    const [sign, , color] = groups[s.status];
    if (byStatus) return s.tier === "recommended" ? cyan("Recommended") : dim(title(s.tier));
    return color(sign + " " + title(s.status));
  };
  const max = (fn: (s: Candidate) => string) => Math.max(...items.map((s) => size(fn(s))));
  const nameWidth = Math.min(
    max((s) => s.name),
    32,
  );

  const tagWidth = Math.max(max(label), max(reviewLabel));
  const space = width() - 4;
  const authorWidth = Math.min(max(author), 24, space - nameWidth - tagWidth - 4);
  const showAuthor = authorWidth >= Math.min(8, max(author));
  const showReason = showAuthor && nameWidth + tagWidth + authorWidth + 26 <= space;
  const room = space - tagWidth - 2 - (showAuthor ? authorWidth + 2 : 0) - (showReason ? 22 : 0);
  const buckets = Map.groupBy(items, (s) => (byStatus ? s.status : s.tier));
  const keys = byStatus ? Object.keys(groups) : [...buckets.keys()];
  for (const key of keys) {
    const rows = buckets.get(key);
    if (!rows) continue;
    if (byStatus) {
      const [symbol, name, paint] = groups[key];
      section(log, paint(symbol + " " + bold(name)), rows.length);
      rows.sort((a, b) => Number(b.tier === "recommended") - Number(a.tier === "recommended"));
    } else section(log, cyan("◇ ") + bold(title(key)), rows.length);
    for (const s of rows) {
      const review = reviewLabel(s);
      const tag = review || label(s);
      const why = evidence(s);
      const reasonFits = showReason && size(why) <= 20;
      const extraSpace = Math.max(0, room - size(s.name));
      const authorFits = showAuthor && size(author(s)) <= authorWidth + extraSpace;
      const usedWidth = authorFits ? Math.max(authorWidth, size(author(s))) : authorWidth;
      const nameFits = size(s.name) <= room;
      if (nameFits) {
        const source = showAuthor ? pad(authorFits ? muted(author(s)) : "", usedWidth) + "  " : "";
        const reason = showReason ? pad(reasonFits ? dim(why) : "", 20) + "  " : "";
        log(
          "    " +
            pad(bold(s.name), room - (usedWidth - authorWidth)) +
            "  " +
            source +
            reason +
            tag,
        );
      } else paragraph(log, s.name, 4, bold);
      const extra = [
        !nameFits && stripVTControlCharacters(tag),
        review && (!byStatus || s.tier !== "catalog") && stripVTControlCharacters(label(s)),
        (!authorFits || !nameFits) && (!byStatus || verbose || showAuthor) && author(s),
        (!reasonFits || !nameFits) && (mode === "plan" || verbose) && why,
      ].filter(Boolean);
      if (extra.length) paragraph(log, extra.join(" · "), 6);
      if ((mode === "plan" || verbose) && s.changedFiles.length) {
        const changes = s.changedFiles.slice(0, 5).map((f) => f.change + " " + f.file);
        paragraph(log, changeSummary(s) + " · " + changes.join(", "), 6);
      }
    }
  }
  if (mode === "plan") reviews(log, items);
  log();
}

export function contextView(log: Log, { context: c }: Pick<Report, "context">) {
  section(log, bold("Estimated project tokens"), c.entries.length);
  const number = (n: number) => n.toLocaleString("en-US");
  paragraph(
    log,
    "Descriptions " + number(c.description) + " · Full files " + number(c.instructions),
    2,
    cyan,
  );
  paragraph(log, "About 4 characters per token. Linked files count once.", 2);
  if (c.entries.length) {
    const desc = Math.max(5, number(c.description).length);
    const full = Math.max(9, number(c.instructions).length);
    const available = width() - 6 - desc - full;
    const bars = Math.min(20, Math.max(0, available - 29));
    const keyWidth = available - bars;
    log();
    log(
      muted(
        "  " +
          pad("Skill", available) +
          "  " +
          "Desc.".padStart(desc) +
          "  " +
          "Full file".padStart(full),
      ),
    );
    for (const e of c.entries) {
      const n = Math.ceil((bars * e.instructions) / (c.entries[0].instructions || 1));
      const bar = cyan("━".repeat(n)) + gray("─".repeat(bars - n));
      const name = clean(e.name);
      const fits = size(name) <= keyWidth - (bars ? 2 : 0);
      if (!fits) paragraph(log, name, 2, bold);
      log(
        "  " +
          pad(fits ? bold(name) : "", keyWidth) +
          bar +
          "  " +
          muted(number(e.description).padStart(desc)) +
          "  " +
          number(e.instructions).padStart(full),
      );
    }
  }
  log();
  for (const group of c.overlaps)
    paragraph(log, "Possible overlap · " + group.join(", "), 2, yellow);
  for (const name of c.duplicates) paragraph(log, "Duplicate · " + name, 2, yellow);
}
