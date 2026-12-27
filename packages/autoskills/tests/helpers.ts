import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, type TestContext } from "node:test";

// Concurrent tests need their own directory, independent of suite hooks.
export function createTmpDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "autoskills-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function useTmpDir(prefix: string = "autoskills-"): { readonly path: string } {
  let path: string | undefined;
  afterEach(() => {
    if (path) rmSync(path, { recursive: true, force: true });
    path = undefined;
  });
  return {
    get path() {
      return (path ??= mkdtempSync(join(tmpdir(), prefix)));
    },
  };
}

export function writePackageJson(dir: string, data: Record<string, unknown> = {}): void {
  writeFileSync(join(dir, "package.json"), JSON.stringify(data));
}

export function writeJson(dir: string, relativePath: string, data: unknown): void {
  const fullPath = join(dir, relativePath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, JSON.stringify(data));
}

export function writeFile(dir: string, relativePath: string, content: string = ""): void {
  const fullPath = join(dir, relativePath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content);
}

export function addWorkspace(
  rootDir: string,
  workspacePath: string,
  packageJson: Record<string, unknown> = {},
): void {
  const fullPath = join(rootDir, workspacePath);
  mkdirSync(fullPath, { recursive: true });
  writeFileSync(join(fullPath, "package.json"), JSON.stringify(packageJson));
}
