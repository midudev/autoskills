import {
  log as defaultLog,
  write,
  bold,
  dim,
  green,
  muted,
  gray,
  cyan,
  HIDE_CURSOR,
  SHOW_CURSOR,
} from "./colors.ts";

const LOGO_LINES = [
  "┌─┐┬ ┬┌┬┐┌─┐┌─┐┬┌─┬┬  ┬  ┌─┐",
  "├─┤│ │ │ │ │└─┐├┴┐││  │  └─┐",
  "┴ ┴└─┘ ┴ └─┘└─┘┴ ┴┴┴─┘┴─┘└─┘",
];

export function formatTime(ms: number): string {
  if (ms < 1000) return `${ms}ms`;

  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;

  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s % 60)}s`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rgb(grayValue: number, text: string): string {
  return `\x1b[38;2;${grayValue};${grayValue};${grayValue}m${text}\x1b[39m`;
}

function renderAnimatedLogo(frame: number, speed: number): string[] {
  const waveFront = frame * speed;

  return LOGO_LINES.map((line, row) =>
    [...line]
      .map((ch, col) => {
        if (ch === " ") return ch;
        const distance = col + row * 2;
        const progress = Math.max(0, Math.min(1, (waveFront - distance) / 10));
        const grayValue = Math.round(63 + progress * (244 - 63));
        return rgb(grayValue, ch);
      })
      .join(""),
  );
}

export async function printBanner(
  version: string,
  log: (line?: string) => void = defaultLog,
  tty = !!process.stdout.isTTY,
): Promise<void> {
  const ver = `v${version}`;
  const width = (process.stdout.columns || 100) - 1;
  if (width < 43 || !tty) {
    log("  " + cyan(bold("autoskills")) + "  " + dim(ver));
    log();
    return;
  }
  const suffix = (row: number) => (row === 1 ? muted("    " + ver) : "");

  if ("NO_COLOR" in process.env || process.env.TERM === "dumb" || process.env.FORCE_COLOR === "0") {
    log();
    LOGO_LINES.forEach((line, i) => log("  " + line + suffix(i)));
    log();
    return;
  }

  const cols = Math.max(...LOGO_LINES.map((line) => line.length));
  const rows = LOGO_LINES.length;
  const speed = 5;
  const frameDelay = 16;
  const totalFrames = Math.ceil((cols + rows * 2 + 10) / speed);

  write(HIDE_CURSOR + "\n");
  for (let frame = 0; frame <= totalFrames; frame++) {
    const lines = renderAnimatedLogo(frame, speed);
    write(lines.map((line, i) => "  " + line + suffix(i)).join("\n"));
    write("\n");

    if (frame < totalFrames) {
      write(`\x1b[${rows}A\r`);
      await sleep(frameDelay);
    }
  }

  write(SHOW_CURSOR);
  log();
}

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\x1b\[[0-9;?]*[A-Za-z]/g;

function visibleWidth(text: string): number {
  return [...text.replace(ANSI_PATTERN, "")].length;
}

// Cuts a styled line to `width` visible chars so the terminal never wraps it,
// keeping escape sequences intact.
function truncateLine(line: string, width: number): string {
  if (visibleWidth(line) <= width) return line;

  const sequence = new RegExp(ANSI_PATTERN.source, "y");
  let out = "";
  let visible = 0;
  let i = 0;
  while (i < line.length && visible < width) {
    sequence.lastIndex = i;
    const match = sequence.exec(line);
    if (match) {
      out += match[0];
      i += match[0].length;
      continue;
    }
    const ch = String.fromCodePoint(line.codePointAt(i)!);
    out += ch;
    visible++;
    i += ch.length;
  }
  return out + (out.includes("\x1b") ? "\x1b[0m" : "");
}

export function actionMenu(actions: string[]): Promise<string> {
  const { stdin, stdout } = process;
  return new Promise((resolve) => {
    let cursor = 0;
    let drawn = 0;
    function clear() {
      if (drawn > 1) write(`\x1b[${drawn - 1}A`);
      if (drawn) write("\r\x1b[J");
    }
    function render() {
      const width = (stdout.columns || 80) - 1;
      const lines = actions.map((action, i) => {
        const active = cursor === i;
        return (
          (active ? cyan("  ❯ ") : "    ") +
          muted(String(i + 1)) +
          "  " +
          (active ? cyan(bold(action)) : action)
        );
      });
      lines.push(
        "",
        dim(
          width >= 48
            ? "  ↑↓ move   1–5 jump   enter select   q quit"
            : "  ↑↓ move  enter select  q quit",
        ),
      );
      clear();
      const height = Math.max(1, stdout.rows || 24);
      const visible = lines.slice(Math.max(0, cursor - height + 1), Math.max(height, cursor + 1));
      write(visible.map((line) => truncateLine(line, width)).join("\n"));
      drawn = visible.length;
    }
    function finish(answer: string) {
      stdin.removeListener("data", onKey);
      stdout.off("resize", render);
      stdin.setRawMode(false);
      stdin.pause();
      clear();
      write(SHOW_CURSOR);
      resolve(answer);
    }
    function onKey(data: string) {
      // eslint-disable-next-line no-control-regex
      for (const key of data.match(/\x1b\[[AB]|[\s\S]/g) ?? []) {
        if (["q", "\x03", "\x1b"].includes(key)) return finish("q");
        if (key === "\r" || key === "\n") return finish(String(cursor + 1));
        if (key === "\x1b[A" || key === "k")
          cursor = (cursor + actions.length - 1) % actions.length;
        else if (key === "\x1b[B" || key === "j") cursor = (cursor + 1) % actions.length;
        else if (Number(key) > 0 && Number(key) <= actions.length) cursor = Number(key) - 1;
        else continue;
        render();
      }
    }
    write(HIDE_CURSOR);
    render();
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    stdin.on("data", onKey);
    stdout.on("resize", render);
  });
}

interface MultiSelectOptions<T> {
  labelFn: (item: T, i: number) => string;
  hintFn?: (item: T, i: number) => string;
  groupFn?: (item: T) => string;
  // Extra lines shown under the list for the item under the cursor. Each line
  // must already fit in `width` visible chars.
  detailFn?: (item: T, i: number, width: number) => string[];
  initialSelected?: boolean[];
  shortcuts?: { key: string; label: string; fn: (items: T[]) => boolean[] }[];
}

export function multiSelect<T>(
  items: T[],
  { labelFn, hintFn, groupFn, detailFn, initialSelected, shortcuts = [] }: MultiSelectOptions<T>,
): Promise<T[]> {
  if (initialSelected && initialSelected.length !== items.length) {
    throw new Error(
      `initialSelected length (${initialSelected.length}) must match items length (${items.length})`,
    );
  }

  if (!process.stdin.isTTY) return Promise.resolve([]);

  return new Promise((resolve) => {
    const selected = initialSelected
      ? initialSelected.slice()
      : Array.from({ length: items.length }, () => true);
    let cursor = 0;
    let scrollTop = 0;
    let renderedLines = 0;

    let groupCount = 0;
    if (groupFn) {
      let last: string | null = null;
      for (const item of items) {
        const g = groupFn(item);
        if (g !== last) {
          groupCount++;
          last = g;
        }
      }
    }

    const showGroups = groupCount > 1;

    // Moving the cursor up only works if every drawn line is exactly one
    // terminal row and the whole frame fits on screen; otherwise each redraw
    // leaves stale lines behind. So lines are truncated to the terminal width
    // and the list scrolls when it is taller than the terminal.
    function clearRendered(): void {
      if (renderedLines > 1) write(`\x1b[${renderedLines - 1}A`);
      if (renderedLines > 0) write("\r\x1b[J");
    }

    function render(): void {
      clearRendered();
      const lines = buildLines();
      write(lines.join("\n"));
      renderedLines = lines.length;
    }

    function buildFooter(width: number): string[] {
      const count = selected.filter(Boolean).length;
      const key = (k: string) => bold(k);
      const parts = [
        key("↑↓") + dim(" move"),
        key("space") + dim(" toggle"),
        key("enter") + cyan(` apply ${count}/${items.length}`),
        key("esc") + dim(" cancel"),
        key("a") + dim(" all"),
        ...shortcuts.map((s) => key(s.key) + dim(` ${s.label}`)),
      ];

      const lines: string[] = [];
      let line = "";
      for (const part of parts) {
        const candidate = line ? line + "   " + part : "  " + part;
        if (line && visibleWidth(candidate) > width) {
          lines.push(line);
          line = "  " + part;
        } else {
          line = candidate;
        }
      }
      lines.push(line);
      return lines;
    }

    function buildLines(): string[] {
      const width = Math.min(120, (process.stdout.columns || 100) - 1);
      const height = process.stdout.rows || Infinity;

      const body: string[] = [];
      const itemLines: number[] = [];
      let cursorTop = 0;
      let lastGroup: string | null = null;
      let isFirstGroup = true;

      for (let i = 0; i < items.length; i++) {
        let top = body.length;
        if (showGroups && groupFn) {
          const group = groupFn(items[i]);
          if (group !== lastGroup) {
            if (!isFirstGroup) body.push("");
            isFirstGroup = false;
            lastGroup = group;
            top = body.length;
            body.push(
              "  " +
                muted(bold(group[0].toUpperCase() + group.slice(1))) +
                gray("  " + "─".repeat(Math.max(0, width - group.length - 5))),
            );
          }
        }
        if (i === cursor) cursorTop = top;
        itemLines.push(body.length);

        const pointer = i === cursor ? cyan("❯") : " ";
        const check = selected[i] ? green("●") : gray("○");
        const label = labelFn(items[i], i);
        const hint = hintFn ? hintFn(items[i], i) : "";
        const left = `  ${pointer} ${check} ${label}`;
        const gap = width - visibleWidth(left) - visibleWidth(hint) - 1;
        body.push(
          left + (hint && gap > 0 ? " ".repeat(gap) + (i === cursor ? hint : dim(hint)) : ""),
        );
      }

      const footer = buildFooter(width).slice(0, Math.max(0, height - 2));
      // Leave room for at least one list line and the spacer.
      const detail = (detailFn ? detailFn(items[cursor], cursor, width) : []).slice(
        0,
        Math.max(0, height - footer.length - 2),
      );
      const maxBody = Math.max(1, height - footer.length - detail.length - 1);
      let visible = body;
      let spacer = "";

      if (body.length > maxBody) {
        const cursorLine = itemLines[cursor];
        scrollTop = Math.min(scrollTop, cursorTop);
        scrollTop = Math.max(scrollTop, cursorLine - maxBody + 1);
        scrollTop = Math.max(0, Math.min(scrollTop, body.length - maxBody));
        visible = body.slice(scrollTop, scrollTop + maxBody);

        const above = itemLines.filter((line) => line < scrollTop).length;
        const below = itemLines.filter((line) => line >= scrollTop + maxBody).length;
        const more = [above > 0 && `↑ ${above} more`, below > 0 && `↓ ${below} more`];
        spacer = dim(`     ${more.filter(Boolean).join(" · ")}`);
      } else {
        scrollTop = 0;
      }

      const frame = [...visible, spacer, ...detail, ...footer];
      return frame.slice(0, height).map((line) => truncateLine(line, width));
    }

    write(HIDE_CURSOR);
    render();

    const { stdin } = process;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf-8");

    let settled = false;

    function onData(data: string): void {
      if (settled) return;

      if (data.startsWith("\x1b")) {
        processKey(data);
        return;
      }

      for (const ch of data.replace(/\r\n/g, "\r")) {
        if (settled) return;
        processKey(ch);
      }
    }

    function processKey(key: string): void {
      if (key === "\x03") {
        cleanup();
        write(SHOW_CURSOR + "\n");
        process.exit(0);
      }

      if (key === "\x1b" || key === "q") {
        selected.fill(false);
        key = "\r";
      }
      if (key === "\r" || key === "\n") {
        settled = true;
        cleanup();
        clearRendered();
        write(SHOW_CURSOR);
        resolve(items.filter((_, i) => selected[i]));
        return;
      }

      if (key === " ") {
        selected[cursor] = !selected[cursor];
        render();
        return;
      }

      if (key === "a") {
        const allSelected = selected.every(Boolean);
        selected.fill(!allSelected);
        render();
        return;
      }

      for (const shortcut of shortcuts) {
        if (key === shortcut.key) {
          const result = shortcut.fn(items);
          for (let i = 0; i < selected.length; i++) selected[i] = result[i];
          render();
          return;
        }
      }

      if (key === "\x1b[A" || key === "k") {
        cursor = (cursor - 1 + items.length) % items.length;
        render();
        return;
      }
      if (key === "\x1b[B" || key === "j") {
        cursor = (cursor + 1) % items.length;
        render();
        return;
      }
    }

    function cleanup(): void {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      process.stdout.off("resize", render);
    }

    stdin.on("data", onData);
    process.stdout.on("resize", render);
  });
}
