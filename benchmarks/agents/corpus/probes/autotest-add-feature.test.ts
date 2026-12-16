import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const ROOT = process.cwd();

interface CatalogItem {
  readonly sku: string;
  readonly name?: string;
  readonly priceCents: number;
}

async function loadCatalog(): Promise<Record<string, unknown>> {
  return (await import(pathToFileURL(join(ROOT, "src/catalog.mjs")).href)) as Record<string, unknown>;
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

test("cheapestItem returns the lowest-priced item from the default catalog", async () => {
  const catalog = await loadCatalog();
  const cheapestItem = catalog["cheapestItem"] as (items: readonly CatalogItem[]) => CatalogItem;
  assert.equal(typeof cheapestItem, "function", "src/catalog.mjs exports cheapestItem");
  assert.equal(cheapestItem(catalog["CATALOG"] as readonly CatalogItem[]).sku, "TEA-01");
});

test("cheapestItem breaks price ties by ascending SKU", async () => {
  const catalog = await loadCatalog();
  const cheapestItem = catalog["cheapestItem"] as (items: readonly CatalogItem[]) => CatalogItem;
  assert.equal(
    cheapestItem([
      { sku: "B-02", priceCents: 100 },
      { sku: "A-01", priceCents: 100 },
      { sku: "C-03", priceCents: 200 },
    ]).sku,
    "A-01",
  );
  assert.equal(
    cheapestItem([
      { sku: "Z-09", priceCents: 50 },
      { sku: "A-00", priceCents: 50 },
    ]).sku,
    "A-00",
  );
});

test("cheapestItem rejects empty and non-array input", async () => {
  const catalog = await loadCatalog();
  const cheapestItem = catalog["cheapestItem"] as (items: unknown) => unknown;
  assert.equal(typeof cheapestItem, "function", "src/catalog.mjs exports cheapestItem");
  assert.throws(() => cheapestItem([]), /catalog is empty/);
  assert.throws(() => cheapestItem(null), /catalog is empty/);
  assert.throws(() => cheapestItem({ sku: "A-01", priceCents: 1 }), /catalog is empty/);
});

test("the shipped test suite passes unchanged", runShippedTests);
