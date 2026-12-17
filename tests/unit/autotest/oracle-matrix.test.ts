import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runOracleMatrix } from "../../../benchmarks/autotest/oracle.ts";

describe("autotest deterministic mutation oracle matrix", () => {
  it(
    "runs all six framework fixtures, keeps zero escaped failures and writes JSON/Markdown metrics",
    { timeout: 900_000 },
    async (t) => {
      const reportDir = mkdtempSync(join(tmpdir(), "autotest-oracle-report-"));
      t.after(() => rmSync(reportDir, { recursive: true, force: true }));
      const report = await runOracleMatrix({ reportDir });

      const frameworks = [...new Set(report.fixtures.map((fixture) => fixture.framework))].sort();
      assert.deepEqual(frameworks, ["go", "jest", "node-test", "pytest", "rust", "vitest"]);
      const languages = [...new Set(report.fixtures.map((fixture) => fixture.language))].sort();
      assert.deepEqual(languages, ["go", "javascript", "python", "rust"]);
      assert.equal(report.fixtures.filter((fixture) => fixture.runnerKind === "real").length, 3);
      assert.equal(report.fixtures.filter((fixture) => fixture.runnerKind === "shim").length, 3);

      assert.equal(report.violations.length, 0, report.violations.join("\n"));
      assert.equal(report.zeroEscapedFailures, true);
      assert.equal(report.metrics.totalEscapedFailures, 0);
      assert.equal(report.metrics.failedCases, 0, report.cases.filter((entry) => entry.status !== "pass").map((entry) => `${entry.id}: ${entry.violations.join("; ")}`).join("\n"));
      assert.ok(report.cases.length >= 54, `expected full corpus, got ${report.cases.length}`);
      assert.ok(report.metrics.totalOracleFailingTests > 0);
      assert.ok(report.metrics.totalTestsSaved > 0);
      assert.ok(report.metrics.recycleHits > 0);
      assert.ok(report.metrics.recycleMisses > 0);
      assert.ok(report.metrics.maxSelectionLatencyMs >= 0);
      assert.ok(report.metrics.avgSelectionLatencyMs >= 0);

      for (const entry of report.cases) {
        assert.equal(entry.escapedFailures, 0, entry.id);
        assert.equal(entry.status, "pass", `${entry.id}: ${entry.violations.join("; ")}`);
        assert.equal(entry.selectionMode, entry.expectedSelectionMode, entry.id);
      }

      const widening = report.cases.filter((entry) =>
        ["config", "e2e", "no-match", "unsupported"].includes(entry.category),
      );
      assert.ok(widening.length >= 24);
      for (const entry of widening) {
        assert.equal(entry.wholeSuite, true, entry.id);
        assert.equal(entry.filtered, false, entry.id);
      }

      const filtered = report.cases.filter((entry) => ["direct", "indirect", "test-edit", "dynamic"].includes(entry.category));
      assert.ok(filtered.length >= 24);
      for (const entry of filtered) {
        assert.equal(entry.wholeSuite, false, entry.id);
        assert.equal(entry.filtered, true, entry.id);
        assert.ok(entry.selectedFiles.length > 0, entry.id);
        assert.ok(entry.executedTests >= entry.oracleFailingTests.length, entry.id);
      }

      const direct = report.cases.filter((entry) => entry.category === "direct");
      const indirect = report.cases.filter((entry) => entry.category === "indirect");
      const testEdit = report.cases.filter((entry) => entry.category === "test-edit");
      assert.equal(direct.length, 6);
      assert.equal(indirect.length, 6);
      assert.equal(testEdit.length, 6);
      for (const entry of direct) {
        assert.equal(entry.selectedTests, 1, entry.id);
        assert.equal(entry.oracleFailingTests.length, 1, entry.id);
      }
      for (const entry of indirect) {
        assert.equal(entry.selectedTests, 1, entry.id);
        assert.equal(entry.oracleFailingTests.length, 1, entry.id);
      }
      for (const entry of testEdit) {
        assert.equal(entry.selectedTests, 1, entry.id);
        assert.equal(entry.oracleFailingTests.length, 1, entry.id);
      }

      const json = JSON.parse(readFileSync(join(reportDir, "oracle-matrix.json"), "utf8")) as {
        zeroEscapedFailures: boolean;
        metrics: { totalEscapedFailures: number; totalCases: number };
      };
      assert.equal(json.zeroEscapedFailures, true);
      assert.equal(json.metrics.totalEscapedFailures, 0);
      assert.equal(json.metrics.totalCases, report.cases.length);
      const markdown = readFileSync(join(reportDir, "oracle-matrix.md"), "utf8");
      assert.match(markdown, /\| Fixture \| Case \|/);
      assert.match(markdown, new RegExp(`${report.fixtures[0]?.id}`));
      assert.match(markdown, /Escaped failures/);
    },
  );
});
