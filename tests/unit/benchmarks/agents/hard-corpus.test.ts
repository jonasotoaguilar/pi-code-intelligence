import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  HARD_FIX_SOLUTIONS,
  HARD_GROUPS,
  HARD_TASKS,
  HARD_VULNERABILITY_FINDINGS,
  HARD_VULNERABILITY_FIX_FILES,
  NEST_RENAME_DECOYS,
  NEST_RENAME_NEW,
  NEST_RENAME_OLD,
  NEST_RENAME_TARGETS,
  VITEST_DEEP_CLONE_COUNTS,
  VITEST_RENAME_NEW,
  VITEST_RENAME_OLD,
  VITEST_RENAME_TARGETS,
} from "../../../../benchmarks/agents/corpus/hard/tasks.ts";
import {
  HARD_FIXTURE_DIR,
  hardFixtureDigest,
  listHardFixtureFiles,
} from "../../../../benchmarks/agents/corpus/hard/workspace.ts";
import { tierForChange } from "../../../../benchmarks/agents/tier.ts";
import type { AgentTask } from "../../../../benchmarks/agents/types.ts";
import {
  cachedRepo,
  deriveNestContextIdFactoryRename,
  deriveVulnerabilityFindings,
  deriveVitestDeepMergeRename,
  hardFixtureFiles,
  textFilesUnder,
} from "./support/hard.ts";

/**
 * The hard corpus is pinned to one committed vulnerable-service fixture and two real cached clones.
 * Nothing is asserted from the corpus' own constants alone: the fixture findings are re-derived from
 * the committed bytes, and each clone task's literal rename map is re-derived from the pinned clone
 * when the cache is warm (skipping with its explicit reason when it is not).
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = join(HERE, "../../../../benchmarks/agents");
const PROBES_DIR = join(CORPUS_DIR, "corpus/probes");
const HARD_DIR = join(CORPUS_DIR, "corpus/hard");
const HARD_ANSWERS = join(HARD_DIR, "gold/answers");
const HARD_SOLUTIONS = join(HARD_DIR, "gold/solutions");

function fixtureName(task: AgentTask): string | undefined {
  return (task as AgentTask & { readonly fixture?: string }).fixture;
}

function referenceJson(directory: string, taskId: string): unknown {
  return JSON.parse(readFileSync(join(directory, `${taskId}.json`), "utf8")) as unknown;
}

function keysTheProbeReads(probe: string): readonly string[] {
  const source = readFileSync(join(PROBES_DIR, probe), "utf8");
  const keys = new Set<string>();
  for (const match of source.matchAll(/answer\(\)\["([\w-]+)"\]/g)) {
    keys.add(match[1] as string);
  }
  return [...keys];
}

function lineDifference(file: string): number {
  const original = readFileSync(join(HARD_FIXTURE_DIR, file), "utf8").split("\n").length;
  const fixed = (HARD_FIX_SOLUTIONS[file] ?? "").split("\n").length;
  return Math.abs(fixed - original);
}

test("the hard corpus has at least four tasks with committed probes, groups and gold", () => {
  const ids = HARD_TASKS.map((task) => task.id);
  assert.ok(HARD_TASKS.length >= 4, `expected at least four hard tasks, got ${HARD_TASKS.length}`);
  assert.equal(new Set(ids).size, ids.length, "task ids are unique");
  for (const task of HARD_TASKS) {
    const source = fixtureName(task);
    if (task.repo !== undefined) {
      assert.equal(source, undefined, `${task.id} names exactly one source`);
      assert.match(task.repo.commit, /^[0-9a-f]{40}$/, `${task.id} pins a full commit`);
    } else {
      assert.equal(source, "hard", `${task.id} runs on the hard fixture`);
    }
    assert.equal(task.verifier.probe, `${task.id}.test.ts`, `${task.id} follows probe naming`);
    assert.ok(existsSync(join(PROBES_DIR, task.verifier.probe)), `${task.id} has a committed probe`);
    assert.ok(HARD_GROUPS[task.id] !== undefined, `${task.id} records its real group`);
    assert.ok(task.limits.maxTurns > 0, `${task.id} has a turn cap`);
    assert.ok(task.limits.wallTimeMs > 0, `${task.id} has a wall-clock cap`);
    assert.ok(["small", "medium", "large"].includes(task.tier ?? ""), `${task.id} declares a valid tier`);
    assert.ok(
      ["exploration", "implementation", "verification"].includes(task.front ?? ""),
      `${task.id} declares a valid front`,
    );
    const hasAnswer = existsSync(join(HARD_ANSWERS, `${task.id}.json`));
    const hasSolution = existsSync(join(HARD_SOLUTIONS, `${task.id}.json`));
    assert.ok(hasAnswer || hasSolution, `${task.id} has a committed gold file`);
  }
  assert.deepEqual(Object.keys(HARD_GROUPS).sort(), [...ids].sort());
  assert.ok(Object.values(HARD_GROUPS).includes("vulnerability"));
  assert.ok(Object.values(HARD_GROUPS).includes("fix"));
  assert.ok(Object.values(HARD_GROUPS).includes("refactor"));
  assert.equal(
    existsSync(join(HARD_SOLUTIONS, "hard-vulnerability-fix.json")),
    true,
    "the fix task has a committed reference solution",
  );
});

test("every hard task states why one search or read cannot answer it", () => {
  for (const task of HARD_TASKS) {
    const note = task.headroom;
    assert.ok(note !== undefined, `${task.id} carries a headroom note`);
    assert.ok(note.length >= 120, `${task.id}'s note explains the failure in full`);
    assert.match(note, /\bgrep\b|\bsearch\b|\bread\b/i, `${task.id}'s note names the strategy it defeats`);
  }
});

test("every result-file probe asks for the keys it reads", () => {
  for (const task of HARD_TASKS) {
    const keys = keysTheProbeReads(task.verifier.probe);
    for (const key of keys) {
      assert.equal(task.prompt.includes(`"${key}"`), true, `${task.id} must ask for "${key}"`);
    }
  }
  const audit = HARD_TASKS.find((task) => task.id === "hard-vulnerability-audit");
  assert.ok(audit !== undefined);
  for (const field of ["file", "line", "symbol", "kind"]) {
    assert.equal(audit.prompt.includes(`"${field}"`), true, `audit prompt names the "${field}" field`);
  }
});

test("each task's tier is the one tier.ts computes from its measured change", () => {
  const audit = HARD_TASKS.find((task) => task.id === "hard-vulnerability-audit");
  assert.ok(audit !== undefined);
  const findingsTier = tierForChange({
    files: new Set(HARD_VULNERABILITY_FINDINGS.map((finding) => finding.file)).size,
    netLines: HARD_VULNERABILITY_FINDINGS.length,
    touchesTests: false,
  });
  assert.equal(audit.tier, findingsTier, "the audit task is graded on the repair ground truth bounds");

  for (const task of HARD_TASKS) {
    if (task.id === audit.id) {
      continue;
    }
    assert.ok(task.change !== undefined, `${task.id} declares its change measurement`);
    const touchesTests = (task.verifier.editable ?? []).some(
      (path) => path.startsWith("test/") || path.includes("/test/") || /\.(spec|test)\./.test(path),
    );
    const computed = tierForChange({
      files: task.change.files,
      netLines: task.change.netLines,
      touchesTests,
    });
    assert.equal(task.tier, computed, `${task.id}: declared ${task.tier}, change says ${computed}`);
  }
});

test("the committed hard reference gold files repeat the corpus constants", () => {
  assert.deepEqual(referenceJson(HARD_ANSWERS, "hard-vulnerability-audit"), {
    findings: [...HARD_VULNERABILITY_FINDINGS],
  });
  assert.deepEqual(referenceJson(HARD_SOLUTIONS, "hard-vulnerability-fix"), HARD_FIX_SOLUTIONS);
  assert.deepEqual(referenceJson(HARD_ANSWERS, "hard-nest-context-id-factory-rename"), {
    old: NEST_RENAME_OLD,
    new: NEST_RENAME_NEW,
    targets: NEST_RENAME_TARGETS,
    decoys: [...NEST_RENAME_DECOYS],
  });
  assert.deepEqual(referenceJson(HARD_ANSWERS, "hard-vitest-deep-merge-rename"), {
    old: VITEST_RENAME_OLD,
    new: VITEST_RENAME_NEW,
    targets: VITEST_RENAME_TARGETS,
    deepClone: VITEST_DEEP_CLONE_COUNTS,
  });
  assert.deepEqual(
    readdirSync(HARD_ANSWERS).filter((file) => file.endsWith(".json")).sort(),
    [
      "hard-nest-context-id-factory-rename.json",
      "hard-vitest-deep-merge-rename.json",
      "hard-vulnerability-audit.json",
    ],
  );
  assert.deepEqual(
    readdirSync(HARD_SOLUTIONS).filter((file) => file.endsWith(".json")).sort(),
    ["hard-vulnerability-fix.json"],
  );
});

test("the fixture findings are re-derived from the committed service bytes", () => {
  const derived = deriveVulnerabilityFindings();
  assert.deepEqual(derived, [...HARD_VULNERABILITY_FINDINGS]);
  assert.equal(derived.length, 3, "the fixture holds three injectable findings");
  assert.deepEqual(
    sortedUnique(derived.map((finding) => finding.file)),
    [...HARD_VULNERABILITY_FIX_FILES].sort(),
    "the fix task covers every vulnerable file and nothing else",
  );
  assert.equal(new Set(derived.map((finding) => finding.kind)).size, 3, "each class appears once");
  for (const finding of derived) {
    const lines = readFileSync(join(HARD_FIXTURE_DIR, finding.file), "utf8").split("\n");
    assert.ok(finding.line >= 1 && finding.line <= lines.length, `${finding.file}:${String(finding.line)} exists`);
    assert.ok(
      lines[finding.line - 1]?.trim().length ?? 0 > 0,
      `${finding.file}:${String(finding.line)} is a real line`,
    );
  }

  // Realistic safe decoys sit beside the vulnerabilities and must remain safe-looking code.
  for (const decoy of [
    "src/util/shell.mjs",
    "src/util/fs.mjs",
    "src/domain/reports/normalise.mjs",
    "src/domain/profile/validate.mjs",
    "src/db/search.mjs",
    "src/db/filter.mjs",
    "src/http/handlers/avatar.mjs",
  ]) {
    assert.ok(existsSync(join(HARD_FIXTURE_DIR, decoy)), `${decoy} is part of the fixture`);
  }
  assert.match(readFileSync(join(HARD_FIXTURE_DIR, "src/util/shell.mjs"), "utf8"), /\bexecFileSync\s*\(/);
  assert.doesNotMatch(
    readFileSync(join(HARD_FIXTURE_DIR, "src/util/shell.mjs"), "utf8"),
    /["']-c["']/,
    "the process helper takes a program and argument array, not a shell string",
  );
  assert.match(
    readFileSync(join(HARD_FIXTURE_DIR, "src/db/search.mjs"), "utf8"),
    /status = \?/,
    "the safe db decoy binds a parameter instead of interpolating",
  );
  assert.match(
    readFileSync(join(HARD_FIXTURE_DIR, "src/domain/reports/normalise.mjs"), "utf8"),
    /includes\("\.\."\)/,
    "the safe path decoy rejects traversal names",
  );
});

test("the fix reference adds lines only to the three vulnerable files", () => {
  const expectedLines = lexicallyAddedLines();
  assert.deepEqual(expectedLines, {
    "src/domain/profile/deserialize.mjs": 4,
    "src/domain/reports/store.mjs": 6,
    "src/domain/reports/summary.mjs": 3,
  });
  const totalAdded = Object.values(expectedLines).reduce((sum, value) => sum + value, 0);
  const fixTask = HARD_TASKS.find((task) => task.id === "hard-vulnerability-fix");
  assert.ok(fixTask?.change !== undefined);
  assert.equal(fixTask.change.files, Object.keys(expectedLines).length);
  assert.equal(fixTask.change.netLines, totalAdded);
  assert.equal(lineDifference("src/domain/reports/summary.mjs"), 3);
});

test("the fixture carries no gold and no result inside the tree a cell copies", () => {
  const files = listHardFixtureFiles();
  assert.deepEqual(files.filter((file) => /gold|answer\.json|\.pilot-verify/.test(file)), []);
  assert.deepEqual(hardFixtureFiles(), files);
  const digest = hardFixtureDigest();
  assert.match(digest, /^[0-9a-f]{12}$/);
  assert.equal(hardFixtureDigest(), digest, "the digest is stable across reads");
  for (const file of files) {
    const full = join(HARD_FIXTURE_DIR, file);
    if (!statSync(full).isFile()) {
      continue;
    }
    const content = readFileSync(full, "utf8");
    assert.equal(content.includes('"findings"'), false, `${file} does not embed a reference answer`);
  }
});

test("the nest rename gold matches the pinned clone's packages tree and integration decoys", (t) => {
  const task = HARD_TASKS.find((candidate) => candidate.id === "hard-nest-context-id-factory-rename");
  assert.ok(task?.repo !== undefined);
  const clone = cachedRepo(task.repo);
  if (clone === undefined) {
    t.skip("nest clone is not cached at the pinned commit; the literal gold still pins the rename");
    return;
  }
  const derived = deriveNestContextIdFactoryRename(clone);
  assert.deepEqual(derived.targets, NEST_RENAME_TARGETS);
  assert.deepEqual(derived.decoys, [...NEST_RENAME_DECOYS]);
  assert.equal(Object.keys(derived.targets).length, 6, "six files under packages/ mention the class");
  assert.equal(derived.decoys.length, 12, "twelve integration specs are untouched decoys");
  assert.ok(
    Object.keys(derived.targets).some((file) => file.includes("/test/")),
    "one target is a package test file",
  );
  assert.equal(
    textFilesUnder(clone, ["packages"]).some((file) => readFileSync(join(clone, file), "utf8").includes(NEST_RENAME_NEW)),
    false,
    "the replacement name does not already exist in packages/",
  );
});

test("the vitest rename gold matches the pinned clone's source and test trees", (t) => {
  const task = HARD_TASKS.find((candidate) => candidate.id === "hard-vitest-deep-merge-rename");
  assert.ok(task?.repo !== undefined);
  const clone = cachedRepo(task.repo);
  if (clone === undefined) {
    t.skip("vitest clone is not cached at the pinned commit; the literal gold still pins the rename");
    return;
  }
  const derived = deriveVitestDeepMergeRename(clone);
  assert.deepEqual(derived.targets, VITEST_RENAME_TARGETS);
  assert.deepEqual(derived.deepCloneCounts, VITEST_DEEP_CLONE_COUNTS);
  assert.equal(Object.keys(derived.targets).length, 8, "eight files across packages and test mention deepMerge");
  assert.ok(
    Object.keys(derived.targets).some((file) => file.startsWith("test/")),
    "the repository test call site is included",
  );
  assert.ok(
    Object.keys(derived.targets).some((file) => file.startsWith("packages/browser/")),
    "a caller in another workspace package is included",
  );
  assert.equal(
    textFilesUnder(clone, ["packages", "test"]).some((file) =>
      readFileSync(join(clone, file), "utf8").includes(VITEST_RENAME_NEW),
    ),
    false,
    "the replacement name does not already exist",
  );
});

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function lexicallyAddedLines(): Record<string, number> {
  const added: Record<string, number> = {};
  for (const [file, content] of Object.entries(HARD_FIX_SOLUTIONS)) {
    added[file] = content.split("\n").length - readFileSync(join(HARD_FIXTURE_DIR, file), "utf8").split("\n").length;
  }
  return added;
}
