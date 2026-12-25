import { afterEach, describe, it } from "node:test";
import { deepStrictEqual, equal, match, ok } from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

import { createDeskServer } from "../desk.ts";
import { skillIdForPath } from "../inventory.ts";
import { _setRegistryDir, loadRegistry } from "../installer.ts";
import type { RegistryEntry } from "../installer.ts";
import { useTmpDir, writeFile } from "./helpers.ts";

function sha256(buf: string | Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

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
  opts: { method?: string; body?: unknown; host?: string } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const payload = opts.body === undefined ? null : JSON.stringify(opts.body);
    const req = request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname + target.search,
        method: opts.method || "GET",
        headers: {
          Host: opts.host || target.host,
          Accept: "application/json",
          ...(payload
            ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
            : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString("utf-8") }),
        );
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function buildRegistry(dir: string, name: string, content: string): void {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, "SKILL.md"), content);
  const hash = sha256(content);
  const entry: RegistryEntry = {
    source: "owner/repo",
    skillPath: `owner/repo/${name}`,
    commitSha: "deadbeef",
    files: ["SKILL.md"],
    sha256: { "SKILL.md": hash },
    bundleHash: sha256(`SKILL.md:${hash}`),
    review: {
      status: "approved",
      flags: [],
      summary: "test",
      model: "test-model",
      promptVersion: "1.0.0",
      reviewedAt: new Date().toISOString(),
    },
  };
  writeFileSync(
    join(dir, "index.json"),
    JSON.stringify(
      {
        version: 1,
        generatedAt: new Date().toISOString(),
        reviewer: { model: "test-model", promptVersion: "1.0.0" },
        skills: { [name]: entry },
      },
      null,
      2,
    ),
  );
}

describe("desk server", () => {
  const tmp = useTmpDir();

  afterEach(() => {
    _setRegistryDir(null);
  });

  async function startDesk(project: string, home: string) {
    const server = createDeskServer({
      projectDir: project,
      homeDir: home,
      open: false,
    });
    const url = await listen(server);
    return {
      url,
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

      const snap = await httpJson(`${desk.url}/api/snapshot`);
      equal(snap.status, 200);
      const data = JSON.parse(snap.body);
      equal(data.projectDir, project);
      ok(data.installed.some((skill: { name: string }) => skill.name === "desk-skill"));
      ok(Array.isArray(data.recommended));

      const skill = data.installed.find((item: { name: string }) => item.name === "desk-skill");
      equal(skill.tokens.description, 5);
      equal(skill.tokens.instructions, data.context.instructions);
      const detail = await httpJson(`${desk.url}/api/skills/${skill.id}`);
      equal(detail.status, 200);
      match(JSON.parse(detail.body).body, /Hello/);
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
      const res = await httpJson(`${desk.url}/api/snapshot`, { host: "example.com" });
      equal(res.status, 403);
    } finally {
      await desk.close();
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
      const snap = await httpJson(`${desk.url}/api/snapshot`);
      const { installed } = JSON.parse(snap.body);
      equal(installed.filter((item: { broken: boolean }) => item.broken).length, 5);
      const ids = [local, global, repaired, replaced].map(skillIdForPath);
      writeFile(repaired + "-target", "SKILL.md", "# Restored");
      unlinkSync(replaced);
      writeFile(replaced, "SKILL.md", "# Replacement");
      const res = await httpJson(`${desk.url}/api/clean-broken-links`, {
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
      const res = await httpJson(`${desk.url}/api/remove`, { method: "POST", body: { ids: [id] } });
      equal(res.status, 200);
      equal(JSON.parse(res.body).removed[0], id);
      equal(existsSync(skillDir), false);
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
    const post = (body: unknown) => httpJson(`${desk.url}/api/agents`, { method: "POST", body });
    try {
      const { library } = JSON.parse((await httpJson(`${desk.url}/api/snapshot`)).body);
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

  it("installs a registry skill through the API", async () => {
    const project = join(tmp.path, "project");
    const home = join(tmp.path, "home");
    const regDir = join(tmp.path, "registry");
    mkdirSync(project, { recursive: true });
    mkdirSync(home, { recursive: true });
    buildRegistry(regDir, "desk-install", "---\nname: desk-install\n---\n# hi\n");
    _setRegistryDir(regDir);

    const desk = await startDesk(project, home);
    try {
      const res = await httpJson(`${desk.url}/api/install`, {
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

  it("requires dashboard confirmation for the exact bundle with a warning or pending review", async () => {
    const regDir = join(tmp.path, "registry");
    buildRegistry(regDir, "example", "# Example");
    _setRegistryDir(regDir);
    const entry = loadRegistry()!.skills.example;
    const desk = await startDesk(tmp.path, tmp.path);
    const install = (acceptedReviews?: string[]) =>
      httpJson(`${desk.url}/api/install`, {
        method: "POST",
        body: { skills: [entry.skillPath], agents: ["universal"], acceptedReviews },
      });
    try {
      entry.review.status = "pending";
      equal((await install()).status, 409);
      entry.review.status = "flagged";
      equal((await install(["old-bundle"])).status, 409);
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
