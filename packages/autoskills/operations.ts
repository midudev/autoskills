// One lazy entry for actions that can make network requests or write to the
// cache or project. Read-only commands and opening the desk avoid this graph.
export { clearAutoskillsCache, getAutoskillsCacheDir } from "./cache.ts";
export { changes } from "./changes.ts";
export { offerCliUpdate } from "./cli-update.ts";
export { installAll } from "./installer.ts";
