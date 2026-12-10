import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import { goodSolution } from "../../../../benchmarks/agents/corpus/solutions.ts";

/**
 * The corpus's gold answers are hand-written from the fixture bytes, so nothing stops them from
 * drifting when the fixture changes. The pilot's own probes cannot catch that: a probe and a gold
 * answer that are both wrong still agree with each other. This suite compares the gold against the
 * fixture instead, which is the only authority for what a correct answer is.
 *
 * It caught one real defect: widening the fixture added `tests/session/token.test.ts`, which calls
 * `rotateToken`, and the caller-impact gold still listed one test file. Every arm failed that task
 * in all three recorded repetitions — twelve cells that measured the gold, not the agent.
 */

const FIXTURE = join(import.meta.dirname, "../../../../benchmarks/agents/fixtures/agents-repo");

function sourceFiles(): string[] {
  return allFiles().filter((file) => file.endsWith(".ts"));
}

function allFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry === ".git") {
        continue;
      }
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else {
        out.push(relative(FIXTURE, full).split("\\").join("/"));
      }
    }
  };
  walk(FIXTURE);
  return out.sort();
}

function text(path: string): string {
  return readFileSync(join(FIXTURE, path), "utf8");
}

/** Comments mention names without calling them, so they must not count as callers. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function answerOf(taskId: string): Record<string, unknown> {
  const solution = goodSolution(taskId);
  const raw = solution.writes["answer.json"];
  assert.ok(raw, `task ${taskId} must have a gold answer.json`);
  return JSON.parse(raw) as Record<string, unknown>;
}

const GOLD_DIR = join(import.meta.dirname, "../../../../benchmarks/agents/corpus/gold/answers");

/** Gold answers live in `solutions.ts` for the source tasks and in `gold/answers/` for the rest. */
function everyGoldAnswer(): Array<{ taskId: string; raw: string }> {
  const out: Array<{ taskId: string; raw: string }> = [];
  for (const entry of readdirSync(GOLD_DIR)) {
    if (entry.endsWith(".json")) {
      out.push({ taskId: entry.slice(0, -5), raw: readFileSync(join(GOLD_DIR, entry), "utf8") });
    }
  }
  for (const task of TASKS) {
    try {
      const raw = goodSolution(task.id).writes["answer.json"];
      if (raw !== undefined) {
        out.push({ taskId: task.id, raw });
      }
    } catch {
      // Source-edit tasks have no answer file; the gold directory covers the rest.
    }
  }
  return out;
}

test("every answer-file task has a gold answer to compare", () => {
  const covered = new Set(everyGoldAnswer().map((gold) => gold.taskId));
  const answerTasks = TASKS.filter((task) => !["structural-edit", "multi-file-refactor", "test-failure"].includes(task.id));
  for (const task of answerTasks) {
    assert.ok(covered.has(task.id), `task ${task.id} has no gold answer, so nothing pins its correctness`);
  }
});

test("every path a gold answer names exists in the fixture", () => {
  const files = new Set(allFiles());
  const golds = everyGoldAnswer();
  assert.ok(golds.length > 0, "the corpus must publish gold answers");
  for (const { taskId, raw } of golds) {
    for (const path of raw.match(/"[^"]*\/[^"]*"/g) ?? []) {
      const candidate = path.slice(1, -1);
      // Answers also carry values that merely contain a slash (`pipe/2.4`), so a candidate must
      // look like a repository path before it is treated as one.
      if (!/^(src|tests|config|docs)\//.test(candidate)) {
        continue;
      }
      assert.ok(files.has(candidate), `gold for ${taskId} names ${candidate}, which the fixture does not contain`);
    }
  }
});

test("the caller-impact gold lists every file that really calls rotateToken", () => {
  // Derive the truth from the fixture: a caller imports the function (directly or under an alias)
  // and then invokes that binding; a re-export and a comment are not calls.
  const tokenPath = "src/session/token.ts";
  const callers: string[] = [];
  const tests: string[] = [];
  for (const file of sourceFiles()) {
    if (file === tokenPath) {
      continue;
    }
    const source = withoutComments(text(file));
    // A sibling module imports `./token.ts`, a caller further away the full path; both count.
    const importPattern = /import\s*\{([^}]*)\}\s*from\s*"[^"]*token\.ts"/;
    const imported = importPattern.exec(source);
    if (imported?.[1] === undefined) {
      continue;
    }
    const bindings = imported[1]
      .split(",")
      .map((part) => part.split(/\s+as\s+/).pop()?.trim() ?? "")
      .filter((name) => name.length > 0 && !name.startsWith("type "));
    const calls = bindings.some((binding) => new RegExp(`\\b${binding}\\s*\\(`).test(source));
    if (!calls) {
      continue;
    }
    (file.startsWith("tests/") ? tests : callers).push(file);
  }

  const gold = answerOf("caller-impact");
  assert.deepEqual(gold["callers"], callers.sort(), "gold callers drifted from the fixture");
  assert.deepEqual(gold["tests"], tests.sort(), "gold test files drifted from the fixture");
});
