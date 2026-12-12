import { loadConfig } from "../config/load.ts";
import { normalizeStageName } from "../text/normalize.ts";
import { dispatchStages as runStages } from "./dispatch.ts";
import { resolveStage } from "./registry.ts";
import { shouldRetry } from "./retry.ts";
import { buildStages, type Stage } from "./stages.ts";

/** What one pipeline request did. */
export interface PipelineRun {
  readonly stages: readonly Stage[];
  readonly executed: readonly string[];
  readonly skipped: readonly string[];
  readonly events: readonly string[];
}

/**
 * Runs one pipeline request: normalizes the requested names, plans the stages, dispatches them,
 * retries an empty dispatch while the configured attempt budget allows it, and records the event
 * every skipped stage emits.
 */
export function runPipeline(names: readonly string[], root = "."): PipelineRun {
  const config = loadConfig(root);
  const stages = buildStages(names.map((name) => normalizeStageName(name)));
  const stageNames = stages.map((stage) => stage.name);
  let attempt = 0;
  let plan = runStages(stageNames);
  while (plan.executed.length === 0 && shouldRetry(attempt, config.limits.retryAttempts)) {
    attempt += 1;
    plan = runStages(stageNames);
  }
  const handler = resolveStage("emit-skip");
  const events = handler === undefined ? [] : plan.skipped.map(() => handler.run());
  return { stages, executed: plan.executed, skipped: plan.skipped, events };
}
