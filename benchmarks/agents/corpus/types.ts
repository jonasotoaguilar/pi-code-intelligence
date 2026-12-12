import type { TaskClass } from "../types.ts";

/**
 * Vocabulary shared by the non-code suite's corpus, its probes and its gold.
 *
 * Only data and pure helpers: nothing here reads a file or starts a process.
 */

/** The BENCHMARKS §10.2 task classes, two tasks each in `corpus/non-code/tasks.ts`. */
export const NON_CODE_TASK_CLASSES = [
  "docs-question",
  "config-question",
  "code-implementation",
  "mixed-contract",
  "conflicting-evidence",
  "multilingual-non-code",
] as const;

export type NonCodeTaskClass = (typeof NON_CODE_TASK_CLASSES)[number];

/**
 * The answer schema every non-code task writes (BENCHMARKS §10.2, T4).
 *
 * `documents` and `settings` are what §10.2 scores: the documentation files and configuration key
 * paths the answer actually named, so required-document and required-setting recall are read from
 * the answer instead of from prose. `constraints` holds the exact values the question asked for,
 * so a misread constraint is a failed key rather than a sentence nobody can grade.
 *
 * The three keys are always present; `documents` and `settings` are empty for a task whose answer
 * rests on neither (a code-only implementation writes no answer file at all).
 */
export const NON_CODE_ANSWER_KEYS = ["constraints", "documents", "settings"] as const;

export type ConstraintValue = string | number | boolean;

export interface NonCodeAnswer {
  readonly documents: readonly string[];
  readonly settings: readonly string[];
  readonly constraints: Readonly<Record<string, ConstraintValue>>;
}

/** The evidence an answer named, which is the pair of fields a cell result records. */
export function namedEvidence(answer: NonCodeAnswer): { documents: string[]; settings: string[] } {
  return { documents: [...answer.documents], settings: [...answer.settings] };
}

export function isNonCodeTaskClass(value: TaskClass): value is NonCodeTaskClass {
  return (NON_CODE_TASK_CLASSES as readonly string[]).includes(value);
}
