import { skippedEventName } from "../index.ts";

import { recordPlanCost } from "./metrics.ts";

/**
 * Trace lines for one planned pipeline: the planned cost and the event a skipped stage emits.
 * The event name is read from the public barrel, which is what the operator CLI uses too.
 */
export function tracePlan(input: { readonly stageCount: number; readonly retries: number }): readonly string[] {
  return [`plan cost=${String(recordPlanCost(input))}`, `event=${skippedEventName()}`];
}
