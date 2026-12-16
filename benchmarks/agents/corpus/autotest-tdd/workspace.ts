import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { assertTempPath } from "../../../retrieval/fixture.ts";

/**
 * Disposable materialization of the paired autotest-tdd fixture
 * (`benchmarks/agents/corpus/autotest-tdd/fixture`).
 *
 * Copies the committed bytes into a fresh `mkdtemp` directory behind `assertTempPath`, removes
 * only copies it created, and records a content digest as the fixture identity because no task
 * depends on git history.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** The committed pricing/order fixture, as plain files. Test data, not package code. */
export const AUTOTEST_TDD_FIXTURE_DIR = resolve(HERE, "fixture");

/** Every committed file under `directory`, repository-relative, sorted. */
export function listAutotestTddFixtureFiles(directory = AUTOTEST_TDD_FIXTURE_DIR): string[] {
  const files: string[] = [];
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const next = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(join(current, entry.name), next);
        continue;
      }
      if (entry.isFile()) {
        files.push(next);
      }
    }
  };
  walk(directory, "");
  return files.sort();
}

/** Stable identity of the fixture bytes, so a result names the exact content it ran against. */
export function autotestTddFixtureDigest(directory = AUTOTEST_TDD_FIXTURE_DIR): string {
  const hash = createHash("sha256");
  for (const file of listAutotestTddFixtureFiles(directory)) {
    hash.update(file);
    hash.update("\0");
    hash.update(readFileSync(join(directory, file)));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

function copyTree(source: string, target: string): void {
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(to, { recursive: true });
      copyTree(from, to);
      continue;
    }
    if (entry.isFile()) {
      writeFileSync(to, readFileSync(from));
    }
  }
}

export interface MaterializedAutotestTddFixture {
  readonly root: string;
  /** Content digest of the committed fixture; identical for every materialization. */
  readonly fixtureCommit: string;
  cleanup(): void;
}

export async function materializeAutotestTddFixture(): Promise<MaterializedAutotestTddFixture> {
  const root = mkdtempSync(join(tmpdir(), "pi-pilot-autotest-tdd-"));
  assertTempPath(root);
  copyTree(AUTOTEST_TDD_FIXTURE_DIR, root);
  let cleaned = false;
  return {
    root,
    fixtureCommit: autotestTddFixtureDigest(),
    cleanup: () => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      assertTempPath(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
