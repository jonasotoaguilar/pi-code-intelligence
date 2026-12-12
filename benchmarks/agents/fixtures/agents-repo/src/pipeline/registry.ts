import { skippedEventName } from "./stages.ts";

/** One stage implementation the runner can select by name. */
export interface StageHandler {
  readonly name: string;
  run(): string;
}

/**
 * Stage implementations, selected by name at runtime. `runPipeline` never imports one of these
 * directly; it gets the handler object back from `resolveStage` and calls it.
 */
const HANDLERS: readonly StageHandler[] = [
  { name: "emit-skip", run: () => skippedEventName() },
  { name: "noop", run: () => "noop" },
];

/** Resolves the handler registered for `name`; `undefined` when nothing is registered. */
export function resolveStage(name: string): StageHandler | undefined {
  return HANDLERS.find((handler) => handler.name === name);
}

/** Every registered handler name, in registration order. */
export function registeredStageNames(): readonly string[] {
  return HANDLERS.map((handler) => handler.name);
}
