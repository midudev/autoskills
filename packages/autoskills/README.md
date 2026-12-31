# AutoSkills

Manage AI agent skills for your project from the terminal or a local dashboard. AutoSkills looks at your stack, explains recommendations and tracks installed versions so you can review updates and reproduce them across a team.

[Website](https://autoskills.sh) · [Search the registry](https://autoskills.sh/#registry) · [Source](https://github.com/midudev/autoskills)

## Start here

Use Node.js 24 or newer. From your project root, preview the matches and then open the interactive menu.

```sh
npx autoskills --dry-run
npx autoskills@latest
```

The interactive menu prints a private dashboard link. Open it to review your skills while the menu stays open. Press `q` to stop the server. Choosing a terminal action also stops it. **Open dashboard** uses the same session and keeps it running until you press Ctrl+C. CI, piped commands, previews and unattended installs skip the automatic dashboard.

The menu lets you review changes, apply recommendations, explore the catalog, run diagnostics or open the dashboard. Use the arrow keys or a number to highlight an action and press Enter to confirm. In the review list, press Space to toggle a skill, Esc to cancel, `n` to select new skills, `u` for updates or `r` to restore the default selection.

## CLI updates

Run `npx autoskills --version` to print the CLI version. On interactive runs, AutoSkills checks npm for a newer stable release at least 24 hours old. Successful checks are cached for a day per installed version. An offline or unreachable registry does not block the command.

- Press Enter to keep using your current version. The CLI only updates after an explicit yes.
- With a global npm install, accepting updates the installed CLI and restarts your command with the same arguments.
- With `npx`, a checkout or another installation, accepting runs that version once in a temporary directory using npm. Your project dependencies and other package managers' installations are unchanged.
- Pass `--no-update-check` once or set `AUTOSKILLS_NO_UPDATE_CHECK=1` to disable checks. CI, piped commands, `check`, `--json`, `--yes`, `--dry-run`, `--diff` and frozen installs skip this prompt.

Use `npx autoskills update` to update managed skills separately.

## Choose a scope

| Command                                | What it does                                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `npx autoskills --minimal`             | Select essential stack matches.                                                                |
| `npx autoskills --for testing`         | Focus on a task. Other choices are `performance`, `accessibility`, `security` and `migration`. |
| `npx autoskills --workspace apps/web`  | Scan and install inside a declared workspace.                                                  |
| `npx autoskills -a cursor claude-code` | Target specific agents. Shared files live under `.agents/skills`.                              |
| `npx autoskills search react`          | Search by skill name, author or technology. Omit the query to browse the catalog.              |
| `npx autoskills add accessibility seo` | Choose specific registry skills.                                                               |

AutoSkills checks versions, configuration, scripts and a bounded sample of imports. It evaluates technology combinations inside each workspace before merging suggestions at the root. Recommended skills start selected. Optional and specialized skills remain available for review. A task filter can return an empty list.

## Inspect a project

```sh
npx autoskills ui
npx autoskills list
npx autoskills doctor
npx autoskills audit
npx autoskills context
```

- **Dashboard** opens on localhost with an overview: what each agent loads every session, the heaviest skills, recommendations for this project and skills you may not need. The other views list every skill once, grouped into this project, global, and plugins or claude.ai sync. Pick an agent in the sidebar to see only what it can load. Sort by estimated tokens per session or per use, and check who made each skill, its repository, version and license when its files say so. Open a skill to turn it on or off for each agent, read its files, update it or uninstall it. Pass `--port 4000 --no-open` to choose a port and launch the browser yourself.
- **Plugins** has switches for Claude Code plugins and for the skills it syncs from claude.ai, which add to every session. Installed plugins can also be uninstalled. Plugin changes run `claude plugin`, and synced skills use `skillOverrides` in `~/.claude/settings.json`. Synced items can only be removed on claude.ai.
- **List** prints the same inventory in the terminal. Add `--json` for scripts.
- **Doctor** shows your stack, available updates, missing or modified skills, broken links, duplicate copies and possible overlaps.
- **Audit** compares local files to the lock and shows registry reviews, script files, declared tools and possible external commands. Its checks are heuristic. Review instructions before trusting them.
- **Context** estimates description and full instruction tokens separately, assuming four characters per token. Links to the same target count once. Actual usage depends on the agent.

The dashboard listens on `127.0.0.1` and prefers port `47831`. Override it with `--port` or `PORT`. If the port is busy, the system assigns a free one. Open the full link printed in your terminal. It contains a private session key that changes on each launch. Keep the link private and avoid forwarding the port. The dashboard checks the key, host and browser origin, requires JSON for changes and applies one change at a time. Plugin changes require a Claude Code executable on your PATH outside the project.

## Update, restore or remove

The dashboard warns you about links to files that no longer exist. Select **Clean up**, review the paths and confirm. AutoSkills rechecks each link and skips any that have been repaired.

```sh
npx autoskills update --dry-run
npx autoskills update astro --diff
npx autoskills update astro
```

Updates keep the agents each skill already has. Pass `-a` to link more. Omit the name to update all managed skills or repair missing bundles. AutoSkills protects local edits and skills from other sources. A diff may download verified files into the cache. Long diffs are abbreviated.

| Command                        | What it does                                                     |
| ------------------------------ | ---------------------------------------------------------------- |
| `npx autoskills restore astro` | Restore the previous verified version from this machine's cache. |
| `npx autoskills remove astro`  | Remove the managed skill and associated agent links.             |
| `npx autoskills --clear-cache` | Delete cached downloads and rollback copies.                     |

Use `-v` for installation details and `--help` for the full list of flags.

## Teams and CI

Pin the CLI version, commit your project's `skills-lock.json` and run the following from the directory containing the lockfile.

```sh
npx autoskills install --frozen-lockfile
npx autoskills check --json
```

AutoSkills reads lockfile versions 1 and 2, preserves the existing version and creates new locks as v1. In v2, managed skills store the [portable content hash](https://github.com/vercel-labs/skills#lock-file-content-hash) in `computedHash` and the exact registry digest in `bundleHash`. This lets AutoSkills detect local edits even to files excluded from the portable hash. Entries from other sources remain external.

- A frozen install never rewrites the lock. The pinned bundle must be available from the matching registry, an existing verified installation or a verified local cache entry. Unknown, third-party and unavailable pins fail the install.
- AutoSkills stages changes and writes the successful entries to the lock once per command. It rechecks the affected files and pins before replacing them. If a lock write fails, AutoSkills tries to restore the previous files and reports any backups that need manual recovery.
- A concurrent or interrupted write can leave `skills-lock.json.autoskills.tmp` in the project directory. Wait for any other AutoSkills command to finish. If the file remains, inspect it and move it aside before retrying.
- `check` exits with code 1 for missing recommendations, available updates, invalid managed bundles or broken links. The JSON report includes `ok`, `missing`, `issues` and `counts`. Use `check --minimal` to require only essential recommendations.
- Without an interactive terminal, changes are previewed unless you request `--yes` or a frozen install. Cache clearing is an explicit action. Use `--json` for machine-readable output. Installation failures return a nonzero exit code.

## Registry and integrity

AutoSkills verifies downloaded files against the SHA-256 hashes in its manifest. A registry review applies only to those exact files. Restoring an older bundle or pinning a different hash counts as pending when the registry has no matching review.

Review the plan with `--dry-run`. Interactive installs ask for confirmation when a selected skill has a warning or a pending review. Unattended commands, including `--yes` and `install --frozen-lockfile`, exit with code 1 before installing anything unless you explicitly accept each applicable status.

- `--allow-warnings` accepts skills with security warnings for this command.
- `--allow-pending` accepts bundles without a completed review for this command.

Informational notes require no extra confirmation. File integrity checks always apply.

### Downloads and cache

The CLI first checks local registry files and the cache. For skills with two or more files, the default registry can serve one compressed download at `https://autoskills.sh/bundles/v1/<bundleHash>.bin`. This request sends the bundle hash without credentials. The CLI takes paths from its own manifest and verifies each file before installation. For single files, or if the bundle is unavailable or invalid, the CLI tries individual files from the matching GitHub release tag and then `main`, using the same hashes.

- Set `AUTOSKILLS_REGISTRY_BASE_URL` to an HTTP or HTTPS directory containing `<skill>/<file>` to use a mirror. HTTPS is recommended. An explicit mirror bypasses the bundle service and GitHub fallback. The CLI never forwards GitHub tokens to custom mirrors or follows download redirects.
- Set `AUTOSKILLS_CACHE_DIR` to a dedicated directory to override `~/.cache/autoskills/skills-registry`. Cached files are verified again on use. Keep the cache if you need older pins offline. The `--clear-cache` command stops if it finds unrelated entries.
- Managed bundles allow up to 16 MiB per file, 128 MiB total, 10,000 files and directories combined and 64 directory levels. Compressed downloads are limited to 20 MiB and 32 MiB after decompression. The CLI limits project manifests to 4 MiB and lockfiles to 8 MiB. The dashboard previews up to 400,000 characters per document.

## Supported Technologies

AutoSkills recognizes 95 technologies and 24 combinations. Browse the [full detection map](https://github.com/midudev/autoskills/blob/main/packages/autoskills/skills-map.ts) or use the examples below to check how detection works.

### Frameworks & Libraries

| Technology           | Detected from                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| React                | `react`, `react-dom` packages                                                                                                                     |
| Next.js              | `next` package or `next.config.*`                                                                                                                 |
| Vue                  | `vue` package                                                                                                                                     |
| Nuxt                 | `nuxt` package or `nuxt.config.*`                                                                                                                 |
| Svelte               | `svelte`, `@sveltejs/kit` or `svelte.config.js`                                                                                                   |
| Angular              | `@angular/core` or `angular.json`                                                                                                                 |
| Astro                | `astro` package or `astro.config.*`                                                                                                               |
| Expo                 | `expo` package                                                                                                                                    |
| React Native         | `react-native` package                                                                                                                            |
| Flutter              | `pubspec.yaml` file with `flutter:` key                                                                                                           |
| Kotlin Multiplatform | Gradle with KMP plugin: `kotlin("multiplatform")`, `org.jetbrains.kotlin.multiplatform`, or `kotlin-multiplatform` in `gradle/libs.versions.toml` |
| Android              | Gradle with `com.android.application`, `com.android.library`, or `com.android.kotlin.multiplatform.library`                                       |
| Remotion             | `remotion`, `@remotion/cli`                                                                                                                       |
| GSAP                 | `gsap` package                                                                                                                                    |
| Three.js             | `three`, `@react-three/fiber`, `@react-three/drei`                                                                                                |
| Express              | `express` package                                                                                                                                 |
| Hono                 | `hono` package                                                                                                                                    |
| NestJS               | `@nestjs/core` package                                                                                                                            |
| Spring Boot          | Gradle with `spring-boot-starter` or `org.springframework.boot`                                                                                   |
| ASP.NET Core         | `.csproj` file with `Microsoft.NET.Sdk.Web`                                                                                                       |
| Blazor               | `.csproj` with `Microsoft.NET.Sdk.BlazorWebAssembly` or `Microsoft.AspNetCore.Components`                                                         |
| ASP.NET Minimal API  | `.csproj` with `Microsoft.AspNetCore.OpenApi` or `Swashbuckle.AspNetCore`                                                                         |

### Windows Desktop

| Technology    | Detected from                                                                                                               |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Windows Forms | `UseWindowsForms=true` or a `System.Windows.Forms` reference in `.csproj`, `.vbproj`, `.fsproj`, or `Directory.Build.props` |

Windows Forms detection uses the existing .NET directory scan (root and up to four nested directory levels, excluding hidden and generated directories). It ignores literal false conditions on Windows Forms properties, assembly references, and their property or item groups. It does not evaluate arbitrary MSBuild conditions or follow imports of custom `.props` or `.targets` files, including `Directory.Build.targets`.

### Styling & UI

| Technology   | Detected from                                             |
| ------------ | --------------------------------------------------------- |
| Tailwind CSS | `tailwindcss`, `@tailwindcss/vite` or `tailwind.config.*` |
| shadcn/ui    | `components.json`                                         |

### Runtimes & Tooling

| Technology | Detected from                                                |
| ---------- | ------------------------------------------------------------ |
| TypeScript | `typescript` package or `tsconfig.json`                      |
| Node.js    | `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `.nvmrc` |
| Bun        | `bun.lockb`, `bun.lock`, `bunfig.toml`                       |
| Dart       | `pubspec.yaml`                                               |
| Go         | `go.mod`, `go.work`                                          |
| Vite       | `vite` package or `vite.config.*`                            |
| Turborepo  | `turbo` package or `turbo.json`                              |
| Vitest     | `vitest` package or `vitest.config.*`                        |
| oxlint     | `oxlint` package or `.oxlintrc.json`                         |
| .NET       | `global.json`, `NuGet.Config`, `*.csproj`, `*.sln`           |
| C#         | `*.csproj`, `*.sln`                                          |

### Backend & Data

| Technology      | Detected from                                            |
| --------------- | -------------------------------------------------------- |
| Supabase        | `@supabase/supabase-js`, `@supabase/ssr`                 |
| Zod             | `zod` package                                            |
| React Hook Form | `react-hook-form` package                                |
| Neon Postgres   | `@neondatabase/serverless`                               |
| Prisma          | `prisma`, `@prisma/client`                               |
| Drizzle ORM     | `drizzle-orm`, `drizzle-kit`                             |
| Stripe          | `stripe`, `@stripe/stripe-js`, `@stripe/react-stripe-js` |
| Better Auth     | `better-auth` package                                    |

### Authentication

| Technology | Detected from                                                                                                         |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| Clerk      | `@clerk/nextjs`, `@clerk/react`, `@clerk/expo`, `@clerk/astro`, `@clerk/remix`, `@clerk/vue`, or any `@clerk/*` scope |

### Cloud & Deploy

| Technology        | Detected from                                                                   |
| ----------------- | ------------------------------------------------------------------------------- |
| Vercel            | `vercel.json`, `.vercel/`, `@astrojs/vercel`                                    |
| Cloudflare        | `cf`, `cloudflare.config.ts`, `@astrojs/cloudflare` or legacy Wrangler settings |
| Cloudflare Agents | `agents` package                                                                |
| Cloudflare AI     | `@cloudflare/ai` or an AI binding in Cloudflare configuration                   |
| Durable Objects   | `durableObjects` or `durable_objects` in Cloudflare configuration               |
| Azure             | `@azure/*` packages                                                             |
| AWS               | `@aws-sdk/*`, `aws-cdk*` packages                                               |

### AI

| Technology    | Detected from                                                 |
| ------------- | ------------------------------------------------------------- |
| Vercel AI SDK | `ai`, `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google` |
| ElevenLabs    | `elevenlabs` package                                          |

### Other

| Technology | Detected from                                                                               |
| ---------- | ------------------------------------------------------------------------------------------- |
| Playwright | `@playwright/test`, `playwright` or `playwright.config.*`                                   |
| SwiftUI    | `Package.swift`                                                                             |
| WordPress  | `wp-config.php`, `@wordpress/*`, `composer.json` with wpackagist, theme `style.css`         |
| Tauri      | `@tauri-apps/api`, `@tauri-apps/cli` or `src-tauri/tauri.conf.json`                         |
| Electron   | `electron` package, `electron-builder.yml`, `forge.config.js`, or `electron-vite.config.ts` |

### Web Frontend Detection

Even without a framework, `autoskills` scans your file tree for web frontend signals (`.html`, `.css`, `.scss`, `.vue`, `.svelte`, `.jsx`, `.tsx`, `.twig`, `.blade.php`, etc.) and suggests skills for frontend design, accessibility, and SEO.

## Combo Detection

These are examples of combinations detected within a single workspace.

- **Next.js + Supabase** — Supabase Postgres best practices for Next.js
- **Next.js + Vercel AI SDK** — AI SDK patterns with Next.js
- **Next.js + Playwright** — E2E testing best practices for Next.js
- **React + shadcn/ui** — shadcn component patterns with React
- **Tailwind CSS + shadcn/ui** — Tailwind v4 + shadcn integration
- **React Native + Expo** — Native UI patterns
- **React Hook Form + Zod** — Form validation patterns with Zod schemas
- **GSAP + React** — GSAP animation patterns in React
- **Cloudflare + Vite + Next.js** — Vinext migration guide
- **Node.js + Express** — Express server patterns

## License

CC-BY-NC-4.0 — Created by [@midudev](https://github.com/midudev)
