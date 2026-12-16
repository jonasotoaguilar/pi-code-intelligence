import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createPytestAdapter } from "../../../../lib/autotest/adapters/pytest.ts";
import { makeTempDir, readFixture, writeFakeRunner, writeWorkspaceFile } from "../support.ts";

describe("pytest adapter", () => {
  it("detects config/test files and reports missing binary or unsupported config", (t) => {
    const dir = makeTempDir(t);
    const fake = writeFakeRunner(dir, "pytest");
    writeWorkspaceFile(dir, "pyproject.toml", "[tool.pytest.ini_options]\ntestpaths = [\"tests\"]\n");
    writeWorkspaceFile(dir, "tests/test_math.py", "def test_add():\n    assert True\n");

    const available = createPytestAdapter({ env: { PATH: fake.binDir } });
    const detected = available.detect({ root: dir });
    assert.equal(detected.status, "available");
    assert.equal(detected.config, "pyproject.toml");

    const missing = createPytestAdapter({ env: { PATH: "" } }).detect({ root: dir });
    assert.equal(missing.status, "unavailable");
    assert.equal(missing.reason, "runner-not-found");

    const badDir = makeTempDir(t);
    writeWorkspaceFile(badDir, "pyproject.toml", "[tool.pytest.ini_options\nbroken");
    const bad = createPytestAdapter({ env: { PATH: fake.binDir } }).detect({ root: badDir });
    assert.equal(bad.status, "unavailable");
    assert.equal(bad.reason, "unsupported-syntax");
  });

  it("enumerates test files and test functions/classes with dynamic-marking", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(dir, "pyproject.toml", "[tool.pytest.ini_options]\ntestpaths = [\"tests\"]\n");
    writeWorkspaceFile(
      dir,
      "tests/test_math.py",
      "def test_add():\n    assert True\n\nclass TestCalc:\n    def test_mul(self):\n        assert True\n",
    );
    writeWorkspaceFile(
      dir,
      "tests/test_dynamic.py",
      "def pytest_generate_tests(metafunc):\n    pass\n\ndef test_generated():\n    pass\n",
    );
    writeWorkspaceFile(dir, "tests/helpers.py", "VALUE = 1\n");

    const result = createPytestAdapter().enumerate({ root: dir });
    assert.equal(result.complete, false);
    assert.ok(result.unknowns.some((marker) => marker.includes("pytest_generate_tests")));
    assert.deepEqual(
      result.tests.map((ref) => ({ file: ref.file, name: ref.name, kind: ref.kind })),
      [
        { file: "tests/test_dynamic.py", name: "test_generated", kind: "unit" },
        { file: "tests/test_math.py", name: "test_add", kind: "unit" },
        { file: "tests/test_math.py", name: "TestCalc::test_mul", kind: "unit" },
      ],
    );
    const add = result.tests.find((ref) => ref.name === "test_add");
    assert.equal(add?.symbol, "test_add");
    assert.equal(add?.granularity, "symbol");
    const method = result.tests.find((ref) => ref.name === "TestCalc::test_mul");
    assert.equal(method?.symbol, "test_mul");
    assert.equal(method?.granularity, "file");
  });

  it("builds argv with node ids/paths and a JUnit XML report", () => {
    const adapter = createPytestAdapter();
    const plan = adapter.argv({
      root: "/repo",
      nodeIds: ["tests/test_math.py::test_add", "tests/test_math.py::TestCalc::test_mul"],
    });
    assert.equal(plan.command, "pytest");
    assert.ok(plan.args.includes("tests/test_math.py::test_add"));
    assert.ok(plan.args.includes("tests/test_math.py::TestCalc::test_mul"));
    assert.ok(plan.args.some((arg) => arg.startsWith("--junitxml=")));
    assert.equal(plan.report.format, "pytest-junit-xml");
    assert.ok((plan.report.file ?? "").length > 0);

    const filesPlan = adapter.argv({ root: "/repo", files: ["tests/test_math.py"], reportFile: ".out/report.xml" });
    assert.ok(filesPlan.args.includes("tests/test_math.py"));
    assert.ok(filesPlan.args.includes("--junitxml=.out/report.xml"));
    assert.equal(filesPlan.report.file, ".out/report.xml");

    const namesPlan = adapter.argv({ root: "/repo", names: ["test_add"] });
    assert.ok(namesPlan.args.includes("-k"));
    assert.ok(namesPlan.args.includes("test_add"));
  });

  it("parses pytest JUnit XML including skipped, error and rerun flaky", () => {
    const parsed = createPytestAdapter().parseReport({
      stdout: "",
      reportText: readFixture("pytest-report.xml"),
      workspaceRoot: "/workspace",
      selection: { root: "/workspace", nodeIds: ["tests/test_math.py::test_add", "tests/test_math.py::missing"] },
    });
    assert.equal(parsed.recognized, true);
    assert.equal(parsed.complete, true);
    assert.equal(parsed.tests.length, 5);
    const byName = new Map(parsed.tests.map((test) => [`${test.file}::${test.name}`, test]));
    assert.equal(byName.get("tests/test_math.py::test_add")?.outcome, "pass");
    assert.equal(byName.get("tests/test_math.py::test_mul")?.outcome, "fail");
    assert.equal(byName.get("tests/test_math.py::test_broken")?.outcome, "error");
    assert.equal(byName.get("tests/test_math.py::test_skip")?.outcome, "skip");
    const flaky = byName.get("tests/test_retry.py::test_flaky");
    assert.equal(flaky?.outcome, "flaky");
    assert.equal(flaky?.retries, 1);
    assert.deepEqual(parsed.unmatchedFilters, ["tests/test_math.py::missing"]);
    assert.equal(parsed.timedOut, false);

    const noTests = createPytestAdapter().parseReport({
      stdout: "",
      reportText: '<testsuites><testsuite name="pytest" tests="0"></testsuite></testsuites>',
    });
    assert.equal(noTests.recognized, true);
    assert.equal(noTests.noTests, true);
    assert.equal(noTests.complete, true);

    const malformed = createPytestAdapter().parseReport({ stdout: "", reportText: "<testsuites><testsuite>" });
    assert.equal(malformed.recognized, false);
    assert.equal(malformed.complete, false);
  });

  it("parses pytest node-id text output and marks truncated output partial", () => {
    const adapter = createPytestAdapter();
    const parsed = adapter.parseReport({
      stdout: readFixture("pytest-nodeids.txt"),
      workspaceRoot: "/workspace",
    });
    assert.equal(parsed.recognized, true);
    assert.equal(parsed.complete, true);
    assert.deepEqual(
      parsed.tests.map((test) => ({ file: test.file, name: test.name, outcome: test.outcome })),
      [
        { file: "tests/test_math.py", name: "test_add", outcome: "pass" },
        { file: "tests/test_math.py", name: "TestCalc::test_mul", outcome: "fail" },
        { file: "tests/test_math.py", name: "test_skip", outcome: "skip" },
        { file: "tests/test_math.py", name: "test_port", outcome: "error" },
      ],
    );
    const truncated = adapter.parseReport({
      stdout: readFixture("pytest-nodeids.txt").replace(/=+.*$/m, ""),
      workspaceRoot: "/workspace",
    });
    assert.equal(truncated.recognized, true);
    assert.equal(truncated.complete, false);
    assert.equal(truncated.completeness, "partial");
    assert.equal(adapter.parseReport({ stdout: readFixture("pytest-nodeids.txt"), timedOut: true }).timedOut, true);
  });

  it("fingerprints pytest configs, manifests and lockfiles", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(dir, "pyproject.toml", "[tool.pytest.ini_options]\n");
    writeWorkspaceFile(dir, "pytest.ini", "[pytest]\n");
    writeWorkspaceFile(dir, "conftest.py", "");
    writeWorkspaceFile(dir, "requirements.txt", "pytest==8");
    writeWorkspaceFile(dir, "poetry.lock", "");
    const byPath = new Map(createPytestAdapter().fingerprintInputs({ root: dir }).map((input) => [input.path, input.role]));
    assert.equal(byPath.get("pyproject.toml"), "manifest");
    assert.equal(byPath.get("pytest.ini"), "config");
    assert.equal(byPath.get("conftest.py"), "global-setup");
    assert.equal(byPath.get("requirements.txt"), "manifest");
    assert.equal(byPath.get("poetry.lock"), "lockfile");
  });
});
