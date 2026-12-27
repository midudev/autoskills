import { afterEach, beforeEach, describe, it } from "node:test";
import { ok, equal, deepEqual, throws, rejects, match } from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

import {
  agentFolderFor,
  installAll,
  installSkill,
  securityCheckForEntry,
  securityCheckForSkillPath,
  verifyRegistryEntry,
  _setRegistryDir,
} from "../installer.ts";
import type { RegistryEntry } from "../installer.ts";
import { useTmpDir, writeFile, writeJson } from "./helpers.ts";
import { MIN_PACK_FILES, packBundle, unpackBundle } from "../bundles.ts";
import { manifestFiles, registryPath } from "../registry-files.ts";
import { clearAutoskillsCache, readCachedPack } from "../cache.ts";
import { inspectBundle } from "../integrity.ts";
import { responseBytes } from "../downloads.ts";
import { gzipSync } from "node:zlib";

const PACKAGE_VERSION = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf-8"),
).version as string;

function sha256(buf: string | Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function bundleHashOf(entry: { files: string[]; sha256: Record<string, string> }): string {
  return sha256(
    entry.files
      .map((f) => `${f}:${entry.sha256[f]}`)
      .sort()
      .join("\n"),
  );
}

interface FakeSkill {
  name: string;
  source: string;
  files: Record<string, string>;
  review?: RegistryEntry["review"];
  securityCheck?: RegistryEntry["securityCheck"];
}

function buildRegistry(dir: string, skills: FakeSkill[]): void {
  mkdirSync(dir, { recursive: true });
  const manifest: Record<string, unknown> = {
    version: 1,
    generatedAt: new Date().toISOString(),
    reviewer: { model: "test-model", promptVersion: "1.0.0" },
    skills: {} as Record<string, RegistryEntry>,
  };
  for (const skill of skills) {
    const shaMap: Record<string, string> = {};
    for (const [rel, content] of Object.entries(skill.files)) {
      const p = join(dir, skill.name, rel);
      mkdirSync(join(dir, skill.name, rel.split("/").slice(0, -1).join("/") || "."), {
        recursive: true,
      });
      writeFileSync(p, content);
      shaMap[rel] = sha256(content);
    }
    const entry: RegistryEntry = {
      source: skill.source,
      skillPath: `${skill.source}/${skill.name}`,
      commitSha: "deadbeef",
      files: Object.keys(skill.files).sort(),
      sha256: shaMap,
      bundleHash: bundleHashOf({ files: Object.keys(skill.files).sort(), sha256: shaMap }),
      review: skill.review || {
        status: "approved",
        flags: [],
        summary: "test",
        model: "test-model",
        promptVersion: "1.0.0",
        reviewedAt: new Date().toISOString(),
      },
      securityCheck: skill.securityCheck,
    };
    (manifest.skills as Record<string, RegistryEntry>)[skill.name] = entry;
  }
  writeFileSync(join(dir, "index.json"), JSON.stringify(manifest, null, 2));
}

function fetchFromRegistry(regDir: string): typeof fetch {
  return (async (url: string | URL | Request) => {
    const href = typeof url === "string" || url instanceof URL ? String(url) : url.url;
    const pathname = new URL(href).pathname;
    const marker = "/skills-registry/";
    const idx = pathname.indexOf(marker);
    if (idx === -1) {
      return new Response("not found", { status: 404, statusText: "Not Found" });
    }
    const rel = decodeURIComponent(pathname.slice(idx + marker.length));
    const filePath = join(regDir, ...rel.split("/"));
    if (!existsSync(filePath)) {
      return new Response("not found", { status: 404, statusText: "Not Found" });
    }
    return new Response(readFileSync(filePath));
  }) as typeof fetch;
}

describe("agentFolderFor", () => {
  it("maps claude-code to .claude", () => {
    equal(agentFolderFor("claude-code"), ".claude");
  });
  it("maps junie to .junie", () => {
    equal(agentFolderFor("junie"), ".junie");
  });
  it("maps codebuddy to .codebuddy", () => {
    equal(agentFolderFor("codebuddy"), ".codebuddy");
  });
  it("does not map codex to a legacy .codex folder", () => {
    equal(agentFolderFor("codex"), null);
  });
  it("returns null for unknown agents", () => {
    equal(agentFolderFor("nope"), null);
  });
});

describe("verifyRegistryEntry", () => {
  const tmp = useTmpDir();

  it("returns ok when hashes match", () => {
    const regDir = join(tmp.path, "registry");
    buildRegistry(regDir, [
      { name: "my-skill", source: "owner/repo", files: { "SKILL.md": "# hi" } },
    ]);
    _setRegistryDir(regDir);
    const manifest = JSON.parse(readFileSync(join(regDir, "index.json"), "utf-8"));
    const verdict = verifyRegistryEntry("my-skill", manifest.skills["my-skill"], regDir);
    ok(verdict.ok);
  });

  it("detects tampered file via hash mismatch", () => {
    const regDir = join(tmp.path, "registry");
    buildRegistry(regDir, [
      { name: "my-skill", source: "owner/repo", files: { "SKILL.md": "# hi" } },
    ]);
    writeFileSync(join(regDir, "my-skill", "SKILL.md"), "# tampered");
    _setRegistryDir(regDir);
    const manifest = JSON.parse(readFileSync(join(regDir, "index.json"), "utf-8"));
    const verdict = verifyRegistryEntry("my-skill", manifest.skills["my-skill"], regDir);
    ok(!verdict.ok);
    ok(verdict.reason?.includes("hash mismatch"));
  });

  it("detects missing file listed in manifest", () => {
    const regDir = join(tmp.path, "registry");
    buildRegistry(regDir, [
      { name: "my-skill", source: "owner/repo", files: { "SKILL.md": "# hi" } },
    ]);
    _setRegistryDir(regDir);
    const manifest = JSON.parse(readFileSync(join(regDir, "index.json"), "utf-8"));
    const entry = manifest.skills["my-skill"];
    entry.files.unshift("references/MISSING.md");
    entry.sha256["references/MISSING.md"] = "0".repeat(64);
    const verdict = verifyRegistryEntry("my-skill", entry, regDir);
    ok(!verdict.ok);
    ok(verdict.reason?.includes("missing"));
  });
});

describe("verified bundles", () => {
  const tmp = useTmpDir();
  const env = process.env;
  const cache = () => join(tmp.path, "cache");
  beforeEach(() => {
    process.env = { ...env, AUTOSKILLS_CACHE_DIR: cache(), GITHUB_TOKEN: "fixture-token" };
    delete process.env.AUTOSKILLS_REGISTRY_BASE_URL;
  });
  afterEach(() => {
    process.env = env;
    _setRegistryDir(null);
  });

  function fixture(fileCount = 9) {
    const registry = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    const registryDir = join(tmp.path, "manifest-only");
    const files: Record<string, string> = { "SKILL.md": "# Hello\r\n" };
    for (let i = 0; i < fileCount - 1; i++) files["notes/" + i + ".md"] = "page " + i;
    buildRegistry(registry, [{ name: "test", source: "owner/repo", files }]);
    _setRegistryDir(registry);
    const entry: RegistryEntry = JSON.parse(readFileSync(join(registry, "index.json"), "utf8"))
      .skills.test;
    const packed = packBundle(registry, "test", entry);
    return { entry, registry, projectDir, registryDir, packed };
  }

  it("uses a single request even for the smallest multi-file skill", async () => {
    const { entry, registryDir, projectDir, packed } = fixture(2);
    equal(entry.files.length, MIN_PACK_FILES);
    const urls: string[] = [];
    const result = await installSkill(entry.skillPath, [], {
      projectDir,
      registryDir,
      fetchImpl: (async (url) => {
        urls.push(String(url));
        return new Response(packed);
      }) as typeof fetch,
    });
    ok(result.success, result.output);
    deepEqual(urls, ["https://autoskills.sh/bundles/v1/" + entry.bundleHash + ".bin"]);
    equal(inspectBundle(join(projectDir, ".agents/skills/test"))?.hash, entry.bundleHash);
  });

  it("uses one credential-free request and rechecks cached bytes offline across CLI versions", async () => {
    const { entry, registry, packed, projectDir, registryDir } = fixture();
    const requests: string[] = [];
    const opts = {
      projectDir,
      registryDir,
      fetchImpl: (async (url, init) => {
        requests.push(String(url));
        equal(init?.redirect, "error");
        equal(new Headers(init?.headers).get("authorization"), null);
        ok(init?.signal);
        return new Response(packed);
      }) as typeof fetch,
    };
    writeJson(projectDir, "skills-lock.json", { version: 2, skills: {} });
    const installed = await installSkill(entry.skillPath, [], opts);
    ok(installed.success, installed.output);
    deepEqual(requests, ["https://autoskills.sh/bundles/v1/" + entry.bundleHash + ".bin"]);
    const dir = join(projectDir, ".agents/skills/test");
    equal(inspectBundle(dir)?.hash, entry.bundleHash);
    const lock = join(projectDir, "skills-lock.json");
    const original = readFileSync(lock, "utf8");
    rmSync(dir, { recursive: true });
    buildRegistry(registry, [
      { name: "test", source: "owner/repo", files: { "SKILL.md": "updated" } },
    ]);
    _setRegistryDir(registry);
    const frozen = await installSkill(entry.skillPath, [], { ...opts, frozen: true });
    ok(frozen.success, frozen.output);
    equal(readFileSync(lock, "utf8"), original);
    ok((await installSkill(entry.skillPath, [], { projectDir })).success);
    ok((await installSkill(entry.skillPath, [], { ...opts, restore: true })).success);
    equal(inspectBundle(dir)?.hash, entry.bundleHash);
    equal(requests.length, 1);
    writeFile(cache(), entry.bundleHash + "/.pack-v1-test", "corrupt");
    equal(readCachedPack("test", entry.bundleHash), null);
  });

  it("keeps historical notes and never treats incomplete or contradictory reviews as safe", () => {
    const { entry } = fixture();
    const review = { ...entry.review, flags: ["review note"] };
    const securityCheck = {
      status: "ok" as const,
      summary: "review",
      findings: ["review note"],
      checkedAt: "today",
    };
    const check = (status: RegistryEntry["review"]["status"], model: string) =>
      securityCheckForEntry("test", {
        ...entry,
        review: { ...review, status, model },
        securityCheck,
      });
    equal(check("approved", "test").status, "ok");
    equal(check("approved", "").status, "pending");
    equal(check("pending", "none").status, "pending");
    equal(check("flagged", "test").status, "warning");
    deepEqual(check("flagged", "test").findings, ["review note"]);
    equal(
      securityCheckForEntry("test", {
        ...entry,
        review: { ...review, summary: null } as unknown as RegistryEntry["review"],
      }).status,
      "pending",
    );
  });

  it("rejects malformed, oversized and modified records, including trailing bytes", async () => {
    const { entry } = fixture();
    const files = manifestFiles("test", entry);
    for (const raw of [Buffer.alloc(1), Buffer.from([255, 255, 255, 255]), Buffer.alloc(4)]) {
      throws(() => unpackBundle(gzipSync(raw), files));
    }
    throws(() => unpackBundle(gzipSync("extra"), new Map()), /Unexpected data/);
    await rejects(responseBytes(new Response("1234"), 3), /too large/);
    await rejects(
      responseBytes(new Response("", { headers: { "Content-Length": "10" } }), 3),
      /too large/,
    );
    equal((await responseBytes(new Response("123"), 3)).toString(), "123");
  });

  it("preserves edits to the same skill or pin made while downloading", async () => {
    const { entry, projectDir, registryDir, packed } = fixture();
    const path = ".agents/skills/test/SKILL.md";
    for (const edit of ["file", "pin", "version"]) {
      const dir = join(projectDir, edit);
      writeJson(dir, "skills-lock.json", { version: 1, skills: {} });
      const lock = {
        version: edit === "version" ? 2 : 1,
        skills: edit === "pin" ? { test: { source: "other/source", sourceType: "github" } } : {},
      };
      process.env.AUTOSKILLS_CACHE_DIR = join(cache(), edit);
      const result = await installSkill(entry.skillPath, [], {
        projectDir: dir,
        registryDir,
        fetchImpl: (async () => {
          writeJson(dir, "skills-lock.json", lock);
          if (edit === "file") writeFile(dir, path, "my changes");
          return new Response(packed);
        }) as typeof fetch,
      });
      ok(!result.success, edit);
      match(result.output, /changed during installation/);
      deepEqual(JSON.parse(readFileSync(join(dir, "skills-lock.json"), "utf8")), lock);
      if (edit === "file") equal(readFileSync(join(dir, path), "utf8"), "my changes");
      else ok(!existsSync(join(dir, path)));
    }
  });

  it("checks agent destinations before any download and again before publication", async () => {
    const { entry, projectDir, registryDir, packed } = fixture();
    const skill = ".claude/skills/test/SKILL.md";
    for (const phase of ["before", "during"]) {
      const dir = join(projectDir, phase);
      if (phase === "before") writeFile(dir, skill, "keep me");
      let requests = 0;
      const result = await installSkill(entry.skillPath, ["claude-code"], {
        projectDir: dir,
        registryDir,
        fetchImpl: (async () => {
          requests++;
          if (phase === "during") writeFile(dir, skill, "keep me");
          return new Response(packed);
        }) as typeof fetch,
      });
      ok(!result.success, phase);
      match(result.output, /Existing agent skill protected/);
      equal(requests, phase === "before" ? 0 : 1);
      equal(readFileSync(join(dir, skill), "utf8"), "keep me");
      ok(!existsSync(join(dir, ".agents/skills/test")));
      ok(!existsSync(join(dir, "skills-lock.json")));
    }
  });

  it("only accepts an existing agent link that resolves to the managed skill", async () => {
    const { entry, projectDir } = fixture();
    const first = await installSkill(entry.skillPath, [], { projectDir });
    ok(first.success, first.output);
    const shared = join(projectDir, ".agents/skills");
    const agent = join(projectDir, ".claude/skills");
    const other = join(projectDir, "other/subdir");
    mkdirSync(other, { recursive: true });
    mkdirSync(agent, { recursive: true });
    writeFile(projectDir, "other/test/SKILL.md", "unrelated");
    symlinkSync(other, join(shared, "nested"), "junction");
    const path = join(agent, "test");
    symlinkSync("../../.agents/skills/nested/../test", path, "dir");
    const actual = realpathSync.native(path);
    const managed = realpathSync.native(join(shared, "test"));
    const result = await installSkill(entry.skillPath, ["claude-code"], { projectDir });
    equal(result.success, actual === managed);
    if (actual !== managed) match(result.output, /Existing agent skill protected/);
    equal(realpathSync.native(path), actual);
    equal(readFileSync(join(projectDir, "other/test/SKILL.md"), "utf8"), "unrelated");
  });

  it("counts streamed bytes even with empty chunks and an inaccurate content length", async () => {
    const source = Buffer.from("0123456789".repeat(250));
    const response = () => {
      let i = 0;
      return new Response(
        new ReadableStream({
          pull(controller) {
            if (i >= source.length) return controller.close();
            if (i === 0) controller.enqueue(new Uint8Array());
            controller.enqueue(source.subarray(i, i + 7));
            i += 7;
          },
        }),
        { headers: { "content-length": "1" } },
      );
    };
    deepEqual(await responseBytes(response(), source.length), source);
    await rejects(responseBytes(response(), source.length - 1), /too large/);
  });

  it("merges unrelated pins and makes a repeat frozen install read-only", async () => {
    const { entry, projectDir, registryDir, packed } = fixture();
    const other = { source: "owner/external", sourceType: "github", computedHash: "other" };
    const lockPath = join(projectDir, "skills-lock.json");
    const drawer = join(projectDir, ".agents/skills");
    writeJson(projectDir, "skills-lock.json", { version: 2, skills: {} });
    const result = await installSkill(entry.skillPath, [], {
      projectDir,
      registryDir,
      fetchImpl: (async () => {
        writeJson(projectDir, "skills-lock.json", { version: 2, skills: { other } });
        return new Response(packed);
      }) as typeof fetch,
    });
    ok(result.success, result.output);
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    deepEqual(lock.skills.other, other);
    equal(lock.skills.test.bundleHash, entry.bundleHash);
    for (const path of [lockPath, drawer]) utimesSync(path, 1, 1);
    const repeat = await installSkill(entry.skillPath, [], { projectDir, frozen: true });
    ok(repeat.success, repeat.output);
    for (const path of [lockPath, drawer]) equal(statSync(path).mtimeMs, 1000);
  });

  it("falls back to verified raw files when the compressed response is invalid", async () => {
    const { entry, registry, projectDir, registryDir } = fixture();
    const requests: string[] = [];
    const install = await installSkill(entry.skillPath, [], {
      projectDir,
      registryDir,
      fetchImpl: (async (url, init) => {
        requests.push(String(url));
        if (requests.length === 1) return new Response(gzipSync(Buffer.alloc(4)));
        equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-token");
        return fetchFromRegistry(registry)(url);
      }) as typeof fetch,
    });
    ok(install.success, install.output);
    equal(requests.length, entry.files.length + 1);
    equal(inspectBundle(join(projectDir, ".agents/skills/test"))?.hash, entry.bundleHash);
  });

  it("keeps mirror requests unauthenticated and publishes no partial downloads", async () => {
    const { entry, registry, projectDir, registryDir } = fixture();
    const seen: string[] = [];
    const result = await installSkill(entry.skillPath, [], {
      registryDir,
      projectDir,
      registryBaseUrl: "https://mirror.githubusercontent.com/skills-registry",
      fetchImpl: (async (url, init) => {
        equal(init?.redirect, "error");
        equal(new Headers(init?.headers).get("authorization"), null);
        seen.push(String(url));
        return String(url).endsWith("0.md")
          ? new Response("wrong")
          : fetchFromRegistry(registry)(url);
      }) as typeof fetch,
    });
    ok(!result.success);
    match(result.output, /hash mismatch/);
    ok(seen.length && seen.every((url) => url.startsWith("https://mirror.githubusercontent.com/")));
    ok(!existsSync(join(cache(), entry.bundleHash, "test")));
    ok(!existsSync(join(projectDir, "skills-lock.json")));
  });

  it("refuses ambiguous paths, conflicting names and invalid pins before any download", async () => {
    const { entry, projectDir, registry, registryDir } = fixture();
    for (const file of [
      "../note",
      "a\\..\\b",
      "C:\\file",
      "file:stream",
      "/root",
      "//remote",
      ".git/config",
      "a//b",
      "notes/CON.txt",
      "notes/\u202eexample.txt",
      "a.",
      "a\0b",
    ]) {
      throws(() => registryPath(file), /Invalid registry path/);
    }
    for (const files of [
      ["a", "A"],
      ["file", "file/test"],
      ["a\\b", "a/b"],
    ]) {
      throws(() =>
        manifestFiles("test", {
          ...entry,
          files,
          sha256: Object.fromEntries(files.map((file) => [file, sha256("data")])),
        }),
      );
    }
    let fetched = false;
    for (const bundleHash of ["../other", "0".repeat(64)]) {
      writeJson(registry, "index.json", { skills: { test: { ...entry, bundleHash } } });
      _setRegistryDir(registry);
      const result = await installSkill(entry.skillPath, [], {
        projectDir,
        registryDir,
        fetchImpl: (async () => {
          fetched = true;
          return new Response();
        }) as typeof fetch,
      });
      ok(!result.success);
    }
    equal(fetched, false);
    ok(!existsSync(projectDir));
    ok(!existsSync(cache()));
  });

  it("rejects symlinks in registry entries and cache directories and preserves unrelated data", async () => {
    const { entry, projectDir, registry, registryDir } = fixture();
    const outside = join(tmp.path, "other");
    writeFile(outside, "notes.txt", "keep");
    rmSync(join(registry, "test/notes"), { recursive: true });
    symlinkSync(outside, join(registry, "test/notes"), "junction");
    ok(!verifyRegistryEntry("test", entry, registry).ok);
    mkdirSync(cache());
    symlinkSync(outside, join(cache(), entry.bundleHash), "junction");
    const result = await installSkill(entry.skillPath, [], { projectDir, registryDir });
    match(result.output, /Unsafe cache/);
    throws(() => clearAutoskillsCache(), /unrelated/);
    process.env.AUTOSKILLS_CACHE_DIR = outside;
    throws(() => clearAutoskillsCache(), /unrelated/);
    equal(readFileSync(join(outside, "notes.txt"), "utf8"), "keep");
  });

  it("validates the entire cache before deleting any old bundles or packed downloads", () => {
    const { entry } = fixture();
    mkdirSync(cache());
    ok(!clearAutoskillsCache().removed);
    ok(existsSync(cache()));
    const packed = entry.bundleHash + "/.pack-v1-test";
    const document = "b".repeat(64) + "/project/notes.txt";
    writeFile(cache(), packed, "cache");
    writeFile(cache(), document, "keep");
    throws(() => clearAutoskillsCache(), /unrelated/);
    equal(readFileSync(join(cache(), packed), "utf8"), "cache");
    equal(readFileSync(join(cache(), document), "utf8"), "keep");
    rmSync(join(cache(), "b".repeat(64)), { recursive: true });
    ok(clearAutoskillsCache().removed);
    ok(!existsSync(cache()));
  });
});

describe("installSkill", () => {
  const tmp = useTmpDir();

  it("copies files to .agents/skills/<name> and updates lock", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [
      {
        name: "hello-skill",
        source: "owner/repo",
        files: { "SKILL.md": "# hello", "references/notes.md": "notes" },
      },
    ]);
    _setRegistryDir(regDir);

    const result = await installSkill("owner/repo/hello-skill", [], {
      projectDir,
      registryDir: regDir,
      registryBaseUrl: "https://example.test/skills-registry",
      fetchImpl: fetchFromRegistry(regDir),
    });

    ok(result.success, result.output);
    ok(existsSync(join(projectDir, ".agents", "skills", "hello-skill", "SKILL.md")));
    ok(existsSync(join(projectDir, ".agents", "skills", "hello-skill", "references", "notes.md")));

    const lock = JSON.parse(readFileSync(join(projectDir, "skills-lock.json"), "utf-8"));
    equal(lock.skills["hello-skill"].source, "owner/repo");
    equal(lock.skills["hello-skill"].sourceType, "autoskills-registry");
    ok(typeof lock.skills["hello-skill"].computedHash === "string");
  });

  it("returns the persisted security check after installing a skill", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [
      {
        name: "warning-skill",
        source: "owner/repo",
        files: { "SKILL.md": "# warning" },
        securityCheck: {
          status: "warning",
          findings: ["external URL needs review"],
          summary: "External URLs should be reviewed.",
          checkedAt: new Date().toISOString(),
        },
      },
    ]);
    _setRegistryDir(regDir);

    const result = await installSkill("owner/repo/warning-skill", [], {
      projectDir,
      registryDir: regDir,
    });

    ok(result.success, result.output);
    deepEqual(result.securityCheck, {
      name: "warning-skill",
      status: "warning",
      summary: "External URLs should be reviewed.",
      findings: ["external URL needs review"],
    });
  });

  it("falls back to review metadata when securityCheck is missing", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [
      {
        name: "review-skill",
        source: "owner/repo",
        files: { "SKILL.md": "# review" },
        review: {
          status: "flagged",
          flags: ["broad shell command"],
          summary: "Contains a broad shell command.",
          model: "test-model",
          promptVersion: "1.0.0",
          reviewedAt: new Date().toISOString(),
        },
      },
    ]);
    _setRegistryDir(regDir);

    const result = await installSkill("owner/repo/review-skill", [], {
      projectDir,
      registryDir: regDir,
    });

    ok(result.success, result.output);
    deepEqual(result.securityCheck, {
      name: "review-skill",
      status: "warning",
      summary: "Contains a broad shell command.",
      findings: ["broad shell command"],
    });
  });

  it("returns security checks from the registry before installing", () => {
    const regDir = join(tmp.path, "registry");
    buildRegistry(regDir, [
      {
        name: "offer-warning-skill",
        source: "owner/repo",
        files: { "SKILL.md": "# warning" },
        securityCheck: {
          status: "warning",
          findings: ["manual review"],
          summary: "Needs manual review.",
          checkedAt: new Date().toISOString(),
        },
      },
    ]);
    _setRegistryDir(regDir);

    deepEqual(securityCheckForSkillPath("owner/repo/offer-warning-skill"), {
      name: "offer-warning-skill",
      status: "warning",
      summary: "Needs manual review.",
      findings: ["manual review"],
    });
  });

  it("keeps the info severity of security notes from the registry", () => {
    const regDir = join(tmp.path, "registry");
    buildRegistry(regDir, [
      {
        name: "noted-skill",
        source: "owner/repo",
        files: { "SKILL.md": "# noted" },
        securityCheck: {
          status: "info",
          findings: ["Optional feedback command runs a vendor npm package"],
          summary: "Standard vendor documentation.",
          checkedAt: new Date().toISOString(),
        },
      },
    ]);
    _setRegistryDir(regDir);

    equal(securityCheckForSkillPath("owner/repo/noted-skill")?.status, "info");
  });

  it("collects security checks when installing multiple skills", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [
      { name: "first-skill", source: "owner/repo", files: { "SKILL.md": "# first" } },
      {
        name: "second-skill",
        source: "owner/repo",
        files: { "SKILL.md": "# second" },
        securityCheck: {
          status: "warning",
          findings: ["manual review"],
          summary: "Needs manual review.",
          checkedAt: new Date().toISOString(),
        },
      },
    ]);
    _setRegistryDir(regDir);

    const result = await installAll(
      [
        { skill: "owner/repo/first-skill", sources: [], installed: false },
        { skill: "owner/repo/second-skill", sources: [], installed: false },
      ],
      [],
      { projectDir, registryDir: regDir },
    );

    equal(result.installed, 2);
    deepEqual(result.securityChecks.map((check) => check.name).sort(), [
      "first-skill",
      "second-skill",
    ]);
    equal(result.securityChecks.find((check) => check.name === "second-skill")?.status, "warning");
  });

  it("rolls back a batch and its agent links if the lock cannot be replaced", async () => {
    const registryDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    const names = ["first", "second"];
    const entries = names.map((name) => ({
      name,
      source: "owner/repo",
      files: { "SKILL.md": name },
    }));
    buildRegistry(registryDir, entries);
    _setRegistryDir(registryDir);
    const lock = { version: 2, skills: { external: { sourceType: "github", computedHash: "" } } };
    writeJson(projectDir, "skills-lock.json", lock);
    writeFile(projectDir, "skills-lock.json.autoskills.tmp", "other writer");
    const result = await installAll(
      names.map((name) => ({ skill: "owner/repo/" + name, sources: [], installed: false })),
      ["claude-code"],
      { projectDir, registryDir, quiet: true },
    );
    equal(result.installed, 0);
    equal(result.failed, 2);
    equal(result.securityChecks.length, 0);
    deepEqual(readdirSync(join(projectDir, ".agents/skills")), []);
    deepEqual(readdirSync(join(projectDir, ".claude/skills")), []);
    equal(
      readFileSync(join(projectDir, "skills-lock.json.autoskills.tmp"), "utf8"),
      "other writer",
    );
    equal(readFileSync(join(projectDir, "skills-lock.json"), "utf8"), JSON.stringify(lock));
  });

  it("commits independent successes and preserves a pin edited during batch preparation", async () => {
    const registryDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    const names = ["first", "second", "third"];
    buildRegistry(
      registryDir,
      names.map((name) => ({ name, source: "owner/repo", files: { "SKILL.md": name } })),
    );
    _setRegistryDir(registryDir);
    writeJson(projectDir, "skills-lock.json", { version: 2, skills: {} });
    const second = { sourceType: "github", source: "another/owner", computedHash: "" };
    let prepared = 0;
    const result = await installAll(
      names.map((name) => ({ skill: "owner/repo/" + name, sources: [], installed: false })),
      [],
      {
        projectDir,
        registryDir,
        quiet: true,
        onTrace(message) {
          if (message.startsWith("verified bundle:") && ++prepared === names.length)
            writeJson(projectDir, "skills-lock.json", { version: 2, skills: { second } });
        },
      },
    );
    equal(result.installed, 2);
    equal(result.failed, 1);
    equal(result.errors[0].name, "owner/repo/second");
    deepEqual(readdirSync(join(projectDir, ".agents/skills")).sort(), ["first", "third"]);
    const current = JSON.parse(readFileSync(join(projectDir, "skills-lock.json"), "utf8"));
    deepEqual(Object.keys(current.skills), names);
    deepEqual(current.skills.second, second);
    equal(current.version, 2);
  });

  it("installs from the local registry without fetching", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [
      { name: "local-skill", source: "owner/repo", files: { "SKILL.md": "# local" } },
    ]);
    _setRegistryDir(regDir);

    const result = await installSkill("owner/repo/local-skill", [], {
      projectDir,
      registryDir: regDir,
      fetchImpl: (async () => {
        throw new Error("unexpected fetch");
      }) as typeof fetch,
    });

    ok(result.success, result.output);
    equal(
      readFileSync(join(projectDir, ".agents", "skills", "local-skill", "SKILL.md"), "utf-8"),
      "# local",
    );
  });

  it("skips downloads when the installed skill already matches the manifest", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [
      {
        name: "cached-skill",
        source: "owner/repo",
        files: { "SKILL.md": "# cached" },
        securityCheck: {
          status: "warning",
          findings: ["reinstall warning"],
          summary: "Reinstalled skill needs review.",
          checkedAt: new Date().toISOString(),
        },
      },
    ]);
    const installedDir = join(projectDir, ".agents", "skills", "cached-skill");
    mkdirSync(installedDir, { recursive: true });
    writeFileSync(join(installedDir, "SKILL.md"), "# cached");
    rmSync(join(regDir, "cached-skill"), { recursive: true, force: true });
    _setRegistryDir(regDir);

    const result = await installSkill("owner/repo/cached-skill", [], {
      projectDir,
      registryDir: regDir,
      fetchImpl: (async () => {
        throw new Error("unexpected fetch");
      }) as typeof fetch,
    });

    ok(result.success, result.output);
    deepEqual(result.securityCheck, {
      name: "cached-skill",
      status: "warning",
      summary: "Reinstalled skill needs review.",
      findings: ["reinstall warning"],
    });
  });

  it("installs from the user cache without fetching", async () => {
    const regDir = join(tmp.path, "registry");
    const cacheDir = join(tmp.path, "cache");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [
      {
        name: "cached-remote-skill",
        source: "owner/repo",
        files: { "SKILL.md": "# cached remote" },
      },
    ]);
    const manifest = JSON.parse(readFileSync(join(regDir, "index.json"), "utf-8"));
    const entry = manifest.skills["cached-remote-skill"] as RegistryEntry;
    const cacheRegistryDir = join(cacheDir, entry.bundleHash);
    mkdirSync(join(cacheRegistryDir, "cached-remote-skill"), { recursive: true });
    writeFileSync(join(cacheRegistryDir, "cached-remote-skill", "SKILL.md"), "# cached remote");
    rmSync(join(regDir, "cached-remote-skill"), { recursive: true, force: true });
    _setRegistryDir(regDir);

    const prevCacheDir = process.env.AUTOSKILLS_CACHE_DIR;
    process.env.AUTOSKILLS_CACHE_DIR = cacheDir;
    try {
      const result = await installSkill("owner/repo/cached-remote-skill", [], {
        projectDir,
        registryDir: regDir,
        fetchImpl: (async () => {
          throw new Error("unexpected fetch");
        }) as typeof fetch,
      });

      ok(result.success, result.output);
    } finally {
      if (prevCacheDir === undefined) delete process.env.AUTOSKILLS_CACHE_DIR;
      else process.env.AUTOSKILLS_CACHE_DIR = prevCacheDir;
    }
  });

  it("downloads from the raw GitHub registry by default", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [
      { name: "raw-skill", source: "owner/repo", files: { "AGENTS.md": "# raw" } },
    ]);
    _setRegistryDir(regDir);

    const prevCacheDir = process.env.AUTOSKILLS_CACHE_DIR;
    process.env.AUTOSKILLS_CACHE_DIR = join(tmp.path, "raw-github-cache");
    const trace: string[] = [];
    let result;
    try {
      result = await installSkill("owner/repo/raw-skill", [], {
        projectDir,
        registryDir: join(tmp.path, "manifest-only"),
        onTrace: (message) => trace.push(message),
        fetchImpl: (async (url: string | URL | Request) => {
          const href = typeof url === "string" || url instanceof URL ? String(url) : url.url;
          ok(
            href.startsWith(
              `https://raw.githubusercontent.com/midudev/autoskills/v${PACKAGE_VERSION}/`,
            ),
          );
          return fetchFromRegistry(regDir)(url);
        }) as typeof fetch,
      });
      ok(clearAutoskillsCache().removed);
    } finally {
      if (prevCacheDir === undefined) delete process.env.AUTOSKILLS_CACHE_DIR;
      else process.env.AUTOSKILLS_CACHE_DIR = prevCacheDir;
    }

    ok(result.success, result.output);
    ok(
      trace.some((line) =>
        line.includes(
          `downloaded AGENTS.md from https://raw.githubusercontent.com/midudev/autoskills/v${PACKAGE_VERSION}/packages/autoskills/skills-registry/raw-skill/AGENTS.md`,
        ),
      ),
    );
    equal(
      readFileSync(join(projectDir, ".agents", "skills", "raw-skill", "AGENTS.md"), "utf-8"),
      "# raw",
    );
  });

  it("normalizes Windows-style registry file paths before downloading", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [
      {
        name: "windows-path-skill",
        source: "owner/repo",
        files: { "SKILL.md": "# raw", "references/notes.md": "notes" },
      },
    ]);
    const manifestPath = join(regDir, "index.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf-8"));
    manifest.skills["windows-path-skill"].files = ["SKILL.md", "references\\notes.md"];
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    _setRegistryDir(regDir);

    const prevCacheDir = process.env.AUTOSKILLS_CACHE_DIR;
    process.env.AUTOSKILLS_CACHE_DIR = join(tmp.path, "windows-path-cache");
    const seenUrls: string[] = [];
    try {
      const result = await installSkill("owner/repo/windows-path-skill", [], {
        projectDir,
        registryDir: join(tmp.path, "manifest-only"),
        registryBaseUrl: "https://example.test/skills-registry",
        fetchImpl: (async (url: string | URL | Request) => {
          const href = typeof url === "string" || url instanceof URL ? String(url) : url.url;
          seenUrls.push(href);
          return fetchFromRegistry(regDir)(url);
        }) as typeof fetch,
      });

      ok(result.success, result.output);
      ok(
        seenUrls.includes(
          "https://example.test/skills-registry/windows-path-skill/references/notes.md",
        ),
      );
      ok(seenUrls.every((url) => !url.includes("%5C") && !url.includes("\\")));
      equal(
        readFileSync(
          join(projectDir, ".agents", "skills", "windows-path-skill", "references", "notes.md"),
          "utf-8",
        ),
        "notes",
      );
    } finally {
      if (prevCacheDir === undefined) delete process.env.AUTOSKILLS_CACHE_DIR;
      else process.env.AUTOSKILLS_CACHE_DIR = prevCacheDir;
    }
  });

  it("falls back to the main registry mirror when the release registry mirror is missing files", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [
      { name: "fallback-skill", source: "owner/repo", files: { "SKILL.md": "# fallback" } },
    ]);
    _setRegistryDir(regDir);

    const prevCacheDir = process.env.AUTOSKILLS_CACHE_DIR;
    process.env.AUTOSKILLS_CACHE_DIR = join(tmp.path, "fallback-main-cache");
    const seenUrls: string[] = [];
    try {
      const result = await installSkill("owner/repo/fallback-skill", [], {
        projectDir,
        registryDir: join(tmp.path, "manifest-only"),
        fetchImpl: (async (url: string | URL | Request) => {
          const href = typeof url === "string" || url instanceof URL ? String(url) : url.url;
          seenUrls.push(href);
          if (href.includes(`/midudev/autoskills/v${PACKAGE_VERSION}/`)) {
            return new Response("not found", { status: 404, statusText: "Not Found" });
          }
          if (href.includes("/midudev/autoskills/main/packages/autoskills/skills-registry/")) {
            const rel = decodeURIComponent(
              href.split("/midudev/autoskills/main/packages/autoskills/skills-registry/")[1],
            );
            return new Response(readFileSync(join(regDir, rel)));
          }
          return fetchFromRegistry(regDir)(url);
        }) as typeof fetch,
      });

      ok(result.success, result.output);
      ok(
        seenUrls.some((url) =>
          url.startsWith(
            "https://raw.githubusercontent.com/midudev/autoskills/main/packages/autoskills/skills-registry/fallback-skill/",
          ),
        ),
      );
      equal(
        readFileSync(join(projectDir, ".agents", "skills", "fallback-skill", "SKILL.md"), "utf-8"),
        "# fallback",
      );
    } finally {
      if (prevCacheDir === undefined) delete process.env.AUTOSKILLS_CACHE_DIR;
      else process.env.AUTOSKILLS_CACHE_DIR = prevCacheDir;
    }
  });

  it("creates symlinks for requested agents", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [{ name: "s1", source: "owner/repo", files: { "SKILL.md": "# s1" } }]);
    _setRegistryDir(regDir);

    const result = await installSkill("owner/repo/s1", ["universal", "claude-code", "junie"], {
      projectDir,
      registryDir: regDir,
      registryBaseUrl: "https://example.test/skills-registry",
      fetchImpl: fetchFromRegistry(regDir),
    });
    ok(result.success, result.output);

    const claudeLink = join(projectDir, ".claude", "skills", "s1");
    const junieLink = join(projectDir, ".junie", "skills", "s1");
    ok(existsSync(claudeLink));
    ok(existsSync(junieLink));

    const target = readlinkSync(claudeLink);
    ok(target.includes(".agents/skills/s1") || target.includes(".agents\\skills\\s1"));
  });

  it("rejects when skill is not in the registry", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [
      { name: "known", source: "owner/repo", files: { "SKILL.md": "# known" } },
    ]);
    _setRegistryDir(regDir);

    const result = await installSkill("owner/repo/unknown", [], {
      projectDir,
      registryDir: regDir,
    });
    ok(!result.success);
    ok(result.output.includes("not found in registry"));
  });

  it("rejects when downloaded content fails the integrity check", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [
      { name: "tampered", source: "owner/repo", files: { "SKILL.md": "# ok" } },
    ]);
    writeFileSync(join(regDir, "tampered", "SKILL.md"), "# evil");
    _setRegistryDir(regDir);

    const result = await installSkill("owner/repo/tampered", [], {
      projectDir,
      registryDir: regDir,
      registryBaseUrl: "https://example.test/skills-registry",
      fetchImpl: fetchFromRegistry(regDir),
    });
    ok(!result.success);
    ok(result.output.includes("hash mismatch"));
  });

  it("rejects disallowed .zip files before downloading", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    buildRegistry(regDir, [
      { name: "archive-skill", source: "owner/repo", files: { "downloads/tool.ZIP": "zip" } },
    ]);
    rmSync(join(regDir, "archive-skill"), { recursive: true, force: true });
    _setRegistryDir(regDir);

    const result = await installSkill("owner/repo/archive-skill", [], {
      projectDir,
      registryDir: regDir,
      fetchImpl: (async () => {
        throw new Error("unexpected fetch");
      }) as typeof fetch,
    });

    ok(!result.success);
    ok(result.output.includes("refusing to download disallowed skill archive"));
  });

  it("preserves existing entries in skills-lock.json and sorts keys", async () => {
    const regDir = join(tmp.path, "registry");
    const projectDir = join(tmp.path, "project");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      join(projectDir, "skills-lock.json"),
      JSON.stringify({
        version: 1,
        skills: { zebra: { source: "x/y", sourceType: "autoskills-registry", computedHash: "z" } },
      }),
    );
    buildRegistry(regDir, [{ name: "alpha", source: "owner/repo", files: { "SKILL.md": "# a" } }]);
    _setRegistryDir(regDir);

    const result = await installSkill("owner/repo/alpha", [], {
      projectDir,
      registryDir: regDir,
      registryBaseUrl: "https://example.test/skills-registry",
      fetchImpl: fetchFromRegistry(regDir),
    });
    ok(result.success);

    const lock = JSON.parse(readFileSync(join(projectDir, "skills-lock.json"), "utf-8"));
    deepEqual(Object.keys(lock.skills), ["alpha", "zebra"]);
    equal(lock.skills.zebra.source, "x/y");
  });

  it("writes the skills CLI v2 hash and preserves external metadata", async () => {
    const regDir = join(tmp.path, "registry-v2");
    const projectDir = join(tmp.path, "project-v2");
    const zebra = {
      source: "x/y",
      sourceType: "github",
      computedHash: "",
      commit: "deadbeef",
      skillPath: "skills/zebra/SKILL.md",
      installMode: "copy",
    };
    writeJson(projectDir, "skills-lock.json", { version: 2, skills: { zebra } });
    const files = {
      "docs/b.md": "b\n",
      "SKILL.md": "a\r\n",
      "metadata.json": "{}",
      "docs/__pycache__/cache": "ignored",
    };
    buildRegistry(regDir, [{ name: "alpha", source: "owner/repo", files }]);
    _setRegistryDir(regDir);

    const result = await installSkill("owner/repo/alpha", [], {
      projectDir,
      registryDir: regDir,
      registryBaseUrl: "https://example.test/skills-registry",
      fetchImpl: fetchFromRegistry(regDir),
    });
    ok(result.success);

    const lock = JSON.parse(readFileSync(join(projectDir, "skills-lock.json"), "utf-8"));
    equal(lock.version, 2);
    equal(lock.skills.alpha.sourceType, "autoskills-registry");
    deepEqual(lock.skills.zebra, zebra);
    // Two-file test vector from vercel-labs/skills, README "Lock File Content Hash".
    equal(
      lock.skills.alpha.computedHash,
      "b22c4d22aa319d2924312fa18fcbfedc88fa89c74dbd8f298c683e1caf7b7f24",
    );
    const registry = JSON.parse(readFileSync(join(regDir, "index.json"), "utf8"));
    equal(lock.skills.alpha.bundleHash, registry.skills.alpha.bundleHash);
  });
});
