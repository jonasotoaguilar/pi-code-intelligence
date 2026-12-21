import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  computeRunHash,
  dedupeDiagnostics,
  diagnosticKey,
  diagnosticsForRange,
  filterDiagnostics,
  groupByFile,
  mergeDiagnostics,
  normalizeDiagnostic,
  normalizeWorkspaceRelativePath,
  parseEslintJson,
  parseEslintText,
  parseSarif,
  parseStaticAnalysisText,
  parseTestFailureText,
  parseTypeScriptDiagnostics,
  sortDiagnostics,
  type StaticDiagnostic,
} from "../../../../lib/intelligence/context/static-analysis.ts";

/**
 * T15 / S8 (P3): normalized Static Analysis diagnostics adapter.
 * Pure parsers over synthetic strings only — no tool execution, no fs, no network.
 */

const keys = (diags: readonly StaticDiagnostic[]): string[] => diags.map((d) => diagnosticKey(d));

describe("tsc parser", () => {
  test("non-pretty located, project-wide, and multiline continuation", () => {
    const out = [
      "src/b.ts(4,2): error TS2322: Type 'number' is not assignable to type 'string'.",
      "src/a.ts(1,10): error TS2552: Cannot find name 'foo'. Did you mean 'bar'?",
      "  The expected type comes from property 'x'.",
      "error TS2688: Cannot find type definition file for 'node'.",
    ].join("\n");
    const r = parseTypeScriptDiagnostics(out);
    assert.equal(r.status, "complete");
    assert.equal(r.tool, "tsc");
    assert.equal(r.kind, "type");
    assert.equal(r.diagnostics.length, 3);
    const [a, b, proj] = r.diagnostics; // canonical sort: a.ts before b.ts before no-file
    assert.deepEqual(a?.file, "src/a.ts");
    assert.deepEqual(a?.range, { startLine: 1, startColumn: 10, endLine: 1, endColumn: 10 });
    assert.equal(a?.severity, "error");
    assert.equal(a?.code, "TS2552");
    assert.match(a?.message ?? "", /Did you mean 'bar'/);
    assert.match(a?.message ?? "", /expected type comes from/); // indented continuation kept
    assert.equal(b?.code, "TS2322");
    assert.equal(proj?.file, undefined);
    assert.equal(proj?.range, undefined);
    assert.equal(proj?.code, "TS2688");
    assert.equal(r.counts.errors, 3);
    assert.ok(r.runHash.length >= 32);
    assert.ok(r.diagnostics.every((d) => d.runHash === r.runHash));
  });

  test("pretty output with source excerpt, ANSI, and footer", () => {
    const out = [
      "\u001b[96msrc/a.ts\u001b[0m:\u001b[93m3\u001b[0m:\u001b[93m7\u001b[0m - \u001b[91merror\u001b[0m\u001b[90m TS2322: \u001b[0mType 'number' is not assignable.",
      "",
      "\u001b[7m3\u001b[0m const x: string = 1;",
      "\u001b[91m  ~~~\u001b[0m",
      "",
      "Found 1 error in src/a.ts:3",
    ].join("\n");
    const r = parseTypeScriptDiagnostics(out);
    assert.equal(r.status, "complete");
    assert.equal(r.diagnostics.length, 1);
    assert.equal(r.diagnostics[0]?.file, "src/a.ts");
    assert.deepEqual(r.diagnostics[0]?.range, { startLine: 3, startColumn: 7, endLine: 3, endColumn: 7 });
    assert.equal(r.diagnostics[0]?.code, "TS2322");
    assert.doesNotMatch(r.diagnostics[0]?.message ?? "", /~~~/); // excerpt not folded into message
    assert.deepEqual(r.parseIssues, []);
  });

  test("pretty footer count mismatch downgrades to partial", () => {
    const out = "src/a.ts:3:7 - error TS2322: broken.\n\nFound 2 errors in src/a.ts:3\n";
    const r = parseTypeScriptDiagnostics(out);
    assert.equal(r.status, "partial");
    assert.equal(r.diagnostics.length, 1);
    assert.ok(r.parseIssues.some((i) => i.code === "count-mismatch"));
  });

  test("empty output: clean only with successful exit, unknown otherwise", () => {
    const clean = parseTypeScriptDiagnostics("", { exitCode: 0 });
    assert.equal(clean.status, "complete");
    assert.equal(clean.diagnostics.length, 0);
    const unknown = parseTypeScriptDiagnostics("  \n", {});
    assert.equal(unknown.status, "unknown");
    assert.equal(unknown.diagnostics.length, 0);
    const failed = parseTypeScriptDiagnostics("", { exitCode: 2 });
    assert.equal(failed.status, "unknown");
  });

  test("malformed lines become typed parse issues, never throw, never silently clean", () => {
    const r = parseTypeScriptDiagnostics("total garbage\nsrc/a.ts(1,1): error TS1000: real\n");
    assert.equal(r.status, "partial");
    assert.equal(r.diagnostics.length, 1);
    assert.equal(r.parseIssues[0]?.code, "unrecognized-line");
    assert.equal(r.parseIssues[0]?.line, 1);
    const only = parseTypeScriptDiagnostics("garbage only");
    assert.equal(only.status, "unknown");
    assert.equal(only.diagnostics.length, 0);
  });
});

describe("eslint-style parsers", () => {
  test("unix lines with and without rule", () => {
    const out = [
      "/ws/src/a.ts:10:5: error Unexpected var, use let or const instead (no-var)",
      "src/b.ts:2:1: warning 'x' is defined but never used",
    ].join("\n");
    const r = parseEslintText(out, { workspaceRoot: "/ws" });
    assert.equal(r.status, "complete");
    assert.equal(r.kind, "lint");
    assert.equal(r.tool, "eslint");
    const [a, b] = r.diagnostics;
    assert.equal(a?.file, "src/a.ts");
    assert.deepEqual(a?.range, { startLine: 10, startColumn: 5, endLine: 10, endColumn: 5 });
    assert.equal(a?.severity, "error");
    assert.equal(a?.rule, "no-var");
    assert.equal(b?.severity, "warning");
    assert.equal(b?.rule, undefined);
  });

  test("compact lines", () => {
    const out = "src/a.ts: line 10, col 5, Error - Unexpected var (no-var)\nsrc/a.ts: line 11, col 1, Warning - unused (no-unused-vars)";
    const r = parseEslintText(out);
    assert.equal(r.status, "complete");
    assert.deepEqual(keys(r.diagnostics).length, 2);
    assert.equal(r.diagnostics[0]?.rule, "no-var");
    assert.equal(r.diagnostics[0]?.severity, "error");
    assert.equal(r.diagnostics[1]?.severity, "warning");
  });

  test("stylish with file headers and summary", () => {
    const out = [
      "src/a.ts",
      "  10:5   error    Unexpected var   no-var",
      "  12:1   warning  'y' is unused    no-unused-vars",
      "",
      "src/b.ts",
      "   1:1   error    Missing semicolon   semi",
      "",
      "✖ 3 problems (2 errors, 1 warning)",
    ].join("\n");
    const r = parseEslintText(out);
    assert.equal(r.status, "complete");
    assert.equal(r.diagnostics.length, 3);
    assert.equal(r.diagnostics[0]?.file, "src/a.ts");
    assert.equal(r.diagnostics[0]?.rule, "no-var");
    assert.match(r.diagnostics[0]?.message ?? "", /Unexpected var/);
    assert.equal(r.diagnostics[2]?.file, "src/b.ts");
    assert.equal(r.diagnostics[2]?.rule, "semi");
  });

  test("stylish summary mismatch is partial", () => {
    const out = "src/a.ts\n  1:1  error  boom  no-var\n\n✖ 5 problems (5 errors, 0 warnings)\n";
    const r = parseEslintText(out);
    assert.equal(r.status, "partial");
    assert.ok(r.parseIssues.some((i) => i.code === "count-mismatch"));
  });

  test("JSON formatter output", () => {
    const json = JSON.stringify([
      {
        filePath: "/ws/src/a.ts",
        messages: [
          { line: 10, column: 5, endLine: 10, endColumn: 9, severity: 2, message: "Unexpected var.", ruleId: "no-var" },
          { line: 12, column: 1, severity: 1, message: "'y' is unused.", ruleId: "no-unused-vars" },
          { line: 1, column: 1, severity: 0, message: "ignored-ish info", ruleId: null },
        ],
      },
      { filePath: "/ws/src/empty.ts", messages: [] },
    ]);
    const r = parseEslintJson(json, { workspaceRoot: "/ws" });
    assert.equal(r.status, "complete");
    assert.equal(r.diagnostics.length, 3);
    const byCode = (code: string) => r.diagnostics.find((d) => d.code === code);
    assert.equal(byCode("no-var")?.severity, "error");
    assert.deepEqual(byCode("no-var")?.range, { startLine: 10, startColumn: 5, endLine: 10, endColumn: 9 });
    assert.equal(byCode("no-unused-vars")?.severity, "warning");
    const info = r.diagnostics.find((d) => d.message === "ignored-ish info");
    assert.equal(info?.severity, "info");
    assert.equal(info?.rule, undefined);
    assert.deepEqual(parseEslintJson("[]").diagnostics, []);
    assert.equal(parseEslintJson("[]").status, "complete");
    const bad = parseEslintJson("{not json");
    assert.equal(bad.status, "unknown");
    assert.equal(bad.parseIssues[0]?.code, "invalid-json");
  });
});

describe("SARIF parser", () => {
  const sarif = (over: Record<string, unknown> = {}): unknown => ({
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "ESLint",
            version: "9.0.0",
            rules: [
              { id: "no-var", defaultConfiguration: { level: "warning" } },
              { id: "ts/no-floating-promises", defaultConfiguration: { level: "error" } },
            ],
          },
        },
        results: [
          {
            ruleId: "no-var",
            level: "error",
            message: { text: "Unexpected var." },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: "src/a.ts" },
                  region: { startLine: 10, startColumn: 5, endLine: 10, endColumn: 8 },
                },
              },
            ],
            relatedLocations: [
              {
                id: 1,
                message: { text: "declaration here" },
                physicalLocation: {
                  artifactLocation: { uri: "src/a.ts" },
                  region: { startLine: 1, startColumn: 1 },
                },
              },
            ],
          },
          {
            ruleId: "ts/no-floating-promises", // level from rule default
            message: { text: "Promise not handled." },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: "file:///ws/src/b.ts" },
                  region: { startLine: 3 },
                },
              },
            ],
          },
        ],
      },
    ],
    ...over,
  });

  test("valid SARIF: levels, ranges, related, rule defaults, file:// relativized", () => {
    const r = parseSarif(sarif(), { workspaceRoot: "/ws" });
    assert.equal(r.status, "complete");
    assert.equal(r.tool, "ESLint");
    assert.equal(r.toolVersion, "9.0.0");
    assert.equal(r.kind, "lint");
    assert.equal(r.diagnostics.length, 2);
    const [a, b] = r.diagnostics;
    assert.equal(a?.severity, "error");
    assert.equal(a?.rule, "no-var");
    assert.deepEqual(a?.range, { startLine: 10, startColumn: 5, endLine: 10, endColumn: 8 });
    assert.equal(a?.related?.length, 1);
    assert.equal(a?.related?.[0]?.message, "declaration here");
    assert.deepEqual(a?.related?.[0]?.range, { startLine: 1, startColumn: 1, endLine: 1, endColumn: 1 });
    assert.equal(b?.severity, "error"); // from rule defaultConfiguration
    assert.equal(b?.file, "src/b.ts");
    assert.deepEqual(b?.range, { startLine: 3, startColumn: 1, endLine: 3, endColumn: 1 });
  });

  test("SARIF from a security tool maps kind=security and note level", () => {
    const doc = sarif();
    const run = ((doc as { runs: Record<string, unknown>[] }).runs[0] as Record<string, unknown>);
    run.tool = { driver: { name: "CodeQL", version: "2.20.0" } };
    const results = run.results as Record<string, unknown>[];
    results[0]!.level = "note";
    const r = parseSarif(doc, { workspaceRoot: "/ws" });
    assert.equal(r.kind, "security");
    assert.equal(r.diagnostics.find((d) => d.file === "src/a.ts")?.severity, "note");
  });

  test("malformed SARIF: bad json, wrong shape, unsupported version, partial results", () => {
    const badJson = parseSarif("{ nope");
    assert.equal(badJson.status, "unknown");
    assert.equal(badJson.parseIssues[0]?.code, "invalid-json");

    const wrongShape = parseSarif(JSON.stringify({ hello: "world" }));
    assert.equal(wrongShape.status, "unknown");
    assert.ok(wrongShape.parseIssues.some((i) => i.code === "invalid-sarif"));

    const v3 = sarif({ version: "3.0.0" });
    const rv = parseSarif(v3);
    assert.equal(rv.status, "partial");
    assert.ok(rv.parseIssues.some((i) => i.code === "unsupported-version"));
    assert.equal(rv.diagnostics.length, 2); // still recovered, honestly labelled

    const doc = sarif();
    const run = ((doc as { runs: Record<string, unknown>[] }).runs[0] as Record<string, unknown>);
    (run.results as Record<string, unknown>[])[0] = { ruleId: "x" }; // no message/location
    const rp = parseSarif(doc);
    assert.equal(rp.status, "partial");
    assert.equal(rp.diagnostics.length, 2); // broken result kept (message placeholder), not dropped
    assert.ok(rp.parseIssues.some((i) => i.code === "invalid-result"));

    const empty = parseSarif({ version: "2.1.0", runs: [{ tool: { driver: { name: "x" } }, results: [] }] });
    assert.equal(empty.status, "complete");
    assert.equal(empty.diagnostics.length, 0);
  });

  test("SARIF string input parses; never throws on odd inputs", () => {
    assert.equal(parseSarif(JSON.stringify(sarif())).diagnostics.length, 2);
    for (const v of [null, undefined, 42, "text", [], { runs: "no" }] as unknown[]) {
      const r = parseSarif(v);
      assert.ok(r.status === "unknown" || r.status === "partial");
      assert.ok(Array.isArray(r.diagnostics));
    }
  });
});

describe("test failure summary parser", () => {
  test("FAIL lines with continuation become test diagnostics; PASS excluded", () => {
    const out = [
      "PASS  tests/ok.test.ts",
      "FAIL  tests/broken.test.ts",
      "  expect(x).toBe(2) — received 1",
      "FAIL  tests/other.test.ts (3 assertions)",
      "  first failure detail",
    ].join("\n");
    const r = parseTestFailureText(out);
    assert.equal(r.status, "complete");
    assert.equal(r.kind, "test");
    assert.equal(r.diagnostics.length, 2);
    assert.equal(r.diagnostics[0]?.file, "tests/broken.test.ts");
    assert.match(r.diagnostics[0]?.message ?? "", /received 1/);
    assert.equal(r.diagnostics[1]?.file, "tests/other.test.ts");
    assert.equal(r.diagnostics[1]?.severity, "error");
  });
});

describe("normalization, dedupe, caps, sort, merge, filter/query", () => {
  const mk = (over: Partial<StaticDiagnostic>): StaticDiagnostic =>
    normalizeDiagnostic({
      source: "unit",
      tool: "eslint",
      kind: "lint",
      severity: "error",
      code: "no-var",
      message: "Unexpected var.",
      file: "src/a.ts",
      range: { startLine: 10, startColumn: 5, endLine: 10, endColumn: 5 },
      runHash: "r",
      ...over,
    });

  test("canonical sort is order-independent and dedupe is by key", () => {
    const a = mk({});
    const b = mk({ file: "src/b.ts", range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 1 } });
    const c = mk({ severity: "warning", code: "semi", message: "Missing semicolon." });
    const once = dedupeDiagnostics([b, a, c, a, b]);
    const twice = dedupeDiagnostics([c, b, a]);
    assert.deepEqual(keys(once), keys(twice));
    assert.equal(once.length, 3);
    assert.deepEqual(keys(sortDiagnostics([c, b, a])), keys(once));
  });

  test("caps: maxDiagnostics truncates with flag and exact totalSeen", () => {
    const lines = Array.from({ length: 5 }, (_, i) => `src/a.ts:${i + 1}:1: error m${i} (r${i})`).join("\n");
    const r = parseEslintText(lines, { maxDiagnostics: 2 });
    assert.equal(r.diagnostics.length, 2);
    assert.equal(r.truncated, true);
    assert.equal(r.totalSeen, 5);
    assert.ok(r.limits.some((l) => /cap/i.test(l)));
    assert.equal(r.status, "partial"); // capped != complete
  });

  test("message truncation is flagged and bounded", () => {
    const long = "x".repeat(5000);
    const d = normalizeDiagnostic(mk({ message: long }), { maxMessageLength: 100 });
    assert.equal(d.message.length, 100);
    assert.equal(d.truncated, true);
    const normal = normalizeDiagnostic(mk({}), {});
    assert.equal(normal.truncated, false);
  });

  test("range normalization: defaults end=start, clamps inverted end, drops invalid start", () => {
    const d1 = normalizeDiagnostic(mk({ range: { startLine: 5, startColumn: 2 } as never }), {});
    assert.deepEqual(d1.range, { startLine: 5, startColumn: 2, endLine: 5, endColumn: 2 });
    const d2 = normalizeDiagnostic(
      mk({ range: { startLine: 5, startColumn: 9, endLine: 5, endColumn: 2 } }),
      {},
    );
    assert.deepEqual(d2.range, { startLine: 5, startColumn: 9, endLine: 5, endColumn: 9 });
    const d3 = normalizeDiagnostic(
      mk({ range: { startLine: 0, startColumn: 1, endLine: 1, endColumn: 1 } }),
      {},
    );
    assert.equal(d3.range, undefined);
  });

  test("mergeDiagnostics dedupes within a tool but keeps distinct tools", () => {
    const a = mk({});
    const otherTool = mk({ tool: "tsc", kind: "type", code: "TS1" });
    const merged = mergeDiagnostics([a, a], [otherTool, a]);
    assert.equal(merged.length, 2);
    assert.deepEqual(merged.map((d) => d.tool).sort(), ["eslint", "tsc"]);
  });

  test("filterDiagnostics by file/severity/code/kind/tool", () => {
    const list = [
      mk({}),
      mk({ file: "src/b.ts", severity: "warning", code: "semi" }),
      mk({ file: undefined, tool: "tsc", kind: "type", code: "TS2322", severity: "info" }),
    ];
    assert.equal(filterDiagnostics(list, { file: "src/b.ts" }).length, 1);
    assert.equal(filterDiagnostics(list, { severity: "warning" }).length, 1);
    assert.equal(filterDiagnostics(list, { severity: ["error", "warning"] }).length, 2);
    assert.equal(filterDiagnostics(list, { code: "TS2322" }).length, 1);
    assert.equal(filterDiagnostics(list, { codeIncludes: "no-" }).length, 1);
    assert.equal(filterDiagnostics(list, { kind: "type" }).length, 1);
    assert.equal(filterDiagnostics(list, { tool: "tsc" }).length, 1);
  });

  test("diagnosticsForRange: overlap semantics, exact point, file isolation", () => {
    const list = [
      mk({ range: { startLine: 10, startColumn: 5, endLine: 12, endColumn: 2 } }),
      mk({ file: "src/b.ts", range: { startLine: 10, startColumn: 5, endLine: 12, endColumn: 2 } }),
      mk({ file: undefined }),
    ];
    const hit = diagnosticsForRange(list, "src/a.ts", { startLine: 11, startColumn: 1, endLine: 11, endColumn: 3 });
    assert.equal(hit.length, 1);
    const point = diagnosticsForRange(list, "src/a.ts", { startLine: 12, startColumn: 2, endLine: 12, endColumn: 2 });
    assert.equal(point.length, 1); // inclusive end
    const miss = diagnosticsForRange(list, "src/a.ts", { startLine: 13, startColumn: 1, endLine: 13, endColumn: 1 });
    assert.equal(miss.length, 0);
    const spanning = diagnosticsForRange(list, "src/a.ts", { startLine: 1, startColumn: 1, endLine: 20, endColumn: 1 });
    assert.equal(spanning.length, 1);
  });

  test("groupByFile groups located files and the no-file bucket under ''", () => {
    const list = [mk({}), mk({ file: "src/b.ts" }), mk({ file: undefined, code: "TS1" })];
    const g = groupByFile(list);
    assert.equal(g.get("src/a.ts")?.length, 1);
    assert.equal(g.get("src/b.ts")?.length, 1);
    assert.equal(g.get("")?.length, 1);
  });

  test("runHash is stable per tool+input and sensitive to both", () => {
    const h1 = computeRunHash("tsc", "src/a.ts(1,1): error TS1: x");
    const h2 = computeRunHash("tsc", "src/a.ts(1,1): error TS1: x");
    const h3 = computeRunHash("eslint", "src/a.ts(1,1): error TS1: x");
    const h4 = computeRunHash("tsc", "different");
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);
    assert.notEqual(h1, h4);
    assert.match(h1, /^[0-9a-f]{64}$/);
  });

  test("path normalization: ./, backslashes, dot segments, absolute with root, file://", () => {
    assert.equal(normalizeWorkspaceRelativePath("./src/a.ts"), "src/a.ts");
    assert.equal(normalizeWorkspaceRelativePath("src\\a.ts"), "src/a.ts");
    assert.equal(normalizeWorkspaceRelativePath("src/./sub/../a.ts"), "src/a.ts");
    assert.equal(normalizeWorkspaceRelativePath("/ws/src/a.ts", "/ws"), "src/a.ts");
    assert.equal(normalizeWorkspaceRelativePath("file:///ws/src/a.ts", "/ws"), "src/a.ts");
    assert.equal(normalizeWorkspaceRelativePath("file:///ws/src/my%20file.ts", "/ws"), "src/my file.ts");
    assert.equal(normalizeWorkspaceRelativePath("/other/src/a.ts", "/ws"), "/other/src/a.ts"); // kept absolute, not fabricated
    assert.equal(normalizeWorkspaceRelativePath(""), null);
  });
});

describe("cross-cutting: unicode/CRLF, dispatcher, never throws", () => {
  test("CRLF and unicode/CJK/emoji messages parse identically to LF", () => {
    const lf = "src/日本.ts(1,2): error TS1000: 変数 'x' 🎉 が見つかりません\nsrc/b.ts(2,1): error TS1000: plain\n";
    const crlf = lf.replaceAll("\n", "\r\n");
    const a = parseTypeScriptDiagnostics(lf);
    const b = parseTypeScriptDiagnostics(crlf);
    assert.deepEqual(keys(a.diagnostics), keys(b.diagnostics));
    const jp = a.diagnostics.find((d) => d.file === "src/日本.ts");
    assert.ok(jp);
    assert.match(jp?.message ?? "", /🎉/);
  });

  test("dispatcher routes formats and rejects unknown format with typed issue", () => {
    assert.equal(parseStaticAnalysisText("tsc", "error TS1: x").diagnostics.length, 1);
    assert.equal(parseStaticAnalysisText("eslint-text", "src/a.ts:1:1: error boom (r)").diagnostics.length, 1);
    assert.equal(parseStaticAnalysisText("eslint-json", "[]").diagnostics.length, 0);
    assert.equal(parseStaticAnalysisText("sarif", '{"version":"2.1.0","runs":[]}').diagnostics.length, 0);
    const bad = parseStaticAnalysisText("nope" as never, "x");
    assert.equal(bad.status, "unknown");
    assert.ok(bad.parseIssues.length >= 1);
  });

  test("parsers never throw on hostile inputs", () => {
    const hostile = [null, undefined, 0, {}, [], "\uD800 lone surrogate", "a".repeat(200_000)] as unknown[];
    for (const h of hostile) {
      for (const fn of [parseTypeScriptDiagnostics, parseEslintText, parseTestFailureText, parseSarif]) {
        const r = (fn as unknown as (v: unknown) => { diagnostics: readonly unknown[] })(h);
        assert.ok(Array.isArray(r.diagnostics));
      }
      assert.equal(parseEslintJson(h as string).status !== undefined, true);
    }
  });
});
