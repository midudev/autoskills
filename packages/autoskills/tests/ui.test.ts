import { describe, it } from "node:test";
import { deepStrictEqual, ok, rejects, strictEqual } from "node:assert/strict";
import { join } from "node:path";
import { createTmpDir, writeFile } from "./helpers.ts";

// colors.ts binds process.stdout.write when it is imported, so the capture
// hook has to be installed before loading ui.ts.
let captured: string[] | null = null;
const originalWrite = process.stdout.write;
process.stdout.write = function (chunk: string | Uint8Array, ...rest: unknown[]): boolean {
  if (captured) {
    captured.push(String(chunk));
    return true;
  }
  return (originalWrite as (...args: unknown[]) => boolean).call(process.stdout, chunk, ...rest);
} as typeof process.stdout.write;

const { actionMenu, multiSelect } = await import("../ui.ts");

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

function stub(target: object, values: Record<string, unknown>): () => void {
  const t = target as Record<string, unknown>;
  const previous = Object.keys(values).map((key) => ({
    key,
    descriptor: Object.getOwnPropertyDescriptor(t, key),
  }));
  Object.assign(t, values);
  return () => {
    for (const { key, descriptor } of previous) {
      if (descriptor) Object.defineProperty(t, key, descriptor);
      else delete t[key];
    }
  };
}

type SelectOptions = Parameters<typeof multiSelect<string>>[1];

// Drives multiSelect as if it were attached to a terminal and returns the
// frame drawn after each key press (the first one is the initial render).
async function runSelect(
  items: string[],
  options: SelectOptions,
  keys: string[],
  { columns = 80, rows = 40 }: { columns?: number; rows?: number } = {},
): Promise<{ frames: string[]; result: string[] }> {
  const noop = () => process.stdin;
  const restoreStdin = stub(process.stdin, {
    isTTY: true,
    setRawMode: noop,
    resume: noop,
    pause: noop,
    setEncoding: noop,
  });
  const restoreStdout = stub(process.stdout, { columns, rows });

  captured = [];
  const frames: string[] = [];
  try {
    const promise = multiSelect(items, options);
    frames.push(stripAnsi(captured.at(-1) ?? ""));
    for (const key of keys) {
      process.stdin.emit("data", key);
      frames.push(stripAnsi(captured.at(-1) ?? ""));
    }
    process.stdin.emit("data", "\r");
    return { frames, result: await promise };
  } finally {
    captured = null;
    restoreStdin();
    restoreStdout();
  }
}

describe("actionMenu", () => {
  it("prints a live private dashboard link and refreshes the terminal after a browser edit", async (t) => {
    const { runCli } = await import("../cli.ts");
    const { skillIdForPath } = await import("../inventory.ts");
    const { startDesk } = await import("../desk.ts");
    const cwd = createTmpDir(t);
    writeFile(cwd, ".agents/skills/astro/SKILL.md", "# Local Astro");
    const occupied = await startDesk({ projectDir: cwd, open: false });
    const env = process.env;
    process.env = {
      ...env,
      HOME: cwd,
      USERPROFILE: cwd,
      NO_COLOR: "1",
      AUTOSKILLS_NO_UPDATE_CHECK: "1",
      PORT: String(occupied.port),
    };
    delete process.env.CI;
    const ready = Promise.withResolvers<void>();
    const noop = () => process.stdin;
    const restore = stub(process.stdin, {
      isTTY: true,
      setRawMode: noop,
      resume: () => ready.resolve(),
      pause: noop,
      setEncoding: noop,
    });
    captured = [];
    const output: string[] = [];
    const result = runCli([], {
      cwd,
      tty: true,
      log(line = "") {
        output.push(stripAnsi(line));
      },
    });
    try {
      await Promise.race([ready.promise, result]);
      const link = output.join("\n").match(/http:\/\/127\.0\.0\.1:\d+\/#session=[\w-]{43}/)?.[0];
      ok(link);
      const url = new URL(link);
      ok(url.port !== String(occupied.port));
      const headers = { Authorization: "Bearer " + url.hash.slice(9) };
      const snapshot = await fetch(url.origin + "/api/snapshot", { headers });
      strictEqual(snapshot.status, 200);
      await snapshot.text();
      const response = await fetch(url.origin + "/api/remove", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [skillIdForPath(join(cwd, ".agents/skills/astro"))] }),
      });
      strictEqual(response.status, 200);
      await response.text();
      output.length = 0;
      process.stdin.emit("data", "4\r");
      strictEqual(await result, 0);
      ok(!output.join("\n").includes("astro"));
      await rejects(fetch(url.origin));
    } finally {
      process.stdin.emit("data", "q");
      await result;
      captured = null;
      restore();
      process.env = env;
      await occupied.close();
    }
  });

  it("moves by number or arrows, confirms with Enter and allows cancellation", async () => {
    const noop = () => process.stdin;
    const restore = stub(process.stdin, {
      isTTY: true,
      setRawMode: noop,
      resume: noop,
      pause: noop,
      setEncoding: noop,
    });
    const restoreOutput = stub(process.stdout, { columns: 32, rows: 4 });
    captured = [];
    try {
      const options = [
        "Review changes",
        "Apply recommendations",
        "Explore skills",
        "Run diagnostics",
        "Open dashboard",
      ];
      const answer = actionMenu(options);
      process.stdin.emit("data", "3");
      process.stdin.emit("data", "\x1b[B");
      const lines = stripAnsi(captured.at(-1) ?? "").split("\n");
      process.stdin.emit("data", "\r");
      strictEqual(await answer, "4");
      ok(lines.length <= 4 && lines.every((l) => [...l].length < 32));
      ok(lines.some((l) => l.includes("❯ 4  Run diagnostics")));
      const cancel = actionMenu(options);
      process.stdin.emit("data", "2\x1b");
      strictEqual(await cancel, "q");
    } finally {
      captured = null;
      restore();
      restoreOutput();
    }
  });
});

describe("multiSelect", () => {
  it("shows details only for the item under the cursor", async () => {
    const { frames, result } = await runSelect(
      ["safe", "risky"],
      {
        labelFn: (item) => item,
        detailFn: (item) => (item === "risky" ? ["DETAIL for risky"] : []),
      },
      ["j", "j"],
    );

    ok(!frames[0].includes("DETAIL"));
    ok(frames[1].includes("DETAIL for risky"));
    ok(!frames[2].includes("DETAIL"));
    deepStrictEqual(result, ["safe", "risky"]);
  });

  it("passes the usable terminal width to detailFn", async () => {
    const widths: number[] = [];
    await runSelect(
      ["only"],
      {
        labelFn: (item) => item,
        detailFn: (_item, _i, width) => {
          widths.push(width);
          return [];
        },
      },
      [],
      { columns: 60 },
    );

    strictEqual(widths[0], 59);
  });

  it("keeps the frame within the terminal height when details are long", async () => {
    const rows = 8;
    const { frames } = await runSelect(
      ["a", "b", "c"],
      {
        labelFn: (item) => item,
        detailFn: () => Array.from({ length: 20 }, (_, i) => `detail ${i}`),
      },
      ["j"],
      { rows },
    );

    for (const frame of frames) {
      const lines = frame.split("\n").length;
      ok(lines <= rows, `frame has ${lines} lines`);
      ok(frame.includes("❯"), "cursor line is visible");
    }
  });
});
