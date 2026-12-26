import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";

import type { Evidence } from "../../../../contracts/evidence.ts";
import {
  createDeliveredFunctions,
  fingerprintDeliveredLines,
} from "../../../../lib/context/delivered-functions.ts";
import { createEvidenceRegistry } from "../../../../lib/context/evidence/registry.ts";
import { splitDeliveredLines } from "../../../../lib/context/delivered-functions.ts";
import { createReadReplacementTool } from "../../../../lib/pi/tools/read.ts";
import { createSearchTool, type SearchToolDeps } from "../../../../lib/pi/tools/search.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";
import {
  createFixture,
  evidenceResult,
  fakeStructural,
  fakeTextual,
  refTo,
  SESSION_SOURCE,
  sha256,
  type Fixture,
} from "../../intelligence/support.ts";

/**
 * S9–S10: lines `search` already showed in full count as read. A later plain `read` of the same
 * file replaces a whole delivered block (never a cut inside a partially-seen or partially-windowed
 * block) with one marker when the bytes at that range are unchanged, and otherwise returns the
 * host's bytes untouched.
 */

interface Registered {
  execute: (
    id: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}

function toolContext(root: string, extra: Record<string, unknown> = {}): unknown {
  return {
    cwd: root,
    sessionManager: { getSessionId: () => "session-reuse", getLeafId: () => "leaf-reuse" },
    ...extra,
  };
}

function textOf(outcome: Record<string, unknown>): string {
  const content = outcome["content"] as Array<{ text?: unknown }> | undefined;
  return (content ?? []).map((block) => (typeof block.text === "string" ? block.text : "")).join("");
}

function workspaceOf(root: string): WorkspaceResolution {
  return { status: "resolved", workspace: { id: sha256(`workspace:${root}`), root } };
}

const REFRESH_LINE = "  return { ...state, expiresAt: Date.now() + 60_000 };";

/** The definition of `refreshSession` at src/session.ts:10-12 of the shared fixture. */
async function refreshDefinition(fixture: Fixture): Promise<Evidence> {
  return {
    id: "codegraph:src/session.ts:refreshSession",
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(sha256(`workspace:${fixture.root}`), await fixture.hash("src/session.ts"), "src/session.ts", 10, 12, "refreshSession")],
    name: "refreshSession",
    symbolKind: "function",
  };
}

async function searchTool(
  fixture: Fixture,
  delivered: ReturnType<typeof createDeliveredFunctions>,
  fixed?: readonly Evidence[],
): Promise<ReturnType<typeof createSearchTool>> {
  const definition = await refreshDefinition(fixture);
  const structural = fakeStructural({
    search: (query) => evidenceResult(fixed ?? (query.term === "refreshSession" ? [definition] : [])),
  });
  const deps: SearchToolDeps = {
    providers: () => ({ structural, textual: fakeTextual(() => evidenceResult([])) }),
    resolveWorkspace: async (cwd: string) => workspaceOf(cwd),
    allowedTools: () => ["read", "search"],
    defaults: () => ({ role: "worker", modelProfile: "universal" }),
    now: () => 0,
    delivered,
  };
  return createSearchTool(deps);
}

function gatedReadTool(
  delivered: ReturnType<typeof createDeliveredFunctions>,
  evidence: ReturnType<typeof createEvidenceRegistry>,
  gateOn: boolean,
): Registered {
  return createReadReplacementTool({
    resolveWorkspace: async (cwd: string) => workspaceOf(cwd),
    delivered,
    evidence,
    contextReuse: () => gateOn,
  }) as unknown as Registered;
}

function readTool(delivered: ReturnType<typeof createDeliveredFunctions>): Registered {
  return createReadReplacementTool({
    resolveWorkspace: async (cwd: string) => workspaceOf(cwd),
    delivered,
  }) as unknown as Registered;
}

async function runSearch(fixture: Fixture, delivered: ReturnType<typeof createDeliveredFunctions>): Promise<string> {
  const tool = (await searchTool(fixture, delivered)) as unknown as Registered;
  const outcome = await tool.execute("call-search", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
  return textOf(outcome);
}

async function inFixture<T>(run: (fixture: Fixture) => Promise<T>): Promise<T> {
  const fixture = await createFixture();
  try {
    return await run(fixture);
  } finally {
    await fixture.cleanup();
  }
}

describe("the delivered-block registry", () => {
  test("records, looks up by workspace+path, and clears per scope", () => {
    const delivered = createDeliveredFunctions();
    const fingerprint = fingerprintDeliveredLines(["a", "b"]);
    delivered.record("/ws", "src/a.ts", { startLine: 1, endLine: 2, symbol: "a", fingerprint });
    delivered.record("/other", "src/a.ts", { startLine: 1, endLine: 2, fingerprint });
    assert.deepEqual(delivered.lookup("/ws", "src/a.ts"), [{ startLine: 1, endLine: 2, symbol: "a", fingerprint }]);
    assert.deepEqual(delivered.lookup("/ws", "src/missing.ts"), []);
    delivered.record("/ws", "src/a.ts", { startLine: 1, endLine: 2, fingerprint: "newer" });
    assert.equal(delivered.lookup("/ws", "src/a.ts").length, 1, "same range replaced, not duplicated");
    assert.equal(delivered.lookup("/ws", "src/a.ts")[0]?.fingerprint, "newer");
    delivered.clear("/ws", "src/a.ts");
    assert.deepEqual(delivered.lookup("/ws", "src/a.ts"), []);
    assert.equal(delivered.lookup("/other", "src/a.ts").length, 1, "clear is scoped");
    delivered.clearAll();
    assert.deepEqual(delivered.lookup("/other", "src/a.ts"), []);
  });

  test("the fingerprint changes when any delivered line changes", () => {
    assert.notEqual(fingerprintDeliveredLines(["a", "b"]), fingerprintDeliveredLines(["a", "c"]));
    assert.equal(fingerprintDeliveredLines(["a", "b"]), fingerprintDeliveredLines(["a", "b"]));
  });
});

describe("read reuse of blocks search delivered in full (S9-S10)", () => {
  test("(a) a whole-file read elides a block search showed in full, byte-exact elsewhere", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const shown = await runSearch(fixture, delivered);
      assert.match(shown, /refreshSession/, "search delivered the block");
      assert.match(shown, new RegExp(REFRESH_LINE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "search showed the body");
      assert.equal(delivered.lookup(fixture.root, "src/session.ts").length, 1);

      const read = readTool(delivered);
      const outcome = await read.execute("call-read", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      const text = textOf(outcome);
      const sourceLines = SESSION_SOURCE.split("\n");
      const expected = [...sourceLines.slice(0, 9), "[lines 10-12: refreshSession unchanged since delivered by search]", ""].join("\n");
      assert.equal(text, expected);
      assert.doesNotMatch(text, /60_000/, "the delivered body is not repeated");
    });
  });

  test("(a2) a windowed read elides the block when it is fully inside offset/limit", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      await runSearch(fixture, delivered);
      const read = readTool(delivered);
      const outcome = await read.execute(
        "call-read", { path: "src/session.ts", offset: 6, limit: 7 }, undefined, undefined, toolContext(fixture.root),
      );
      const text = textOf(outcome);
      assert.match(text, /\[lines 10-12: refreshSession unchanged since delivered by search\]/);
      assert.doesNotMatch(text, /60_000/);
      assert.match(text, /export function validateSession/, "lines before the block stay in full");
    });
  });

  test("(a3) a nested codemode search records nothing, so read returns the full block", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const definition = await refreshDefinition(fixture);
      const structural = fakeStructural({
        search: (query) => evidenceResult(query.term === "refreshSession" ? [definition] : []),
      });
      const tool = createSearchTool({
        providers: () => ({ structural, textual: fakeTextual(() => evidenceResult([])) }),
        resolveWorkspace: async (cwd: string) => workspaceOf(cwd),
        allowedTools: () => ["read", "search"],
        defaults: () => ({ role: "worker", modelProfile: "universal" }),
        now: () => 0,
        delivered,
        isNestedCall: () => true,
      }) as unknown as Registered;
      await tool.execute("call_nested/1", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
      assert.deepEqual(delivered.lookup(fixture.root, "src/session.ts"), [], "a nested script call never records");
      const outcome = await readTool(delivered).execute(
        "call-read", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root),
      );
      assert.match(textOf(outcome), /60_000/, "read still delivers the body the model never saw");
    });
  });

  test("(b) a block search only showed truncated is delivered in full by read", async () => {
    await inFixture(async (fixture) => {
      const lines = ["export function longThing(): number {"];
      for (let index = 2; index <= 44; index += 1) {
        lines.push(`  const step${String(index)} = ${String(index)};`);
      }
      lines.push("  return step44;", "}");
      await fixture.write("src/long.ts", `${lines.join("\n")}\n`);
      const delivered = createDeliveredFunctions();
      const longDefinition: Evidence = {
        id: "codegraph:src/long.ts:longThing",
        kind: "symbol",
        provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
        confidence: "verified",
        freshness: "current",
        refs: [refTo(sha256(`workspace:${fixture.root}`), await fixture.hash("src/long.ts"), "src/long.ts", 1, 46, "longThing")],
        name: "longThing",
        symbolKind: "function",
      };
      const tool = (await searchTool(fixture, delivered, [longDefinition])) as unknown as Registered;
      const shown = await tool.execute("call-search", { query: "longThing" }, undefined, undefined, toolContext(fixture.root));
      assert.match(textOf(shown), /snippet truncated/, "the fixture block really is truncated");
      assert.deepEqual(delivered.lookup(fixture.root, "src/long.ts"), [], "a truncated snippet records nothing");

      const read = readTool(delivered);
      const outcome = await read.execute("call-read", { path: "src/long.ts" }, undefined, undefined, toolContext(fixture.root));
      const text = textOf(outcome);
      assert.doesNotMatch(text, /unchanged since delivered by search/);
      assert.match(text, /return step44;/, "the tail search cut is present in full");
      assert.match(text, /const step44 = 44;/);
    });
  });

  test("(c) a block only partially inside the requested window is delivered in full", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      await runSearch(fixture, delivered);
      const read = readTool(delivered);
      const outcome = await read.execute(
        "call-read", { path: "src/session.ts", offset: 11, limit: 2 }, undefined, undefined, toolContext(fixture.root),
      );
      const text = textOf(outcome);
      assert.doesNotMatch(text, /unchanged since delivered by search/, "no line inside the block is cut");
      assert.match(text, new RegExp(REFRESH_LINE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "the requested lines arrive whole");
      assert.match(text, /^\}$/m);
    });
  });

  test("(d) a file changed after delivery is read in full", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      await runSearch(fixture, delivered);
      await fixture.write("src/session.ts", SESSION_SOURCE.replace("+ 60_000", "+ 120_000"));
      const read = readTool(delivered);
      const outcome = await read.execute("call-read", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      const text = textOf(outcome);
      assert.doesNotMatch(text, /unchanged since delivered by search/);
      assert.match(text, /120_000/, "the current bytes are what read returns");
    });
  });

  test("(e) after clear (compaction/session invalidation) the file is read in full", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      await runSearch(fixture, delivered);
      delivered.clearAll();
      const read = readTool(delivered);
      const outcome = await read.execute("call-read", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      assert.equal(textOf(outcome), SESSION_SOURCE);
    });
  });

  test("(f) a read with no delivered blocks is byte-identical to the host read", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const read = readTool(delivered);
      const ours = await read.execute("call-read", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      const native = createReadToolDefinition(fixture.root);
      const theirs = await native.execute("call-read", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root) as never);
      assert.deepEqual(ours, theirs as unknown as Record<string, unknown>);
    });
  });
});

describe("context-reuse gate: read-to-read whole-block reuse (ADR-0016 C)", () => {
  test("gate off: a repeated read is byte-identical and records no evidence", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const read = gatedReadTool(delivered, evidence, false);
      const first = await read.execute("r1", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      const second = await read.execute("r2", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      assert.equal(textOf(second), textOf(first));
      assert.equal(textOf(second), SESSION_SOURCE);
      assert.equal(evidence.size(), 0, "gate off records nothing");
    });
  });

  test("gate off: shipped search-to-read elision still applies (byte parity for the old path)", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      await runSearch(fixture, delivered);
      const read = gatedReadTool(delivered, evidence, false);
      const outcome = await read.execute("r1", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      assert.match(textOf(outcome), /unchanged since delivered by search/);
      assert.doesNotMatch(textOf(outcome), /60_000/);
      assert.equal(evidence.size(), 0);
    });
  });

  test("gate on: a second whole-file read elides the range the first read delivered", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const read = gatedReadTool(delivered, evidence, true);
      const first = await read.execute("r1", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      assert.equal(textOf(first), SESSION_SOURCE);
      assert.equal(evidence.size(), 1, "the delivered window was recorded as evidence");
      const second = await read.execute("r2", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      const lineCount = splitDeliveredLines(SESSION_SOURCE).length;
      assert.match(textOf(second), new RegExp(`^\\[lines 1-${String(lineCount)}: unchanged since delivered by read\\] \\[ev:[^\\]]+\\]\\n$`), "whole-file block is >=160B, so the gate-on hybrid marker carries its ev id");
    });
  });

  test("gate on: a windowed first read elides only its shown window inside a later wider read", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const read = gatedReadTool(delivered, evidence, true);
      await read.execute("r1", { path: "src/session.ts", offset: 6, limit: 7 }, undefined, undefined, toolContext(fixture.root));
      const outcome = await read.execute("r2", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      const text = textOf(outcome);
      assert.match(text, /\[lines 6-12: unchanged since delivered by read\]/);
      assert.doesNotMatch(text, /60_000/, "lines inside the recorded window are not repeated");
      assert.match(text, /export interface SessionState/, "lines outside the window arrive in full");
    });
  });

  test("gate on (T8): a partially overlapping window elides only the exact recorded intersection, complement verbatim", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const read = gatedReadTool(delivered, evidence, true);
      await read.execute("r1", { path: "src/session.ts", offset: 1, limit: 5 }, undefined, undefined, toolContext(fixture.root));
      const outcome = await read.execute(
        "r2", { path: "src/session.ts", offset: 3, limit: 5 }, undefined, undefined, toolContext(fixture.root),
      );
      const text = textOf(outcome);
      assert.match(text, /\[lines 3-\d+: unchanged since delivered by read\]/, "only the exact recorded intersection inside 3-7 is elided; the recorded range is never cropped to claim containment");
      assert.doesNotMatch(text, /\[lines 1-5:/);
      assert.match(text, /validateSession/, "complement lines arrive verbatim");
      assert.match(text, /return state\.expiresAt > Date\.now\(\);/, "the last complement line is served verbatim, not elided");
    });
  });

  test("gate on (T8): hybrid marker carries ev:<id> only for blocks >=160B; small blocks and gate-off stay natural", async () => {
    await inFixture(async (fixture) => {
      const bigLines = Array.from({ length: 12 }, (_, i) => `export const bigValue${String(i)} = ${String(i)}; // padding padding padding`);
      await fixture.write("src/big.ts", `${bigLines.join("\n")}\n`);
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const read = gatedReadTool(delivered, evidence, true);
      await read.execute("r1", { path: "src/big.ts" }, undefined, undefined, toolContext(fixture.root));
      const second = await read.execute("r2", { path: "src/big.ts" }, undefined, undefined, toolContext(fixture.root));
      assert.match(textOf(second), /unchanged since delivered by read\] \[ev:[^\]]+\]/, "one ev id per elided block header");
      // small blocks keep the natural marker (the 3-line refresh block is <160B)
      const d2 = createDeliveredFunctions();
      const e2 = createEvidenceRegistry();
      const readSmall = gatedReadTool(d2, e2, true);
      await readSmall.execute("r1", { path: "src/session.ts", offset: 10, limit: 3 }, undefined, undefined, toolContext(fixture.root));
      const smallSecond = await readSmall.execute("r2", { path: "src/session.ts", offset: 10, limit: 3 }, undefined, undefined, toolContext(fixture.root));
      assert.match(textOf(smallSecond), /^\[lines 10-12: unchanged since delivered by read\]/);
      assert.doesNotMatch(textOf(smallSecond), /\[ev:/);
      // gate off: byte-identical natural/no-elision behaviour for the read-to-read arm
      const d3 = createDeliveredFunctions();
      const e3 = createEvidenceRegistry();
      const readOff = gatedReadTool(d3, e3, false);
      const offFirst = await readOff.execute("r1", { path: "src/big.ts" }, undefined, undefined, toolContext(fixture.root));
      const offSecond = await readOff.execute("r2", { path: "src/big.ts" }, undefined, undefined, toolContext(fixture.root));
      assert.equal(textOf(offSecond), textOf(offFirst), "gate-off byte parity");
      assert.doesNotMatch(textOf(offSecond), /\[ev:/);
    });
  });

  test("gate on (T8): a gate-on direct search mirrors its complete delivered block into the evidence registry with provenance", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const definition = await refreshDefinition(fixture);
      const structural = fakeStructural({ search: (query) => evidenceResult(query.term === "refreshSession" ? [definition] : []) });
      const tool = createSearchTool({
        providers: () => ({ structural, textual: fakeTextual(() => evidenceResult([])) }),
        resolveWorkspace: async (cwd: string) => workspaceOf(cwd),
        allowedTools: () => ["read", "search"],
        defaults: () => ({ role: "worker", modelProfile: "universal" }),
        now: () => 0,
        delivered,
        evidence,
        contextReuse: () => true,
      }) as unknown as Registered;
      await tool.execute("call-search-t8", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
      assert.equal(evidence.size(), 1, "complete uncropped search block mirrored");
      const entries = evidence.candidates({ workspace: fixture.root, path: "src/session.ts", sessionId: "session-reuse", branchId: "leaf-reuse" });
      assert.equal(entries[0]?.sourceTool, "search");
      assert.equal(entries[0]?.toolCallId, "call-search-t8");
      assert.equal(typeof entries[0]?.evidenceId, "string");
      const deliveredBlock = delivered.lookup(fixture.root, "src/session.ts")[0];
      assert.equal(deliveredBlock?.evidenceId, entries[0]?.evidenceId, "delivered block and evidence record share the minted id");
      // Search->Read cross-tool reuse through the evidence arm
      const read = gatedReadTool(delivered, evidence, true);
      const outcome = await read.execute("r1", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      assert.match(textOf(outcome), /unchanged since delivered by search/);
      assert.doesNotMatch(textOf(outcome), /60_000/);
    });
  });

  test("gate on (T8): a nested codemode search mirrors nothing into evidence", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const definition = await refreshDefinition(fixture);
      const structural = fakeStructural({ search: (query) => evidenceResult(query.term === "refreshSession" ? [definition] : []) });
      const tool = createSearchTool({
        providers: () => ({ structural, textual: fakeTextual(() => evidenceResult([])) }),
        resolveWorkspace: async (cwd: string) => workspaceOf(cwd),
        allowedTools: () => ["read", "search"],
        defaults: () => ({ role: "worker", modelProfile: "universal" }),
        now: () => 0,
        delivered,
        evidence,
        contextReuse: () => true,
        isNestedCall: () => true,
      }) as unknown as Registered;
      await tool.execute("call_nested/t8", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
      assert.equal(evidence.size(), 0, "nested output goes to the script, never recorded as model-visible");
      assert.deepEqual(delivered.lookup(fixture.root, "src/session.ts"), []);
    });
  });

  test("gate off (T8): a direct search mirrors nothing into evidence (gate-off parity)", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const definition = await refreshDefinition(fixture);
      const structural = fakeStructural({ search: (query) => evidenceResult(query.term === "refreshSession" ? [definition] : []) });
      const tool = createSearchTool({
        providers: () => ({ structural, textual: fakeTextual(() => evidenceResult([])) }),
        resolveWorkspace: async (cwd: string) => workspaceOf(cwd),
        allowedTools: () => ["read", "search"],
        defaults: () => ({ role: "worker", modelProfile: "universal" }),
        now: () => 0,
        delivered,
        evidence,
        contextReuse: () => false,
      }) as unknown as Registered;
      await tool.execute("call-search-off", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
      assert.equal(evidence.size(), 0);
      assert.equal(delivered.lookup(fixture.root, "src/session.ts").length, 1, "shipped delivered recording unchanged");
    });
  });

  test("gate on: bytes changed after the first read are delivered in full (stale hash never elides)", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const read = gatedReadTool(delivered, evidence, true);
      await read.execute("r1", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      await fixture.write("src/session.ts", SESSION_SOURCE.replace("+ 60_000", "+ 120_000"));
      const outcome = await read.execute("r2", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      assert.doesNotMatch(textOf(outcome), /delivered by read/);
      assert.match(textOf(outcome), /120_000/);
    });
  });

  test("gate on: clearing the registry (session_tree/compaction invalidation) restores full reads", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const read = gatedReadTool(delivered, evidence, true);
      await read.execute("r1", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      evidence.clearAll();
      delivered.clearAll();
      const outcome = await read.execute("r2", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      assert.equal(textOf(outcome), SESSION_SOURCE);
    });
  });

  test("gate on: evidence from another session or branch never elides this session's read", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const read = gatedReadTool(delivered, evidence, true);
      await read.execute("r1", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      const otherSession = toolContext(fixture.root, {
        sessionManager: { getSessionId: () => "session-other", getLeafId: () => "leaf-reuse" },
      });
      const bySession = await read.execute("r2", { path: "src/session.ts" }, undefined, undefined, otherSession);
      assert.equal(textOf(bySession), SESSION_SOURCE, "a different session re-reads in full");
      const otherBranch = toolContext(fixture.root, {
        sessionManager: { getSessionId: () => "session-reuse", getLeafId: () => "leaf-other" },
      });
      const byBranch = await read.execute("r3", { path: "src/session.ts" }, undefined, undefined, otherBranch);
      assert.equal(textOf(byBranch), SESSION_SOURCE, "a different branch re-reads in full");
    });
  });

  test("gate on: bash evidence is never an omission authority", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const lines = splitDeliveredLines(SESSION_SOURCE).slice(9, 12);
      evidence.record({
        workspace: fixture.root,
        path: "src/session.ts",
        startLine: 10,
        endLine: 12,
        contentHash: fingerprintDeliveredLines(lines),
        sourceTool: "bash",
        complete: true,
        freshnessClass: "shell-dynamic",
        sessionId: "session-reuse",
        branchId: "leaf-reuse",
        observedInTranscript: true,
      });
      const read = gatedReadTool(delivered, evidence, true);
      const outcome = await read.execute("r1", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      assert.doesNotMatch(textOf(outcome), /delivered by/);
      assert.match(textOf(outcome), /60_000/, "shell output never substitutes for the file bytes");
    });
  });

  test("gate on: unobserved evidence never elides; visibility is not an authority either way", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const lines = splitDeliveredLines(SESSION_SOURCE).slice(9, 12);
      evidence.record({
        workspace: fixture.root,
        path: "src/session.ts",
        startLine: 10,
        endLine: 12,
        contentHash: fingerprintDeliveredLines(lines),
        sourceTool: "search",
        complete: true,
        freshnessClass: "verified-range",
        sessionId: "session-reuse",
        branchId: "leaf-reuse",
        observedInTranscript: false,
      });
      const read = gatedReadTool(delivered, evidence, true);
      const outcome = await read.execute("r1", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      assert.match(textOf(outcome), /60_000/, "evidence never observed in a transcript cannot elide");
    });
  });

  test("gate on: a registry-recorded search block elides cross-tool, hash-verified", async () => {
    await inFixture(async (fixture) => {
      const delivered = createDeliveredFunctions();
      const evidence = createEvidenceRegistry();
      const lines = splitDeliveredLines(SESSION_SOURCE).slice(9, 12);
      evidence.record({
        workspace: fixture.root,
        path: "src/session.ts",
        startLine: 10,
        endLine: 12,
        contentHash: fingerprintDeliveredLines(lines),
        sourceTool: "search",
        symbol: "refreshSession",
        complete: true,
        freshnessClass: "verified-range",
        sessionId: "session-reuse",
        branchId: "leaf-reuse",
        observedInTranscript: true,
      });
      const read = gatedReadTool(delivered, evidence, true);
      const outcome = await read.execute("r1", { path: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
      assert.match(textOf(outcome), /\[lines 10-12: refreshSession unchanged since delivered by search\]/);
      assert.doesNotMatch(textOf(outcome), /60_000/);
    });
  });
});
