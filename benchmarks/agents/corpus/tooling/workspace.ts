import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { assertTempPath } from "../../../retrieval/fixture.ts";

/**
 * Disposable materialization of the tooling fixture (`benchmarks/agents/corpus/tooling/fixture`).
 *
 * Copies committed bytes into a fresh `mkdtemp` directory behind `assertTempPath`, records a
 * content digest as fixture identity (no task here depends on git history), and never touches
 * the committed tree. No network or external dependency is involved.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

export const TOOLING_FIXTURE_DIR = resolve(HERE, "fixture");

export function listToolingFixtureFiles(directory = TOOLING_FIXTURE_DIR): string[] {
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

export function toolingFixtureDigest(directory = TOOLING_FIXTURE_DIR): string {
  const hash = createHash("sha256");
  for (const file of listToolingFixtureFiles(directory)) {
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

export interface MaterializedToolingFixture {
  readonly root: string;
  readonly fixtureCommit: string;
  cleanup(): void;
}

export async function materializeToolingFixture(): Promise<MaterializedToolingFixture> {
  const root = mkdtempSync(join(tmpdir(), "pi-pilot-tooling-"));
  assertTempPath(root);
  copyTree(TOOLING_FIXTURE_DIR, root);
  let cleaned = false;
  return {
    root,
    fixtureCommit: toolingFixtureDigest(),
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
