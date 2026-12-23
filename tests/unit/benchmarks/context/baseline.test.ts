import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { contextCases, unmeasuredStrata } from "../../../../benchmarks/context/corpus.ts";
import { runContextEval } from "../../../../benchmarks/context/harness.ts";
import { renderBaselineReport } from "../../../../benchmarks/context/report.ts";
import { fmt } from "../../../../benchmarks/context/metrics.ts";

/**
 * Frozen slice-0 baseline: the aggregate numbers below were produced by
 * `node benchmarks/context/run.ts` on this commit and are pinned on purpose.
 * If the harness, provider, corpus or facade changes the delivered evidence,
 * this test fails and a new baseline must be recorded deliberately (rerun
 * the arm, update the pinned values and the report together). Latency is
 * machine-dependent and intentionally not pinned.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPORT_PATH = join(HERE, "..", "..", "..", "..", "benchmarks", "reports", "context-buildcontext-baseline.md");

describe("frozen baseline numbers", () => {
  test("aggregate over all committed cases matches the recorded baseline", async () => {
    const summary = await runContextEval(contextCases());
    const total = summary.total;
    assert.equal(total.n, 38);
    assert.equal(total.goldQueries, 33);
    assert.equal(total.abstentionQueries, 5);
    assert.equal(total.abstentionCorrect, 5);
    assert.equal(total.duplicated, 0);
    assert.equal(total.stale, 0);
    assert.equal(fmt(total.precisionMicro), "0.146");
    assert.equal(fmt(total.recallMicro), "0.714");
    assert.equal(fmt(total.f1Micro), "0.243");
    assert.equal(fmt(total.precisionMacro), "0.274");
    assert.equal(fmt(total.recallMacro), "0.788");
    assert.equal(fmt(total.f1Macro), "0.379");
  });

  test("per-corpus frozen numbers hold (cie-embedded recall is complete, precision is not)", async () => {
    const summary = await runContextEval(contextCases());
    const embedded = summary.byCorpus.get("cie-embedded");
    assert.ok(embedded);
    assert.equal(embedded.recallMicro, 1);
    assert.equal(fmt(embedded.precisionMicro), "0.467");
    assert.equal(fmt(embedded.f1Micro), "0.636");
    const polyglot = summary.byCorpus.get("polyglot-fixture");
    assert.ok(polyglot);
    assert.equal(polyglot.recallMicro, 1);
    assert.equal(polyglot.abstentionCorrect, 1);
    const pinned = summary.byCorpus.get("retrieval-pinned");
    assert.ok(pinned);
    assert.equal(fmt(pinned.recallMicro), "0.611");
    const heldout = summary.byCorpus.get("retrieval-heldout");
    assert.ok(heldout);
    assert.equal(fmt(heldout.recallMicro), "0.750");
  });

  test("the tier stratum never upgrades the lexical provider: delegated/textual rows stay separate", async () => {
    const summary = await runContextEval(contextCases());
    assert.equal(summary.byTier.get("delegated-ast")?.n, 1);
    assert.equal(summary.byTier.get("textual-partial")?.n, 1);
    assert.equal(summary.byTier.get("verified-syntax")?.n, 36);
  });
});

describe("frozen baseline report", () => {
  test("the committed report carries the headline, strata, unmeasured and limitations", () => {
    const report = readFileSync(REPORT_PATH, "utf8");
    for (const expected of [
      "# buildContext offline baseline (context-engine slice 0, frozen)",
      "n=38",
      "0.146", "0.714", "0.243",
      "## Stratified metrics (§9)",
      "### By language", "### By language family", "### By grammar tier", "### By corpus",
      "## Unmeasured strata (no claim made)",
      "## Limitations — no claims beyond this evidence",
      "language:python",
      "large repos (>=1k files)",
    ]) {
      assert.ok(report.includes(expected), `report is missing: ${expected}`);
    }
  });

  test("renderBaselineReport is pure given a fixed environment and lists every unmeasured stratum", async () => {
    const cases = contextCases();
    const summary = await runContextEval(cases);
    const unmeasured = unmeasuredStrata(cases);
    const env = {
      generatedAt: "2026-01-01T00:00:00.000Z",
      nodeVersion: "v22.0.0-test",
      platform: "linux/x64",
      packageCommit: "testcommit",
    };
    const report = renderBaselineReport(summary, cases, unmeasured, env);
    assert.ok(report.includes("2026-01-01T00:00:00.000Z"));
    for (const entry of unmeasured) {
      assert.ok(report.includes(entry.stratum), `rendered report missing stratum ${entry.stratum}`);
    }
    assert.ok(report.includes("does **not** measure production CIE/search"));
  });
});
