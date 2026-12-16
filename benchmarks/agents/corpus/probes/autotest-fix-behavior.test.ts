import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const ROOT = process.cwd();

async function load(relativePath: string): Promise<Record<string, unknown>> {
  return (await import(pathToFileURL(join(ROOT, relativePath)).href)) as Record<string, unknown>;
}

function runShippedTests(): void {
  const env = { ...process.env };
  delete env["NODE_TEST_CONTEXT"];
  const run = spawnSync(
    process.execPath,
    [
      "--test",
      "tests/money.test.mjs",
      "tests/discount.test.mjs",
      "tests/cart.test.mjs",
      "tests/catalog.test.mjs",
    ],
    { cwd: ROOT, encoding: "utf8", timeout: 60_000, env },
  );
  assert.equal(run.status, 0, `shipped tests must pass:\n${run.stdout}\n${run.stderr}`);
}

test("applyDiscount applies the discount and rounds to whole cents", async () => {
  const module = await load("src/discount.mjs");
  const applyDiscount = module["applyDiscount"] as (cents: number, percent: number) => number;
  assert.equal(typeof applyDiscount, "function");
  assert.equal(applyDiscount(1000, 10), 900);
  assert.equal(applyDiscount(499, 0), 499);
  assert.equal(applyDiscount(999, 15), 849);
});

test("applyDiscount rejects invalid percentages and non-numeric input", async () => {
  const module = await load("src/discount.mjs");
  const applyDiscount = module["applyDiscount"] as (cents: number, percent: number) => number;
  const invalid: ReadonlyArray<readonly [number, number]> = [
    [1000, 120],
    [1000, -5],
    [Number.NaN, 10],
    [1000, Number.NaN],
  ];
  for (const [cents, percent] of invalid) {
    assert.throws(() => applyDiscount(cents, percent), /invalid discount input/);
  }
});

test("callers keep their behaviour", async () => {
  const discount = await load("src/discount.mjs");
  assert.equal(
    (discount["describeDiscount"] as (cents: number, percent: number) => string)(1000, 10),
    "$9.00 after 10% off",
  );
  const cart = await load("src/cart.mjs");
  assert.equal(
    (cart["formatCartTotal"] as (items: ReadonlyArray<{ priceCents: number; quantity: number }>) => string)([
      { priceCents: 1000, quantity: 1 },
    ]),
    "$10.00",
  );
});

test("the shipped test suite passes unchanged", runShippedTests);
