import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  claimsInRange,
  computeVerificationCoverage,
  dedupeClaims,
  dedupeVerifications,
  filterClaimsByFile,
  filterVerificationsByFile,
  filterVerificationsByRange,
  summarizeVerifications,
  verifyClaim,
  verifyClaims,
  type SourceVerificationRequest,
  type VerificationClaimInput,
  type VerificationDeps,
} from "../../../../lib/intelligence/context/verification.ts";

/**
 * Claim-level Verification Gate (T16, S8): deterministic support/refute checks over injected
 * current-bytes verification, CIE origin labels, static diagnostics, test outcomes and advisory
 * knowledge. No filesystem, model or tool call happens in here unless a fake supplies it.
 */

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

function verifiedDeps(overrides: Partial<VerificationDeps> = {}): VerificationDeps {
  return {
    verifySourceRange(request: SourceVerificationRequest) {
      const text = request.expectedText ?? "export function foo() { return 1; }\n";
      return {
        status: "verified",
        contentHash: HASH_A,
        text,
        lineCount: 3,
        ref: {
          relativePath: request.relativePath,
          contentHash: HASH_A,
          startLine: request.startLine ?? 1,
          endLine: request.endLine ?? 1,
        },
      };
    },
    ...overrides,
  };
}

function definitionClaim(overrides: Partial<VerificationClaimInput> = {}): VerificationClaimInput {
  return {
    id: "c-def",
    kind: "definition",
    target: "foo",
    file: "src/foo.ts",
    range: { startLine: 1, endLine: 2 },
    expectedHash: HASH_A,
    originLabel: "verified-origin",
    statement: "foo is defined in src/foo.ts",
    ...overrides,
  };
}

describe("verification gate: supported requires current verified bytes and a high origin", () => {
  test("verified-current source with verified-origin -> supported", async () => {
    const report = await verifyClaims([definitionClaim()], verifiedDeps());
    assert.equal(report.results.length, 1);
    const [result] = report.results;
    assert.equal(result?.status, "supported");
    assert.equal(result?.confidence, "high");
    assert.equal(result?.verifiedAgainstCode.status, "verified");
    assert.equal(result?.verifiedAgainstCode.contentHash, HASH_A);
    assert.equal(result?.origin.label, "verified-origin");
    assert.deepEqual(report.summary, {
      total: 1,
      supported: 1,
      contradicted: 0,
      partial: 0,
      unresolved: 1 - 1,
      advisory: 0,
      conflicted: 0,
      invalid: 0,
      byKind: { definition: 1 },
      byStatus: { contradicted: 0, partial: 0, supported: 1, unresolved: 0 },
    });
  });

  test("verified-syntax and resolved-config origins also support; evidenceText present in bytes supports", async () => {
    for (const originLabel of ["verified-syntax", "resolved-config"] as const) {
      const result = await verifyClaim(
        definitionClaim({ originLabel, evidenceText: "export function foo" }),
        verifiedDeps({
          verifySourceRange: (_req) => ({
            status: "verified",
            contentHash: HASH_A,
            text: "export function foo() { return 1; }\n",
            lineCount: 3,
          }),
        }),
      );
      assert.equal(result.status, "supported", originLabel);
    }
  });

  test("textual-candidate / unresolved / absent origin cap a verified range at partial, never supported", async () => {
    for (const originLabel of ["textual-candidate", "unresolved", undefined] as const) {
      const result = await verifyClaim(definitionClaim({ originLabel }), verifiedDeps());
      assert.equal(result.status, "partial", String(originLabel));
      assert.equal(result.verifiedAgainstCode.status, "verified");
      assert.ok(result.reasons.some((r) => r.includes("origin")), String(originLabel));
    }
  });

  test("no injected source verifier -> unresolved/unverified, never supported", async () => {
    const result = await verifyClaim(definitionClaim(), {});
    assert.equal(result.status, "unresolved");
    assert.equal(result.verifiedAgainstCode.status, "unverified");
    assert.ok(result.unresolved.length > 0);
  });

  test("candidate-shaped input (relativePath/symbol/contentHash) verifies", async () => {
    const result = await verifyClaim(
      {
        id: "cand-1",
        kind: "definition",
        relativePath: "src/foo.ts",
        startLine: 1,
        endLine: 2,
        symbol: "foo",
        contentHash: HASH_A,
        originLabel: "verified-origin",
      } as VerificationClaimInput,
      verifiedDeps(),
    );
    assert.equal(result.status, "supported");
    assert.equal(result.file, "src/foo.ts");
  });
});

describe("verification gate: stale/missing/denied/partial are never supported", () => {
  test("stale -> contradicted with current hash recorded", async () => {
    const result = await verifyClaim(
      definitionClaim(),
      verifiedDeps({
        verifySourceRange: () => ({
          status: "stale",
          current: { contentHash: HASH_B, lineCount: 4 },
          detail: "content-changed",
        }),
      }),
    );
    assert.equal(result.status, "contradicted");
    assert.equal(result.verifiedAgainstCode.status, "stale");
    assert.equal(result.verifiedAgainstCode.currentHash, HASH_B);
  });

  test("verified status whose hash differs from expectedHash is treated as stale/contradicted", async () => {
    const result = await verifyClaim(
      definitionClaim(),
      verifiedDeps({
        verifySourceRange: () => ({ status: "verified", contentHash: HASH_B, text: "changed\n", lineCount: 1 }),
      }),
    );
    assert.equal(result.status, "contradicted");
    assert.ok(result.reasons.some((r) => r.includes("stale") || r.includes("hash")));
  });

  test("missing -> unresolved, denied -> unresolved, partial source -> partial", async () => {
    const missing = await verifyClaim(
      definitionClaim(),
      verifiedDeps({ verifySourceRange: () => ({ status: "missing", detail: "no file" }) }),
    );
    assert.equal(missing.status, "unresolved");
    assert.equal(missing.verifiedAgainstCode.status, "missing");

    const denied = await verifyClaim(
      definitionClaim(),
      verifiedDeps({ verifySourceRange: () => ({ status: "denied", reason: "outside-scope", detail: "no" }) }),
    );
    assert.equal(denied.status, "unresolved");
    assert.equal(denied.verifiedAgainstCode.status, "denied");

    const partial = await verifyClaim(
      definitionClaim(),
      verifiedDeps({
        verifySourceRange: () => ({ status: "partial", contentHash: HASH_A, text: "part\n", lineCount: 9, limit: "max-lines:1" }),
      }),
    );
    assert.equal(partial.status, "partial");
    assert.equal(partial.verifiedAgainstCode.status, "partial");
  });

  test("evidenceText absent from verified bytes -> contradicted", async () => {
    const result = await verifyClaim(
      definitionClaim({ evidenceText: "export function bar" }),
      verifiedDeps({
        verifySourceRange: () => ({ status: "verified", contentHash: HASH_A, text: "export function foo() {}\n", lineCount: 1 }),
      }),
    );
    assert.equal(result.status, "contradicted");
    assert.equal(result.evidenceTextStatus, "mismatched");
  });

  test("throwing or garbage source verifier degrades to unresolved, never supported", async () => {
    const thrown = await verifyClaim(
      definitionClaim(),
      verifiedDeps({
        verifySourceRange: () => {
          throw new Error("boom");
        },
      }),
    );
    assert.equal(thrown.status, "unresolved");
    assert.ok(thrown.reasons.some((r) => r.includes("verifier")));

    const garbage = await verifyClaim(
      definitionClaim(),
      verifiedDeps({ verifySourceRange: () => ({ status: "surprise" }) as never }),
    );
    assert.equal(garbage.status, "unresolved");
  });
});

describe("verification gate: static diagnostics and test outcomes can contradict", () => {
  test("overlapping error diagnostic -> contradicted; warning -> partial; other range ignored", async () => {
    const error = await verifyClaim(
      definitionClaim(),
      verifiedDeps({
        diagnostics: [
          { file: "src/foo.ts", range: { startLine: 1, endLine: 1 }, severity: "error", code: "TS2322", message: "bad" },
        ],
      }),
    );
    assert.equal(error.status, "contradicted");
    assert.equal(error.staticContradictions.length, 1);
    assert.equal(error.staticContradictions[0]?.code, "TS2322");

    const warning = await verifyClaim(
      definitionClaim(),
      verifiedDeps({
        diagnostics: [
          { file: "src/foo.ts", range: { startLine: 2, endLine: 2 }, severity: "warning", message: "careful" },
        ],
      }),
    );
    assert.equal(warning.status, "partial");

    const elsewhere = await verifyClaim(
      definitionClaim(),
      verifiedDeps({
        diagnostics: [
          { file: "src/foo.ts", range: { startLine: 40, endLine: 41 }, severity: "error", message: "far" },
          { file: "src/other.ts", severity: "error", message: "other file" },
        ],
      }),
    );
    assert.equal(elsewhere.status, "supported");
  });

  test("minimal diagnostic shape (path/line) is normalized and matched", async () => {
    const result = await verifyClaim(
      definitionClaim(),
      verifiedDeps({
        diagnostics: [{ path: "src/foo.ts", line: 1, severity: "error", message: "legacy shape" } as never],
      }),
    );
    assert.equal(result.status, "contradicted");
    assert.equal(result.staticContradictions[0]?.message, "legacy shape");
  });

  test("failed test outcome on the claim -> contradicted; passed alone without code -> unresolved", async () => {
    const failed = await verifyClaim(
      definitionClaim({ kind: "test", target: "foo" }),
      verifiedDeps({ testOutcomes: [{ id: "t1", status: "failed", file: "src/foo.ts", range: { startLine: 1, endLine: 2 } }] }),
    );
    assert.equal(failed.status, "contradicted");
    assert.equal(failed.testContradictions.length, 1);

    const passedOnly = await verifyClaim(
      definitionClaim({ kind: "knowledge", target: "foo" }),
      { testOutcomes: [{ id: "t1", status: "passed", target: "foo" }] },
    );
    assert.notEqual(passedOnly.status, "supported");
    assert.equal(passedOnly.status, "unresolved");
  });
});

describe("verification gate: knowledge is advisory, never code truth by itself", () => {
  test("knowledge-only claim -> unresolved + advisory flags", async () => {
    const result = await verifyClaim(
      { id: "k1", kind: "knowledge", target: "foo", statement: "foo is the entry point" },
      {},
    );
    assert.equal(result.status, "unresolved");
    assert.equal(result.advisory, true);
    assert.equal(result.advisoryKnowledge, true);
    assert.ok(result.knowledgeFlags.length > 0);
  });

  test("knowledge assertion attached to a code claim flags advisory but does not support it alone", async () => {
    const result = await verifyClaim(definitionClaim(), {
      knowledgeAssertions: [{ id: "ka1", claimId: "c-def", statement: "docs say foo lives here" }],
    });
    assert.equal(result.status, "unresolved");
    assert.equal(result.advisoryKnowledge, true);
  });

  test("knowledge claim verified against current code bytes with high origin may be supported, still flagged advisory", async () => {
    const result = await verifyClaim(
      definitionClaim({ kind: "knowledge", id: "k2" }),
      verifiedDeps(),
    );
    assert.equal(result.status, "supported");
    assert.equal(result.advisoryKnowledge, true);
  });
});

describe("verification gate: conflicting claims and helper surfaces", () => {
  test("two claims for same target/kind at different locations conflict; neither is supported", async () => {
    const report = await verifyClaims(
      [
        definitionClaim({ id: "a", file: "src/a.ts" }),
        definitionClaim({ id: "b", file: "src/b.ts" }),
      ],
      verifiedDeps(),
    );
    assert.equal(report.results.every((r) => r.status !== "supported"), true);
    assert.equal(report.results.every((r) => r.conflicted), true);
    assert.equal(report.summary.conflicted, 2);
    assert.ok(report.results[0]?.conflicts.some((c) => c.claimId === "b"));
  });

  test("identical duplicate claims are not conflicts", async () => {
    const report = await verifyClaims([definitionClaim(), definitionClaim()], verifiedDeps());
    assert.equal(report.results.every((r) => !r.conflicted), true);
  });

  test("filter by file/range, dedupe, summary and coverage are deterministic helpers", async () => {
    const claims: VerificationClaimInput[] = [
      definitionClaim({ id: "z-last", file: "src/z.ts", target: "zSym" }),
      definitionClaim({ id: "a-first", file: "src/a.ts", target: "aSym", range: { startLine: 5, endLine: 6 } }),
      definitionClaim({ id: "a-first", file: "src/a.ts", target: "aSym", range: { startLine: 5, endLine: 6 } }),
    ];
    assert.deepEqual(filterClaimsByFile(claims, "src/a.ts").map((c) => c.id), ["a-first", "a-first"]);
    assert.deepEqual(claimsInRange(claims, "src/a.ts", { startLine: 6, endLine: 9 }).map((c) => c.id), ["a-first", "a-first"]);
    assert.deepEqual(claimsInRange(claims, "src/a.ts", { startLine: 20, endLine: 21 }), []);
    assert.equal(dedupeClaims(claims).length, 2);

    const report = await verifyClaims(claims.slice(0, 2), verifiedDeps());
    // Deterministic sort: by file, then range, then id — regardless of input order.
    assert.deepEqual(report.results.map((r) => r.id), ["a-first", "z-last"]);
    assert.deepEqual(
      filterVerificationsByFile(report.results, "src/z.ts").map((r) => r.id),
      ["z-last"],
    );
    assert.deepEqual(
      filterVerificationsByRange(report.results, "src/a.ts", { startLine: 6, endLine: 6 }).map((r) => r.id),
      ["a-first"],
    );
    const summary = summarizeVerifications(report.results);
    assert.equal(summary.total, 2);
    assert.equal(summary.supported + summary.partial + summary.contradicted + summary.unresolved, 2);
    const coverage = computeVerificationCoverage(report.results);
    assert.equal(coverage.total, 2);
    assert.equal(coverage.supportedRatio, 1);
    assert.equal(dedupeVerifications(report.results).length, 2);
  });

  test("caps: maxClaims bounds the batch and reports a limit", async () => {
    const many = Array.from({ length: 5 }, (_, i) => definitionClaim({ id: `c${i}`, target: `t${i}` }));
    const report = await verifyClaims(many, verifiedDeps({ maxClaims: 2 }));
    assert.equal(report.results.length, 2);
    assert.ok(report.limits.some((l) => l.includes("maxClaims") || l.includes("2")));
  });
});

describe("verification gate: optional model verifier is off by default and never overrides deterministic results", () => {
  test("not called by default", async () => {
    let calls = 0;
    const deps = verifiedDeps({
      verifierClient: {
        async assessClaim() {
          calls += 1;
          return { status: "supported", detail: "looks fine" };
        },
      },
    });
    // Default = no client supplied at all.
    const without = await verifyClaims([definitionClaim()], verifiedDeps());
    assert.equal(without.results[0]?.status, "supported");
    assert.equal(without.results[0]?.modelAssessment, undefined);
    assert.equal(calls, 0);

    // Supplied for contradicted claims: deterministic refutation wins, client is not consulted.
    const contradicted = await verifyClaims([definitionClaim()], {
      ...deps,
      verifySourceRange: () => ({ status: "stale", current: { contentHash: HASH_B, lineCount: 1 } }),
    });
    assert.equal(contradicted.results[0]?.status, "contradicted");
    assert.equal(calls, 0);
    assert.equal(contradicted.results[0]?.modelAssessment?.status, "skipped");
  });

  test("model 'supported' cannot upgrade an unresolved claim", async () => {
    const result = await verifyClaim(definitionClaim(), {
      verifierClient: {
        async assessClaim() {
          return { status: "supported", detail: "trust me" };
        },
      },
    });
    assert.equal(result.status, "unresolved");
    assert.equal(result.modelAssessment?.status, "advisory");
    assert.equal(result.modelAssessment?.verdict, "supported");
  });

  test("model failure and timeout degrade honestly; deterministic supported stays supported with a limit", async () => {
    const failing = await verifyClaim(definitionClaim(), verifiedDeps({
      verifierClient: {
        async assessClaim() {
          throw new Error("model down");
        },
      },
    }));
    assert.equal(failing.status, "supported");
    assert.equal(failing.modelAssessment?.status, "error");
    assert.ok(failing.limits.some((l) => l.includes("verifier")));

    const slow = await verifyClaim(definitionClaim(), verifiedDeps({
      verifierTimeoutMs: 20,
      verifierClient: {
        assessClaim: () => new Promise(() => {}),
      },
    }));
    assert.equal(slow.status, "supported");
    assert.equal(slow.modelAssessment?.status, "timeout");
  });

  test("aborted external signal prevents model calls", async () => {
    let calls = 0;
    const controller = new AbortController();
    controller.abort();
    const result = await verifyClaim(definitionClaim(), verifiedDeps({
      signal: controller.signal,
      verifierClient: {
        async assessClaim() {
          calls += 1;
          return { status: "supported" };
        },
      },
    }));
    assert.equal(calls, 0);
    assert.equal(result.modelAssessment?.status, "cancelled");
    assert.equal(result.status, "unresolved");
  });
});

describe("verification gate: malformed inputs and purity", () => {
  test("malformed claims become unresolved invalid entries, never supported, never throw", async () => {
    const inputs: unknown[] = [
      null,
      42,
      {},
      { id: "bad-range", kind: "definition", file: "src/x.ts", range: { startLine: 9, endLine: 2 }, originLabel: "verified-origin" },
      { id: "bad-kind", kind: "nope", file: "src/x.ts", range: { startLine: 1, endLine: 1 }, originLabel: "verified-origin" },
      { id: "bad-origin", kind: "definition", file: "src/x.ts", range: { startLine: 1, endLine: 1 }, originLabel: "certain" },
      { id: "abs-path", kind: "definition", file: "/etc/passwd", range: { startLine: 1, endLine: 1 }, originLabel: "verified-origin" },
      { id: "escape", kind: "definition", file: "../secret.ts", range: { startLine: 1, endLine: 1 }, originLabel: "verified-origin" },
    ];
    const report = await verifyClaims(inputs as never[], verifiedDeps());
    assert.equal(report.results.length, inputs.length);
    assert.equal(report.results.every((r) => r.status !== "supported"), true);
    assert.ok(report.summary.invalid >= 1);
    const byId = new Map(report.results.map((r) => [r.id, r]));
    assert.equal(byId.get("bad-range")?.status, "unresolved");
    assert.equal(byId.get("abs-path")?.status, "unresolved");
    assert.equal(byId.get("escape")?.status, "unresolved");
    // Unknown kind/origin are reported, not silently coerced into support.
    assert.ok((byId.get("bad-kind")?.limits.join(" ") ?? "").length > 0);
    assert.ok((byId.get("bad-origin")?.limits.join(" ") ?? "").length > 0);
  });

  test("non-array input yields an empty honest report", async () => {
    const report = await verifyClaims(null as never, verifiedDeps());
    assert.equal(report.results.length, 0);
    assert.equal(report.summary.total, 0);
    assert.ok(report.limits.length > 0);
  });

  test("inputs are not mutated and repeated runs are identical", async () => {
    const claims = Object.freeze([
      Object.freeze(definitionClaim({ id: "b", target: "tb" })),
      Object.freeze(definitionClaim({ id: "a", target: "ta" })),
    ]);
    const before = JSON.stringify(claims);
    const one = await verifyClaims(claims, verifiedDeps());
    const two = await verifyClaims(claims, verifiedDeps());
    assert.equal(JSON.stringify(claims), before);
    assert.deepEqual(one, two);
    assert.deepEqual(one.results.map((r) => r.id), ["a", "b"]);
  });

  test("statement-only claim without location/target is unresolved and calls no verifier", async () => {
    let sourceCalls = 0;
    const result = await verifyClaim(
      { id: "s1", statement: "the moon is cheese" },
      {
        verifySourceRange: () => {
          sourceCalls += 1;
          return { status: "verified", contentHash: HASH_A, text: "x\n" };
        },
      },
    );
    assert.equal(result.status, "unresolved");
    assert.equal(sourceCalls, 0);
  });
});
