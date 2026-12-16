import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { REPO_TASKS } from "../../../../benchmarks/agents/corpus/repos/tasks.ts";
import { axisForFront, tierForChange, tierForSearchSpace } from "../../../../benchmarks/agents/tier.ts";

test("the search-space boundaries are the ones the spec states", () => {
  assert.equal(tierForSearchSpace({ candidates: 3, hops: 1, ambiguous: false }), "small");
  assert.equal(tierForSearchSpace({ candidates: 10, hops: 1, ambiguous: false }), "small");
  assert.equal(tierForSearchSpace({ candidates: 11, hops: 1, ambiguous: false }), "medium");
  assert.equal(tierForSearchSpace({ candidates: 60, hops: 1, ambiguous: false }), "medium");
  assert.equal(tierForSearchSpace({ candidates: 61, hops: 1, ambiguous: false }), "large");
  assert.equal(tierForSearchSpace({ candidates: 2, hops: 1, ambiguous: true }), "medium");
  assert.equal(tierForSearchSpace({ candidates: 2, hops: 2, ambiguous: false }), "large");
});

test("the change-size boundaries are the ones the spec states", () => {
  assert.equal(tierForChange({ files: 1, netLines: 10, touchesTests: false }), "small");
  assert.equal(tierForChange({ files: 2, netLines: 12, touchesTests: false }), "medium");
  assert.equal(tierForChange({ files: 3, netLines: 30, touchesTests: false }), "medium");
  assert.equal(tierForChange({ files: 4, netLines: 20, touchesTests: false }), "medium");
  assert.equal(tierForChange({ files: 6, netLines: 30, touchesTests: false }), "medium");
  assert.equal(tierForChange({ files: 7, netLines: 20, touchesTests: false }), "large");
  assert.equal(tierForChange({ files: 1, netLines: 40, touchesTests: false }), "large");
  assert.equal(tierForChange({ files: 2, netLines: 12, touchesTests: true }), "large");
});

test("each front is graded on its own axis", () => {
  assert.equal(axisForFront("exploration"), "search");
  assert.equal(axisForFront("implementation"), "change");
  assert.equal(axisForFront("verification"), "change");
});

/**
 * A declared tier is a claim about the repository. This recomputes it from the clone, so a label that
 * drifted from the corpus fails here instead of silently mis-grouping every later number.
 */
test("every repository task's tier matches its measured search space", (t) => {
  const cache = join(
    process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache"),
    "pi-code-intelligence",
    "bench-repos",
  );
  for (const task of REPO_TASKS) {
    const search = task.search;
    if (task.front !== "exploration" || search === undefined) {
      continue;
    }
    const slug = (task.repo?.url ?? "").replace(/\.git$/, "").replace(/^[a-z+]+:\/\//i, "").replace(/[^A-Za-z0-9._-]+/g, "-").toLowerCase();
    const root = join(cache, slug);
    if (!existsSync(join(root, ".git"))) {
      t.diagnostic(`no clone for ${task.id}; run a plan once to warm the cache`);
      continue;
    }
    // The candidate space is how much has to be searched, not how many files match: a question that
    // points at a 321-file tree is a large task even when only 26 files match the pattern.
    let candidates = 0;
    const walk = (dir: string): void => {
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        const relative = `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
          walk(relative);
        } else if (entry.isFile()) {
          candidates += 1;
        }
      }
    };
    walk(search.directory);
    const computed = tierForSearchSpace({ candidates, hops: search.hops, ambiguous: search.ambiguous });
    assert.equal(computed, task.tier, `${task.id}: ${candidates} candidates, declared ${task.tier}, computed ${computed}`);
  }
});
