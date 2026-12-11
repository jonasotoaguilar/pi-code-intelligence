import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { NON_CODE_ANCHORS, NON_CODE_PATCH_ANCHORS } from "../../../../benchmarks/agents/corpus/non-code/gold/anchors.ts";
import { NON_CODE_PATCHES } from "../../../../benchmarks/agents/corpus/non-code/gold/solutions.ts";
import { NON_CODE_TASKS } from "../../../../benchmarks/agents/corpus/non-code/tasks.ts";
import { WHOLE_FIXTURE } from "../../../../benchmarks/agents/corpus/non-code/verify.ts";
import {
  NON_CODE_FIXTURE_DIR,
  fixtureDigest,
  listFixtureFiles,
} from "../../../../benchmarks/agents/corpus/non-code/workspace.ts";
import { NON_CODE_ANSWER_KEYS, NON_CODE_TASK_CLASSES } from "../../../../benchmarks/agents/corpus/types.ts";

/**
 * Structural invariants of the non-code corpus (BENCHMARKS §10.2, T3/T4), and the anti-drift check
 * that pins each reference answer to the fixture bytes it claims.
 *
 * A probe and the gold it accepts can be wrong together; only the fixture can settle what a correct
 * answer is. Every gold value is therefore anchored to a literal string the fixture must contain,
 * and every path a gold answer names must exist in the fixture.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const NON_CODE_DIR = resolve(HERE, "..", "..", "..", "..", "benchmarks", "agents", "corpus", "non-code");
const GOLD_ANSWERS = join(NON_CODE_DIR, "gold", "answers");
const PROBES = join(NON_CODE_DIR, "probes");

function fixtureText(path: string): string {
  return readFileSync(join(NON_CODE_FIXTURE_DIR, path), "utf8");
}

function goldAnswer(taskId: string): Record<string, unknown> {
  const raw = readFileSync(join(GOLD_ANSWERS, `${taskId}.json`), "utf8");
  return JSON.parse(raw) as Record<string, unknown>;
}

function stringArray(value: unknown, label: string): string[] {
  assert.ok(Array.isArray(value), `${label} is an array`);
  assert.ok(value.every((entry) => typeof entry === "string"), `${label} holds strings`);
  return value as string[];
}

test("the suite holds twelve tasks, two in each §10.2 class", () => {
  assert.equal(NON_CODE_TASKS.length, 12);
  const ids = NON_CODE_TASKS.map((task) => task.id);
  assert.equal(new Set(ids).size, 12, "task ids are unique");
  for (const taskClass of NON_CODE_TASK_CLASSES) {
    const count = NON_CODE_TASKS.filter((task) => task.taskClass === taskClass).length;
    assert.equal(count, 2, `${taskClass} has two tasks`);
  }
  assert.deepEqual(
    [...new Set(NON_CODE_TASKS.map((task) => task.taskClass))].sort(),
    [...NON_CODE_TASK_CLASSES].sort(),
    "no task class outside the six the section names",
  );
});

test("every task names its probe, its whole-fixture protection and the non-code fixture", () => {
  for (const task of NON_CODE_TASKS) {
    assert.equal(task.fixture, "non-code", `${task.id} runs on the non-code fixture`);
    assert.equal(task.verifier.probe, `${task.id}.test.ts`, `${task.id} follows the probe naming`);
    assert.ok(existsSync(join(PROBES, task.verifier.probe)), `${task.id} has a committed probe`);
    assert.deepEqual(task.verifier.protectedPaths, [WHOLE_FIXTURE], `${task.id} protects the whole fixture`);
    assert.ok(task.prompt.length > 120, `${task.id} has a fixed, complete prompt`);
    assert.ok(task.limits.maxTurns > 0 && task.limits.wallTimeMs > 0, `${task.id} has limits`);
    assert.equal(
      task.prompt.includes("explore") || task.prompt.includes("content selector"),
      false,
      `${task.id} does not name the policy under test`,
    );
  }
});

test("a task's deliverable is either an answer file or an explicitly editable source file", () => {
  for (const task of NON_CODE_TASKS) {
    const writesAnswer = task.prompt.includes("answer.json");
    const editable = task.verifier.editable ?? [];
    assert.equal(
      writesAnswer,
      editable.length === 0,
      `${task.id} writes an answer file xor edits a named source file`,
    );
    for (const path of editable) {
      assert.ok(existsSync(join(NON_CODE_FIXTURE_DIR, path)), `${task.id} edits an existing file: ${path}`);
    }
  }
});

test("every task has exactly one reference: a gold answer or a reference patch", () => {
  for (const task of NON_CODE_TASKS) {
    const answer = existsSync(join(GOLD_ANSWERS, `${task.id}.json`));
    const patch = NON_CODE_PATCHES[task.id] !== undefined;
    assert.equal(answer, !patch, `${task.id} has exactly one reference`);
  }
  const files = readdirSync(GOLD_ANSWERS).map((file) => file.replace(/\.json$/, ""));
  for (const taskId of files) {
    assert.ok(
      NON_CODE_TASKS.some((task) => task.id === taskId),
      `${taskId}.json belongs to a non-code task`,
    );
  }
});

test("every reference answer uses the three-key schema, sorted and non-duplicated", () => {
  for (const task of NON_CODE_TASKS) {
    if (NON_CODE_PATCHES[task.id] !== undefined) {
      continue;
    }
    const answer = goldAnswer(task.id);
    assert.deepEqual(Object.keys(answer).sort(), [...NON_CODE_ANSWER_KEYS], `${task.id} answer keys`);
    for (const key of ["documents", "settings"] as const) {
      const values = stringArray(answer[key], `${task.id} ${key}`);
      assert.deepEqual(values, [...values].sort(), `${task.id} ${key} is sorted`);
      assert.equal(new Set(values).size, values.length, `${task.id} ${key} has no duplicate`);
    }
    const constraints = answer["constraints"];
    assert.ok(
      typeof constraints === "object" && constraints !== null && !Array.isArray(constraints),
      `${task.id} constraints is one object`,
    );
    const values = constraints as Record<string, unknown>;
    assert.ok(Object.keys(values).length > 0, `${task.id} answers at least one value`);
  }
});

test("every path a reference answer names exists in the fixture", () => {
  const files = new Set(listFixtureFiles());
  for (const task of NON_CODE_TASKS) {
    if (NON_CODE_PATCHES[task.id] !== undefined) {
      continue;
    }
    const answer = goldAnswer(task.id);
    for (const document of stringArray(answer["documents"], `${task.id} documents`)) {
      assert.ok(files.has(document), `gold for ${task.id} names ${document}, which the fixture lacks`);
    }
    for (const value of Object.values(answer["constraints"] as Record<string, unknown>)) {
      if (typeof value !== "string" || !/^(src|docs|config|tests)\//.test(value)) {
        continue;
      }
      assert.ok(files.has(value), `gold for ${task.id} names ${value}, which the fixture lacks`);
    }
  }
});

test("every reference is anchored to fixture bytes", () => {
  for (const task of NON_CODE_TASKS) {
    if (NON_CODE_PATCHES[task.id] !== undefined) {
      const anchors = NON_CODE_PATCH_ANCHORS[task.id];
      assert.ok(anchors !== undefined && anchors.length > 0, `${task.id} has patch anchors`);
      const writes = NON_CODE_PATCHES[task.id]?.writes ?? {};
      for (const anchor of anchors) {
        assert.ok(
          Object.values(writes).some((content) => content.includes(anchor)),
          `${task.id} patch contains ${anchor}`,
        );
      }
      continue;
    }

    const anchors = NON_CODE_ANCHORS[task.id];
    assert.ok(anchors !== undefined, `${task.id} has anchors`);
    const answer = goldAnswer(task.id);
    const documents = stringArray(answer["documents"], `${task.id} documents`);
    const settings = stringArray(answer["settings"], `${task.id} settings`);

    assert.ok(anchors.documents.length + anchors.settings.length > 0, `${task.id} anchors something`);
    for (const anchor of anchors.documents) {
      assert.ok(fixtureText(anchor.file).includes(anchor.text), `${anchor.file} still contains "${anchor.text}"`);
      assert.ok(documents.includes(anchor.file), `gold documents names the anchor file ${anchor.file}`);
    }
    for (const anchor of anchors.settings) {
      assert.ok(fixtureText(anchor.file).includes(anchor.text), `${anchor.file} still contains "${anchor.text}"`);
      assert.ok(settings.includes(anchor.keyPath), `gold settings names the anchor key ${anchor.keyPath}`);
      const leaf = anchor.keyPath.split(/[/.]/).filter((part) => part.length > 0).pop() ?? "";
      assert.ok(fixtureText(anchor.file).includes(leaf), `${anchor.file} spells the key ${leaf}`);
    }
    // A document the gold names must be anchored: nothing may be required without a fixture claim.
    for (const document of documents) {
      assert.ok(
        anchors.documents.some((anchor) => anchor.file === document),
        `${task.id} anchors the gold document ${document}`,
      );
    }
  }
});

test("the fixture stays small and is not the gold directory", () => {
  const files = listFixtureFiles();
  assert.ok(files.length <= 60, `the fixture has ${files.length} files`);
  const goldFromFixture = relative(NON_CODE_FIXTURE_DIR, join(NON_CODE_DIR, "gold"));
  assert.ok(goldFromFixture.startsWith(".."), `gold lives outside the fixture: ${goldFromFixture}`);
  assert.equal(fixtureDigest(), fixtureDigest(), "the fixture digest is stable");
});
