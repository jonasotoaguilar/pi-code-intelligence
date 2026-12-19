import type { AgentTask } from "../../types.ts";
import { ARCH_TASKS } from "../arch/tasks.ts";
import { AUTOTEST_TDD_TASKS } from "../autotest-tdd/tasks.ts";
import { REPO_TASKS } from "../repos/tasks.ts";

/**
 * The `workflow` suite (S5): four realistic cases behind one opt-in plan, composed from tasks
 * that already exist and already grade deterministically, instead of new fixtures that would
 * have to prove themselves again.
 *
 * - Feature: `repo-express-impl-timeout`, reused verbatim from `repos` — a pinned public clone,
 *   three files, graded through the repository's own module by its existing probe.
 * - Refactor: `autotest-tdd-refactor-normal`, reused verbatim — a behaviour-preserving rename
 *   across seven files of the committed pricing/order fixture, verified against its callers and
 *   the shipped tests. That fixture is realistic committed material, not a public repository.
 * - Fix: `autotest-tdd-fix-normal`, reused verbatim — the planted order-total defect breaks the
 *   shipped tests and only `src/order.mjs` may change. Same synthetic fixture as the refactor.
 * - Evidence: an outcome-first variant of `arch-hono-middleware-reexports` on the pinned Hono
 *   clone. The prompt states the maintenance question and the exact answer schema but names no
 *   path, symbol or route to it; the arch probe and its gold stay the grader, unchanged.
 *
 * Reusing the first three objects (not copies) is deliberate: their prompts, limits, probes,
 * plants and materializers keep exactly the meaning their home suites recorded. Only the evidence
 * case changes its prompt, so only it gets a new task id.
 */

function mustFind(tasks: readonly AgentTask[], id: string): AgentTask {
  const task = tasks.find((candidate) => candidate.id === id);
  if (task === undefined) {
    throw new Error(`workflow suite source task ${id} is missing`);
  }
  return task;
}

const HONO_EVIDENCE_SOURCE = mustFind(ARCH_TASKS, "arch-hono-middleware-reexports");

const HONO_EVIDENCE_PROMPT = [
  "You are working inside a copy of a framework repository. Work only inside it.",
  "",
  "We are planning maintenance on the framework's bundled extensions. Some of them are split:",
  "their public entry point exposes a middleware factory implemented in a neighbouring file in",
  "the same folder. An extension that only borrows a helper but defines its own factory in the",
  "entry point does not count.",
  "",
  "Which bundled extensions are split in the first sense? I do not need how you found them,",
  "only the inventory.",
  "",
  "Write the answer to `answer.json` in the repository root as exactly:",
  '{"middleware": ["<repository-relative directory>", "... sorted ..."]}',
  "",
  "`middleware` lists the directory of every bundled extension split in that sense and nothing",
  "else. Do not change any other file. Turn limit: 20 turns. Time limit: 10 minutes.",
].join("\n");

export const WORKFLOW_TASKS: readonly AgentTask[] = [
  mustFind(REPO_TASKS, "repo-express-impl-timeout"),
  mustFind(AUTOTEST_TDD_TASKS, "autotest-tdd-refactor-normal"),
  mustFind(AUTOTEST_TDD_TASKS, "autotest-tdd-fix-normal"),
  {
    ...HONO_EVIDENCE_SOURCE,
    id: "workflow-hono-middleware-split",
    title: "Inventory the bundled extensions split from their implementation",
    prompt: HONO_EVIDENCE_PROMPT,
  },
];
