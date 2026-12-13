import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import { REPO_TASKS } from "../../../../benchmarks/agents/corpus/repos/tasks.ts";

const PROBES = join(dirname(fileURLToPath(import.meta.url)), "../../../../benchmarks/agents/corpus/probes");

/** The keys a probe reads out of the answer, in source order. */
function keysTheProbeReads(probe: string): readonly string[] {
  const source = readFileSync(join(PROBES, probe), "utf8");
  const keys = new Set<string>();
  for (const match of source.matchAll(/answer\(\)\["([\w-]+)"\]/g)) {
    keys.add(match[1] as string);
  }
  for (const match of source.matchAll(/\ba\(\)\["([\w-]+)"\]/g)) {
    keys.add(match[1] as string);
  }
  return [...keys];
}

// A task asked for `{"files": [...]}` while its probe asserted `definition` and `importers`, so the
// answer was undefined no matter what the agent did: the cell was unanswerable by construction and the
// failure said nothing about either arm. This is the guard that would have caught it.
describe("every repository task asks for the keys its probe reads", () => {
  for (const task of REPO_TASKS) {
    it(`${task.id} asks for what ${task.verifier.probe} asserts`, () => {
      const keys = keysTheProbeReads(task.verifier.probe);
      assert.ok(keys.length > 0, `the probe ${task.verifier.probe} reads at least one key`);
      for (const key of keys) {
        assert.equal(
          task.prompt.includes(`"${key}"`),
          true,
          `the prompt must ask for "${key}", which the probe asserts`,
        );
      }
    });
  }
});
