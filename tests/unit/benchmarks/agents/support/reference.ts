import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { badSolution, goodSolution } from "../../../../../benchmarks/agents/corpus/solutions.ts";

/**
 * The committed reference solutions for every corpus task, and one deliberately wrong variant of
 * each, so verifier tests never copy gold data a second time.
 *
 * These are test fixtures. The pilot never reads them: `referenceWrites` is only called from
 * `tests/unit/benchmarks/agents/`, and `non-vacuity.test.ts` proves a materialized cell worktree
 * cannot reach the gold directory.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** `benchmarks/agents/corpus/gold/answers`; the directory itself is committed. */
export const GOLD_ANSWERS = resolve(
  HERE,
  "..",
  "..",
  "..",
  "..",
  "..",
  "benchmarks",
  "agents",
  "corpus",
  "gold",
  "answers",
);

/** Where a task's reference `answer.json` lives, or `undefined` for a source-verified task. */
export function goldAnswerPath(taskId: string): string | undefined {
  const path = join(GOLD_ANSWERS, `${taskId}.json`);
  return existsSync(path) ? path : undefined;
}

/**
 * The files a task's reference solution writes. Answer tasks read their committed gold file; the
 * source-verified tasks keep their reference patch in `corpus/solutions.ts`.
 */
export function referenceWrites(taskId: string): Readonly<Record<string, string>> {
  const gold = goldAnswerPath(taskId);
  if (gold !== undefined) {
    return { "answer.json": readFileSync(gold, "utf8") };
  }
  return goodSolution(taskId).writes;
}

/** One authoritative field replaced by a plausible wrong value: a wrong answer, not a partial one. */
function corrupt(content: string): string {
  const parsed = JSON.parse(content) as Record<string, unknown>;
  const [first] = Object.keys(parsed);
  const value = first === undefined ? undefined : parsed[first];
  if (first === undefined) {
    return content;
  }
  if (Array.isArray(value)) {
    parsed[first] = value.length > 1 ? [...value].reverse() : ["src/does-not-exist.ts"];
  } else if (typeof value === "number") {
    parsed[first] = value + 1;
  } else {
    parsed[first] = `${String(value)}-wrong`;
  }
  return `${JSON.stringify(parsed)}\n`;
}

/**
 * The reference solution with exactly one wrong answer field, so a probe must reject it. The
 * original tasks keep their hand-written wrong solutions; the answer tasks corrupt their own gold.
 */
export function wrongWrites(taskId: string): Readonly<Record<string, string>> {
  const gold = goldAnswerPath(taskId);
  if (gold !== undefined) {
    return { "answer.json": corrupt(readFileSync(gold, "utf8")) };
  }
  return badSolution(taskId).writes;
}
