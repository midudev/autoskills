#!/usr/bin/env node

import { securityCheckForEntry, verifyRegistryEntry } from "../installer.ts";
import { readRegularFile } from "../files.ts";
import { log, terminalText } from "../colors.ts";
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { SKILLS_MAP, COMBO_SKILLS_MAP, FRONTEND_BONUS_SKILLS } from "../skills-map.ts";
import { parseSkillPath } from "../lib.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(__dirname, "..");
const REGISTRY_DIR = join(PKG_ROOT, "skills-registry");
const MANIFEST_PATH = join(REGISTRY_DIR, "index.json");

function collectDeclaredSkills() {
  const declared = new Map();
  const conflicts = [];
  const add = (skill, source) => {
    const { skillName } = parseSkillPath(skill);
    if (!skillName) return;
    if (!declared.has(skillName)) {
      declared.set(skillName, { full: skill, sources: new Set() });
    } else if (declared.get(skillName).full !== skill) {
      conflicts.push(`${skillName}: declared as both ${declared.get(skillName).full} and ${skill}`);
    }
    declared.get(skillName).sources.add(source);
  };

  for (const tech of SKILLS_MAP) {
    for (const skill of tech.skills) add(skill, tech.id);
  }
  for (const combo of COMBO_SKILLS_MAP) {
    for (const skill of combo.skills) add(skill, combo.id);
  }
  for (const skill of FRONTEND_BONUS_SKILLS) add(skill, "frontend-bonus");

  return { declared, conflicts };
}

function formatSources(sources) {
  return [...sources].sort().join(", ");
}

function main() {
  if (!existsSync(MANIFEST_PATH)) {
    throw new Error(`Registry manifest not found: ${MANIFEST_PATH}`);
  }

  const manifest = JSON.parse(readRegularFile(MANIFEST_PATH, 32 * 1024 * 1024).toString("utf8"));
  const registrySkills = manifest.skills || {};
  const { declared, conflicts } = collectDeclaredSkills();
  const errors = [];

  for (const conflict of conflicts) errors.push(conflict);

  for (const [skillName, declaredSkill] of declared) {
    const entry = registrySkills[skillName];
    if (!entry) {
      errors.push(
        `${skillName}: declared in skills map (${formatSources(declaredSkill.sources)}) but missing from registry`,
      );
      continue;
    }

    if (entry.skillPath !== declaredSkill.full) {
      errors.push(
        `${skillName}: registry skillPath is ${entry.skillPath}, expected ${declaredSkill.full}`,
      );
    }

    const check = securityCheckForEntry(skillName, entry);
    if (
      !entry.review ||
      (check.status === "pending") !== (entry.review.status === "pending") ||
      (entry.securityCheck && entry.securityCheck.status !== check.status)
    ) {
      errors.push(skillName + ": missing or inconsistent review status");
    }
    if (!Array.isArray(entry.files) || !entry.files.includes("SKILL.md"))
      errors.push(skillName + ": missing SKILL.md");
    const result = verifyRegistryEntry(skillName, entry, REGISTRY_DIR);
    if (!result.ok) errors.push(skillName + ": " + result.reason);
  }

  for (const skillName of Object.keys(registrySkills).sort()) {
    if (!declared.has(skillName)) {
      errors.push(`${skillName}: present in registry but not declared in skills map`);
    }
  }

  if (errors.length > 0) {
    console.error("\nRegistry validation failed:");
    for (const error of errors) console.error(`- ${terminalText(error)}`);
    console.error(`\nChecked manifest: ${relative(process.cwd(), MANIFEST_PATH)}`);
    process.exit(1);
  }

  log(
    `Registry validation passed: ${declared.size} declared skill${declared.size === 1 ? "" : "s"} are installable.`,
  );
}

main();
