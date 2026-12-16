import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createVitestAdapter } from "../../../../lib/autotest/adapters/vitest.ts";
import { makeTempDir, readFixture, writeFakeRunner, writeWorkspaceFile } from "../support.ts";

describe("vitest adapter", () => {
  it("detects config/dependency and reports a missing binary or invalid manifest", (t) => {
    const dir = makeTempDir(t);
    const fake = writeFakeRunner(dir, "vitest");
    writeWorkspaceFile(dir, "package.json", JSON.stringify({ devDependencies: { vitest: "^2.0.0" } }));
    writeWorkspaceFile(dir, "vitest.config.ts", "export default { test: { include: ['tests/**/*.test.ts'] } };");

    const available = createVitestAdapter({ env: { PATH: fake.binDir } });
    const detected = available.detect({ root: dir });
    assert.equal(detected.status, "available");
    assert.equal(detected.manifest, "package.json");
    assert.equal(detected.config, "vitest.config.ts");

    const missing = createVitestAdapter({ env: { PATH: "" } }).detect({ root: dir });
    assert.equal(missing.status, "unavailable");
    assert.equal(missing.reason, "runner-not-found");

    const badDir = makeTempDir(t);
    writeWorkspaceFile(badDir, "package.json", "{ nope");
    const bad = createVitestAdapter({ env: { PATH: fake.binDir } }).detect({ root: badDir });
    assert.equal(bad.status, "unavailable");
    assert.equal(bad.reason, "unsupported-syntax");
  });

  it("enumerates from config include globs only and flags unsupported syntax", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(dir, "package.json", JSON.stringify({ devDependencies: { vitest: "^2.0.0" } }));
    writeWorkspaceFile(
      dir,
      "vitest.config.ts",
      "export default { test: { include: ['tests/**/*.test.ts'] } };",
    );
    writeWorkspaceFile(dir, "tests/math.test.ts", "test('math', () => {});");
    writeWorkspaceFile(dir, "tests/e2e/flow.test.ts", "test('flow', () => {});");
    writeWorkspaceFile(dir, "src/math.test.ts", "test('not included', () => {});");

    const adapter = createVitestAdapter();
    const result = adapter.enumerate({ root: dir });
    assert.equal(result.complete, true);
    assert.deepEqual(result.tests.map((ref) => ref.file), ["tests/e2e/flow.test.ts", "tests/math.test.ts"]);
    assert.equal(result.tests.find((ref) => ref.file === "tests/e2e/flow.test.ts")?.kind, "e2e");
    assert.equal(result.tests.find((ref) => ref.file === "tests/e2e/flow.test.ts")?.granularity, "file");

    writeWorkspaceFile(
      dir,
      "vitest.config.mts",
      "export default { test: { include: ['tests/**/*.?(test|spec).ts'] } };",
    );
    const unsupported = adapter.enumerate({ root: dir });
    assert.equal(unsupported.complete, false);
    assert.ok(unsupported.unknowns.some((marker) => marker.includes("unsupported")));
  });

  it("builds --run --reporter=json argv and declares related-selection capability", () => {
    const adapter = createVitestAdapter();
    assert.equal(adapter.capabilities.supportsRelatedSelection, true);
    const plan = adapter.argv({ root: "/repo", files: ["tests/math.test.ts"] });
    assert.equal(plan.command, "vitest");
    assert.deepEqual(plan.args, ["--run", "--reporter=json", "tests/math.test.ts"]);
    assert.equal(plan.report.format, "vitest-json");
    assert.equal(plan.report.stdout, true);
  });

  it("parses Vitest JSON reports with outcomes, unmatched filters and completeness flags", (t) => {
    const dir = makeTempDir(t);
    const adapter = createVitestAdapter();
    const parsed = adapter.parseReport({
      stdout: readFixture("vitest-report.json"),
      workspaceRoot: "/workspace",
      selection: { root: dir, files: ["tests/math.test.ts", "tests/missing.test.ts"] },
    });
    assert.equal(parsed.recognized, true);
    assert.equal(parsed.complete, true);
    assert.equal(parsed.completeness, "complete");
    assert.equal(parsed.tests.length, 4);
    assert.deepEqual(
      parsed.tests.map((test) => ({ file: test.file, name: test.name, outcome: test.outcome })),
      [
        { file: "tests/math.test.ts", name: "math adds numbers", outcome: "pass" },
        { file: "tests/math.test.ts", name: "math rejects bad input", outcome: "fail" },
        { file: "tests/math.test.ts", name: "skips optional", outcome: "skip" },
        { file: "tests/slow.test.ts", name: "slow passes", outcome: "pass" },
      ],
    );
    assert.deepEqual(parsed.unmatchedFilters, ["tests/missing.test.ts"]);
    assert.equal(parsed.noTests, false);
    assert.equal(parsed.timedOut, false);

    const mismatch = JSON.parse(readFixture("vitest-report.json")) as Record<string, unknown>;
    mismatch["numTotalTests"] = 9;
    const partial = adapter.parseReport({ stdout: JSON.stringify(mismatch), workspaceRoot: "/workspace" });
    assert.equal(partial.recognized, true);
    assert.equal(partial.complete, false);
    assert.ok(partial.errors.length > 0);

    const malformed = adapter.parseReport({ stdout: "{ not json" });
    assert.equal(malformed.recognized, false);
    assert.equal(malformed.complete, false);

    const noTests = adapter.parseReport({
      stdout: JSON.stringify({ numTotalTests: 0, success: true, testResults: [] }),
    });
    assert.equal(noTests.recognized, true);
    assert.equal(noTests.noTests, true);
    assert.equal(noTests.complete, true);

    const timedOut = adapter.parseReport({ stdout: readFixture("vitest-report.json"), timedOut: true });
    assert.equal(timedOut.timedOut, true);
  });

  it("fingerprints manifests, lockfiles, config, global setup and snapshots", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(dir, "package.json", JSON.stringify({ devDependencies: { vitest: "^2.0.0" } }));
    writeWorkspaceFile(dir, "package-lock.json", "{}");
    writeWorkspaceFile(
      dir,
      "vitest.config.ts",
      "export default { test: { globalSetup: './tests/setup.ts' } };",
    );
    writeWorkspaceFile(dir, "tests/setup.ts", "export default () => {};");
    writeWorkspaceFile(dir, "tests/__snapshots__/math.test.ts.snap", "exports[`x`] = `1`;");
    const adapter = createVitestAdapter();
    const inputs = adapter.fingerprintInputs({ root: dir });
    const byPath = new Map(inputs.map((input) => [input.path, input.role]));
    assert.equal(byPath.get("package.json"), "manifest");
    assert.equal(byPath.get("package-lock.json"), "lockfile");
    assert.equal(byPath.get("vitest.config.ts"), "config");
    assert.equal(byPath.get("tests/setup.ts"), "global-setup");
    assert.equal(byPath.get("tests/__snapshots__/math.test.ts.snap"), "snapshot");
  });
});
