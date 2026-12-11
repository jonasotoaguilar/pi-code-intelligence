import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { assertTempPath } from "../../workspace.ts";

/**
 * Disposable materialization of the non-code fixture (`benchmarks/fixtures/non-code-repo`).
 *
 * The non-code suite runs on the fixture the offline half of B03a measures, so its evidence is the
 * same bytes the §10.1 gold was annotated against. That fixture carries no scripted git history:
 * a non-code question is answered from documentation, configuration and source, never from a
 * commit, so the copy is plain files and the recorded `fixtureCommit` is a content digest instead
 * of a hash that does not exist.
 *
 * Like `workspace.ts` it copies into a fresh `mkdtemp` directory behind `assertTempPath` and
 * removes only copies it created.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** The committed non-code fixture, as plain files. Test data, not package code. */
export const NON_CODE_FIXTURE_DIR = resolve(HERE, "..", "..", "..", "fixtures", "non-code-repo");

/** Every committed file, repository-relative, sorted; the verifier compares a copy against it. */
export function listFixtureFiles(directory = NON_CODE_FIXTURE_DIR): string[] {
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
export function fixtureDigest(directory = NON_CODE_FIXTURE_DIR): string {
  const hash = createHash("sha256");
  for (const file of listFixtureFiles(directory)) {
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

export interface MaterializedNonCodeFixture {
  readonly root: string;
  /** Content digest of the committed fixture; identical for every materialization. */
  readonly fixtureCommit: string;
  cleanup(): void;
}

export async function materializeNonCodeFixture(): Promise<MaterializedNonCodeFixture> {
  const root = mkdtempSync(join(tmpdir(), "pi-pilot-non-code-"));
  assertTempPath(root);
  copyTree(NON_CODE_FIXTURE_DIR, root);
  return {
    root,
    fixtureCommit: fixtureDigest(),
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
