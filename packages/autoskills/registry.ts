import { join } from "node:path";
import { readRegularFile } from "./files.ts";
import { parseSkillPath } from "./lib.ts";
import { packageDir } from "./package-info.ts";
import {
  checkEntry,
  manifestFiles,
  readRegistryFiles,
  verifyBundleHash,
} from "./registry-files.ts";

export interface RegistryEntry {
  source: string;
  skillPath: string;
  commitSha: string;
  files: string[];
  sha256: Record<string, string>;
  bundleHash: string;
  review: {
    status: "approved" | "flagged" | "pending";
    flags: string[];
    summary: string;
    model: string;
    promptVersion: string;
    reviewedAt: string;
  };
  securityCheck?: {
    status: "ok" | "info" | "warning" | "pending";
    findings: string[];
    summary: string;
    checkedAt: string;
  };
}

export interface Registry {
  version: 1;
  generatedAt: string;
  reviewer: { model: string; promptVersion: string };
  skills: Record<string, RegistryEntry>;
}

let _cachedRegistry: Registry | null | undefined;
let _cachedRegistryDir: string | null = null;

export function getRegistryDir(): string {
  return _cachedRegistryDir ?? join(packageDir, "skills-registry");
}

// The bundled catalog has its own schema, independent of skills-lock.json.
// Validate the fields used for display and provenance here. Installations
// still validate every path and digest before using a bundle.
export function readRegistryManifest(path: string): Registry {
  const body: Registry = JSON.parse(readRegularFile(path, 32 * 1024 * 1024).toString("utf8"));
  if (
    body?.version !== 1 ||
    !body.skills ||
    typeof body.skills !== "object" ||
    Array.isArray(body.skills)
  )
    throw new Error("Invalid registry");
  for (const [name, entry] of Object.entries(body.skills)) {
    checkEntry(name, entry);
    if (
      typeof entry.commitSha !== "string" ||
      !/^[0-9a-f]{40}$/i.test(entry.commitSha) ||
      !entry.sha256 ||
      typeof entry.sha256 !== "object" ||
      Array.isArray(entry.sha256) ||
      entry.files.some((file) => typeof file !== "string")
    )
      throw new Error("Invalid registry metadata for " + name);
  }
  return body;
}

export function loadRegistry(): Registry | null {
  if (_cachedRegistry !== undefined) return _cachedRegistry;
  try {
    _cachedRegistry = readRegistryManifest(join(getRegistryDir(), "index.json"));
  } catch {
    _cachedRegistry = null;
  }
  return _cachedRegistry;
}

/** @internal — exported for testing only */
export function _setRegistryDir(dir: string | null): void {
  _cachedRegistryDir = dir;
  _cachedRegistry = undefined;
}

// ── Integrity ────────────────────────────────────────────────

export function verifyRegistryEntry(
  skillName: string,
  entry: RegistryEntry,
  registryDir: string = getRegistryDir(),
): { ok: boolean; reason?: string } {
  try {
    const files = manifestFiles(skillName, entry);
    readRegistryFiles(join(registryDir, skillName), files);
    verifyBundleHash(files, entry.bundleHash);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
}

export interface InstallSecurityCheck {
  name: string;
  status: "ok" | "info" | "warning" | "pending";
  summary: string;
  findings: string[];
}

function stringList(value: unknown) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function securityCheckForEntry(
  skillName: string,
  entry: RegistryEntry,
): InstallSecurityCheck {
  if (
    !entry.review ||
    !["approved", "flagged"].includes(entry.review.status) ||
    !stringList(entry.review.flags) ||
    typeof entry.review.summary !== "string" ||
    typeof entry.review.model !== "string" ||
    !entry.review.model.trim() ||
    (entry.securityCheck &&
      (!["ok", "info", "warning", "pending"].includes(entry.securityCheck.status) ||
        typeof entry.securityCheck.summary !== "string" ||
        !stringList(entry.securityCheck.findings))) ||
    entry.review.model === "none" ||
    entry.review.summary?.includes("review skipped")
  ) {
    return {
      name: skillName,
      status: "pending",
      summary: "AI review pending. Integrity checks still apply.",
      findings: [],
    };
  }
  // Older approved reviews can include notes. Only a flagged review
  // contradicts an explicit "ok" from the second pass.
  if (entry.securityCheck?.status === "ok" && entry.review.status === "flagged") {
    return {
      name: skillName,
      status: "warning",
      summary: entry.review.summary,
      findings: [...new Set([...entry.review.flags, ...entry.securityCheck.findings])],
    };
  }
  if (entry.securityCheck) {
    return {
      name: skillName,
      status: entry.securityCheck.status,
      summary: entry.securityCheck.summary,
      findings: entry.securityCheck.findings,
    };
  }

  return {
    name: skillName,
    status: entry.review.status === "flagged" ? "warning" : "ok",
    summary:
      entry.review?.summary ||
      (entry.review?.status === "flagged"
        ? "The sync review found issues that should be checked."
        : "The sync review did not find security issues."),
    findings: entry.review?.flags || [],
  };
}

export function securityCheckForSkillPath(skillPath: string): InstallSecurityCheck | null {
  const { skillName } = parseSkillPath(skillPath);
  if (!skillName) return null;

  const registry = loadRegistry();
  const entry =
    registry && Object.hasOwn(registry.skills, skillName) ? registry.skills[skillName] : null;
  if (!entry || entry.skillPath !== skillPath) return null;

  return securityCheckForEntry(skillName, entry);
}
