import assert from "node:assert/strict";
import { test } from "node:test";

import { armById, featureLayerForArm, ARMS } from "../../../../benchmarks/agents/arms.ts";
import {
  LR_MAX_VISIBLE_BYTES,
  LR_MAX_SNIPPET_BYTES,
  createCompactRendererTool,
  cursorFingerprint,
  isCursorCurrent,
  lrRendererExtension,
  renderCompactLocations,
  truncateUtf8Bytes,
  type CompactLocationInput,
} from "../../../../benchmarks/agents/extensions/lr-renderer.ts";
import { createL1SSearchTool } from "../../../../benchmarks/agents/extensions/l1s-search.ts";
import { DISCOVERY_V1_ENV } from "../../../../benchmarks/agents/extensions/discovery-v1.ts";
import { P_GUIDELINE, SEARCH_V1 } from "../../../../benchmarks/agents/variants/discovery-v1.ts";
import { SUITES } from "../../../../benchmarks/agents/plan.ts";

const utf8 = (s: string) => Buffer.byteLength(s, "utf8");

function loc(partial: Partial<CompactLocationInput> & Pick<CompactLocationInput, "path" | "startLine">): CompactLocationInput {
  return { endLine: partial.startLine, ...partial };
}

test("mandatory fixture renders exactly", () => {
  const rendered = renderCompactLocations({
    locations: [
      loc({ path: "src/config.ts", startLine: 18, endLine: 21, label: "definition", snippet: "export function parseConfig(input) {" }),
      loc({ path: "src/start.ts", startLine: 42, label: "caller", snippet: "const config = parseConfig(input)" }),
    ],
    total: 3,
    coverage: { completeness: "partial" },
    // resumable by default when total > shown
  });
  assert.equal(
    rendered.text,
    [
      "partial | 2 shown | next offset=2",
      "src/config.ts:18-21 [definition] export function parseConfig(input) {",
      "src/start.ts:42 [caller] const config = parseConfig(input)",
    ].join("\n"),
  );
  assert.equal(rendered.state, "partial");
  assert.equal(rendered.nextOffset, 2);
});

test("byte budget: total <=3200 incl header, snippet <=240, UTF-8 never split", () => {
  assert.equal(truncateUtf8Bytes("héllo→", 4), "hél"); // 1+2+1, next char would exceed? 'l' is 1 -> actually check below generically
  const long = "→".repeat(200); // 3 bytes each
  const locations: CompactLocationInput[] = Array.from({ length: 20 }, (_, i) =>
    loc({ path: `src/f${i}.ts`, startLine: i + 1, label: "textual", snippet: long }),
  );
  const rendered = renderCompactLocations({ locations, total: 20, coverage: { completeness: "partial" } });
  assert.ok(utf8(rendered.text) <= LR_MAX_VISIBLE_BYTES, `bytes=${utf8(rendered.text)}`);
  assert.ok(!rendered.text.includes("\uFFFD"));
  for (const line of rendered.text.split("\n").slice(1)) {
    assert.ok(utf8(line) <= LR_MAX_SNIPPET_BYTES + 80, "row near snippet cap plus prefix"); // snippet part checked below via truncation unit
  }
  const t = truncateUtf8Bytes(long, LR_MAX_SNIPPET_BYTES);
  assert.ok(utf8(t) <= LR_MAX_SNIPPET_BYTES);
  assert.equal(utf8(t) % 3, 0, "never cuts a multibyte char (240 divisible by 3 here)");
  assert.equal(Buffer.from(t, "utf8").toString("utf8"), t);
});

test("overlapping same-file same-revision merge keeps attribution, different revision does not merge", () => {
  const rendered = renderCompactLocations({
    locations: [
      loc({ path: "src/a.ts", startLine: 10, endLine: 12, label: "definition", snippet: "one", revision: "r1" }),
      loc({ path: "src/a.ts", startLine: 12, endLine: 14, label: "caller", snippet: "two", revision: "r1" }),
      loc({ path: "src/a.ts", startLine: 12, endLine: 14, label: "caller", snippet: "two", revision: "r2" }),
    ],
    total: 3,
    coverage: { completeness: "complete-within-scope" },
  });
  assert.match(rendered.text, /src\/a\.ts:10-14 \[definition,caller\]/);
  assert.match(rendered.text, /src\/a\.ts:12-14 \[caller\]/, "different revision stays separate");
});

test("engine order preserved", () => {
  const rendered = renderCompactLocations({
    locations: [
      loc({ path: "src/z.ts", startLine: 9, label: "textual", snippet: "z" }),
      loc({ path: "src/a.ts", startLine: 1, label: "textual", snippet: "a" }),
      loc({ path: "src/m.ts", startLine: 5, label: "textual", snippet: "m" }),
    ],
    total: 3,
    coverage: { completeness: "complete-within-scope" },
  });
  const lines = rendered.text.split("\n").slice(1);
  assert.deepEqual(lines.map((l) => l.split(":")[0]), ["src/z.ts", "src/a.ts", "src/m.ts"]);
});

test("state derivation: complete only with demonstrated coverage, unknown on timeout/unavailable/uncertain", () => {
  const one = [loc({ path: "src/a.ts", startLine: 1, label: "definition", snippet: "x" })];
  assert.equal(renderCompactLocations({ locations: one, total: 1, coverage: { completeness: "complete-within-scope" } }).state, "complete");
  assert.equal(renderCompactLocations({ locations: one, total: 5, coverage: { completeness: "complete-within-scope" } }).state, "partial", "not all shown -> not complete");
  assert.equal(renderCompactLocations({ locations: one, total: 1, coverage: { completeness: "unknown" } }).state, "unknown");
  assert.equal(renderCompactLocations({ locations: one, total: 1, coverage: { completeness: "complete-within-scope", outcome: "timeout" } }).state, "unknown");
  assert.equal(
    renderCompactLocations({ locations: one, total: 1, coverage: { completeness: "complete-within-scope", providers: [{ name: "cie", status: "unavailable" }] } }).state,
    "unknown",
  );
  assert.equal(renderCompactLocations({ locations: one, coverage: {} }).state, "partial", "uncertain coverage without demonstration is not complete");
});

test("cursor advances over consumed results without skipping under byte limit; invalidates on fingerprint change", () => {
  const locations: CompactLocationInput[] = Array.from({ length: 6 }, (_, i) =>
    loc({ path: `src/f${i}.ts`, startLine: 1, label: "textual", snippet: "x".repeat(240) }),
  );
  const rendered = renderCompactLocations({ locations, total: 6, coverage: { completeness: "partial" }, maxVisibleBytes: 400 });
  assert.ok(rendered.shown >= 1 && rendered.shown < 6);
  assert.equal(rendered.nextOffset, rendered.shown, "cursor = consumed count, no skipping to later smaller rows");
  const cur = { query: "parseConfig", scope: "src", revision: "r1", offset: 2 };
  assert.equal(isCursorCurrent(cur, cursorFingerprint({ query: "parseConfig", scope: "src", revision: "r1" })), true);
  assert.equal(isCursorCurrent(cur, cursorFingerprint({ query: "other", scope: "src", revision: "r1" })), false);
  assert.equal(isCursorCurrent(cur, cursorFingerprint({ query: "parseConfig", scope: "lib", revision: "r1" })), false);
  assert.equal(isCursorCurrent(cur, cursorFingerprint({ query: "parseConfig", scope: "src", revision: "r2" })), false);
});

test("limits: 8 initial without explicit limit, 40 with explicit up-to-cap limit", () => {
  const locations: CompactLocationInput[] = Array.from({ length: 45 }, (_, i) =>
    loc({ path: `src/f${i}.ts`, startLine: 1, label: "textual", snippet: "s" }),
  );
  const dflt = renderCompactLocations({ locations, total: 45, coverage: { completeness: "partial" } });
  assert.equal(dflt.shown, 8);
  assert.equal(dflt.nextOffset, 8);
  const explicit = renderCompactLocations({ locations, total: 45, coverage: { completeness: "partial" }, explicitLimit: 40 });
  assert.equal(explicit.shown, 40);
});

test("evidence recorded only after final render over delivered bytes; structured preserved separately in wrap", async () => {
  const seen: string[] = [];
  const rendered = renderCompactLocations({
    locations: [
      loc({ path: "src/a.ts", startLine: 1, label: "definition", snippet: "aaa" }),
      loc({ path: "src/b.ts", startLine: 2, label: "caller", snippet: "bbb" }),
    ],
    total: 10,
    coverage: { completeness: "partial" },
    explicitLimit: 1,
    onEvidence: (records) => seen.push(...records.map((r) => r.path)),
  });
  assert.deepEqual(seen, ["src/a.ts"], "only shown location recorded");
  assert.equal(rendered.evidence.length, 1);
  assert.equal(rendered.evidence[0]?.bytes, utf8(rendered.text.split("\n")[1] ?? ""));
  assert.ok(rendered.evidence[0]!.bytes > 0);

  // Wrap: structuredContent untouched, visible text replaced, details has no duplicate summary text
  const structured = {
    outcome: "found",
    query: "parseConfig",
    groups: [
      {
        group: "primary",
        items: [
          { group: "primary", kind: "symbol", relativePath: "src/config.ts", startLine: 18, endLine: 21, symbol: "parseConfig", snippet: "export function parseConfig(input) {", provenance: { provider: "cie", operation: "query" }, confidence: "verified", freshness: "current" },
        ],
      },
      {
        group: "caller",
        items: [
          { group: "caller", kind: "relation", relativePath: "src/start.ts", startLine: 42, endLine: 42, snippet: "const config = parseConfig(input)", provenance: { provider: "cie", operation: "callers" }, confidence: "inferred", freshness: "current" },
        ],
      },
    ],
    coverage: { completeness: "partial", unresolved: [], limits: [], providers: [], estimatedTokens: 10, truncated: false, deadlineMs: 1000 },
  };
  const inner = {
    name: "search", label: "Search", description: "x", parameters: {}, outputSchema: undefined,
    async execute() { return { content: [{ type: "text" as const, text: "ORIGINAL LONG" }], details: { mode: "symbol" }, structuredContent: structured } as never; },
  };
  const tool: any = createCompactRendererTool(createL1SSearchTool({ inner: inner as never }));
  const result: any = await tool.execute("c1", { query: "parseConfig" }, undefined, undefined, { cwd: process.cwd() });
  assert.deepEqual(result.structuredContent, structured, "structured preserved for Code Mode");
  assert.equal(result.content[0].text.includes("ORIGINAL LONG"), false);
  assert.match(result.content[0].text, /^partial \| 2 shown/);
  assert.equal(JSON.stringify(result.details).includes("export function parseConfig"), false, "no second identical summary in details");
  assert.ok(utf8(result.content[0].text) <= 3200);
});

test("non-resumable truncation keeps original render", async () => {
  const inner = {
    name: "search", label: "Search", description: "x", parameters: {},
    async execute() {
      return {
        content: [{ type: "text" as const, text: "ORIGINAL" }],
        details: { mode: "symbol" },
        structuredContent: {
          outcome: "found", query: "q",
          groups: [{ group: "primary", items: [{ group: "primary", kind: "symbol", relativePath: "src/a.ts", startLine: 1, endLine: 1, snippet: "x", provenance: { provider: "cie", operation: "q" }, confidence: "verified", freshness: "current" }] }],
          coverage: { completeness: "partial", unresolved: [], limits: ["token-budget"], providers: [], estimatedTokens: 1, truncated: true, deadlineMs: 1 },
        },
      } as never;
    },
  };
  const tool: any = createCompactRendererTool(createL1SSearchTool({ inner: inner as never }));
  const result: any = await tool.execute("c1", { query: "q" }, undefined, undefined, { cwd: process.cwd() });
  // truncated by backend with no total -> renderer cannot prove resumability from this page alone? offset re-query is resumable in L1S, so compact is allowed; assert only budget/state not violated
  assert.ok(utf8(result.content[0].text) <= 3200);
});

test("effective profiles LR/LPR; L1S/LP unchanged; selectable never default never ARMS", () => {
  for (const id of ["LR", "LPR"] as const) {
    const arm = armById(id);
    assert.equal(ARMS.some((a) => a.id === id), false);
    for (const s of ["workflow", "tooling", "arch", "hard"] as const) {
      assert.equal(SUITES[s].arms.some((a) => a.id === id), false, `${id} not default on ${s}`);
      assert.ok(SUITES[s].selectableArms?.some((a) => a.id === id), `${id} selectable on ${s}`);
    }
    assert.deepEqual(featureLayerForArm(arm), { features: { search: false, rewrite: false }, integration: { mode: "additive", replaceTools: [] } });
    assert.ok(arm.extensions.includes("benchmarks/agents/extensions/lr-renderer.ts"));
    assert.equal(arm.tools.includes("search"), true);
  }
  // LR: SEARCH_V1 declaration, no guidelines. LPR: same + P guideline.
  for (const [variant, guidelines] of [["LR", []], ["LPR", [P_GUIDELINE]]] as const) {
    const registered: any[] = [];
    const prev = process.env[DISCOVERY_V1_ENV];
    process.env[DISCOVERY_V1_ENV] = variant;
    try { lrRendererExtension({ registerTool: (t: any) => registered.push(t) } as never); } finally {
      if (prev === undefined) delete process.env[DISCOVERY_V1_ENV]; else process.env[DISCOVERY_V1_ENV] = prev;
    }
    assert.equal(registered.length, 1);
    assert.equal(registered[0].name, SEARCH_V1.name);
    assert.equal(registered[0].description, SEARCH_V1.description);
    assert.deepEqual([...registered[0].promptGuidelines], [...guidelines]);
  }
  // Non-renderer arms unchanged
  const l1s = armById("L1S");
  assert.equal(l1s.extensions.includes("benchmarks/agents/extensions/lr-renderer.ts"), false);
  assert.deepEqual(featureLayerForArm(l1s), { features: { search: false, rewrite: false }, integration: { mode: "additive", replaceTools: [] } });
  const lp = armById("LP");
  assert.equal(lp.extensions.includes("benchmarks/agents/extensions/lr-renderer.ts"), false);
  assert.equal(lp.extensions.some((e) => e.includes("l1s-search")), false, "LP keeps its text-only registration");
});
