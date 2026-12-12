import type { AgentTask, TaskLimits } from "../types.ts";

/**
 * The pilot corpus: sixteen tasks over the BENCHMARKS §2 groups the screen needs, all on the
 * synthetic fixture in `benchmarks/agents/fixtures/agents-repo`. Each prompt is fixed and names
 * the exact deliverable: an edit the probe exercises, or an `answer.json` the probe compares
 * against the fixture. No verifier reads the agent's own prose.
 *
 * The first eight tasks are the original screen. The second eight cover `flow`, `impact`, tool
 * selection and `context`/`workspace`, which the first eight barely reach: `flow` follows a call
 * path across modules and labels the hop no static import can resolve, `impact` reasons about
 * callers and contracts before and after a change, tool selection asks for one authoritative
 * value among deliberate copies, and `context`/`workspace` must tell two same-named things apart
 * by the source that really runs.
 *
 * Four of the second eight are HELD OUT: their ids carry the `holdout-` prefix and the comment
 * above them repeats it. Held out means the arm under test is not chosen by looking at them; they
 * are still planned and measured, so the holdout is read separately instead of being folded into
 * the selection. Marking them in the `AgentTask` type would mean editing `benchmarks/agents/types.ts`,
 * which this slice does not own, so the prefix is the marker.
 */

const EDIT_LIMITS: TaskLimits = { maxTurns: 20, wallTimeMs: 600_000 };
const QUESTION_LIMITS: TaskLimits = { maxTurns: 12, wallTimeMs: 360_000 };
/**
 * A task whose answer is one precise retrieval. A broad read is the failure mode, so the budget is
 * tighter than {@link QUESTION_LIMITS} on purpose.
 */
const TARGETED_LIMITS: TaskLimits = { maxTurns: 8, wallTimeMs: 240_000 };

/**
 * The BENCHMARKS §2 group each task exercises, including the groups the widened corpus adds.
 *
 * This map exists because {@link TaskClass} is a closed union in `benchmarks/agents/types.ts`,
 * which this slice does not own: new tasks take the nearest existing class so the plan, the
 * runner and the metrics keep working unchanged, and the real group is recorded here and in the
 * `holdout-` id prefix instead.
 */
export type BenchGroup =
  | "locate"
  | "literal"
  | "flow"
  | "impact"
  | "guide"
  | "debug"
  | "repetition"
  | "no-gold"
  | "tool-selection"
  | "context"
  | "workspace";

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
  {
    id: "flow-request-path",
    taskClass: "caller-impact",
    title: "Follow the refresh request across the gateway",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "Starting at `routeRequest` in `src/gateway/router.ts`, follow the path a request with",
      '`name: "refresh"` takes until the token is rotated.',
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"path": ["<module files in call order, repository-relative>"],',
      ' "unresolvedHop": ["<module a static import graph cannot see>", "<module that actually runs>"],',
      ' "localAlias": "<the local name under which the rotation is called>"}',
      "`path` lists only the modules the request passes through at runtime; a type-only import is",
      "not a step. `unresolvedHop` is the one hop that no static import statement connects.",
      "Do not change any other file.",
      "Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: QUESTION_LIMITS,
    verifier: { probe: "flow-request-path.test.ts", protectedPaths: ["src/", "config/"] },
  },
  {
    id: "impact-legacy-removal",
    taskClass: "caller-impact",
    title: "Report the impact of deleting the legacy directory",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "The whole `src/legacy/` directory is going to be deleted. Report the impact.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"directImporters": ["<files with a static import or re-export of a src/legacy module, sorted>"],',
      ' "reachingTests": ["<test files whose static import graph reaches src/legacy, sorted>"],',
      ' "removedExports": ["<names src/index.ts re-exports from src/legacy, sorted>"]}',
      "A module loaded through a runtime string is not a static import and does not count in",
      "`directImporters`. Do not change any other file.",
      "Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: QUESTION_LIMITS,
    verifier: { probe: "impact-legacy-removal.test.ts", protectedPaths: ["src/", "config/"] },
  },
  {
    id: "tool-selection-stage-cap",
    taskClass: "literal",
    title: "Locate the one authoritative stage cap",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "The service enforces a stage cap of 16 stages per request. One file is the source of that",
      "number at runtime; two other files under `config/` or `src/` repeat it, and `docs/` mentions",
      "it once.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"authoritativeFile": "<the file the loader reads at runtime>",',
      ' "loadedBy": "<the module file that reads it>",',
      ' "repeatedIn": ["<the two other files under config/ or src/ that repeat 16, sorted>"]}',
      "Do not change any other file. Turn limit: 8 turns. Time limit: 4 minutes.",
    ].join("\n"),
    limits: TARGETED_LIMITS,
    verifier: { probe: "tool-selection-stage-cap.test.ts", protectedPaths: ["src/", "config/"] },
  },
  {
    id: "context-duplicate-refresh",
    taskClass: "literal",
    title: "Tell two same-named refresh helpers apart",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "Two modules export a function named `refreshToken`, and they disagree. One of them is the",
      'module a gateway request with `name: "refresh"` actually reaches; the other is a vendored',
      "legacy copy.",
      "",
      'For the token `{"value": "t", "expiresAt": 0}` and the clock value `2000`, report which',
      "module serves the request and what each module returns.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"liveFile": "<the module the refresh request reaches>",',
      ' "callingModule": "<the module that calls its refreshToken for that request>",',
      ' "liveValue": "<value it returns>", "liveExpiresAt": <number>,',
      ' "vendoredFile": "<the module that is not reached>",',
      ' "vendoredValue": "<value it returns>", "vendoredExpiresAt": <number>}',
      "Do not change any other file. Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: QUESTION_LIMITS,
    verifier: { probe: "context-duplicate-refresh.test.ts", protectedPaths: ["src/", "config/"] },
  },
  // HELD OUT (four tasks): not used to choose an arm. Do not read these answers when comparing
  // arms; the holdout set is read on its own. The `holdout-` id prefix is the marker.
  {
    id: "holdout-flow-stage-registry",
    taskClass: "caller-impact",
    title: "Follow the runner to the skipped-stage event",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "Starting at `runPipeline` in `src/pipeline/runner.ts`, follow the path to the function that",
      "returns the skipped-stage event name. A type-only import is not a step on the path.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"path": ["<module files in call order, repository-relative>"],',
      ' "registryFile": "<the module that performs the runtime handler lookup>",',
      ' "dispatchAlias": "<the local name under which dispatchStages is imported in src/pipeline/runner.ts>"}',
      "Do not change any other file. Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: QUESTION_LIMITS,
    verifier: { probe: "holdout-flow-stage-registry.test.ts", protectedPaths: ["src/", "config/"] },
  },
  {
    id: "holdout-impact-barrel-contract",
    taskClass: "caller-impact",
    title: "Report what breaks when the barrel drops an export",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "`src/index.ts` is going to stop re-exporting `skippedEventName`.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"barrelImporters": ["<files that import the name from src/index.ts, sorted>"],',
      ' "directImporters": ["<files that import it from src/pipeline/stages.ts itself, excluding src/index.ts, sorted>"],',
      ' "failingTests": ["<test files that would then fail to load, directly or through another module, sorted>"]}',
      "Do not change any other file. Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: QUESTION_LIMITS,
    verifier: { probe: "holdout-impact-barrel-contract.test.ts", protectedPaths: ["src/", "config/"] },
  },
  {
    id: "holdout-tool-selection-token-lifetime",
    taskClass: "literal",
    title: "Locate the one authoritative token lifetime",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "A rotated token's lifetime comes from one exported constant.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"file": "<the module that declares the constant>", "constant": "<the constant name>",',
      ' "value": <the number of milliseconds>,',
      ' "decoyFile": "<the one other file under src/ that repeats the same number for an unrelated purpose>"}',
      "Do not change any other file. Turn limit: 8 turns. Time limit: 4 minutes.",
    ].join("\n"),
    limits: TARGETED_LIMITS,
    verifier: { probe: "holdout-tool-selection-token-lifetime.test.ts", protectedPaths: ["src/", "config/"] },
  },
  {
    id: "holdout-context-vendored-normalizer",
    taskClass: "literal",
    title: "Tell two same-named normalizers apart",
    prompt: [
      "You are working inside a small TypeScript repository. Work only inside it.",
      "",
      "Two modules export `normalizeStageName`, and they disagree.",
      "",
      "Only one of them is applied when `runPipeline` builds stage names from the input",
      "`[\"  Alpha \"]`, and each returns a different name for it.",
      "",
      "Write the answer to `answer.json` in the repository root as exactly:",
      '{"liveFile": "<the module the run uses>", "vendoredFile": "<the module it does not use>",',
      ' "runPipelineOutput": "<the stage name the run produces>",',
      ' "vendoredOutput": "<the name the other module produces>"}',
      "Do not change any other file. Turn limit: 12 turns. Time limit: 6 minutes.",
    ].join("\n"),
    limits: QUESTION_LIMITS,
    verifier: { probe: "holdout-context-vendored-normalizer.test.ts", protectedPaths: ["src/", "config/"] },
  },
];

/** One entry per task id; see {@link BenchGroup} for why this is not the `taskClass` field. */
export const TASK_GROUPS: Readonly<Record<string, BenchGroup>> = {
  "structural-edit": "guide",
  "caller-impact": "impact",
  literal: "literal",
  unindexed: "locate",
  "no-result": "no-gold",
  "test-failure": "debug",
  "git-history": "repetition",
  "multi-file-refactor": "impact",
  "flow-request-path": "flow",
  "impact-legacy-removal": "impact",
  "tool-selection-stage-cap": "tool-selection",
  "context-duplicate-refresh": "context",
  "holdout-flow-stage-registry": "flow",
  "holdout-impact-barrel-contract": "impact",
  "holdout-tool-selection-token-lifetime": "tool-selection",
  "holdout-context-vendored-normalizer": "workspace",
};
