import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { shapeBashResult, type ShapeBashInput, type ShapeBashOutput } from "../../../lib/output/pipeline.ts";
import { fixture } from "./support.ts";

const FAILING = fixture("vitest/failing-5-of-100.txt");
const STATUS = fixture("git/status-short.txt");
const LOG_8 = fixture("git/log-oneline-8.txt");

const FAILURE_IDS = [
  "src/suite-1.test.ts > case 1-07 rejects expired sessions",
  "src/suite-2.test.ts > case 2-13 compares records",
  "src/suite-3.test.ts > case 3-09 throws on invalid input",
  "src/suite-4.test.ts > case 4-02 builds the greeting",
  "src/suite-5.test.ts > case 5-18 resolves the token",
];

function shape(overrides: Partial<ShapeBashInput> & Pick<ShapeBashInput, "command" | "outputText">): ShapeBashOutput {
  return shapeBashResult({
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    ...overrides,
  });
}

function identity(failure: { file?: string; name?: string }): string {
  return failure.file === undefined ? (failure.name as string) : `${failure.file} > ${failure.name as string}`;
}

describe("mixed captures keep a recognized block per adapter and the remainder raw", () => {
  test("a test report followed by an unrelated line attributes the report and leaves the rest raw", () => {
    const output = `${FAILING}done\n`;
    const outcome = shape({ command: "npx vitest run; echo done", outputText: output, exitCode: 1 });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.reason, "shape:list");
    assert.equal(outcome.text, output, "the execution output must be handed back byte for byte");

    assert.equal(outcome.attribution.blocks.length, 1);
    const block = outcome.attribution.blocks[0];
    assert.ok(block !== undefined);
    assert.equal(block.adapter, "vitest");
    assert.equal(block.record.kind, "vitest");
    if (block.record.kind !== "vitest") {
      throw new Error("unreachable");
    }
    assert.deepEqual(block.record.tests, { total: 100, passed: 95, failed: 5, skipped: 0, todo: 0 });
    assert.deepEqual(
      block.record.failures.map(identity),
      FAILURE_IDS,
    );
    // Two lines stay raw: the blank line the report capture starts with, and `done`.
    assert.equal(outcome.attribution.rawLines, 2);
    assert.equal(block.startLine, 1);
    assert.equal(block.endLine, 108);
  });

  test("a failing report behind a zero shell exit stays failed and invents no exit code", () => {
    const outcome = shape({ command: "npx vitest run; git status --short", outputText: `${FAILING}${STATUS}`, exitCode: 0 });
    const block = outcome.attribution.blocks.find((candidate) => candidate.adapter === "vitest");
    assert.ok(block !== undefined);
    assert.equal(block.record.kind, "vitest");
    if (block.record.kind !== "vitest") {
      throw new Error("unreachable");
    }
    assert.equal(block.record.reportedStatus, "fail");
    assert.equal("exitCode" in block, false, "a block never claims an exit code of its own");
    assert.equal(outcome.text, `${FAILING}${STATUS}`, "the aggregate shell status is the host's, untouched");
  });

  test("two recognizable blocks keep their own adapters and their own counts", () => {
    const output = `${STATUS}${LOG_8}`;
    const outcome = shape({ command: "git status --short; git log --oneline -8", outputText: output });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.text, output);
    assert.deepEqual(
      outcome.attribution.blocks.map((block) => block.adapter),
      ["git-status", "git-log"],
    );
    const status = outcome.attribution.blocks[0]?.record;
    const log = outcome.attribution.blocks[1]?.record;
    assert.equal(status?.kind, "git-status");
    assert.equal(log?.kind, "git-log");
    if (status?.kind !== "git-status" || log?.kind !== "git-log") {
      throw new Error("unreachable");
    }
    assert.equal(status.entries.length, 7);
    assert.equal(status.entries.filter((entry) => entry.path === "untracked.txt").length, 1);
    assert.deepEqual(
      log.commits.map((commit) => commit.id),
      fixture("git/log-oneline-8.txt")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => line.split(" ")[0]),
    );
    assert.equal(outcome.attribution.rawLines, 0);
  });

  test("an unrelated capture line before a recognized block stays raw", () => {
    const output = `warning: something\n${FAILING}`;
    const outcome = shape({ command: "npx vitest run; echo done", outputText: output, exitCode: 1 });
    assert.equal(outcome.text, output);
    assert.deepEqual(
      outcome.attribution.blocks.map((block) => block.adapter),
      ["vitest"],
    );
    assert.equal(outcome.attribution.rawLines, 2);
  });
});

describe("attribution never outranks integrity", () => {
  test("a block whose summary contradicts its detail is not attributed at all", () => {
    const contradictory = FAILING.replace("Tests  5 failed | 95 passed (100)", "Tests  3 failed | 95 passed (100)");
    const outcome = shape({
      command: "npx vitest run; git log --oneline -8",
      outputText: `${contradictory}${LOG_8}`,
      exitCode: 1,
    });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.text, `${contradictory}${LOG_8}`);
    assert.deepEqual(
      outcome.attribution.blocks.map((block) => block.adapter),
      ["git-log"],
    );
    assert.ok(
      outcome.attribution.blocks.every((block) => block.record.kind !== "vitest"),
      "no count may be taken from a report that failed its own consistency check",
    );
  });

  test("a failure list that contradicts the reported total is not attributed", () => {
    const outcome = shape({
      command: "npx vitest run; git status --short",
      outputText: `${FAILING.replace("Failed Tests 5", "Failed Tests 4")}${STATUS}`,
      exitCode: 1,
    });
    assert.deepEqual(
      outcome.attribution.blocks.map((block) => block.adapter),
      ["git-status"],
    );
  });
});

describe("attribution only where the script and the format both allow it", () => {
  test("a script with no adapted command attributes nothing", () => {
    const outcome = shape({ command: "npm test; rg -n x src", outputText: FAILING, exitCode: 1 });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.reason, "shape:list");
    assert.deepEqual(outcome.attribution.blocks, []);
    assert.equal(outcome.attribution.rawLines, 108);
  });

  test("a fully unknown capture attributes nothing", () => {
    const output = "some output\nthat is not a report\n";
    const outcome = shape({ command: "npx vitest run; git status --short", outputText: output });
    assert.deepEqual(outcome.attribution.blocks, []);
    assert.equal(outcome.attribution.rawLines, 2);
    assert.equal(outcome.text, output);
  });

  test("a command the script never names is not attributed even when its format appears", () => {
    const output = `${STATUS}${LOG_8}`;
    const outcome = shape({ command: "git status --short; echo done", outputText: output });
    assert.deepEqual(
      outcome.attribution.blocks.map((block) => block.adapter),
      ["git-status"],
    );
  });

  test("a pipeline has one filtered stream, so no block is attributed", () => {
    const output = `${STATUS}${LOG_8}`;
    const outcome = shape({ command: "git status --short | head -3", outputText: output });
    assert.equal(outcome.reason, "shape:pipeline");
    assert.deepEqual(outcome.attribution.blocks, []);
    assert.equal(outcome.text, output);
  });

  test("a truncated capture supports no block count", () => {
    for (const overrides of [
      { completeness: "partial" as const, captureLevel: "host-received" as const },
      { completeness: "complete" as const, captureLevel: "partial" as const },
      { completeness: "unknown" as const, captureLevel: "host-received" as const },
    ]) {
      const outcome = shape({ command: "git status --short; git log --oneline -8", outputText: `${STATUS}${LOG_8}`, ...overrides });
      assert.deepEqual(outcome.attribution, { blocks: [], rawLines: 0 }, JSON.stringify(overrides));
      assert.equal(outcome.text, `${STATUS}${LOG_8}`);
    }
  });

  test("an opaque script is not opened up for attribution", () => {
    const output = `${FAILING}`;
    const outcome = shape({ command: "npx vitest run > out.log 2>&1; tail -80 out.log", outputText: output, exitCode: 1 });
    assert.equal(outcome.reason, "shape:opaque");
    assert.deepEqual(outcome.attribution, { blocks: [], rawLines: 0 });
    assert.equal(outcome.text, output);
  });
});
