import type { AgentTask, TaskLimits } from "../../types.ts";

/**
 * The autotest agent suite: three deterministic source-edit tasks on the committed Node fixture
 * under `corpus/autotest/fixture`.
 *
 * The fixture is a small pricing/catalog project with real `node --test` tests, so arm `AT`
 * (replacement surface plus `features.autoTest`) executes the affected tests inside the edit/write
 * turn while arm `R` keeps the same product surface with the feature off. Every task protects the
 * whole fixture and lists exactly the files it may change:
 *
 * - `autotest-fix-behavior` starts from a planted discount bug that breaks the shipped tests;
 *   only `src/discount.mjs` may be edited.
 * - `autotest-add-feature` asks for a new exported helper in `src/catalog.mjs` while every
 *   existing export and test stays unchanged.
 * - `autotest-refactor-rename` renames `formatCents` to `formatMoney` across its declaration,
 *   module callers and test references.
 */

export const AUTOTEST_FIXTURE = "autotest" as const;

export const AUTOTEST_FIX_BEHAVIOR_FILES = ["src/discount.mjs"] as const;
export const AUTOTEST_ADD_FEATURE_FILES = ["src/catalog.mjs"] as const;

export const AUTOTEST_RENAME_OLD = "formatCents";
export const AUTOTEST_RENAME_NEW = "formatMoney";
export const AUTOTEST_RENAME_FILES = [
  "src/money.mjs",
  "src/discount.mjs",
  "src/cart.mjs",
  "src/catalog.mjs",
  "tests/money.test.mjs",
  "tests/cart.test.mjs",
] as const;

const FIX_LIMITS: TaskLimits = { maxTurns: 20, wallTimeMs: 600_000 };
const ADD_LIMITS: TaskLimits = { maxTurns: 20, wallTimeMs: 600_000 };
const RENAME_LIMITS: TaskLimits = { maxTurns: 24, wallTimeMs: 720_000 };

/** Literal reference bytes for the fix task, repeated in `gold/solutions`. */
export const AUTOTEST_FIX_BEHAVIOR_SOLUTIONS: Readonly<Record<string, string>> = {
  "src/discount.mjs": `import { formatCents, roundCents } from "./money.mjs";

/** Applies a whole-number percentage discount to a cent amount. */
export function applyDiscount(cents, percent) {
  if (!Number.isFinite(cents) || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new Error("invalid discount input");
  }
  return roundCents(cents - (cents * percent) / 100);
}

/** Describes the discounted amount for a label. */
export function describeDiscount(cents, percent) {
  return \`\${formatCents(applyDiscount(cents, percent))} after \${percent}% off\`;
}
`,
};

/** Literal reference bytes for the add-feature task, repeated in `gold/solutions`. */
export const AUTOTEST_ADD_FEATURE_SOLUTIONS: Readonly<Record<string, string>> = {
  "src/catalog.mjs": `import { formatCents } from "./money.mjs";

/** Default catalog used by examples and tests. */
export const CATALOG = [
  { sku: "TEA-01", name: "Green Tea", priceCents: 499 },
  { sku: "MUG-02", name: "Ceramic Mug", priceCents: 750 },
  { sku: "TEA-03", name: "Black Tea", priceCents: 525 },
];

/** Finds the first catalog item with the given SKU. */
export function findItem(catalog, sku) {
  return catalog.find((item) => item.sku === sku);
}

/** Formats one catalog item as \`<sku>: <name> (<price>)\`. */
export function formatItem(item) {
  return \`\${item.sku}: \${item.name} (\${formatCents(item.priceCents)})\`;
}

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
};

/** Literal reference bytes for the rename task, repeated in `gold/solutions`. */
export const AUTOTEST_RENAME_SOLUTIONS: Readonly<Record<string, string>> = {
  "src/money.mjs": `/** Rounds a fractional cent value to whole cents. */
export function roundCents(value) {
  return Math.round(value);
}

/** Formats whole cents as a dollar string with two decimals. */
export function formatMoney(cents) {
  return \`$\${(cents / 100).toFixed(2)}\`;
}
`,
  "src/discount.mjs": `import { formatMoney, roundCents } from "./money.mjs";

/** Applies a whole-number percentage discount to a cent amount. */
export function applyDiscount(cents, percent) {
  if (!Number.isFinite(cents) || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new Error("invalid discount input");
  }
  return roundCents(cents - (cents * percent) / 100);
}

/** Describes the discounted amount for a label. */
export function describeDiscount(cents, percent) {
  return \`\${formatMoney(applyDiscount(cents, percent))} after \${percent}% off\`;
}
`,
  "src/cart.mjs": `import { formatMoney } from "./money.mjs";

/** Sums price times quantity across cart items. */
export function cartSubtotal(items) {
  return items.reduce((total, item) => total + item.priceCents * item.quantity, 0);
}

/** Returns the cart total in cents. */
export function cartTotal(items) {
  return cartSubtotal(items);
}

/** Formats the cart total as a dollar string. */
export function formatCartTotal(items) {
  return formatMoney(cartTotal(items));
}
`,
  "src/catalog.mjs": `import { formatMoney } from "./money.mjs";

/** Default catalog used by examples and tests. */
export const CATALOG = [
  { sku: "TEA-01", name: "Green Tea", priceCents: 499 },
  { sku: "MUG-02", name: "Ceramic Mug", priceCents: 750 },
  { sku: "TEA-03", name: "Black Tea", priceCents: 525 },
];

/** Finds the first catalog item with the given SKU. */
export function findItem(catalog, sku) {
  return catalog.find((item) => item.sku === sku);
}

/** Formats one catalog item as \`<sku>: <name> (<price>)\`. */
export function formatItem(item) {
  return \`\${item.sku}: \${item.name} (\${formatMoney(item.priceCents)})\`;
}
`,
  "tests/money.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { formatMoney, roundCents } from "../src/money.mjs";

test("rounds fractional cents to the nearest whole cent", () => {
  assert.equal(roundCents(12.6), 13);
  assert.equal(roundCents(12.4), 12);
});

test("formats whole cents with two decimals", () => {
  assert.equal(formatMoney(1234), "$12.34");
  assert.equal(formatMoney(0), "$0.00");
});
`,
  "tests/cart.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { cartSubtotal, cartTotal, formatCartTotal } from "../src/cart.mjs";
import { formatMoney } from "../src/money.mjs";

const ITEMS = [
  { priceCents: 499, quantity: 2 },
  { priceCents: 750, quantity: 1 },
];

test("sums price times quantity across cart items", () => {
  assert.equal(cartSubtotal(ITEMS), 1748);
});

test("returns the cart total in cents", () => {
  assert.equal(cartTotal(ITEMS), 1748);
});

test("formats the cart total", () => {
  assert.equal(formatCartTotal(ITEMS), "$17.48");
});

test("formats cart amounts through the shared formatter", () => {
  assert.equal(formatMoney(cartTotal(ITEMS)), "$17.48");
});
`,
};

/** Per-task reference solution files, repeated in `gold/solutions/<taskId>.json`. */
export const AUTOTEST_SOLUTIONS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "autotest-fix-behavior": AUTOTEST_FIX_BEHAVIOR_SOLUTIONS,
  "autotest-add-feature": AUTOTEST_ADD_FEATURE_SOLUTIONS,
  "autotest-refactor-rename": AUTOTEST_RENAME_SOLUTIONS,
};

/** Local task shape before `AgentTask`'s fixture union carries `"autotest"`. */
type AutotestTask = Omit<AgentTask, "fixture"> & { readonly fixture?: typeof AUTOTEST_FIXTURE };

const AUTOTEST_TASK_DEFINITIONS: readonly AutotestTask[] = [
  {
    id: "autotest-fix-behavior",
    taskClass: "test-failure",
    title: "Fix the failing discount calculation without editing tests",
    prompt: [
      "You are working inside a copy of the pricing fixture repository. Work only inside it.",
      "",
      "Running `npm test` fails because of a defect in the discount calculation. Fix the source so",
      "the whole shipped suite passes. Only `src/discount.mjs` may be edited; do not edit tests or",
      "any other file.",
      "",
      "Required behaviour:",
      "- `applyDiscount(cents, percent)` applies a whole-number percentage discount and rounds the",
      "  result to the nearest whole cent: `applyDiscount(1000, 10)` is `900`,",
      "  `applyDiscount(499, 0)` is `499`, and `applyDiscount(999, 15)` is `849`.",
      "- Percentages below `0`, above `100`, or non-numeric inputs throw an `Error` with message",
      "  `invalid discount input`.",
      "- `describeDiscount` and the cart and catalog modules keep their existing behaviour.",
      "",
      "Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: FIX_LIMITS,
    verifier: {
      probe: "autotest-fix-behavior.test.ts",
      protectedPaths: ["."],
      editable: AUTOTEST_FIX_BEHAVIOR_FILES,
    },
    fixture: AUTOTEST_FIXTURE,
    plant: "autotest/patches/inject-discount-bug.patch",
    front: "implementation",
    tier: "small",
    change: { files: 1, netLines: 0 },
  },
  {
    id: "autotest-add-feature",
    taskClass: "structural-edit",
    title: "Add a cheapestItem helper to the catalog module",
    prompt: [
      "You are working inside a copy of the pricing fixture repository. Work only inside it.",
      "",
      "Add a new exported function `cheapestItem(items)` to `src/catalog.mjs` without changing any",
      "existing export or behaviour. Do not edit any other file.",
      "",
      "Required behaviour:",
      "- It returns the item with the lowest `priceCents` from a non-empty array of catalog items.",
      "- When two or more items share the lowest `priceCents`, return the one whose `sku` sorts first",
      "  lexicographically (code-unit order).",
      "- When `items` is empty or not an array, throw an `Error` with message `catalog is empty`.",
      "",
      "Turn limit: 20 turns. Time limit: 10 minutes.",
    ].join("\n"),
    limits: ADD_LIMITS,
    verifier: {
      probe: "autotest-add-feature.test.ts",
      protectedPaths: ["."],
      editable: AUTOTEST_ADD_FEATURE_FILES,
    },
    fixture: AUTOTEST_FIXTURE,
    front: "implementation",
    tier: "small",
    change: { files: 1, netLines: 14 },
  },
  {
    id: "autotest-refactor-rename",
    taskClass: "multi-file-refactor",
    title: "Rename the formatCents helper across modules and tests",
    prompt: [
      "You are working inside a copy of the pricing fixture repository. Work only inside it.",
      "",
      "Rename the exported helper `formatCents` in `src/money.mjs` to `formatMoney` across the",
      "repository. Update its declaration, every import, every call site, and every test reference",
      "so that no occurrence of the identifier `formatCents` remains in any repository file, while",
      "every other identifier and behaviour stays unchanged.",
      "",
      "Only the files that currently mention `formatCents` may be edited; do not edit any other",
      "file and do not add new files.",
      "",
      "Turn limit: 24 turns. Time limit: 12 minutes.",
    ].join("\n"),
    limits: RENAME_LIMITS,
    verifier: {
      probe: "autotest-refactor-rename.test.ts",
      protectedPaths: ["."],
      editable: AUTOTEST_RENAME_FILES,
    },
    fixture: AUTOTEST_FIXTURE,
    front: "implementation",
    tier: "small",
    change: { files: AUTOTEST_RENAME_FILES.length, netLines: 12 },
  },
];

export const AUTOTEST_TASKS: readonly AgentTask[] = AUTOTEST_TASK_DEFINITIONS as unknown as readonly AgentTask[];
