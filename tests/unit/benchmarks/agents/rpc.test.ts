import assert from "node:assert/strict";
import { test } from "node:test";

import { createLineFramer, parseRecord } from "../../../../benchmarks/agents/rpc.ts";

/**
 * RPC framing. The host writes strict JSONL and forbids splitting on Unicode line separators, so
 * the framer is tested on the exact boundary cases the protocol documents — without a process.
 */

function collect(): { records: string[]; push: (chunk: string) => void } {
  const records: string[] = [];
  const push = createLineFramer((record) => {
    records.push(String(record.type));
  });
  return { records, push };
}

test("assembles records split across chunks and keeps a partial tail", () => {
  const sink = collect();
  sink.push('{"type":"agent_start"}\n{"ty');
  assert.deepEqual(sink.records, ["agent_start"]);
  sink.push('pe":"turn_start"}\n');
  assert.deepEqual(sink.records, ["agent_start", "turn_start"]);
});

test("accepts CRLF framing", () => {
  const sink = collect();
  sink.push('{"type":"agent_start"}\r\n{"type":"agent_settled"}\r\n');
  assert.deepEqual(sink.records, ["agent_start", "agent_settled"]);
});

test("does not split on a Unicode line separator inside a JSON string", () => {
  const sink = collect();
  sink.push('{"type":"message_end","text":"a\u2028b"}\n');
  assert.deepEqual(sink.records, ["message_end"]);
});

test("ignores stdout lines that are not protocol records", () => {
  const sink = collect();
  sink.push('Warning: No models available.\n{"type":"agent_start"}\nnot json at all\n{\n');
  assert.deepEqual(sink.records, ["agent_start"]);
});

test("rejects JSON values that are not records", () => {
  assert.equal(parseRecord("[]"), undefined);
  assert.equal(parseRecord("42"), undefined);
  assert.equal(parseRecord('{"type": 3}'), undefined);
  assert.deepEqual(parseRecord('{"type":"turn_start"}'), { type: "turn_start" });
});

test("an empty line is not a record", () => {
  const sink = collect();
  sink.push('\n\n{"type":"agent_start"}\n');
  assert.deepEqual(sink.records, ["agent_start"]);
});
