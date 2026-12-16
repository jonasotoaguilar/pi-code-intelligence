import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createJestAdapter } from "../../../../lib/autotest/adapters/jest.ts";
import { makeTempDir, readFixture, writeFakeRunner, writeWorkspaceFile } from "../support.ts";

describe("jest adapter", () => {
  it("detects config/dependency and reports missing binary or invalid manifest", (t) => {
    const dir = makeTempDir(t);
    const fake = writeFakeRunner(dir, "jest");
    writeWorkspaceFile(dir, "package.json", JSON.stringify({ devDependencies: { jest: "^29.0.0" } }));
    writeWorkspaceFile(dir, "jest.config.js", "module.exports = { testMatch: ['<rootDir>/tests/**/*.test.ts'] };");

    const available = createJestAdapter({ env: { PATH: fake.binDir } });
    const detected = available.detect({ root: dir });
    assert.equal(detected.status, "available");
    assert.equal(detected.manifest, "package.json");
    assert.equal(detected.config, "jest.config.js");

    const missing = createJestAdapter({ env: { PATH: "" } }).detect({ root: dir });
    assert.equal(missing.status, "unavailable");
    assert.equal(missing.reason, "runner-not-found");

    const badDir = makeTempDir(t);
    writeWorkspaceFile(badDir, "package.json", "[");
    assert.equal(createJestAdapter({ env: { PATH: fake.binDir } }).detect({ root: badDir }).reason, "unsupported-syntax");
  });

  it("enumerates from config patterns and default test conventions", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(dir, "package.json", JSON.stringify({ devDependencies: { jest: "^29.0.0" } }));
    writeWorkspaceFile(dir, "jest.config.js", "module.exports = { testMatch: ['<rootDir>/tests/**/*.test.ts'] };");
    writeWorkspaceFile(dir, "tests/a.test.ts", "test('a', () => {});");
    writeWorkspaceFile(dir, "tests/support.ts", "export const x = 1;");
    writeWorkspaceFile(dir, "other/b.spec.ts", "test('b', () => {});");

    const adapter = createJestAdapter();
    const result = adapter.enumerate({ root: dir });
    assert.equal(result.complete, true);
    assert.deepEqual(result.tests.map((ref) => ref.file), ["tests/a.test.ts"]);
    assert.equal(result.tests[0]?.adapter, "jest");

    const noConfig = makeTempDir(t);
    writeWorkspaceFile(noConfig, "package.json", JSON.stringify({ devDependencies: { jest: "^29.0.0" } }));
    writeWorkspaceFile(noConfig, "src/b.spec.ts", "test('b', () => {});");
    writeWorkspaceFile(noConfig, "src/helper.ts", "export const x = 1;");
    assert.deepEqual(createJestAdapter().enumerate({ root: noConfig }).tests.map((ref) => ref.file), ["src/b.spec.ts"]);
  });

  it("builds --runTestsByPath --json argv", () => {
    const plan = createJestAdapter().argv({ root: "/repo", files: ["tests/b.test.ts", "tests/a.test.ts"] });
    assert.equal(plan.command, "jest");
    assert.deepEqual(plan.args, ["--runTestsByPath", "--json", "tests/a.test.ts", "tests/b.test.ts"]);
    assert.equal(plan.report.format, "jest-json");
    assert.equal(plan.report.stdout, true);
  });

  it("parses Jest JSON reports with pass/fail/skip outcomes and completeness", () => {
    const adapter = createJestAdapter();
    const parsed = adapter.parseReport({
      stdout: readFixture("jest-report.json"),
      workspaceRoot: "/repo",
      selection: { root: "/repo", files: ["tests/a.test.ts", "tests/none.test.ts"] },
    });
    assert.equal(parsed.recognized, true);
    assert.equal(parsed.complete, true);
    assert.equal(parsed.tests.length, 4);
    assert.deepEqual(
      parsed.tests.map((test) => ({ file: test.file, name: test.name, outcome: test.outcome })),
      [
        { file: "tests/a.test.ts", name: "suite passes", outcome: "pass" },
        { file: "tests/a.test.ts", name: "suite fails", outcome: "fail" },
        { file: "tests/a.test.ts", name: "suite pending", outcome: "skip" },
        { file: "tests/a.test.ts", name: "suite todo", outcome: "skip" },
      ],
    );
    assert.deepEqual(parsed.unmatchedFilters, ["tests/none.test.ts"]);

    const mismatch = JSON.parse(readFixture("jest-report.json")) as Record<string, unknown>;
    mismatch["numTotalTests"] = 10;
    const partial = adapter.parseReport({ stdout: JSON.stringify(mismatch), workspaceRoot: "/repo" });
    assert.equal(partial.recognized, true);
    assert.equal(partial.complete, false);
    assert.ok(partial.errors.length > 0);

    assert.equal(adapter.parseReport({ stdout: "not json" }).recognized, false);
    const noTests = adapter.parseReport({
      stdout: JSON.stringify({ numTotalTests: 0, success: true, testResults: [] }),
    });
    assert.equal(noTests.noTests, true);
    assert.equal(noTests.complete, true);
    assert.equal(adapter.parseReport({ stdout: readFixture("jest-report.json"), timedOut: true }).timedOut, true);
  });

  it("fingerprints manifest, lockfile, config and setup files", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(dir, "package.json", JSON.stringify({ devDependencies: { jest: "^29" } }));
    writeWorkspaceFile(dir, "yarn.lock", "# lock");
    writeWorkspaceFile(dir, "jest.config.js", "module.exports = { setupFilesAfterEnv: ['<rootDir>/tests/setup.ts'] };");
    writeWorkspaceFile(dir, "tests/setup.ts", "console.log('setup');");
    const inputs = createJestAdapter().fingerprintInputs({ root: dir });
    const byPath = new Map(inputs.map((input) => [input.path, input.role]));
    assert.equal(byPath.get("package.json"), "manifest");
    assert.equal(byPath.get("yarn.lock"), "lockfile");
    assert.equal(byPath.get("jest.config.js"), "config");
    assert.equal(byPath.get("tests/setup.ts"), "global-setup");
  });
});
