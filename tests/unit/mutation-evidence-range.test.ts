import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

import { createDeliveredFunctions } from "../../lib/context/delivered-functions.ts";
import { createEvidenceRegistry } from "../../lib/context/evidence/registry.ts";
import { mintVerifiedMutationEvidence } from "../../lib/pi/hooks/mutation-result.ts";

// S43 / F03: a mid-line substring replacement must not mint verified whole-line
// evidence naming a range the edit never touched.

const roots: string[] = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixture(finalText: string) {
  const root = mkdtempSync(join(tmpdir(), "pi-mutation-range-"));
  roots.push(root);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "a.ts"), finalText, "utf8");
  const evidence = createEvidenceRegistry();
  const delivered = createDeliveredFunctions();
  const ctx = {
    cwd: root,
    sessionManager: { getSessionId: () => "s-f03", getLeafId: () => "leaf-f03" },
  };
  const candidates = () =>
    evidence.candidates({ workspace: root, path: "src/a.ts", sessionId: "s-f03", branchId: "leaf-f03" });
  return { root, evidence, delivered, ctx, candidates };
}

function editEvent(oldText: string, newText: string, toolCallId = "edit-f03") {
  return {
    type: "tool_result",
    toolName: "edit",
    toolCallId,
    input: { path: "src/a.ts", edits: [{ oldText, newText }] },
    isError: false,
    details: { path: "src/a.ts", changed: true },
  };
}

describe("mintVerifiedMutationEvidence whole-line alignment (F03/S43)", () => {
  test("(a) a mid-line single-token replacement mints nothing", async () => {
    const f = fixture("const value = 2;\nconst other = 10;\n");
    const minted = await mintVerifiedMutationEvidence(editEvent("const value = 1;", "2"), f.ctx, {
      evidence: f.evidence,
      delivered: f.delivered,
      contextReuse: () => true,
    });
    assert.equal(minted, false, "partial-line replacement must not mint verified-range evidence");
    assert.equal(f.candidates().length, 0);
    assert.equal(f.delivered.lookup(f.root, "src/a.ts").length, 0);
  });

  test("(b) a whole-line replacement mints the correct range, complete", async () => {
    const f = fixture("const a = 1;\nconst b = 3;\nconst c = 4;\n");
    const minted = await mintVerifiedMutationEvidence(editEvent("const b = 2;", "const b = 3;"), f.ctx, {
      evidence: f.evidence,
      delivered: f.delivered,
      contextReuse: () => true,
    });
    assert.equal(minted, true);
    const entries = f.candidates();
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.startLine, 2);
    assert.equal(entries[0]?.endLine, 2);
    assert.equal(entries[0]?.complete, true);
    assert.equal(entries[0]?.observedInTranscript, true);
    assert.equal(entries[0]?.freshnessClass, "verified-range");
  });

  test("(c) newText at offset 0 is line 1", async () => {
    const f = fixture("const b = 3;\nconst a = 1;\n");
    const minted = await mintVerifiedMutationEvidence(editEvent("const b = 2;", "const b = 3;"), f.ctx, {
      evidence: f.evidence,
      delivered: f.delivered,
      contextReuse: () => true,
    });
    assert.equal(minted, true);
    const entries = f.candidates();
    assert.equal(entries[0]?.startLine, 1);
    assert.equal(entries[0]?.endLine, 1);
  });

  test("(d) a multi-line whole-line replacement spans the right range", async () => {
    const f = fixture("const a = 1;\nconst b = 3;\nconst c = 4;\nconst d = 5;\n");
    const minted = await mintVerifiedMutationEvidence(
      editEvent("const b = 2;\nconst c = 9;", "const b = 3;\nconst c = 4;"),
      f.ctx,
      { evidence: f.evidence, delivered: f.delivered, contextReuse: () => true },
    );
    assert.equal(minted, true);
    const entries = f.candidates();
    assert.equal(entries[0]?.startLine, 2);
    assert.equal(entries[0]?.endLine, 3);
    assert.equal(entries[0]?.complete, true);
  });

  test("(e) a write still mints lines 1..N", async () => {
    const content = "const a = 1;\nconst b = 2;\nconst c = 3;\n";
    const f = fixture(content);
    const event = {
      type: "tool_result",
      toolName: "write",
      toolCallId: "write-f03",
      input: { path: "src/a.ts", content },
      isError: false,
      details: { path: "src/a.ts", changed: true },
    };
    const minted = await mintVerifiedMutationEvidence(event, f.ctx, {
      evidence: f.evidence,
      delivered: f.delivered,
      contextReuse: () => true,
    });
    assert.equal(minted, true);
    const entries = f.candidates();
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.startLine, 1);
    assert.equal(entries[0]?.endLine, 3);
    assert.equal(entries[0]?.complete, true);
  });

  test("(f) a CRLF file mints nothing", async () => {
    const f = fixture("const a = 1;\r\nconst b = 3;\r\n");
    const minted = await mintVerifiedMutationEvidence(editEvent("const b = 2;", "const b = 3;"), f.ctx, {
      evidence: f.evidence,
      delivered: f.delivered,
      contextReuse: () => true,
    });
    assert.equal(minted, false, "CRLF: fail open to a full read instead of guessing line positions");
    assert.equal(f.candidates().length, 0);
  });
});
