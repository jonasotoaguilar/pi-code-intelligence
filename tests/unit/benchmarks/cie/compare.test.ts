/**
 * Pure-helper tests for the CIE offline comparison harness.
 * No external repos/tools are required: unavailable binaries and bounded-run
 * timeouts are exercised against guaranteed-missing commands and the local
 * node binary only.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  buildGrepArgs,
  buildRgArgs,
  codegraphLanguageMatrix,
  CODEGRAPH_LANGUAGES,
  byteLen,
  extractCodegraphCallerFiles,
  extractCodegraphDefinitions,
  codegraphImpactMetricFiles,
  extractCodegraphImpactFiles,
  extractMatchFiles,
  goldDefinitionActuals,
  goldDefinitionHits,
  goldImpactActualFiles,
  HELP_TEXT,
  isSafeExecArgv,
  languageForPath,
  MULTILANG_GOLD_CASES,
  multilangGoldCaseForLanguage,
  multilangGoldScopeIncludes,
  parseCompareArgs,
  renderMarkdown,
  resolveRealRepoDir,
  resolveRealReposRoot,
  runBounded,
  selectBoundedFiles,
  setMetrics,
  tokenProxy,
  type CompareReport,
} from "../../../../benchmarks/cie/compare.ts";
import { REAL_REPO_GAPS, REAL_REPO_GOLD_CASES } from "../../../../benchmarks/cie/real-repo-matrix.ts";

describe("metrics helpers", () => {
  test("byteLen counts UTF-8 bytes; tokenProxy is bytes/4 rounded up", () => {
    assert.equal(byteLen(""), 0);
    assert.equal(byteLen("abc"), 3);
    assert.equal(byteLen("é🎉"), 6);
    assert.equal(tokenProxy(0), 0);
    assert.equal(tokenProxy(1), 1);
    assert.equal(tokenProxy(8), 2);
    assert.equal(tokenProxy(9), 3);
  });

  test("setMetrics computes recall/precision/jaccard and missed/extra sets", () => {
    const m = setMetrics(["a", "b", "c"], ["b", "c", "d"]);
    assert.equal(m.expectedCount, 3);
    assert.equal(m.actualCount, 3);
    assert.equal(m.hits, 2);
    assert.equal(m.recall, 2 / 3);
    assert.equal(m.precision, 2 / 3);
    assert.equal(m.jaccard, 0.5);
    assert.deepEqual(m.missed, ["a"]);
    assert.deepEqual(m.extra, ["d"]);
    const perfect = setMetrics(["a"], ["a"]);
    assert.equal(perfect.recall, 1);
    assert.equal(perfect.precision, 1);
    assert.equal(perfect.jaccard, 1);
    const empty = setMetrics([], []);
    assert.equal(empty.recall, 1);
    assert.equal(empty.jaccard, 1);
  });
});

describe("bounded file selection", () => {
  test("sorts deterministically and respects file and byte caps", () => {
    const files = [
      { path: "b.ts", bytes: 100 },
      { path: "a.ts", bytes: 100 },
      { path: "c.ts", bytes: 100 },
    ];
    const byFiles = selectBoundedFiles(files, 2, 10_000);
    assert.deepEqual(byFiles.selected.map((f) => f.path), ["a.ts", "b.ts"]);
    assert.equal(byFiles.truncated, true);
    const byBytes = selectBoundedFiles(files, 10, 250);
    assert.deepEqual(byBytes.selected.map((f) => f.path), ["a.ts", "b.ts"]);
    assert.equal(byBytes.totalBytes, 200);
    assert.equal(byBytes.truncated, true);
    const all = selectBoundedFiles(files, 10, 10_000);
    assert.equal(all.selected.length, 3);
    assert.equal(all.truncated, false);
  });
});

describe("language classification", () => {
  test("maps CIE grammar extensions and rejects unknown ones", () => {
    assert.equal(languageForPath("src/app.ts"), "typescript");
    assert.equal(languageForPath("app.tsx"), "typescript");
    assert.equal(languageForPath("main.py"), "python");
    assert.equal(languageForPath("lib.rs"), "rust");
    assert.equal(languageForPath("main.go"), "go");
    assert.equal(languageForPath("Main.cs"), "csharp");
    assert.equal(languageForPath("data.json"), "json");
    assert.equal(languageForPath("config.yaml"), "yaml");
    assert.equal(languageForPath("src/FooTest.php"), "php");
    assert.equal(languageForPath("notes.md"), null);
    assert.equal(languageForPath("Makefile"), null);
  });
});

describe("bounded command argv (no shell)", () => {
  test("rg/grep builders pass the pattern as one arg after `--` guarding", () => {
    const rg = buildRgArgs("stringify", "packages", 200);
    assert.ok(rg.includes("stringify"));
    assert.ok(rg.includes("--max-count"));
    assert.equal(rg[rg.length - 2], "--");
    assert.equal(rg[rg.length - 1], "packages");
    const grep = buildGrepArgs("-evil", ".");
    assert.equal(grep[grep.length - 2], "--");
    assert.equal(grep[grep.length - 1], ".");
  });

  test("isSafeExecArgv rejects NUL/control characters and empty file", () => {
    assert.equal(isSafeExecArgv("rg", ["-n", "x", "--", "."]), true);
    assert.equal(isSafeExecArgv("", ["x"]), false);
    assert.equal(isSafeExecArgv("rg", ["a\u0000b"]), false);
    assert.equal(isSafeExecArgv("rg", ["a\nb"]), false);
  });

  test("extractMatchFiles parses rg/grep lines and dedupes", () => {
    const out = "./lib/a.js:10:hit\nlib/a.js:20:hit2\nlib/b.ts:3:x\nno match line\n";
    assert.deepEqual(extractMatchFiles(out), ["lib/a.js", "lib/b.ts"]);
  });
});

describe("runBounded degradation", () => {
  test("missing binary resolves unavailable instead of throwing", async () => {
    const run = await runBounded("/definitely/not/a/real/binary-cie-compare", ["--version"], { timeoutMs: 2000, maxBufferBytes: 4096 });
    assert.equal(run.status, "unavailable");
  });

  test("unsafe argv is rejected before spawn", async () => {
    const run = await runBounded("rg", ["bad\u0000arg"], { timeoutMs: 2000, maxBufferBytes: 4096 });
    assert.equal(run.status, "rejected-argv");
  });

  test("long-running child is bounded by timeout", async () => {
    const run = await runBounded(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { timeoutMs: 150, maxBufferBytes: 4096 });
    assert.equal(run.status, "timeout");
    assert.ok(run.ms < 4000);
  });
});

describe("args parsing", () => {
  test("defaults are bounded and explicit values clamp", () => {
    const d = parseCompareArgs([]);
    assert.equal(d.repos, null);
    assert.ok(d.maxFiles >= 1 && d.maxFiles <= 10_000);
    assert.ok(d.maxBytes >= 1024);
    assert.equal(d.codegraph, "auto");
    assert.equal(d.includeSerena, true);
    const clamped = parseCompareArgs(["--max-files=999999", "--max-bytes=1", "--lang-max-files=0", "--repos=vitest,nest", "--no-codegraph", "--no-serena", "--help"]);
    assert.equal(clamped.maxFiles, 10_000);
    assert.equal(clamped.maxBytes, 1024);
    assert.equal(clamped.langMaxFiles, 1);
    assert.deepEqual(clamped.repos, ["vitest", "nest"]);
    assert.equal(clamped.codegraph, "off");
    assert.equal(clamped.includeSerena, false);
    assert.equal(clamped.help, true);
  });
});

describe("multilang gold cases (T21)", () => {
  test("covers every required language exactly once with hand-derived gold", () => {
    const languages = MULTILANG_GOLD_CASES.map((g) => g.language).sort();
    assert.deepEqual(languages, ["arkts", "astro", "bash", "c", "cfml", "cfquery", "cfscript", "cobol", "cpp", "csharp", "dart", "erlang", "go", "java", "json", "kotlin", "lua", "luau", "nix", "objc", "pascal", "php", "python", "r", "razor", "ruby", "rust", "scala", "solidity", "svelte", "swift", "terraform", "vbnet", "vue", "yaml"]);
    const ids = MULTILANG_GOLD_CASES.map((g) => g.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const gold of MULTILANG_GOLD_CASES) {
      assert.ok(gold.definitions.length > 0, gold.id);
      assert.ok(gold.targetFile.length > 0 && gold.exportedName.length > 0, gold.id);
      if (gold.structural === true) {
        assert.deepEqual(gold.goldCallers, [], gold.id);
      } else if (gold.goldCallers.length === 0) {
        // Empty caller gold only where the fixture visibly has no call site
        // (pascal `uses Helper` importer-only): importer gold + limit note required.
        assert.ok(gold.goldImporters.length > 0 && gold.limitNote !== undefined && gold.limitNote.length > 0, gold.id);
      } else {
        assert.ok(gold.goldCallers.length > 0, gold.id);
      }
      for (const def of gold.definitions) {
        assert.ok(def.line >= 1 && def.name.length > 0, gold.id);
      }
    }
    assert.equal(multilangGoldCaseForLanguage("rust")?.id, "gold-multilang-rust");
    assert.equal(multilangGoldCaseForLanguage("php")?.id, "gold-multilang-php");
    assert.equal(multilangGoldCaseForLanguage("kotlin")?.id, "gold-multilang-kotlin");
  });

  test("gold scopes are bounded: whitelist, excluded prefixes/files respected", () => {
    const python = multilangGoldCaseForLanguage("python") as NonNullable<ReturnType<typeof multilangGoldCaseForLanguage>>;
    assert.equal(multilangGoldScopeIncludes(python, "test_repo/models.py"), true);
    assert.equal(multilangGoldScopeIncludes(python, "ignore_this_dir_with_postfix/ignored_module.py"), false);
    const cpp = multilangGoldCaseForLanguage("cpp") as NonNullable<ReturnType<typeof multilangGoldCaseForLanguage>>;
    assert.equal(multilangGoldScopeIncludes(cpp, "a.cpp"), true);
    assert.equal(multilangGoldScopeIncludes(cpp, "CXX20/b.cpp"), false);
    const yaml = multilangGoldCaseForLanguage("yaml") as NonNullable<ReturnType<typeof multilangGoldCaseForLanguage>>;
    assert.equal(multilangGoldScopeIncludes(yaml, "config.yaml"), true);
    assert.equal(multilangGoldScopeIncludes(yaml, "diagnostics_sample.yaml"), false);
  });

  test("goldDefinitionHits matches exact file:line:name across declarations and keys", () => {
    const facts = new Map([
      ["a.py", { declarations: [{ name: "f", range: { startLine: 3 } }, { name: null, range: { startLine: 9 } }], topLevelKeys: [] }],
      ["config.json", { declarations: [], topLevelKeys: [{ name: "app", range: { startLine: 2 } }] }],
    ]);
    const hits = goldDefinitionHits(facts, [
      { file: "a.py", line: 3, name: "f" },
      { file: "config.json", line: 2, name: "app" },
      { file: "a.py", line: 4, name: "f" },
    ]);
    assert.equal(hits.hits, 2);
    assert.equal(hits.total, 3);
    assert.deepEqual(hits.missed, ["a.py:4:f"]);
    assert.deepEqual(hits.actual, ["a.py:3:f", "config.json:2:app"]);
    assert.deepEqual(hits.lines, ["hit a.py:3:f", "hit config.json:2:app", "miss a.py:4:f"]);
  });

  test("goldDefinitionActuals keeps dotted-member and SFC-stem definitions in origin files only", () => {
    // Lua: export `add`, definition named `calculator.add` in the target file.
    const lua = multilangGoldCaseForLanguage("lua") as NonNullable<ReturnType<typeof multilangGoldCaseForLanguage>>;
    assert.deepEqual(
      goldDefinitionActuals(["src/calculator.lua:6:calculator.add", "src/calculator.lua:11:calculator.subtract", "main.lua:17:add"], lua),
      ["src/calculator.lua:6:calculator.add"],
    );
    assert.deepEqual(setMetrics(lua.definitions.map((d) => `${d.file}:${String(d.line)}:${d.name}`), goldDefinitionActuals(["src/calculator.lua:6:calculator.add"], lua)).recall, 1);
    // Vue/Svelte/Astro: export `default`, definition is the file-stem component.
    for (const [lang, file, name] of [
      ["vue", "src/components/CalculatorButton.vue", "CalculatorButton"],
      ["svelte", "src/lib/components/Header.svelte", "Header"],
      ["astro", "src/components/Card.astro", "Card"],
    ] as const) {
      const gold = multilangGoldCaseForLanguage(lang) as NonNullable<ReturnType<typeof multilangGoldCaseForLanguage>>;
      assert.deepEqual(goldDefinitionActuals([`${file}:1:${name}`], gold), [`${file}:1:${name}`], lang);
    }
    // C#: the same-named interface method in another file is a different origin.
    const cs = multilangGoldCaseForLanguage("csharp") as NonNullable<ReturnType<typeof multilangGoldCaseForLanguage>>;
    assert.deepEqual(
      goldDefinitionActuals(["Services/ConsoleGreeter.cs:5:FormatGreeting", "Services/IGreeter.cs:5:FormatGreeting"], cs),
      ["Services/ConsoleGreeter.cs:5:FormatGreeting"],
    );
    // Dart: the abstract-interface `subtract` in main.dart is not the helper origin.
    const dart = multilangGoldCaseForLanguage("dart") as NonNullable<ReturnType<typeof multilangGoldCaseForLanguage>>;
    assert.deepEqual(
      goldDefinitionActuals(["lib/helper.dart:5:subtract", "lib/main.dart:67:subtract"], dart),
      ["lib/helper.dart:5:subtract"],
    );
    // Lua importer gold is source-derived: both files require src.calculator.
    assert.deepEqual(lua.goldImporters, ["main.lua", "tests/test_calculator.lua"]);
  });

  test("gold impact actuals exclude the definition-origin exporter artifact on both arms", () => {
    assert.deepEqual(
      goldImpactActualFiles({ targetFile: "extobjc/EXTNil.m", importerFiles: [], testFiles: ["Tests/EXTNilTest.m"], callerFiles: ["Tests/EXTNilTest.m"], exporterFiles: ["extobjc/EXTNil.m"] }),
      ["Tests/EXTNilTest.m"],
    );
    // A genuine self-caller in the target file still counts via callerFiles.
    assert.deepEqual(
      goldImpactActualFiles({ targetFile: "HELPER.cbl", importerFiles: [], testFiles: [], callerFiles: ["HELPER.cbl"], exporterFiles: ["HELPER.cbl"] }),
      ["HELPER.cbl"],
    );
    assert.deepEqual(codegraphImpactMetricFiles(["Tests/EXTNilTest.m", "extobjc/EXTNil.m"], "extobjc/EXTNil.m", ["Tests/EXTNilTest.m"]), ["Tests/EXTNilTest.m"]);
    assert.deepEqual(codegraphImpactMetricFiles(["HELPER.cbl"], "HELPER.cbl", ["HELPER.cbl"]), ["HELPER.cbl"]);
    // Kotlin gold callers include the source-verified UtilTest extension calls.
    const kotlin = REAL_REPO_GOLD_CASES.find((c) => c.id === "real-kotlin-escapeIfNecessary");
    assert.ok(kotlin);
    assert.ok(kotlin.goldCallers.some((f) => f.endsWith("UtilTest.kt")), JSON.stringify(kotlin.goldCallers));
  });

  test("extractCodegraphCallerFiles keeps calls relationships and relativizes temp paths", () => {
    const root = "/tmp/cie-compare-codegraph-X";
    const payload = JSON.stringify({
      definitions: [
        {
          callers: [
            { filePath: `${root}/src/main.rs`, relationships: ["calls"] },
            { filePath: `${root}/src/main.rs`, relationships: ["imports"] },
            { filePath: "src/lib.rs", relationships: ["calls", "imports"] },
          ],
        },
      ],
    });
    assert.deepEqual(extractCodegraphCallerFiles(payload, root), ["src/lib.rs", "src/main.rs"]);
    // Non-JSON fallback uses the generic match-file extractor.
    assert.deepEqual(extractCodegraphCallerFiles("src/a.ts:3:x\n", root), ["src/a.ts"]);
  });
});

describe("codegraph language gap matrix (T22)", () => {
  test("exact upstream list vs CIE coverage with installed optional packages", () => {
    const rows = codegraphLanguageMatrix();
    assert.equal(CODEGRAPH_LANGUAGES.length, 41);
    assert.equal(rows.length, 41);
    assert.equal(rows.filter((r) => r.codegraphExtractor).length, 31);
    const covered = rows.filter((r) => r.cieGrammar !== null).map((r) => r.language).sort();
    assert.equal(covered.length, 41);
    assert.deepEqual(covered, [...CODEGRAPH_LANGUAGES].sort());
    const missing = rows.filter((r) => r.cieGrammar === null).map((r) => r.language);
    assert.equal(missing.length, 0);
    const lexical = rows.filter((r) => r.confidenceTier === "textual-partial").map((r) => r.language).sort();
    assert.deepEqual(lexical, ["liquid", "properties", "twig", "xml"]);
    assert.equal(rows.find((r) => r.language === "razor")?.confidenceTier, "delegated-ast", "razor");
    const wasmLangs = ["arkts", "swift", "kotlin", "dart", "pascal", "scala", "luau", "objc", "r", "solidity", "nix", "cfml", "cfscript", "cfquery", "cobol", "vbnet", "erlang", "terraform"];
    for (const lang of wasmLangs) {
      assert.equal(rows.find((r) => r.language === lang)?.confidenceTier, "verified-syntax", lang);
      assert.equal(rows.find((r) => r.language === lang)?.installedOptionalPackage, "web-tree-sitter WASM", lang);
    }
    assert.equal(rows.filter((r) => r.confidenceTier === "verified-syntax").length, 33);
    assert.equal(rows.filter((r) => r.confidenceTier === "delegated-ast").length, 4);
    const php = rows.find((r) => r.language === "php");
    assert.deepEqual(php, { language: "php", codegraphExtractor: true, cieGrammar: "php", installedOptionalPackage: "@ast-grep/lang-php", confidenceTier: "verified-syntax" });
    assert.equal(languageForPath("src/a.php"), "php");
  });

  test("php gold case scopes the Serena fixture to the .php files", () => {
    const php = multilangGoldCaseForLanguage("php") as NonNullable<ReturnType<typeof multilangGoldCaseForLanguage>>;
    assert.equal(php.targetFile, "helper.php");
    assert.deepEqual(php.goldCallers, ["index.php"]);
    assert.deepEqual(php.goldImporters, ["index.php"]);
    assert.equal(multilangGoldScopeIncludes(php, "helper.php"), true);
    assert.equal(multilangGoldScopeIncludes(php, "drupal_module.module"), false);
    assert.equal(multilangGoldScopeIncludes(php, "diagnostics_sample.php"), false);
  });
});

describe("real-repo matrix (T22)", () => {
  test("real-repos root resolution clamps to inside the project and rejects escapes", () => {
    const repoRoot = "/repo";
    assert.equal(resolveRealReposRoot(undefined, repoRoot), "/repo/benchmarks/.real-repos");
    assert.equal(resolveRealReposRoot("benchmarks/.real-repos", repoRoot), "/repo/benchmarks/.real-repos");
    assert.equal(resolveRealReposRoot("/repo/custom-repos", repoRoot), "/repo/custom-repos");
    // Escape attempts clamp back to the in-project default, never outside.
    assert.equal(resolveRealReposRoot("../outside", repoRoot), "/repo/benchmarks/.real-repos");
    assert.equal(resolveRealReposRoot("/etc/repos", repoRoot), "/repo/benchmarks/.real-repos");
    const opts = parseCompareArgs(["--real-repos-root=benchmarks/.real-repos"]);
    assert.equal(opts.includeRealRepos, true);
    assert.ok(opts.realReposRoot.endsWith("benchmarks/.real-repos"), opts.realReposRoot);
    assert.equal(parseCompareArgs(["--no-real-repos"]).includeRealRepos, false);
  });

  test("real repo dir resolution stays under the base root (no traversal, no mutation)", () => {
    const base = "/repo/benchmarks/.real-repos";
    assert.equal(resolveRealRepoDir(base, "swift"), `${base}/swift`);
    assert.equal(resolveRealRepoDir(base, "dart/pkgs"), `${base}/dart/pkgs`);
    assert.equal(resolveRealRepoDir(base, "../swift"), null);
    assert.equal(resolveRealRepoDir(base, "../../etc"), null);
    assert.equal(resolveRealRepoDir(base, "/etc"), null);
    assert.equal(resolveRealRepoDir(base, ""), null);
  });

  test("every available real repo has a gold case; cfml/vbnet gaps are recorded honestly", () => {
    const langs = REAL_REPO_GOLD_CASES.map((g) => g.language).sort();
    assert.deepEqual(langs, ["cobol", "dart", "erlang", "kotlin", "luau", "nix", "objc", "r", "razor", "scala", "solidity", "swift", "terraform"]);
    for (const gold of REAL_REPO_GOLD_CASES) {
      assert.ok(gold.realRepoDir !== undefined && gold.realRepoDir.length > 0, gold.id);
      assert.ok(gold.embeddedFiles === undefined, `${gold.id} reads the real repo, not a synthetic fixture`);
      assert.ok(gold.definitions.length > 0, gold.id);
      assert.ok(gold.includeFiles !== undefined && gold.includeFiles.length > 0, `${gold.id} scope is whitelisted/bounded`);
      assert.ok(gold.goldImpactFiles !== undefined, `${gold.id} carries impact gold`);
      assert.ok(gold.limitNote !== undefined && gold.limitNote.length > 0, gold.id);
    }
    const gapLangs = REAL_REPO_GAPS.map((g) => g.language).sort();
    assert.deepEqual(gapLangs, ["cfml", "vbnet"]);
    for (const gap of REAL_REPO_GAPS) assert.ok(gap.reason.length > 20, gap.language);
  });

  test("extractCodegraphDefinitions reads query nodes and skips import/file nodes", () => {
    const root = "/tmp/cie-cg-X";
    const payload = JSON.stringify([
      { node: { name: "greet", kind: "function", filePath: "src/a.ts", startLine: 1 }, score: 9 },
      { node: { name: "./a", kind: "import", filePath: "src/b.ts", startLine: 1 }, score: 1 },
      { node: { name: "use", kind: "function", filePath: `${root}/src/b.ts`, startLine: 3 }, score: 2 },
    ]);
    assert.deepEqual(extractCodegraphDefinitions(payload, root), ["src/a.ts:1:greet", "src/b.ts:3:use"]);
    assert.deepEqual(extractCodegraphDefinitions("not json", root), []);
  });

  test("extractCodegraphImpactFiles reads affected filePaths from the impact payload", () => {
    const payload = JSON.stringify({
      affected: [
        { name: "greet", filePath: "src/a.ts" },
        { name: "use", filePath: "src/b.ts" },
        { name: "b.ts", kind: "file", filePath: "src/b.ts" },
      ],
    });
    assert.deepEqual(extractCodegraphImpactFiles(payload, "/tmp/cie-cg-X"), ["src/a.ts", "src/b.ts"]);
  });

  test("real-repo cases render provenance, per-relation parity and honest importers gap", () => {
    const md = renderMarkdown({
      generatedAt: "2026-01-01T00:00:00.000Z",
      nodeVersion: "v22.0.0",
      options: { maxFiles: 6000, maxBytes: 1000, langMaxFiles: 60, codegraph: "auto", includeSerena: true },
      tools: { rg: { available: true, version: "ripgrep 14" }, grep: { available: false, version: null }, codegraph: { available: true, version: "codegraph 1" } },
      reposPresent: {},
      serenaPresent: false,
      realRepoGaps: REAL_REPO_GAPS,
      cases: [{
        id: "real-swift-currentModule", kind: "gold-real-repo", language: "swift", project: "apple/swift-log",
        rootKind: "real repo (read-only)", filesScanned: 4, sourceBytes: 100, truncatedScope: false,
        provenance: { repoDir: "swift", repoLabel: "apple/swift-log", commit: "acdb8ec12345", realReposRoot: "benchmarks/.real-repos" },
        cie: { status: "ok", ms: 1, outputBytes: 10, tokensProxy: 3, calls: 1, answerFiles: [], answerLines: [], metrics: setMetrics(["a.swift"], ["a.swift"]), detail: "cie" },
        cieRelations: {
          definitions: setMetrics(["Sources/Logging/Logger.swift:1384:currentModule"], ["Sources/Logging/Logger.swift:1384:currentModule"]),
          callers: setMetrics(["Sources/Logging/LogEvent.swift"], ["Sources/Logging/LogEvent.swift"]),
          importers: setMetrics([], []),
          impact: setMetrics(["Sources/Logging/LogEvent.swift"], []),
          tests: setMetrics(["Tests/LoggingTests/LoggingTest.swift"], []),
        },
        bash: { status: "ok", ms: 1, outputBytes: 10, tokensProxy: 3, calls: 1, answerFiles: [], answerLines: [], detail: "bash" },
        codegraph: {
          status: "ok", available: true, initMs: 5, queryMs: 7, outputBytes: 99, tokensProxy: 25, answerFiles: [], detail: "cg",
          relations: [
            { relation: "query", status: "ok", files: ["Sources/Logging/Logger.swift"], bytes: 40, ms: 3, metrics: setMetrics(["Sources/Logging/Logger.swift:1384:currentModule"], ["Sources/Logging/Logger.swift:1384:currentModule"]) },
            { relation: "importers", status: "not-available", files: [], bytes: 0, ms: 0, detail: "codegraph CLI has no importers command" },
          ],
        },
        notes: [],
      }],
      summary: { totalCases: 1, goldCases: 1, cieWinsBytes: 0, bashWinsBytes: 0, defects: [] },
    });
    assert.ok(md.includes("## Real-repo parity matrix"), "real-repo section present");
    assert.ok(md.includes("apple/swift-log"), "provenance label rendered");
    assert.ok(md.includes("acdb8ec12345"), "commit rendered");
    assert.ok(md.includes("not-available"), "unsupported CodeGraph importers rendered honestly");
    assert.ok(md.includes("cfml"), "cfml gap listed");
    assert.ok(md.includes("vbnet"), "vbnet gap listed");
  });
});

describe("markdown rendering", () => {
  test("renders tools, per-case rows, defects, and caveats", () => {
    const report: CompareReport = {
      generatedAt: "2026-01-01T00:00:00.000Z",
      nodeVersion: "v22.0.0",
      options: { maxFiles: 6000, maxBytes: 1000, langMaxFiles: 60, codegraph: "auto", includeSerena: true },
      tools: {
        rg: { available: true, version: "ripgrep 14" },
        grep: { available: false, version: null },
        codegraph: { available: false, version: null },
      },
      reposPresent: { vitest: true },
      serenaPresent: false,
      cases: [
        {
          id: "fallback-synthetic-js-ts",
          kind: "fallback",
          language: "typescript",
          project: "embedded-fallback",
          rootKind: "temp fixture",
          filesScanned: 8,
          sourceBytes: 123,
          truncatedScope: false,
          cie: { status: "partial", ms: 5, outputBytes: 40, tokensProxy: 10, calls: 1, answerFiles: ["src/user.ts"], answerLines: ["src/user.ts:1 call"], metrics: setMetrics(["src/user.ts"], ["src/user.ts"]), detail: "synthetic" },
          bash: { status: "ok", ms: 7, outputBytes: 400, tokensProxy: 100, calls: 1, answerFiles: ["src/user.ts"], answerLines: [], detail: "rg search" },
          codegraph: { status: "skipped", available: false, initMs: null, queryMs: null, outputBytes: 0, tokensProxy: 0, answerFiles: [], detail: "codegraph CLI not on PATH", metrics: setMetrics(["src/user.ts"], []) },
          notes: ["note one"],
        },
      ],
      wasmRuntime: {
        loadedGrammars: ["swift"],
        scopes: {},
        rssBytes: 1024,
        coldStartMs: 1234,
        preloadMs: 1234,
        initMs: 900,
        grammarLoadMs: 334,
        grammarLoadMsByGrammar: { swift: 334 },
        loadedGrammarPaths: { swift: "node_modules/tree-sitter-wasms/out/tree-sitter-swift.wasm" },
        maxCacheScopes: 16,
      },
      summary: { totalCases: 1, goldCases: 1, cieWinsBytes: 1, bashWinsBytes: 0, defects: [] },
    };
    const md = renderMarkdown(report);
    assert.ok(md.includes("# CIE vs Bash-equivalent vs CodeGraph"));
    assert.ok(md.includes("fallback-synthetic-js-ts"));
    assert.ok(md.includes("codegraph: unavailable"));
    assert.ok(md.includes("CIE delivered fewer output bytes than Bash in 1 case(s)"));
    assert.ok(md.includes("bytes/4"));
    assert.ok(md.includes("n=1"));
    assert.ok(md.includes("CodeGraph vs gold: recall=0.00"));
    assert.ok(md.includes("CodeGraph parity attempts: 0/1"), md.slice(md.indexOf("CodeGraph parity"), md.indexOf("CodeGraph parity") + 200));
    assert.ok(md.includes("CodeGraph language gap matrix"));
    assert.ok(md.includes("| php | yes | php | verified-syntax | @ast-grep/lang-php |"));
    assert.ok(md.includes("| swift | yes | swift | verified-syntax | web-tree-sitter WASM |"));
    assert.ok(md.includes("cold-start"), md);
    assert.ok(md.includes("1.2s"), md);
  });
});

describe("SFC gold cases + matrix rows (T22)", () => {
  test("vue/svelte/astro gold cases target default components; sfc/custom rows install no package", () => {
    for (const lang of ["vue", "svelte", "astro"]) {
      const gold = multilangGoldCaseForLanguage(lang);
      assert.ok(gold, lang);
      assert.equal(gold?.exportedName, "default");
      assert.deepEqual(gold?.goldCallers, gold?.goldImporters);
      assert.equal((gold?.goldCallers.length ?? 0) > 0, true);
      assert.ok(gold?.limitNote && gold.limitNote.length > 0, lang);
    }
    assert.equal(multilangGoldCaseForLanguage("vue")?.targetFile, "src/components/CalculatorButton.vue");
    assert.equal(multilangGoldCaseForLanguage("svelte")?.targetFile, "src/lib/components/Header.svelte");
    assert.equal(multilangGoldCaseForLanguage("astro")?.targetFile, "src/components/Card.astro");
    const rows = codegraphLanguageMatrix();
    for (const lang of ["vue", "svelte", "astro", "xml", "properties", "liquid", "twig"]) {
      const row = rows.find((r) => r.language === lang);
      assert.ok(row, lang);
      assert.equal(row?.cieGrammar, lang);
      assert.equal(row?.installedOptionalPackage, null, lang);
    }
    assert.equal(languageForPath("src/Comp.vue"), "vue");
    assert.equal(languageForPath("src/Card.astro"), "astro");
    assert.equal(languageForPath("conf/mapper.xml"), "xml");
    assert.equal(languageForPath("app.properties"), "properties");
  });
});

describe("T22 verifier parity gold extension (D)", () => {
  test("every new Serena-fixture language has a gold case with exact definitions", () => {
    const expected: Readonly<Record<string, readonly [string, string, readonly string[]]>> = {
      swift: ["src/utils.swift", "calculateArea", ["src/main.swift"]],
      kotlin: ["src/main/kotlin/test_repo/Utils.kt", "printHello", ["src/main/kotlin/test_repo/Main.kt"]],
      dart: ["lib/helper.dart", "subtract", ["lib/main.dart"]],
      scala: ["Utils.scala", "multiply", ["Main.scala"]],
      luau: ["src/module.luau", "process", ["src/init.luau"]],
      solidity: ["contracts/lib/SafeMath.sol", "add", ["contracts/Token.sol"]],
      erlang: ["src/utils.erl", "capitalize", ["test/utils_tests.erl"]],
      terraform: ["variables.tf", "aws_region", ["main.tf"]],
      vbnet: ["Module1.vb", "Add", ["Module1.vb"]],
    };
    for (const [lang, [targetFile, exportedName, callers]] of Object.entries(expected)) {
      const gold = multilangGoldCaseForLanguage(lang);
      assert.ok(gold, lang);
      assert.equal(gold?.targetFile, targetFile, lang);
      assert.equal(gold?.exportedName, exportedName, lang);
      assert.deepEqual([...(gold?.goldCallers ?? [])], callers, lang);
      assert.equal(gold?.embeddedFiles, undefined, `${lang} reads the pinned Serena fixture`);
    }
    // Pascal: importer-only gold (fixture has no GetHelperMessage call site).
    const pascal = multilangGoldCaseForLanguage("pascal");
    assert.deepEqual(pascal?.goldCallers, []);
    assert.deepEqual(pascal?.goldImporters, ["main.pas"]);
    assert.equal(pascal?.definitions.length, 2, "interface + implementation definitions");
    // Scala sources live outside test_repo in the pinned fixture tree.
    assert.equal(multilangGoldCaseForLanguage("scala")?.rootFromLanguageDir, "src/main/scala/com/example");
  });

  test("languages without Serena fixtures carry synthetic embedded fixtures and honest limit notes", () => {
    for (const lang of ["arkts", "razor", "cfml", "cfscript", "cfquery", "cobol", "objc"]) {
      const gold = multilangGoldCaseForLanguage(lang);
      assert.ok(gold, lang);
      assert.ok(gold?.embeddedFiles !== undefined && Object.keys(gold.embeddedFiles).length > 0, lang);
      assert.ok(Object.keys(gold?.embeddedFiles ?? {}).includes(gold?.targetFile ?? ""), `${lang} embedded fixture contains its target file`);
      assert.ok(gold?.limitNote !== undefined && gold.limitNote.length > 0, `${lang} documents its CIE/CodeGraph gap honestly`);
    }
    const cfquery = multilangGoldCaseForLanguage("cfquery");
    assert.equal(cfquery?.structural, true, "cfquery grammar cannot represent the tag wrapper: structural/lexical tier only");
    assert.match(cfquery?.limitNote ?? "", /textual-candidate/);
  });

  test("gold-multilang skipped CodeGraph is a recorded defect (never a silent pass)", () => {
    const md = renderMarkdown({
      generatedAt: "2026-01-01T00:00:00.000Z",
      nodeVersion: "v22.0.0",
      options: { maxFiles: 6000, maxBytes: 1000, langMaxFiles: 60, codegraph: "auto", includeSerena: true },
      tools: { rg: { available: true, version: "ripgrep 14" }, grep: { available: false, version: null }, codegraph: { available: false, version: null } },
      reposPresent: {},
      serenaPresent: true,
      cases: [{
        id: "gold-multilang-swift", kind: "gold-multilang", language: "swift", project: "serena/swift",
        rootKind: "fixture", filesScanned: 2, sourceBytes: 100, truncatedScope: false,
        cie: { status: "ok", ms: 1, outputBytes: 10, tokensProxy: 3, calls: 1, answerFiles: [], answerLines: [], detail: "cie" },
        bash: { status: "ok", ms: 1, outputBytes: 10, tokensProxy: 3, calls: 1, answerFiles: [], answerLines: [], detail: "bash" },
        codegraph: { status: "skipped", available: false, initMs: null, queryMs: null, outputBytes: 0, tokensProxy: 0, answerFiles: [], detail: "codegraph CLI not on PATH" },
        notes: [],
      }],
      summary: { totalCases: 1, goldCases: 1, cieWinsBytes: 0, bashWinsBytes: 0, defects: ["gold-multilang-swift: CodeGraph parity not attempted for this gold case (codegraph CLI not on PATH)"] },
    });
    assert.ok(md.includes("CodeGraph parity attempts: 0/1"));
    assert.ok(md.includes("CodeGraph parity not attempted"), "the skipped parity attempt is rendered, not hidden");
  });
});

describe("benchmark-integrity: config contract + out-json path (no compare run)", () => {
  const minimalReport = (outJson?: string): CompareReport => ({
    generatedAt: "2026-01-01T00:00:00.000Z",
    nodeVersion: "v22.0.0",
    options: { maxFiles: 6000, maxBytes: 1000, langMaxFiles: 60, codegraph: "auto", includeSerena: true, ...(outJson !== undefined ? { outJson } : {}) },
    tools: { rg: { available: false, version: null }, grep: { available: false, version: null }, codegraph: { available: false, version: null } },
    reposPresent: {},
    serenaPresent: false,
    cases: [],
    summary: { totalCases: 0, goldCases: 0, cieWinsBytes: 0, bashWinsBytes: 0, defects: [] },
  });

  test("rendered caveats state the real config contract, never `codegraph` as a config value", () => {
    const md = renderMarkdown(minimalReport());
    assert.ok(md.includes("`providers.structural`"), "names the real config key");
    assert.ok(md.includes("only `cie` or `none`"), md.slice(md.indexOf("Coverage is now")));
    assert.ok(!md.includes("explicit `codegraph` retained"), "must not advertise codegraph as a providers.structural value");
    assert.ok(/CodeGraph CLI/.test(md) && /benchmark/.test(md), "CodeGraph CLI described as an external benchmark probe, not a config provider");
  });

  test("--out-json override flows to parse, help text, and the rendered twin line", () => {
    const custom = "/tmp/cie-custom-twin.json";
    assert.equal(parseCompareArgs([`--out-json=${custom}`]).outJson, custom);
    assert.ok(HELP_TEXT.includes("--out-json=PATH"));
    assert.ok(HELP_TEXT.includes("benchmarks/cie/cie-offline-compare.json"), "help names the default explicitly");
    const md = renderMarkdown(minimalReport(custom));
    assert.ok(md.includes(`Machine-readable twin: \`${custom}\``), md.slice(md.indexOf("Machine-readable twin")));
    assert.ok(!md.includes("benchmarks/cie/cie-offline-compare.json"), "hardcoded default must not appear when an override was provided");
  });

  test("without an override the rendered twin line falls back to the documented default", () => {
    const md = renderMarkdown(minimalReport());
    assert.ok(md.includes("benchmarks/cie/cie-offline-compare.json"), md.slice(md.indexOf("Machine-readable twin")));
  });
});
