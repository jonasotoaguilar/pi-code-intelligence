/**
 * Real-repo per-language gold matrix (T22, S2/S8/S10).
 *
 * One bounded gold case per available real repo copied INSIDE this project at
 * `benchmarks/.real-repos/<lang>` (gitignored via .git/info/exclude; never
 * staged/committed, never mutated or indexed in place — CIE reads read-only
 * and CodeGraph indexes only a scoped temp copy of the whitelist below).
 *
 * Gold is derived from the real sources by reading the definition and every
 * in-scope call/import/test site (verified with grep/source reads), NOT from
 * CIE or CodeGraph output. Where the copied repo has no source-derived
 * relationship to measure, the gap is recorded in REAL_REPO_GAPS instead of
 * fabricating a case.
 */

import type { MultilangGoldCase } from "./compare.ts";

export interface RealRepoGap {
  readonly language: string;
  readonly repo: string;
  readonly reason: string;
}

export const REAL_REPO_GAPS: readonly RealRepoGap[] = Object.freeze([
  {
    language: "cfml",
    repo: "cfml (clone failed: private/unavailable)",
    reason: "CFML real-repo clone failed (private/unavailable) and no network fetch is allowed in this harness; the existing synthetic embedded cfml gold case remains the CFML coverage. Recorded as a gap, not a silent skip.",
  },
  {
    language: "vbnet",
    repo: "dotnet/vblang",
    reason: "dotnet/vblang as copied contains only spec/proposal markdown (0 .vb source files in the tree), so no source-derived VB.NET definition/call gold can be built from this repo without fabricating code; the existing Serena-fixture vbnet gold case remains the VB.NET coverage.",
  },
]);

const SWIFT_LOGGER = "Sources/Logging/Logger.swift";
const KOTLINPOET = "kotlinpoet/src/commonMain/kotlin/com/squareup/kotlinpoet";
const KOTLINPOET_JVM = "kotlinpoet/src/jvmMain/kotlin/com/squareup/kotlinpoet";
const KOTLINPOET_TEST = "kotlinpoet/src/jvmTest/kotlin/com/squareup/kotlinpoet";
const DART_HTTP = "pkgs/http/lib/src";
const SCALA_INPUT = "shared/src/main/scala/scala/util/parsing/input";
const SCALA_TEST_INPUT = "shared/src/test/scala/scala/util/parsing/input";
const COBOL_DEPTPAY =
  "COBOL Programming Course #4 - Testing/Labs/cbl/DEPTPAY.CBL";
const COBOL_EMPPAY =
  "COBOL Programming Course #4 - Testing/Labs/cbl/EMPPAY.CBL";
const RAZOR8 = "8.0/BlazorSample_WebAssembly";

export const REAL_REPO_GOLD_CASES: readonly MultilangGoldCase[] = Object.freeze([
  {
    id: "real-swift-currentModule",
    language: "swift",
    serenaLanguage: "swift",
    subpath: "",
    realRepoDir: "swift",
    repoLabel: "apple/swift-log",
    targetFile: SWIFT_LOGGER,
    exportedName: "currentModule",
    definitions: [
      { file: SWIFT_LOGGER, line: 1384, name: "currentModule" },
      { file: SWIFT_LOGGER, line: 1396, name: "currentModule" },
    ],
    goldCallers: [
      "Sources/Logging/LogEvent.swift",
      "Sources/Logging/LogHandler.swift",
      "Tests/LoggingTests/LoggingTest.swift",
    ],
    goldImporters: [],
    goldTests: ["Tests/LoggingTests/LoggingTest.swift"],
    goldImpactFiles: [
      "Sources/Logging/LogEvent.swift",
      "Sources/Logging/LogHandler.swift",
      "Tests/LoggingTests/LoggingTest.swift",
    ],
    includeFiles: [
      SWIFT_LOGGER,
      "Sources/Logging/LogEvent.swift",
      "Sources/Logging/LogHandler.swift",
      "Tests/LoggingTests/LoggingTest.swift",
    ],
    limitNote:
      "same-module swift: Logger.currentModule call sites in LogEvent/LogHandler/LoggingTest verified in source; test file imports the Logging module but there is no per-symbol import edge, so importer gold is empty. Logger.swift is a CIE parser-failure file with recovered declarations; CIE anchors the declaration range at the func line (not the preceding @inlinable line) and resolves the test caller through the Sources/Logging module-directory import.",
  },
  {
    id: "real-kotlin-escapeIfNecessary",
    language: "kotlin",
    serenaLanguage: "kotlin",
    subpath: "",
    realRepoDir: "kotlin",
    repoLabel: "square/kotlinpoet",
    targetFile: `${KOTLINPOET}/Util.kt`,
    exportedName: "escapeIfNecessary",
    definitions: [{ file: `${KOTLINPOET}/Util.kt`, line: 308, name: "escapeIfNecessary" }],
    goldCallers: [
      `${KOTLINPOET}/Import.kt`,
      `${KOTLINPOET}/Util.kt`,
      `${KOTLINPOET_JVM}/TypeSpec.kt`,
      `${KOTLINPOET_TEST}/UtilTest.kt`,
    ],
    goldImporters: [],
    goldTests: [`${KOTLINPOET_TEST}/UtilTest.kt`],
    goldImpactFiles: [
      `${KOTLINPOET}/Import.kt`,
      `${KOTLINPOET}/Util.kt`,
      `${KOTLINPOET_JVM}/TypeSpec.kt`,
      `${KOTLINPOET_TEST}/UtilTest.kt`,
    ],
    includeFiles: [
      `${KOTLINPOET}/Util.kt`,
      `${KOTLINPOET}/Import.kt`,
      `${KOTLINPOET_JVM}/TypeSpec.kt`,
      `${KOTLINPOET_TEST}/UtilTest.kt`,
    ],
    limitNote:
      "String.escapeIfNecessary extension calls verified at Import.kt:25, Util.kt:383 (escapeSegmentsIfNecessary), TypeSpec.kt:434 and UtilTest.kt:125-128,181,186; same-package calls have no import edge so importer gold is empty. Scope is whitelisted to those four files. CIE extracts the extension declaration under its post-dot name (not the String receiver type) and binds receivers through the same-package peer group when the extension is snapshot-unique.",
  },
  {
    id: "real-dart-encodingForContentTypeHeader",
    language: "dart",
    serenaLanguage: "dart",
    subpath: "",
    realRepoDir: "dart",
    repoLabel: "dart-lang/http",
    targetFile: `${DART_HTTP}/utils.dart`,
    exportedName: "encodingForContentTypeHeader",
    definitions: [{ file: `${DART_HTTP}/utils.dart`, line: 31, name: "encodingForContentTypeHeader" }],
    goldCallers: [`${DART_HTTP}/multipart_file.dart`, `${DART_HTTP}/response.dart`],
    goldImporters: [`${DART_HTTP}/multipart_file.dart`, `${DART_HTTP}/response.dart`],
    goldTests: [],
    goldImpactFiles: [`${DART_HTTP}/multipart_file.dart`, `${DART_HTTP}/response.dart`],
    includeFiles: [
      `${DART_HTTP}/utils.dart`,
      `${DART_HTTP}/response.dart`,
      `${DART_HTTP}/multipart_file.dart`,
    ],
    limitNote:
      "plain top-level dart calls through the relative utils.dart import (response.dart:13, multipart_file.dart) verified in source; no in-scope test file calls this symbol, so test gold is empty.",
  },
  {
    id: "real-scala-lineContents",
    language: "scala",
    serenaLanguage: "scala",
    subpath: "",
    realRepoDir: "scala",
    repoLabel: "scala/scala-parser-combinators",
    targetFile: `${SCALA_INPUT}/OffsetPosition.scala`,
    exportedName: "lineContents",
    definitions: [{ file: `${SCALA_INPUT}/OffsetPosition.scala`, line: 68, name: "lineContents" }],
    goldCallers: [`${SCALA_TEST_INPUT}/OffsetPositionTest.scala`],
    goldImporters: [],
    goldTests: [`${SCALA_TEST_INPUT}/OffsetPositionTest.scala`],
    goldImpactFiles: [`${SCALA_TEST_INPUT}/OffsetPositionTest.scala`],
    includeFiles: [
      `${SCALA_INPUT}/OffsetPosition.scala`,
      `${SCALA_TEST_INPUT}/OffsetPositionTest.scala`,
    ],
    limitNote:
      "op.lineContents member calls in OffsetPositionTest verified in source (same package, no import edge). OffsetPosition.scala is a CIE parser-failure file with recovered declarations; CIE composes the two Scala package clauses (scala + util.parsing.input) and emits paren-less field access as a call fact, so the test caller resolves. Position.scala trait/longString callers are outside the whitelist scope.",
  },
  {
    id: "real-r-pluralize",
    language: "r",
    serenaLanguage: "r",
    subpath: "",
    realRepoDir: "r",
    repoLabel: "r-lib/cli",
    targetFile: "R/pluralize.R",
    exportedName: "pluralize",
    definitions: [{ file: "R/pluralize.R", line: 185, name: "pluralize" }],
    goldCallers: ["tests/testthat/test-pluralization.R"],
    goldImporters: [],
    goldTests: ["tests/testthat/test-pluralization.R"],
    goldImpactFiles: ["tests/testthat/test-pluralization.R"],
    includeFiles: ["DESCRIPTION", "R/pluralize.R", "tests/testthat/test-pluralization.R"],
    limitNote:
      "pluralize() calls in test-pluralization.R verified in source; the test file has no source()/library() edge to R/pluralize.R inside the whitelist, so importer gold is empty. CIE binds the call through the same-package testthat context (the test file lives under the owning DESCRIPTION package's tests/ tree, is unambiguous, and unshadowed); other packages' test files never bind across packages.",
  },
  {
    id: "real-erlang-path",
    language: "erlang",
    serenaLanguage: "erlang",
    subpath: "",
    realRepoDir: "erlang",
    repoLabel: "ninenines/cowboy",
    targetFile: "src/cowboy_req.erl",
    exportedName: "path",
    definitions: [{ file: "src/cowboy_req.erl", line: 220, name: "path" }],
    goldCallers: ["test/handlers/echo_h.erl", "test/handlers/resp_h.erl"],
    goldImporters: [],
    goldTests: ["test/handlers/echo_h.erl", "test/handlers/resp_h.erl"],
    goldImpactFiles: ["test/handlers/echo_h.erl", "test/handlers/resp_h.erl"],
    includeFiles: ["src/cowboy_req.erl", "test/handlers/echo_h.erl", "test/handlers/resp_h.erl"],
    limitNote:
      "cowboy_req:path/1 remote calls verified at echo_h.erl:20/49/62/113 and resp_h.erl:28; erlang remote calls carry no import edge so importer gold is empty. The function clause starts at line 220 (the -spec line is 219).",
  },
  {
    id: "real-terraform-create_bucket",
    language: "terraform",
    serenaLanguage: "terraform",
    subpath: "",
    realRepoDir: "terraform",
    repoLabel: "terraform-aws-modules/terraform-aws-s3-bucket",
    targetFile: "variables.tf",
    exportedName: "create_bucket",
    definitions: [{ file: "variables.tf", line: 3, name: "create_bucket" }],
    goldCallers: ["main.tf"],
    goldImporters: [],
    goldTests: [],
    goldImpactFiles: ["main.tf"],
    includeFiles: ["variables.tf", "main.tf"],
    limitNote:
      "var.create_bucket traversal verified at main.tf:26 (root module); terraform has no import/test relationship for variables, so importer/test gold are empty.",
  },
  {
    id: "real-solidity-add",
    language: "solidity",
    serenaLanguage: "solidity",
    subpath: "",
    realRepoDir: "solidity",
    repoLabel: "Uniswap/v2-core",
    targetFile: "contracts/libraries/SafeMath.sol",
    exportedName: "add",
    definitions: [{ file: "contracts/libraries/SafeMath.sol", line: 6, name: "add" }],
    goldCallers: ["contracts/UniswapV2ERC20.sol", "contracts/UniswapV2Pair.sol"],
    goldImporters: ["contracts/UniswapV2ERC20.sol"],
    goldTests: [],
    goldImpactFiles: ["contracts/UniswapV2ERC20.sol", "contracts/UniswapV2Pair.sol"],
    includeFiles: [
      "contracts/libraries/SafeMath.sol",
      "contracts/UniswapV2ERC20.sol",
      "contracts/UniswapV2Pair.sol",
    ],
    limitNote:
      "SafeMath.add via `using SafeMath for uint` verified in UniswapV2ERC20.sol (totalSupply.add/balanceOf.add) and UniswapV2Pair.sol (rootK.mul(5).add). Only UniswapV2ERC20.sol directly imports SafeMath.sol (line 4); UniswapV2Pair.sol has no direct SafeMath import in source, so it is caller-only gold. CIE binds the chained .add through Pair's using-for directive naming SafeMath plus the unique library declaration.",
  },
  {
    id: "real-nix-buildPackage",
    language: "nix",
    serenaLanguage: "nix",
    subpath: "",
    realRepoDir: "nix",
    repoLabel: "nix-community/naersk",
    targetFile: "default.nix",
    exportedName: "buildPackage",
    definitions: [{ file: "default.nix", line: 27, name: "buildPackage" }],
    goldCallers: ["examples/hello-world/flake.nix", "readme.nix"],
    goldImporters: [],
    goldTests: [],
    goldImpactFiles: ["examples/hello-world/flake.nix", "readme.nix"],
    includeFiles: ["default.nix", "examples/hello-world/flake.nix", "readme.nix"],
    limitNote:
      "naersk(.').buildPackage attribute accesses verified at examples/hello-world/flake.nix:22 and readme.nix:10; CIE binds the attribute access when the base binding is assigned via pkgs.callPackage (readme.nix even references ./default.nix directly) and the attribute name is declared exactly once in the snapshot.",
  },
  {
    id: "real-objc-null",
    language: "objc",
    serenaLanguage: "objc",
    subpath: "",
    realRepoDir: "objc",
    repoLabel: "jspahrsummers/libextobjc",
    targetFile: "extobjc/EXTNil.m",
    exportedName: "null",
    definitions: [{ file: "extobjc/EXTNil.m", line: 23, name: "null" }],
    goldCallers: ["Tests/EXTNilTest.m"],
    goldImporters: [],
    goldTests: ["Tests/EXTNilTest.m"],
    goldImpactFiles: ["Tests/EXTNilTest.m"],
    includeFiles: ["extobjc/EXTNil.m", "extobjc/EXTNil.h", "Tests/EXTNilTest.m", "Tests/EXTNilTest.h"],
    limitNote:
      "[EXTNil null] sends verified at EXTNilTest.m:16/37/48. The import edge is header-mediated (EXTNilTest.m -> EXTNilTest.h -> EXTNil.h), not a direct .m -> EXTNil.m import, so importer gold is empty. CIE names the method by its selector (`null`, not body identifiers), scans the parser-failure headers' #import lines for the header chain, and abstains on capitalised external receivers such as [NSNull null].",
  },
  {
    id: "real-luau-concat",
    language: "luau",
    serenaLanguage: "luau",
    subpath: "",
    realRepoDir: "luau",
    repoLabel: "Roblox/luau",
    targetFile: "tests/conformance/basic.luau",
    exportedName: "concat",
    definitions: [{ file: "tests/conformance/basic.luau", line: 4, name: "concat" }],
    goldCallers: ["tests/conformance/basic.luau"],
    goldImporters: [],
    goldTests: ["tests/conformance/basic.luau"],
    goldImpactFiles: ["tests/conformance/basic.luau"],
    includeFiles: ["tests/conformance/basic.luau"],
    limitNote:
      "self-recursive concat definition (line 4) and same-file conformance calls verified in source; a single-file conformance script has no require/import edge, so importer gold is empty.",
  },
  {
    id: "real-cobol-average-salary",
    language: "cobol",
    serenaLanguage: "cobol",
    subpath: "",
    realRepoDir: "cobol",
    repoLabel: "openmainframeproject/cobol-programming-course",
    targetFile: COBOL_DEPTPAY,
    exportedName: "AVERAGE-SALARY",
    definitions: [{ file: COBOL_DEPTPAY, line: 19, name: "AVERAGE-SALARY" }],
    goldCallers: [COBOL_DEPTPAY],
    goldImporters: [],
    goldTests: [],
    goldImpactFiles: [COBOL_DEPTPAY],
    includeFiles: [COBOL_DEPTPAY, COBOL_EMPPAY],
    limitNote:
      "PERFORM AVERAGE-SALARY verified at DEPTPAY.CBL:15 (same-program paragraph). No course program CALLs another course program (only the external DSNTIAR), so there is no cross-program caller/importer gold; EMPPAY.CBL is an in-scope decoy program.",
  },
  {
    id: "real-razor-child",
    language: "razor",
    serenaLanguage: "razor",
    subpath: "",
    realRepoDir: "razor",
    repoLabel: "dotnet/blazor-samples",
    targetFile: `${RAZOR8}/Shared/Child.razor`,
    exportedName: "Child",
    definitions: [{ file: `${RAZOR8}/Shared/Child.razor`, line: 1, name: "Child" }],
    goldCallers: [`${RAZOR8}/Pages/ParentChild.razor`],
    goldImporters: [],
    goldTests: [],
    goldImpactFiles: [`${RAZOR8}/Pages/ParentChild.razor`],
    includeFiles: [`${RAZOR8}/Shared/Child.razor`, `${RAZOR8}/Pages/ParentChild.razor`],
    limitNote:
      "Blazor component usage <Child> verified at ParentChild.razor:7; the component is defined by the Child.razor file stem (line 1) with @code properties only. CIE emits the PascalCase file-stem component declaration at line 1 and binds the <Child> usage when the stem is unique in the snapshot.",
  },
] as MultilangGoldCase[]);
