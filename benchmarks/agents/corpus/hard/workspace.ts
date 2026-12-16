import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { assertTempPath } from "../../../retrieval/fixture.ts";

/**
 * Disposable materialization of the hard fixture (`benchmarks/agents/corpus/hard/fixtures/service-repo`).
 *
 * Like the headroom and non-code fixtures it copies the committed bytes into a fresh `mkdtemp`
 * directory behind `assertTempPath`, removes only copies it created, and records a content digest as
 * the fixture identity because none of these tasks depends on git history.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** The committed vulnerable-service fixture, as plain files. Test data, not package code. */
export const HARD_FIXTURE_DIR = resolve(HERE, "fixtures", "service-repo");

/** Every committed file under `directory`, repository-relative, sorted. */
export function listHardFixtureFiles(directory = HARD_FIXTURE_DIR): string[] {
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
export function hardFixtureDigest(directory = HARD_FIXTURE_DIR): string {
  const hash = createHash("sha256");
  for (const file of listHardFixtureFiles(directory)) {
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

export interface MaterializedHardFixture {
  readonly root: string;
  /** Content digest of the committed fixture; identical for every materialization. */
  readonly fixtureCommit: string;
  cleanup(): void;
}

export async function materializeHardFixture(): Promise<MaterializedHardFixture> {
  const root = mkdtempSync(join(tmpdir(), "pi-pilot-hard-"));
  assertTempPath(root);
  copyTree(HARD_FIXTURE_DIR, root);
  return {
    root,
    fixtureCommit: hardFixtureDigest(),
    cleanup: () => {
      assertTempPath(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
