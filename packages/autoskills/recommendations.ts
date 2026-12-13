import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { collectSkills, detectProjects, parseSkillPath } from "./lib.ts";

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
function sourceHints(dir: string) {
  const imports = new Set<string>();
  let budget = 60;
  function scan(base: string, depth: number) {
    if (!budget || !existsSync(base)) return;
    for (const file of readdirSync(base, { withFileTypes: true })) {
      if (budget <= 0) break;
      budget--;
      const path = join(base, file.name);
      if (
        file.isDirectory() &&
        depth &&
        !file.name.startsWith(".") &&
        !["node_modules", "dist", "build"].includes(file.name)
      ) {
        scan(path, depth - 1);
      } else if (
        file.isFile() &&
        /\.[cm]?[jt]sx?$/.test(file.name) &&
        statSync(path).size < 128000
      ) {
        const text = readFileSync(path, "utf8");
        for (const m of text.matchAll(
          /(?:\bfrom\s+|\b(?:require|import)\s*\(\s*|\bimport\s+)["']([^"']+)["']/g,
        ))
          imports.add(m[1]);
      }
    }
  }
  for (const path of ["src", "server", "app"]) {
    try {
      scan(join(dir, path), 3);
    } catch {
      /* unreadable source is not evidence */
    }
  }
  return imports;
}

export function recommend(projectDir: string, intent?: Intent) {
  const projects = detectProjects(projectDir);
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
      for (const [name, v] of Object.entries(pkg?.[group] ?? {}))
        if (typeof v === "string") deps.set(name, v);
    }
    function major(name: string) {
      return Number(deps.get(name)?.match(/^[~^= ]*(\d+)/)?.[1]);
    }
    const scripts = Object.values(pkg?.scripts ?? {}).join(" ");
    const imports = sourceHints(dir);
    const cf =
      deps.has("cf") ||
      existsSync(join(dir, "cloudflare.config.ts")) ||
      /\bcf\s+deploy\b/.test(scripts);
    const backend =
      detected.some((t) => ["express", "nestjs", "hono", "fastify", "elysia"].includes(t.id)) ||
      [...imports].some((i) => /^(node:)?(http|https|http2|net)$/.test(i)) ||
      /\bnode\s+\S*(?:server|api)\b/.test(scripts);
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
    for (const c of candidates) {
      const name = parseSkillPath(c.skill).skillName;
      if (name === "wrangler" && cf) continue;
      if (name === "migrate-to-vinext" && !deps.has("next")) continue;
      if (name === "svelte5-best-practices" && major("svelte") < 5) continue;
      if (name === "tailwind-v4-shadcn" && major("tailwindcss") < 4) continue;
      if (name === "next-cache-components-adoption" && major("next") < 16 && intent !== "migration")
        continue;
      if (intent && !intents[intent].test(name)) continue;
      const tech = detected.find((t) => t.skills.includes(c.skill));
      const dep = tech?.detect.packages?.find((d) => deps.has(d));
      const config = tech?.detect.configFiles?.find((f) => existsSync(join(dir, f)));
      const choice =
        tech && Object.hasOwn(primary, tech.id)
          ? primary[tech.id] === name
          : tech?.skills[0] === c.skill;
      const directImport = dep && [...imports].some((i) => i === dep || i.startsWith(dep + "/"));
      const combo = combos.some((v) => v.skills.includes(c.skill));
      const migration = intents.migration.test(name);
      const weakNode = tech?.id === "node" && !backend;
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
          : (config ?? c.sources.join(" + "));
      const prev = items.get(name);
      items.set(name, {
        name,
        skill: c.skill,
        tier: prev?.tier === "recommended" ? prev.tier : tier,
        essential: essential || !!prev?.essential || !!intent,
        sources: [...new Set([...(prev?.sources ?? []), ...c.sources])],
        workspaces: [...new Set([...(prev?.workspaces ?? []), path])],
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
