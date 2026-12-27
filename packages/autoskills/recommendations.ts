import { existsSync } from "node:fs";
import { readRegularFile } from "./files.ts";
import { join, relative } from "node:path";
import { collectSkills, detectProjects, packageSection, parseSkillPath } from "./lib.ts";

export const intents = {
  performance: /perf|react-best-practices|next-cache|vite$|gsap-utils/,
  accessibility: /accessibility|frontend-design/,
  testing: /test|playwright|vitest|xunit|nunit|tunit/,
  security: /security|defensive|twoFactor|emailAndPassword/,
  migration: /migration|migrate|upgrade|adoption|refactor-module/,
};
// Pick the general-purpose guide explicitly where registry order is historical.
const primary: Record<string, string | null> = {
  vue: "vue",
  threejs: "threejs-fundamentals",
  csharp: "csharp-docs",
  aspnetcore: "aspnet-core",
  wordpress: "wp-project-triage",
  node: "nodejs-best-practices",
  prisma: "prisma-client-api",
  python: null,
  numpy: null,
  "aspnet-minimal-api": null,
};
export type Intent = keyof typeof intents;
export type Tier = "recommended" | "optional" | "specialized";
export interface Suggestion {
  name: string;
  skill: string;
  sources: string[];
  workspaces: string[];
  reasons: string[];
  tier: Tier;
  essential: boolean;
}

// Bounded, read-only evidence. Never import or execute the project's code.
function sourceHints(files: string[], pending: Set<string>, needBackend: boolean) {
  const imports = new Set<string>();
  let server = false;
  for (const path of files) {
    // Nothing else in the source can change a recommendation once all
    // relevant dependencies and the optional server signal have been found.
    if (!pending.size && (!needBackend || server)) break;
    try {
      const text = readRegularFile(path, 127999).toString("utf8");
      for (const m of text.matchAll(
        /(?:\bfrom\s+|\b(?:require|import)\s*\(\s*|\bimport\s+)["']([^"']+)["']/g,
      )) {
        const specifier = m[1];
        if (needBackend && /^(node:)?(http|https|http2|net)$/.test(specifier)) server = true;
        if (pending.size) {
          const dep = specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");
          if (pending.delete(dep)) imports.add(dep);
        }
        if (!pending.size && (!needBackend || server)) break;
      }
    } catch {
      /* unreadable or oversized source is not evidence */
    }
  }
  return { imports, server };
}

export function recommend(
  projectDir: string,
  intent?: Intent,
  projects = detectProjects(projectDir),
  targets?: ReadonlySet<string>,
) {
  const items = new Map<string, Suggestion>();
  const workspaces = projects.map((project) => {
    const { dir, pkg, detected, combos, isFrontend } = project;
    const path = relative(projectDir, dir).replaceAll("\\", "/") || ".";
    const deps = new Map<string, string>();
    for (const group of [
      "dependencies",
      "devDependencies",
      "peerDependencies",
      "optionalDependencies",
    ]) {
      for (const [name, v] of Object.entries(packageSection(pkg, group)))
        if (typeof v === "string") deps.set(name, v);
    }
    function major(name: string) {
      return Number(deps.get(name)?.match(/^[~^= ]*(\d+)/)?.[1]);
    }
    const scripts = Object.values(packageSection(pkg, "scripts"))
      .filter((value) => typeof value === "string")
      .join(" ");
    const candidates = collectSkills(project);
    if (detected.some((t) => t.id === "express") && !detected.some((t) => t.id === "node"))
      candidates.push({
        skill: "aj-geddes/useful-ai-prompts/nodejs-express-server",
        sources: ["Express"],
        installed: false,
      });
    if (isFrontend && intent === "performance")
      candidates.push({
        skill: "cloudflare/skills/web-perf",
        sources: ["Frontend"],
        installed: false,
      });
    if (
      isFrontend &&
      intent === "testing" &&
      !candidates.some((c) => intents.testing.test(c.skill))
    )
      candidates.push({
        skill: "currents-dev/playwright-best-practices-skill/playwright-best-practices",
        sources: ["Frontend"],
        installed: false,
      });
    // Keep the full stack and combination detection, but only read evidence
    // that can affect one of the requested suggestions.
    const pending = new Set<string>();
    const selected = [];
    for (const c of candidates) {
      const name = parseSkillPath(c.skill).skillName;
      if (targets && !targets.has(name)) continue;
      if (intent && !intents[intent].test(name)) continue;
      if (
        name === "wrangler" &&
        (deps.has("cf") ||
          /\bcf\s+deploy\b/.test(scripts) ||
          existsSync(join(dir, "cloudflare.config.ts")))
      )
        continue;
      if (name === "migrate-to-vinext" && !deps.has("next")) continue;
      if (name === "svelte5-best-practices" && major("svelte") < 5) continue;
      if (name === "tailwind-v4-shadcn" && major("tailwindcss") < 4) continue;
      if (name === "next-cache-components-adoption" && major("next") < 16 && intent !== "migration")
        continue;
      const tech = detected.find((t) => t.skills.includes(c.skill));
      const dep = tech?.detect.packages?.find((name) => deps.has(name));
      if (dep) pending.add(dep);
      selected.push({ c, name, tech, dep });
    }
    const backend =
      detected.some((t) => ["express", "nestjs", "hono", "fastify", "elysia"].includes(t.id)) ||
      /\bnode\s+\S*(?:server|api)\b/.test(scripts);
    const { imports, server } = sourceHints(
      project.sourceFiles,
      pending,
      !backend && selected.some(({ tech }) => tech?.id === "node"),
    );
    const configs = new Map<string, string | undefined>();
    for (const { c, name, tech, dep } of selected) {
      if (tech?.detect.configFiles && !dep && !configs.has(tech.id)) {
        configs.set(
          tech.id,
          tech.detect.configFiles.find((f) => existsSync(join(dir, f))),
        );
      }
      const choice =
        tech && Object.hasOwn(primary, tech.id)
          ? primary[tech.id] === name
          : tech?.skills[0] === c.skill;
      const directImport = dep && imports.has(dep);
      const combo = combos.some((v) => v.skills.includes(c.skill));
      const migration = intents.migration.test(name);
      const weakNode = tech?.id === "node" && !backend && !server;
      const optional = [
        "typescript-advanced-types",
        "frontend-design",
        "web-perf",
        "cloudflare-deploy",
        "vue-debug-guides",
        "nodejs-backend-patterns",
      ].includes(name);
      const essential =
        !migration &&
        !weakNode &&
        !optional &&
        (combo || choice || name === "nodejs-express-server");
      const tier: Tier = intent
        ? "recommended"
        : migration
          ? "specialized"
          : essential ||
              name === "accessibility" ||
              (name === "seo" && detected.some((t) => ["astro", "nextjs", "nuxt"].includes(t.id)))
            ? "recommended"
            : "optional";
      const reason = weakNode
        ? "Node tooling only"
        : dep
          ? dep + " " + deps.get(dep) + (directImport ? " · imported" : "")
          : ((tech && configs.get(tech.id)) ?? c.sources.join(" + "));
      const prev = items.get(name);
      // Projects are visited once. Several recommendations can share this name.
      const paths = prev?.workspaces ?? [];
      if (paths.at(-1) !== path) paths.push(path);
      items.set(name, {
        name,
        skill: c.skill,
        tier: prev?.tier === "recommended" ? prev.tier : tier,
        essential: essential || !!prev?.essential || !!intent,
        sources: [...new Set([...(prev?.sources ?? []), ...c.sources])],
        workspaces: paths,
        reasons: [...new Set([...(prev?.reasons ?? []), reason])],
      });
    }
    return {
      path,
      technologies: detected.map((t) => t.name),
      combos: combos.map((c) => c.name),
      isFrontend,
    };
  });
  return { workspaces, items };
}
