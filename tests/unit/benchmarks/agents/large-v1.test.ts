import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { LARGE_V1_TASKS } from "../../../../benchmarks/agents/corpus/large-v1/tasks.ts";
import { SUITES, SUITE_NAMES, buildPlan } from "../../../../benchmarks/agents/plan.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBES_DIR = join(HERE, "../../../../benchmarks/agents/corpus/probes");
const MODEL = "example/model";

/** Agent-tool names a natural objective prompt must never mention (S16: no tool hints). */
const TOOL_WORDS = ["explore", "search", "read", "edit", "write", "rewrite", "bash", "codemode", "grep"] as const;

test("the large-v1 suite is registered with A and S by default and L1S/LPR selectable", () => {
  assert.ok(SUITE_NAMES.includes("large-v1"), "large-v1 is reachable by its own name");
  assert.equal(SUITES["large-v1"].name, "large-v1");
  assert.equal(SUITES["large-v1"].tasks, LARGE_V1_TASKS, "the registry holds the corpus itself");
  assert.deepEqual(SUITES["large-v1"].arms.map((a) => a.id), ["A", "S"], "defaults: bare Pi against the shipped surface");
  const selectable = (SUITES["large-v1"].selectableArms ?? []).map((a) => a.id);
  assert.deepEqual(selectable.slice(0, 2), ["L1S", "LPR"], "discovery arms are selectable without changing the default plan");
  assert.ok(selectable.includes("GR3") && selectable.includes("GR4"), "the GXP grep arms are selectable on large-v1");
  assert.equal(selectable.includes("S"), false, "selectable arms never duplicate a default arm");
  const plan = buildPlan({ tasks: LARGE_V1_TASKS, arms: [...SUITES["large-v1"].arms, ...(SUITES["large-v1"].selectableArms ?? [])], model: MODEL, suite: "large-v1", repetitions: 1 });
  assert.equal(plan.cells.length, LARGE_V1_TASKS.length * (2 + selectable.length), "one cell per task, arm and repetition");
  const defaults = buildPlan({ tasks: SUITES["large-v1"].tasks, arms: SUITES["large-v1"].arms, model: MODEL, suite: "large-v1" });
  assert.equal(defaults.cells.length, 12, "the default A/S plan is unchanged at 6 x 2");
});

test("six tasks, two per available ecosystem, each pinned at a parent commit", () => {
  assert.equal(LARGE_V1_TASKS.length, 6);
  assert.equal(new Set(LARGE_V1_TASKS.map((t) => t.id)).size, 6, "task ids are unique");
  const byUrl = new Map<string, number>();
  for (const task of LARGE_V1_TASKS) {
    assert.ok(task.repo !== undefined, `${task.id} is repository-backed`);
    byUrl.set(task.repo.url, (byUrl.get(task.repo.url) ?? 0) + 1);
    assert.equal(task.change?.files, task.verifier.editable?.length, `${task.id}: metadata files match the editable list`);
    assert.ok((task.change?.files ?? 0) >= 2, `${task.id}: the reference change touches at least two source files`);
    assert.ok((task.change?.grossLines ?? 0) > 0, `${task.id}: gross changed lines recorded`);
    assert.ok((task.change?.repoLoc ?? 0) > 5_000, `${task.id}: repository size recorded`);
    assert.ok(task.change?.changeCommit !== undefined && task.change.changeCommit.length === 40, `${task.id}: reference change commit recorded`);
    assert.notEqual(task.repo.commit, task.change?.changeCommit, `${task.id}: the cell pins the PARENT, never the change itself (S16)`);
    assert.ok(task.change?.testCommand !== undefined && task.change.testCommand.length > 0, `${task.id}: verifier command recorded`);
    assert.ok(task.limits.maxTurns >= 28, `${task.id}: turn cap stays generous; not tightened to favour batching (S15)`);
  }
  assert.deepEqual([...byUrl.values()].sort(), [2, 2, 2], "two Go, two Rust, two JavaScript tasks");
  // The second zoekt task's parent is the first task's change commit: the pins form a real chain.
  const z1 = LARGE_V1_TASKS.find((t) => t.id === "large-zoekt-replacement-char");
  const z2 = LARGE_V1_TASKS.find((t) => t.id === "large-zoekt-bm25-regexp-terms");
  assert.equal(z2?.repo?.commit, z1?.change?.changeCommit, "zoekt pins chain parent -> change -> parent");
});

test("prompts leak no tool names, answer paths, or reference commits", () => {
  for (const task of LARGE_V1_TASKS) {
    const lower = task.prompt.toLowerCase();
    for (const word of TOOL_WORDS) {
      assert.ok(!new RegExp(`\\b${word}\\b`).test(lower), `${task.id}: prompt must not name the ${word} tool`);
    }
    for (const file of task.verifier.editable ?? []) {
      assert.ok(!task.prompt.includes(file), `${task.id}: prompt must not contain the answer path ${file}`);
      const base = file.split("/").pop() ?? file;
      assert.ok(!task.prompt.includes(base), `${task.id}: prompt must not contain the answer basename ${base}`);
    }
    assert.ok(!task.prompt.includes(task.change?.changeCommit ?? "∅"), `${task.id}: prompt must not contain the reference commit`);
    assert.ok(!task.prompt.includes(task.repo?.commit ?? "∅"), `${task.id}: prompt must not contain the pinned commit`);
  }
});

test("probes accept equivalent subset solutions: at-least-one editable file, never all-files-changed (S16)", () => {
  // Behavioural anchors that must survive any probe loosening: each probe must still
  // assert the prompted behaviour, not merely that some file changed.
  const BEHAVIOUR_ANCHORS: Record<string, readonly string[]> = {
    "large-zoekt-fffd.test.ts": ["TestLargeV1ReplacementCharacter"],
    "large-zoekt-bm25.test.ts": ["TestSearchBM25CountsRegexpTermsSeparately"],
    "large-astgrep-outline.test.ts": ["extracts_decorated_javascript_signatures_from_declaration_lines", "extracts_decorated_typescript_signatures_from_declaration_lines"],
    "large-astgrep-verify.test.ts": ["test_sg_test_rejects_paths_in_snapshot_ids", "test_sg_test_preserves_orphaned_snapshots"],
    "large-fastify-query.test.ts": ["FST_ERR_ROUTE_MISSING_CONTENT_TYPE", "FST_ERR_CTP_EMPTY_JSON_BODY"],
    "large-fastify-clamp.test.ts": ["statusCode above 599 falls back to 500"],
  };
  for (const task of LARGE_V1_TASKS) {
    const source = readFileSync(join(PROBES_DIR, task.verifier.probe), "utf8");
    assert.ok(!source.includes("all changed"), `${task.id}: probe must not require \"all files changed\"`);
    assert.ok(!source.includes("assert.notEqual(readFileSync"), `${task.id}: probe must not require each reference file individually`);
    assert.match(source, /at least one editable file changed/, `${task.id}: probe requires at least one editable file changed`);
    assert.match(source, /changed\.length >= 1/, `${task.id}: the at-least-one check is a real length guard, not a label`);
    for (const anchor of BEHAVIOUR_ANCHORS[task.verifier.probe] ?? []) {
      assert.ok(source.includes(anchor), `${task.id}: probe still asserts behaviour via ${anchor}`);
    }
    assert.ok((BEHAVIOUR_ANCHORS[task.verifier.probe]?.length ?? 0) > 0, `${task.id}: behavioural anchor recorded for probe ${task.verifier.probe}`);
    // At least two node tests per probe: the mutation gate plus behavioural assertion(s).
    assert.ok((source.match(/\ntest\(/g) ?? []).length >= 2, `${task.id}: mutation gate did not replace the behavioural tests`);
    // FILES must mirror the task's editable list so the gate cannot name a protected path.
    for (const file of task.verifier.editable ?? []) {
      assert.ok(source.includes(`"${file}"`), `${task.id}: probe FILES lists editable ${file}`);
    }
  }
});

test("verifiers are independent probes protecting the untouched tree", () => {
  for (const task of LARGE_V1_TASKS) {
    assert.deepEqual(task.verifier.protectedPaths, ["."], `${task.id}: the whole tree is protected outside the editable files`);
    assert.ok(!task.verifier.probe.includes("/"), `${task.id}: flat probe name, the corpus/probes convention`);
    assert.ok(
      existsSync(join(PROBES_DIR, task.verifier.probe)),
      `${task.id}: probe ${task.verifier.probe} exists under corpus/probes`,
    );
  }
  // Toolchain-backed tasks install runtime deps once in the cache; compiled-language tasks do not.
  for (const task of LARGE_V1_TASKS) {
    const isFastify = task.repo?.url.includes("fastify") === true;
    assert.equal(task.repo?.install === true, isFastify, `${task.id}: install flag matches its ecosystem`);
  }
});
