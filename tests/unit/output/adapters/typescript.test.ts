import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseTypeScriptDiagnostics } from "../../../../lib/output/adapters/typescript.ts";
import type { NormalizedTypeScriptDiagnostics } from "../../../../lib/output/adapters/records.ts";
import { adapterFixture } from "../support.ts";

const ERRORS = adapterFixture("typescript/errors.txt");
const PROJECT_WIDE = adapterFixture("typescript/project-wide.txt");
const CLEAN = adapterFixture("typescript/clean.txt");

const TSC = { words: ["npx", "tsc", "-p", "."] };

function parsed(text: string, exitCode?: number): NormalizedTypeScriptDiagnostics {
  const outcome = parseTypeScriptDiagnostics({
    outputText: text,
    hint: TSC,
    ...(exitCode === undefined ? {} : { exitCode }),
  });
  assert.equal(outcome.kind, "parsed", `expected a parsed outcome, got ${JSON.stringify(outcome).slice(0, 300)}`);
  if (outcome.kind !== "parsed") {
    throw new Error("unreachable");
  }
  return outcome.record;
}

function rejected(text: string, exitCode?: number): string {
  const outcome = parseTypeScriptDiagnostics({
    outputText: text,
    hint: TSC,
    ...(exitCode === undefined ? {} : { exitCode }),
  });
  assert.equal(outcome.kind, "not-recognized", `expected not-recognized, got ${JSON.stringify(outcome).slice(0, 300)}`);
  return outcome.kind === "not-recognized" ? outcome.reason : "";
}

describe("parseTypeScriptDiagnostics on captured tsc output", () => {
  test("every error keeps its path, line, column, code and exact message", () => {
    const record = parsed(ERRORS, 1);
    assert.equal(record.errors, 3);
    assert.deepEqual(record.diagnostics, [
      {
        id: "a.ts(2,3) TS2322",
        code: "TS2322",
        path: "a.ts",
        line: 2,
        column: 3,
        message: "Type 'string' is not assignable to type 'number'.",
      },
      {
        id: "a.ts(4,7) TS2322",
        code: "TS2322",
        path: "a.ts",
        line: 4,
        column: 7,
        message: "Type 'string' is not assignable to type 'number'.",
      },
      {
        id: "b.ts(1,14) TS2322",
        code: "TS2322",
        path: "b.ts",
        line: 1,
        column: 14,
        message: "Type 'number' is not assignable to type 'boolean'.",
      },
    ]);
  });

  test("a project-wide diagnostic without a location keeps its indented continuation lines", () => {
    const record = parsed(PROJECT_WIDE, 1);
    assert.equal(record.errors, 1);
    assert.deepEqual(record.diagnostics, [
      {
        id: "TS2688",
        code: "TS2688",
        message:
          "Cannot find type definition file for 'nonexistent-types'.\n" +
          "  The file is in the program because:\n" +
          "    Entry point of type library 'nonexistent-types' specified in compilerOptions",
      },
    ]);
    assert.equal(record.diagnostics[0]?.path, undefined);
  });

  test("a clean compile with a successful exit status is an honest zero", () => {
    assert.equal(CLEAN, "");
    assert.deepEqual(parsed(CLEAN, 0), { kind: "typescript", diagnostics: [], errors: 0 });
  });

  test("an empty capture without a successful exit status proves nothing", () => {
    assert.match(rejected(CLEAN), /no successful exit status/);
    assert.match(rejected(CLEAN, 1), /no successful exit status/);
  });

  test("CRLF output parses to the same record", () => {
    assert.deepEqual(parsed(ERRORS.replaceAll("\n", "\r\n"), 1), parsed(ERRORS, 1));
  });
});

describe("parseTypeScriptDiagnostics fallbacks", () => {
  test("a summary or watch line this grammar does not own is not recognized", () => {
    assert.match(rejected(`${ERRORS}Found 3 errors in 2 files.\n`, 1), /not a TypeScript diagnostic/);
    assert.match(rejected(`${ERRORS}Found 0 errors. Watching for file changes.\n`, 1), /not a TypeScript diagnostic/);
  });

  test("a non-error severity is not this format", () => {
    rejected("a.ts(2,3): warning TS2322: something\n", 1);
  });

  test("a location that is not a position is not recognized", () => {
    rejected("a.ts(0,3): error TS2322: something\n", 1);
    rejected("a.ts(2,0): error TS2322: something\n", 1);
  });

  test("unrelated text and ANSI output are not recognized", () => {
    rejected("some output\nthat is not a compiler report\n", 1);
    rejected(`\u001b[31m${ERRORS}\u001b[0m`, 1);
  });

  test("a blank line between diagnostics is not this format", () => {
    rejected("a.ts(1,1): error TS1005: ';' expected.\n\na.ts(2,1): error TS1005: ';' expected.\n", 1);
  });

  test("an indented line before any diagnostic is not recognized", () => {
    rejected("    The file is in the program because:\n", 1);
  });
});
