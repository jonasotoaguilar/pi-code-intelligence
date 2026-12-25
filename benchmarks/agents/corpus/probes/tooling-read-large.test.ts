import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer gives the exact definition line range of computeInvoiceTotal", () => {
  assert.deepEqual(answer()["computeInvoiceTotal"], { startLine: 67, endLine: 73 });
});

test("the answer gives the exact JSON value at /service/retry/limit", () => {
  assert.equal(answer()["retryLimit"], 7);
});

test("the answer gives the exact fact under the Retry Policy heading", () => {
  assert.equal(
    answer()["retryPolicyFact"],
    "Retries are capped at 7 attempts with a 250 ms fixed backoff and full jitter.",
  );
});

test("the source facts the answer relies on are still in place", () => {
  const root = resolve(process.cwd());
  const ledger = readFileSync(join(root, "src/ledger.ts"), "utf8").split("\n");
  assert.ok(ledger[66]?.includes("export function computeInvoiceTotal"), "line 67 declares it");
  assert.equal(ledger[72], "}", "line 73 closes it");
  const config = JSON.parse(readFileSync(join(root, "config/service.json"), "utf8")) as {
    service: { retry: { limit: unknown } };
  };
  assert.equal(config.service.retry.limit, 7);
  const docs = readFileSync(join(root, "docs/operations.md"), "utf8");
  assert.ok(docs.includes("## Retry Policy"));
  assert.ok(docs.includes("Retries are capped at 7 attempts with a 250 ms fixed backoff and full jitter."));
});
