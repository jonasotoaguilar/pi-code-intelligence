import assert from "node:assert/strict";
import { describe, test } from "node:test";
import Value from "typebox/value";
import {
  CandidateOperationSchema,
  ShellObservationSchema,
  ScriptShapeSchema,
  type ShellObservation,
} from "../../../contracts/shell.ts";
import {
  AttributionSchema,
  CompletenessSchema,
  ExecutionOutcomeSchema,
  NormalizedRecordSchema,
  RenderedResultSchema,
} from "../../../contracts/results.ts";
import { classifyScript } from "../../../lib/shell/classification.ts";

const goodObservation: ShellObservation = {
  scriptId: "S1",
  shape: "simple",
  shellDialect: "bash",
  initialCwd: "/workspace",
  candidateOperations: [{ startByte: 0, endByte: 18, kind: "command", commandWord: "git" }],
  outcome: { executed: true, status: "failure", exitCode: 1 },
  capture: "complete",
  observedBlocks: [
    {
      startByte: 0,
      endByte: 120,
      kind: "git-status",
      attribution: "format-recognized",
      reportedStatus: "fail",
      completeness: "complete",
    },
  ],
};

describe("shell observation contract", () => {
  test("a representative observation validates", () => {
    assert.equal(Value.Check(ShellObservationSchema, goodObservation), true);
  });

  test("an interrupted call has no exit code and no invented child exit code", () => {
    const interrupted: ShellObservation = {
      ...goodObservation,
      outcome: { executed: true, status: "timeout" },
      capture: "partial",
      observedBlocks: [
        { startByte: 0, endByte: 10, kind: "output", attribution: "ambiguous", completeness: "partial" },
      ],
    };
    assert.equal(Value.Check(ShellObservationSchema, interrupted), true);
    assert.equal(Value.Check(ExecutionOutcomeSchema, interrupted.outcome), true);
  });

  test("unknown shapes and attributions are rejected", () => {
    assert.equal(Value.Check(ScriptShapeSchema, "compound"), false);
    assert.equal(Value.Check(AttributionSchema, "verified-subprocess"), false);
    assert.equal(Value.Check(ScriptShapeSchema, "mixed"), true);
    assert.equal(Value.Check(AttributionSchema, "host-verified"), true);
    assert.equal(Value.Check(CompletenessSchema, "complete"), true);
  });

  test("negative or non-integer byte offsets are rejected", () => {
    assert.equal(
      Value.Check(CandidateOperationSchema, { startByte: -1, endByte: 4, kind: "command" }),
      false,
    );
    assert.equal(
      Value.Check(CandidateOperationSchema, { startByte: 0.5, endByte: 4, kind: "command" }),
      false,
    );
  });

  test("every classified shape and candidate span fits the contract", () => {
    for (const command of ["git log --oneline -8", "rg x | head -2", "a; b", "a; b | c", "echo $HOME"]) {
      const classification = classifyScript(command);
      assert.equal(Value.Check(ScriptShapeSchema, classification.shape), true);
      for (const operation of classification.candidateOperations) {
        assert.equal(Value.Check(CandidateOperationSchema, operation), true);
        assert.ok(operation.endByte <= classification.byteLength);
      }
    }
  });
});

describe("result contract", () => {
  test("normalized record and rendered result schemas accept representative values", () => {
    assert.equal(
      Value.Check(NormalizedRecordSchema, {
        kind: "git-log",
        commits: [{ id: "4b8e23c", subject: "Add fixture file 3" }],
        windowSize: 8,
      }),
      true,
    );
    assert.equal(
      Value.Check(RenderedResultSchema, {
        text: "Execution: SUCCESS (exit 0)\n",
        execution: { executed: true, status: "success", exitCode: 0 },
        contentState: "full",
        completeness: "complete",
        attribution: "format-recognized",
        limitations: [],
      }),
      true,
    );
  });

  test("a normalized record with an impossible value is rejected", () => {
    assert.equal(
      Value.Check(NormalizedRecordSchema, { kind: "git-log", commits: [{ id: "XYZ", subject: "x" }] }),
      false,
    );
    assert.equal(
      Value.Check(NormalizedRecordSchema, {
        kind: "vitest",
        failures: [{ file: "a.test.ts", name: "n", diagnostic: "d" }],
        suiteFailures: [],
        reportedStatus: "maybe",
      }),
      false,
    );
  });
});
