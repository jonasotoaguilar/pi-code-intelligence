import assert from "node:assert/strict";
import { describe, test } from "node:test";
import Value from "typebox/value";

import {
  TEST_EVIDENCE_NOTE,
  TEST_EVIDENCE_REF_PATTERN,
  TEST_EVIDENCE_TOOL_DESCRIPTION,
  TEST_EVIDENCE_TOOL_NAME,
  TestEvidenceInputSchema,
  TestEvidenceResultSchema,
  parseTestEvidenceRef,
  testEvidenceRef,
} from "../../../contracts/tools.ts";

describe("test_evidence contract", () => {
  test("detail refs are deterministic per run id and reject malformed values", () => {
    assert.equal(TEST_EVIDENCE_TOOL_NAME, "test_evidence");
    assert.match(TEST_EVIDENCE_TOOL_DESCRIPTION, /test/i);
    assert.equal(testEvidenceRef(1), "AT-1");
    assert.equal(testEvidenceRef(428), "AT-428");
    assert.equal(testEvidenceRef(428), testEvidenceRef(428), "same run id, same ref");
    assert.match(testEvidenceRef(42), new RegExp(TEST_EVIDENCE_REF_PATTERN));
    assert.equal(parseTestEvidenceRef("AT-42"), 42);
    for (const invalid of ["", "AT-0", "AT-01", "AT-", "Rabc123-001", "AT-1x", "AT-99999999999"]) {
      assert.equal(parseTestEvidenceRef(invalid), undefined, invalid);
    }
  });

  test("input and output schemas validate a found page and failure states", () => {
    assert.equal(Value.Check(TestEvidenceInputSchema, { ref: "AT-1" }), true);
    assert.equal(Value.Check(TestEvidenceInputSchema, { ref: "AT-1", offset: 2, limit: 10 }), true);
    assert.equal(Value.Check(TestEvidenceInputSchema, { ref: "AT-1", extra: true }), false);

    const found = {
      status: "found",
      ref: "AT-1",
      runId: 1,
      record: {
        ref: "AT-1",
        runId: 1,
        command: "node --test",
        runner: "node-test",
        adapterVersion: "1.0.0",
        complete: false,
        filtered: true,
        recordedAt: 1_700_000_000_000,
        truncated: false,
      },
      page: {
        offset: 1,
        limit: 200,
        returned: 1,
        totalLines: 1,
        totalBytes: 2,
        omittedLines: 0,
        omittedBytes: 0,
      },
      lines: [{ number: 1, text: "ok" }],
      note: TEST_EVIDENCE_NOTE,
    };
    assert.equal(Value.Check(TestEvidenceResultSchema, found), true);
    assert.equal(
      Value.Check(TestEvidenceResultSchema, {
        status: "not-found",
        ref: "AT-999",
        message: "no detail",
        note: TEST_EVIDENCE_NOTE,
      }),
      true,
    );
  });
});
