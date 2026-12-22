import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import type { Evidence } from "../../../../contracts/evidence.ts";
import type { StructuralProvider } from "../../../../contracts/ports.ts";
import type { RequestContext } from "../../../../contracts/workspace.ts";
import {
  createEngramKnowledgeProvider,
  type EngramKnowledgeItem,
  type EngramKnowledgeOutcome,
  type EngramKnowledgeProvider,
} from "../../../../lib/intelligence/context/engram.ts";
import type { ProjectContextProvider } from "../../../../lib/intelligence/context/project.ts";
import { normalizeDiagnostic, type StaticAnalysisResult } from "../../../../lib/intelligence/context/static-analysis.ts";
import type { VerificationClaimInput, VerificationDeps } from "../../../../lib/intelligence/context/verification.ts";
import {
  buildContext,
  contextEngineFromProviders,
  createContextEngine,
  exploreOptionsFromContextPlan,
  withContextEngineStructuralProvider,
  type CodeEvidenceProvider,
  type CodeEvidenceRequest,
  type ContextEngineCallInfo,
  type ContextEngineDependencies,
} from "../../../../lib/intelligence/context/engine.ts";

/**
 * Context Engine orchestrator (T18, S8/S9): pure dependency-injected composition of
 * T13 plan + T14 project + T15 static + T16 verification + T17 Engram + injected code
 * evidence. No Pi host, filesystem, network or shell happens here unless a fake supplies it.
 */

const HASH_A = "a".repeat(64);

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function requestContext(): RequestContext {
  return {
    workspace: { id: "ws-1", root: "/tmp/ws" },
    sessionId: "s1",
    branchId: "b1",
    callId: "c1",
    role: "explorer",
    modelProfile: "universal",
    authorizedScope: { readRoots: ["/tmp/ws"], allowedTools: [], policyVersion: "v1" },
    deadlineMs: 30_000,
    signal: new AbortController().signal,
  };
}

function symbolEvidence(over: Partial<Evidence> & { id: string } = { id: "e1" }): Evidence {
  return {
    kind: "symbol",
    name: "foo",
    symbolKind: "function",
    signature: "export function foo()",
    provenance: { provider: "cie", operation: "definitions", revision: "r1" },
    confidence: "verified",
    freshness: "current",
    refs: [
      {
        workspaceId: "ws-1",
        relativePath: "src/foo.ts",
        contentHash: HASH_A,
        startLine: 1,
        endLine: 2,
        symbol: "foo",
      },
    ],
    ...over,
  } as Evidence;
}

function textEvidence(id: string, file: string, line: number, text: string): Evidence {
  return {
    id,
    kind: "text-match",
    mode: "literal",
    line,
    preview: text,
    provenance: { provider: "cie", operation: "text", revision: "r1" },
    confidence: "verified",
    freshness: "current",
    refs: [{ workspaceId: "ws-1", relativePath: file, contentHash: HASH_A, startLine: line, endLine: line }],
  } as Evidence;
}

function codeProvider(evidence: readonly Evidence[], calls?: string[]): CodeEvidenceProvider {
  return async (req: CodeEvidenceRequest) => {
    calls?.push(`code:${req.query}`);
    return { status: "ok", evidence, completeness: "complete-within-scope", limits: [], unresolved: [] };
  };
}

function knowledgeItem(id: string, content = "foo entry point note"): EngramKnowledgeItem {
  return {
    id,
    source: "engram",
    title: `Note ${id}`,
    content,
    contentKind: "full",
    topicKey: `decision/${id}`,
    project: "pi-code-intelligence",
    scope: "project",
    type: "decision",
    truncated: false,
    redacted: false,
    secretFlagged: false,
    advisory: true,
    isCodeTruth: false,
    provenance: { provider: "engram", source: "engram", operation: "search" },
  };
}

function knowledgeProvider(
  outcome: EngramKnowledgeOutcome,
  calls?: { limit?: number; query?: string }[],
): EngramKnowledgeProvider {
  const stub = async (): Promise<EngramKnowledgeOutcome> => outcome;
  return {
    capabilities: () => ({ search: true, context: true, get: true, save: false, update: false, writesEnabled: false }),
    async searchKnowledge(query, options) {
      calls?.push({ query, limit: options?.limit });
      return outcome;
    },
    getKnowledge: stub,
    getContext: stub,
    rememberLearning: async () => ({ status: "unsupported", detail: "off" }),
    updateLearning: async () => ({ status: "unsupported", detail: "off" }),
  };
}

function projectStub(calls: string[] = [], over: Partial<ProjectContextProvider> = {}): ProjectContextProvider {
  return {
    async recentCommits() {
      calls.push("commits");
      return { status: "ok", value: { commits: [{ hash: "a".repeat(40), shortHash: "aaaaaaa", authorName: "Ada", authorDate: "2024-01-02T03:04:05+00:00", subject: "feat: foo" }] } };
    },
    async diffSummary() {
      calls.push("diff");
      return { status: "ok", value: { files: [{ path: "src/foo.ts", status: "modified", rawStatus: "M", additions: 2, deletions: 1 }], patchTruncated: false } };
    },
    async blame(_ctx, options) {
      calls.push("blame");
      return { status: "ok", value: { path: options.path, lines: [{ line: 1, commit: "a".repeat(40), content: "export function foo() {}" }] } };
    },
    async coChange() {
      calls.push("coChange");
      return { status: "ok", value: { targetPath: "src/foo.ts", commitsScanned: 10, targetCommits: 3, partners: [{ path: "src/bar.ts", count: 2, lastSeenCommit: "b".repeat(40) }] } };
    },
    async discoverProjectRules() {
      calls.push("rules");
      return {
        status: "ok",
        value: {
          items: [{ relativePath: "AGENTS.md", kind: "project-rules", sizeBytes: 10, contentHash: HASH_A, excerpt: "# rules", excerptTruncated: false }],
          unresolved: [],
        },
      };
    },
    ...over,
  };
}

function diagnostic(file: string, message = "bad type") {
  const d = normalizeDiagnostic({ tool: "tsc", kind: "type", severity: "error", code: "TS2322", message, file, range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 5 } });
  assert.ok(d);
  return d;
}

function verifiedDeps(overrides: Partial<VerificationDeps> = {}): Partial<ContextEngineDependencies> {
  return {
    verifySourceRange(request) {
      return {
        status: "verified",
        contentHash: HASH_A,
        text: request.expectedText ?? "export function foo() { return 1; }\n",
        lineCount: 3,
        ref: { relativePath: request.relativePath, contentHash: HASH_A, startLine: request.startLine, endLine: request.endLine },
      };
    },
    ...overrides,
  };
}

function fullDeps(overrides: Partial<ContextEngineDependencies> = {}): ContextEngineDependencies {
  return {
    codeEvidence: codeProvider([symbolEvidence()]),
    knowledge: knowledgeProvider({ status: "available", items: [knowledgeItem("k1")], limits: ["maxResults=3"], unresolved: [] }),
    project: projectStub(),
    staticDiagnostics: [diagnostic("src/other.ts")],
    testOutcomes: [{ id: "t1", status: "passed", file: "src/foo.ts", target: "foo" }],
    ...verifiedDeps(),
    ...overrides,
  };
}

const section = (bundle: Awaited<ReturnType<typeof buildContext>>, source: string) =>
  bundle.sections.find((s) => s.source === source);

describe("plan drives the bundle", () => {
  test("exposes the derived plan and executes sources in plan order (bugfix: static before code)", async () => {
    const order: string[] = [];
    const deps: ContextEngineDependencies = {
      codeEvidence: codeProvider([symbolEvidence()], order),
      knowledge: knowledgeProvider({ status: "empty", items: [], limits: [], unresolved: [] }),
      project: projectStub(order),
      staticDiagnostics: async () => {
        order.push("static");
        return [diagnostic("src/foo.ts")];
      },
      testOutcomes: [],
      ...verifiedDeps(),
    };
    const bundle = await buildContext(
      { query: "Fix the crash in foo when the token expires", requestContext: requestContext(), role: "explorer", modelProfile: "universal" },
      deps,
    );
    assert.equal(bundle.plan.taskKind, "bugfix-debug");
    assert.deepEqual(bundle.sections.map((s) => s.source), bundle.plan.sources.map((s) => s.source));
    assert.deepEqual(bundle.sections.map((s) => s.priority), bundle.plan.sources.map((s) => s.priority));
    assert.ok(order.indexOf("static") < order.indexOf("code:Fix the crash in foo when the token expires"), order.join(","));
    // Diagnostics supplied but on a code file are retained and attached.
    assert.equal(bundle.diagnostics.length, 1);
    assert.equal(bundle.diagnosticsByFile["src/foo.ts"]?.length, 1);
  });

  test("tests kind: project mode none skips project sources and never calls the provider", async () => {
    const calls: string[] = [];
    const bundle = await createContextEngine(fullDeps({ project: projectStub(calls) })).buildContext({
      query: "Add tests for foo edge cases",
      kind: "tests",
      requestContext: requestContext(),
    });
    assert.equal(bundle.plan.taskKind, "tests");
    assert.equal(bundle.plan.projectContextMode, "none");
    assert.deepEqual(calls, []);
    assert.equal(section(bundle, "project-rules-docs")?.status, "skipped");
    assert.equal(section(bundle, "git-project-context")?.status, "skipped");
  });

  test("knowledge search is bounded by the plan knowledge budget", async () => {
    const calls: { limit?: number; query?: string }[] = [];
    const bundle = await buildContext(
      { query: "Implement foo caching", kind: "implement-feature", requestContext: requestContext(), knowledgeQuery: "foo retry" },
      fullDeps({ knowledge: knowledgeProvider({ status: "available", items: [knowledgeItem("k1")], limits: [], unresolved: [] }, calls) }),
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.query, "foo retry");
    assert.equal(calls[0]?.limit, bundle.plan.budgets.knowledgeCandidates);
  });

  test("explore-options helper maps plan budgets and evidence intents without production edits", async () => {
    const bundle = await buildContext({ query: "Explain the flow of foo", requestContext: requestContext() }, fullDeps());
    const mapped = exploreOptionsFromContextPlan(bundle.plan);
    assert.equal(mapped.budgets.maxItems, bundle.plan.budgets.maxItems);
    assert.equal(mapped.budgets.maxModelTokens, bundle.plan.budgets.maxModelTokens);
    assert.ok(Array.isArray(mapped.evidence.requestedEvidence));
    assert.ok(mapped.evidence.context >= 0 && mapped.evidence.context <= 5);
  });
});

describe("composition: code + knowledge + project + static + verification", () => {
  test("refactor plan composes every supplied source and verifies the code claim", async () => {
    const bundle = await buildContext(
      { query: "Refactor foo: who calls it and what breaks if we rename it?", requestContext: requestContext(), changedPaths: ["src/foo.ts"] },
      fullDeps(),
    );
    assert.equal(bundle.plan.taskKind, "refactor-impact");
    assert.equal(bundle.codeEvidence.length, 1);
    assert.equal(bundle.knowledge.length, 1);
    assert.equal(bundle.knowledge[0]?.advisory, true);
    assert.equal(bundle.knowledge[0]?.isCodeTruth, false);
    assert.equal(bundle.projectContext.rules.length, 1);
    assert.equal(bundle.projectContext.recentCommits.length, 1);
    assert.equal(bundle.projectContext.coChange?.partners.length, 1);
    // The only diagnostic is on an unrelated file, so it is filtered out of the bundle.
    assert.equal(bundle.diagnostics.length, 0);
    const codeResult = bundle.verification.results.find((r) => r.claim.target === "foo" && r.kind === "definition");
    assert.equal(codeResult?.status, "supported");
    const knowledgeResult = bundle.verification.results.find((r) => r.kind === "knowledge");
    assert.ok(knowledgeResult);
    assert.notEqual(knowledgeResult?.status, "supported");
    assert.equal(knowledgeResult?.advisory, true);
    assert.equal(bundle.verification.summary.supported, 1);
    assert.notEqual(bundle.coverage.status, "complete-within-scope");
    assert.equal(section(bundle, "tests")?.status, "complete");
  });

  test("complete-within-scope only when every required source completes and claims are supported", async () => {
    // A diagnostic outside the claim range does not contradict it.
    const far = normalizeDiagnostic({ tool: "tsc", kind: "type", severity: "warning", code: "W1", message: "far", file: "src/foo.ts", range: { startLine: 90, startColumn: 1, endLine: 90, endColumn: 2 } });
    assert.ok(far);
    const clean = await buildContext(
      { query: "Refactor foo: who calls it and what breaks?", requestContext: requestContext(), changedPaths: ["src/foo.ts"] },
      fullDeps({
        knowledge: knowledgeProvider({ status: "empty", items: [], limits: [], unresolved: [] }),
        staticDiagnostics: [far],
      }),
    );
    assert.equal(clean.coverage.status, "complete-within-scope");
    assert.deepEqual(clean.coverage.limits, []);
    assert.equal(clean.budget.stopReason, "complete");
  });

  test("diagnostics attach to relevant files and project-wide items; unrelated files are excluded", async () => {
    const bundle = await buildContext(
      { query: "Implement foo support", kind: "implement-feature", requestContext: requestContext() },
      fullDeps({
        staticDiagnostics: [
          diagnostic("src/foo.ts", "relevant"),
          diagnostic("src/unrelated.ts", "unrelated"),
          normalizeDiagnostic({ tool: "tsc", kind: "build", severity: "info", code: "B1", message: "project wide" })!,
        ],
      }),
    );
    assert.deepEqual(bundle.diagnostics.map((d) => d.message).sort(), ["project wide", "relevant"]);
    assert.equal(bundle.diagnosticsByFile["src/foo.ts"]?.length, 1);
    assert.ok(bundle.limits.some((l) => l.includes("static-analysis") && l.includes("excluded")));
  });

  test("blame is fetched only when a blame path is requested", async () => {
    const calls: string[] = [];
    const deps = fullDeps({ project: projectStub(calls) });
    await buildContext({ query: "Review this diff", kind: "review", hasDiff: true, requestContext: requestContext() }, deps);
    assert.ok(!calls.includes("blame"));
    calls.length = 0;
    const bundle = await buildContext(
      { query: "Review this diff", kind: "review", hasDiff: true, requestContext: requestContext(), blamePath: "src/foo.ts" },
      deps,
    );
    assert.ok(calls.includes("blame"));
    assert.equal(bundle.projectContext.blame?.lines.length, 1);
    assert.ok(calls.includes("diff"));
  });
});

describe("advisory knowledge never becomes code truth", () => {
  test("knowledge-only bundle: claim unresolved/advisory, code section unavailable, coverage not complete", async () => {
    const bundle = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext() },
      fullDeps({ codeEvidence: undefined, verifySourceRange: undefined }),
    );
    assert.equal(section(bundle, "code-graph")?.status, "unavailable");
    assert.equal(bundle.codeEvidence.length, 0);
    assert.equal(bundle.knowledge[0]?.isCodeTruth, false);
    assert.equal(bundle.verification.summary.supported, 0);
    const k = bundle.verification.results.find((r) => r.kind === "knowledge");
    assert.equal(k?.status, "unresolved");
    assert.equal(k?.advisory, true);
    assert.notEqual(bundle.coverage.status, "complete-within-scope");
  });

  test("request claims that are knowledge assertions stay unresolved without a code verifier", async () => {
    const claims: VerificationClaimInput[] = [{ id: "kc", kind: "knowledge", target: "foo", statement: "docs say foo is entry" }];
    const bundle = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext(), claims },
      fullDeps({ codeEvidence: codeProvider([]), verifySourceRange: undefined }),
    );
    const kc = bundle.verification.results.find((r) => r.id === "kc");
    assert.equal(kc?.status, "unresolved");
    assert.equal(kc?.advisoryKnowledge, true);
  });
});

describe("source isolation: missing, failing, partial, timeout, cancellation", () => {
  test("missing code provider is a typed unavailable limit; knowledge still proceeds", async () => {
    const bundle = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext() },
      fullDeps({ codeEvidence: undefined }),
    );
    assert.equal(section(bundle, "code-graph")?.status, "unavailable");
    assert.ok(section(bundle, "code-graph")?.limits.some((l) => l.includes("code-graph")));
    assert.equal(bundle.knowledge.length, 1);
    assert.equal(bundle.coverage.status, "partial");
  });

  test("throwing code provider does not stop static, knowledge or verification", async () => {
    const bundle = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext() },
      fullDeps({
        codeEvidence: async () => {
          throw new Error("boom");
        },
        staticDiagnostics: [diagnostic("src/foo.ts")],
      }),
    );
    assert.equal(section(bundle, "code-graph")?.status, "unavailable");
    assert.equal(section(bundle, "static-analysis")?.status, "complete");
    assert.equal(bundle.knowledge.length, 1);
    assert.equal(bundle.verification.results.length, 1); // knowledge claim only
  });

  test("knowledge timeout/unavailable/partial outcomes map to section statuses and others proceed", async () => {
    for (const [outcome, expected] of [
      [{ status: "timeout", detail: "engram client timed out", limits: [], unresolved: [] }, "timeout"],
      [{ status: "unavailable", reason: "client-unavailable", detail: "no client", limits: [], unresolved: ["no client"] }, "unavailable"],
      [{ status: "partial", items: [knowledgeItem("k9")], limits: ["result limit 1 cut 1 entries"], unresolved: ["result limit 1 cut 1 entries"] }, "partial"],
      [{ status: "cancelled", detail: "engram call cancelled", limits: [], unresolved: [] }, "cancelled"],
    ] as const) {
      const bundle = await buildContext(
        { query: "Implement foo", kind: "implement-feature", requestContext: requestContext() },
        fullDeps({ knowledge: knowledgeProvider(outcome as EngramKnowledgeOutcome) }),
      );
      assert.equal(section(bundle, "knowledge-engram")?.status, expected, expected);
      assert.equal(bundle.codeEvidence.length, 1);
      assert.notEqual(bundle.coverage.status, "complete-within-scope");
    }
    const absent = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext() },
      fullDeps({ knowledge: undefined }),
    );
    assert.equal(section(absent, "knowledge-engram")?.status, "unavailable");
  });

  test("partial static result and throwing static provider are isolated", async () => {
    const partial: StaticAnalysisResult = {
      status: "partial",
      tool: "tsc",
      kind: "type",
      diagnostics: [diagnostic("src/foo.ts")],
      parseIssues: [],
      limits: ["max-diagnostics:1"],
      runHash: "h",
      truncated: false,
      totalSeen: 2,
      counts: { total: 1, errors: 1, warnings: 0, infos: 0, notes: 0 },
    };
    const a = await buildContext(
      { query: "Fix the crash in foo", requestContext: requestContext() },
      fullDeps({ staticDiagnostics: async () => partial }),
    );
    assert.equal(section(a, "static-analysis")?.status, "partial");
    assert.equal(a.diagnostics.length, 1);

    const b = await buildContext(
      { query: "Fix the crash in foo", requestContext: requestContext() },
      fullDeps({
        staticDiagnostics: async () => {
          throw new Error("scanner exploded");
        },
      }),
    );
    assert.equal(section(b, "static-analysis")?.status, "unavailable");
    assert.equal(b.codeEvidence.length, 1);
  });

  test("project rules failure does not stop git context (and vice versa)", async () => {
    const bundle = await buildContext(
      { query: "Refactor foo and check impact", requestContext: requestContext(), changedPaths: ["src/foo.ts"] },
      fullDeps({
        project: projectStub([], {
          async discoverProjectRules() {
            throw new Error("rules boom");
          },
        }),
      }),
    );
    assert.equal(section(bundle, "project-rules-docs")?.status, "unavailable");
    assert.equal(section(bundle, "git-project-context")?.status, "complete");
    assert.equal(bundle.projectContext.recentCommits.length, 1);
  });

  test("pre-aborted signal: no source runs, sections cancelled, stop reason cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    let called = 0;
    const bundle = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext(), signal: controller.signal },
      fullDeps({
        codeEvidence: async () => {
          called += 1;
          return { evidence: [symbolEvidence()] };
        },
      }),
    );
    assert.equal(called, 0);
    assert.equal(bundle.budget.stopReason, "cancelled");
    assert.ok(bundle.sections.every((s) => s.status === "cancelled" || s.status === "skipped"));
    assert.equal(bundle.coverage.status, "unknown");
  });

  test("abort between sources: earlier evidence retained, later sections cancelled", async () => {
    const controller = new AbortController();
    const bundle = await buildContext(
      { query: "Explain the flow of foo end to end", requestContext: requestContext(), signal: controller.signal },
      fullDeps({
        codeEvidence: async () => {
          controller.abort();
          return { status: "ok", evidence: [symbolEvidence()], completeness: "complete-within-scope" };
        },
      }),
    );
    // explain-flow order: code-graph first, so code is retained and the rest are cancelled.
    assert.equal(bundle.codeEvidence.length, 1);
    assert.equal(bundle.budget.stopReason, "cancelled");
    assert.equal(section(bundle, "knowledge-engram")?.status, "cancelled");
  });

  test("deadline between sources (injected clock) skips the rest with a deadline stop", async () => {
    let now = 1_000;
    const bundle = await buildContext(
      { query: "Explain the flow of foo end to end", requestContext: requestContext(), deadlineMs: 5_000 },
      fullDeps({
        now: () => now,
        codeEvidence: async () => {
          now = 100_000;
          return { status: "ok", evidence: [symbolEvidence()], completeness: "complete-within-scope" };
        },
      }),
    );
    assert.equal(bundle.codeEvidence.length, 1);
    assert.equal(bundle.budget.stopReason, "deadline-exceeded");
    assert.ok(bundle.sections.slice(1).every((s) => s.status === "skipped"));
  });

  test("hanging source times out per-source and the rest proceeds", async () => {
    const bundle = await buildContext(
      { query: "Explain the flow of foo end to end", requestContext: requestContext(), sourceTimeoutMs: 25 },
      fullDeps({
        codeEvidence: (_req: CodeEvidenceRequest) => new Promise(() => {}),
      }),
    );
    assert.equal(section(bundle, "code-graph")?.status, "timeout");
    assert.equal(bundle.knowledge.length, 1);
    assert.notEqual(bundle.coverage.status, "complete-within-scope");
  });
});

describe("budgets, caps and truncation", () => {
  test("maxItems caps retained evidence, stops later sources, and reports truncation", async () => {
    const evidence = [1, 2, 3, 4, 5].map((n) => symbolEvidence({ id: `e${n}`, name: `fn${n}` }));
    const knowledgeCalls: { limit?: number; query?: string }[] = [];
    const bundle = await buildContext(
      {
        query: "Implement foo",
        kind: "implement-feature",
        requestContext: requestContext(),
        budgetOverrides: { maxItems: 2 },
      },
      fullDeps({
        codeEvidence: codeProvider(evidence),
        knowledge: knowledgeProvider({ status: "available", items: [knowledgeItem("k1")], limits: [], unresolved: [] }, knowledgeCalls),
      }),
    );
    assert.ok(bundle.budget.usedItems <= 2, String(bundle.budget.usedItems));
    assert.equal(bundle.codeEvidence.length, 2);
    assert.equal(bundle.coverage.truncated, true);
    assert.equal(bundle.budget.stopReason, "budget-exhausted");
    assert.ok(bundle.limits.some((l) => l.includes("maxItems") || l.includes("budget")));
    assert.equal(knowledgeCalls.length, 0); // budget exhausted before the knowledge source runs
  });

  test("byte budget bounds estimated usage", async () => {
    const big = textEvidence("big", "src/foo.ts", 1, "x".repeat(5_000));
    const bundle = await buildContext(
      {
        query: "Implement foo",
        kind: "implement-feature",
        requestContext: requestContext(),
        budgetOverrides: { maxModelTokens: 100, maxItems: 24 },
      },
      fullDeps({ codeEvidence: codeProvider([big]) }),
    );
    assert.ok(bundle.budget.usedBytes <= bundle.budget.maxBytes, `${bundle.budget.usedBytes} <= ${bundle.budget.maxBytes}`);
    assert.ok(bundle.budget.estimatedTokens <= bundle.budget.maxModelTokens);
    assert.equal(bundle.coverage.truncated, true);
  });
});

describe("determinism and no input mutation", () => {
  test("frozen inputs are not mutated; repeated builds are deep-equal; ordering is deterministic", async () => {
    const evidence = [textEvidence("z", "src/z.ts", 9, "z"), symbolEvidence({ id: "a" }), textEvidence("m", "src/foo.ts", 3, "m")];
    const deps = fullDeps({ codeEvidence: async () => ({ status: "ok", evidence, completeness: "partial", limits: [], unresolved: ["u1"] }) });
    const request = { query: "Implement foo support", kind: "implement-feature" as const, requestContext: requestContext(), changedPaths: ["src/foo.ts"] };
    const snapshot = JSON.stringify({ q: request.query, cp: request.changedPaths, ev: evidence.map((e) => e.id) });
    deepFreeze(deps as unknown as object);
    deepFreeze(request as unknown as object);
    const first = await buildContext(request, deps);
    const second = await buildContext(request, deps);
    assert.deepEqual(second, first);
    assert.equal(JSON.stringify({ q: request.query, cp: request.changedPaths, ev: evidence.map((e) => e.id) }), snapshot);
    // Deterministic evidence order: by file, then line, then id.
    assert.deepEqual(first.codeEvidence.map((e) => e.id), ["a", "m", "z"]);
  });

  test("claim inputs are copied, never mutated, when verification runs", async () => {
    const claim: VerificationClaimInput = {
      id: "c1",
      kind: "definition",
      target: "foo",
      file: "src/foo.ts",
      range: { startLine: 1, endLine: 2 },
      expectedHash: HASH_A,
      originLabel: "verified-origin",
    };
    const before = JSON.stringify(claim);
    deepFreeze(claim);
    const bundle = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext(), claims: [claim] },
      fullDeps(),
    );
    assert.equal(JSON.stringify(claim), before);
    assert.ok(bundle.verification.results.some((r) => r.id === "c1"));
  });
});

describe("verification stage in the bundle", () => {
  test("stale source contradicts the code claim; conflicts are surfaced", async () => {
    const stale = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext() },
      fullDeps({
        verifySourceRange: () => ({ status: "stale", current: { contentHash: "b".repeat(64), lineCount: 4 }, detail: "content-changed" }),
      }),
    );
    const contradicted = stale.verification.results.find((r) => r.kind === "definition");
    assert.equal(contradicted?.status, "contradicted");

    const conflicting: VerificationClaimInput[] = [
      { id: "a", kind: "definition", target: "foo", file: "src/a.ts", range: { startLine: 1, endLine: 2 }, expectedHash: HASH_A, originLabel: "verified-origin" },
      { id: "b", kind: "definition", target: "foo", file: "src/b.ts", range: { startLine: 1, endLine: 2 }, expectedHash: HASH_A, originLabel: "verified-origin" },
    ];
    const conflicted = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext(), claims: conflicting },
      fullDeps({ codeEvidence: codeProvider([]) }),
    );
    assert.equal(conflicted.verification.summary.conflicted, 2);
    assert.ok(conflicted.verification.results.filter((r) => r.id === "a" || r.id === "b").every((r) => r.status !== "supported"));
  });

  test("error diagnostic on the claim range contradicts even with verified bytes", async () => {
    const bundle = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext() },
      fullDeps({ staticDiagnostics: [diagnostic("src/foo.ts")] }),
    );
    const def = bundle.verification.results.find((r) => r.kind === "definition");
    assert.equal(def?.status, "contradicted");
    assert.equal(def?.staticContradictions.length, 1);
  });

  test("optional verifier client is off by default and advisory-only when supplied", async () => {
    const off = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext() },
      fullDeps({ codeEvidence: codeProvider([symbolEvidence()]) }),
    );
    const offDef = off.verification.results.find((r) => r.kind === "definition");
    assert.equal(offDef?.status, "supported");
    assert.ok(offDef?.modelAssessment === undefined || offDef.modelAssessment.status === "skipped");

    let calls = 0;
    const on = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext() },
      fullDeps({
        codeEvidence: codeProvider([symbolEvidence()]),
        verifierClient: {
          async assessClaim() {
            calls += 1;
            return { verdict: "contradicted", detail: "model disagrees" };
          },
        },
      }),
    );
    const onDef = on.verification.results.find((r) => r.kind === "definition");
    assert.equal(onDef?.status, "supported"); // deterministic result wins
    assert.ok(calls >= 1);
    assert.equal(onDef?.modelAssessment?.verdict, "contradicted");
    assert.equal(onDef?.modelAssessment?.status, "advisory");
  });

  test("provider-supplied claims from code evidence are verified too", async () => {
    const bundle = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext() },
      fullDeps({
        codeEvidence: async () => ({
          status: "ok",
          evidence: [],
          completeness: "complete-within-scope",
          claims: [
            { id: "pc", kind: "definition", target: "foo", file: "src/foo.ts", range: { startLine: 1, endLine: 2 }, expectedHash: HASH_A, originLabel: "verified-origin" },
          ],
        }),
      }),
    );
    assert.equal(bundle.verification.results.find((r) => r.id === "pc")?.status, "supported");
  });
});

describe("production structural adapter (Context Engine over CIE)", () => {
  function fakeStructural(outcome: unknown): StructuralProvider {
    const base = {
      providerName: "cie",
      capabilities: () => ({}) as never,
      open: async () => { throw new Error("unused"); },
      search: async () => outcome as never,
      relationships: async () => outcome as never,
      inspect: async () => outcome as never,
      impact: async () => { throw new Error("unused"); },
      status: async () => { throw new Error("unused"); },
      synchronize: async () => { throw new Error("unused"); },
      snapshot: async () => ({ status: "unsupported", capability: "snapshot", detail: "no" }) as never,
      close: async () => {},
    };
    return base satisfies StructuralProvider;
  }

  test("supported CIE evidence passes through byte-identical and reports the plan to the hook", async () => {
    const calls: ContextEngineCallInfo[] = [];
    const outcome = {
      status: "ok",
      value: { items: [symbolEvidence()], completeness: "complete-within-scope", unresolved: [], limits: [] },
    };
    const provider = withContextEngineStructuralProvider(fakeStructural(outcome), {
      verifySourceRangeFor: () => (req) => ({
        status: "verified",
        contentHash: HASH_A,
        text: "export function foo() { return 1; }\n",
        lineCount: 1,
        ref: { relativePath: req.relativePath, contentHash: HASH_A, startLine: req.startLine, endLine: req.endLine },
      }),
      onContextEngineCall: (info) => calls.push(info),
    });
    assert.equal(provider.providerName, "cie");
    const result = await provider.search(requestContext(), { term: "foo", limit: 10 });
    assert.deepEqual(result, outcome, "supported evidence keeps the provider outcome unchanged");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.operation, "search");
    assert.equal(calls[0]?.query, "foo");
    assert.ok(calls[0]?.taskKind);
    assert.equal(calls[0]?.verification?.supported, 1);
    assert.equal(calls[0]?.verification?.contradicted, 0);
  });

  test("stale CIE evidence is contradicted by the gate and downgraded to partial with a named limit", async () => {
    const outcome = {
      status: "ok",
      value: { items: [symbolEvidence()], completeness: "complete-within-scope", unresolved: [], limits: [] },
    };
    const provider = withContextEngineStructuralProvider(fakeStructural(outcome), {
      verifySourceRangeFor: () => () => ({
        status: "stale",
        stale: { relativePath: "src/foo.ts", reason: "content-changed", detail: "bytes changed" },
        current: { contentHash: "b".repeat(64), lineCount: 2 },
      }),
    });
    const result = await provider.search(requestContext(), { term: "foo", limit: 10 }) as {
      status: string; value: { items: unknown[]; completeness: string; limits: string[] }; limits?: string[];
    };
    assert.equal(result.status, "partial");
    assert.equal(result.value.items.length, 1);
    assert.equal(result.value.completeness, "partial");
    assert.ok(result.value.limits.some((l) => l.startsWith("context-engine:verification-contradicted:")));
    assert.ok((result.limits ?? []).some((l) => l.startsWith("context-engine:")));
  });

  test("without a verifier the provider outcome is delegated unchanged (plan hook still fires)", async () => {
    const calls: ContextEngineCallInfo[] = [];
    const outcome = {
      status: "no-matches",
      value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] },
    };
    const provider = withContextEngineStructuralProvider(fakeStructural(outcome), {
      onContextEngineCall: (info) => calls.push(info),
    });
    const result = await provider.relationships(requestContext(), { kind: "callers", symbol: "foo" } as never);
    assert.deepEqual(result, outcome);
    assert.equal(calls[0]?.operation, "relationships");
    assert.equal(calls[0]?.query, "foo");
    assert.equal(calls[0]?.verification, undefined);
  });
});

describe("provider convenience adapter", () => {
  test("contextEngineFromProviders adapts a StructuralProvider and an Engram client", async () => {
    const searches: { term?: string }[] = [];
    const structural = {
      capabilities: () => ({}) as never,
      open: async () => { throw new Error("unused"); },
      async search(_ctx: unknown, query: { term: string }) {
        searches.push(query);
        return {
          status: "ok",
          value: { items: [symbolEvidence()], completeness: "complete-within-scope", unresolved: [], limits: [] },
        } as never;
      },
      inspect: async () => { throw new Error("unused"); },
      relationships: async () => { throw new Error("unused"); },
      impact: async () => { throw new Error("unused"); },
      status: async () => { throw new Error("unused"); },
      synchronize: async () => { throw new Error("unused"); },
      snapshot: async () => ({ status: "unsupported", capability: "snapshot", detail: "no" }) as never,
      close: async () => {},
    } satisfies StructuralProvider;

    const engine = contextEngineFromProviders({
      structural,
      knowledgeClient: {
        async search() {
          return [{ id: 7, title: "Retry", content: "full retry note", project: "pi-code-intelligence", scope: "project" }];
        },
        async getObservation() {
          return { id: 7, title: "Retry", content: "full retry note", project: "pi-code-intelligence", scope: "project" };
        },
      },
      ...verifiedDeps(),
      testOutcomes: [],
    });
    const bundle = await engine.buildContext({
      query: "foo",
      term: "foo",
      kind: "implement-feature",
      requestContext: requestContext(),
      knowledgeProject: "pi-code-intelligence",
    });
    assert.equal(searches[0]?.term, "foo");
    assert.equal(bundle.codeEvidence.length, 1);
    assert.equal(bundle.knowledge.length, 1);
    assert.equal(bundle.knowledge[0]?.advisory, true);
    assert.equal(bundle.knowledge[0]?.isCodeTruth, false);
  });

  test("structural unsupported outcome maps to an unavailable code section, not fabricated evidence", async () => {
    const structural = {
      capabilities: () => ({}) as never,
      open: async () => { throw new Error("unused"); },
      search: async () => ({ status: "unsupported", capability: "search", detail: "no graph" }) as never,
      inspect: async () => { throw new Error("unused"); },
      relationships: async () => { throw new Error("unused"); },
      impact: async () => { throw new Error("unused"); },
      status: async () => { throw new Error("unused"); },
      synchronize: async () => { throw new Error("unused"); },
      snapshot: async () => ({ status: "unsupported", capability: "snapshot", detail: "no" }) as never,
      close: async () => {},
    } satisfies StructuralProvider;
    const engine = contextEngineFromProviders({ structural, ...verifiedDeps() });
    const bundle = await engine.buildContext({ query: "foo", term: "foo", kind: "implement-feature", requestContext: requestContext() });
    assert.equal(section(bundle, "code-graph")?.status, "unavailable");
    assert.equal(bundle.codeEvidence.length, 0);
  });
});

describe("surface hygiene", () => {
  test("engine module imports no Pi host, fs, shell or network and registers no tools", () => {
    const source = readFileSync(new URL("../../../../lib/intelligence/context/engine.ts", import.meta.url), "utf8");
    assert.doesNotMatch(source, /node:fs|child_process|@earendil-works|registerTool|createTool|fetch\s*\(/);
    assert.doesNotMatch(source, /from\s+["'][^"']*pi\/index/);
    // No tool registrations: engine operation labels (provider methods) are not tool names.
    assert.doesNotMatch(source, /registerTool|name:\s*["'](?:search|explore|recall)["']/);
  });

  test("createContextEngine with no deps yields honest unavailable sections, never fabricated completeness", async () => {
    const bundle = await createContextEngine({}).buildContext({ query: "Implement foo", requestContext: requestContext() });
    assert.equal(bundle.codeEvidence.length, 0);
    assert.equal(bundle.knowledge.length, 0);
    assert.notEqual(bundle.coverage.status, "complete-within-scope");
    assert.ok(bundle.sections.some((s) => s.status === "unavailable"));
  });

  test("engram provider built from a client is used through the engine (real T17 adapter)", async () => {
    const provider = createEngramKnowledgeProvider({
      async search() {
        return [{ id: 1, title: "T", content: "note", project: "p", scope: "project" }];
      },
      async getObservation() {
        return { id: 1, title: "T", content: "full note", project: "p", scope: "project" };
      },
    });
    const bundle = await buildContext(
      { query: "Implement foo", kind: "implement-feature", requestContext: requestContext(), knowledgeProject: "p" },
      fullDeps({ knowledge: provider }),
    );
    assert.equal(bundle.knowledge.length, 1);
    assert.equal(bundle.knowledge[0]?.contentKind, "full");
  });
});
