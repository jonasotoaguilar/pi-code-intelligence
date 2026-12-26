import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { validateSearchOperationsInput } from "../../../../lib/pi/tools/search.ts";
import { materializeFixture } from "../../../../benchmarks/retrieval/fixture.ts";
import {
  SEARCH_OPERATION_SCHEMA_BYTES,
  SEARCH_OPERATION_SIX,
  evaluateSearchOperationsSix,
  runExplicitOperationCold,
} from "../../../../benchmarks/retrieval/search-operations.ts";

test("six-query mappings are deterministic, cover q01/q04/q09/q11/q14/q18, and validate", () => {
  assert.deepEqual(SEARCH_OPERATION_SIX.map((c) => c.queryId), [
    "q01-locate-refresh-session",
    "q04-literal-protocol",
    "q09-impact-callers-refresh",
    "q11-code2test-validate",
    "q14-config-key",
    "q18-no-gold-refund",
  ]);
  for (const c of SEARCH_OPERATION_SIX) {
    assert.equal(validateSearchOperationsInput({ queries: [c.op] }), undefined, c.queryId);
  }
  assert.deepEqual(SEARCH_OPERATION_SIX.map((c) => c.op.type), [
    "symbol", "text", "symbol", "symbol", "text", "text",
  ]);
});

test("selector/discriminant validation refuses bad ops by field name", () => {
  const bad: Array<[unknown, RegExp]> = [
    [{ queries: [{ type: "flow", name: "x" }] }, /not an implemented operation/],
    [{ queries: [{ type: "text", pattern: "x", name: "y" }] }, /"queries\[0\]\.name" is not allowed for type "text"/],
    [{ queries: [{ type: "symbol", name: "x", pattern: "y" }] }, /"queries\[0\]\.pattern" is not allowed for type "symbol"/],
    [{ queries: [{ type: "glob", pattern: "x", regex: true }] }, /"queries\[0\]\.regex" is not allowed for type "glob"/],
    [{ queries: [{ type: "directory", path: "src", pattern: "x" }] }, /not allowed for type "directory"/],
    [{ queries: [{ type: "text" }] }, /"queries\[0\]\.pattern" is required/],
    [{ queries: [{ type: "symbol", name: "" }] }, /non-empty string/],
    [{ queries: [{ type: "symbol", name: "x", relations: ["flow"] }] }, /unsupported relation "flow"/],
    [
      { queries: [{ type: "text", pattern: "a" }, { type: "glob", pattern: "b" }] },
      /exactly one operation/,
    ],
    [{ queries: [{ type: "text", pattern: "x" }], query: "y" }, /"query" is not allowed/],
    [{ bogus: 1 }, /"queries" is required|"bogus" is not allowed/],
  ];
  for (const [params, pattern] of bad) {
    assert.match(validateSearchOperationsInput(params) ?? "", pattern, JSON.stringify(params));
  }
});

test("gate-on serialized schema/description bytes are measured exactly", () => {
  // Actual JSON of the registered tool parameters + description, UTF-8 bytes.
  assert.deepEqual(SEARCH_OPERATION_SCHEMA_BYTES, {
    gateOffSchemaBytes: 1959,
    gateOnSchemaBytes: 2423,
    gateOffDescriptionBytes: 1442,
    gateOnDescriptionBytes: 749,
  });
  assert.equal(
    SEARCH_OPERATION_SCHEMA_BYTES.gateOnSchemaBytes - SEARCH_OPERATION_SCHEMA_BYTES.gateOffSchemaBytes,
    464,
  );
  assert.equal(
    SEARCH_OPERATION_SCHEMA_BYTES.gateOnDescriptionBytes - SEARCH_OPERATION_SCHEMA_BYTES.gateOffDescriptionBytes,
    -693,
  );
});

test("text/glob/directory ops are CIE-cold: no structural call and no index created", async () => {
  const fx = await materializeFixture();
  try {
    const text = await runExplicitOperationCold(fx.root, { type: "text", pattern: "retryBudget" });
    assert.ok(text.items.length > 0, text.text);
    assert.equal(text.structuralCalls, 0);
    const glob = await runExplicitOperationCold(fx.root, { type: "glob", pattern: "src/session/*.ts" });
    assert.ok(glob.items.some((i) => i.file === "src/session/refresh.ts"), glob.text);
    assert.equal(glob.structuralCalls, 0);
    const dir = await runExplicitOperationCold(fx.root, { type: "directory", path: "src/session" });
    assert.ok(dir.items.some((i) => i.file === "src/session/refresh.ts"), dir.text);
    assert.equal(dir.structuralCalls, 0);
    assert.equal(existsSync(join(fx.root, ".codegraph")), false, "no CIE index built");
  } finally {
    fx.cleanup();
  }
});

test("offline six-query comparison vs query-first A (existing retrieval fixture, no model calls)", async () => {
  const fx = await materializeFixture();
  try {
    const results = await evaluateSearchOperationsSix(fx.root);
    const byId = new Map(results.map((r) => [r.queryId, r]));
    console.log("T5 six-query measurements:", JSON.stringify(results, null, 2));

    const q01 = byId.get("q01-locate-refresh-session")!;
    assert.equal(q01.opsRangeRecall10, 1);
    assert.equal(q01.opsFileRecall10, 1);
    assert.equal(q01.opsOutcome, "found");

    const q04 = byId.get("q04-literal-protocol")!;
    assert.equal(q04.opsRangeRecall10, 1, "both protocol sites found by literal text op");
    assert.ok(q04.opsRangePrecision10 < 1, "README prose hit is a false positive at range level");
    assert.ok(q04.opsRangePrecision10 >= 0.5);

    const q09 = byId.get("q09-impact-callers-refresh")!;
    assert.equal(q09.opsRangeRecall10, 1, "callers op reaches all four gold ranges in top 10");

    const q11 = byId.get("q11-code2test-validate")!;
    // The symbol+tests op must resolve the calls inside both gold `it` blocks (the
    // test file's line-1 import alone is not a match); same semantics as the
    // query-first tests question and arm A.
    assert.equal(q11.opsRangeRecall10, 1, JSON.stringify(q11));
    assert.equal(q11.opsFileRecall10, 1);
    assert.equal(q11.note, undefined);
    assert.ok(q11.aRangeRecall10 > 0, `A=${String(q11.aRangeRecall10)}`);

    const q14 = byId.get("q14-config-key")!;
    assert.equal(q14.opsRangeRecall10, 1);
    assert.ok(q14.opsRangePrecision10 < 1 && q14.opsRangePrecision10 >= 0.3);

    const q18 = byId.get("q18-no-gold-refund")!;
    assert.equal(q18.opsItems, 0);
    assert.equal(q18.opsAbstention, "correct");
    assert.equal(q18.aAbstention, "correct");

    for (const r of results) {
      assert.ok(r.opsRangeRecall10 >= 0 && r.opsRangeRecall10 <= 1, r.queryId);
      assert.ok(Number.isFinite(r.opsRangePrecision10), r.queryId);
    }
  } finally {
    fx.cleanup();
  }
});
