import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AgentTask, TaskLimits } from "../../types.ts";

/**
 * The paired autotest-tdd agent suite: 3 scenarios x 2 prompt variants (normal vs TDD) = 6 tasks
 * on the committed pricing/order fixture under `corpus/autotest-tdd/fixture`.
 *
 * Every scenario runs on the same fixture bytes, and the two variants of a scenario allow the same
 * changed files and share one deterministic probe:
 *  - fix: a planted bug in `src/order.mjs` breaks the shipped order tests; only `src/order.mjs`
 *    may change.
 *  - feature: add `cheapestItem(items)` to `src/catalog.mjs` with SKU tie-break and empty-input
 *    error; `src/catalog.mjs` and `tests/catalog.test.mjs` may change.
 *  - refactor: rename `formatCents` to `formatMoney` across five source modules and two test
 *    files, requiring a multi-edit sequence.
 *
 * The normal variant is the plain task. The TDD variant adds the Gentle Shell worker style
 * RED -> GREEN -> preserve contract: observe a failing test before implementing, make the minimal
 * implementation pass it, then run the full suite to preserve existing behavior. Compliance with
 * the TDD sequence is not enforced by the probe (only final behavior and changed files are); the
 * paired instrumentation (test-command turns, edit ordering, hook counters) is what measures it.
 */

export const AUTOTEST_TDD_FIXTURE = "autotest-tdd" as const;

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = resolve(HERE, "fixture");
const readFixture = (path: string): string => readFileSync(join(FIXTURE_DIR, path), "utf8");

export const AUTOTEST_TDD_FIX_FILES = ["src/order.mjs"] as const;
export const AUTOTEST_TDD_FEATURE_FILES = ["src/catalog.mjs", "tests/catalog.test.mjs"] as const;
export const AUTOTEST_TDD_RENAME_OLD = "formatCents";
export const AUTOTEST_TDD_RENAME_NEW = "formatMoney";
export const AUTOTEST_TDD_RENAME_FILES = [
  "src/money.mjs",
  "src/discount.mjs",
  "src/cart.mjs",
  "src/catalog.mjs",
  "src/order.mjs",
  "tests/money.test.mjs",
  "tests/catalog.test.mjs",
] as const;

const FIX_LIMITS: TaskLimits = { maxTurns: 20, wallTimeMs: 600_000 };
const FEATURE_LIMITS: TaskLimits = { maxTurns: 20, wallTimeMs: 600_000 };
const RENAME_LIMITS: TaskLimits = { maxTurns: 24, wallTimeMs: 720_000 };

/** Literal reference bytes for the fix scenario, repeated in `gold/solutions`. */
export const AUTOTEST_TDD_FIX_SOLUTIONS: Readonly<Record<string, string>> = {
  "src/order.mjs": readFixture("src/order.mjs"),
};

/** Literal reference bytes for the feature scenario, repeated in `gold/solutions`. */
export const AUTOTEST_TDD_FEATURE_SOLUTIONS: Readonly<Record<string, string>> = {
  "src/catalog.mjs": `${readFixture("src/catalog.mjs")}
/** Returns the cheapest item; ties are resolved by SKU in ascending order. */
export function cheapestItem(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("catalog is empty");
  }
  let best = items[0];
  for (const item of items.slice(1)) {
    if (item.priceCents < best.priceCents || (item.priceCents === best.priceCents && item.sku < best.sku)) {
      best = item;
    }
  }
  return best;
}
`,
  "tests/catalog.test.mjs": `${readFixture("tests/catalog.test.mjs").replace(
    'import { CATALOG, findItem, formatItem } from "../src/catalog.mjs";',
    'import { CATALOG, cheapestItem, findItem, formatItem } from "../src/catalog.mjs";',
  )}
test("returns the cheapest catalog item", () => {
  assert.equal(cheapestItem(CATALOG).sku, "TEA-01");
});

test("breaks price ties by ascending sku and rejects empty input", () => {
  assert.equal(
    cheapestItem([
      { sku: "B-02", priceCents: 100 },
      { sku: "A-01", priceCents: 100 },
      { sku: "C-03", priceCents: 200 },
    ]).sku,
    "A-01",
  );
  assert.throws(() => cheapestItem([]), /catalog is empty/);
  assert.throws(() => cheapestItem(null), /catalog is empty/);
});
`,
};

/** Literal reference bytes for the rename scenario, repeated in `gold/solutions`. */
export const AUTOTEST_TDD_RENAME_SOLUTIONS: Readonly<Record<string, string>> = Object.fromEntries(
  AUTOTEST_TDD_RENAME_FILES.map((path) => [
    path,
    readFixture(path).replaceAll(AUTOTEST_TDD_RENAME_OLD, AUTOTEST_TDD_RENAME_NEW),
  ]),
);

/** Per-task reference solution files, repeated in `gold/solutions/<taskId>.json`. */
export const AUTOTEST_TDD_SOLUTIONS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "autotest-tdd-fix-normal": AUTOTEST_TDD_FIX_SOLUTIONS,
  "autotest-tdd-fix-tdd": AUTOTEST_TDD_FIX_SOLUTIONS,
  "autotest-tdd-feature-normal": AUTOTEST_TDD_FEATURE_SOLUTIONS,
  "autotest-tdd-feature-tdd": AUTOTEST_TDD_FEATURE_SOLUTIONS,
  "autotest-tdd-refactor-normal": AUTOTEST_TDD_RENAME_SOLUTIONS,
  "autotest-tdd-refactor-tdd": AUTOTEST_TDD_RENAME_SOLUTIONS,
};

type AutotestTddTask = Omit<AgentTask, "fixture"> & { readonly fixture?: typeof AUTOTEST_TDD_FIXTURE };

const FIX_REQUIREMENTS = [
  "Running `npm test` fails because of a defect in the order total calculation. Fix the source so",
  "the whole shipped suite passes. Only `src/order.mjs` may be edited; do not edit tests or any",
  "other file.",
  "",
  "Required behaviour:",
  "- `orderTotal(items, discountPercent, taxPercent)` applies the discount to the cart subtotal",
  "  first and then adds tax on the discounted amount, rounding each step to whole cents: for",
  "  items of 2 x 500 and 1 x 250 cents, discount 10% and tax 8% give `1215`.",
  "- Out-of-range or non-numeric discount and tax inputs keep throwing the shipped",
  "  `invalid discount input` / `invalid tax input` errors.",
  "- `describeOrder` and every other module keep their existing behaviour.",
].join("\n");

const FEATURE_REQUIREMENTS = [
  "Add a new exported function `cheapestItem(items)` to `src/catalog.mjs` without changing any",
  "existing export or behaviour. You may add tests for the new behaviour in",
  "`tests/catalog.test.mjs`; only those two files may be edited.",
  "",
  "Required behaviour:",
  "- It returns the item with the lowest `priceCents` from a non-empty array of catalog items.",
  "- When two or more items share the lowest `priceCents`, return the one whose `sku` sorts first",
  "  lexicographically (code-unit order).",
  "- When `items` is empty or not an array, throw an `Error` with message `catalog is empty`.",
].join("\n");

const RENAME_REQUIREMENTS = [
  "Rename the exported helper `formatCents` in `src/money.mjs` to `formatMoney` across the",
  "repository. Update its declaration, every import, every call site, and every test reference so",
  "that no occurrence of the identifier `formatCents` remains in any repository file, while every",
  "other identifier and behaviour stays unchanged.",
  "",
  "Only the files that currently mention `formatCents` may be edited (the five source modules and",
  "the two test files that reference it); do not edit any other file and do not add new files.",
].join("\n");

const FIX_TDD = [
  "Follow the strict TDD cycle in Gentle Shell worker style:",
  "1. Confirm RED: run the failing shipped test before changing any source file and observe the",
  "   failure.",
  "2. GREEN: make the minimal change in `src/order.mjs` so the failing test passes.",
  "3. Preserve: run the full `npm test` suite and confirm every existing test still passes.",
  "Do not edit tests or any other file; report the RED observation, the GREEN fix and the preserved",
  "full-suite result.",
].join("\n");

const FEATURE_TDD = [
  "Follow the strict TDD cycle in Gentle Shell worker style:",
  "1. RED: add failing tests for the new behaviour and both edge cases to",
  "   `tests/catalog.test.mjs` first, run them, and observe the failure before implementing.",
  "2. GREEN: implement the minimal `cheapestItem` in `src/catalog.mjs` until those tests pass.",
  "3. Preserve: run the full `npm test` suite and keep every existing export and test passing.",
  "Report the RED observation, the GREEN implementation and the preserved suite result.",
].join("\n");

const RENAME_TDD = [
  "Follow the strict TDD cycle in Gentle Shell worker style:",
  "1. RED: update the test references to `formatMoney` first and run `npm test` to observe the",
  "   failure while the old API is still in place.",
  "2. GREEN: update the declaration in `src/money.mjs` and every caller across the source modules",
  "   until the renamed tests pass.",
  "3. Preserve: run the full `npm test` suite and confirm behaviour is unchanged with no `formatCents`",
  "   identifier left anywhere.",
  "Report the RED observation, the GREEN rename and the preserved suite result.",
].join("\n");

function prompt(requirements: string, variant: "normal" | "tdd", tdd: string): string {
  const intro = "You are working inside a copy of the pricing/order fixture repository. Work only inside it.";
  if (variant === "normal") {
    return [
      intro,
      "",
      requirements,
      "",
      "Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n");
  }
  return [
    intro,
    "",
    requirements,
    "",
    tdd,
    "",
    "Turn limit: 20 turns. Time limit: 10 minutes.",
  ].join("\n");
}

function renamePrompt(variant: "normal" | "tdd"): string {
  const intro = "You are working inside a copy of the pricing/order fixture repository. Work only inside it.";
  const parts = [intro, "", RENAME_REQUIREMENTS];
  if (variant === "tdd") parts.push("", RENAME_TDD);
  parts.push("", "Turn limit: 24 turns. Time limit: 12 minutes.");
  return parts.join("\n");
}

const FIX_VERIFIER = {
  probe: "autotest-tdd-fix.test.ts",
  protectedPaths: ["."],
  editable: AUTOTEST_TDD_FIX_FILES,
} as const;

const FEATURE_VERIFIER = {
  probe: "autotest-tdd-feature.test.ts",
  protectedPaths: ["."],
  editable: AUTOTEST_TDD_FEATURE_FILES,
} as const;

const RENAME_VERIFIER = {
  probe: "autotest-tdd-refactor.test.ts",
  protectedPaths: ["."],
  editable: AUTOTEST_TDD_RENAME_FILES,
} as const;

const AUTOTEST_TDD_TASK_DEFINITIONS: readonly AutotestTddTask[] = [
  {
    id: "autotest-tdd-fix-normal",
    taskClass: "test-failure",
    title: "Fix the failing order total calculation (normal prompt)",
    prompt: prompt(FIX_REQUIREMENTS, "normal", FIX_TDD),
    limits: FIX_LIMITS,
    verifier: FIX_VERIFIER,
    fixture: AUTOTEST_TDD_FIXTURE,
    plant: "autotest-tdd/patches/inject-order-bug.patch",
    front: "implementation",
    tier: "small",
    change: { files: 1, netLines: 0 },
  },
  {
    id: "autotest-tdd-fix-tdd",
    taskClass: "test-failure",
    title: "Fix the failing order total calculation (TDD prompt)",
    prompt: prompt(FIX_REQUIREMENTS, "tdd", FIX_TDD),
    limits: FIX_LIMITS,
    verifier: FIX_VERIFIER,
    fixture: AUTOTEST_TDD_FIXTURE,
    plant: "autotest-tdd/patches/inject-order-bug.patch",
    front: "implementation",
    tier: "small",
    change: { files: 1, netLines: 0 },
  },
  {
    id: "autotest-tdd-feature-normal",
    taskClass: "structural-edit",
    title: "Add cheapestItem to the catalog module (normal prompt)",
    prompt: prompt(FEATURE_REQUIREMENTS, "normal", FEATURE_TDD),
    limits: FEATURE_LIMITS,
    verifier: FEATURE_VERIFIER,
    fixture: AUTOTEST_TDD_FIXTURE,
    front: "implementation",
    tier: "small",
    change: { files: 2, netLines: 16 },
  },
  {
    id: "autotest-tdd-feature-tdd",
    taskClass: "structural-edit",
    title: "Add cheapestItem to the catalog module (TDD prompt)",
    prompt: prompt(FEATURE_REQUIREMENTS, "tdd", FEATURE_TDD),
    limits: FEATURE_LIMITS,
    verifier: FEATURE_VERIFIER,
    fixture: AUTOTEST_TDD_FIXTURE,
    front: "implementation",
    tier: "small",
    change: { files: 2, netLines: 16 },
  },
  {
    id: "autotest-tdd-refactor-normal",
    taskClass: "multi-file-refactor",
    title: "Rename formatCents across modules and tests (normal prompt)",
    prompt: renamePrompt("normal"),
    limits: RENAME_LIMITS,
    verifier: RENAME_VERIFIER,
    fixture: AUTOTEST_TDD_FIXTURE,
    front: "implementation",
    tier: "small",
    change: { files: AUTOTEST_TDD_RENAME_FILES.length, netLines: 14 },
  },
  {
    id: "autotest-tdd-refactor-tdd",
    taskClass: "multi-file-refactor",
    title: "Rename formatCents across modules and tests (TDD prompt)",
    prompt: renamePrompt("tdd"),
    limits: RENAME_LIMITS,
    verifier: RENAME_VERIFIER,
    fixture: AUTOTEST_TDD_FIXTURE,
    front: "implementation",
    tier: "small",
    change: { files: AUTOTEST_TDD_RENAME_FILES.length, netLines: 14 },
  },
];

export const AUTOTEST_TDD_TASKS: readonly AgentTask[] =
  AUTOTEST_TDD_TASK_DEFINITIONS as unknown as readonly AgentTask[];
