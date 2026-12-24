/**
 * Test Intelligence (T1): pure, deterministic semantic test-role classification
 * layered over supplied CIE declarations, calls, imports, relations and
 * observed-coverage facts. This module builds no second index or graph and
 * touches no filesystem, store, config, tool or runner: every input is passed
 * in by the caller, nothing is executed, and the structural kind of a CIE
 * declaration is never mutated — the semantic role is additive metadata
 * beside it (`structuralKind` is copied verbatim).
 *
 * Honesty contract:
 * - Roles are inferred from path/name/decorator/call/import/framework markers
 *   and carry labelled evidence + confidence; `unknown` is a valid result.
 * - `COVERS` relations exist only for explicitly supplied observed coverage.
 *   Static imports/calls produce static candidates, never coverage claims.
 * - Impact results are candidate sets. They are `partial` unless the caller
 *   asserts the input was complete (`inputComplete`) and no gap or cap bit;
 *   cycles, unresolved/dynamic/re-export/fixture/config gaps are named.
 * - Selection/prioritization metadata is declarative only (`not-executed`):
 *   runner hints (vitest/jest/pytest-testmon/cargo-nextest/nx/...) describe
 *   how a caller could select tests; this module never runs anything.
 */

import type { MultilangSyntaxFileFacts } from "./syntax-multilang.ts";
import { isMultilangTestPath } from "./resolver-multilang.ts";
import { isTestPath } from "./query.ts";
import type { SyntaxFileFacts, SyntaxRange } from "./syntax.ts";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type TestSemanticRole =
  | "test_case" | "test_suite" | "test_fixture" | "test_helper"
  | "test_setup" | "test_teardown" | "test_mock" | "production" | "unknown";

export type TestFramework =
  | "vitest" | "jest" | "playwright" | "node-test" | "pytest" | "unittest"
  | "rust-cargo" | "go-testing" | "junit" | "generic" | "unknown";

export type TestConfidenceLabel = "high" | "medium" | "low";
export type TestEvidenceSource =
  | "framework-import" | "framework-config" | "path" | "name" | "decorator"
  | "call" | "import" | "language-convention" | "graph-edge" | "observed-coverage" | "test-file";

export interface TestEvidenceLabel {
  readonly source: TestEvidenceSource;
  readonly detail: string;
}

export interface TestDeclarationFact {
  readonly name: string | null;
  readonly kind: string;
  readonly signature?: string;
  readonly text?: string;
  readonly enclosingName?: string | null;
  readonly exported?: boolean;
  readonly visibility?: string | null;
  readonly decorators?: readonly string[];
  readonly range?: SyntaxRange;
}

export interface TestCallFact {
  readonly kind?: string;
  readonly calleeText: string;
  readonly calleeBaseName?: string | null;
  readonly calleePropertyName?: string | null;
  readonly text?: string;
  readonly enclosingName?: string | null;
  readonly range?: SyntaxRange;
}

export interface TestImportBindingFact {
  readonly kind?: string;
  readonly sourceName?: string | null;
  readonly localName?: string | null;
  readonly exportedName?: string | null;
  readonly isTypeOnly?: boolean;
}

export interface TestImportFact {
  readonly specifier: string | null;
  readonly text?: string;
  readonly bindings?: readonly TestImportBindingFact[];
  readonly isReExport?: boolean;
  readonly isTypeOnly?: boolean;
}

export interface TestIntelligenceFileInput {
  readonly path: string;
  readonly language?: string | null;
  readonly grammar?: string | null;
  readonly declarations?: readonly TestDeclarationFact[];
  readonly calls?: readonly TestCallFact[];
  readonly imports?: readonly TestImportFact[];
  /** Optional source text used only for marker detection (decorators, config keys). */
  readonly content?: string;
  readonly truncated?: boolean;
}

export interface TestFrameworkDetection {
  readonly framework: TestFramework;
  readonly confidence: TestConfidenceLabel;
  readonly evidence: readonly TestEvidenceLabel[];
}

export interface TestFrameworkDetectionInput {
  readonly path: string;
  readonly language?: string | null;
  readonly grammar?: string | null;
  readonly imports?: readonly (string | TestImportFact)[];
  readonly specifiers?: readonly string[];
  readonly configPaths?: readonly string[];
  readonly configContents?: readonly { readonly path: string; readonly content: string }[];
  readonly content?: string;
}

export type TestFileCategory = "test" | "production" | "fixture" | "helper" | "setup" | "config" | "unknown";

export interface TestFileClassification {
  readonly path: string;
  readonly category: TestFileCategory;
  readonly isTestFile: boolean;
  readonly framework: TestFramework;
  readonly confidence: TestConfidenceLabel;
  readonly evidence: readonly TestEvidenceLabel[];
}

export interface TestEntity {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  /** Structural CIE kind, copied verbatim; classification never changes it. */
  readonly structuralKind: string;
  readonly role: TestSemanticRole;
  readonly framework: TestFramework;
  readonly confidence: TestConfidenceLabel;
  readonly evidence: readonly TestEvidenceLabel[];
  readonly synthetic: boolean;
  readonly enclosingName?: string | null;
  readonly range?: SyntaxRange;
  /** Test ids statically related (import/call/edge) to this entity. Never a coverage claim. */
  readonly staticCandidateTestIds?: readonly string[];
  /** Test ids observed to cover this entity (only from supplied observed coverage). */
  readonly observedCoveredBy?: readonly string[];
}

export type TestSpecializedRelationType =
  | "CONTAINS_TEST" | "USES_FIXTURE" | "USES_MOCK" | "USES_SETUP" | "PARAMETERIZED_BY" | "COVERS";

export interface TestRelation {
  readonly type: TestSpecializedRelationType;
  readonly fromId: string;
  readonly toId: string;
  readonly provenance: "static" | "observed";
  readonly confidence: TestConfidenceLabel;
  readonly evidence: readonly TestEvidenceLabel[];
}

export interface TestGraphEdgeInput {
  readonly fromPath: string;
  readonly toPath: string;
  readonly fromSymbol?: string;
  readonly toSymbol?: string;
  readonly kind: string;
  readonly provenance?: "static" | "observed";
  readonly confidence?: TestConfidenceLabel | string;
  readonly isDynamic?: boolean;
  readonly isReExport?: boolean;
  readonly unresolved?: boolean;
}

export interface TestIntelligenceEdge {
  readonly fromId: string;
  readonly toId: string;
  readonly kind: string;
  readonly provenance: "static" | "observed";
  readonly confidence: TestConfidenceLabel;
  readonly detail?: string;
}

export interface ObservedCoverageInput {
  readonly testId?: string;
  readonly testPath?: string;
  readonly testName?: string;
  readonly coveredPath: string;
  readonly coveredSymbol?: string;
  readonly source: string;
  readonly runId?: string;
}

export type TestGapKind =
  | "cycle" | "unresolved" | "dynamic" | "re-export" | "fixture" | "config"
  | "depth-limit" | "candidate-limit" | "path-limit" | "truncated" | "unknown-framework";

export interface TestIntelligenceGap {
  readonly kind: TestGapKind;
  readonly detail: string;
  readonly path?: string;
  readonly symbol?: string;
}

export interface TestSelectionOptions {
  readonly pytestTestmon?: boolean;
  readonly cargoNextest?: boolean;
  readonly nx?: boolean;
}

export interface TestPrioritizationSignal {
  readonly lastOutcome?: "failed" | "passed" | "unknown";
  readonly durationMs?: number;
}

export interface TestSelectionMetadata {
  readonly framework: TestFramework;
  /** Declarative runner hint only; nothing is executed by this module. */
  readonly runnerHint: string | null;
  readonly execution: "not-executed";
  readonly pattern: string;
  readonly priorFailure?: boolean;
  readonly durationMs?: number;
}

export interface TestIntelligenceOptions {
  readonly maxEntities?: number;
  readonly maxRelations?: number;
  readonly maxSynthetic?: number;
  readonly configPaths?: readonly string[];
  readonly configContents?: readonly { readonly path: string; readonly content: string }[];
  readonly graphEdges?: readonly TestGraphEdgeInput[];
  readonly unresolved?: readonly (string | { readonly path?: string; readonly file?: string; readonly specifier?: string; readonly symbol?: string; readonly name?: string; readonly reason?: string; readonly kind?: string })[];
  readonly observedCoverage?: readonly ObservedCoverageInput[];
  readonly selection?: TestSelectionOptions;
}

export interface TestIntelligenceModel {
  readonly entities: readonly TestEntity[];
  readonly files: readonly TestFileClassification[];
  readonly relations: readonly TestRelation[];
  /** Normalized dependency edges (dependent -> dependency) incl. specialized relations. */
  readonly edges: readonly TestIntelligenceEdge[];
  readonly gaps: readonly TestIntelligenceGap[];
  readonly limits: readonly string[];
  readonly truncated: boolean;
  readonly partial: boolean;
  readonly configMarkers: readonly string[];
  readonly stats: {
    readonly files: number;
    readonly entities: number;
    readonly synthetic: number;
    readonly relations: number;
    readonly observedCovers: number;
  };
}

export const TEST_INTELLIGENCE_DEFAULT_MAX_ENTITIES = 10_000;
export const TEST_INTELLIGENCE_DEFAULT_MAX_RELATIONS = 20_000;
export const TEST_INTELLIGENCE_DEFAULT_MAX_SYNTHETIC = 5_000;

// ---------------------------------------------------------------------------
// Small deterministic helpers
// ---------------------------------------------------------------------------

function ev(source: TestEvidenceSource, detail: string): TestEvidenceLabel {
  return { source, detail };
}
function normalizePath(path: string): string {
  let p = path.replace(/\\/g, "/");
  while (p.startsWith("./")) p = p.slice(2);
  return p.replace(/\/{2,}/g, "/");
}
function basename(path: string): string {
  const n = normalizePath(path);
  const i = n.lastIndexOf("/");
  return i < 0 ? n : n.slice(i + 1);
}
function extOf(path: string): string {
  const b = basename(path).toLowerCase();
  const i = b.lastIndexOf(".");
  return i <= 0 ? "" : b.slice(i);
}
function dirOf(path: string): string {
  const n = normalizePath(path);
  const i = n.lastIndexOf("/");
  return i < 0 ? "" : n.slice(0, i);
}
function bareName(name: string | null | undefined): string {
  if (name === null || name === undefined) return "";
  const parts = name.split(/\.|::/).filter((p) => p.length > 0);
  return parts[parts.length - 1] ?? "";
}
function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function sanitizeCap(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}
function confidenceRank(c: TestConfidenceLabel): number {
  return c === "high" ? 3 : c === "medium" ? 2 : 1;
}
function maxConfidence(a: TestConfidenceLabel, b: TestConfidenceLabel): TestConfidenceLabel {
  return confidenceRank(a) >= confidenceRank(b) ? a : b;
}
function firstStringLiteral(text: string): string | null {
  const m = /\(\s*(['"`])((?:(?!\1).)*)\1/.exec(text);
  const v = m?.[2];
  return v !== undefined && v.trim().length > 0 ? v.trim().slice(0, 120) : null;
}
function rangeContains(outer: SyntaxRange | undefined, inner: SyntaxRange | undefined): boolean {
  if (outer === undefined || inner === undefined) return false;
  return inner.startUtf16 >= outer.startUtf16 && inner.endUtf16 <= outer.endUtf16 && (outer.endUtf16 - outer.startUtf16) > (inner.endUtf16 - inner.startUtf16);
}
function isJsLike(path: string): boolean {
  return [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"].includes(extOf(path));
}

// ---------------------------------------------------------------------------
// Framework detection
// ---------------------------------------------------------------------------

const JS_FRAMEWORK_IMPORTS: readonly { readonly prefix: string; readonly framework: TestFramework }[] = [
  { prefix: "vitest", framework: "vitest" },
  { prefix: "@jest/", framework: "jest" },
  { prefix: "jest", framework: "jest" },
  { prefix: "babel-jest", framework: "jest" },
  { prefix: "@playwright/test", framework: "playwright" },
  { prefix: "playwright/test", framework: "playwright" },
  { prefix: "node:test", framework: "node-test" },
];

function specifierOf(entry: string | TestImportFact): string | null {
  return typeof entry === "string" ? entry : entry.specifier;
}

export function detectTestFramework(input: TestFrameworkDetectionInput): TestFrameworkDetection {
  const path = normalizePath(input.path);
  const base = basename(path).toLowerCase();
  const ext = extOf(path);
  const specs: string[] = [
    ...(input.imports ?? []).map(specifierOf).filter((s): s is string => s !== null),
    ...(input.specifiers ?? []),
  ].map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0);
  const configPaths = [...(input.configPaths ?? []), ...(input.configContents ?? []).map((c) => c.path), path];

  // 1. Framework imports are the strongest marker.
  for (const spec of specs) {
    if (spec === "playwright") return { framework: "playwright", confidence: "high", evidence: [ev("framework-import", `import "${spec}"`)] };
    for (const rule of JS_FRAMEWORK_IMPORTS) {
      if (spec === rule.prefix || spec.startsWith(`${rule.prefix}/`) || (rule.prefix.endsWith("/") && spec.startsWith(rule.prefix))) {
        return { framework: rule.framework, confidence: "high", evidence: [ev("framework-import", `import "${spec}"`)] };
      }
    }
    if (spec === "pytest" || spec.startsWith("pytest/")) return { framework: "pytest", confidence: "high", evidence: [ev("framework-import", `import "${spec}"`)] };
    if (spec === "unittest" || spec.startsWith("unittest/")) return { framework: "unittest", confidence: "high", evidence: [ev("framework-import", `import "${spec}"`)] };
  }

  const isPy = ext === ".py" || ext === ".pyi" || input.language === "python" || input.grammar === "python";
  const isRs = ext === ".rs" || input.language === "rust" || input.grammar === "rust";
  const isGo = ext === ".go" || input.language === "go" || input.grammar === "go";
  const isJvm = [".java", ".kt", ".kts", ".scala"].includes(ext) || input.language === "java" || input.language === "kotlin";

  // 2. Config files (guarded by language family so a stray config in a
  //    polyglot repo does not relabel unrelated sources).
  for (const cfgRaw of configPaths) {
    const cfg = normalizePath(cfgRaw).toLowerCase();
    const cb = basename(cfg);
    if (isJsLike(path) && /^(vitest|jest|playwright)\.config\./.test(cb)) {
      const fw: TestFramework = cb.startsWith("vitest") ? "vitest" : cb.startsWith("jest") ? "jest" : "playwright";
      return { framework: fw, confidence: "high", evidence: [ev("framework-config", `config ${basename(cfgRaw)}`)] };
    }
    if (isPy && (cb === "pytest.ini" || cb === "pyproject.toml" || cb === "setup.cfg" || cb === "conftest.py")) {
      return { framework: "pytest", confidence: cb === "conftest.py" ? "medium" : "high", evidence: [ev("framework-config", `config ${basename(cfgRaw)}`)] };
    }
    if (isRs && (cb === "cargo.toml" || cb.endsWith("nextest.toml"))) {
      return { framework: "rust-cargo", confidence: "high", evidence: [ev("framework-config", `config ${basename(cfgRaw)}`)] };
    }
    if (isGo && cb === "go.mod") {
      return { framework: "go-testing", confidence: "medium", evidence: [ev("framework-config", "config go.mod")] };
    }
    if (isJvm && (cb === "pom.xml" || cb.startsWith("build.gradle"))) {
      return { framework: "junit", confidence: "medium", evidence: [ev("framework-config", `config ${basename(cfgRaw)}`)] };
    }
  }
  for (const c of input.configContents ?? []) {
    const content = c.content.toLowerCase();
    if (isPy && content.includes("pytest")) return { framework: "pytest", confidence: "medium", evidence: [ev("framework-config", `config content ${basename(c.path)} mentions pytest`)] };
    if (isJsLike(path) && content.includes("vitest")) return { framework: "vitest", confidence: "medium", evidence: [ev("framework-config", `config content ${basename(c.path)} mentions vitest`)] };
  }

  // 3. Path/language conventions for the supported tiers.
  const testish = isTestPath(path) || isMultilangTestPath(path);
  if (isGo && /(_test|\.test)\.go$/.test(base)) return { framework: "go-testing", confidence: "medium", evidence: [ev("path", "Go _test.go convention")] };
  if (isRs && testish) return { framework: "rust-cargo", confidence: "medium", evidence: [ev("path", "Rust tests/ convention")] };
  if (isPy && testish) return { framework: "pytest", confidence: "medium", evidence: [ev("path", "Python test-file convention")] };
  if (isJvm && testish) return { framework: "junit", confidence: "medium", evidence: [ev("path", "JVM Test-path convention")] };
  if (isJsLike(path)) {
    if (testish) return { framework: "generic", confidence: "medium", evidence: [ev("path", "JS/TS test-path convention without framework import")] };
    return { framework: "unknown", confidence: "low", evidence: [ev("path", "no test marker")] };
  }
  if (testish) return { framework: "generic", confidence: "low", evidence: [ev("path", "test-path convention")] };
  return { framework: "unknown", confidence: "low", evidence: [ev("path", "no framework marker")] };
}

// ---------------------------------------------------------------------------
// File classification
// ---------------------------------------------------------------------------

const CONFIG_BASENAMES = new Set(["cargo.toml", "go.mod", "pom.xml", "nx.json", "pytest.ini"]);

function classifyFile(input: TestIntelligenceFileInput, detection: TestFrameworkDetection): TestFileClassification {
  const path = normalizePath(input.path);
  const base = basename(path).toLowerCase();
  const segments = path.split("/").slice(0, -1).map((s) => s.toLowerCase());
  const evidence: TestEvidenceLabel[] = [...detection.evidence];
  const isConfig = CONFIG_BASENAMES.has(base) || /^(vitest|jest|playwright)\.config\./.test(base) || base === "nextest.toml" || base === "build.gradle" || base.startsWith("build.gradle.") || base === ".config";
  if (isConfig) return { path, category: "config", isTestFile: false, framework: detection.framework, confidence: "high", evidence: [...evidence, ev("path", "framework/tool config file")] };
  if (base === "conftest.py") return { path, category: "fixture", isTestFile: true, framework: detection.framework, confidence: "high", evidence: [...evidence, ev("path", "conftest.py fixture root")] };
  if (segments.includes("fixtures") || segments.includes("__fixtures__") || segments.includes("fixture") || /(^|[^a-z])fixtures?([^a-z]|$)/.test(base)) {
    return { path, category: "fixture", isTestFile: true, framework: detection.framework, confidence: maxConfidence(detection.confidence, "medium"), evidence: [...evidence, ev("path", "fixtures location")] };
  }
  if (segments.includes("helpers") || segments.includes("__helpers__") || segments.includes("test_helpers") || segments.includes("helper") || /(test[-_]?helper|helpers?|support)/.test(base) && (isTestPath(path) || isMultilangTestPath(path))) {
    return { path, category: "helper", isTestFile: true, framework: detection.framework, confidence: "medium", evidence: [...evidence, ev("path", "test helper/support location")] };
  }
  if (/(^test[-_]?setup|setup[-_]?tests?|test[-_]?setup)/.test(base) || segments.includes("setup")) {
    return { path, category: "setup", isTestFile: true, framework: detection.framework, confidence: "medium", evidence: [...evidence, ev("path", "test setup location")] };
  }
  if (isTestPath(path) || isMultilangTestPath(path)) {
    return { path, category: "test", isTestFile: true, framework: detection.framework, confidence: detection.confidence, evidence };
  }
  return { path, category: "production", isTestFile: false, framework: detection.framework, confidence: "low", evidence: [...evidence, ev("path", "non-test path")] };
}

// ---------------------------------------------------------------------------
// Symbol classification
// ---------------------------------------------------------------------------

export interface TestSymbolSignal {
  readonly path: string;
  readonly name: string | null;
  readonly kind?: string;
  readonly signature?: string;
  readonly text?: string;
  readonly enclosingName?: string | null;
  readonly language?: string | null;
  readonly grammar?: string | null;
  readonly framework?: TestFramework;
  readonly fileCategory?: TestFileCategory;
  readonly decorators?: readonly string[];
}

export interface TestSymbolClassification {
  readonly role: TestSemanticRole;
  readonly framework: TestFramework;
  readonly confidence: TestConfidenceLabel;
  readonly evidence: readonly TestEvidenceLabel[];
}

const SETUP_NAMES = new Set(["setup", "setupmethod", "setupclass", "setupmodule", "setupfunction", "beforeeach", "beforeall", "beforesuite", "setupeach"]);
const TEARDOWN_NAMES = new Set(["teardown", "teardownmethod", "teardownclass", "teardownmodule", "teardownfunction", "aftereach", "afterall", "aftersuite"]);

function normalizedKey(name: string): string {
  return name.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
}
function hasMockMarker(name: string): boolean {
  return /(^|[_\s])(mock|stub|fake|spy)([_\sA-Z0-9]|$)/.test(name)
    || /(Mock|Stub|Fake|Spy)([A-Z0-9_]|$)/.test(name)
    || /^(mock|stub|fake|spy|makeMock|createMock|buildMock)/i.test(name);
}
function hasFixtureMarker(name: string): boolean {
  return /fixture/i.test(name);
}
function hasHelperMarker(name: string): boolean {
  return /(^|[_\s])(helper|helpers|support|util|factory)([_\sA-Z0-9]|$)/i.test(name) || /(Helper|Support|Factory)$/.test(name);
}

export function classifyTestSymbol(signal: TestSymbolSignal): TestSymbolClassification {
  const path = normalizePath(signal.path);
  const name = bareName(signal.name);
  const kind = (signal.kind ?? "").toLowerCase();
  const blob = [signal.signature ?? "", signal.text ?? "", ...(signal.decorators ?? [])].join("\n");
  const fileCategory = signal.fileCategory ?? (isTestPath(path) || isMultilangTestPath(path) ? "test" : "production");
  const detection: TestFrameworkDetection = signal.framework !== undefined
    ? { framework: signal.framework, confidence: "medium", evidence: [ev("framework-import", "framework supplied by caller")] }
    : detectTestFramework({ path, language: signal.language, grammar: signal.grammar });
  const framework = detection.framework;
  const testCtx = fileCategory === "test" || fileCategory === "fixture" || fileCategory === "helper" || fileCategory === "setup" || (framework !== "unknown" && isTestPath(path)) || isMultilangTestPath(path);

  const finish = (role: TestSemanticRole, confidence: TestConfidenceLabel, evidence: TestEvidenceLabel[]): TestSymbolClassification =>
    ({ role, framework, confidence, evidence: [...detection.evidence.filter((e) => e.source !== "path" || role === "production"), ...evidence] });

  // Decorators / attributes first: they are explicit author intent.
  if (/@pytest\.fixture\b|@fixture\b|#\[.*\bfixture\b/i.test(blob)) return finish("test_fixture", "high", [ev("decorator", "fixture decorator")]);
  if (/@(Before(All|Each)?|BeforeSuite)\b/.test(blob)) return finish("test_setup", "high", [ev("decorator", "JUnit @Before* hook")]);
  if (/@(After(All|Each)?|AfterSuite)\b/.test(blob)) return finish("test_teardown", "high", [ev("decorator", "JUnit @After* hook")]);
  if (/@(Test|ParameterizedTest|RepeatedTest|Theory)\b|#\[(tokio::)?test\]|@cest\b/i.test(blob)) {
    return finish("test_case", "high", [ev("decorator", "test decorator/attribute")]);
  }
  if (/parametrize|@Theory\b/i.test(blob)) return finish("test_case", "high", [ev("decorator", "parameterized test marker")]);

  const key = normalizedKey(name);
  if (name.length > 0 && SETUP_NAMES.has(key)) return finish("test_setup", "high", [ev("name", `setup hook name "${name}"`)]);
  if (name.length > 0 && TEARDOWN_NAMES.has(key)) return finish("test_teardown", "high", [ev("name", `teardown hook name "${name}"`)]);
  if (name.length > 0 && hasMockMarker(name)) return finish("test_mock", testCtx ? "high" : "medium", [ev("name", `mock/stub/fake name "${name}"`)]);
  if (name.length > 0 && hasFixtureMarker(name)) return finish("test_fixture", testCtx ? "high" : "medium", [ev("name", `fixture name "${name}"`)]);
  if (basename(path).toLowerCase() === "conftest.py" && name.length > 0 && (kind === "function" || kind === "method")) {
    return finish("test_fixture", "high", [ev("path", "conftest.py declaration")]);
  }

  // Enclosing suite class (JUnit/Go-style methods inside a Test* type).
  const enclosing = bareName(signal.enclosingName);
  if (enclosing.length > 0 && /(Test|Tests|Suite|Spec)$/.test(enclosing) && (kind === "method" || kind === "function")) {
    return finish("test_case", "medium", [ev("name", `method of suite "${enclosing}"`)]);
  }

  // Test-case naming conventions.
  if (name.length > 0 && (/^test([_A-Z0-9]|$)/.test(name) || /^Test[A-Z0-9_]/.test(name) || /^Benchmark[A-Z0-9_]/.test(name) || /^it([_\s]|$)/i.test(name) || name === "test" || name === "it")) {
    const conf: TestConfidenceLabel = testCtx || framework !== "unknown" ? "high" : "medium";
    return finish("test_case", conf, [ev("name", `test-case name "${name}"`)]);
  }
  if (name.length > 0 && /(Test|Tests|Suite|Spec)$/.test(name) && ["class", "struct", "record", "module", "namespace", "interface"].includes(kind)) {
    return finish("test_suite", testCtx ? "high" : "medium", [ev("name", `suite type name "${name}"`)]);
  }
  if (name.length > 0 && hasHelperMarker(name) && testCtx) return finish("test_helper", "medium", [ev("name", `helper name "${name}"`)]);

  // Context fallbacks.
  if (testCtx) {
    if (fileCategory === "fixture" && (kind === "function" || kind === "method")) return finish("test_helper", "medium", [ev("test-file", "declaration in fixture location")]);
    if (fileCategory === "helper" && name.length > 0) return finish("test_helper", "medium", [ev("test-file", "declaration in helper location")]);
    if (fileCategory === "setup" && (kind === "function" || kind === "method")) return finish("test_setup", "medium", [ev("test-file", "declaration in setup location")]);
    if (["class", "struct", "record"].includes(kind)) return finish("test_suite", "medium", [ev("test-file", "type declared in a test file")]);
    if (kind === "function" || kind === "method" || kind === "constructor") {
      if (/(setup|prepare|arrange)/i.test(name) && /(setup|before)/i.test(name)) return finish("test_setup", "medium", [ev("name", `setup-like name "${name}"`)]);
      if (/(teardown|cleanup)/i.test(name)) return finish("test_teardown", "medium", [ev("name", `teardown-like name "${name}"`)]);
      if (hasHelperMarker(name) || /(factory|builder)/i.test(name)) return finish("test_helper", "medium", [ev("name", `helper-like name "${name}"`)]);
      return finish("test_case", "medium", [ev("test-file", "callable declared in a test/framework file")]);
    }
    return finish("unknown", "low", [ev("test-file", "non-callable declaration in test context without a stronger marker")]);
  }
  if (name.length === 0) return finish("unknown", "low", [ev("name", "anonymous declaration without a test marker")]);
  return finish(fileCategory === "production" ? "production" : "unknown", fileCategory === "production" ? "medium" : "low",
    [ev("path", "declaration outside test context")]);
}

// ---------------------------------------------------------------------------
// CIE fact adapters (additive: inputs are copied, never mutated)
// ---------------------------------------------------------------------------

export function testIntelligenceFileFromSyntaxFacts(facts: SyntaxFileFacts): TestIntelligenceFileInput {
  return {
    path: facts.path,
    grammar: facts.grammar,
    declarations: facts.declarations.map((d) => ({
      name: d.name, kind: d.kind, signature: d.signature, text: d.text, exported: d.exported, range: d.range,
    })),
    calls: facts.calls.map((c) => ({
      kind: c.kind, calleeText: c.calleeText, calleeBaseName: c.calleeBaseName,
      calleePropertyName: c.calleePropertyName, text: c.text, enclosingName: c.enclosingName, range: c.range,
    })),
    imports: facts.imports.map((s) => ({
      specifier: s.specifier, text: s.text, isReExport: s.isReExport, isTypeOnly: s.isTypeOnly,
      bindings: s.bindings.map((b) => ({ kind: b.kind, sourceName: b.sourceName, localName: b.localName, exportedName: b.exportedName, isTypeOnly: b.isTypeOnly })),
    })),
    truncated: facts.truncated,
  };
}

export function testIntelligenceFileFromMultilangFacts(facts: MultilangSyntaxFileFacts): TestIntelligenceFileInput {
  return {
    path: facts.path,
    language: facts.language,
    grammar: facts.grammar,
    declarations: facts.declarations.map((d) => ({
      name: d.name, kind: d.kind, signature: d.signature, text: d.text,
      enclosingName: d.enclosingName, visibility: d.visibility, exported: d.exported, range: d.range,
    })),
    calls: facts.calls.map((c) => ({
      kind: c.kind, calleeText: c.calleeText, calleeBaseName: c.calleeBaseName,
      calleePropertyName: c.calleePropertyName, text: c.text, enclosingName: c.enclosingName, range: c.range,
    })),
    imports: facts.statements.filter((s) => s.specifier !== null).map((s) => ({
      specifier: s.specifier, text: s.text,
      bindings: s.bindings.map((b) => ({ kind: b.kind, sourceName: b.sourceName, localName: b.localName, exportedName: b.exportedName, isTypeOnly: b.isTypeOnly })),
    })),
    truncated: facts.truncated,
  };
}

// ---------------------------------------------------------------------------
// Model construction
// ---------------------------------------------------------------------------

interface MutableEntity {
  id: string; name: string; path: string; structuralKind: string;
  role: TestSemanticRole; framework: TestFramework; confidence: TestConfidenceLabel;
  evidence: TestEvidenceLabel[]; synthetic: boolean;
  enclosingName?: string | null; range?: SyntaxRange;
  staticCandidateTestIds: string[]; observedCoveredBy: string[];
}

function resolveRelativeImport(fromPath: string, specifier: string, knownFiles: ReadonlySet<string>): string | null {
  const spec = specifier.trim();
  if (spec.length === 0) return null;
  if (spec.startsWith(".")) {
    const dir = dirOf(normalizePath(fromPath));
    const joined = normalizePath(dir.length > 0 ? `${dir}/${spec}` : spec);
    const candidates = [joined,
      ...[".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs", ".py", ".go", ".rs", ".java"].map((e) => `${joined}${e}`),
      ...["index.ts", "index.js", "index.tsx", "index.jsx"].map((e) => `${joined}/${e}`)];
    for (const c of candidates) if (knownFiles.has(c)) return c;
    // Extensionless exact hit with the joined path itself is covered above.
    return null;
  }
  // Non-relative (package/Go-style) specifiers: exact or suffix match among known files.
  const norm = normalizePath(spec);
  if (knownFiles.has(norm)) return norm;
  const sorted = [...knownFiles].sort(cmpStr);
  for (const f of sorted) {
    if (f.endsWith(`/${norm}`) || f.endsWith(`/${norm}.go`) || f.endsWith(`/${norm}.py`)) return f;
  }
  return null;
}

function signatureParams(signature: string | undefined): string[] {
  if (signature === undefined) return [];
  const m = /\(([^()]*)\)/.exec(signature.replace(/\n/g, " "));
  if (m?.[1] === undefined) return [];
  return m[1].split(",").map((p) => p.trim().split(/[\s:=]/)[0] ?? "").filter((p) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(p));
}

export function classifyTestIntelligenceFiles(
  files: readonly TestIntelligenceFileInput[],
  options: TestIntelligenceOptions = {},
): TestIntelligenceModel {
  const maxEntities = sanitizeCap(options.maxEntities, TEST_INTELLIGENCE_DEFAULT_MAX_ENTITIES);
  const maxRelations = sanitizeCap(options.maxRelations, TEST_INTELLIGENCE_DEFAULT_MAX_RELATIONS);
  const maxSynthetic = sanitizeCap(options.maxSynthetic, TEST_INTELLIGENCE_DEFAULT_MAX_SYNTHETIC);
  const configPaths = options.configPaths ?? [];
  const configContents = options.configContents ?? [];
  const limits: string[] = [];
  const gaps: TestIntelligenceGap[] = [];
  let truncated = false;

  const sortedFiles = [...files].sort((a, b) => cmpStr(normalizePath(a.path), normalizePath(b.path)));
  const knownFiles = new Set(sortedFiles.map((f) => normalizePath(f.path)));
  const fileClassifications: TestFileClassification[] = [];
  const fileByPath = new Map<string, TestIntelligenceFileInput>();
  for (const f of sortedFiles) fileByPath.set(normalizePath(f.path), f);

  const entities: MutableEntity[] = [];
  const fileFramework = new Map<string, TestFrameworkDetection>();
  for (const f of sortedFiles) {
    const detection = detectTestFramework({
      path: f.path, language: f.language, grammar: f.grammar,
      imports: f.imports ?? [], configPaths, configContents, content: f.content,
    });
    fileFramework.set(normalizePath(f.path), detection);
    fileClassifications.push(classifyFile(f, detection));
  }
  const fileCategoryByPath = new Map(fileClassifications.map((c) => [c.path, c.category]));

  // Named entities.
  for (const f of sortedFiles) {
    const path = normalizePath(f.path);
    const detection = fileFramework.get(path)!;
    const category = fileCategoryByPath.get(path) ?? "unknown";
    for (const d of f.declarations ?? []) {
      const name = bareName(d.name) || "<anonymous>";
      const cls = classifyTestSymbol({
        path, name: d.name, kind: d.kind, signature: d.signature, text: d.text,
        enclosingName: d.enclosingName, language: f.language, grammar: f.grammar,
        framework: detection.framework, fileCategory: category, decorators: d.decorators,
      });
      entities.push({
        id: "", name, path, structuralKind: d.kind, role: cls.role, framework: cls.framework,
        confidence: cls.confidence, evidence: [...cls.evidence],
        synthetic: false, enclosingName: d.enclosingName ?? null, range: d.range,
        staticCandidateTestIds: [], observedCoveredBy: [],
      });
    }
  }

  // Synthetic entities from unnamed registrations (describe/it/test/t.Run/subTest).
  const namedKeys = new Set(entities.filter((e) => e.name !== "<anonymous>").map((e) => `${e.path}|${e.name}`));
  let syntheticCount = 0;
  const syntheticRanges = new Map<string, { idHint: string }>();
  for (const f of sortedFiles) {
    const path = normalizePath(f.path);
    const detection = fileFramework.get(path)!;
    const category = fileCategoryByPath.get(path) ?? "unknown";
    const calls = [...(f.calls ?? [])].sort((a, b) =>
      ((a.range?.startUtf16 ?? 0) - (b.range?.startUtf16 ?? 0)) || cmpStr(a.calleeText, b.calleeText) || cmpStr(a.text ?? "", b.text ?? ""));
    for (const c of calls) {
      const base = c.calleeBaseName ?? c.calleeText.split(".")[0] ?? "";
      const prop = c.calleePropertyName ?? "";
      const isEach = prop === "each" || /\.each\s*\(/.test(c.calleeText);
      let role: TestSemanticRole | null = null;
      if (["describe", "context", "feature", "suite"].includes(base)) role = "test_suite";
      else if (["it", "test", "specify", "scenario"].includes(base)) role = "test_case";
      else if (prop === "Run" && base.length > 0) role = "test_case";
      else if (base === "subTest" || prop === "subTest") role = "test_case";
      if (role === null) continue;
      const label = firstStringLiteral(c.text ?? c.calleeText);
      if (label === null) {
        limits.push(`unnamed ${base} registration without a string literal skipped in ${path}`);
        continue;
      }
      if (namedKeys.has(`${path}|${label}`)) continue;
      const dedupeKey = `${path}|${role}|${label}|${c.range?.startLine ?? ""}|${c.range?.startUtf16 ?? ""}`;
      if (syntheticRanges.has(dedupeKey)) continue;
      syntheticRanges.set(dedupeKey, { idHint: label });
      if (syntheticCount >= maxSynthetic) { truncated = true; continue; }
      syntheticCount += 1;
      entities.push({
        id: "", name: label, path, structuralKind: "synthetic", role,
        framework: detection.framework,
        confidence: isEach ? "medium" : "high",
        evidence: [...detection.evidence, ev("call", `unnamed ${c.calleeText} registration "${label}"${isEach ? " (parameterized .each)" : ""}`)],
        synthetic: true, enclosingName: c.enclosingName ?? null, range: c.range,
        staticCandidateTestIds: [], observedCoveredBy: [],
      });
    }
    void category;
  }

  // Deterministic ordering, then stable ids.
  entities.sort((a, b) =>
    cmpStr(a.path, b.path)
    || ((a.range?.startUtf16 ?? 0) - (b.range?.startUtf16 ?? 0))
    || (a.synthetic === b.synthetic ? 0 : a.synthetic ? 1 : -1)
    || cmpStr(a.name, b.name) || cmpStr(a.structuralKind, b.structuralKind));
  const seenIds = new Map<string, number>();
  for (const e of entities) {
    const base = e.synthetic
      ? `${e.path}#synthetic:${e.name}@${String(e.range?.startUtf16 ?? 0)}`
      : `${e.path}#${e.name}`;
    const n = (seenIds.get(base) ?? 0) + 1;
    seenIds.set(base, n);
    e.id = n === 1 ? base : `${base}#${n}`;
  }

  // Truncate entities beyond cap (deterministic order above decides).
  let keptEntities = entities;
  if (entities.length > maxEntities) {
    truncated = true;
    limits.push(`entities truncated to ${maxEntities} of ${entities.length}`);
    keptEntities = entities.slice(0, maxEntities);
  }
  const entityById = new Map(keptEntities.map((e) => [e.id, e]));
  const entitiesByPathAndName = new Map<string, MutableEntity>();
  for (const e of keptEntities) {
    const k = `${e.path}|${e.name}`;
    if (!entitiesByPathAndName.has(k)) entitiesByPathAndName.set(k, e);
  }
  const entitiesByName = new Map<string, MutableEntity[]>();
  for (const e of keptEntities) {
    const list = entitiesByName.get(e.name) ?? [];
    list.push(e);
    entitiesByName.set(e.name, list);
  }
  const entitiesByPath = new Map<string, MutableEntity[]>();
  for (const e of keptEntities) {
    const list = entitiesByPath.get(e.path) ?? [];
    list.push(e);
    entitiesByPath.set(e.path, list);
  }

  // Import bindings per file: local name -> resolved target entity/file.
  interface BindingTarget { readonly specifier: string; readonly targetFile: string | null; readonly sourceName: string | null }
  const bindingsByFile = new Map<string, Map<string, BindingTarget>>();
  for (const f of sortedFiles) {
    const path = normalizePath(f.path);
    const map = new Map<string, BindingTarget>();
    for (const im of f.imports ?? []) {
      if (im.specifier === null) continue;
      const targetFile = resolveRelativeImport(path, im.specifier, knownFiles);
      for (const b of im.bindings ?? []) {
        if (b.localName) map.set(b.localName, { specifier: im.specifier, targetFile, sourceName: b.sourceName ?? null });
      }
    }
    bindingsByFile.set(path, map);
  }

  function findEntity(path: string | undefined, name: string | undefined): MutableEntity | null {
    if (name === undefined) return null;
    const bare = bareName(name);
    if (path !== undefined) {
      const hit = entitiesByPathAndName.get(`${normalizePath(path)}|${bare}`);
      if (hit) return hit;
    }
    const list = entitiesByName.get(bare) ?? [];
    return list.length === 1 ? (list[0] as MutableEntity) : null;
  }
  function resolveCalleeTarget(fromPath: string, localName: string): MutableEntity | null {
    const binding = bindingsByFile.get(fromPath)?.get(localName);
    if (binding?.targetFile) {
      const hit = findEntity(binding.targetFile, binding.sourceName ?? localName);
      if (hit) return hit;
    }
    const sameFile = entitiesByPathAndName.get(`${fromPath}|${localName}`);
    if (sameFile) return sameFile;
    const list = entitiesByName.get(localName) ?? [];
    return list.length === 1 ? (list[0] as MutableEntity) : null;
  }

  // Relations.
  const relationMap = new Map<string, TestRelation>();
  const addRelation = (type: TestSpecializedRelationType, fromId: string, toId: string, provenance: "static" | "observed", confidence: TestConfidenceLabel, evidence: TestEvidenceLabel[]): void => {
    const key = `${type}|${fromId}|${toId}`;
    if (relationMap.has(key)) return;
    relationMap.set(key, { type, fromId, toId, provenance, confidence, evidence });
  };
  const testRoles: ReadonlySet<TestSemanticRole> = new Set(["test_case", "test_suite"]);
  const isTestEntity = (e: MutableEntity): boolean => testRoles.has(e.role);

  for (const e of keptEntities) {
    if (isTestEntity(e)) addRelation("CONTAINS_TEST", `file:${e.path}`, e.id, "static", "high", [ev("path", `test entity declared in ${e.path}`)]);
  }
  for (const suite of keptEntities.filter((e) => e.role === "test_suite")) {
    for (const other of keptEntities) {
      if (other.id === suite.id || other.path !== suite.path || other.role !== "test_case") continue;
      const enclosed = bareName(other.enclosingName) === suite.name || rangeContains(suite.range, other.range);
      if (enclosed) addRelation("CONTAINS_TEST", suite.id, other.id, "static", other.synthetic || suite.synthetic ? "medium" : "high",
        [ev("call", "case enclosed by suite")]);
    }
  }

  const callsForEntity = (e: MutableEntity): TestCallFact[] => {
    const f = fileByPath.get(e.path);
    if (!f) return [];
    return (f.calls ?? []).filter((c) =>
      (c.enclosingName !== null && c.enclosingName !== undefined && bareName(c.enclosingName) === e.name)
      || rangeContains(e.range, c.range));
  };
  const DECL_BLOB = (e: MutableEntity): string => {
    const f = fileByPath.get(e.path);
    const d = (f?.declarations ?? []).find((x) => bareName(x.name) === e.name);
    return `${d?.signature ?? ""}\n${d?.text ?? ""}`;
  };

  for (const e of keptEntities) {
    if (!isTestEntity(e)) continue;
    // Parameterized markers on the declaration itself.
    const blob = DECL_BLOB(e);
    if (/parametrize|ParameterizedTest|@Theory\b/i.test(blob)) {
      addRelation("PARAMETERIZED_BY", e.id, "external:parameterized-source", "static", "high", [ev("decorator", "parameterized marker on test declaration")]);
    }
    // Fixture injection via parameters (pytest-style).
    const declFacts = (fileByPath.get(e.path)?.declarations ?? []).find((x) => bareName(x.name) === e.name);
    for (const param of signatureParams(declFacts?.signature)) {
      const target = resolveCalleeTarget(e.path, param)
        ?? (entitiesByName.get(param) ?? []).find((x) => x.role === "test_fixture") ?? null;
      if (target && target.role === "test_fixture") {
        addRelation("USES_FIXTURE", e.id, target.id, "static", "medium", [ev("name", `fixture parameter "${param}"`)]);
      }
    }
    // Same-file setup hooks apply to the file's tests.
    for (const other of entitiesByPath.get(e.path) ?? []) {
      if (other.role === "test_setup") {
        addRelation("USES_SETUP", e.id, other.id, "static", "medium", [ev("test-file", "setup hook declared in the same test file")]);
      }
    }
    for (const c of callsForEntity(e)) {
      const calleeBase = c.calleeBaseName ?? c.calleeText.split(".")[0] ?? "";
      const calleeProp = c.calleePropertyName ?? "";
      const calleeLocal = bareName(calleeProp.length > 0 ? calleeProp : calleeBase);
      const text = c.text ?? c.calleeText;
      // Parameterized registrations.
      if (/\.each\b/.test(c.calleeText) || /parametrize\s*\(/i.test(text)) {
        const kindLabel = /parametrize/i.test(text) ? "parametrize" : ".each table";
        addRelation("PARAMETERIZED_BY", e.id, `external:${kindLabel}`, "static", "high", [ev("call", `${kindLabel} used by test`)]);
      }
      // USES_MOCK: vi.mock/jest.mock/spyOn or a call to a mock entity/name.
      if (/^(vi|jest)\.(mock|spyOn|fn)$/.test(c.calleeText) || calleeProp === "mock" && (calleeBase === "vi" || calleeBase === "jest")) {
        addRelation("USES_MOCK", e.id, `external:${c.calleeText}`, "static", "high", [ev("call", `${c.calleeText} used by test`)]);
      } else {
        const mockTarget = resolveCalleeTarget(e.path, calleeLocal);
        if (mockTarget && mockTarget.role === "test_mock") {
          addRelation("USES_MOCK", e.id, mockTarget.id, "static", "high", [ev("call", `calls mock "${calleeLocal}"`)]);
        } else if (mockTarget === null && hasMockMarker(calleeLocal) && calleeLocal.length > 0) {
          addRelation("USES_MOCK", e.id, `external:${c.calleeText}`, "static", "medium", [ev("call", `calls mock-like "${calleeTextOf(c)}"`)]);
        }
      }
      // USES_FIXTURE: call to a fixture entity, or fixture-like callee.
      const fixtureTarget = resolveCalleeTarget(e.path, calleeLocal);
      if (fixtureTarget && fixtureTarget.role === "test_fixture") {
        addRelation("USES_FIXTURE", e.id, fixtureTarget.id, "static", "high", [ev("call", `calls fixture "${calleeLocal}"`)]);
      } else if (fixtureTarget === null && /fixture/i.test(calleeLocal) && calleeLocal.length > 0) {
        addRelation("USES_FIXTURE", e.id, `external:${c.calleeText}`, "static", "medium", [ev("call", `calls fixture-like "${c.calleeText}"`)]);
        gaps.push({ kind: "fixture", detail: `external fixture "${c.calleeText}" used by ${e.id} cannot be traversed`, path: e.path, symbol: e.name });
      }
      // USES_SETUP: call to a setup entity.
      const setupTarget = resolveCalleeTarget(e.path, calleeLocal);
      if (setupTarget && setupTarget.role === "test_setup") {
        addRelation("USES_SETUP", e.id, setupTarget.id, "static", "high", [ev("call", `calls setup "${calleeLocal}"`)]);
      }
      void text;
    }
    // .each registrations whose synthetic entity was created from this call:
    // link the synthetic itself as parameterized by the table source.
    if (e.synthetic) {
      const f = fileByPath.get(e.path);
      const src = (f?.calls ?? []).find((c) => c.range?.startUtf16 === e.range?.startUtf16 && /\.each\b/.test(c.calleeText));
      if (src) addRelation("PARAMETERIZED_BY", e.id, "external:.each table", "static", "high", [ev("call", "synthetic case from .each registration")]);
    }
  }

  // Observed coverage: the ONLY source of COVERS relations.
  let observedCovers = 0;
  for (const obs of options.observedCoverage ?? []) {
    let fromEntity: MutableEntity | null = null;
    if (obs.testId) fromEntity = entityById.get(obs.testId) ?? null;
    if (!fromEntity && obs.testPath && obs.testName) fromEntity = findEntity(obs.testPath, obs.testName);
    if (!fromEntity && obs.testPath) {
      const inFile = (entitiesByPath.get(normalizePath(obs.testPath)) ?? []).filter((x) => x.role === "test_case");
      if (inFile.length === 1) fromEntity = inFile[0] as MutableEntity;
    }
    const fromId = fromEntity?.id ?? (obs.testPath ? `file:${normalizePath(obs.testPath)}` : `external:${obs.testName ?? "observed-test"}`);
    const covered = findEntity(obs.coveredPath, obs.coveredSymbol);
    const toId = covered?.id ?? (obs.coveredSymbol ? `symbol:${normalizePath(obs.coveredPath)}#${bareName(obs.coveredSymbol)}` : `file:${normalizePath(obs.coveredPath)}`);
    addRelation("COVERS", fromId, toId, "observed", "high", [
      ev("observed-coverage", `observed coverage source=${obs.source}${obs.runId ? ` run=${obs.runId}` : ""}`),
    ]);
    observedCovers += 1;
    if (covered) covered.observedCoveredBy.push(fromId);
  }

  // Graph edges (dependent -> dependency), incl. specialized relations.
  const edgeMap = new Map<string, TestIntelligenceEdge>();
  const addEdge = (fromId: string, toId: string, kind: string, provenance: "static" | "observed", confidence: TestConfidenceLabel, detail?: string): void => {
    const key = `${kind}|${fromId}|${toId}`;
    if (edgeMap.has(key)) return;
    edgeMap.set(key, { fromId, toId, kind, provenance, confidence, ...(detail !== undefined ? { detail } : {}) });
  };
  for (const f of sortedFiles) {
    const path = normalizePath(f.path);
    for (const im of f.imports ?? []) {
      if (im.specifier === null) continue;
      const targetFile = resolveRelativeImport(path, im.specifier, knownFiles);
      if (targetFile) {
        addEdge(`file:${path}`, `file:${targetFile}`, im.isReExport ? "re-exports" : "imports", "static", "medium", im.specifier);
        if (im.isReExport) gaps.push({ kind: "re-export", detail: `re-export "${im.specifier}" from ${path} may hide the originating module`, path });
        for (const b of im.bindings ?? []) {
          const target = findEntity(targetFile, b.sourceName ?? b.localName ?? undefined);
          const local = b.localName ? bareName(b.localName) : null;
          const importerEntity = local ? entitiesByPathAndName.get(`${path}|${local}`) : undefined;
          if (target && importerEntity) addEdge(importerEntity.id, target.id, "imports", "static", "medium", im.specifier);
        }
      } else if (im.specifier.startsWith(".")) {
        gaps.push({ kind: "unresolved", detail: `relative import "${im.specifier}" from ${path} did not resolve to a supplied file`, path });
      }
    }
    for (const c of f.calls ?? []) {
      if (c.calleeText === "import" || c.calleeBaseName === "import") {
        gaps.push({ kind: "dynamic", detail: `dynamic import() in ${path} is not resolved`, path });
        continue;
      }
      const calleeLocal = bareName(c.calleePropertyName && c.calleePropertyName.length > 0 ? c.calleePropertyName : (c.calleeBaseName ?? c.calleeText));
      const target = resolveCalleeTarget(path, calleeLocal);
      if (!target) continue;
      const caller = c.enclosingName ? findEntity(path, c.enclosingName) : null;
      addEdge(caller?.id ?? `file:${path}`, target.id, "calls", "static", caller ? "high" : "medium", c.calleeText);
      if (caller && isTestEntity(caller)) target.staticCandidateTestIds.push(caller.id);
    }
  }
  // Static candidate labels from imports: test files importing a target file.
  for (const edge of [...edgeMap.values()]) {
    if (edge.kind !== "imports" && edge.kind !== "calls") continue;
    const from = entityById.get(edge.fromId);
    const to = entityById.get(edge.toId);
    if (from && to && isTestEntity(from) && !to.staticCandidateTestIds.includes(from.id)) to.staticCandidateTestIds.push(from.id);
    if (from === undefined && edge.toId.startsWith("file:") && edge.kind === "imports") {
      const importerPath = edge.fromId.slice("file:".length);
      const targetPath = edge.toId.slice("file:".length);
      for (const cand of entitiesByPath.get(importerPath) ?? []) {
        if (!isTestEntity(cand)) continue;
        for (const t of entitiesByPath.get(targetPath) ?? []) {
          if (!t.staticCandidateTestIds.includes(cand.id)) t.staticCandidateTestIds.push(cand.id);
        }
      }
    }
  }
  // Supplied graph edges.
  for (const ge of options.graphEdges ?? []) {
    const fromPath = normalizePath(ge.fromPath);
    const toPath = normalizePath(ge.toPath);
    const fromEnt = ge.fromSymbol ? findEntity(fromPath, ge.fromSymbol) : null;
    const toEnt = ge.toSymbol ? findEntity(toPath, ge.toSymbol) : null;
    const fromId = fromEnt?.id ?? (ge.fromSymbol ? `symbol:${fromPath}#${bareName(ge.fromSymbol)}` : `file:${fromPath}`);
    const toId = toEnt?.id ?? (ge.toSymbol ? `symbol:${toPath}#${bareName(ge.toSymbol)}` : `file:${toPath}`);
    const conf: TestConfidenceLabel = ge.confidence === "high" || ge.confidence === "medium" || ge.confidence === "low" ? ge.confidence : "medium";
    const kind = ge.isDynamic ? "dynamic" : ge.isReExport ? "re-exports" : ge.kind;
    addEdge(fromId, toId, kind, ge.provenance ?? "static", conf, `${ge.fromPath} -> ${ge.toPath}`);
    if (ge.unresolved) gaps.push({ kind: "unresolved", detail: `supplied ${ge.kind} edge ${fromPath} -> ${toPath} is unresolved`, path: fromPath });
    if (ge.isDynamic) gaps.push({ kind: "dynamic", detail: `dynamic edge ${fromPath} -> ${toPath} (${ge.kind})`, path: fromPath });
    if (ge.isReExport || /re-?export/i.test(ge.kind)) gaps.push({ kind: "re-export", detail: `re-export edge ${fromPath} -> ${toPath}`, path: fromPath });
  }
  for (const r of relationMap.values()) {
    if (r.type === "CONTAINS_TEST") continue; // handled by file/suite expansion in impact
    addEdge(r.fromId, r.toId, r.type.toLowerCase().replace(/_/g, "-"), r.provenance, r.confidence, r.type);
  }

  // Supplied unresolved entries.
  for (const u of options.unresolved ?? []) {
    if (typeof u === "string") {
      gaps.push({ kind: "unresolved", detail: u });
    } else {
      const p = u.path ?? u.file;
      gaps.push({
        kind: "unresolved",
        detail: `unresolved ${u.kind ?? "entry"}${u.specifier ? ` "${u.specifier}"` : ""}${u.symbol ?? u.name ? ` symbol "${u.symbol ?? u.name}"` : ""}${u.reason ? `: ${u.reason}` : ""}`,
        ...(p ? { path: normalizePath(p) } : {}),
        ...(u.symbol ?? u.name ? { symbol: bareName(u.symbol ?? u.name) } : {}),
      });
    }
  }
  if (configPaths.length > 0 || configContents.length > 0) {
    gaps.push({ kind: "config", detail: `framework config markers (${[...configPaths, ...configContents.map((c) => c.path)].sort(cmpStr).join(", ")}) are used for classification only; config-driven discovery semantics are not modelled` });
  }
  for (const f of sortedFiles) {
    if (f.truncated === true) limits.push(`supplied facts for ${normalizePath(f.path)} were truncated upstream`);
  }

  // Relations: sort, filter to kept entities, cap.
  let relations = [...relationMap.values()]
    .filter((r) => relationKept(r.fromId, entityById) && relationKept(r.toId, entityById))
    .sort((a, b) => cmpStr(a.type, b.type) || cmpStr(a.fromId, b.fromId) || cmpStr(a.toId, b.toId));
  if (relations.length > maxRelations) {
    truncated = true;
    limits.push(`relations truncated to ${maxRelations} of ${relations.length}`);
    relations = relations.slice(0, maxRelations);
  }
  const edgesSorted = [...edgeMap.values()].sort((a, b) => cmpStr(a.kind, b.kind) || cmpStr(a.fromId, b.fromId) || cmpStr(a.toId, b.toId));

  const finalEntities: TestEntity[] = keptEntities.map((e) => ({
    id: e.id, name: e.name, path: e.path, structuralKind: e.structuralKind, role: e.role,
    framework: e.framework, confidence: e.confidence, evidence: e.evidence, synthetic: e.synthetic,
    ...(e.enclosingName !== undefined ? { enclosingName: e.enclosingName } : {}),
    ...(e.range !== undefined ? { range: e.range } : {}),
    staticCandidateTestIds: [...new Set(e.staticCandidateTestIds)].sort(cmpStr),
    observedCoveredBy: [...new Set(e.observedCoveredBy)].sort(cmpStr),
  }));

  const dedupGaps = dedupeGaps(gaps);
  return {
    entities: finalEntities,
    files: fileClassifications,
    relations,
    edges: edgesSorted,
    gaps: dedupGaps,
    limits: [...new Set(limits)],
    truncated,
    partial: truncated || dedupGaps.length > 0,
    configMarkers: [...new Set([...configPaths, ...configContents.map((c) => c.path)])].sort(cmpStr),
    stats: {
      files: sortedFiles.length, entities: finalEntities.length,
      synthetic: finalEntities.filter((e) => e.synthetic).length,
      relations: relations.length, observedCovers,
    },
  };
}

function calleeTextOf(c: TestCallFact): string {
  return c.calleeText;
}

function relationKept(id: string, entityById: ReadonlyMap<string, unknown>): boolean {
  if (id.startsWith("file:") || id.startsWith("external:") || id.startsWith("symbol:")) return true;
  return entityById.has(id);
}

function dedupeGaps(gaps: readonly TestIntelligenceGap[]): TestIntelligenceGap[] {
  const map = new Map<string, TestIntelligenceGap>();
  for (const g of gaps) {
    const key = `${g.kind}|${g.path ?? ""}|${g.symbol ?? ""}|${g.detail}`;
    if (!map.has(key)) map.set(key, g);
  }
  return [...map.values()].sort((a, b) => cmpStr(a.kind, b.kind) || cmpStr(a.path ?? "", b.path ?? "") || cmpStr(a.detail, b.detail));
}

// ---------------------------------------------------------------------------
// Impact analysis
// ---------------------------------------------------------------------------

export interface TestImpactTarget {
  readonly entityId?: string;
  readonly path?: string;
  readonly file?: string;
  readonly symbol?: string;
  readonly name?: string;
}

export interface TestImpactPathStep {
  readonly fromId: string;
  readonly toId: string;
  readonly kind: string;
  readonly provenance: "static" | "observed";
  readonly confidence: TestConfidenceLabel;
  readonly detail?: string;
}

export interface TestImpactCandidate {
  readonly entityId: string;
  readonly name: string;
  readonly path: string;
  readonly role: TestSemanticRole;
  readonly framework: TestFramework;
  readonly distance: number;
  readonly direct: boolean;
  readonly paths: readonly (readonly TestImpactPathStep[])[];
  readonly selection: TestSelectionMetadata;
  readonly signal?: TestPrioritizationSignal;
}

export interface TestImpactOptions {
  readonly maxDepth?: number;
  readonly maxCandidates?: number;
  readonly maxPathsPerCandidate?: number;
  readonly inputComplete?: boolean;
  readonly prioritize?: boolean;
  readonly signals?: ReadonlyMap<string, TestPrioritizationSignal> | Readonly<Record<string, TestPrioritizationSignal>>;
  readonly selection?: TestSelectionOptions;
}

export interface TestImpactResult {
  readonly target: {
    readonly entityIds: readonly string[];
    readonly path?: string;
    readonly symbol?: string;
    readonly found: boolean;
  };
  readonly candidates: readonly TestImpactCandidate[];
  readonly totalCandidates: number;
  readonly completeness: "complete-within-scope" | "partial" | "unknown";
  readonly partial: boolean;
  readonly exhaustive: boolean;
  readonly truncated: boolean;
  readonly gaps: readonly TestIntelligenceGap[];
  readonly limits: readonly string[];
}

export interface TestImpactAnalysisInput {
  readonly entities?: readonly TestEntity[];
  readonly relations?: readonly TestRelation[];
  readonly edges?: readonly TestIntelligenceEdge[];
  readonly files?: readonly TestFileClassification[];
  readonly gaps?: readonly TestIntelligenceGap[];
  readonly limits?: readonly string[];
  readonly partial?: boolean;
  readonly truncated?: boolean;
  readonly configMarkers?: readonly string[];
}

const DEFAULT_MAX_DEPTH = 4;
const DEFAULT_MAX_CANDIDATES = 1_000;
const DEFAULT_MAX_PATHS = 3;
const MAX_EXPANSIONS = 20_000;

export function runnerHintFor(framework: TestFramework, selection: TestSelectionOptions | undefined, configMarkers: readonly string[]): string | null {
  const markers = configMarkers.map((c) => basename(c).toLowerCase());
  const hasNextest = markers.some((m) => m.includes("nextest"));
  switch (framework) {
    case "vitest": return selection?.nx === true ? "nx" : "vitest";
    case "jest": return selection?.nx === true ? "nx" : "jest";
    case "playwright": return "playwright";
    case "node-test": return "node-test";
    case "pytest": return selection?.pytestTestmon === true ? "pytest-testmon" : "pytest";
    case "rust-cargo": return selection?.cargoNextest === true || hasNextest ? "cargo-nextest" : "cargo-test";
    case "go-testing": return "go-test";
    case "junit": return "junit";
    default: return selection?.nx === true ? "nx" : null;
  }
}

function buildSelection(entity: TestEntity, signal: TestPrioritizationSignal | undefined, options: TestImpactOptions, configMarkers: readonly string[]): TestSelectionMetadata {
  return {
    framework: entity.framework,
    runnerHint: runnerHintFor(entity.framework, options.selection, configMarkers),
    execution: "not-executed",
    pattern: entity.role === "test_case" ? entity.name : entity.path,
    ...(signal?.lastOutcome !== undefined ? { priorFailure: signal.lastOutcome === "failed" } : {}),
    ...(signal?.durationMs !== undefined ? { durationMs: signal.durationMs } : {}),
  };
}

function signalFor(signals: TestImpactOptions["signals"], entity: TestEntity): TestPrioritizationSignal | undefined {
  if (signals === undefined) return undefined;
  const keys = [entity.id, `${entity.path}#${entity.name}`, entity.name];
  if (signals instanceof Map) {
    for (const k of keys) { const v = signals.get(k); if (v) return v; }
    return undefined;
  }
  const record = signals as Readonly<Record<string, TestPrioritizationSignal>>;
  for (const k of keys) { const v = record[k]; if (v) return v; }
  return undefined;
}

export function analyzeTestImpact(
  model: TestIntelligenceModel | TestImpactAnalysisInput,
  target: TestImpactTarget,
  options: TestImpactOptions = {},
): TestImpactResult {
  const maxDepth = Math.max(0, Math.floor(options.maxDepth ?? DEFAULT_MAX_DEPTH));
  const maxCandidates = Math.max(0, Math.floor(options.maxCandidates ?? DEFAULT_MAX_CANDIDATES));
  const maxPaths = Math.max(1, Math.floor(options.maxPathsPerCandidate ?? DEFAULT_MAX_PATHS));
  const entities = model.entities ?? [];
  const entityById = new Map(entities.map((e) => [e.id, e]));
  const targetPath = target.path ?? target.file;
  const targetSymbol = target.symbol ?? target.name;
  const normTargetPath = targetPath !== undefined ? normalizePath(targetPath) : undefined;
  const bareSymbol = targetSymbol !== undefined ? bareName(targetSymbol) : undefined;

  // Resolve start nodes.
  const startIds: string[] = [];
  if (target.entityId !== undefined && entityById.has(target.entityId)) startIds.push(target.entityId);
  if (bareSymbol !== undefined) {
    for (const e of entities) {
      if (normTargetPath !== undefined && e.path !== normTargetPath) continue;
      if (e.name === bareSymbol || bareName(e.name) === bareSymbol) startIds.push(e.id);
    }
    if (startIds.length === 0 && normTargetPath !== undefined) {
      const symId = `symbol:${normTargetPath}#${bareSymbol}`;
      const edges = model.edges ?? [];
      if (edges.some((x) => x.fromId === symId || x.toId === symId)) startIds.push(symId);
    }
  }
  if (startIds.length === 0 && normTargetPath !== undefined) {
    if (entities.some((e) => e.path === normTargetPath) || (model.files ?? []).some((f) => f.path === normTargetPath) || (model.edges ?? []).some((x) => x.fromId === `file:${normTargetPath}` || x.toId === `file:${normTargetPath}`)) {
      startIds.push(`file:${normTargetPath}`);
    }
  }
  const uniqueStarts = [...new Set(startIds)].sort(cmpStr);
  const found = uniqueStarts.length > 0;
  const limits: string[] = [...(model.limits ?? [])];
  const gaps: TestIntelligenceGap[] = [...(model.gaps ?? [])];
  let truncated = model.truncated === true;

  if (!found) {
    gaps.push({
      kind: "unresolved",
      detail: `impact target not found in supplied facts (path=${normTargetPath ?? "<any>"}, symbol=${bareSymbol ?? "<any>"})`,
      ...(normTargetPath ? { path: normTargetPath } : {}),
      ...(bareSymbol ? { symbol: bareSymbol } : {}),
    });
    return {
      target: { entityIds: [], ...(normTargetPath ? { path: normTargetPath } : {}), ...(bareSymbol ? { symbol: bareSymbol } : {}), found: false },
      candidates: [], totalCandidates: 0, completeness: "unknown", partial: true, exhaustive: false,
      truncated, gaps: dedupeGaps(gaps), limits: [...new Set(limits)],
    };
  }

  // Reverse adjacency: dependency -> dependents.
  interface RevStep extends TestImpactPathStep { readonly dependentId: string }
  const dependents = new Map<string, RevStep[]>();
  const addRev = (dependencyId: string, step: RevStep): void => {
    const list = dependents.get(dependencyId) ?? [];
    list.push(step);
    dependents.set(dependencyId, list);
  };
  const edges: TestIntelligenceEdge[] = [...(model.edges ?? [])];
  for (const r of model.relations ?? []) {
    if (r.type === "CONTAINS_TEST") continue;
    edges.push({ fromId: r.fromId, toId: r.toId, kind: r.type.toLowerCase().replace(/_/g, "-"), provenance: r.provenance, confidence: r.confidence, detail: r.type });
  }
  const edgeSeen = new Set<string>();
  for (const e of edges) {
    const key = `${e.kind}|${e.fromId}|${e.toId}`;
    if (edgeSeen.has(key)) continue;
    edgeSeen.add(key);
    addRev(e.toId, { fromId: e.toId, toId: e.fromId, dependentId: e.fromId, kind: e.kind, provenance: e.provenance, confidence: e.confidence, ...(e.detail !== undefined ? { detail: e.detail } : {}) });
  }
  for (const list of dependents.values()) {
    list.sort((a, b) => cmpStr(a.dependentId, b.dependentId) || cmpStr(a.kind, b.kind));
  }
  const entitiesByPath = new Map<string, TestEntity[]>();
  for (const e of entities) {
    const list = entitiesByPath.get(e.path) ?? [];
    list.push(e);
    entitiesByPath.set(e.path, list);
  }
  for (const list of entitiesByPath.values()) list.sort((a, b) => cmpStr(a.id, b.id));

  const candidateRoles: ReadonlySet<TestSemanticRole> = new Set([
    "test_case", "test_suite", "test_fixture", "test_helper", "test_setup", "test_teardown", "test_mock",
  ]);
  interface FoundCandidate { readonly entity: TestEntity; readonly paths: TestImpactPathStep[][]; readonly distance: number }
  const foundMap = new Map<string, FoundCandidate>();
  const cycleKeys = new Set<string>();
  let depthLimited = false;
  let candidateLimited = false;
  let expansions = 0;

  interface State { readonly nodeId: string; readonly steps: TestImpactPathStep[]; readonly visited: readonly string[] }
  const queue: State[] = uniqueStarts.map((id) => ({ nodeId: id, steps: [], visited: [id] }));
  const seenState = new Map<string, number>();
  const stateKey = (s: State): string => `${s.nodeId}|${[...s.visited].sort(cmpStr).join(",")}`;

  while (queue.length > 0) {
    const state = queue.shift() as State;
    expansions += 1;
    if (expansions > MAX_EXPANSIONS) {
      truncated = true;
      limits.push(`impact expansion truncated at ${MAX_EXPANSIONS} states`);
      break;
    }
    const prevBest = seenState.get(stateKey(state));
    if (prevBest !== undefined && prevBest <= state.steps.length) continue;
    seenState.set(stateKey(state), state.steps.length);

    // Collect test entities reached (not the start nodes themselves).
    const ent = entityById.get(state.nodeId);
    if (ent && candidateRoles.has(ent.role) && !uniqueStarts.includes(ent.id) && state.steps.length > 0) {
      const existing = foundMap.get(ent.id);
      if (!existing) {
        if (foundMap.size >= maxCandidates) {
          if (!candidateLimited) {
            candidateLimited = true;
            gaps.push({ kind: "candidate-limit", detail: `impact candidates capped at ${maxCandidates}` });
          }
        } else {
          foundMap.set(ent.id, { entity: ent, paths: [state.steps], distance: state.steps.length });
        }
      } else if (existing.paths.length < maxPaths) {
        existing.paths.push(state.steps);
      }
    }

    if (state.steps.length >= maxDepth) {
      // A back-edge from the frontier into the visited path is a cycle even
      // though traversal stops here.
      for (const rev of dependents.get(state.nodeId) ?? []) {
        if (state.visited.includes(rev.dependentId)) {
          const cycle = [...state.visited.slice(state.visited.indexOf(rev.dependentId)), state.nodeId, rev.dependentId].join(" -> ");
          if (!cycleKeys.has(cycle)) { cycleKeys.add(cycle); gaps.push({ kind: "cycle", detail: `dependency cycle detected: ${cycle}` }); }
        }
      }
      const hasMore = (dependents.get(state.nodeId)?.length ?? 0) > 0
        || (state.nodeId.startsWith("file:") && (entitiesByPath.get(state.nodeId.slice(5))?.length ?? 0) > 0);
      if (hasMore && !depthLimited) {
        depthLimited = true;
        gaps.push({ kind: "depth-limit", detail: `impact traversal stopped at depth ${maxDepth}; deeper dependents were not explored`, ...(normTargetPath ? { path: normTargetPath } : {}) });
      }
      continue;
    }

    const nextStates: State[] = [];
    // File -> its entities (contains).
    if (state.nodeId.startsWith("file:")) {
      const filePath = state.nodeId.slice("file:".length);
      for (const e of entitiesByPath.get(filePath) ?? []) {
        if (e.id === state.nodeId) continue;
        const step: TestImpactPathStep = { fromId: state.nodeId, toId: e.id, kind: "contains", provenance: "static", confidence: "high", detail: filePath };
        nextStates.push(makeNext(state, e.id, step, gaps, cycleKeys));
      }
    }
    for (const rev of dependents.get(state.nodeId) ?? []) {
      const step: TestImpactPathStep = { fromId: rev.fromId, toId: rev.toId, kind: rev.kind, provenance: rev.provenance, confidence: rev.confidence, ...(rev.detail !== undefined ? { detail: rev.detail } : {}) };
      nextStates.push(makeNext(state, rev.dependentId, step, gaps, cycleKeys));
    }
    nextStates.sort((a, b) => cmpStr(a.nodeId, b.nodeId));
    for (const ns of nextStates) if (ns.steps.length > 0) queue.push(ns);
  }

  const configMarkers = model.configMarkers ?? [];
  const candidates: TestImpactCandidate[] = [...foundMap.values()].map((f) => {
    const signal = signalFor(options.signals, f.entity);
    return {
      entityId: f.entity.id, name: f.entity.name, path: f.entity.path, role: f.entity.role,
      framework: f.entity.framework, distance: f.distance,
      direct: !f.paths[0]!.slice(0, -1).some((s) => { const mid = entityById.get(s.toId); return mid !== undefined && (mid.role === "production" || mid.role === "unknown"); }),
      paths: f.paths, selection: buildSelection(f.entity, signal, options, configMarkers),
      ...(signal !== undefined ? { signal } : {}),
    };
  });
  const prioritize = options.prioritize === true || options.signals !== undefined;
  candidates.sort((a, b) => {
    if (prioritize) {
      const af = a.selection.priorFailure === true ? 0 : 1;
      const bf = b.selection.priorFailure === true ? 0 : 1;
      if (af !== bf) return af - bf;
      const ad = a.selection.durationMs ?? Number.POSITIVE_INFINITY;
      const bd = b.selection.durationMs ?? Number.POSITIVE_INFINITY;
      if (ad !== bd) return ad - bd;
    }
    return a.distance - b.distance || cmpStr(a.path, b.path) || cmpStr(a.name, b.name) || cmpStr(a.entityId, b.entityId);
  });

  const deduped = dedupeGaps(gaps);
  const complete = options.inputComplete === true && deduped.length === 0 && !truncated && model.partial !== true;
  if (!complete && options.inputComplete !== true) {
    limits.push("impact candidate set is derived from supplied facts only; it is not claimed exhaustive");
  }
  return {
    target: { entityIds: uniqueStarts, ...(normTargetPath ? { path: normTargetPath } : {}), ...(bareSymbol ? { symbol: bareSymbol } : {}), found: true },
    candidates, totalCandidates: candidates.length,
    completeness: complete ? "complete-within-scope" : "partial",
    partial: !complete, exhaustive: complete, truncated,
    gaps: deduped, limits: [...new Set(limits)],
  };
}

function makeNext(
  state: { readonly nodeId: string; readonly steps: TestImpactPathStep[]; readonly visited: readonly string[] },
  nextId: string,
  step: TestImpactPathStep,
  gaps: TestIntelligenceGap[],
  cycleKeys: Set<string>,
): { readonly nodeId: string; steps: TestImpactPathStep[]; visited: readonly string[] } {
  if (state.visited.includes(nextId)) {
    const cycle = [...state.visited.slice(state.visited.indexOf(nextId)), nextId].join(" -> ");
    if (!cycleKeys.has(cycle)) {
      cycleKeys.add(cycle);
      gaps.push({ kind: "cycle", detail: `dependency cycle detected: ${cycle}` });
    }
    return { nodeId: nextId, steps: [], visited: state.visited };
  }
  return { nodeId: nextId, steps: [...state.steps, step], visited: [...state.visited, nextId] };
}
