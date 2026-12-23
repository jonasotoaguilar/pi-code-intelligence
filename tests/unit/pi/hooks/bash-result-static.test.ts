import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { processBashResult } from "../../../../lib/pi/hooks/bash-result.ts";

function bashEvent(text: string, exitCode: number) {
  return {
    type: "tool_result",
    toolName: "bash",
    toolCallId: "call-static-1",
    input: { command: "cargo clippy" },
    content: [{ type: "text", text }],
    isError: exitCode !== 0,
    structuredContent: { output: text, truncated: false, exit_code: exitCode },
  };
}

const TSC = "src/a.ts(3,5): error TS2322: Type 'string' is not assignable.\n";

describe("bash-result static-analysis arm (slice 3)", () => {
  it("gate off/absent: result is untouched and the evidence callback never fires", async () => {
    let recorded = 0;
    const deps = {
      features: () => ({ outputShaping: false, recall: false }),
      recallService: () => undefined,
      scope: () => ({ workspaceId: "ws", sessionId: "s", branchId: "b" }),
      onStaticEvidence: () => { recorded += 1; },
    } as never;
    const result = await processBashResult(bashEvent(TSC, 2), deps, new Set());
    assert.equal(result, undefined);
    assert.equal(recorded, 0);
  });

  it("gate on: records normalized static evidence and appends one honest static-mode block", async () => {
    const seen: unknown[] = [];
    const deps = {
      features: () => ({ outputShaping: false, recall: false, staticAnalysis: true }),
      recallService: () => undefined,
      scope: () => ({ workspaceId: "ws", sessionId: "s", branchId: "b" }),
      onStaticEvidence: (evidence: { mode: string; diagnostics: { diagnostics: readonly unknown[] } }) => { seen.push(evidence); },
    } as never;
    const result = await processBashResult(bashEvent(TSC, 2), deps, new Set());
    assert.equal(seen.length, 1);
    const text = (result?.content as Array<{ text: string }>)[0]?.text ?? "";
    assert.match(text, /TS2322/);
    assert.match(text, /[Ss]tatic/);
    assert.match(text, /not executed tests|not.*executed-test/i);
    assert.ok(text.startsWith("src/a.ts"), "append-only: original bytes stay first");
  });

  it("gate on with executed test capture labels it executed, not static", async () => {
    const text = "FAIL tests/test_app.py\n  boom\n";
    const deps = {
      features: () => ({ outputShaping: false, recall: false, staticAnalysis: true }),
      recallService: () => undefined,
      scope: () => ({ workspaceId: "ws", sessionId: "s", branchId: "b" }),
    } as never;
    const result = await processBashResult(bashEvent(text, 1), deps, new Set());
    const out = (result?.content as Array<{ text: string }>)[0]?.text ?? "";
    assert.match(out, /[Ee]xecuted/);
    assert.match(out, /test_app\.py/);
  });

  it("gate on with unrecognized output appends nothing (no noise, no fabricated cleanliness)", async () => {
    const deps = {
      features: () => ({ outputShaping: false, recall: false, staticAnalysis: true }),
      recallService: () => undefined,
      scope: () => ({ workspaceId: "ws", sessionId: "s", branchId: "b" }),
    } as never;
    const result = await processBashResult(bashEvent("hello world\n", 0), deps, new Set());
    assert.equal(result, undefined);
  });
});
