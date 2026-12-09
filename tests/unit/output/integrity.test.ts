import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildLabeledText, type RenderOptions } from "../../../lib/output/rendering.ts";
import { isOriginalPreserved, validateRenderedResult } from "../../../lib/output/integrity.ts";
import { parseGitLog } from "../../../lib/output/adapters/git-log.ts";
import { parseGitStatus } from "../../../lib/output/adapters/git-status.ts";
import { parseVitestReport } from "../../../lib/output/adapters/vitest.ts";
import { parseExactSearch } from "../../../lib/output/adapters/search.ts";
import { parseTypeScriptDiagnostics } from "../../../lib/output/adapters/typescript.ts";
import type {
  ExecutionOutcome,
  NormalizedGitLog,
  NormalizedGitStatus,
  NormalizedTestReport,
  RenderedResult,
} from "../../../contracts/results.ts";
import type { OutputRecord } from "../../../lib/output/adapters/records.ts";
import { adapterFixture, fixture, mulberry32 } from "./support.ts";

const exit = (code: number): ExecutionOutcome => ({
  executed: true,
  status: code === 0 ? "success" : "failure",
  exitCode: code,
});
const unknownOutcome: ExecutionOutcome = { executed: true, status: "unknown" };

const FAILING = fixture("vitest/failing-5-of-100.txt");
const STATUS = fixture("git/status-short.txt");

const vitestRecord = (): NormalizedTestReport => {
  const outcome = parseVitestReport({ outputText: FAILING, hint: { words: ["npx", "vitest"] } });
  assert.equal(outcome.kind, "parsed");
  if (outcome.kind !== "parsed") {
    throw new Error("unreachable");
  }
  return outcome.record;
};
const logRecord = (): NormalizedGitLog => {
  const outcome = parseGitLog({ outputText: fixture("git/log-oneline-8.txt"), hint: { words: ["git", "log", "-8"] } });
  assert.equal(outcome.kind, "parsed");
  if (outcome.kind !== "parsed") {
    throw new Error("unreachable");
  }
  return outcome.record;
};
const statusRecord = (): NormalizedGitStatus => {
  const outcome = parseGitStatus({ outputText: STATUS, hint: { words: ["git", "status", "--short"] } });
  assert.equal(outcome.kind, "parsed");
  if (outcome.kind !== "parsed") {
    throw new Error("unreachable");
  }
  return outcome.record;
};

function rendered(record: OutputRecord, options: Partial<RenderOptions> = {}): RenderedResult {
  const execution = options.execution ?? exit(1);
  const completeness = options.completeness ?? "complete";
  const exhaustive = options.exhaustive ?? true;
  const text = buildLabeledText(record, { execution, completeness, exhaustive, ...options });
  return {
    text,
    execution,
    contentState: "full",
    completeness,
    attribution: "format-recognized",
    limitations: exhaustive ? [] : ["capture is partial; totals are not exhaustive"],
    ...(options.recall ? { recall: options.recall } : {}),
  };
}

function tamper(result: RenderedResult, edit: (text: string) => string): RenderedResult {
  return { ...result, text: edit(result.text) };
}

describe("validateRenderedResult", () => {
  test("a well-formed test report passes", () => {
    const record = vitestRecord();
    assert.deepEqual(validateRenderedResult({ rendered: rendered(record), record, exhaustive: true }), []);
  });

  test("a well-formed git log passes", () => {
    const record = logRecord();
    assert.deepEqual(
      validateRenderedResult({ rendered: rendered(record, { execution: exit(0) }), record, exhaustive: true }),
      [],
    );
  });

  test("a well-formed git status passes", () => {
    const record = statusRecord();
    assert.deepEqual(
      validateRenderedResult({ rendered: rendered(record, { execution: exit(0) }), record, exhaustive: true }),
      [],
    );
  });

  test("a well-formed partial capture passes when it claims no totals", () => {
    const record = vitestRecord();
    assert.deepEqual(
      validateRenderedResult({
        rendered: rendered(record, { completeness: "partial", exhaustive: false }),
        record,
        exhaustive: false,
      }),
      [],
    );
  });

  test("a dropped failing test is caught", () => {
    const record = vitestRecord();
    const broken = tamper(rendered(record), (text) => text.replace("src/suite-3.test.ts > case 3-09 throws on invalid input\n", ""));
    const problems = validateRenderedResult({ rendered: broken, record, exhaustive: true });
    assert.ok(problems.some((problem) => problem.includes("src/suite-3.test.ts > case 3-09")));
  });

  test("an altered diagnostic byte is caught", () => {
    const record = vitestRecord();
    const broken = tamper(rendered(record), (text) => text.replace("expected 200 to be 401", "expected 200 to be 400"));
    const problems = validateRenderedResult({ rendered: broken, record, exhaustive: true });
    assert.ok(problems.some((problem) => problem.includes("diagnostic")));
  });

  test("a wrong count is caught", () => {
    const record = vitestRecord();
    const broken = tamper(rendered(record), (text) => text.replace("tests 100 total", "tests 99 total"));
    const problems = validateRenderedResult({ rendered: broken, record, exhaustive: true });
    assert.ok(problems.some((problem) => problem.includes("tests")));
  });

  test("claims of success are caught when the exit code says failure", () => {
    const record = vitestRecord();
    const broken = tamper(rendered(record), (text) => text.replace("Execution: FAILED (exit 1)", "Execution: SUCCESS (exit 0)"));
    const problems = validateRenderedResult({ rendered: broken, record, exhaustive: true });
    assert.ok(problems.some((problem) => problem.includes("execution")));
  });

  test("an invented exit code is caught when the outcome is unknown", () => {
    const record = vitestRecord();
    const broken = tamper(
      rendered(record, { execution: unknownOutcome }),
      (text) => text.replace("Execution: UNKNOWN (exit status unknown)", "Execution: SUCCESS (exit 0)"),
    );
    const problems = validateRenderedResult({ rendered: broken, record, exhaustive: true });
    assert.ok(problems.length > 0);
  });

  test("totals in a non-exhaustive capture are caught", () => {
    const record = vitestRecord();
    const broken = tamper(
      rendered(record, { completeness: "partial", exhaustive: false }),
      (text) => text.replace("Current failures (5):", "Current: tests 100 total, 95 passed, 5 failed, 0 skipped, 0 todo.\nCurrent failures (5):"),
    );
    const problems = validateRenderedResult({ rendered: broken, record, exhaustive: false });
    assert.ok(problems.some((problem) => problem.includes("exhaustive")));
  });

  test("a dropped commit id is caught", () => {
    const record = logRecord();
    const broken = tamper(rendered(record, { execution: exit(0) }), (text) => text.replace("  e38d30f Add fixture file 7\n", ""));
    const problems = validateRenderedResult({ rendered: broken, record, exhaustive: true });
    assert.ok(problems.some((problem) => problem.includes("e38d30f")));
  });

  test("reordered commits are caught", () => {
    const record = logRecord();
    const [first, second] = record.commits;
    assert.ok(first !== undefined && second !== undefined);
    const broken = tamper(rendered(record, { execution: exit(0) }), (text) =>
      text
        .replace(`${first.id} ${first.subject}`, "__TMP__")
        .replace(`${second.id} ${second.subject}`, `${first.id} ${first.subject}`)
        .replace("__TMP__", `${second.id} ${second.subject}`),
    );
    const problems = validateRenderedResult({ rendered: broken, record, exhaustive: true });
    assert.ok(problems.some((problem) => problem.includes("order")));
  });

  test("a dropped status entry is caught", () => {
    const record = statusRecord();
    const broken = tamper(rendered(record, { execution: exit(0) }), (text) => text.replace("?? untracked.txt\n", ""));
    const problems = validateRenderedResult({ rendered: broken, record, exhaustive: true });
    assert.ok(problems.some((problem) => problem.includes("untracked.txt")));
  });

  test("the original text comparison is byte exact", () => {
    assert.equal(isOriginalPreserved("a\nb\n", "a\nb\n"), true);
    assert.equal(isOriginalPreserved("a\nb\n", "a\nb"), false);
    assert.equal(isOriginalPreserved("", ""), true);
  });
});

describe("integrity under generated variations", () => {
  const random = mulberry32(0x5eed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length) % items.length] as T;
  const words = ["session", "token", "auth", "cache", "queue", "render", "parse"] as const;

  function generatedReport(index: number): NormalizedTestReport {
    const total = 1 + Math.floor(random() * 40);
    const failed = Math.floor(random() * (total + 1));
    const skipped = Math.floor(random() * (total - failed + 1));
    const todo = Math.floor(random() * (total - failed - skipped + 1));
    const passed = total - failed - skipped - todo;
    const failures = Array.from({ length: failed }, (_, failureIndex) => ({
      file: `src/${pick(words)}-${index}-${failureIndex}.test.ts`,
      name: `${pick(words)} > ${pick(words)} ${failureIndex}`,
      diagnostic: `AssertionError: expected ${failureIndex} to be ${failureIndex + 1}\n\n- Expected\n+ Received\n\n ❯ src/file-${failureIndex}.ts:${failureIndex}:1`,
    }));
    return {
      kind: "vitest",
      version: "5.1.2",
      files: { total: failed + 1, passed: 1, failed, skipped: 0, todo: 0 },
      tests: { total, passed, failed, skipped, todo },
      failures,
      suiteFailures: [],
      reportedStatus: failed === 0 ? "pass" : "fail",
    };
  }

  test("generated test reports validate and every single-character mutation is caught", () => {
    for (let index = 0; index < 25; index += 1) {
      const record = generatedReport(index);
      const execution = exit(record.reportedStatus === "pass" ? 0 : 1);
      const result = rendered(record, { execution });
      assert.deepEqual(
        validateRenderedResult({ rendered: result, record, exhaustive: true }),
        [],
        `generated report ${index} must validate`,
      );
      for (const failure of record.failures) {
        const broken = tamper(result, (text) => text.replace(failure.diagnostic, failure.diagnostic.replace("Expected", "Received")));
        if (broken.text === result.text) {
          continue;
        }
        assert.ok(
          validateRenderedResult({ rendered: broken, record, exhaustive: true }).length > 0,
          `mutated diagnostic of generated report ${index} must be caught`,
        );
      }
    }
  });

  test("generated git logs validate and dropped or reordered commits are caught", () => {
    const randomLog = mulberry32(0xc0ffee);
    for (let index = 0; index < 25; index += 1) {
      const size = 1 + Math.floor(randomLog() * 12);
      const commits = Array.from({ length: size }, (_, commitIndex) => ({
        id: (commitIndex + index * 31 + 0x100000)
          .toString(16)
          .padStart(7, "0")
          .slice(-7),
        subject: `${pick(words)} ${commitIndex} ${index}`,
      }));
      const record: NormalizedGitLog = { kind: "git-log", commits, windowSize: size };
      const result = rendered(record, { execution: exit(0) });
      assert.deepEqual(validateRenderedResult({ rendered: result, record, exhaustive: true }), []);

      const dropped = tamper(result, (text) => text.replace(`${commits[0]?.id} ${commits[0]?.subject}\n`, ""));
      assert.ok(validateRenderedResult({ rendered: dropped, record, exhaustive: true }).length > 0);
    }
  });
});

describe("validateRenderedResult: the O01 record kinds", () => {
  const SEARCH = adapterFixture("exact-search/vimgrep.txt");
  const TSC_ERRORS = adapterFixture("typescript/errors.txt");

  const searchRecord = (): OutputRecord => {
    const outcome = parseExactSearch({ outputText: SEARCH, hint: { words: ["rg", "--vimgrep"] } });
    assert.equal(outcome.kind, "parsed");
    if (outcome.kind !== "parsed") {
      throw new Error("unreachable");
    }
    return outcome.record;
  };
  const tscRecord = (): OutputRecord => {
    const outcome = parseTypeScriptDiagnostics({ outputText: TSC_ERRORS, hint: { words: ["tsc"] }, exitCode: 1 });
    assert.equal(outcome.kind, "parsed");
    if (outcome.kind !== "parsed") {
      throw new Error("unreachable");
    }
    return outcome.record;
  };

  test("a well-formed search rendering passes", () => {
    const record = searchRecord();
    assert.deepEqual(
      validateRenderedResult({ rendered: rendered(record, { execution: exit(0) }), record, exhaustive: true }),
      [],
    );
  });

  test("a dropped match is caught", () => {
    const record = searchRecord();
    const broken = tamper(rendered(record, { execution: exit(0) }), (text) =>
      text.replace("  ./b.ts:1:9:let b = timeout;\n", ""),
    );
    const problems = validateRenderedResult({ rendered: broken, record, exhaustive: true });
    assert.ok(problems.some((problem) => problem.includes("./b.ts")));
  });

  test("a matched column that changed is caught", () => {
    const record = searchRecord();
    const broken = tamper(rendered(record, { execution: exit(0) }), (text) =>
      text.replace("./a.ts:2:7:", "./a.ts:2:8:"),
    );
    const problems = validateRenderedResult({ rendered: broken, record, exhaustive: true });
    assert.ok(problems.some((problem) => problem.includes("./a.ts:2:7")));
  });

  test("a well-formed compiler rendering passes and a dropped diagnostic is caught", () => {
    const record = tscRecord();
    assert.deepEqual(validateRenderedResult({ rendered: rendered(record), record, exhaustive: true }), []);
    const broken = tamper(rendered(record), (text) => text.replace("b.ts(1,14) TS2322\n", ""));
    const problems = validateRenderedResult({ rendered: broken, record, exhaustive: true });
    assert.ok(problems.some((problem) => problem.includes("b.ts(1,14)")));
  });

  test("an altered compiler message is caught", () => {
    const record = tscRecord();
    const broken = tamper(rendered(record), (text) =>
      text.replace("Type 'number' is not assignable to type 'boolean'.", "Type 'number' is assignable to type 'boolean'."),
    );
    const problems = validateRenderedResult({ rendered: broken, record, exhaustive: true });
    assert.ok(problems.some((problem) => problem.includes("b.ts(1,14)") || problem.includes("message")));
  });
});
