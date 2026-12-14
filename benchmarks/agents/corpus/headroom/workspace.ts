import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { assertTempPath } from "../../../retrieval/fixture.ts";

/**
 * Disposable materialization of the headroom fixture (`benchmarks/fixtures/headroom-repo`) and the
 * one measurement the corpus derives from it rather than declaring.
 *
 * The headroom corpus is the answered question "what can this package answer that a text search
 * cannot": every task on it is a classification, a caller set, an ordered chain or a chain of trust
 * over a tree whose modules reach each other through barrels, aliases, a namespace import and a
 * runtime route table. That is why its tier is measured from the committed bytes — the size of the
 * search space is a property of the tree, not of a label someone typed next to the prompt.
 *
 * Like the other suites it copies into a fresh `mkdtemp` directory behind `assertTempPath` and
 * removes only copies it created. The fixture carries no scripted git history: none of these
 * questions is answered from a commit, so the copy is plain files and the recorded `fixtureCommit`
 * is a content digest of exactly those bytes.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** The committed headroom fixture, as plain files. Test data, not package code. */
export const HEADROOM_FIXTURE_DIR = resolve(HERE, "..", "..", "..", "fixtures", "headroom-repo");

/** Every committed file under `directory`, repository-relative, sorted. */
export function listFixtureFiles(directory = HEADROOM_FIXTURE_DIR): string[] {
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
export function fixtureDigest(directory = HEADROOM_FIXTURE_DIR): string {
  const hash = createHash("sha256");
  for (const file of listFixtureFiles(directory)) {
    hash.update(file);
    hash.update("\0");
    hash.update(readFileSync(join(directory, file)));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

/**
 * How many files the question's subtree holds: the candidate space a task is graded on.
 *
 * Counted from the committed fixture on every read instead of written down beside the task, because
 * a candidate count that drifts from the tree silently mis-groups every later number.
 */
export function candidateCount(directory: string, fixtureRoot = HEADROOM_FIXTURE_DIR): number {
  return listFixtureFiles(join(fixtureRoot, directory)).length;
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

export interface MaterializedHeadroomFixture {
  readonly root: string;
  /** Content digest of the committed fixture; identical for every materialization. */
  readonly fixtureCommit: string;
  cleanup(): void;
}

export async function materializeHeadroomFixture(): Promise<MaterializedHeadroomFixture> {
  const root = mkdtempSync(join(tmpdir(), "pi-pilot-headroom-"));
  assertTempPath(root);
  copyTree(HEADROOM_FIXTURE_DIR, root);
  return {
    root,
    fixtureCommit: fixtureDigest(),
    cleanup: () => {
      assertTempPath(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
