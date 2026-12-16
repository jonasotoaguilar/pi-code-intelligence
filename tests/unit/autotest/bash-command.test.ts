import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  classifyBashTestCommand,
  normalizeAdapterVariant,
} from "../../../lib/autotest/bash-command.ts";

function expectComplete(command: string, adapterId: string, variant: string): void {
  const result = classifyBashTestCommand(command);
  assert.equal(result.recognized, true, command);
  assert.equal(result.adapterId, adapterId, command);
  assert.equal(result.hermetic, true, command);
  assert.equal(result.complete, true, command);
  assert.equal(result.filtered, false, command);
  assert.equal(result.filter, null, command);
  assert.equal(result.variantCommand, variant, command);
}

function expectFiltered(command: string, adapterId: string): void {
  const result = classifyBashTestCommand(command);
  assert.equal(result.recognized, true, command);
  assert.equal(result.adapterId, adapterId, command);
  assert.equal(result.complete, false, command);
  assert.equal(result.filtered, true, command);
  assert.ok(typeof result.filter === "string" && result.filter.length > 0, command);
}

function expectIgnored(command: string): void {
  const result = classifyBashTestCommand(command);
  assert.equal(result.recognized, false, command);
  assert.equal(result.complete, false, command);
  assert.equal(result.filtered, false, command);
}

describe("bash test command classification", () => {
  it("classifies complete unfiltered commands per adapter", () => {
    expectComplete("node --test", "node-test", "node --test");
    expectComplete("node --test --test-reporter=tap", "node-test", "node --test");
    expectComplete("vitest run --reporter=json", "vitest", "vitest run");
    expectComplete("npx vitest run --reporter=json", "vitest", "vitest run");
    expectComplete("npx vitest --reporter=json", "vitest", "vitest run");
    expectComplete("jest --json", "jest", "jest");
    expectComplete("npx jest --json", "jest", "jest");
    expectComplete("pytest -q", "pytest", "pytest");
    expectComplete("python -m pytest -q", "pytest", "pytest");
    expectComplete("python3 -m pytest", "pytest", "pytest");
    expectComplete("go test -json ./...", "go", "go test");
    expectComplete("cargo test", "rust", "cargo test");
    expectComplete("cargo nextest run --message-format libtest-json", "rust", "cargo nextest run");
  });

  it("classifies filters, paths and subsets as filtered per adapter", () => {
    expectFiltered("node --test tests/a.test.mjs", "node-test");
    expectFiltered("node --test --test-name-pattern=adds", "node-test");
    expectFiltered("node --test --test-only", "node-test");
    expectFiltered("vitest run -t adds --reporter=json", "vitest");
    expectFiltered("vitest run --changed --reporter=json", "vitest");
    expectFiltered("vitest run --since=HEAD --reporter=json", "vitest");
    expectFiltered("npx vitest run tests/a.test.ts", "vitest");
    expectFiltered("jest -t adds --json", "jest");
    expectFiltered("jest --testNamePattern=adds --json", "jest");
    expectFiltered("jest --changed --json", "jest");
    expectFiltered("jest tests/a.test.ts --json", "jest");
    expectFiltered("pytest -q -k add", "pytest");
    expectFiltered("pytest -q tests/test_a.py", "pytest");
    expectFiltered("python -m pytest -q --changed", "pytest");
    expectFiltered("go test -json -run TestAdd ./...", "go");
    expectFiltered("go test -json -run=TestAdd ./...", "go");
    expectFiltered("go test -json -skip TestSlow ./...", "go");
    expectFiltered("go test -json .", "go");
    expectFiltered("go test -json ./pkg/math", "go");
    expectFiltered("go test -json", "go");
    expectFiltered("cargo test adds", "rust");
    expectFiltered("cargo test -- --exact adds", "rust");
    expectFiltered("cargo test -p demo", "rust");
    expectFiltered("cargo test --test integration", "rust");
    expectFiltered("cargo nextest run -E 'test(adds)'", "rust");
    expectFiltered("cargo nextest run -p demo", "rust");
  });

  it("ignores unknown, compound, redirect and environment-prefixed commands", () => {
    for (const command of [
      "",
      "npm test",
      "pnpm test",
      "echo node --test",
      "node --test && echo done",
      "node --test; echo done",
      "node --test | tee out.txt",
      "node --test > out.txt",
      "FOO=1 node --test",
      "node --test $(echo x)",
      "python -c 'print(1)'",
      "cargo build",
    ]) {
      expectIgnored(command);
    }
  });

  it("extracts report files requested by the command", () => {
    const pytest = classifyBashTestCommand("pytest --junitxml=reports/pytest.xml");
    assert.equal(pytest.complete, true);
    assert.equal(pytest.reportFile, "reports/pytest.xml");
    const jest = classifyBashTestCommand("jest --json --outputFile=reports/jest.json");
    assert.equal(jest.complete, true);
    assert.equal(jest.reportFile, "reports/jest.json");
  });

  it("normalizes adapter argv tokens to the same variant as bash commands", () => {
    assert.equal(normalizeAdapterVariant("node-test", ["node", "--test", "--test-reporter=tap", "tests/a.test.mjs"]), "node --test");
    assert.equal(normalizeAdapterVariant("vitest", ["vitest", "--run", "--reporter=json", "tests/a.test.ts"]), "vitest run");
    assert.equal(normalizeAdapterVariant("jest", ["jest", "--runTestsByPath", "--json", "tests/a.test.ts"]), "jest");
    assert.equal(normalizeAdapterVariant("pytest", ["pytest", "--junitxml=.pi-autotest/pytest-junit.xml", "-q", "tests/test_a.py"]), "pytest");
    assert.equal(normalizeAdapterVariant("go", ["go", "test", "-json", "-count=1", "./pkg/math", "-run", "^TestAdd$"]), "go test");
    assert.equal(normalizeAdapterVariant("rust", ["cargo", "test", "--test", "integration", "--", "it_works"]), "cargo test");
    assert.equal(
      normalizeAdapterVariant("rust", ["cargo", "nextest", "run", "-E", "test(=it_works)", "--message-format", "libtest-json"]),
      "cargo nextest run",
    );
  });
});
