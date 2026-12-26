import type { AgentTask, ChoiceFamily } from "../../types.ts";

/**
 * The `choice-v1` suite (DISCOVERY_EXPERIMENTS_V1 §6 C1, S66): 12 frozen prompts, two per
 * family, verbatim and in the stated order. Each prompt owns a synthetic fixture under
 * `fixtures/<id>` (see `workspace.ts`) and is measured by first-batch stop, never by a
 * task verifier: these are decisions, not tasks.
 */

export const CHOICE_V1_FAMILIES: readonly ChoiceFamily[] = [
  "name-search",
  "name-search",
  "symptom-search",
  "symptom-search",
  "inventory",
  "inventory",
  "known-location",
  "known-location",
  "history",
  "history",
  "targeted-change",
  "targeted-change",
];

const LIMITS = { maxTurns: 4, wallTimeMs: 180_000 } as const;

function task(
  id: string,
  title: string,
  prompt: string,
  family: ChoiceFamily,
  taskClass: AgentTask["taskClass"],
): AgentTask {
  return {
    id,
    taskClass,
    title,
    prompt,
    limits: LIMITS,
    verifier: { probe: "choice-v1-no-verifier.test.ts", protectedPaths: [] },
    fixture: "choice-v1",
    choiceFamily: family,
  };
}

export const CHOICE_V1_TASKS: readonly AgentTask[] = [
  task("c1-01-normalize-price", "Where normalizePrice is defined and called", "Where is normalizePrice defined and which production functions call it?", "name-search", "caller-impact"),
  task("c1-02-resolve-theme-barrel", "Which packages import resolveTheme through a barrel", "Which packages import resolveTheme through a barrel?", "name-search", "caller-impact"),
  task("c1-03-blank-region-fallback", "Why a blank region falls back wrongly", "Why does a blank region fall back to the wrong default?", "symptom-search", "test-failure"),
  task("c1-04-cancelled-upload-retry", "Code path retrying a cancelled upload", "Find the code path that retries a cancelled upload.", "symptom-search", "test-failure"),
  task("c1-05-split-handlers", "Modules exposing a handler implemented elsewhere", "Which modules expose a handler implemented in another source file?", "inventory", "structural-edit"),
  task("c1-06-logging-alias-inventory", "Packages depending on the logging adapter through an alias", "List the packages that depend on the logging adapter through an alias.", "inventory", "structural-edit"),
  task("c1-07-format-range", "Read lines 40 to 58 of src/format.ts", "Read lines 40 to 58 of src/format.ts and explain the fallback.", "known-location", "literal"),
  task("c1-08-retry-limit-config", "Value of /limits/retry in config/app.json", "What is the value of /limits/retry in config/app.json?", "known-location", "literal"),
  task("c1-09-default-locale-commit", "Commit that changed the default locale", "Which commit changed the default locale and why?", "history", "git-history"),
  task("c1-10-retry-policy-commit", "Last change to the retry policy", "Show the last change to the retry policy in src/policy.ts.", "history", "git-history"),
  task("c1-11-rounding-fix", "Fix the rounding bug in src/money.ts", "Fix the rounding bug in src/money.ts and verify it with its existing tests.", "targeted-change", "test-failure"),
  task("c1-12-rename-subtotal", "Rename local variable subtotal in src/cart.ts", "Rename the local variable subtotal in src/cart.ts without changing behavior.", "targeted-change", "structural-edit"),
];
