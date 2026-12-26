import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { validateSearchOperationsInput } from "../../../../lib/pi/tools/search.ts";
import { materializeFixture } from "../../../../benchmarks/retrieval/fixture.ts";
import {
  SEARCH_OPERATION_SCHEMA_BYTES,
  SEARCH_OPERATION_SIX,
  evaluateSearchOperationsSix,
  runExplicitOperationCold,
  runExplicitOperationsCold,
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
      { queries: Array.from({ length: 9 }, () => ({ type: "text", pattern: "a" })) },
      /at most 8 operations/,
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
  // T6a measured: multi-item (1-8) gate-on surface; gate-off bytes unchanged.
  assert.deepEqual(SEARCH_OPERATION_SCHEMA_BYTES, {
    gateOffSchemaBytes: 1959,
    gateOnSchemaBytes: 2447,
    gateOffDescriptionBytes: 1442,
    gateOnDescriptionBytes: 802,
    // T6b outputSchema: gate-off ExploreResult 2720B; gate-on canonical v1 2697B.
    gateOffOutputSchemaBytes: 2720,
    gateOnOutputSchemaBytes: 2697,
  });
  assert.equal(
    SEARCH_OPERATION_SCHEMA_BYTES.gateOnSchemaBytes - SEARCH_OPERATION_SCHEMA_BYTES.gateOffSchemaBytes,
    488,
  );
  assert.equal(
    SEARCH_OPERATION_SCHEMA_BYTES.gateOnDescriptionBytes - SEARCH_OPERATION_SCHEMA_BYTES.gateOffDescriptionBytes,
    -640,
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

test("T6a multi text+glob+directory in one call: consolidated once, CIE-cold, measured bytes", async () => {
  const fx = await materializeFixture();
  try {
    const multi = await runExplicitOperationsCold(fx.root, [
      { type: "text", pattern: "retryBudget" },
      { type: "glob", pattern: "src/session/*.ts" },
      { type: "directory", path: "src/session" },
    ]);
    assert.equal(multi.structuralCalls, 0, "no structural lane, no CIE call");
    assert.match(multi.text, /Q1/, multi.text);
    assert.match(multi.text, /Q2/, multi.text);
    assert.match(multi.text, /Q3/, multi.text);
    assert.ok(multi.text.includes("src/session/refresh.ts"), multi.text);
    // The session file is delivered once as evidence and once as a path entry per lane that
    // named it — never as a fabricated range for the glob/directory lanes.
    assert.doesNotMatch(multi.text, /src\/session\/refresh\.ts:\d+-\d+ \[Q2/, multi.text);
    assert.equal(existsSync(join(fx.root, ".codegraph")), false, "multi text/glob/directory builds no CIE index");
    console.log("T6a multi cold measurements:", JSON.stringify({ bytes: multi.bytes, estimatedTokens: multi.estimatedTokens, structuralCalls: multi.structuralCalls }));
  } finally {
    fx.cleanup();
  }
});

test("ops on Unicode/spaces, dotfiles and nested .gitignore (repo fixture): measured parity and gaps, CIE-cold", async () => {
  const fx = await materializeFixture();
  try {
    const write = (rel: string, body: string): void => {
      const abs = join(fx.root, rel);
      mkdirSync(join(abs, ".."), { recursive: true });
      writeFileSync(abs, body, "utf8");
    };
    write("parity/résumé café.txt", "t5needle unicode\n");
    write("parity/.hidden.txt", "t5needle hidden\n");
    write("parity/ignored.log", "t5needle ignored\n");
    write("parity/.gitignore", "*.log\n");
    write("parity/sub/nested-ignored.txt", "t5needle nested ignored\n");
    write("parity/sub/.gitignore", "nested-ignored.txt\n");
    write("parity/sub/kept.txt", "t5needle kept\n");
    mkdirSync(join(fx.root, "parity/empty"), { recursive: true });
    const files = (items: readonly { file: string }[]): string[] => items.map((i) => i.file).sort();

    // Text pattern-only routes to the native host grep (as query-first quoted literal does):
    // in this git fixture it finds dotfiles and Unicode/space paths and respects both the
    // root and the nested .gitignore.
    const text = await runExplicitOperationCold(fx.root, { type: "text", pattern: "t5needle" });
    assert.equal(text.structuralCalls, 0);
    assert.ok(files(text.items).includes("parity/résumé café.txt"), text.text);
    assert.ok(files(text.items).includes("parity/.hidden.txt"), "native grep includes dotfiles");
    assert.ok(files(text.items).includes("parity/sub/kept.txt"), text.text);
    assert.ok(!files(text.items).includes("parity/ignored.log"), "root .gitignore respected");
    assert.ok(!files(text.items).includes("parity/sub/nested-ignored.txt"), "nested .gitignore respected");

    // Text with an option routes to the ripgrep provider (as query-first text options do):
    // same ignore behavior, but the provider default also excludes dotfiles.
    const textOpt = await runExplicitOperationCold(fx.root, { type: "text", pattern: "t5needle", limit: 50 });
    assert.equal(textOpt.structuralCalls, 0);
    assert.ok(files(textOpt.items).includes("parity/résumé café.txt"), textOpt.text);
    assert.ok(!files(textOpt.items).includes("parity/.hidden.txt"), "provider excludes hidden (both forms)");
    assert.ok(!files(textOpt.items).includes("parity/ignored.log"), textOpt.text);
    assert.ok(!files(textOpt.items).includes("parity/sub/nested-ignored.txt"), textOpt.text);

    // Glob pattern-only routes to native find (as query-first does): dotfiles in,
    // root and nested ignores out.
    const glob = await runExplicitOperationCold(fx.root, { type: "glob", pattern: "parity/**/*.txt" });
    assert.equal(glob.structuralCalls, 0);
    assert.ok(files(glob.items).includes("parity/résumé café.txt"), glob.text);
    assert.ok(files(glob.items).includes("parity/.hidden.txt"), glob.text);
    assert.ok(files(glob.items).includes("parity/sub/kept.txt"), glob.text);
    assert.ok(!files(glob.items).includes("parity/sub/nested-ignored.txt"), "native find respects nested .gitignore");

    // Glob WITH an option routes to the bounded walker: it now respects root and nested
    // .gitignore like native find. Directory keeps native-ls parity (below).
    const globOpt = await runExplicitOperationCold(fx.root, { type: "glob", pattern: "parity/**/*.txt", limit: 50 });
    assert.equal(globOpt.structuralCalls, 0);
    assert.ok(!files(globOpt.items).includes("parity/sub/nested-ignored.txt"), `walker must respect nested .gitignore: ${globOpt.text}`);
    assert.ok(files(globOpt.items).includes("parity/sub/kept.txt"), globOpt.text);
    const dir = await runExplicitOperationCold(fx.root, { type: "directory", path: "parity" });
    assert.equal(dir.structuralCalls, 0);
    assert.ok(files(dir.items).includes("parity/ignored.log"), "directory lists ignored entries (ls parity; gap vs find/grep)");
    assert.ok(files(dir.items).includes("parity/.hidden.txt"), dir.text);
    assert.ok(files(dir.items).includes("parity/sub/"), dir.text);
    assert.ok(!files(dir.items).some((f) => f.includes("nested-ignored")), "directory is immediate-only");
    const empty = await runExplicitOperationCold(fx.root, { type: "directory", path: "parity/empty" });
    assert.equal(empty.structuralCalls, 0);
    assert.match(empty.text, /No entries found/, empty.text);
    assert.equal(existsSync(join(fx.root, ".codegraph")), false, "no CIE index built by any op above");
  } finally {
    fx.cleanup();
  }
});

const codegraphAvailable = spawnSync("codegraph", ["--version"], { stdio: "ignore" }).status === 0;

test(
  "offline six-query comparison vs query-first A (existing retrieval fixture, no model calls)",
  { skip: codegraphAvailable ? false : "external codegraph CLI unavailable (same dependency as Stage A retrieval arm A)" },
  async () => {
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
  },
);
