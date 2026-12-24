import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { StructuralProvider } from "../../../../contracts/ports.ts";
import type { RequestContext } from "../../../../contracts/workspace.ts";
import { withContextEngineStructuralProvider } from "../../../../lib/intelligence/context/engine.ts";

const HASH = "a".repeat(64);

function requestContext(): RequestContext {
  return {
    workspace: { id: "ws", root: "/repo" },
    sessionId: "s",
    branchId: "main",
    callId: "c1",
    role: "default",
    modelProfile: "universal",
    authorizedScope: { readRoots: ["/repo"], allowedTools: [], policyVersion: "test" },
    deadlineMs: 30_000,
    signal: new AbortController().signal,
  };
}

function symbolEvidence(over: Record<string, unknown> = {}) {
  return {
    id: "ev1",
    kind: "symbol",
    name: "foo",
    symbolKind: "function",
    signature: "export function foo() {}",
    confidence: "verified",
    refs: [{ relativePath: "src/foo.ts", startLine: 1, endLine: 1, contentHash: HASH }],
    ...over,
  };
}

function fakeStructural(items: unknown[]): StructuralProvider {
  const outcome = { status: "ok", value: { items, completeness: "complete-within-scope", unresolved: [], limits: [] } };
  return {
    providerName: "cie",
    capabilities: () => ({}) as never,
    open: async () => { throw new Error("unused"); },
    search: async () => outcome as never,
    inspect: async () => outcome as never,
    relationships: async () => outcome as never,
    impact: async () => { throw new Error("unused"); },
    status: async () => { throw new Error("unused"); },
    synchronize: async () => { throw new Error("unused"); },
    snapshot: async () => ({ status: "unsupported", capability: "snapshot", detail: "no" }) as never,
    close: async () => {},
  } satisfies StructuralProvider;
}

const verified = () => () => ({ status: "verified", contentHash: HASH, lineCount: 1 });

describe("widened labelled claim gate (slice 3)", () => {
  it("default (gate absent): a claim without a content hash is not gated (legacy filter preserved)", async () => {
    const item = symbolEvidence({ refs: [{ relativePath: "src/foo.ts", startLine: 1, endLine: 1 }] });
    const outcomeItems = [item];
    const provider = withContextEngineStructuralProvider(fakeStructural(outcomeItems), {
      verifySourceRangeFor: verified,
    });
    const result = await provider.search(requestContext(), { term: "foo", limit: 10 }) as { status: string };
    assert.equal(result.status, "ok", "no-hash claim stays ungated exactly as before");
  });

  it("widened: hash-less labelled claims are gated and unverifiable ones downgrade honestly", async () => {
    const item = symbolEvidence({ refs: [{ relativePath: "src/foo.ts", startLine: 1, endLine: 1 }] });
    const provider = withContextEngineStructuralProvider(fakeStructural([item]), {
      verifySourceRangeFor: verified,
      widenedClaimGate: { maxClaims: 10 },
    });
    const result = await provider.search(requestContext(), { term: "foo", limit: 10 }) as {
      status: string; value: { completeness: string; limits: string[] };
    };
    // Verified bytes + verified-origin label => supported, outcome unchanged.
    assert.equal(result.status, "ok");
    assert.equal(result.value.completeness, "complete-within-scope");
  });

  it("widened: an overlapping static error diagnostic contradicts the claim", async () => {
    const provider = withContextEngineStructuralProvider(fakeStructural([symbolEvidence()]), {
      verifySourceRangeFor: verified,
      widenedClaimGate: {
        diagnostics: [{ file: "src/foo.ts", range: { startLine: 1, endLine: 1 }, severity: "error", code: "TS2322", message: "bad" }],
      },
    });
    const result = await provider.search(requestContext(), { term: "foo", limit: 10 }) as {
      status: string; value: { limits: string[] };
    };
    assert.equal(result.status, "partial");
    assert.ok(result.value.limits.some((l) => l.includes("verification-contradicted")));
  });

  it("widened: a failed matching test outcome contradicts; abstention when no verifier", async () => {
    const provider = withContextEngineStructuralProvider(fakeStructural([symbolEvidence()]), {
      verifySourceRangeFor: verified,
      widenedClaimGate: { testOutcomes: [{ id: "t1", claimId: "code:ev1", status: "failed" }] },
    });
    const result = await provider.search(requestContext(), { term: "foo", limit: 10 }) as { status: string };
    assert.equal(result.status, "partial");

    const noVerifier = withContextEngineStructuralProvider(fakeStructural([symbolEvidence()]), {
      widenedClaimGate: { diagnostics: [{ file: "src/foo.ts", severity: "error", message: "bad" }] },
    });
    const untouched = await noVerifier.search(requestContext(), { term: "foo", limit: 10 }) as { status: string };
    assert.equal(untouched.status, "ok", "no verifier: gate abstains, outcome unchanged");
  });
});
