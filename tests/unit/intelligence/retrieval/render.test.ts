import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { ExploreResult } from "../../../../contracts/tools.ts";
import { EXPLORE_EMPTY_STATEMENT } from "../../../../contracts/tools.ts";
import { formatExploreResult } from "../../../../lib/intelligence/retrieval/render.ts";

/**
 * Model-visible text of `explore` (TOOL_CONTRACTS §3): labeled groups, provenance for graph
 * evidence, explicit limits, and the caveat that an empty result is not proof of absence.
 */

function result(overrides: Partial<ExploreResult> = {}): ExploreResult {
  return {
    outcome: "found",
    query: "How does session refresh work?",
    intent: { shape: "question", mode: "hybrid" },
    groups: [
      {
        group: "primary",
        label: "Primary implementation",
        items: [
          {
            group: "primary",
            kind: "symbol",
            relativePath: "src/session.ts",
            startLine: 10,
            endLine: 12,
            symbol: "refreshSession",
            snippet:
              "export function refreshSession(state: SessionState): SessionState {\n  return { ...state, expiresAt: Date.now() + 60_000 };\n}\n",
            provenance: { provider: "codegraph", operation: "query --json" },
            confidence: "verified",
            freshness: "current",
          },
        ],
      },
      {
        group: "caller",
        label: "Caller",
        items: [
          {
            group: "caller",
            kind: "relation",
            relativePath: "src/middleware.ts",
            startLine: 3,
            endLine: 5,
            symbol: "requireSession",
            relatedSymbol: "refreshSession",
            provenance: { provider: "codegraph", operation: "callers --json" },
            confidence: "inferred",
            freshness: "current",
          },
        ],
      },
      {
        group: "test",
        label: "Test candidate",
        items: [
          {
            group: "test",
            kind: "symbol",
            relativePath: "tests/session.test.ts",
            startLine: 3,
            endLine: 5,
            symbol: "testRefresh",
            provenance: { provider: "codegraph", operation: "callers --json" },
            confidence: "inferred",
            freshness: "current",
          },
        ],
      },
    ],
    coverage: {
      completeness: "complete-within-scope",
      unresolved: [],
      limits: [],
      providers: [
        { name: "codegraph", role: "structural", status: "answered" },
        { name: "ripgrep", role: "textual", status: "answered" },
      ],
      estimatedTokens: 42,
      truncated: false,
      deadlineMs: 30_000,
    },
    ...overrides,
  };
}

describe("formatExploreResult", () => {
  test("renders labeled groups in order with exact ranges and gutter-prefixed source", () => {
    const text = formatExploreResult(result());
    const lines = text.split("\n");
    assert.equal(lines[0], "Primary implementation: src/session.ts:10-12 — refreshSession");
    assert.ok(lines.includes("  10 | export function refreshSession(state: SessionState): SessionState {"));
    assert.ok(lines.includes("  11 |   return { ...state, expiresAt: Date.now() + 60_000 };"));
    assert.ok(lines.includes("Caller: src/middleware.ts:3-5 — requireSession → refreshSession"));
    assert.ok(
      lines.includes("Test candidate: tests/session.test.ts:3-5 — testRefresh (static match, not coverage)"),
    );
    const primaryIndex = lines.findIndex((line) => line.startsWith("Primary implementation: "));
    const callerIndex = lines.findIndex((line) => line.startsWith("Caller: "));
    const testIndex = lines.findIndex((line) => line.startsWith("Test candidate: "));
    assert.ok(primaryIndex < callerIndex && callerIndex < testIndex);
  });

  test("states provenance for graph evidence and never a confidence percentage", () => {
    const text = formatExploreResult(result());
    assert.match(text, /providers: codegraph \(structural\) answered; ripgrep \(textual\) answered/);
    assert.doesNotMatch(text, /\d{1,3}%/, "no invented confidence percentage");
    assert.doesNotMatch(text, /confidence: \d/);
  });

  test("an empty result carries the contract caveat verbatim", () => {
    const text = formatExploreResult(
      result({
        outcome: "empty",
        groups: [],
        coverage: {
          completeness: "partial",
          unresolved: ["the structural index is not initialized; text evidence only"],
          limits: ["structural-index-not-initialized", "item-budget:4"],
          providers: [
            { name: "codegraph", role: "structural", status: "not-initialized" },
            { name: "ripgrep", role: "textual", status: "no-matches" },
          ],
          estimatedTokens: 0,
          truncated: true,
          deadlineMs: 30_000,
        },
      }),
    );
    assert.match(text, /^Result: EMPTY — /m);
    assert.ok(text.includes(EXPLORE_EMPTY_STATEMENT), text);
    assert.match(text, /^Unresolved: the structural index is not initialized; text evidence only$/m);
    assert.match(text, /^Limitations: structural-index-not-initialized$/m);
    assert.match(text, /^Limitations: item-budget:4$/m);
    assert.match(text, /^Coverage: partial; truncated$/m);
    assert.match(text, /^Budget: ~0 model-visible tokens \(estimate, bytes\/4\)$/m);
  });

  test("a denied scope is stated as a denial, not as an empty answer", () => {
    const text = formatExploreResult(
      result({
        outcome: "denied",
        scope: "../outside",
        groups: [],
        message: 'scope "../outside" is not readable (path-escape)',
        coverage: {
          completeness: "unknown",
          unresolved: ["../outside: ../outside escapes the workspace with '..'"],
          limits: [],
          providers: [],
          estimatedTokens: 0,
          truncated: false,
          deadlineMs: 30_000,
        },
      }),
    );
    assert.match(text, /^Denied: scope "\.\.\/outside" is not readable \(path-escape\)$/m);
    assert.match(text, /^Unresolved: \.\.\/outside: .*escapes the workspace/m);
    assert.doesNotMatch(text, /Empty means no matching evidence/);
  });

  test("cancellation, timeout and failure have distinct labels", () => {
    const base = result();
    const cancelled = formatExploreResult({ ...base, outcome: "cancelled", groups: [], message: "the call was cancelled" });
    assert.match(cancelled, /^Cancelled: the call was cancelled$/m);

    const timeout = formatExploreResult({ ...base, outcome: "timeout", groups: [], message: "budget spent" });
    assert.match(timeout, /^Timed out: budget spent$/m);

    const failed = formatExploreResult({ ...base, outcome: "error", groups: [], message: "internal failure" });
    assert.match(failed, /^Error: internal failure$/m);
  });

  test("a stale or ambiguous item is labeled instead of hidden", () => {
    const base = result();
    const primary = base.groups[0]?.items[0];
    assert.ok(primary);
    const text = formatExploreResult({
      ...base,
      groups: [
        { group: "primary", label: "Primary implementation", items: [{ ...primary, confidence: "ambiguous", freshness: "stale" }] },
      ],
      coverage: { ...base.coverage, completeness: "partial", limits: ["stale:src/session.ts:content-changed"] },
    });
    assert.match(text, /\[ambiguous, stale\]$/m);
    assert.match(text, /^Limitations: stale:src\/session\.ts:content-changed$/m);
  });

  test("a non-primary item is a location with its signature and no source text", () => {
    const base = result();
    const text = formatExploreResult({
      ...base,
      groups: [
        {
          group: "contract",
          label: "Contract",
          items: [
            {
              group: "contract",
              kind: "symbol",
              relativePath: "src/types.ts",
              startLine: 1,
              endLine: 3,
              symbol: "SessionResult",
              signature: "interface SessionResult",
              provenance: { provider: "codegraph", operation: "query --json" },
              confidence: "verified",
              freshness: "current",
            },
          ],
        },
      ],
    });
    assert.match(text, /^Contract: src\/types\.ts:1-3 — SessionResult — interface SessionResult$/m);
    assert.doesNotMatch(text, /\| /);
  });

  test("a snippetStartLine before the item range shifts the gutter to the excerpt start", () => {
    const base = result();
    const caller = base.groups[1]?.items[0];
    assert.ok(caller);
    const text = formatExploreResult({
      ...base,
      groups: [
        {
          group: "caller",
          label: "Caller",
          items: [
            {
              ...caller,
              snippetStartLine: 1,
              snippet: 'import { refreshSession } from "./session.ts";\nblank-above\nexport function requireSession(state: SessionState): SessionState {\n  return refreshSession(state);\n}\n',
            },
          ],
        },
      ],
    });
    const lines = text.split("\n");
    assert.ok(lines.includes('  1 | import { refreshSession } from "./session.ts";'), text);
    assert.ok(lines.includes("  4 |   return refreshSession(state);"), text);
    assert.ok(lines.includes("  5 | }"), text);
    assert.doesNotMatch(text, /  3 \| import/, "the gutter never restarts at the item start for an expanded excerpt");
  });

  test("an unproven transitive-caller limit is rendered beside partial coverage", () => {
    const limit = "direct-callers-only:refreshSession; check re-exported bindings for transitive callers";
    const text = formatExploreResult(
      result({
        coverage: {
          completeness: "partial",
          unresolved: [],
          limits: [limit],
          providers: [
            { name: "codegraph", role: "structural", status: "answered" },
            { name: "ripgrep", role: "textual", status: "answered" },
          ],
          estimatedTokens: 42,
          truncated: false,
          deadlineMs: 30_000,
        },
      }),
    );
    assert.match(text, /^Limitations: direct-callers-only:refreshSession; check re-exported bindings for transitive callers$/m);
    assert.match(text, /^Coverage: partial$/m);
    assert.ok(text.includes("Caller: src/middleware.ts:3-5 — requireSession → refreshSession"), text);
  });

  test("a scope is shown so the reader knows what was covered", () => {
    const text = formatExploreResult(result({ scope: "lib" }));
    assert.match(text, /^Scope: lib$/m);
  });
});
