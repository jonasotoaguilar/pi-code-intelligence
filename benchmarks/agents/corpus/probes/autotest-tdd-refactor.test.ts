import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const ROOT = process.cwd();
const SKIPPED_DIRECTORIES = new Set([".git", ".pilot-verify", "node_modules"]);

function allFiles(directory: string, prefix = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const next = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) {
        continue;
      }
      files.push(...allFiles(join(directory, entry.name), next));
      continue;
    }
    if (entry.isFile()) {
      files.push(next);
    }
  }
  return files.sort();
}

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

test("formatMoney is exported with unchanged behaviour and formatCents is gone from the module", async () => {
  const money = await load("src/money.mjs");
  assert.equal(typeof money["formatMoney"], "function", "src/money.mjs exports formatMoney");
  assert.equal(money["formatCents"], undefined, "the old export binding is absent");
  const formatMoney = money["formatMoney"] as (cents: number) => string;
  assert.equal(formatMoney(1234), "$12.34");
  assert.equal(formatMoney(0), "$0.00");
  const roundCents = money["roundCents"] as (value: number) => number;
  assert.equal(roundCents(12.6), 13);
});

test("every caller uses the renamed helper with unchanged behaviour", async () => {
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
  const catalog = await load("src/catalog.mjs");
  assert.equal(
    (catalog["formatItem"] as (item: { sku: string; name: string; priceCents: number }) => string)({
      sku: "TEA-01",
      name: "Green Tea",
      priceCents: 499,
    }),
    "TEA-01: Green Tea ($4.99)",
  );
  const order = await load("src/order.mjs");
  assert.equal(
    (order["describeOrder"] as (
      items: ReadonlyArray<{ priceCents: number; quantity: number }>,
      discountPercent: number,
      taxPercent: number,
    ) => string)(
      [
        { priceCents: 500, quantity: 2 },
        { priceCents: 250, quantity: 1 },
      ],
      10,
      8,
    ),
    "$12.50 - 10% = $11.25, tax $0.90, total $12.15",
  );
});

test("the old identifier is gone from every repository file", () => {
  const offenders = allFiles(ROOT).filter((file) =>
    readFileSync(join(ROOT, file), "utf8").includes("formatCents"),
  );
  assert.deepEqual(offenders, []);
});

test("every expected file uses the new identifier and no other file does", () => {
  const expected = [
    "src/cart.mjs",
    "src/catalog.mjs",
    "src/discount.mjs",
    "src/money.mjs",
    "src/order.mjs",
    "tests/catalog.test.mjs",
    "tests/money.test.mjs",
  ];
  const found = allFiles(ROOT).filter((file) =>
    readFileSync(join(ROOT, file), "utf8").includes("formatMoney"),
  );
  assert.deepEqual(found, expected);
});

test("the shipped test suite passes with updated references", runShippedTests);
