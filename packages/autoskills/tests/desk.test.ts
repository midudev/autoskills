import { describe, it } from "node:test";
import { deepStrictEqual, equal, match, ok } from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, symlinkSync, unlinkSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

import { createDeskServer } from "../desk.ts";
import { skillIdForPath } from "../inventory.ts";
import { _setRegistryDir, loadRegistry } from "../registry.ts";
import { buildRegistry } from "./registry-fixture.ts";
import { addWorkspace, useTmpDir, writeFile, writePackageJson } from "./helpers.ts";

function listen(server: ReturnType<typeof createDeskServer>): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function httpJson(
  url: string,
  opts: {
    method?: string;
    body?: unknown;
    host?: string;
    headers?: Record<string, string>;
    raw?: string;
    chunkSize?: number;
  } = {},
): Promise<{ status: number; body: string; headers: IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const payload = opts.raw ?? (opts.body === undefined ? null : JSON.stringify(opts.body));
    const req = request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname + target.search,
        method: opts.method || "GET",
        headers: {
          Host: opts.host || target.host,
          Accept: "application/json",
          ...(payload && opts.chunkSize
            ? { "Content-Type": "application/json" }
            : payload
              ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
              : {}),
          ...opts.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf-8"),
          }),
        );
      },
    );
    req.on("error", reject);
    if (payload && opts.chunkSize) {
      const bytes = Buffer.from(payload);
      for (let i = 0; i < bytes.length; i += opts.chunkSize)
        req.write(bytes.subarray(i, i + opts.chunkSize));
    } else if (payload) req.write(payload);
    req.end();
  });
}

describe("desk server", () => {
  const tmp = useTmpDir();

  async function startDesk(project: string, home: string) {
    const server = createDeskServer({
      projectDir: project,
      homeDir: home,
      open: false,
    });
    const url = await listen(server);
    const link = new URL(server.deskUrl());
    equal(link.origin, url);
    const token = new URLSearchParams(link.hash.slice(1)).get("session")!;
    match(token, /^[\w-]{43}$/);
    return {
      url,
      token,
      request(path: string, opts: Parameters<typeof httpJson>[1] = {}) {
        return httpJson(url + path, {
          ...opts,
          headers: { Authorization: "Bearer " + token, ...opts.headers },
        });
      },
      close: () =>
        new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        }),
    };
  }

  it("serves the desk page and a snapshot of installed skills", async () => {
    const project = join(tmp.path, "project");
    const home = join(tmp.path, "home");
    writeFile(
      project,
      ".agents/skills/desk-skill/SKILL.md",
      "---\nname: desk-skill\ndescription: Visible in the desk\n---\n\nHello.\n",
    );
    writeFile(project, "package.json", JSON.stringify({ dependencies: { react: "19.0.0" } }));

    const desk = await startDesk(project, home);
    try {
      const page = await httpJson(`${desk.url}/`);
      equal(page.status, 200);
      match(page.body, /autoskills desk/);
      match(page.headers["content-security-policy"]!, /frame-ancestors 'none'/);
      match(page.headers["content-security-policy"]!, /script-src 'self'/);
      match(page.headers["content-security-policy"]!, /worker-src 'none'/);
      match(page.headers["permissions-policy"]!, /camera=\(\)/);
      equal(page.headers["referrer-policy"], "no-referrer");

      const snap = await desk.request(`/api/snapshot`);
      equal(snap.status, 200);
      const data = JSON.parse(snap.body);
      equal(data.projectDir, project);
      ok(data.installed.some((skill: { name: string }) => skill.name === "desk-skill"));
      ok(Array.isArray(data.recommended));
      equal(snap.headers["cross-origin-resource-policy"], "same-origin");
      equal(snap.headers["cache-control"], "no-store");
      const compact = await desk.request("/api/snapshot?view=desk");
      const view = JSON.parse(compact.body);
      ok(compact.body.length < snap.body.length);
      ok(!("installed" in view));
      deepStrictEqual(view.library, data.library);
      deepStrictEqual(
        view.recommended,
        data.recommended.map((s: { name: string }) => s.name),
      );
      deepStrictEqual(
        view.catalog.map((s: { registryHash: string }) => s.registryHash),
        data.catalog.map((s: { registryHash: string }) => s.registryHash),
      );

      const skill = data.installed.find((item: { name: string }) => item.name === "desk-skill");
      equal(skill.tokens.description, 5);
      equal(skill.tokens.instructions, data.context.instructions);
      const detail = await desk.request(`/api/skills/${skill.id}`);
      equal(detail.status, 200);
      match(JSON.parse(detail.body).body, /Hello/);
      const preview = await desk.request(`/api/skills/${skill.id}?view=desk`);
      const { id, files, html } = JSON.parse(detail.body);
      deepStrictEqual(JSON.parse(preview.body), { id, files, html });
      writeFile(project, ".agents/skills/desk-skill/guide.md", "# Guide");
      writeFile(project, ".agents/skills/desk-skill/example.txt", "Example");
      const path = `/api/skills/${skill.id}/file?view=desk&path=`;
      const guide = JSON.parse((await desk.request(path + "guide.md")).body);
      match(guide.html, /Guide/);
      ok(!("content" in guide));
      equal(JSON.parse((await desk.request(path + "example.txt")).body).content, "Example");
    } finally {
      await desk.close();
    }
  });

  it("keeps every desk session private, including reads and changes", async () => {
    const skill = join(tmp.path, ".agents/skills/sample");
    writeFile(skill, "SKILL.md", "local instructions");
    const desk = await startDesk(tmp.path, tmp.path);
    const other = await startDesk(tmp.path, tmp.path);
    try {
      ok(desk.token !== other.token);
      equal((await httpJson(desk.url + "/api/catalog?name=astro")).status, 401);
      for (const path of ["/", "/desk.js"]) {
        const page = await httpJson(desk.url + path);
        equal(page.status, 200);
        ok(!page.body.includes(desk.token));
      }
      const id = skillIdForPath(skill);
      for (const path of [
        "/api/snapshot",
        "/api/skills/" + id,
        "/api/skills/" + id + "/file?path=SKILL.md",
      ]) {
        const result = await httpJson(desk.url + path);
        equal(result.status, 401);
        ok(!result.body.includes(desk.token));
        ok(!result.body.includes("local instructions"));
        equal(
          (await desk.request(path, { headers: { Authorization: "Bearer " + other.token } }))
            .status,
          401,
        );
      }
      const post = { method: "POST", body: { ids: [id] } };
      equal((await httpJson(desk.url + "/api/remove?session=" + desk.token, post)).status, 401);
      equal((await httpJson(desk.url + "/api/remove", { method: "POST", raw: "{" })).status, 401);
      ok(existsSync(skill));
      equal((await desk.request("/api/snapshot")).status, 200);
    } finally {
      await Promise.all([desk.close(), other.close()]);
    }
  });

  it("keeps review warnings in the summary and returns the same details on demand", async () => {
    const desk = await startDesk(tmp.path, tmp.path);
    try {
      const full = await desk.request("/api/snapshot?view=desk");
      const summary = await desk.request("/api/snapshot?view=summary");
      equal(summary.status, 200);
      ok(summary.body.length < full.body.length);
      const items = JSON.parse(full.body).catalog;
      const data = JSON.parse(summary.body);
      equal(data.catalog.length, items.length);
      for (const [i, item] of data.catalog.entries()) {
        const original = items[i];
        equal(item.name, original.name);
        equal(item.registryHash, original.registryHash);
        equal(item.security.status, original.security.status);
        if (item.security.status !== "ok") deepStrictEqual(item.security, original.security);
        ok(!("scripts" in item));
      }
      const sample = items.find((item: { scripts: string[] }) => item.scripts.length);
      ok(sample);
      const res = await desk.request("/api/catalog?name=" + encodeURIComponent(sample.name));
      equal(res.status, 200);
      equal(res.headers["cache-control"], "no-store");
      const { registryHash, scripts, security } = sample;
      deepStrictEqual(JSON.parse(res.body), { registryHash, scripts, security });
      equal((await desk.request("/api/catalog?name=unknown-test-skill")).status, 404);
    } finally {
      await desk.close();
    }
  });

  it("keeps registry scripts in the summary for a copy outside the shared drawer", async () => {
    const registry = loadRegistry();
    ok(registry);
    const found = Object.entries(registry.skills).find(([, entry]) =>
      entry.files.some((file) => file.endsWith(".sh") || file.endsWith(".py")),
    );
    ok(found);
    writeFile(tmp.path, ".claude/skills/" + found[0] + "/SKILL.md", "# Local copy");
    const desk = await startDesk(tmp.path, tmp.path);
    try {
      const find = async (view: string) =>
        JSON.parse((await desk.request("/api/snapshot?view=" + view)).body).catalog.find(
          (item: { name: string }) => item.name === found[0],
        );
      const item = await find("summary");
      equal(item.status, "external");
      ok(item.scripts.length);
      deepStrictEqual(item, await find("desk"));
    } finally {
      await desk.close();
    }
  });

  it("isolates overlapping views and refreshes the filesystem on the next request", async () => {
    const project = join(tmp.path, "project");
    mkdirSync(project);
    writePackageJson(project, { workspaces: ["apps/*"] });
    for (let i = 0; i < 16; i++) addWorkspace(project, "apps/site-" + i);
    const desk = await startDesk(project, join(tmp.path, "home"));
    try {
      const view = "/api/snapshot?view=desk";
      const [a, b, full] = await Promise.all([
        desk.request(view),
        desk.request(view),
        desk.request("/api/snapshot"),
      ]);
      equal(a.status, 200);
      equal(a.headers["cache-control"], "no-store");
      equal(a.body, b.body);
      ok(!("installed" in JSON.parse(a.body)));
      deepStrictEqual(JSON.parse(full.body).installed, []);
      writeFile(project, ".agents/skills/fresh/SKILL.md", "# Fresh");
      const next = await desk.request(view);
      equal(JSON.parse(next.body).library[0].name, "fresh");
    } finally {
      await desk.close();
    }
  });

  it("rejects non-localhost hosts", async () => {
    const project = join(tmp.path, "project");
    const home = join(tmp.path, "home");
    mkdirSync(project, { recursive: true });
    mkdirSync(home, { recursive: true });
    const desk = await startDesk(project, home);
    try {
      const res = await desk.request(`/api/snapshot`, { host: "example.com" });
      equal(res.status, 403);
      const path = "/api/snapshot";
      for (const host of [
        "localhost:invalid",
        "localhost:100000",
        "127.0.0.1:42",
        "localhost:1:2",
      ]) {
        equal((await desk.request(path, { host })).status, 403);
      }
      equal((await desk.request(path, { host: "[::1]:" + new URL(desk.url).port })).status, 200);
      for (const headers of [
        { Origin: "https://example.test" },
        { "Sec-Fetch-Site": "cross-site" },
        { "Sec-Fetch-Site": "same-site", "Sec-Fetch-Dest": "document" },
      ]) {
        equal((await desk.request(path, { headers })).status, 403);
      }
      equal(
        (
          await desk.request(path, {
            headers: { Origin: desk.url, "Sec-Fetch-Site": "same-origin" },
          })
        ).status,
        200,
      );
    } finally {
      await desk.close();
    }
  });

  it("rejects invalid requests without applying a partial operation or dropping the connection", async () => {
    const project = join(tmp.path, "project");
    const dir = join(project, ".agents/skills/keep");
    writeFile(dir, "SKILL.md", "keep");
    const desk = await startDesk(project, join(tmp.path, "home"));
    try {
      const path = "/api/remove";
      const id = skillIdForPath(dir);
      const method = "POST";
      for (const raw of ["null", "[]", "{", JSON.stringify({ ids: [id, 1] })]) {
        equal((await desk.request(path, { method, raw })).status, 400);
      }
      equal(
        (await desk.request(path, { method, body: { ids: [id], note: "x".repeat(1_000_000) } }))
          .status,
        413,
      );
      equal(
        (
          await desk.request(path, {
            method,
            body: { ids: [id], note: "é".repeat(500_000) },
            chunkSize: 16381,
          })
        ).status,
        413,
      );
      equal(
        (
          await desk.request(path, {
            method,
            body: { ids: [id, 1], note: "é".repeat(10) },
            chunkSize: 1,
          })
        ).status,
        400,
      );
      for (const headers of [
        { Origin: "null" },
        { "Sec-Fetch-Site": "same-site" },
        { "Content-Type": "text/plain" },
      ]) {
        equal((await desk.request(path, { method, body: { ids: [id] }, headers })).status, 403);
      }
      ok(existsSync(dir));
      equal((await httpJson(desk.url + "/")).status, 200);
    } finally {
      await desk.close();
    }
  });

  it("never serves linked assets outside the studio directory", async () => {
    const studioDir = join(tmp.path, "studio");
    writeFile(studioDir, "index.html", "test");
    writeFile(studioDir, "unlisted.json", "{}");
    writeFile(studioDir, "other.js", "test");
    writeFile(tmp.path, "outside.js", "unrelated");
    symlinkSync(join(tmp.path, "outside.js"), join(studioDir, "desk.js"));
    const server = createDeskServer({ projectDir: tmp.path, homeDir: tmp.path, studioDir });
    const url = await listen(server);
    try {
      equal((await httpJson(url + "/desk.js")).status, 404);
      equal((await httpJson(url + "/unlisted.json")).status, 404);
      equal((await httpJson(url + "/other.js")).status, 404);
      equal((await httpJson(url + "/")).status, 200);
    } finally {
      server.close();
    }
  });

  it("cleans only selected broken links and skips repaired or replaced entries", async () => {
    const project = join(tmp.path, "project");
    const home = join(tmp.path, "home");
    const localDir = join(project, ".agents/skills");
    const globalDir = join(home, ".claude/skills");
    mkdirSync(localDir, { recursive: true });
    mkdirSync(globalDir, { recursive: true });
    const local = join(localDir, "missing");
    const global = join(globalDir, "missing");
    const repaired = join(globalDir, "repaired");
    const replaced = join(localDir, "replaced");
    const other = join(project, ".claude/skills/missing");
    mkdirSync(join(project, ".claude/skills"), { recursive: true });
    symlinkSync(local, other);
    for (const link of [local, global, repaired, replaced]) symlinkSync(link + "-target", link);
    const desk = await startDesk(project, home);
    try {
      const snap = await desk.request(`/api/snapshot`);
      const { installed } = JSON.parse(snap.body);
      equal(installed.filter((item: { broken: boolean }) => item.broken).length, 5);
      const ids = [local, global, repaired, replaced].map(skillIdForPath);
      writeFile(repaired + "-target", "SKILL.md", "# Restored");
      unlinkSync(replaced);
      writeFile(replaced, "SKILL.md", "# Replacement");
      const res = await desk.request(`/api/clean-broken-links`, {
        method: "POST",
        body: { ids },
      });
      equal(res.status, 200);
      const result = JSON.parse(res.body);
      deepStrictEqual(result.removed, ids.slice(0, 2));
      deepStrictEqual(
        result.errors.map((e: { id: string }) => e.id),
        ids.slice(2),
      );
      equal(lstatSync(local, { throwIfNoEntry: false }), undefined);
      equal(lstatSync(global, { throwIfNoEntry: false }), undefined);
      ok(lstatSync(other).isSymbolicLink());
      ok(lstatSync(repaired).isSymbolicLink());
      ok(existsSync(join(repaired, "SKILL.md")));
      ok(existsSync(join(replaced, "SKILL.md")));
    } finally {
      await desk.close();
    }
  });

  it("removes an installed skill through the API", async () => {
    const project = join(tmp.path, "project");
    const home = join(tmp.path, "home");
    const skillDir = join(project, ".agents", "skills", "remove-me");
    writeFile(skillDir, "SKILL.md", "---\nname: remove-me\n---\n");
    const id = skillIdForPath(skillDir);

    const desk = await startDesk(project, home);
    try {
      const res = await desk.request(`/api/remove`, { method: "POST", body: { ids: [id] } });
      equal(res.status, 200);
      equal(JSON.parse(res.body).removed[0], id);
      equal(existsSync(skillDir), false);
    } finally {
      await desk.close();
    }
  });

  it("only applies synced preferences to skills from the home account", async () => {
    const project = join(tmp.path, "project");
    const home = join(tmp.path, "home");
    const folder = ".claude/skills/synced/account/sample";
    for (const root of [project, home]) writeFile(root, folder + "/SKILL.md", "# Demo");
    const desk = await startDesk(project, home);
    try {
      const post = (root: string) =>
        desk.request("/api/synced", {
          method: "POST",
          body: { ids: [skillIdForPath(join(root, folder))], enabled: false },
        });
      equal((await post(project)).status, 404);
      ok(!existsSync(join(home, ".claude/settings.json")));
      equal((await post(home)).status, 200);
      ok(existsSync(join(home, ".claude/settings.json")));
    } finally {
      await desk.close();
    }
  });

  it("turns agents on and off through the API", async () => {
    const project = join(tmp.path, "project");
    const home = join(tmp.path, "home");
    mkdirSync(join(home, ".claude"), { recursive: true });
    const dir = join(project, ".agents/skills/seo");
    writeFile(dir, "SKILL.md", "---\nname: seo\n---\n");
    const link = join(project, ".claude/skills/seo");
    const desk = await startDesk(project, home);
    const post = (body: unknown) => desk.request(`/api/agents`, { method: "POST", body });
    try {
      const { library } = JSON.parse((await desk.request(`/api/snapshot`)).body);
      const [{ id }] = library;
      equal((await post({ id, drawer: ".claude", enabled: true })).status, 200);
      ok(lstatSync(link).isSymbolicLink());
      equal((await post({ id, drawer: ".claude", enabled: false })).status, 200);
      equal(lstatSync(link, { throwIfNoEntry: false }), undefined);
      equal((await post({ id, drawer: ".claude" })).status, 400);
      equal((await post({ id, drawer: ".agents", enabled: false })).status, 409);
      ok(existsSync(join(dir, "SKILL.md")));
    } finally {
      await desk.close();
    }
  });

  it("installs a registry skill through the API", async (t) => {
    const project = join(tmp.path, "project");
    const home = join(tmp.path, "home");
    const regDir = join(tmp.path, "registry");
    mkdirSync(project, { recursive: true });
    mkdirSync(home, { recursive: true });
    buildRegistry(regDir, [
      {
        name: "desk-install",
        source: "owner/repo",
        files: { "SKILL.md": "---\nname: desk-install\n---\n# hi\n" },
      },
    ]);
    _setRegistryDir(regDir);
    t.after(() => _setRegistryDir(null));

    const desk = await startDesk(project, home);
    try {
      const res = await desk.request(`/api/install`, {
        method: "POST",
        body: { skills: ["owner/repo/desk-install"], agents: ["universal"] },
      });
      equal(res.status, 200, res.body);
      const result = JSON.parse(res.body);
      equal(result.installed, 1);
      ok(existsSync(join(project, ".agents", "skills", "desk-install", "SKILL.md")));
    } finally {
      await desk.close();
    }
  });

  it("requires dashboard confirmation for the exact bundle with a warning or pending review", async (t) => {
    const regDir = join(tmp.path, "registry");
    buildRegistry(regDir, [
      { name: "example", source: "owner/repo", files: { "SKILL.md": "# Example" } },
    ]);
    _setRegistryDir(regDir);
    t.after(() => _setRegistryDir(null));
    const entry = loadRegistry()!.skills.example;
    const desk = await startDesk(tmp.path, tmp.path);
    const install = (acceptedReviews?: string[]) =>
      desk.request(`/api/install`, {
        method: "POST",
        body: { skills: [entry.skillPath], agents: ["universal"], acceptedReviews },
      });
    try {
      entry.review.status = "pending";
      equal((await install()).status, 409);
      entry.review.status = "flagged";
      equal((await install(["old-bundle"])).status, 409);
      const unknownAgent = await desk.request("/api/install", {
        method: "POST",
        body: {
          skills: [entry.skillPath],
          agents: ["unknown"],
          acceptedReviews: [entry.bundleHash],
        },
      });
      equal(unknownAgent.status, 400);
      ok(!existsSync(join(tmp.path, "skills-lock.json")));
      const res = await install([entry.bundleHash]);
      equal(res.status, 200, res.body);
      equal(JSON.parse(res.body).installed, 1);
    } finally {
      await desk.close();
    }
  });

  it("does not serve files outside the studio directory", async () => {
    const project = join(tmp.path, "project");
    const home = join(tmp.path, "home");
    mkdirSync(project, { recursive: true });
    const desk = await startDesk(project, home);
    try {
      const res = await httpJson(`${desk.url}/../package.json`);
      equal(res.status, 404);
    } finally {
      await desk.close();
    }
  });
});
