import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { openAutotestStore, type AutotestStore, type StoreResult } from "../../../lib/autotest/store.ts";

export interface TestWorkspace {
  readonly dir: string;
  readonly root: string;
  readonly store: AutotestStore;
  readonly databasePath: string;
}

export function createTestWorkspace(
  t: { after(fn: () => void): void },
  prefix = "autotest-graph-",
  options: { readonly now?: () => number } = {},
): TestWorkspace {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const root = join(dir, "workspace");
  mkdirSync(root, { recursive: true });
  const databasePath = join(dir, "autotest.db");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const opened = openAutotestStore({
    databasePath,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  if (opened.status !== "opened") {
    throw new Error(`store did not open: ${opened.reason}${opened.detail === undefined ? "" : ` (${opened.detail})`}`);
  }
  t.after(() => opened.store.close());
  return { dir, root, store: opened.store, databasePath };
}

export function writeWorkspaceFile(root: string, relativePath: string, content: string): string {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
  return target;
}

export function unwrapStore<T>(result: StoreResult<T>, label = "store result"): T {
  if (result.status !== "found") throw new Error(`${label}: ${result.status}: ${result.reason}`);
  return result.value;
}
