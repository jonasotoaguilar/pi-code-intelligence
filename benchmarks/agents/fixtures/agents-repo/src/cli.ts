import { runPipeline } from "./pipeline/runner.ts";
import { tracePlan } from "./telemetry/trace.ts";

/**
 * Operator entry point: run one pipeline request and print its trace lines followed by the events
 * the run emitted.
 */
export function main(names: readonly string[]): readonly string[] {
  const run = runPipeline(names);
  return [...tracePlan({ stageCount: run.stages.length, retries: 0 }), ...run.events];
}
