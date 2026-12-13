# Changelog

## [0.5.0](https://github.com/midudev/autoskills/releases/tag/v0.5.0) (2026-12-13)

### Upgrading from 0.4.1

- Use Node.js 24 or newer. Node.js 22 is no longer supported.
- Review your automation with `npx autoskills --dry-run`. Unattended installs, updates and restores now stop before writing any skills if a selected bundle has a security warning or no matching review. This includes `--yes` and frozen installs.
- After inspecting the selection, pass `--allow-warnings` to accept warnings or `--allow-pending` to accept unreviewed bundles for that command. A bundle pinned to an older hash may need the latter.

### Project management

- Review recommendations per workspace and inspect the project map with `npx autoskills ui`.
- Use `doctor`, `audit`, `context` and `check --json` to inspect installed skills, integrity, context usage and project drift.
- Preview changes with `update --diff`, restore a cached version with `restore` and reproduce a team setup with `install --frozen-lockfile`.
- Detect Windows Forms in .NET projects and recommend the official `winforms-expert` skill.

### Registry reviews

- Corrected 74 entries that were marked approved in 0.4.1 despite a skipped review. Reviewed 73 against the same file hashes. The large `generating-sorbet` bundle remains pending.
- New warnings cover `deploy-to-vercel` and `nodejs-express-server`. The CLI distinguishes informational notes from security warnings. The local dashboard requires confirmation for the exact bundle being installed when a review is pending or has warnings.

## [0.4.1](https://github.com/midudev/autoskills/releases/tag/v0.4.1) (2026-10-14)

### 🐛 Bug Fixes

- fix(autoskills): stop multiSelect from duplicating lines on redraw [`cc80891`](https://github.com/midudev/autoskills/commit/cc80891)

## [0.4.0](https://github.com/midudev/autoskills/releases/tag/v0.4.0) (2026-10-14)

### ⚠️ Breaking Changes

- refactor(autoskills)!: drop Deno support [`d6f4301`](https://github.com/midudev/autoskills/commit/d6f4301)

### ✨ Features

- feat(registry): re-review 41 pending skills with the new pipeline [`aff4e3c`](https://github.com/midudev/autoskills/commit/aff4e3c)
- feat(sync): let an AI adjudicate flagged skills instead of a human [`98d42aa`](https://github.com/midudev/autoskills/commit/98d42aa)
- fix(registry): add official FastAPI skill and merge duplicate techs [`f58a99c`](https://github.com/midudev/autoskills/commit/f58a99c)
- feat(registry): sync skills and drop those removed upstream [`1228788`](https://github.com/midudev/autoskills/commit/1228788)
- feat(autoskills): add ui command to browse installed skills [`1e5a14a`](https://github.com/midudev/autoskills/commit/1e5a14a)
- Add fastmcp skill for Python MCP server development FastMCP is the standard Python framework for building MCP servers. This skill teaches production patterns verified against FastMCP 3.2.x, specifically addressing APIs that LLMs hallucinate (server.state, on_startup, context.name in middleware — none of which exist). Detection: 'fastmcp' pattern in pyproject.toml/requirements.txt Validation: 97.1% (agentskills.io spec checker) [`8caa407`](https://github.com/midudev/autoskills/commit/8caa407)
- feat: add ElysiaJS support with skills registry documentation and icon [`b2e1400`](https://github.com/midudev/autoskills/commit/b2e1400)

### 📦 Other Changes

- test(cli): ignore FORCE_COLOR when checking CLI output [`97692cd`](https://github.com/midudev/autoskills/commit/97692cd)
- chore(release): skip merge commits in the changelog [`5ba3aa3`](https://github.com/midudev/autoskills/commit/5ba3aa3)
- docs: document ui command, missing flags and the AI review [`0ad8885`](https://github.com/midudev/autoskills/commit/0ad8885)
- chore(sync): review skills with Claude and accept --only lists [`5740dd0`](https://github.com/midudev/autoskills/commit/5740dd0)
- perf(autoskills): download skill files in parallel [`0293487`](https://github.com/midudev/autoskills/commit/0293487)
- build(deps): update Astro 7, Tailwind, oxc, TypeScript 7 and pnpm [`18de798`](https://github.com/midudev/autoskills/commit/18de798)

## [0.3.6](https://github.com/midudev/autoskills/releases/tag/v0.3.6) (2026-05-04)

### ✨ Features

- feat(autoskills): detect instantdb projects [`c86be97`](https://github.com/midudev/autoskills/commit/c86be97)
- feat(autoskills): detect bash scripts [`fe57ba0`](https://github.com/midudev/autoskills/commit/fe57ba0)

### 🐛 Bug Fixes

- fix(autoskills): normalize registry paths for downloads [`8477028`](https://github.com/midudev/autoskills/commit/8477028)

### 📦 Other Changes

- chore(registry): update synced skill manifest [`442cf12`](https://github.com/midudev/autoskills/commit/442cf12)
- chore(registry): sync turborepo skill [`3fadf74`](https://github.com/midudev/autoskills/commit/3fadf74)
- chore(registry): sync backend and rails skills [`db3b50b`](https://github.com/midudev/autoskills/commit/db3b50b)
- chore(registry): sync frontend and mobile skills [`49550f5`](https://github.com/midudev/autoskills/commit/49550f5)

## [0.3.5](https://github.com/midudev/autoskills/releases/tag/v0.3.5) (2026-05-03)

### ✨ Features

- feat(cli): surface skill security warnings [`aba2acf`](https://github.com/midudev/autoskills/commit/aba2acf)
- feat(autoskills): display registry security checks [`df77e04`](https://github.com/midudev/autoskills/commit/df77e04)
- feat(swiftui): support selecting xctrace runs [`050801e`](https://github.com/midudev/autoskills/commit/050801e)
- feat(rails-upgrade): add legacy guide and ci sync workflow [`468fde3`](https://github.com/midudev/autoskills/commit/468fde3)
- feat(cloudflare): add flagship feature flag references [`f1b429d`](https://github.com/midudev/autoskills/commit/f1b429d)
- feat(azure-diagnostics): add app service and messaging guides [`260ddd4`](https://github.com/midudev/autoskills/commit/260ddd4)
- feat(autoskills): add curated Bun skill [`2760757`](https://github.com/midudev/autoskills/commit/2760757)

### 🐛 Bug Fixes

- fix(ui): hide single selection group header [`e5c26da`](https://github.com/midudev/autoskills/commit/e5c26da)

### 📦 Other Changes

- chore(skills): refresh registry skill guidance [`5d301d5`](https://github.com/midudev/autoskills/commit/5d301d5)

## [0.3.4](https://github.com/midudev/autoskills/releases/tag/v0.3.4) (2026-04-28)

### ✨ Features

- feat(autoskills): add verbose install tracing [`cc409f8`](https://github.com/midudev/autoskills/commit/cc409f8)
- feat(autoskills): fall back to main registry mirror [`f7d9155`](https://github.com/midudev/autoskills/commit/f7d9155)

### 🐛 Bug Fixes

- fix(release): normalize repository URL for changelog and release summary links [`832819e`](https://github.com/midudev/autoskills/commit/832819e)

### 📦 Other Changes

- style(autoskills): format code for improved readability [`a5a3f11`](https://github.com/midudev/autoskills/commit/a5a3f11)

## [0.3.3](git+https://github.com/midudev/autoskills/releases/tag/v0.3.3) (2026-04-27)

### ✨ Features

- feat(autoskills): update registry URL handling and remove legacy codex support [`27205b5`](git+https://github.com/midudev/autoskills/commit/27205b5)
- feat(autoskills): update package version and add new skills [`03e8e8f`](git+https://github.com/midudev/autoskills/commit/03e8e8f)
- test(autoskills): add test for --clear-cache CLI option [`66b89cd`](git+https://github.com/midudev/autoskills/commit/66b89cd)
- feat(autoskills): add clear cache option to CLI [`f8d7549`](git+https://github.com/midudev/autoskills/commit/f8d7549)
- feat(autoskills): add cache directory management functions [`975bce3`](git+https://github.com/midudev/autoskills/commit/975bce3)
- test(autoskills): add test for rejecting disallowed Archive.zip files [`2bcf41d`](git+https://github.com/midudev/autoskills/commit/2bcf41d)
- feat(autoskills): implement file skipping logic for skill downloads [`bd0b5e7`](git+https://github.com/midudev/autoskills/commit/bd0b5e7)
- feat(autoskills): prevent downloading disallowed skill files [`2dc068d`](git+https://github.com/midudev/autoskills/commit/2dc068d)
- feat(autoskills): review flagged skills before syncing [`1edccd2`](git+https://github.com/midudev/autoskills/commit/1edccd2)
- feat(autoskills): add retry functionality for failed skills [`e6c18dd`](git+https://github.com/midudev/autoskills/commit/e6c18dd)
- docs(skills): add Dart discovery guidance [`289a854`](git+https://github.com/midudev/autoskills/commit/289a854)
- feat(autoskills): polish curated registry install flow [`0c13719`](git+https://github.com/midudev/autoskills/commit/0c13719)
- feat(autoskills): download registry skills on demand [`2411321`](git+https://github.com/midudev/autoskills/commit/2411321)
- feat(autoskills): add local skills-registry with sync script [`e8c477f`](git+https://github.com/midudev/autoskills/commit/e8c477f)
- fix(detect): add Podfile to SwiftUI detection for CocoaPods iOS projects [`d2352cd`](git+https://github.com/midudev/autoskills/commit/d2352cd)
- feat(autoskills): add React Hook Form support [`7e91438`](git+https://github.com/midudev/autoskills/commit/7e91438)
- feat: add support for .NET, C#, ASP.NET Core, Blazor, and Minimal API [`198ff70`](git+https://github.com/midudev/autoskills/commit/198ff70)
- feat(autoskills): add Zod support [`3d05e4c`](git+https://github.com/midudev/autoskills/commit/3d05e4c)

### 🐛 Bug Fixes

- fix(autoskills): cache on-demand skill installs [`b7e77f3`](git+https://github.com/midudev/autoskills/commit/b7e77f3)
- fix(autoskills): make registry sync more resilient [`336847b`](git+https://github.com/midudev/autoskills/commit/336847b)
- fix(autoskills): update skill paths to match registry naming [`01b17c7`](git+https://github.com/midudev/autoskills/commit/01b17c7)
- fix(skills-map): remove duplicate flask entry with empty skills array [`2a28292`](git+https://github.com/midudev/autoskills/commit/2a28292)
- fix(detect): replace deleted Cloudflare building skills with agents-sdk [`43f0e6a`](git+https://github.com/midudev/autoskills/commit/43f0e6a)
- fix(autoskills): stop generating CLAUDE.md, clean up existing sections [`986b05b`](git+https://github.com/midudev/autoskills/commit/986b05b)

### 📦 Other Changes

- chore(autoskills): remove benchmark script from package [`1be95c0`](git+https://github.com/midudev/autoskills/commit/1be95c0)
- refactor(autoskills): update agent folder mappings and tests [`d22a330`](git+https://github.com/midudev/autoskills/commit/d22a330)
- test(autoskills): refactor CLI tests to use temporary directory consistently [`572f31c`](git+https://github.com/midudev/autoskills/commit/572f31c)
- test(autoskills): update test to reject disallowed .zip files before downloading [`617faec`](git+https://github.com/midudev/autoskills/commit/617faec)
- refactor(autoskills): enhance file skipping logic to be case-insensitive [`1aee9c5`](git+https://github.com/midudev/autoskills/commit/1aee9c5)
- refactor(autoskills): simplify file skipping logic in sync-skills.mjs [`c3ed116`](git+https://github.com/midudev/autoskills/commit/c3ed116)
- chore(autoskills): update skill file listings and hashes in registry [`e875400`](git+https://github.com/midudev/autoskills/commit/e875400)
- refactor(autoskills): clean up code formatting and improve readability [`affcd6f`](git+https://github.com/midudev/autoskills/commit/affcd6f)
- chore(autoskills): refresh synced skill registry [`4abff24`](git+https://github.com/midudev/autoskills/commit/4abff24)
- chore(autoskills): update skill metadata and improve documentation [`b3f68fd`](git+https://github.com/midudev/autoskills/commit/b3f68fd)
- refactor(autoskills): rewrite installer to use local registry [`3a5045e`](git+https://github.com/midudev/autoskills/commit/3a5045e)
- Merge pull request #97 from vishalpatel1994/fix/detect-ios-cocoapods-projects [`fe58c72`](git+https://github.com/midudev/autoskills/commit/fe58c72)
- Merge pull request #99 from Prgm-code/fix/update-deleted-cloudflare-skills [`bd89809`](git+https://github.com/midudev/autoskills/commit/bd89809)
- chore: format skills map for oxfmt [`04ba9bf`](git+https://github.com/midudev/autoskills/commit/04ba9bf)
- refactor(autoskills): clean up SKILLS_MAP by removing redundant skills entries [`7f4cd58`](git+https://github.com/midudev/autoskills/commit/7f4cd58)
- Merge pull request #85 from muhamadeissa92/support-aspnet-core [`0086d2b`](git+https://github.com/midudev/autoskills/commit/0086d2b)
- refactor(tests): streamline CLAUDE.md test case formatting [`31430dd`](git+https://github.com/midudev/autoskills/commit/31430dd)
- style: format code with oxfmt [`0149d2e`](git+https://github.com/midudev/autoskills/commit/0149d2e)
- chore: reorder package.json fields (engines after devDependencies) [`d3a03f2`](git+https://github.com/midudev/autoskills/commit/d3a03f2)

## [0.2.7](git+https://github.com/midudev/autoskills/releases/tag/v0.2.7) (2026-04-09)

### ✨ Features

- feat(autoskills): add TypeScript build step to compile .ts to dist/ [`7a0c570`](git+https://github.com/midudev/autoskills/commit/7a0c570)

### 🐛 Bug Fixes

- fix(autoskills): build before publish and fix test glob in release script [`4a324eb`](git+https://github.com/midudev/autoskills/commit/4a324eb)
- fix(autoskills): prefer compiled dist/main.js, fallback to .ts in dev [`ab9aa59`](git+https://github.com/midudev/autoskills/commit/ab9aa59)

## [0.2.6](git+https://github.com/midudev/autoskills/releases/tag/v0.2.6) (2026-04-09)

### ✨ Features

- feat: show structured error details in install summary [`64ed941`](git+https://github.com/midudev/autoskills/commit/64ed941)
- feat: add Laravel detection with multi-signal approach [`cc4f7c2`](git+https://github.com/midudev/autoskills/commit/cc4f7c2)
- feat(autoskills): add Python ecosystem technology detection (#17) [`323edbf`](git+https://github.com/midudev/autoskills/commit/323edbf)
- feat: add Electron project detection (#74) [`1d5bd1f`](git+https://github.com/midudev/autoskills/commit/1d5bd1f)
- feat: agregar detección de tecnologías y skills para proyectos Ruby on Rails [`0987c24`](git+https://github.com/midudev/autoskills/commit/0987c24)
- feat(detect): add Dart and Flutter project detection (#70) [`7b5b2b3`](git+https://github.com/midudev/autoskills/commit/7b5b2b3)
- feat: generate CLAUDE.md summary for Claude Code installs (#61) [`60e8db8`](git+https://github.com/midudev/autoskills/commit/60e8db8)
- feat(detect): expand technology signals and combo mappings [`815f25f`](git+https://github.com/midudev/autoskills/commit/815f25f)
- feat(clerk): add new skills and framework combos [`ae23db2`](git+https://github.com/midudev/autoskills/commit/ae23db2)
- feat: add Rust technology detection from Cargo.toml [`0253ec4`](git+https://github.com/midudev/autoskills/commit/0253ec4)
- feat: add Go curated skills [`2be15ab`](git+https://github.com/midudev/autoskills/commit/2be15ab)
- feat: detect Go projects [`b7a43e8`](git+https://github.com/midudev/autoskills/commit/b7a43e8)

### 🐛 Bug Fixes

- fix: remove unused variable in claude.ts [`447b954`](git+https://github.com/midudev/autoskills/commit/447b954)
- fix: improve Gradle module parsing and update Laravel detection [`ff792ee`](git+https://github.com/midudev/autoskills/commit/ff792ee)
- fix: format code for better readability in collectMarkdownFiles and test cases [`7371088`](git+https://github.com/midudev/autoskills/commit/7371088)
- fix: handle escape sequences and batched input in multiSelect [`2c4b7fd`](git+https://github.com/midudev/autoskills/commit/2c4b7fd)
- fix: improve CLAUDE.md generation with symlink support and frontmatter parsing [`c661ed3`](git+https://github.com/midudev/autoskills/commit/c661ed3)
- fix: use delimited sections in CLAUDE.md to preserve user content [`55d4d05`](git+https://github.com/midudev/autoskills/commit/55d4d05)
- fix: detect technologies in Gradle multi-module projects via settings.gradle (#26) [`286494c`](git+https://github.com/midudev/autoskills/commit/286494c)

### 📦 Other Changes

- refactor: migrate autoskills package from .mjs to TypeScript [`1885540`](git+https://github.com/midudev/autoskills/commit/1885540)
- Merge pull request #57 from oscaruiz/fix/26-gradle-multimodule-detection [`9f1330f`](git+https://github.com/midudev/autoskills/commit/9f1330f)
- refactor: apply review improvements to Ruby/Rails detection [`027d3e9`](git+https://github.com/midudev/autoskills/commit/027d3e9)
- chore: bump version to 0.2.5 [`c51559b`](git+https://github.com/midudev/autoskills/commit/c51559b)
- chore: format (#66) [`4fc16a4`](git+https://github.com/midudev/autoskills/commit/4fc16a4)
- Merge branch 'main' into feat/go-support [`c4b7526`](git+https://github.com/midudev/autoskills/commit/c4b7526)
- terraform detection and skills added [`a49969a`](git+https://github.com/midudev/autoskills/commit/a49969a)
- Merge branch 'main' of github.com:midudev/autoskills [`4b08c10`](git+https://github.com/midudev/autoskills/commit/4b08c10)
- test(detect): cover new detections and Clerk combos [`3382bd7`](git+https://github.com/midudev/autoskills/commit/3382bd7)

## [0.2.4](git+https://github.com/midudev/autoskills/releases/tag/v0.2.4) (2026-04-06)

### ✨ Features

- feat(agents): add OpenCode detection [`4b0e23f`](git+https://github.com/midudev/autoskills/commit/4b0e23f)
- feat: pre-uncheck already installed skills in multi-select [`365e707`](git+https://github.com/midudev/autoskills/commit/365e707)
- chore: add benchmark script for performance measurement [`ab1c879`](git+https://github.com/midudev/autoskills/commit/ab1c879)
- feat: add Swift concurrency, Xcode build optimization, Swift Testing and Core Data skills [`1efdc8f`](git+https://github.com/midudev/autoskills/commit/1efdc8f)

### 🐛 Bug Fixes

- fix: resolve npm publish warnings that stripped bin entry [`c76623b`](git+https://github.com/midudev/autoskills/commit/c76623b)
- fix(agents): map .kiro folder to kiro-cli identifier [`36da4d8`](git+https://github.com/midudev/autoskills/commit/36da4d8)
- fix: resolve eslint warnings (unused imports, catch param, regex escape) [`db69e54`](git+https://github.com/midudev/autoskills/commit/db69e54)
- fix: changelog markdown link formatting [`b36f24f`](git+https://github.com/midudev/autoskills/commit/b36f24f)

### 📦 Other Changes

- chore: track pnpm-lock.yaml for deterministic installs [`0c94654`](git+https://github.com/midudev/autoskills/commit/0c94654)
- refactor: accept options object in collectSkills and improve multiSelect UX [`ba9028a`](git+https://github.com/midudev/autoskills/commit/ba9028a)
- Merge pull request #38 from Mo3oDev/fix/kiro-cli-agent-id [`8b06245`](git+https://github.com/midudev/autoskills/commit/8b06245)
- Merge pull request #33 from pol-cova/feat/ios-dev-skills [`9af064f`](git+https://github.com/midudev/autoskills/commit/9af064f)
- style: format code with consistent line wrapping and whitespace [`3b60dcc`](git+https://github.com/midudev/autoskills/commit/3b60dcc)
- perf: optimize installation phase with bin pre-warm, concurrency and repo sorting [`76c3ede`](git+https://github.com/midudev/autoskills/commit/76c3ede)
- perf: optimize detection phase with cached reads, Set lookups and reduced syscalls [`de3e835`](git+https://github.com/midudev/autoskills/commit/de3e835)

## [0.2.3](https://github.com/midudev/autoskills/releases/tag/v0.2.3) (2026-04-04)

### ✨ Features

- refactor: add test helpers and reduce duplication across test files `[fdbb7af](https://github.com/midudev/autoskills/commit/fdbb7af)`
- feat: add Three.js and @react-three/fiber. `[6d5ac16](https://github.com/midudev/autoskills/commit/6d5ac16)`
- feat: add support for deno.json and deno.jsonc in workspace resolution and technology detection `[7d92dd1](https://github.com/midudev/autoskills/commit/7d92dd1)`
- docs: add Clerk and Spring Boot to supported technologies `[d5998e0](https://github.com/midudev/autoskills/commit/d5998e0)`
- feat: add Kiro agent support `[d5016c5](https://github.com/midudev/autoskills/commit/d5016c5)`
- feat: add clerk router skill to nextjs-clerk combo `[bec0f69](https://github.com/midudev/autoskills/commit/bec0f69)`
- feat: add Clerk authentication detection and skills `[abfd4e5](https://github.com/midudev/autoskills/commit/abfd4e5)`

### 🐛 Bug Fixes

- style: fix oxfmt formatting `[4566573](https://github.com/midudev/autoskills/commit/4566573)`

### 📦 Other Changes

- refactor: use if-return instead of switch in bumpVersion `[4ffb3d0](https://github.com/midudev/autoskills/commit/4ffb3d0)`
- refactor: extract log/write aliases to replace console.log and process.stdout.write `[3a8961f](https://github.com/midudev/autoskills/commit/3a8961f)`
- Merge pull request #30 from pedrocastellanos/feat-add-threejs-react-three `[9aa3b4d](https://github.com/midudev/autoskills/commit/9aa3b4d)`
- Merge pull request #32 from John7bigo/feat/read-deno-json `[980e8f1](https://github.com/midudev/autoskills/commit/980e8f1)`
- Merge pull request #27 from Railly/feat/add-icons-and-docs `[4f4e61d](https://github.com/midudev/autoskills/commit/4f4e61d)`
- chore: lint and format before release `[e63bada](https://github.com/midudev/autoskills/commit/e63bada)`

## [0.2.2](https://github.com/midudev/autoskills/releases/tag/v0.2.2) (2026-04-01)

### ✨ Features

- feat: simplificar la salida de detección de Cloudflare en pruebas de CLI `[cf190bd](https://github.com/midudev/autoskills/commit/cf190bd)`
- feat: mejorar la visualización en multiSelect al agregar separación entre grupos `[b11997d](https://github.com/midudev/autoskills/commit/b11997d)`
- feat: actualizar iconos en la salida de CLI para mejorar la legibilidad `[0c25238](https://github.com/midudev/autoskills/commit/0c25238)`
- feat: mejorar la visualización de etiquetas de habilidades en la salida de CLI `[41b0d48](https://github.com/midudev/autoskills/commit/41b0d48)`
- feat: implementar rollback en caso de fallos durante el proceso de release `[013702f](https://github.com/midudev/autoskills/commit/013702f)`

## [0.2.1](https://github.com/midudev/autoskills/releases/tag/v0.2.1) (2026-04-01)

### ✨ Features

- feat: auto-detect installed agents when no -a flag is provided `[0b6c88c](https://github.com/midudev/autoskills/commit/0b6c88c)`
- feat: add Prisma, Stripe, Hono, Vitest, Drizzle, NestJS and Tauri to skills map `[ba11178](https://github.com/midudev/autoskills/commit/ba11178)`
- Add Svelte skills to skills-map `[a212de1](https://github.com/midudev/autoskills/commit/a212de1)`
- feat: update SKILLS_MAP to include new Angular skills `[d33c8db](https://github.com/midudev/autoskills/commit/d33c8db)`

### 📦 Other Changes

- Refactor transition properties in global.css for improved readability `[f1836fa](https://github.com/midudev/autoskills/commit/f1836fa)`
- Merge pull request #15 from vgpastor/feat/auto-detect-agents `[4ad60cc](https://github.com/midudev/autoskills/commit/4ad60cc)`
- Merge pull request #13 from PMFrancisco/feat/add-js-ecosystem-skills `[62a2879](https://github.com/midudev/autoskills/commit/62a2879)`

## [0.2.0](https://github.com/midudev/autoskills/releases/tag/v0.2.0) (2026-03-31)

### ✨ Features

- feat: add Java/Spring Boot detection and extract skills map to dedicated file `[90bd791](https://github.com/midudev/autoskills/commit/90bd791)`
- feat: add monorepo workspace detection support `[85e14cd](https://github.com/midudev/autoskills/commit/85e14cd)`
- feat(autoskills): detect Kotlin Multiplatform and Android via Gradle `[4efd5c9](https://github.com/midudev/autoskills/commit/4efd5c9)`
- Update autoskills package to version 0.1.6 and add release script `[92216ec](https://github.com/midudev/autoskills/commit/92216ec)`
- Add CHANGELOG.md for autoskills package `[03127c4](https://github.com/midudev/autoskills/commit/03127c4)`

### 🐛 Bug Fixes

- fix: hide combo source labels from skill list display `[138a895](https://github.com/midudev/autoskills/commit/138a895)`
- fix: Windows installer by making the npx spawn options platform-aware. `[b661b88](https://github.com/midudev/autoskills/commit/b661b88)`

### 📦 Other Changes

- Enhance release script documentation with JSDoc comments. Added detailed descriptions for changelog generation and update functions to improve clarity and maintainability. `[dbab11d](https://github.com/midudev/autoskills/commit/dbab11d)`
- Enhance documentation with JSDoc comments across multiple files. Added detailed descriptions for functions in index.mjs, installer.mjs, lib.mjs, ui.mjs, and release.mjs to improve code clarity and maintainability. `[595bfa0](https://github.com/midudev/autoskills/commit/595bfa0)`
- merge: resolve conflicts with main branch `[97c4cef](https://github.com/midudev/autoskills/commit/97c4cef)`
- merge: resolve conflicts with main branch `[9505993](https://github.com/midudev/autoskills/commit/9505993)`
- Merge pull request #10 from dieguedev/main `[31d4727](https://github.com/midudev/autoskills/commit/31d4727)`
- Merge pull request #6 from sebastiansandoval27/main `[70ca7fb](https://github.com/midudev/autoskills/commit/70ca7fb)`
- Merge pull request #3 from AlvaroMinarro/feat/kmp-android-detection `[2381250](https://github.com/midudev/autoskills/commit/2381250)`
- refactor(lib.mjs): Replace outdated tailwind-v4-shadcn SKILL `[d7e01a8](https://github.com/midudev/autoskills/commit/d7e01a8)`
- Enhance agent installation support in autoskills CLI `[0f90d9b](https://github.com/midudev/autoskills/commit/0f90d9b)`

## [0.1.6](https://github.com/midudev/autoskills/releases/tag/v0.1.6) (2026-03-30)

### 🐛 Bug Fixes

- Fix Windows npx spawn in installer `[ec48abb](https://github.com/midudev/autoskills/commit/ec48abb)`

## [0.1.5](https://github.com/midudev/autoskills/releases/tag/v0.1.5) (2026-03-30)

### 🐛 Bug Fixes

- Correct repository URL `[6f82a1a](https://github.com/midudev/autoskills/commit/6f82a1a)`

## [0.1.4](https://github.com/midudev/autoskills/releases/tag/v0.1.4) (2026-03-30)

### 📦 Other Changes

- Add README.md for autoskills package `[0471cfb](https://github.com/midudev/autoskills/commit/0471cfb)`

## [0.1.3](https://github.com/midudev/autoskills/releases/tag/v0.1.3) (2026-03-30)

### ✨ Features

- Add WordPress detection and enhance web frontend identification `[3804a8d](https://github.com/midudev/autoskills/commit/3804a8d)`
- Add Node.js and Express detection with backend skills `[f68da3c](https://github.com/midudev/autoskills/commit/f68da3c)`
- Add Deno detection with 6 skills `[393fc9e](https://github.com/midudev/autoskills/commit/393fc9e)`
- Add Bun detection and support for URL-based skills `[ae69f8c](https://github.com/midudev/autoskills/commit/ae69f8c)`
- Add GSAP, Pinia, Cloudflare smart detection and new skills `[0687302](https://github.com/midudev/autoskills/commit/0687302)`
- Add Pinia, Astro and oxlint skills support `[747bfc8](https://github.com/midudev/autoskills/commit/747bfc8)`
- Detect Vercel and Cloudflare from Astro adapters `[7d1be35](https://github.com/midudev/autoskills/commit/7d1be35)`
- Add gray color support to autoskills CLI `[a0b26ce](https://github.com/midudev/autoskills/commit/a0b26ce)`
- Add pink color support and sponsor message in CLI output `[6d21987](https://github.com/midudev/autoskills/commit/6d21987)`
- Enhance autoskills CLI with version display and improved technology listing `[506ad14](https://github.com/midudev/autoskills/commit/506ad14)`
- Enhance autoskills CLI with improved color handling and multi-select functionality `[b09044c](https://github.com/midudev/autoskills/commit/b09044c)`

### 📦 Other Changes

- Add LICENSE file and update project license to CC BY-NC 4.0 `[9301e31](https://github.com/midudev/autoskills/commit/9301e31)`
- Replace Tailwind skill with tailwind-css-patterns `[beffb9d](https://github.com/midudev/autoskills/commit/beffb9d)`
- Refactor CLI into modular files `[6a7c76c](https://github.com/midudev/autoskills/commit/6a7c76c)`
- Update CLI banner formatting `[aee0b13](https://github.com/midudev/autoskills/commit/aee0b13)`
- Apply oxlint fixes and oxfmt formatting across codebase `[54e69c3](https://github.com/midudev/autoskills/commit/54e69c3)`
- Remove assertion for 'skills.sh' in CLI tests `[72c193a](https://github.com/midudev/autoskills/commit/72c193a)`

## [0.1.1](https://github.com/midudev/autoskills/releases/tag/v0.1.1) (2026-03-29)

### ✨ Features

- Enhance autoskills CLI with new white color function and improved multi-select rendering `[e2c2891](https://github.com/midudev/autoskills/commit/e2c2891)`

### 📦 Other Changes

- Refactor repos to individual skills with combo detection `[52ba1bc](https://github.com/midudev/autoskills/commit/52ba1bc)`
- Update tests for skills-based API and combo detection `[5a885f4](https://github.com/midudev/autoskills/commit/5a885f4)`

## [0.1.0](https://github.com/midudev/autoskills/releases/tag/v0.1.0) (2026-03-25)

### 🎉 Initial Release

- Add autoskills CLI package `[336fc45](https://github.com/midudev/autoskills/commit/336fc45)`
