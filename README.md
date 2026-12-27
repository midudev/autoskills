<div align="center">

<a href="https://autoskills.sh">
  <img src="./public/og.jpg" width="100%" alt="AutoSkills — Agent skills for your stack" />
</a>

# AutoSkills

[Website](https://autoskills.sh) · [Command guide](https://autoskills.sh/#commands) · [Skills registry](https://autoskills.sh/#registry) · [CLI reference](./packages/autoskills/README.md)

</div>

AutoSkills helps you choose and maintain AI agent skills for a project. It checks which tools you actually use, explains each recommendation and lets you review changes before installing. Your team can reproduce the same skills from a lockfile.

## Try it in a project

Use Node.js 24 or newer. From the root of your project, preview what the CLI would install.

```sh
npx autoskills --dry-run
```

Run `npx autoskills@latest` in your terminal. Follow the private dashboard link above the menu to review your skills in the browser, or choose an action in the terminal. Use `npx autoskills ui` to open the dashboard directly. The examples below use `autoskills` as shorthand for `npx autoskills`.

## Update the CLI

In an interactive terminal, AutoSkills checks npm for a newer stable release at least 24 hours old. Press Enter to stay on your current version. If you accept, a global npm installation updates in place and restarts the command. With `npx` or a local checkout, the command runs once in a temporary installation. Project dependencies stay untouched.

Use `autoskills --version` to see the running version, `--no-update-check` to skip a check or `AUTOSKILLS_NO_UPDATE_CHECK=1` to opt out. The `autoskills update` command updates project skills.

## What should I install?

Suppose your monorepo has a Next.js store in `apps/store` and an Astro documentation site in `apps/docs`. AutoSkills looks at each workspace separately. It checks dependencies, versions, configuration files, scripts and a sample of imports. A dependency in one app cannot complete a technology combination in another.

```sh
autoskills --dry-run
autoskills --workspace apps/store --for testing --dry-run
autoskills --workspace apps/docs --minimal --dry-run
```

In this example, the testing preview suggests Playwright for the store. The minimal preview picks the Astro guide for the documentation site. Omit `--workspace` to combine suggestions and manage skills at the project root.

- **Recommended** skills start selected. Each match includes the evidence and workspace that triggered it.
- **Optional** skills cover extra tooling, patterns and related topics.
- **Specialized** skills cover specific work such as migrations. Use `--for` with `testing`, `performance`, `accessibility`, `security` or `migration` to focus on one task.

The [registry](https://autoskills.sh/#registry) lists 208 skills. Search by technology, skill name or author and filter by review status. The [detection map](./packages/autoskills/skills-map.ts) covers 95 technologies and 24 combinations.

## Manage installed skills

| Task                                                       | Command                            |
| ---------------------------------------------------------- | ---------------------------------- |
| Open the local project map and browse the catalog          | `autoskills ui`                    |
| Find a skill by name, author or technology                 | `autoskills search react`          |
| Choose specific skills                                     | `autoskills add accessibility seo` |
| Target specific agents                                     | `autoskills -a cursor claude-code` |
| Find missing skills, local edits, updates and broken links | `autoskills doctor`                |
| Inspect hashes, reviews, scripts and declared tools        | `autoskills audit`                 |
| Estimate the context used by project skills                | `autoskills context`               |
| List changed files across managed skills                   | `autoskills update --dry-run`      |
| Inspect a line-by-line preview                             | `autoskills update astro --diff`   |
| Update one managed skill                                   | `autoskills update astro`          |
| Recover its previous cached version                        | `autoskills restore astro`         |
| Remove a skill and its managed links                       | `autoskills remove astro`          |

### Read the project map

Select a tower in the dashboard to inspect a different part of your project.

- **Detection** shows the stack in each workspace.
- **Ranking** explains which skills are recommended, optional or specialized.
- **Integrity** highlights broken links, local changes and pending reviews.
- **Context** estimates description tokens separately from full `SKILL.md` files, counts shared links once and points out possible overlaps.

### Review before applying

Maintainers sync upstream skills into the AutoSkills registry. When enabled, an AI reviewer screens changes and a second model examines flagged cases. The CLI downloads selected bundles from the registry.

AutoSkills verifies downloaded files with SHA-256, stores shared copies under `.agents/skills` and records managed versions in `skills-lock.json`. Updates protect local edits and skills from other sources. A diff may download files to the cache. Restoring a previous version requires its verified local copy.

The CLI can fetch a compressed bundle from `autoskills.sh` in one request. It checks every file against the manifest shipped with the CLI and falls back to individual registry files if the bundle is missing or invalid. See the [CLI guide](./packages/autoskills/README.md#downloads-and-cache) for mirror settings, offline use and size limits.

A hash confirms file identity. Review the instructions and scripts yourself, especially for flagged skills. Expand the review notes in the web registry to see why a skill was flagged. A pending review means the registry review was skipped or is unavailable. The audit checks for common external commands and declared tools without executing them.

## Reproduce a team setup

Commit `skills-lock.json` and pin the same AutoSkills version in development and CI. With the manager available on your path, run these steps in the directory that owns the lockfile.

```sh
autoskills install --frozen-lockfile
autoskills check --json
```

The first command reproduces the locked bundles without rewriting the lock. The second reports drift and exits with code 1 if it finds missing recommendations, updates or integrity problems. Use `check --minimal` if your team only requires essential skills. A frozen install can succeed while the check reports a newly recommended skill.

Outside an interactive terminal, changes default to a preview. Both `--yes` and frozen installs stop before writing any skills if a selected bundle has a warning or lacks a matching review. Inspect the plan first. Use `--allow-warnings` to accept warnings or `--allow-pending` to accept unreviewed bundles for that command.

## Development

Use Bun 1.5+. You also need Node.js 24+, which runs `cf` and the published CLI. The website and CLI have separate lockfiles.

```sh
bun install --frozen-lockfile
bun run dev
```

To regenerate `public/og.jpg`, run `bun run og` with the `agent-browser` CLI and its browser installed. Normal builds use the checked-in image.

Build the static site and verify its content security policy and downloadable bundles before publishing the site.

```sh
bun run build
bun scripts/validate-site.mjs
```

To build and test the CLI, run the following from the repository root.

```sh
cd packages/autoskills
bun install --frozen-lockfile
bun run build
bun run validate:registry
bun run test
bun run test:node
```

For faster feedback while editing, run these from `packages/autoskills`.

| Command                                          | Scope                                                                      |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| `bun run test:watch tests/manager.test.ts`       | Rerun one suite when its files change. Omit the path to watch all suites.  |
| `bun run test:changed`                           | Run tests affected by uncommitted changes according to Bun's import graph. |
| `bun run test tests/detect.test.ts -t "Next.js"` | Run matching tests in one file.                                            |

The full Bun suite runs files in parallel with isolation. Run both full suites before submitting changes. Rebuild first if `dist/main.js` exists because the executable tests use that bundle.

## License

[CC BY-NC 4.0](./LICENSE) · Created by [@midudev](https://midu.dev)
