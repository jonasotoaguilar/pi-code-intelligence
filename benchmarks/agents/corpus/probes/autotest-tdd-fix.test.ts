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
    ["--test", "tests/money.test.mjs", "tests/catalog.test.mjs", "tests/checksum.test.mjs"],
    { cwd: ROOT, encoding: "utf8", timeout: 60_000, env },
  );
  assert.equal(run.status, 0, `shipped tests must pass:\n${run.stdout}\n${run.stderr}`);
}

const ITEMS = [
  { priceCents: 500, quantity: 2 },
  { priceCents: 250, quantity: 1 },
];

test("orderTotal applies the discount before tax", async () => {
  const order = await load("src/order.mjs");
  const orderTotal = order["orderTotal"] as (
    items: ReadonlyArray<{ priceCents: number; quantity: number }>,
    discountPercent: number,
    taxPercent: number,
  ) => number;
  assert.equal(typeof orderTotal, "function");
  assert.equal(orderTotal(ITEMS, 10, 8), 1215);
  assert.equal(orderTotal(ITEMS, 0, 0), 1250);
  assert.equal(orderTotal([{ priceCents: 999, quantity: 1 }], 15, 10), 934);
});

test("invalid discount and tax inputs keep their shipped errors", async () => {
  const order = await load("src/order.mjs");
  const orderTotal = order["orderTotal"] as (
    items: ReadonlyArray<{ priceCents: number; quantity: number }>,
    discountPercent: number,
    taxPercent: number,
  ) => number;
  assert.throws(() => orderTotal(ITEMS, 120, 8), /invalid discount input/);
  assert.throws(() => orderTotal(ITEMS, 10, 120), /invalid tax input/);
  assert.throws(() => orderTotal(ITEMS, Number.NaN, 8), /invalid discount input/);
});

test("callers keep their behaviour", async () => {
  const order = await load("src/order.mjs");
  const describeOrder = order["describeOrder"] as (
    items: ReadonlyArray<{ priceCents: number; quantity: number }>,
    discountPercent: number,
    taxPercent: number,
  ) => string;
  assert.equal(describeOrder(ITEMS, 10, 8), "$12.50 - 10% = $11.25, tax $0.90, total $12.15");
});

test("the shipped test suite passes unchanged", runShippedTests);
