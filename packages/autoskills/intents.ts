export const intents = {
  performance: /perf|react-best-practices|next-cache|vite$|gsap-utils/,
  accessibility: /accessibility|frontend-design/,
  testing: /test|playwright|vitest|xunit|nunit|tunit/,
  security: /security|defensive|twoFactor|emailAndPassword/,
  migration: /migration|migrate|upgrade|adoption|refactor-module/,
};
export type Intent = keyof typeof intents;
