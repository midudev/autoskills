import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Registry, RegistryEntry } from "../registry.ts";
import { writeFile, writeJson } from "./helpers.ts";

export function sha256(data: string | Buffer) {
  return createHash("sha256").update(data).digest("hex");
}

interface FakeSkill {
  name: string;
  source: string;
  files: Record<string, string>;
  review?: RegistryEntry["review"];
  securityCheck?: RegistryEntry["securityCheck"];
}

export function buildRegistry(dir: string, skills: FakeSkill[]): Registry {
  const generatedAt = new Date().toISOString();
  const reviewer = { model: "test-model", promptVersion: "1.0.0" };
  const manifest: Registry = { version: 1, generatedAt, reviewer, skills: {} };
  for (const skill of skills) {
    const hashes: Record<string, string> = {};
    const files = Object.keys(skill.files).sort();
    for (const file of files) {
      writeFile(join(dir, skill.name), file, skill.files[file]);
      hashes[file] = sha256(skill.files[file]);
    }
    manifest.skills[skill.name] = {
      source: skill.source,
      skillPath: `${skill.source}/${skill.name}`,
      commitSha: "deadbeef".repeat(5),
      files,
      sha256: hashes,
      bundleHash: sha256(
        files
          .map((file) => file + ":" + hashes[file])
          .sort()
          .join("\n"),
      ),
      review: skill.review ?? {
        status: "approved",
        flags: [],
        summary: "test",
        ...reviewer,
        reviewedAt: generatedAt,
      },
      securityCheck: skill.securityCheck,
    };
  }
  writeJson(dir, "index.json", manifest);
  return manifest;
}
