/**
 * E03 — scoped task prefetch.
 *
 * One bounded gather, at most once per task, from the paths and symbols a task text names, for the
 * role and model profile the session resolved. The only model-facing surface is a trailing prompt
 * section this package appends after its guidance sections
 * (`lib/pi/prompts/index.ts` → `lib/policy/compose.ts`); nothing else is touched, no index is
 * created and no file is written.
 *
 * ## The injection decision matrix
 *
 * | Situation | Gather | Prompt section | Reason code |
 * | --- | --- | --- | --- |
 * | `features.prefetch` off | no | none | `feature-off` |
 * | `prompts.enabled` off | no (no hook is registered) | none | `prompts-off` |
 * | another extension forced the prompt | no | none | `prompt-forced` |
 * | the run did not start from a user prompt | no | none | `not-a-user-task` |
 * | the resolved role does not focus prefetch, or has no active tool | no | none | `role-excluded` |
 * | the task names no path and no symbol | no | none | `nothing-named` |
 * | the task names only paths | no | none | `path-only` |
 * | a provider query failed, timed out or was denied | yes | none | `failed` |
 * | no provider returned a location | yes | none | `empty-result` |
 * | every location is a configuration or documentation mention | yes | none | `weak-match` |
 * | the block did not fit its byte bound | yes | none | `over-bound` |
 * | at least one source, contract or test location | yes | the block | — (`injected`) |
 * | a later turn of the same task | no (reuse) | the same block, same bytes | — (`injected`) |
 *
 * ## What this arm may and may not claim
 *
 * It appends to the named system-prompt section the host renders from
 * `event.systemPromptOptions.sections` ([ADR-0010](../../../docs/adrs/0010-context-visibility.md),
 * observed additive-section behaviour). It cannot prove what a later handler or the transport does
 * with that section, so no diagnostic here says the model received the evidence; a case that needs
 * that proof observes the request itself (`tests/unit/pi/prompts/prefetch.test.ts` on the fake host,
 * `tests/integration/compat/prefetch-prompt.test.ts` on the real host).
 *
 * ## What is gathered
 *
 * The textual provider only. The structural provider's one automatic write is the index creation
 * `explore` owns, and a hook that runs before a turn may not spend it, so a symbol is looked up as
 * literal text: the evidence is the exact file and line range the name occurs at. Source text is
 * never carried into the prompt; the locations are.
 */

export {
  DEFAULT_PREFETCH_CAPS,
  mergePrefetchCaps,
  type PrefetchCaps,
} from "./caps.ts";
export { extractPrefetchNames, type PrefetchNames } from "./extract.ts";
export {
  composePrefetchEvidence,
  type PrefetchEvidence,
  type PrefetchEvidenceItem,
  type PrefetchEvidenceStatus,
} from "./evidence.ts";
export {
  gatherPrefetch,
  prefetchFailure,
  type PrefetchGatherDeps,
  type PrefetchGatherRequest,
  type PrefetchGatherResult,
  type PrefetchGatherStatus,
} from "./gather.ts";
export {
  outcomeOfGather,
  PREFETCH_SKIP_REASON_TEXT,
  reusedOutcome,
  skippedPrefetch,
  type PrefetchDecision,
  type PrefetchOutcome,
  type PrefetchSkipReason,
} from "./outcome.ts";
export { createPrefetchTracker, taskKeyOf, type PrefetchTracker } from "./tracker.ts";
