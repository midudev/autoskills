import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { BoundedBytes } from "./bytes.ts";
import { realChild, readRegularFile } from "./files.ts";
import { checkDrawer, readLock } from "./integrity.ts";
import { spawn } from "node:child_process";
import { resolveTool, windowsCommand } from "./executables.ts";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";

import { detectAgents, detectProjectsAsync } from "./lib.ts";
import { projectReport } from "./manager.ts";
import { changePlugin, claudePlugins, setSyncedSkills } from "./claude-settings.ts";
import type { ClaudeRunner } from "./claude-settings.ts";
import { renderMarkdown } from "./markdown.ts";
import {
  agentTargets,
  buildLibrary,
  parseFrontmatter,
  pluginName,
  readSkillDetail,
  readSkillFile,
  removeInstalledSkills,
  resolveHomeDir,
  scanInstalledSkills,
  setSkillAgent,
  uninstallSkills,
} from "./inventory.ts";
import type { InventoryOptions } from "./inventory.ts";
import { loadRegistry, securityCheckForSkillPath } from "./registry.ts";
import { dim, green, log, yellow } from "./colors.ts";

const DEFAULT_PORT = 4317;

function resolveDeskPort(port?: number): number {
  if (port) return port;
  const fromEnv = Number(process.env.PORT || DEFAULT_PORT);
  return fromEnv > 0 ? fromEnv : DEFAULT_PORT;
}
const MAX_BODY_BYTES = 1_000_000;
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

export interface DeskOptions {
  projectDir: string;
  homeDir?: string;
  port?: number;
  open?: boolean;
  studioDir?: string;
  /** Replaces the `claude` command in tests. */
  runClaude?: ClaudeRunner;
}

function inventoryOpts(opts: DeskOptions): InventoryOptions {
  return { projectDir: opts.projectDir, homeDir: opts.homeDir };
}

export function resolveStudioDir(
  fromDir: string = dirname(fileURLToPath(import.meta.url)),
): string {
  const candidates = [join(fromDir, "studio"), join(fromDir, "..", "studio")];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "index.html"))) return candidate;
  }
  throw new Error("studio assets not found");
}

function isLocalHost(host: string | undefined, port?: number): boolean {
  const match = /^(127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}))?$/i.exec(host || "");
  return (
    !!match && (!match[2] || (Number(match[2]) <= 65535 && (!port || Number(match[2]) === port)))
  );
}

function securityHeaders(res: ServerResponse) {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

const JSON_TYPE = "application/json; charset=utf-8";

function json(res: ServerResponse, status: number, body: unknown): void {
  text(res, status, JSON.stringify(body), JSON_TYPE);
}

function text(
  res: ServerResponse,
  status: number,
  body: string,
  type = "text/plain; charset=utf-8",
): void {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
  });
  res.end(body);
}

class InvalidRequest extends Error {
  status = 400;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    const body = new BoundedBytes(MAX_BODY_BYTES);
    let discarded = 0;
    function tooLarge() {
      req.off("data", receive);
      req.off("end", finish);
      req.resume();
      reject(new InvalidRequest("Request body too large", 413));
    }
    req.on("error", reject);
    // Discard a known oversized body from the first byte. Wait for the
    // limit before replying so a normal client can finish its last write
    // and receive 413 instead of a connection reset.
    const oversized = Number(req.headers["content-length"]) > MAX_BODY_BYTES;
    function receive(chunk: Buffer) {
      if (oversized) {
        discarded += chunk.length;
        if (discarded > MAX_BODY_BYTES) tooLarge();
      } else if (!body.append(chunk)) tooLarge();
    }
    function finish() {
      if (oversized) return tooLarge();
      resolveBody(body.bytes().toString("utf8"));
    }
    req.on("data", receive);
    req.on("end", finish);
  });
}

async function parseJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readBody(req);
  try {
    const body = JSON.parse(raw);
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {
    // All endpoints expect a JSON object.
  }
  throw new InvalidRequest("Expected a JSON object");
}

function strings(value: unknown, key: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string" && item.length > 0))
    throw new InvalidRequest("Expected a list of " + key);
  return [...new Set<string>(value)];
}

async function snapshot(opts: DeskOptions, compact: boolean) {
  const projectDir = resolve(opts.projectDir);
  checkDrawer(projectDir, ".agents");
  const projects = await detectProjectsAsync(projectDir);
  const lock = readLock(projectDir);
  const inventory = scanInstalledSkills(inventoryOpts(opts), { lock, includeFiles: !compact });
  const report = projectReport(projectDir, undefined, {
    lock,
    inventory: inventory.skills,
    projects,
  });
  const plugins = claudePlugins(inventory.homeDir, projectDir) ?? [];
  const desk = {
    projectDir,
    homeDir: inventory.homeDir,
    agents: detectAgents(inventory.homeDir),
    library: buildLibrary(inventory.skills, inventoryOpts(opts), { projectLock: lock, plugins }),
    plugins,
    agentTargets: agentTargets(inventory.skills, inventoryOpts(opts)),
    detected: [...new Set(report.workspaces.flatMap((w) => w.technologies))],
  };
  if (compact) {
    return {
      ...desk,
      unmatched: report.unmatched,
      recommended: report.recommended.map((item) => item.name),
      catalog: report.catalog.map(
        ({
          name,
          skill,
          source,
          status,
          managed,
          commit,
          registryHash,
          security,
          sources,
          reasons,
          scripts,
          networkHints,
        }) => ({
          name,
          skill,
          source,
          status,
          managed,
          commit,
          registryHash,
          security,
          sources,
          reasons,
          scripts,
          networkHints,
        }),
      ),
    };
  }
  return {
    ...report,
    ...desk,
    installed: inventory.skills,
    combos: report.workspaces.flatMap((w) => w.combos),
    isFrontend: report.workspaces.some((w) => w.isFrontend),
  };
}

function serveStatic(studioDir: string, urlPath: string, res: ServerResponse): void {
  const rel = urlPath === "/" ? "index.html" : urlPath.slice(1);
  const type = MIME[extname(rel).toLowerCase()];
  const path =
    type &&
    !rel.split(/[\\/]/).some((part) => part.startsWith(".")) &&
    realChild(studioDir, resolve(studioDir, rel));
  if (!path) return text(res, 404, "not found");
  try {
    const data = readRegularFile(path, 4 * 1024 * 1024);
    res.writeHead(200, {
      "Content-Type": type,
      "Cache-Control":
        rel === "index.html" || rel === "desk.js" ? "no-store" : "private, max-age=60",
    });
    res.end(data);
  } catch {
    text(res, 404, "not found");
  }
}

function createDeskRequestListener(opts: DeskOptions, token: string) {
  const studioDir = opts.studioDir || resolveStudioDir();
  const projectDir = resolve(opts.projectDir);
  const expected = Buffer.from("Bearer " + token);

  // Share only overlapping reads of the same view. Never reuse a snapshot
  // after it completes, or across the start or end of a write.
  const pending = new Map<boolean, Promise<string>>();
  function readSnapshot(compact: boolean) {
    const active = pending.get(compact);
    if (active) return active;
    const current = snapshot(opts, compact)
      .then((data) => JSON.stringify(data))
      .finally(() => {
        if (pending.get(compact) === current) pending.delete(compact);
      });
    pending.set(compact, current);
    return current;
  }

  let writing = false;
  return async function listener(req: IncomingMessage, res: ServerResponse): Promise<void> {
    securityHeaders(res);
    if (!isLocalHost(req.headers.host, req.socket.localPort)) {
      text(res, 403, "bound to localhost only");
      return;
    }

    const method = req.method || "GET";
    const site = req.headers["sec-fetch-site"];
    if (
      (req.headers.origin && req.headers.origin !== "http://" + req.headers.host) ||
      (method === "POST" &&
        req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
    ) {
      json(res, 403, { error: "Use the local desk to manage skills" });
      return;
    }
    let ownsWrite = false;
    try {
      if (!req.url?.startsWith("/") || /^\/[\\/]/.test(req.url))
        throw new InvalidRequest("Invalid path");
      const url = URL.parse(req.url, "http://127.0.0.1");
      if (!url) throw new InvalidRequest("Invalid path");
      const path = url.pathname;
      if (
        site &&
        !["none", "same-origin"].includes(site) &&
        (path.startsWith("/api/") ||
          method !== "GET" ||
          req.headers["sec-fetch-dest"] !== "document")
      )
        return json(res, 403, { error: "Use the local desk to manage skills" });

      // Loopback alone cannot identify the browser launched by the CLI.
      // Check the session before reading a body, scanning a project or writing.
      if (path.startsWith("/api/")) {
        const auth = Buffer.from(req.headers.authorization ?? "");
        if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
          req.resume();
          return json(res, 401, { error: "Open the full dashboard link from your terminal." });
        }
      }

      if (method === "POST" && !path.startsWith("/api/")) {
        req.resume();
        return json(res, 404, { error: "not found" });
      }
      const body = method === "POST" ? await parseJsonBody(req) : {};
      if (method === "POST" && path !== "/api/changes") {
        if (writing)
          return json(res, 409, { error: "A change is in progress. Try again shortly." });
        writing = ownsWrite = true;
        pending.clear();
      }
      if (method === "GET" && path === "/api/snapshot") {
        text(res, 200, await readSnapshot(url.searchParams.get("view") === "desk"), JSON_TYPE);
        return;
      }

      if (method === "GET" && path.startsWith("/api/skills/")) {
        const rest = path.slice("/api/skills/".length);
        const [id, fileToken, extra] = rest.split("/");
        if (extra !== undefined || (fileToken && fileToken !== "file"))
          return json(res, 404, { error: "not found" });
        if (!id) {
          json(res, 400, { error: "missing skill id" });
          return;
        }
        if (fileToken === "file") {
          const rel = url.searchParams.get("path") || "";
          const file = readSkillFile(id, rel, inventoryOpts(opts));
          if (!file) {
            json(res, 404, { error: "file not found" });
            return;
          }
          json(res, 200, {
            path: file.path,
            content: file.content,
            html: /\.(?:md|markdown)$/i.test(file.path)
              ? renderMarkdown(parseFrontmatter(file.content).body, file.path, file.files)
              : null,
          });
          return;
        }
        const detail = readSkillDetail(id, inventoryOpts(opts));
        if (!detail) {
          json(res, 404, { error: "skill not found" });
          return;
        }
        json(res, 200, { ...detail, html: renderMarkdown(detail.body, "SKILL.md", detail.files) });
        return;
      }

      if (method === "POST" && path === "/api/changes") {
        const { name } = body;
        if (typeof name !== "string" || !name) throw new InvalidRequest("name required");
        const item = projectReport(projectDir, undefined, {
          detail: "plan",
          inventory: [],
          projects: [],
          targets: new Set([name]),
        }).skills.find((s) => s.name === name);
        if (!item || item.status !== "update")
          return json(res, 404, { error: "No update available" });
        const { changes } = await import("./operations.ts");
        return json(res, 200, await changes(projectDir, item));
      }
      if (
        method === "POST" &&
        ["/api/remove", "/api/uninstall", "/api/clean-broken-links"].includes(path)
      ) {
        const ids = strings(body.ids, "ids");
        if (ids.length === 0) {
          json(res, 400, { error: "ids required" });
          return;
        }
        if (path === "/api/uninstall") {
          json(res, 200, uninstallSkills(ids, inventoryOpts(opts)));
          return;
        }
        const mode = path === "/api/clean-broken-links" ? "broken-links" : "uninstall";
        json(res, 200, removeInstalledSkills(ids, inventoryOpts(opts), mode));
        return;
      }

      if (method === "POST" && path === "/api/agents") {
        const { id, drawer, enabled } = body;
        if (typeof id !== "string" || typeof drawer !== "string" || typeof enabled !== "boolean")
          return json(res, 400, { error: "id, drawer and enabled required" });
        try {
          setSkillAgent(id, drawer, enabled, inventoryOpts(opts));
        } catch (error) {
          return json(res, 409, { error: (error as Error).message });
        }
        return json(res, 200, { ok: true });
      }

      if (method === "POST" && path === "/api/synced") {
        const ids = new Set(strings(body.ids, "ids"));
        const { enabled } = body;
        if (!ids.size || typeof enabled !== "boolean")
          return json(res, 400, { error: "ids and enabled required" });
        const { skills, homeDir } = scanInstalledSkills(inventoryOpts(opts), {
          ids,
          lock: null,
          includeFiles: false,
        });
        const names = skills
          .filter(
            (s) =>
              pluginName(s.drawer) === "claude.ai" &&
              (s.scope === "system" || projectDir === homeDir),
          )
          .map((s) => s.name);
        if (names.length !== ids.size)
          return json(res, 404, { error: "Skill not found. Reload and try again" });
        try {
          setSyncedSkills(names, enabled, homeDir, projectDir);
        } catch (error) {
          return json(res, 409, { error: (error as Error).message });
        }
        return json(res, 200, { ok: true });
      }

      if (method === "POST" && path === "/api/plugins") {
        const { id, action } = body;
        if (
          typeof id !== "string" ||
          (action !== "enable" && action !== "disable" && action !== "uninstall")
        )
          return json(res, 400, { error: "id and action required" });
        try {
          const home = resolveHomeDir(opts.homeDir);
          await changePlugin(id, action, home, projectDir, opts.runClaude);
        } catch (error) {
          return json(res, 409, { error: (error as Error).message });
        }
        return json(res, 200, { ok: true });
      }

      if (method === "POST" && path === "/api/install") {
        const skills = strings(body.skills, "skills");
        if (skills.length === 0) {
          json(res, 400, { error: "skills required" });
          return;
        }
        const accepted = new Set(strings(body.acceptedReviews ?? [], "acceptedReviews"));
        const registry = loadRegistry();
        for (const skill of skills) {
          const check = securityCheckForSkillPath(skill);
          const entry = check && registry?.skills[check.name];
          if (!entry || entry.skillPath !== skill) {
            return json(res, 400, { error: "Unknown registry skill: " + skill });
          }
          if (
            (check.status === "warning" || check.status === "pending") &&
            !accepted.has(entry.bundleHash)
          ) {
            return json(res, 409, { error: "Review required before installing: " + skill });
          }
        }
        const agents =
          body.agents === undefined ? detectAgents(opts.homeDir) : strings(body.agents, "agents");
        const { installAll } = await import("./operations.ts");
        const result = await installAll(
          skills.map((skill) => ({ skill, sources: [], installed: false })),
          agents,
          { projectDir, keepAgents: true, quiet: true },
        );
        json(res, 200, result);
        return;
      }

      if (method === "GET" && !path.startsWith("/api/")) {
        serveStatic(studioDir, path, res);
        return;
      }

      json(res, 404, { error: "not found" });
    } catch (err) {
      const status = err instanceof InvalidRequest ? err.status : 500;
      if (status === 413) res.shouldKeepAlive = false;
      json(res, status, { error: (err as Error).message || "internal error" });
    } finally {
      if (ownsWrite) {
        writing = false;
        pending.clear();
      }
    }
  };
}

export function createDeskServer(opts: DeskOptions) {
  const token = randomBytes(32).toString("base64url");
  const server = createServer(
    { headersTimeout: 10000, requestTimeout: 15000, maxHeaderSize: 16384 },
    createDeskRequestListener(opts, token),
  );
  // The fragment never enters the HTTP request or the static page.
  return Object.assign(server, {
    deskUrl() {
      const { port } = server.address() as AddressInfo;
      return `http://127.0.0.1:${port}/#session=${token}`;
    },
  });
}

function openBrowser(url: string, projectDir: string): void {
  const platform = process.platform;
  const { file, env } =
    platform === "darwin"
      ? { file: "/usr/bin/open", env: process.env }
      : platform === "win32"
        ? { file: windowsCommand(), env: process.env }
        : resolveTool("xdg-open", projectDir);
  const args = platform === "win32" ? ["/d", "/c", "start", "", url] : [url];
  const child = spawn(file, args, { detached: true, stdio: "ignore", env });
  child.on("error", () => {
    /* The URL is also printed in the terminal. */
  });
  child.unref();
}

export async function startDesk(opts: DeskOptions): Promise<{
  url: string;
  port: number;
  close: () => Promise<void>;
}> {
  const requested = resolveDeskPort(opts.port);
  const server = createDeskServer(opts);

  const listen = (port: number): Promise<number> =>
    new Promise((resolveListen, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.off("error", onError);
        reject(err);
      };
      server.once("error", onError);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", onError);
        resolveListen((server.address() as AddressInfo).port);
      });
    });

  let port = requested;
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      port = await listen(requested + attempt);
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EADDRINUSE" || attempt === 11) throw err;
    }
  }

  const url = server.deskUrl();
  const shouldOpen = opts.open !== false && process.env.AUTOSKILLS_UI_NO_OPEN !== "1";
  if (shouldOpen) {
    try {
      openBrowser(url, opts.projectDir);
    } catch {
      // The URL is also printed in the terminal.
    }
  }

  return {
    url,
    port,
    close: () =>
      new Promise((resolveClose, reject) => {
        server.close((err) => (err ? reject(err) : resolveClose()));
      }),
  };
}

export async function runDesk(opts: DeskOptions): Promise<void> {
  const { url, port } = await startDesk(opts);
  log();
  log(green("   ◆ ") + "Local skills desk");
  log(dim(`   ${url}`));
  if (port !== resolveDeskPort(opts.port)) {
    log(yellow("   Port was busy; bound to the next free one."));
  }
  log(dim("   Listening on 127.0.0.1 only. Press Ctrl+C to stop."));
  log();
  await new Promise(() => {});
}
