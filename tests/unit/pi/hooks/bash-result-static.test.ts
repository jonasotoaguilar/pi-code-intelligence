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

  it("native truncated:true (structuredContent or details) reaches the producer: partial counts, named limit, never clean", async () => {
    const seen: Array<{ status: string; diagnostics: { truncated?: boolean; limits: readonly string[] } }> = [];
    const deps = {
      features: () => ({ outputShaping: false, recall: false, staticAnalysis: true }),
      recallService: () => undefined,
      scope: () => ({ workspaceId: "ws", sessionId: "s", branchId: "b" }),
      onStaticEvidence: (evidence: { status: string; diagnostics: { truncated?: boolean; limits: readonly string[] } }) => { seen.push(evidence); },
    } as never;
    const truncatedEvent = {
      ...bashEvent(TSC, 2),
      toolCallId: "call-static-trunc-1",
      structuredContent: { output: TSC, truncated: true, exit_code: 2 },
    };
    const result = await processBashResult(truncatedEvent, deps, new Set());
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.status, "partial", "a truncated capture is never a clean complete result");
    assert.equal(seen[0]?.diagnostics.truncated, true);
    assert.ok(seen[0]?.diagnostics.limits.some((l) => l.includes("truncated")), seen[0]?.diagnostics.limits.join(","));
    const text = (result?.content as Array<{ text: string }>)[0]?.text ?? "";
    assert.match(text, /partial[^\n]*truncated|truncated[^\n]*partial/i, text);
    assert.match(text, /counts incomplete/i, text);
    // The details.truncation flag alone (display-side truncation) also marks the capture partial.
    const detailsEvent = {
      ...bashEvent(TSC, 2),
      toolCallId: "call-static-trunc-2",
      structuredContent: { output: TSC, truncated: false, exit_code: 2 },
      details: { truncation: { truncated: true, totalLines: 10, totalBytes: 100, outputLines: 9, outputBytes: 90 } },
    };
    const seen2: Array<{ status: string }> = [];
    const deps2 = {
      features: () => ({ outputShaping: false, recall: false, staticAnalysis: true }),
      recallService: () => undefined,
      scope: () => ({ workspaceId: "ws", sessionId: "s", branchId: "b" }),
      onStaticEvidence: (evidence: { status: string }) => { seen2.push(evidence); },
    } as never;
    const result2 = await processBashResult(detailsEvent, deps2, new Set());
    assert.equal(seen2[0]?.status, "partial");
    const text2 = (result2?.content as Array<{ text: string }>)[0]?.text ?? "";
    assert.match(text2, /counts incomplete/i, text2);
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
