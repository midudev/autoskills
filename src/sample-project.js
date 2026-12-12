// Captured from "doctor --json" in an example monorepo with three installed skills.
export const workspaces = [
  [".", "Workspace root"],
  ["apps/docs", "Astro"],
  ["apps/store", "React · Next.js · Tailwind CSS"],
];
export const installed = [
  { name: "accessibility", instructions: 3567 },
  { name: "seo", instructions: 3484 },
  { name: "frontend-design", instructions: 2341 },
];
export const ranking = [
  ["Recommended", "astro", "accessibility", "seo", "react-best-practices", "tailwind-css-patterns"],
  ["Optional", "frontend-design", "composition-patterns"],
  ["Specialized", "next-cache-components-adoption"],
];
export const sampleProject = {
  workspaces,
  recommended: ranking.flatMap(([, ...skills]) => skills),
  skills: installed,
  context: { description: 155, entries: installed },
};
