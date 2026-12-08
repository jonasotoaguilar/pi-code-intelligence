import assert from "node:assert/strict";
import { describe, test } from "node:test";
import Value from "typebox/value";

import {
  RECALL_ID_PATTERN,
  RECALL_NOTE,
  RECALL_STATUSES,
  RECALL_TOOL_DESCRIPTION,
  RECALL_TOOL_NAME,
  RecallInputSchema,
  RecallResultSchema,
} from "../../../../contracts/tools.ts";

describe("recall input schema", () => {
  test("the tool name and description come from the tool contract", () => {
    assert.equal(RECALL_TOOL_NAME, "recall");
    assert.match(RECALL_TOOL_DESCRIPTION, /without rerunning the command/);
    assert.match(RECALL_TOOL_DESCRIPTION, /inspect omitted details|recover a full captured result/);
  });

  test("accepts the documented inputs", () => {
    for (const input of [
      { id: "Rabc123-001" },
      { id: "Rabc123-001", query: "ERROR" },
      { id: "Rabc123-001", offset: 1, limit: 20 },
      { id: "x", query: "leading space is literal", offset: 1000000, limit: 2000 },
    ]) {
      assert.equal(Value.Check(RecallInputSchema, input), true, JSON.stringify(input));
    }
  });

  test("rejects a missing, empty or unbounded id", () => {
    for (const input of [{}, { id: "" }, { id: "x".repeat(65) }, { id: 7 }]) {
      assert.equal(Value.Check(RecallInputSchema, input), false, JSON.stringify(input));
    }
  });

  test("rejects an unbounded query, a zero offset and a fractional limit", () => {
    for (const input of [
      { id: "x", query: "" },
      { id: "x", query: "q".repeat(501) },
      { id: "x", offset: 0 },
      { id: "x", offset: 1.5 },
      { id: "x", limit: 0 },
      { id: "x", limit: 2001 },
    ]) {
      assert.equal(Value.Check(RecallInputSchema, input), false, JSON.stringify(input));
    }
  });

  test("rejects an unknown parameter instead of ignoring it", () => {
    assert.equal(Value.Check(RecallInputSchema, { id: "x", page: 2 }), false);
  });

  test("an unscoped id such as R001 is not a recall id", () => {
    assert.equal(new RegExp(RECALL_ID_PATTERN).test("R001"), false);
    assert.equal(new RegExp(RECALL_ID_PATTERN).test("Rabc123-001"), true);
  });
});

describe("recall result schema", () => {
  const record = {
    id: "Rabc123-001",
    receivedAt: "2026-12-07T10:00:00.000Z",
    command: "seq 1 2500",
    execution: { executed: true, status: "success", exitCode: 0 },
    captureLevel: "host-received",
    completeness: "complete",
  };
  const page = {
    mode: "lines",
    offset: 1,
    limit: 200,
    returned: 2,
    totalLines: 2500,
    totalBytes: 12894,
    omittedAfter: { from: 3, to: 2500 },
    omittedLines: 2498,
    omittedBytes: 12700,
  };

  test("names every state the contract requires", () => {
    assert.deepEqual([...RECALL_STATUSES].sort(), [
      "denied",
      "expired",
      "found",
      "not-found",
      "partial",
      "unavailable",
    ]);
  });

  test("accepts a bounded page of captured lines", () => {
    const value = {
      status: "found",
      record,
      page,
      lines: [
        { number: 1, text: "1" },
        { number: 2, text: "2" },
      ],
      note: RECALL_NOTE,
    };
    assert.equal(Value.Check(RecallResultSchema, value), true);
  });

  test("accepts a partial capture and a literal match list", () => {
    const value = {
      status: "partial",
      record: { ...record, completeness: "partial", captureLevel: "partial" },
      page: { ...page, mode: "matches", omittedAfter: undefined },
      matches: [{ number: 7, text: "ERROR boom", before: [], after: [{ number: 8, text: "next" }] }],
      note: RECALL_NOTE,
    };
    assert.equal(Value.Check(RecallResultSchema, value), true);
  });

  test("accepts every failure state without any captured bytes", () => {
    for (const status of ["not-found", "expired", "denied", "unavailable"]) {
      const value = { status, id: "Rabc123-001", message: `${status} here`, note: RECALL_NOTE };
      assert.equal(Value.Check(RecallResultSchema, value), true, status);
    }
  });

  test("the note never claims the workspace is unchanged", () => {
    assert.match(RECALL_NOTE, /not evidence/);
    assert.match(RECALL_NOTE, /never re-executed|nothing was re-executed/);
    assert.doesNotMatch(RECALL_NOTE, /unchanged filesystem/);
  });
});
