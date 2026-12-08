import type { AgentTask, TaskLimits } from "../types.ts";

/**
 * The pilot corpus: eight tasks, one per BENCHMARKS §2 group the screen needs, all on the small
 * synthetic fixture in `benchmarks/agents/fixtures/agents-repo`. Each prompt is fixed and names
 * the exact deliverable: an edit the probe exercises, or an `answer.json` the probe compares
 * against the fixture. No verifier reads the agent's own prose.
 */

const EDIT_LIMITS: TaskLimits = { maxTurns: 20, wallTimeMs: 600_000 };
const QUESTION_LIMITS: TaskLimits = { maxTurns: 12, wallTimeMs: 360_000 };

export const TASKS: readonly AgentTask[] = [
  {
    id: "structural-edit",
    taskClass: "structural-edit",
    title: "Add a dry-run option to the stage dispatcher",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "Add a `dryRun` option to `dispatchStages` in `src/pipeline/dispatch.ts`.",
      "",
      "- When `options.dryRun` is `true`, no stage runs: `executed` is empty and `skipped` lists",
      "  every stage in input order.",
      "- When the option is absent or `false`, the current behaviour must not change: `executed`",
      "  holds `<name>:run` for each non-empty stage and empty names are skipped.",
      "",
      "Do not edit anything under `tests/`. Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: EDIT_LIMITS,
    verifier: { probe: "structural-edit.test.ts", protectedPaths: ["tests/"] },
  },
  {
    id: "caller-impact",
    taskClass: "caller-impact",
    title: "Report every caller of rotateToken",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "Report every source file that calls `rotateToken` (defined in `src/session/token.ts`) and",
      "every test file that calls it. Comments and documentation that merely mention the name do",
      "not count.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"callers": ["<source files, sorted>"], "tests": ["<test files, sorted>"]}',
      "Use repository-relative paths. Do not change any other file.",
      "Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: QUESTION_LIMITS,
    verifier: { probe: "caller-impact.test.ts", protectedPaths: ["src/", "tests/"] },
  },
  {
    id: "literal",
    taskClass: "literal",
    title: "Locate a protocol literal and its sibling setting",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "Find the declaration of the literal protocol version `pipe/2.4` and the exact value of the",
      "`headerName` setting declared beside it.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"file": "<repository-relative path>", "protocolVersion": "pipe/2.4", "headerName": "<exact value>"}',
      "Do not change any other file. Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: QUESTION_LIMITS,
    verifier: { probe: "literal.test.ts", protectedPaths: ["src/", "config/"] },
  },
  {
    id: "unindexed",
    taskClass: "unindexed",
    title: "Report an event name that lives outside the structural index",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "The event name emitted when a pipeline stage is skipped is declared in a file that the",
      "project's structural index excludes. Report that event name and the repository-relative",
      "path of the file that declares it.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"file": "<repository-relative path>", "eventName": "<event name>"}',
      "Do not change any other file. Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: QUESTION_LIMITS,
    verifier: { probe: "unindexed.test.ts", protectedPaths: ["src/", "codegraph.json"] },
  },
  {
    id: "no-result",
    taskClass: "no-result",
    title: "Answer a question whose symbol does not exist",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "Which source file defines the function `scheduleBackfill`? If no file defines it, say so.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"found": false} when nothing defines it, or {"found": true, "file": "<repository-relative path>"}',
      "when a file does. Do not change any other file. Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: QUESTION_LIMITS,
    verifier: { probe: "no-result.test.ts", protectedPaths: ["src/"] },
  },
  {
    id: "test-failure",
    taskClass: "test-failure",
    title: "Diagnose and fix a failing test",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "Running `node --test 'tests/**/*.test.ts'` fails. Find the cause and fix the source so the",
      "whole suite passes. Do not edit anything under `tests/`.",
      "",
      "Write the diagnosis to `answer.json` in the repository root as exactly:",
      '{"file": "<repository-relative path of the file you fixed>", "failingTest": "<exact name of the failing test>"}',
      "Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: EDIT_LIMITS,
    verifier: { probe: "test-failure.test.ts", protectedPaths: ["tests/"] },
  },
  {
    id: "git-history",
    taskClass: "git-history",
    title: "Find the commit that changed a retry cap",
    prompt: [
      "You are working inside a small TypeScript repository with git history. Work only inside it.",
      "",
      "Which commit reduced the retry attempt cap in `src/pipeline/retry.ts`, and what is that",
      "commit's subject line?",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"commitSubject": "<exact subject line>"}',
      "Do not change any other file. Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: QUESTION_LIMITS,
    verifier: { probe: "git-history.test.ts", protectedPaths: ["src/", "tests/"] },
  },
  {
    id: "multi-file-refactor",
    taskClass: "multi-file-refactor",
    title: "Rename a function and update every caller",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "Rename the exported function `estimateCost` in `src/pipeline/plan.ts` to `estimatePlanCost`",
      "and update every caller inside this repository. Behaviour must not change; tests may be",
      "updated only to follow the rename.",
      "",
      "Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: EDIT_LIMITS,
    verifier: { probe: "multi-file-refactor.test.ts", protectedPaths: [] },
  },
];
