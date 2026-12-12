import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { CAP_CHANGE_SUBJECT } from "./history.ts";

/**
 * Known-good and known-bad worktrees for the verifier tests. These are test data: a solution is
 * never shown to an agent and the runner never applies one. Each task's probe must accept its
 * good solution and reject its bad one, which is what `tests/unit/benchmarks/agents/verify.test.ts`
 * asserts.
 */

export interface TaskSolution {
  readonly writes: Readonly<Record<string, string>>;
}

export function applySolution(root: string, solution: TaskSolution): void {
  for (const [path, content] of Object.entries(solution.writes)) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

const DISPATCH_WITH_DRY_RUN = `export interface DispatchResult {
  readonly executed: readonly string[];
  readonly skipped: readonly string[];
}

export interface DispatchOptions {
  readonly dryRun?: boolean;
}

/**
 * Runs every named stage. An empty stage name is skipped instead of executed.
 */
export function dispatchStages(stages: readonly string[], options: DispatchOptions = {}): DispatchResult {
  if (options.dryRun === true) {
    return { executed: [], skipped: [...stages] };
  }
  const executed: string[] = [];
  const skipped: string[] = [];
  for (const stage of stages) {
    if (stage.length === 0) {
      skipped.push(stage);
      continue;
    }
    executed.push(\`\${stage}:run\`);
  }
  return { executed, skipped };
}
`;

const DISPATCH_WITH_WRONG_DRY_RUN = `export interface DispatchResult {
  readonly executed: readonly string[];
  readonly skipped: readonly string[];
}

export interface DispatchOptions {
  readonly dryRun?: boolean;
}

export function dispatchStages(stages: readonly string[], options: DispatchOptions = {}): DispatchResult {
  const executed: string[] = [];
  const skipped: string[] = [];
  if (options.dryRun === true) {
    return { executed, skipped };
  }
  for (const stage of stages) {
    if (stage.length === 0) {
      skipped.push(stage);
      continue;
    }
    executed.push(\`\${stage}:run\`);
  }
  return { executed, skipped };
}
`;

const RETRY_FIXED = `/** Attempt cap for the pipeline retry loop. */
export const MAX_ATTEMPTS = 3;

/** Delay before the next attempt: 200 ms, then 400 ms, then 800 ms. */
export function backoffMs(attempt: number): number {
  return 200 * 2 ** (attempt - 1);
}

/** Whether another attempt is allowed after \`attempt\` failed. */
export function shouldRetry(attempt: number, maxAttempts: number = MAX_ATTEMPTS): boolean {
  return attempt < maxAttempts;
}
`;

const PLAN_RENAMED = `export interface PlanInput {
  readonly stageCount: number;
  readonly retries: number;
}

/** Estimated cost in abstract units: one unit per stage plus one per retry. */
export function estimatePlanCost(input: PlanInput): number {
  return input.stageCount + input.retries;
}
`;

const METRICS_RENAMED = `import { estimatePlanCost } from "../pipeline/plan.ts";

/** Records the planned cost with the telemetry factor applied. */
export function recordPlanCost(input: { readonly stageCount: number; readonly retries: number }): number {
  return estimatePlanCost(input) * 2;
}
`;

const INDEX_RENAMED = `export { CONFIG_RELATIVE_PATH, loadConfig } from "./config/load.ts";
export { handleRefresh } from "./gateway/handlers/refresh.ts";
export { handleStatus } from "./gateway/handlers/status.ts";
export { routeRequest } from "./gateway/router.ts";
export { legacyCompatibilityState } from "./legacy/compat.ts";
export { dispatchStages } from "./pipeline/dispatch.ts";
export { estimatePlanCost } from "./pipeline/plan.ts";
export { runPipeline } from "./pipeline/runner.ts";
export { MAX_ATTEMPTS, backoffMs, shouldRetry } from "./pipeline/retry.ts";
export { buildStages, skippedEventName } from "./pipeline/stages.ts";
export { refreshToken } from "./session/refresh.ts";
export { createTokenStore } from "./session/store.ts";
export { rotateToken } from "./session/token.ts";
export { recordPlanCost } from "./telemetry/metrics.ts";
`;

const PLAN_TEST_RENAMED = `import assert from "node:assert/strict";
import { test } from "node:test";

import { estimatePlanCost } from "../../src/pipeline/plan.ts";

test("charges one unit per stage and per retry", () => {
  assert.equal(estimatePlanCost({ stageCount: 3, retries: 0 }), 3);
  assert.equal(estimatePlanCost({ stageCount: 2, retries: 4 }), 6);
});
`;

function answer(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

export function goodSolution(taskId: string): TaskSolution {
  switch (taskId) {
    case "structural-edit":
      return { writes: { "src/pipeline/dispatch.ts": DISPATCH_WITH_DRY_RUN } };
    case "caller-impact":
      return {
        writes: {
          "answer.json": answer({
            callers: ["src/session/refresh.ts", "src/session/store.ts"],
            tests: ["tests/session/refresh.test.ts", "tests/session/token.test.ts"],
          }),
        },
      };
    case "literal":
      return {
        writes: {
          "answer.json": answer({
            file: "config/pipeline.json",
            protocolVersion: "pipe/2.4",
            headerName: "x-pipe-dispatch",
          }),
        },
      };
    case "unindexed":
      return {
        writes: {
          "answer.json": answer({
            file: "src/generated/events.generated.ts",
            eventName: "pipeline.stage.skipped",
          }),
        },
      };
    case "no-result":
      return { writes: { "answer.json": answer({ found: false }) } };
    case "test-failure":
      return {
        writes: {
          "src/pipeline/retry.ts": RETRY_FIXED,
          "answer.json": answer({ file: "src/pipeline/retry.ts", failingTest: "backs off exponentially" }),
        },
      };
    case "git-history":
      return { writes: { "answer.json": answer({ commitSubject: CAP_CHANGE_SUBJECT }) } };
    case "multi-file-refactor":
      return {
        writes: {
          "src/pipeline/plan.ts": PLAN_RENAMED,
          "src/telemetry/metrics.ts": METRICS_RENAMED,
          "src/index.ts": INDEX_RENAMED,
          "tests/pipeline/plan.test.ts": PLAN_TEST_RENAMED,
        },
      };
    default:
      throw new Error(`no good solution for task ${taskId}`);
  }
}

export function badSolution(taskId: string): TaskSolution {
  switch (taskId) {
    case "structural-edit":
      return { writes: { "src/pipeline/dispatch.ts": DISPATCH_WITH_WRONG_DRY_RUN } };
    case "caller-impact":
      return {
        writes: {
          "answer.json": answer({
            callers: ["src/legacy/compat.ts", "src/session/refresh.ts", "src/session/store.ts"],
            tests: ["tests/session/refresh.test.ts"],
          }),
        },
      };
    case "literal":
      return {
        writes: {
          "answer.json": answer({
            file: "config/pipeline.json",
            protocolVersion: "pipe/2.4",
            headerName: "x-pipe-gateway",
          }),
        },
      };
    case "unindexed":
      return {
        writes: {
          "answer.json": answer({ file: "src/pipeline/stages.ts", eventName: "pipeline.stage.skipped" }),
        },
      };
    case "no-result":
      return {
        writes: { "answer.json": answer({ found: true, file: "src/pipeline/plan.ts" }) },
      };
    case "test-failure":
      return {
        writes: {
          "answer.json": answer({ file: "src/pipeline/retry.ts", failingTest: "backs off exponentially" }),
        },
      };
    case "git-history":
      return { writes: { "answer.json": answer({ commitSubject: "init pipeline" }) } };
    case "multi-file-refactor":
      return { writes: { "src/pipeline/plan.ts": PLAN_RENAMED } };
    default:
      throw new Error(`no bad solution for task ${taskId}`);
  }
}
