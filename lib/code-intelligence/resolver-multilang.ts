/**
 * CIE multi-language resolver graph (T19, S2/S8/S10): `ResolverGraph`-compatible
 * resolution over `syntax-multilang.ts` facts for Python, Rust, Go, Java, C/C++,
 * C#, Ruby, Lua, Bash, and JSON/YAML structural keys.
 *
 * This module is a sibling of `./resolver.ts` (which owns JS/TS unchanged): it
 * normalizes generic statements/declarations/calls into per-language facts and
 * resolves module paths, bindings, re-exports, importers, and callers against a
 * SUPPLIED in-memory snapshot (path -> content) plus precomputed multilang facts.
 * No filesystem, shell, network, or compiler runtime is used; missing, unsafe,
 * cyclic, globbed, or ambiguous targets stay typed `unresolved`/`ambiguous`
 * results and this module never throws for resolution conditions.
 *
 * Confidence labels (shared with the JS/TS resolver):
 * - `verified-syntax`: proven inside one file by syntax facts alone;
 * - `resolved-config`: reached through a snapshot/config rule (module probing,
 *   go.mod, Cargo/package roots, include search, package/namespace dirs);
 * - `textual-candidate`: heuristic visibility (wildcard/dot/glob/static imports,
 *   member calls matched only by property + an import relationship);
 * - `unresolved`: everything else, with a stable machine reason.
 */

import {
  normalizeWorkspacePath,
  type BindingOrigin,
  type BindingResolution,
  type BindingTraceStatus,
  type CallerEntry,
  type DeclarationRef,
  type ExportEntry,
  type ImporterEntry,
  type ImporterQueryOptions,
  type ModuleResolution,
  type ProvenanceStep,
  type ResolverConfidence,
  type ResolverGraph,
  type ResolverOptions,
  type ResolverSnapshot,
  type UnresolvedEntry,
} from "./resolver.ts";
import {
  MULTILANG_WASM_GRAMMARS,
  RUST_EVALUATING_MACROS,
  multilangGrammarForPath,
  type MultilangDeclaration,
  type MultilangStatementFact,
  type MultilangSyntaxFileFacts,
} from "./syntax-multilang.ts";
import type { SyntaxBinding, SyntaxRange } from "./syntax.ts";

export type MultilangResolverOptions = ResolverOptions;

/** Per-language partial-coverage notes surfaced in `graph.limits` when relevant. */
export const MULTILANG_RESOLVER_LIMITS = Object.freeze({
  python: "python: relative imports resolve through package (__init__.py) chains; dynamic imports (__import__/importlib) are not resolved",
  rust: "rust: macro-generated items, cfg-gated modules, glob imports, and calls inside non-evaluating (opaque) macro invocations are partial; external crates resolve only when present in the snapshot",
  go: "go: dot/blank imports are partial (package contents are visible only heuristically); stdlib packages outside the snapshot are external",
  java: "java: wildcard and static imports are heuristic (textual-candidate); package visibility is approximated by package declarations and directory layout",
  c: "c/cpp: macro includes, conditional compilation, overloads, and header search beyond the snapshot (includer dir, workspace root, include dirs) are partial",
  cpp: "c/cpp: macro includes, conditional compilation, overloads, and header search beyond the snapshot (includer dir, workspace root, include dirs) are partial",
  csharp: "csharp: static using and global using directives are partial; namespace resolution is approximated by namespace/type declarations in the snapshot",
  ruby: "ruby: dynamic require/load arguments, method_missing, and define_method are not resolved",
  lua: "lua: dynamic require/loadstring arguments and metatable dispatch are not resolved",
  bash: "bash: only literal source/. script paths are resolved; dynamic sourcing and PATH command lookup are not resolved",
  php: "php: dynamic include/require (variables/interpolation), $_SERVER document roots, include_path, inherited/trait method dispatch, magic methods (__call/__get), and variable function/class names are not resolved; autoloading (composer PSR-4) is approximated by namespace declarations in the snapshot",
  json: "json/yaml: no code relationships; only top-level keys are exposed as structural declarations",
  yaml: "json/yaml: no code relationships; only top-level keys are exposed as structural declarations",
  vue: "vue/svelte/astro: only <script>/frontmatter blocks are resolved as code; template expressions are not parsed (PascalCase component usages only), style ignored, and imports of TS/JS targets trace within this multilang graph only when the target file is an SFC",
  svelte: "vue/svelte/astro: only <script>/frontmatter blocks are resolved as code; template expressions are not parsed (PascalCase component usages only), style ignored, and imports of TS/JS targets trace within this multilang graph only when the target file is an SFC",
  astro: "vue/svelte/astro: only <script>/frontmatter blocks are resolved as code; template expressions are not parsed (PascalCase component usages only), style ignored, and imports of TS/JS targets trace within this multilang graph only when the target file is an SFC",
  xml: "xml: file-level facts only (element id/name/namespace declarations and include refid/href edges); no code relationships beyond includes",
  properties: "properties: file-level key facts only; no code relationships",
  liquid: "liquid/twig: file-level include/import/extends edges and assign/set/block/macro declarations only; template expressions are not evaluated",
  twig: "liquid/twig: file-level include/import/extends edges and assign/set/block/macro declarations only; template expressions are not evaluated",
  arkts: "arkts: WASM AST facts (verified-syntax); ArkTS-only declarative syntax beyond the grammar may parser-fail honestly, and cross-file traces run through the multilang graph (partial)",
  razor: "razor: @code/@functions/@{} blocks delegate to the C# grammar and <script> blocks to TS/JS (partial); markup expressions, tag helpers, and @identifier references beyond @expr() calls are not evaluated",
  swift: "swift: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  kotlin: "kotlin: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  dart: "dart: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  pascal: "pascal: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  scala: "scala: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  luau: "luau: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  objc: "objc: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  r: "r: WASM AST facts (verified-syntax); calls to a uniquely-declared snapshot function bind (textual candidate) only when the file loads the target function's owning workspace package (nearest-ancestor DESCRIPTION Package, respecting character.only) or has a resolved source()/import edge to the target — loading any other package is not proof, and pkg::fn binds only when pkg is the target's owning package; dynamic dispatch/constructs the grammar cannot represent may be missed (partial)",
  solidity: "solidity: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  nix: "nix: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  cfml: "cfml: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  cfscript: "cfscript: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  cfquery: "cfquery: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  cobol: "cobol: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  vbnet: "vbnet: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  erlang: "erlang: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
  terraform: "terraform: WASM AST facts (verified-syntax); dynamic dispatch, macros, and constructs the grammar cannot represent may be missed — resolution is file/name-based within the snapshot (partial)",
});

const MAX_PATH_LENGTH = 4096;
const TYPE_KINDS: ReadonlySet<string> = new Set(["class", "struct", "interface", "enum", "trait", "record", "union", "type-alias"]);
const CALLABLE_KINDS: ReadonlySet<string> = new Set(["function", "method", "constructor"]);
const PYTHON_STDLIB: ReadonlySet<string> = new Set([
  "abc", "argparse", "array", "asyncio", "bisect", "collections", "contextlib", "copy", "csv", "ctypes",
  "dataclasses", "datetime", "decimal", "enum", "fractions", "functools", "gc", "glob", "hashlib", "heapq",
  "html", "http", "importlib", "inspect", "io", "itertools", "json", "logging", "math", "multiprocessing",
  "numbers", "operator", "os", "pathlib", "pickle", "pkgutil", "platform", "random", "re", "shutil", "socket",
  "sqlite3", "ssl", "statistics", "string", "subprocess", "sys", "tempfile", "textwrap", "threading", "time",
  "traceback", "typing", "unittest", "urllib", "uuid", "warnings", "weakref", "xml", "zipfile",
]);
const SYSTEM_HEADERS: ReadonlySet<string> = new Set([
  "assert.h", "ctype.h", "errno.h", "limits.h", "math.h", "signal.h", "stdarg.h", "stdbool.h", "stddef.h",
  "stdint.h", "stdio.h", "stdlib.h", "string.h", "time.h", "unistd.h", "vector", "string", "iostream",
  "fstream", "sstream", "memory", "utility", "algorithm", "map", "unordered_map", "set", "unordered_set",
  "array", "optional", "tuple", "functional", "numeric", "random",
]);

// ---------------------------------------------------------------------------
// Small POSIX helpers (snapshot paths are workspace-relative POSIX)
// ---------------------------------------------------------------------------

function dirnamePosix(path: string): string {
  const at = path.lastIndexOf("/");
  return at === -1 ? "" : path.slice(0, at);
}

function basenamePosix(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function joinPosix(base: string, rel: string): string | null {
  const combined = base === "" ? rel : `${base}/${rel}`;
  const out: string[] = [];
  for (const seg of combined.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return out.join("/");
}

function extensionOf(path: string): string {
  const base = basenamePosix(path);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot).toLowerCase();
}

function stemOf(path: string): string {
  const base = basenamePosix(path);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? base : base.slice(0, dot);
}

function isIdentSegment(seg: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(seg);
}

function commonInvalid(specifier: string): { reason: string; limit: string } | null {
  if (typeof specifier !== "string" || specifier.length === 0) return { reason: "empty-specifier", limit: "empty module specifier" };
  if (/[\u0000-\u001f\u007f\\]/.test(specifier)) return { reason: "unsupported-specifier", limit: "specifiers with controls or backslashes are refused" };
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(specifier) && !specifier.includes("::")) return null; // URL handled by caller
  if (specifier.startsWith("/")) return { reason: "absolute-specifier", limit: "absolute specifiers are refused; paths must be workspace-relative" };
  return null;
}

/** Heuristic test-file classification across the common multilang layouts. */
export function isMultilangTestPath(path: string): boolean {
  const segments = path.split("/");
  const basename = segments[segments.length - 1] ?? "";
  const dirSegments = segments.slice(0, -1);
  if (dirSegments.some((s) => s === "tests" || s === "test" || s === "spec" || s === "__tests__")) return true;
  // PascalCase test directories: Tests/, LoggingTests/, jvmTest/, src/test...
  if (dirSegments.some((s) => /^(tests?|specs?)$/i.test(s) || /[a-z0-9](Test|Tests|Spec|Specs)$/.test(s))) return true;
  // PascalCase test basenames across JVM/Apple/native suites (UtilTest.kt,
  // LoggingTest.swift, EXTNilTest.m): capitalised Test/Tests/Spec suffix.
  if (/[A-Za-z0-9](Test|Tests)\.[^./]+$/.test(basename)) return true;
  if (/\.(test|spec)\.[^/]+$/.test(basename)) return true;
  if (/^test_.*\.pyi?$/.test(basename) || /_test\.pyi?$/.test(basename)) return true;
  if (/(_test|\.test)\.go$/.test(basename)) return true;
  if (/^(Test|Benchmark).*\.(java|cs)$/.test(basename) || /Test(s)?\.(java|cs)$/.test(basename) || /TestCase\.(java|cs)$/.test(basename)) return true;
  if (/_spec\.rb$/.test(basename) || /_test\.rb$/.test(basename) || /^test_.*\.rb$/.test(basename)) return true;
  if (/_test\.lua$/.test(basename) || /_spec\.lua$/.test(basename) || /^test_.*\.lua$/.test(basename)) return true;
  if (/^test_.*\.(sh|bash)$/.test(basename) || /_test\.(sh|bash)$/.test(basename)) return true;
  if (/^(test_|.*_test)\.(c|cc|cpp|cxx|h|hpp|hxx)$/.test(basename)) return true;
  if (/Test(s)?\.php$/.test(basename) || /^test_.*\.php$/i.test(basename)) return true;
  // Erlang eunit: `*_tests.erl` / `*_test.erl` / `test_*.erl` (the `test/`
  // directory heuristic above covers the common layout; these cover the rest).
  if (/_tests?\.erl$/.test(basename) || /^test_.*\.erl$/.test(basename)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Normalized internal model
// ---------------------------------------------------------------------------

type BindingCategory = "named" | "module" | "package" | "wildcard" | "static" | "side-effect";

interface NormBinding {
  sourceName: string | null;
  localName: string | null;
  kind: SyntaxBinding["kind"];
  exportedName: string | null;
  isTypeOnly: boolean;
  category: BindingCategory;
  /** Full per-language path when it differs from the statement specifier (Rust `use`). */
  path?: string;
  text: string;
}

interface NormStmt {
  stmt: MultilangStatementFact;
  kind: string;
  text: string;
  range: SyntaxRange;
  specifier: string | null;
  bindings: NormBinding[];
  partial: boolean;
  quoted?: boolean;
  macroInclude?: boolean;
  isReExport: boolean;
  isFromImport: boolean;
  isModuleImport: boolean;
  requireRelative: boolean;
}

interface DeclRec {
  decl: MultilangDeclaration;
  file: string;
}

interface ExportRec {
  exportedName: string;
  sourceName: string | null;
  localName: string | null;
  decl?: DeclRec;
  stmt?: NormStmt;
  binding?: NormBinding;
  isReExport: boolean;
  isTypeOnly: boolean;
}

interface FileGraphML {
  path: string;
  content: string;
  facts: MultilangSyntaxFileFacts;
  lang: string | null;
  decls: DeclRec[];
  declsByName: Map<string, DeclRec[]>;
  stmts: NormStmt[];
  exportsByName: Map<string, ExportRec[]>;
  importBindingsByLocal: Map<string, { binding: NormBinding; stmt: NormStmt }[]>;
  packageName: string | null;
  namespaces: Set<string>;
}

interface TraceInternal {
  status: BindingTraceStatus;
  reason?: string;
  origin?: BindingOrigin;
  declaration?: DeclarationRef;
  chain: ProvenanceStep[];
  limits: readonly string[];
  confidenceOverride?: ResolverConfidence;
}

interface ModuleHit {
  status: "resolved" | "ambiguous" | "missing";
  targetFile?: string;
  candidates: string[];
}

function emptyMultilangFacts(path: string): MultilangSyntaxFileFacts {
  const grammar = multilangGrammarForPath(path);
  const message = grammar === null
    ? `unsupported-extension: no multilang grammar for path "${path}"`
    : `grammar-unavailable: no multilang syntax facts supplied for "${path}"`;
  return {
    path,
    grammar,
    language: grammar,
    parseStatus: grammar === null ? "unsupported-extension" : "grammar-unavailable",
    provenance: "verified-syntax",
    confidence: "none",
    errors: [{ message }],
    truncated: false,
    limitReasons: [message],
    source: { byteLength: 0, utf16Length: 0, lineCount: 0 },
    statements: [],
    declarations: [],
    calls: [],
    topLevelKeys: [],
  };
}

function declarationRefOf(rec: DeclRec): DeclarationRef {
  const mappedKind = ((): DeclarationRef["kind"] => {
    switch (rec.decl.kind) {
      case "function": return "function";
      case "method": case "constructor": return "method";
      case "class": case "struct": case "record": case "module": case "namespace": return "class";
      case "interface": case "trait": return "interface";
      case "enum": case "union": return "enum";
      case "type-alias": return "type-alias";
      case "field": case "property": return "field";
      default: return "variable";
    }
  })();
  return {
    file: rec.file,
    name: rec.decl.name,
    kind: mappedKind,
    range: rec.decl.range,
    signature: rec.decl.signature,
    exported: rec.decl.exported,
    isDefault: false,
  };
}

// ---------------------------------------------------------------------------
// Statement normalization (text recovery where the generic facts are lossy)
// ---------------------------------------------------------------------------

function parseRustUseText(text: string): { isPub: boolean; specifier: string; bindings: NormBinding[] } | null {
  const trimmed = text.trim().replace(/;$/, "");
  const match = /^(pub\s+)?use\s+(.+)$/s.exec(trimmed);
  if (match === null) return null;
  const isPub = match[1] !== undefined;
  const body = (match[2] as string).trim();
  const bindings: NormBinding[] = [];
  const addBinding = (pathPart: string, alias: string | null, glob: boolean): void => {
    const segments = pathPart.split("::").filter((s) => s.length > 0);
    const last = segments[segments.length - 1] ?? pathPart;
    bindings.push({
      sourceName: glob ? "*" : last,
      localName: glob ? null : (alias ?? last),
      kind: glob ? "namespace" : "named",
      exportedName: glob ? null : (isPub ? (alias ?? last) : null),
      isTypeOnly: false,
      category: glob ? "wildcard" : "named",
      path: glob ? pathPart.replace(/\*$/, "") : pathPart,
      text: pathPart,
    });
  };
  const braceAt = body.indexOf("::{");
  if (braceAt !== -1 && body.endsWith("}")) {
    const prefix = body.slice(0, braceAt);
    const inner = body.slice(braceAt + 3, -1);
    for (const rawItem of inner.split(",")) {
      const item = rawItem.trim();
      if (item === "") continue;
      if (item === "*") {
        bindings.push({
          sourceName: "*", localName: null, kind: "namespace", exportedName: null,
          isTypeOnly: false, category: "wildcard", path: prefix, text: item,
        });
        continue;
      }
      const aliasMatch = /^(.+?)\s+as\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(item);
      const itemPath = aliasMatch ? (aliasMatch[1] as string).trim() : item;
      const alias = aliasMatch ? (aliasMatch[2] as string) : null;
      const fullPath = itemPath === "self" ? `${prefix}::self` : `${prefix}::${itemPath}`;
      addBinding(fullPath, alias, false);
    }
    return { isPub, specifier: prefix, bindings };
  }
  if (body.endsWith("::*")) {
    addBinding(body.slice(0, -1), null, true);
    return { isPub, specifier: body.slice(0, -2), bindings };
  }
  const aliasMatch = /^(.+?)\s+as\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(body);
  const pathPart = aliasMatch ? (aliasMatch[1] as string).trim() : body;
  addBinding(pathPart, aliasMatch ? (aliasMatch[2] as string) : null, false);
  return { isPub, specifier: pathPart, bindings };
}

function normalizeStatements(facts: MultilangSyntaxFileFacts): NormStmt[] {
  const lang = facts.language ?? facts.grammar ?? "";
  const out: NormStmt[] = [];
  for (const stmt of facts.statements) {
    const text = stmt.text;
    let bindings: NormBinding[] = stmt.bindings.map((b) => ({
      sourceName: b.sourceName, localName: b.localName, kind: b.kind,
      exportedName: b.exportedName, isTypeOnly: b.isTypeOnly, category: "named" as BindingCategory, text: b.text,
    }));
    let specifier: string | null = stmt.specifier;
    let isReExport = false;
    let quoted: boolean | undefined;
    let macroInclude = false;

    if (lang === "rust" && stmt.kind === "use") {
      const parsed = parseRustUseText(text);
      if (parsed !== null && parsed.bindings.length > 0) {
        bindings = parsed.bindings;
        specifier = parsed.specifier;
        isReExport = parsed.isPub;
      }
    } else if (lang === "python") {
      for (const b of bindings) {
        b.category = /^from\s/.test(text) ? (b.sourceName === "*" ? "wildcard" : "named") : "module";
      }
    } else if (lang === "go") {
      for (const b of bindings) {
        if (b.kind === "namespace") b.category = "wildcard";
        else if (b.localName === "_") b.category = "side-effect";
        else b.category = "package";
      }
    } else if (lang === "java") {
      const isStatic = /^import\s+static\s/.test(text.trim());
      for (const b of bindings) {
        b.category = b.kind === "namespace" ? "wildcard" : isStatic ? "static" : "named";
      }
    } else if (lang === "csharp") {
      const trimmed = text.trim();
      if (/^using\s+static\s/.test(trimmed)) {
        for (const b of bindings) b.category = "static";
      } else if (/^using\s+[A-Za-z_][A-Za-z0-9_]*\s*=/.test(trimmed)) {
        for (const b of bindings) b.category = "named";
      } else {
        for (const b of bindings) b.category = "package";
      }
    } else if (lang === "c" || lang === "cpp") {
      const q = /#include\s*"([^"]+)"/.exec(text);
      const a = /#include\s*<([^>]+)>/.exec(text);
      quoted = q !== null;
      if (q === null && a === null) {
        const m = /#include\s*(\S+)/.exec(text);
        macroInclude = m !== null;
        if (m) specifier = (m[1] as string).replace(/;$/, "");
      }
      for (const b of bindings) b.category = "side-effect";
    } else if (lang === "luau") {
      // Luau `local M = require(...)` binds the whole module table returned
      // by the required chunk (same semantics as Lua require): category
      // "module", so the require site imports every exported member.
      for (const b of bindings) b.category = stmt.kind === "require" && b.localName !== null ? "module" : "side-effect";
    } else if (lang === "vue" || lang === "svelte" || lang === "astro" || lang === "arkts" || lang === "razor" || (lang !== null && MULTILANG_WASM_GRAMMARS.has(lang))) {
      for (const b of bindings) b.category = b.localName !== null ? "named" : "side-effect";
    } else if (lang === "php") {
      for (const b of bindings) b.category = stmt.kind === "use" && b.localName !== null ? "named" : "side-effect";
    } else if (lang === "lua") {
      for (const b of bindings) b.category = b.localName !== null ? "module" : "side-effect";
    } else if (lang === "rust" && stmt.kind === "import") {
      // `mod foo;` — the statement binding and the module declaration are one.
      for (const b of bindings) b.category = "module";
    } else {
      for (const b of bindings) b.category = "side-effect";
    }

    out.push({
      stmt,
      kind: stmt.kind,
      text,
      range: stmt.range,
      specifier,
      bindings,
      partial: stmt.partial,
      quoted,
      macroInclude,
      isReExport,
      isFromImport: lang === "python" && /^from\s/.test(text),
      isModuleImport: lang === "python" && /^import\s/.test(text),
      requireRelative: /^require_relative\b/.test(text.trim()),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Graph construction
// ---------------------------------------------------------------------------

export function createMultilangResolverGraph(
  snapshot: ResolverSnapshot,
  multilangFacts?: ReadonlyMap<string, MultilangSyntaxFileFacts> | readonly MultilangSyntaxFileFacts[],
  options: MultilangResolverOptions = {},
): ResolverGraph {
  const maxChainDepth = Math.max(1, Math.floor(options.maxChainDepth ?? 32));
  const maxFiles = Math.max(0, Math.floor(options.maxFiles ?? 5000));

  const limits: string[] = [];
  const noteLimit = (limit: string): void => {
    if (!limits.includes(limit)) limits.push(limit);
  };
  const noteLangLimit = (lang: string | null): void => {
    if (lang === null) return;
    const limit = MULTILANG_RESOLVER_LIMITS[lang as keyof typeof MULTILANG_RESOLVER_LIMITS];
    if (limit) noteLimit(limit);
  };

  // ---- snapshot normalization (mirrors resolver.ts invariants) ----
  const inputs: { path: string; content: string }[] =
    snapshot instanceof Map
      ? [...(snapshot as ReadonlyMap<string, string>).entries()].map(([path, content]) => ({ path, content }))
      : [...(snapshot as readonly { path: string; content: string }[])];
  const invalidPaths: { path: string; reason: string }[] = [];
  const contentByPath = new Map<string, string>();
  for (const input of inputs) {
    const normalized = normalizeWorkspacePath(input.path);
    if (normalized === null || normalized.length > MAX_PATH_LENGTH) {
      invalidPaths.push({ path: input.path, reason: "invalid-path" });
      continue;
    }
    if (typeof input.content !== "string") {
      invalidPaths.push({ path: input.path, reason: "invalid-content" });
      continue;
    }
    if (contentByPath.has(normalized)) {
      invalidPaths.push({ path: input.path, reason: `duplicate-path: ${normalized}` });
      continue;
    }
    contentByPath.set(normalized, input.content);
  }
  const sortedPaths = [...contentByPath.keys()].sort();
  const keptPaths = sortedPaths.slice(0, maxFiles);
  if (sortedPaths.length > keptPaths.length) {
    noteLimit(`snapshot truncated to ${maxFiles} files (of ${sortedPaths.length}) by maxFiles`);
  }
  const fileSet: ReadonlySet<string> = new Set(keptPaths);

  // ---- facts ----
  const factsByPath = new Map<string, MultilangSyntaxFileFacts>();
  if (multilangFacts !== undefined) {
    const list: readonly MultilangSyntaxFileFacts[] =
      multilangFacts instanceof Map
        ? [...(multilangFacts as ReadonlyMap<string, MultilangSyntaxFileFacts>).values()]
        : (multilangFacts as readonly MultilangSyntaxFileFacts[]);
    for (const facts of list) {
      const key = normalizeWorkspacePath(facts.path) ?? facts.path;
      if (!factsByPath.has(key)) factsByPath.set(key, facts);
    }
  }

  // ---- per-file graphs (declarations / imports / package / namespaces) ----
  const graphs = new Map<string, FileGraphML>();
  for (const path of keptPaths) {
    const content = contentByPath.get(path) as string;
    const facts = factsByPath.get(path) ?? emptyMultilangFacts(path);
    const lang = facts.language ?? facts.grammar ?? multilangGrammarForPath(path);
    if (lang !== null) noteLangLimit(lang);
    if (facts.parseStatus !== "ok" && multilangGrammarForPath(path) !== null && factsByPath.has(path)) {
      noteLimit(`syntax facts for ${path} are ${facts.parseStatus}; its statements may be partial`);
    }
    const decls: DeclRec[] = facts.declarations.map((decl) => ({ decl, file: path }));
    const declsByName = new Map<string, DeclRec[]>();
    for (const rec of decls) {
      if (rec.decl.name === null) continue;
      const bucket = declsByName.get(rec.decl.name) ?? [];
      bucket.push(rec);
      declsByName.set(rec.decl.name, bucket);
    }
    const stmts = normalizeStatements(facts);
    const importBindingsByLocal = new Map<string, { binding: NormBinding; stmt: NormStmt }[]>();
    for (const stmt of stmts) {
      for (const binding of stmt.bindings) {
        if (binding.localName === null || binding.localName === "_" || binding.localName === "*" || binding.category === "wildcard") continue;
        const bucket = importBindingsByLocal.get(binding.localName) ?? [];
        bucket.push({ binding, stmt });
        importBindingsByLocal.set(binding.localName, bucket);
      }
    }
    const packageStmt = stmts.find((s) => s.kind === "package");
    const packageStmtName = (s: NormStmt): string | null =>
      s.specifier ?? (/^package\s+([A-Za-z_][\w.]*)\s*;?$/.exec(s.text.trim())?.[1] ?? null);
    // Scala package clauses compose (`package scala` + `package util.parsing.input`
    // is scala.util.parsing.input); single-segment package declarations may
    // arrive with a null specifier and are recovered from statement text.
    const composedPackageName = lang === "scala"
      ? stmts.filter((s) => s.kind === "package").map(packageStmtName).filter((n): n is string => n !== null).join(".")
      : "";
    const packageName = composedPackageName !== "" ? composedPackageName : (packageStmt !== undefined ? packageStmtName(packageStmt) : null);
    const namespaces = new Set<string>();
    for (const rec of decls) if (rec.decl.kind === "namespace" && rec.decl.name !== null) namespaces.add(rec.decl.name);
    graphs.set(path, {
      path, content, facts, lang, decls, declsByName, stmts,
      exportsByName: new Map(), importBindingsByLocal,
      packageName,
      namespaces,
    });
  }

  // ---- workspace indexes ----
  const sortedKept = [...keptPaths].sort();
  const firstExisting = (candidates: readonly string[]): ModuleHit => {
    const existing = candidates.filter((c) => fileSet.has(c));
    if (existing.length === 0) return { status: "missing", candidates: [] };
    return { status: "resolved", targetFile: existing[0] as string, candidates: existing };
  };
  const suffixFiles = (suffix: string): string[] =>
    sortedKept.filter((p) => p === suffix || p.endsWith(`/${suffix}`));

  // Luau `.luaurc` aliases (`require("@Packages/Foo")`): alias name -> workspace prefix.
  const luauAliases = new Map<string, string>();
  for (const path of sortedKept) {
    if (basenamePosix(path) !== ".luaurc") continue;
    try {
      const parsed = JSON.parse(contentByPath.get(path) as string) as { aliases?: Record<string, unknown> };
      const aliases = parsed?.aliases;
      if (aliases !== null && typeof aliases === "object") {
        for (const [name, target] of Object.entries(aliases)) {
          if (typeof target !== "string" || target === "") continue;
          const clean = target.replace(/\/+$/, "").replace(/^\.\//, "");
          const dir = dirnamePosix(path);
          const prefix = dir === "" ? clean : joinPosix(dir, clean) ?? clean;
          if (!luauAliases.has(name)) luauAliases.set(name, prefix);
        }
      }
    } catch { /* malformed .luaurc: @aliases stay undefined and unresolved */ }
  }

  // R workspace packages: each DESCRIPTION names the package rooted at its
  // directory. A file's OWNING package is its nearest ancestor DESCRIPTION
  // (nested packages shadow outer ones; a root DESCRIPTION owns the rest).
  // Binding below requires the loaded/qualified package to be THE TARGET's
  // owning package — loading any OTHER workspace package (alphapkg when the
  // target lives in betapkg) proves nothing about the target's functions.
  const rPackageByDir = new Map<string, string>();
  const rPackageDirsByName = new Map<string, Set<string>>();
  for (const path of sortedKept) {
    if (basenamePosix(path) !== "DESCRIPTION") continue;
    const m = /^Package:[ \t]*(\S+)[ \t]*$/m.exec(contentByPath.get(path) as string);
    if (!m) continue;
    const dir = dirnamePosix(path);
    const name = m[1] as string;
    if (!rPackageByDir.has(dir)) rPackageByDir.set(dir, name);
    const dirs = rPackageDirsByName.get(name) ?? new Set<string>();
    dirs.add(dir);
    rPackageDirsByName.set(name, dirs);
  }
  // A package name declared by two roots is ambiguous: library(name) and
  // name::fn cannot tell which root is meant, so such names never bind.
  const rAmbiguousPackages = new Set<string>([...rPackageDirsByName].filter(([, dirs]) => dirs.size > 1).map(([name]) => name));
  const rOwnerByFile = new Map<string, string | null>();
  function rOwningPackageName(file: string): string | null {
    const cached = rOwnerByFile.get(file);
    if (cached !== undefined) return cached;
    let result: string | null = null;
    let dir = dirnamePosix(file);
    for (;;) {
      const name = rPackageByDir.get(dir);
      if (name !== undefined) { result = name; break; }
      if (dir === "") break;
      dir = dirnamePosix(dir);
    }
    rOwnerByFile.set(file, result);
    return result;
  }
  // Package named by a library()/require() call text: quoted or bare first
  // argument (optionally `package = ...`); with character.only=TRUE a bare
  // argument is a variable whose value is unknown here, never a literal name.
  function rLoadedPackageName(callText: string): string | null {
    const open = callText.indexOf("(");
    if (open === -1) return null;
    let rest = callText.slice(open + 1).trimStart();
    const named = /^package\s*=\s*/.exec(rest);
    if (named) rest = rest.slice(named[0].length).trimStart();
    const quote = rest[0];
    if (quote === '"' || quote === "'") {
      let name = "";
      let i = 1;
      while (i < rest.length && rest[i] !== quote) {
        if (rest[i] === "\\" && i + 1 < rest.length) { name += rest[i + 1]; i += 2; }
        else { name += rest[i]; i += 1; }
      }
      return i < rest.length && name !== "" ? name : null;
    }
    if (/character\.only\s*=\s*(?:TRUE|T|true)\b/.test(callText)) return null;
    return /^[A-Za-z_][A-Za-z0-9_.-]*/.exec(rest)?.[0] ?? null;
  }
  const rLoadedNamesByFile = new Map<string, ReadonlySet<string>>();
  function rLoadedPackageNames(file: string): ReadonlySet<string> {
    const cached = rLoadedNamesByFile.get(file);
    if (cached !== undefined) return cached;
    const names = new Set<string>();
    const fg = graphs.get(file);
    if (fg !== undefined) {
      for (const c of fg.facts.calls) {
        if (c.calleeText !== "library" && c.calleeText !== "require") continue;
        const name = rLoadedPackageName(c.text);
        if (name !== null) names.add(name);
      }
    }
    rLoadedNamesByFile.set(file, names);
    return names;
  }
  // True only when `file` loaded THE package that owns `targetFile`'s
  // functions (by an unambiguous workspace package name).
  function rLoadsOwningPackage(file: string, targetFile: string): boolean {
    const owner = rOwningPackageName(targetFile);
    return owner !== null && !rAmbiguousPackages.has(owner) && rLoadedPackageNames(file).has(owner);
  }
  // testthat context: tests under the owning package's own tests/ tree run
  // with that package loaded (pkgload / R CMD check), so a plain call there
  // binds only when the caller's owning package IS the target's owning
  // package (same unambiguous DESCRIPTION root) — a test file belonging to
  // any other package never binds across packages.
  function rSamePackageTestFile(file: string, targetFile: string): boolean {
    const owner = rOwningPackageName(targetFile);
    if (owner === null || rAmbiguousPackages.has(owner)) return false;
    if (rOwningPackageName(file) !== owner) return false;
    let rootDir: string | null = null;
    for (const [dir, name] of rPackageByDir) if (name === owner) rootDir = dir;
    if (rootDir === null) return false;
    const prefix = rootDir === "" ? "tests/" : `${rootDir}/tests/`;
    return file.startsWith(prefix);
  }

  // Python module index: every dotted suffix -> files providing it.
  const pythonSuffixMap = new Map<string, string[]>();
  for (const path of sortedKept) {
    const ext = extensionOf(path);
    if (ext !== ".py" && ext !== ".pyi") continue;
    const segs = path.split("/");
    const stem = stemOf(path);
    const moduleParts = stem === "__init__" ? segs.slice(0, -1) : [...segs.slice(0, -1), stem];
    for (let i = 0; i < moduleParts.length; i += 1) {
      const key = moduleParts.slice(i).join(".");
      const bucket = pythonSuffixMap.get(key) ?? [];
      if (!bucket.includes(path)) bucket.push(path);
      pythonSuffixMap.set(key, bucket);
    }
  }

  // Go modules + package dirs.
  interface GoModule { dir: string; modulePath: string }
  const goModules: GoModule[] = [];
  const goPackageFiles = new Map<string, string[]>(); // dir -> .go files
  const goPackageNameByDir = new Map<string, string>();
  for (const path of sortedKept) {
    if (basenamePosix(path) === "go.mod") {
      const m = /^module\s+(\S+)/m.exec(contentByPath.get(path) as string);
      if (m) goModules.push({ dir: dirnamePosix(path), modulePath: m[1] as string });
    }
    if (extensionOf(path) === ".go") {
      const dir = dirnamePosix(path);
      const bucket = goPackageFiles.get(dir) ?? [];
      bucket.push(path);
      goPackageFiles.set(dir, bucket);
    }
  }
  for (const [dir, files] of goPackageFiles) {
    for (const file of [...files].sort()) {
      const name = graphs.get(file)?.packageName;
      if (name !== null && name !== undefined) { goPackageNameByDir.set(dir, name); break; }
    }
  }
  goModules.sort((a, b) => b.modulePath.length - a.modulePath.length || a.dir.localeCompare(b.dir));

  // Rust crate roots.
  interface CrateRoot { rootDir: string; dir: string; name: string | null }
  const crateRoots: CrateRoot[] = [];
  const crateNameToRoot = new Map<string, CrateRoot>();
  for (const path of sortedKept) {
    if (basenamePosix(path) === "Cargo.toml") {
      const dir = dirnamePosix(path);
      const content = contentByPath.get(path) as string;
      const nameMatch = /\[package\][\s\S]*?^name\s*=\s*"([^"]+)"/m.exec(content);
      const srcDir = dir === "" ? "src" : `${dir}/src`;
      const rootDir = fileSet.has(`${srcDir}/lib.rs`) || fileSet.has(`${srcDir}/main.rs`) ? srcDir : dir;
      const rec: CrateRoot = { rootDir, dir, name: nameMatch?.[1] ?? null };
      crateRoots.push(rec);
      if (rec.name !== null) crateNameToRoot.set(rec.name, rec);
    } else if (basenamePosix(path) === "lib.rs" || basenamePosix(path) === "main.rs") {
      const dir = dirnamePosix(path);
      if (!crateRoots.some((r) => r.rootDir === dir)) crateRoots.push({ rootDir: dir, dir: dirnamePosix(dir), name: null });
    }
  }
  crateRoots.sort((a, b) => a.rootDir.localeCompare(b.rootDir));

  // Java packages.
  const javaFilesByPackage = new Map<string, string[]>();
  for (const g of graphs.values()) {
    if (g.lang !== "java" || g.packageName === null) continue;
    const bucket = javaFilesByPackage.get(g.packageName) ?? [];
    bucket.push(g.path);
    javaFilesByPackage.set(g.packageName, bucket);
  }
  // Kotlin/Scala packages (`package a.b` statements): same-package files
  // can reference each other's object/type members unqualified-by-import,
  // exactly like Java packages.
  const pkgFilesByPackage = new Map<string, string[]>();
  for (const g of graphs.values()) {
    if (g.lang !== "kotlin" && g.lang !== "scala") continue;
    if (g.packageName === null) continue;
    const bucket = pkgFilesByPackage.get(g.packageName) ?? [];
    bucket.push(g.path);
    pkgFilesByPackage.set(g.packageName, bucket);
  }
  // C# namespaces.
  const csFilesByNamespace = new Map<string, string[]>();
  for (const g of graphs.values()) {
    if (g.lang !== "csharp") continue;
    for (const ns of g.namespaces) {
      const bucket = csFilesByNamespace.get(ns) ?? [];
      bucket.push(g.path);
      csFilesByNamespace.set(ns, bucket);
    }
  }

  // PHP namespaces (unbraced file-level `namespace Foo\Bar;` is the package).
  const phpFilesByNamespace = new Map<string, string[]>();
  for (const g of graphs.values()) {
    if (g.lang !== "php" || g.packageName === null) continue;
    const bucket = phpFilesByNamespace.get(g.packageName) ?? [];
    bucket.push(g.path);
    phpFilesByNamespace.set(g.packageName, bucket);
  }
  // PHP FQN index: fully-qualified top-level type/function/const -> decls.
  // Keyed case-sensitively and by lowercase (PHP names are case-insensitive;
  // exact matches win, lowercase is the fallback).
  const phpFqnIndex = new Map<string, DeclRec[]>();
  const phpFqnLowerIndex = new Map<string, DeclRec[]>();
  const phpTopLevel = (g: FileGraphML, d: MultilangDeclaration): string | null => {
    if (d.name === null) return null;
    if (!(TYPE_KINDS.has(d.kind) || d.kind === "function" || d.kind === "const")) return null;
    if (d.enclosingName !== null && TYPE_KINDS.has(d.kind) && !g.namespaces.has(d.enclosingName)) return null;
    const ns = d.enclosingName !== null && g.namespaces.has(d.enclosingName) ? d.enclosingName : g.packageName;
    return ns !== null && ns !== "" ? `${ns}\\${d.name}` : d.name;
  };
  for (const g of graphs.values()) {
    if (g.lang !== "php") continue;
    for (const rec of g.decls) {
      const fqn = phpTopLevel(g, rec.decl);
      if (fqn === null) continue;
      const exact = phpFqnIndex.get(fqn) ?? [];
      exact.push(rec);
      phpFqnIndex.set(fqn, exact);
      const lowerKey = fqn.toLowerCase();
      const lower = phpFqnLowerIndex.get(lowerKey) ?? [];
      if (!lower.includes(rec)) lower.push(rec);
      phpFqnLowerIndex.set(lowerKey, lower);
    }
  }
  const phpDeclsForFqn = (fqn: string): DeclRec[] => {
    const exact = phpFqnIndex.get(fqn) ?? [];
    if (exact.length > 0) return exact;
    return phpFqnLowerIndex.get(fqn.toLowerCase()) ?? [];
  };

  // package.json index (for packages()/lookupPackageExport parity).
  interface PkgRecordML { dir: string; packageJsonPath: string; name: string | null; manifest: Record<string, unknown> | null }
  const pkgsByName = new Map<string, PkgRecordML[]>();
  const allPkgs: PkgRecordML[] = [];
  for (const path of keptPaths) {
    if (basenamePosix(path) !== "package.json") continue;
    let manifest: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(contentByPath.get(path) as string) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) manifest = parsed as Record<string, unknown>;
    } catch { manifest = null; }
    const name = manifest !== null && typeof manifest["name"] === "string" && (manifest["name"] as string).length > 0 ? (manifest["name"] as string) : null;
    const rec: PkgRecordML = { dir: dirnamePosix(path), packageJsonPath: path, manifest, name };
    allPkgs.push(rec);
    if (name !== null) {
      const bucket = pkgsByName.get(name) ?? [];
      bucket.push(rec);
      pkgsByName.set(name, bucket);
    }
  }

  // ---- helpers over the indexes ----
  function goFilesInDir(dir: string): string[] {
    return [...(goPackageFiles.get(dir) ?? [])].sort();
  }
  function goPackageDirsForImportPath(fromFile: string | null, spec: string): string[] {
    const dirs: string[] = [];
    for (const dir of goPackageFiles.keys()) {
      if (dir === spec || spec.endsWith(`/${dir}`) || (dir !== "" && dir.endsWith(`/${spec}`)) ||
        (spec.indexOf("/") === -1 && basenamePosix(dir) === spec)) {
        dirs.push(dir);
      }
    }
    dirs.sort();
    if (fromFile !== null && dirs.length > 1) {
      const fromDir = dirnamePosix(fromFile);
      const near = dirs.filter((d) => d === fromDir || fromDir.startsWith(`${d}/`) || d.startsWith(`${fromDir}/`) || fromDir === "");
      const nearUnique = [...new Set(near)];
      if (nearUnique.length === 1) return nearUnique;
      if (nearUnique.length > 1) return nearUnique;
    }
    return dirs;
  }
  function crateRootDirOf(file: string | null): string | null {
    if (file === null) return crateRoots.length === 1 ? (crateRoots[0] as CrateRoot).rootDir : "";
    let best: CrateRoot | null = null;
    for (const root of crateRoots) {
      const rd = root.rootDir;
      if (rd === "" || file === rd || file.startsWith(`${rd}/`) || dirnamePosix(file) === rd || dirnamePosix(file).startsWith(`${rd}/`)) {
        if (best === null || rd.length > best.rootDir.length) best = root;
      }
    }
    return best !== null ? best.rootDir : (crateRoots.length === 1 ? (crateRoots[0] as CrateRoot).rootDir : "");
  }
  function rustModuleDirOf(file: string | null): string {
    if (file === null) return "";
    const dir = dirnamePosix(file);
    const base = basenamePosix(file);
    if (base === "lib.rs" || base === "main.rs" || base === "mod.rs") return dir;
    const stem = stemOf(file);
    return dir === "" ? stem : `${dir}/${stem}`;
  }
  function probeRustModule(baseDir: string, segs: readonly string[]): ModuleHit {
    if (segs.length === 0) {
      return firstExisting([joinPosix(baseDir, "lib.rs") ?? "", joinPosix(baseDir, "main.rs") ?? "", joinPosix(baseDir, "mod.rs") ?? ""].filter((s) => s !== ""));
    }
    const joined = joinPosix(baseDir, segs.join("/"));
    if (joined === null) return { status: "missing", candidates: [] };
    const candidates = [`${joined}.rs`, `${joined}/mod.rs`];
    const existing = candidates.filter((c) => fileSet.has(c));
    if (existing.length === 1) return { status: "resolved", targetFile: existing[0] as string, candidates: existing };
    if (existing.length > 1) return { status: "ambiguous", candidates: existing };
    return { status: "missing", candidates: [] };
  }

  interface RustPathHit {
    status: "resolved" | "ambiguous" | "missing" | "external";
    targetFile?: string;
    itemName?: string;
    isModule?: boolean;
    candidates: string[];
    reason?: string;
    guessedCrate?: boolean;
  }
  function resolveRustPath(fromFile: string | null, spec: string): RustPathHit {
    const rawSegs = spec.split("::").map((s) => s.trim()).filter((s) => s.length > 0);
    let segs = rawSegs;
    let glob = false;
    if (segs[segs.length - 1] === "*") { glob = true; segs = segs.slice(0, -1); }
    if (segs.length === 0) return { status: "missing", candidates: [], reason: "empty-rust-path" };
    const head = segs[0] as string;
    if (head === "std" || head === "core" || head === "alloc") {
      return { status: "external", candidates: [], reason: "external-crate" };
    }
    interface Possibility { baseDir: string; rest: string[]; kind: "crate" | "self" | "super" | "named" | "single"; guessed?: boolean }
    const possibilities: Possibility[] = [];
    if (head === "crate") {
      possibilities.push({ baseDir: crateRootDirOf(fromFile) ?? "", rest: segs.slice(1), kind: "crate" });
    } else if (head === "self") {
      possibilities.push({ baseDir: rustModuleDirOf(fromFile), rest: segs.slice(1), kind: "self" });
    } else if (head === "super") {
      let ups = 0;
      while (segs[ups] === "super") ups += 1;
      let base = rustModuleDirOf(fromFile);
      for (let i = 0; i < ups; i += 1) base = dirnamePosix(base);
      possibilities.push({ baseDir: base, rest: segs.slice(ups), kind: "super" });
    } else if (crateNameToRoot.has(head)) {
      possibilities.push({ baseDir: (crateNameToRoot.get(head) as CrateRoot).rootDir, rest: segs.slice(1), kind: "named" });
    } else if (segs.length >= 2) {
      possibilities.push({ baseDir: crateRootDirOf(fromFile) ?? "", rest: segs, kind: "named", guessed: true });
    } else {
      possibilities.push({ baseDir: rustModuleDirOf(fromFile), rest: segs, kind: "single" });
      possibilities.push({ baseDir: crateRootDirOf(fromFile) ?? "", rest: segs, kind: "single" });
    }
    let lastMissing: RustPathHit = { status: "missing", candidates: [], reason: "module-not-found" };
    for (const poss of possibilities) {
      if (poss.rest.length === 0) {
        // Bare crate name (`use mylib;` / specifier "mylib"): the crate root
        // module file itself (lib.rs/main.rs/mod.rs) is the target.
        if (poss.kind === "named" || poss.kind === "crate") {
          const rootHit = probeRustModule(poss.baseDir, []);
          if (rootHit.status === "resolved" && rootHit.targetFile !== undefined) {
            return { status: "resolved", targetFile: rootHit.targetFile, itemName: head, isModule: true, candidates: rootHit.candidates, guessedCrate: poss.guessed };
          }
          if (rootHit.status === "ambiguous") return { status: "ambiguous", candidates: rootHit.candidates, reason: "ambiguous-target" };
        }
        continue;
      }
      const moduleHit = probeRustModule(poss.baseDir, poss.rest);
      if (moduleHit.status === "ambiguous") return { status: "ambiguous", candidates: moduleHit.candidates, reason: "ambiguous-target" };
      if (moduleHit.status === "resolved") {
        return { status: "resolved", targetFile: moduleHit.targetFile, itemName: poss.rest[poss.rest.length - 1], isModule: true, candidates: moduleHit.candidates, guessedCrate: poss.guessed };
      }
      // Item inside the parent module file.
      const itemName = poss.rest[poss.rest.length - 1] as string;
      let parentHit: ModuleHit;
      if (poss.rest.length === 1) {
        if (poss.kind === "self") {
          parentHit = fromFile !== null && fileSet.has(fromFile)
            ? { status: "resolved", targetFile: fromFile, candidates: [fromFile] }
            : { status: "missing", candidates: [] };
        } else if (poss.kind === "super") {
          const parentSeg = basenamePosix(poss.baseDir);
          const grandBase = dirnamePosix(poss.baseDir);
          parentHit = parentSeg !== "" ? probeRustModule(grandBase, [parentSeg]) : { status: "missing", candidates: [] };
        } else {
          parentHit = probeRustModule(poss.baseDir, []);
        }
      } else {
        parentHit = probeRustModule(poss.baseDir, poss.rest.slice(0, -1));
      }
      if (parentHit.status === "resolved") {
        return { status: "resolved", targetFile: parentHit.targetFile, itemName, isModule: false, candidates: parentHit.candidates, guessedCrate: poss.guessed };
      }
      if (parentHit.status === "ambiguous") return { status: "ambiguous", candidates: parentHit.candidates, reason: "ambiguous-target" };
      lastMissing = { status: "missing", candidates: [], reason: "module-not-found" };
    }
    void glob;
    if (segs.length >= 2 && head !== "crate" && head !== "self" && head !== "super" && !crateNameToRoot.has(head)) {
      return { status: "external", candidates: [], reason: "external-crate" };
    }
    return lastMissing;
  }

  // ---- module resolution result builders ----
  const resolvedRes = (specifier: string, fromFile: string | null, targetFile: string, via: ModuleResolution["via"], candidates?: readonly string[], limits: readonly string[] = []): ModuleResolution => ({
    specifier, fromFile, status: "resolved", confidence: "resolved-config", via, targetFile,
    ...(candidates !== undefined ? { candidates } : {}), limits: [...limits],
  });
  const unresolvedRes = (specifier: string, fromFile: string | null, reason: string, limits: readonly string[], via?: ModuleResolution["via"], candidates?: readonly string[]): ModuleResolution => ({
    specifier, fromFile, status: "unresolved", reason, confidence: "unresolved",
    ...(via !== undefined ? { via } : {}), ...(candidates !== undefined ? { candidates } : {}), limits: [...limits],
  });
  const ambiguousRes = (specifier: string, fromFile: string | null, candidates: readonly string[], via?: ModuleResolution["via"]): ModuleResolution => ({
    specifier, fromFile, status: "ambiguous", reason: "ambiguous-target", confidence: "unresolved",
    ...(via !== undefined ? { via } : {}), candidates: [...candidates],
    limits: ["multiple files match this specifier; refusing to guess"],
  });
  const externalRes = (specifier: string, fromFile: string | null, reason: string, limit: string): ModuleResolution => ({
    specifier, fromFile, status: "external", reason, confidence: "unresolved", via: "external", limits: [limit],
  });
  const invalidRes = (specifier: string, fromFile: string | null, reason: string, limit: string): ModuleResolution => ({
    specifier, fromFile, status: "invalid", reason, confidence: "unresolved", limits: [limit],
  });

  function fromModuleHit(specifier: string, fromFile: string | null, hit: ModuleHit, via: ModuleResolution["via"], missingReason: string, missingLimit: string): ModuleResolution {
    if (hit.status === "resolved" && hit.targetFile !== undefined) return resolvedRes(specifier, fromFile, hit.targetFile, via, hit.candidates);
    if (hit.status === "ambiguous") return ambiguousRes(specifier, fromFile, hit.candidates, via);
    return unresolvedRes(specifier, fromFile, missingReason, [missingLimit], via);
  }

  // ---- per-language module handlers ----
  interface ResolveOpts { quoted?: boolean; macroInclude?: boolean; stmt?: NormStmt }

  function resolvePython(fromFile: string | null, specifier: string): ModuleResolution {
    let dots = 0;
    while (specifier[dots] === ".") dots += 1;
    const rest = specifier.slice(dots);
    const restSegs = rest === "" ? [] : rest.split(".");
    if (restSegs.some((s) => !isIdentSegment(s))) {
      return invalidRes(specifier, fromFile, "unsupported-specifier", `python module specifier "${specifier}" is not a dotted identifier path`);
    }
    if (dots > 0) {
      if (fromFile === null) return invalidRes(specifier, fromFile, "missing-importer", "relative python imports need an importing file");
      const fromDir = dirnamePosix(fromFile);
      let packageDir = basenamePosix(fromFile) === "__init__.py" ? fromDir : fromDir;
      for (let i = 1; i < dots; i += 1) {
        if (packageDir === "") return invalidRes(specifier, fromFile, "outside-workspace", "relative python import escapes the workspace root");
        packageDir = dirnamePosix(packageDir);
      }
      const parts = [...(packageDir === "" ? [] : packageDir.split("/")), ...restSegs];
      const basePath = parts.join("/");
      const hit = firstExisting([`${basePath}.py`, `${basePath}/__init__.py`, `${basePath}.pyi`]);
      if (hit.status === "resolved") return resolvedRes(specifier, fromFile, hit.targetFile as string, "relative", hit.candidates);
      if (hit.status === "ambiguous") return ambiguousRes(specifier, fromFile, hit.candidates, "relative");
      // src-layout suffix fallback on the dotted remainder.
      if (restSegs.length > 0) {
        const suffixHit = pythonSuffixMap.get(restSegs.join(".")) ?? [];
        if (suffixHit.length === 1) return resolvedRes(specifier, fromFile, suffixHit[0] as string, "relative", suffixHit);
        if (suffixHit.length > 1) return ambiguousRes(specifier, fromFile, suffixHit, "relative");
      }
      return unresolvedRes(specifier, fromFile, "module-not-found", [`no python module file matches "${specifier}" in the snapshot`], "relative");
    }
    if (restSegs.length === 0) return invalidRes(specifier, fromFile, "empty-specifier", "empty python module specifier");
    const basePath = restSegs.join("/");
    const hit = firstExisting([`${basePath}.py`, `${basePath}/__init__.py`, `${basePath}.pyi`]);
    if (hit.status === "resolved") return resolvedRes(specifier, fromFile, hit.targetFile as string, "package", hit.candidates);
    if (hit.status === "ambiguous") return ambiguousRes(specifier, fromFile, hit.candidates, "package");
    const suffixHit = pythonSuffixMap.get(rest) ?? [];
    if (suffixHit.length === 1) return resolvedRes(specifier, fromFile, suffixHit[0] as string, "package", suffixHit);
    if (suffixHit.length > 1) return ambiguousRes(specifier, fromFile, suffixHit, "package");
    if (PYTHON_STDLIB.has(restSegs[0] as string)) {
      return externalRes(specifier, fromFile, "external-module", `python stdlib module "${restSegs[0]}" is outside the supplied snapshot`);
    }
    return unresolvedRes(specifier, fromFile, "module-not-found", [`no python module file matches "${specifier}" in the snapshot`], "package");
  }

  function resolveRust(fromFile: string | null, specifier: string): ModuleResolution {
    if (specifier.startsWith("./") || specifier.startsWith("../") || specifier.includes("/")) {
      // A path-like specifier (rare for Rust): probe relative to the importer.
      const base = fromFile === null ? specifier : joinPosix(dirnamePosix(fromFile), specifier);
      if (base === null) return invalidRes(specifier, fromFile, "outside-workspace", "rust path specifier escapes the workspace root");
      const hit = firstExisting([base, `${base}.rs`]);
      return fromModuleHit(specifier, fromFile, hit, "relative", "module-not-found", `no file in the snapshot matches "${specifier}"`);
    }
    const hit = resolveRustPath(fromFile, specifier);
    if (hit.status === "resolved" && hit.targetFile !== undefined) {
      return resolvedRes(specifier, fromFile, hit.targetFile, "package", hit.candidates,
        hit.guessedCrate ? ["crate name was matched against the workspace crate root in the snapshot"] : []);
    }
    if (hit.status === "ambiguous") return ambiguousRes(specifier, fromFile, hit.candidates, "package");
    if (hit.status === "external") {
      const head = specifier.split("::")[0];
      return externalRes(specifier, fromFile, "external-crate", `rust crate "${head}" is not present in the supplied snapshot; no external lookup is performed`);
    }
    return unresolvedRes(specifier, fromFile, hit.reason ?? "module-not-found", [`no rust module file matches "${specifier}" in the snapshot`], "package");
  }

  function resolveGo(fromFile: string | null, specifier: string): ModuleResolution {
    if (specifier.includes("*")) return unresolvedRes(specifier, fromFile, "glob-specifier-unsupported", ["go import paths with globs are not resolved"], "package");
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      if (fromFile === null) return invalidRes(specifier, fromFile, "missing-importer", "relative go imports need an importing file");
      const dir = joinPosix(dirnamePosix(fromFile), specifier);
      if (dir === null) return invalidRes(specifier, fromFile, "outside-workspace", "go import path escapes the workspace root");
      const files = goFilesInDir(dir);
      if (files.length > 0) return resolvedRes(specifier, fromFile, files[0] as string, "relative", files);
      return unresolvedRes(specifier, fromFile, "missing-file", [`no go package files in "${dir}"`], "relative");
    }
    for (const mod of goModules) {
      if (specifier === mod.modulePath || specifier.startsWith(`${mod.modulePath}/`)) {
        const remainder = specifier.slice(mod.modulePath.length).replace(/^\//, "");
        const dir = remainder === "" ? mod.dir : (mod.dir === "" ? remainder : `${mod.dir}/${remainder}`);
        const files = goFilesInDir(dir);
        if (files.length > 0) return resolvedRes(specifier, fromFile, files[0] as string, "package", files);
        return unresolvedRes(specifier, fromFile, "missing-file", [`no go package files in "${dir}" for module "${mod.modulePath}"`], "package", [dir]);
      }
    }
    const dirs = goPackageDirsForImportPath(fromFile, specifier);
    if (dirs.length === 1) {
      const files = goFilesInDir(dirs[0] as string);
      return resolvedRes(specifier, fromFile, files[0] as string, "package", files);
    }
    if (dirs.length > 1) {
      return ambiguousRes(specifier, fromFile, dirs.flatMap((d) => goFilesInDir(d)), "package");
    }
    const firstSeg = specifier.split("/")[0] ?? "";
    if (!firstSeg.includes(".")) {
      return externalRes(specifier, fromFile, "external-module", `go standard-library package "${specifier}" is outside the supplied snapshot`);
    }
    return unresolvedRes(specifier, fromFile, "package-not-found", [`go import path "${specifier}" matches no package directory in the snapshot`], "package");
  }

  function resolveJava(fromFile: string | null, specifierRaw: string): ModuleResolution {
    let specifier = specifierRaw;
    const wildcard = specifier.endsWith(".*");
    if (wildcard) specifier = specifier.slice(0, -2);
    const segs = specifier.split(".");
    if (segs.some((s) => !isIdentSegment(s))) {
      return invalidRes(specifierRaw, fromFile, "unsupported-specifier", `java specifier "${specifierRaw}" is not a dotted type/package path`);
    }
    const dirSuffixMatches = (file: string, pkgSegs: readonly string[]): boolean => {
      if (pkgSegs.length === 0) return true;
      const dirSegs = dirnamePosix(file).split("/").filter((s) => s !== "");
      if (dirSegs.length < pkgSegs.length) return false;
      return pkgSegs.every((seg, i) => dirSegs[dirSegs.length - pkgSegs.length + i] === seg);
    };
    if (wildcard) {
      const pkg = specifier;
      const exact = [...(javaFilesByPackage.get(pkg) ?? [])].sort();
      const files = exact.length > 0 ? exact : sortedKept.filter((p) => extensionOf(p) === ".java" && dirSuffixMatches(p, segs));
      if (files.length > 0) return resolvedRes(specifierRaw, fromFile, files[0] as string, "package", files);
      if (/^(java|javax|jdk|sun)\./.test(pkg)) return externalRes(specifierRaw, fromFile, "external-package", `java platform package "${pkg}" is outside the supplied snapshot`);
      return unresolvedRes(specifierRaw, fromFile, "package-not-found", [`no java files declare package "${pkg}" in the snapshot`], "package");
    }
    for (let i = segs.length; i >= 1; i -= 1) {
      const classSeg = segs[i - 1] as string;
      const pkgSegs = segs.slice(0, i - 1);
      const pkg = pkgSegs.join(".");
      const matches = sortedKept.filter((p) => {
        if (extensionOf(p) !== ".java" || stemOf(p) !== classSeg) return false;
        const declared = graphs.get(p)?.packageName ?? null;
        return declared === pkg || declared === null && dirSuffixMatches(p, pkgSegs) || pkg === "" && declared === null;
      });
      if (matches.length === 1) return resolvedRes(specifierRaw, fromFile, matches[0] as string, "package", matches);
      if (matches.length > 1) return ambiguousRes(specifierRaw, fromFile, matches, "package");
    }
    const pkgFiles = [...(javaFilesByPackage.get(specifier) ?? [])].sort();
    if (pkgFiles.length > 0) return resolvedRes(specifierRaw, fromFile, pkgFiles[0] as string, "package", pkgFiles);
    if (/^(java|javax|jdk|sun)\./.test(specifier)) {
      return externalRes(specifierRaw, fromFile, "external-package", `java platform type "${specifier}" is outside the supplied snapshot`);
    }
    return unresolvedRes(specifierRaw, fromFile, "class-not-found", [`no java class file matches "${specifier}" in the snapshot`], "package");
  }

  function resolveCc(fromFile: string | null, specifierRaw: string, opts: ResolveOpts): ModuleResolution {
    let specifier = specifierRaw.trim();
    if (specifier.startsWith("<") && specifier.endsWith(">")) specifier = specifier.slice(1, -1);
    if (specifier.startsWith('"') && specifier.endsWith('"')) specifier = specifier.slice(1, -1);
    if (opts.macroInclude) {
      return unresolvedRes(specifierRaw, fromFile, "macro-include-unsupported", ["macro-computed #include specifiers are not resolved"], "relative");
    }
    const tiers: string[][] = [];
    if (fromFile !== null) {
      const rel = joinPosix(dirnamePosix(fromFile), specifier);
      if (rel === null) return invalidRes(specifierRaw, fromFile, "outside-workspace", "include path escapes the workspace root");
      tiers.push([rel]);
      tiers.push([specifier, ...["include", "inc", "headers"].map((d) => `${d}/${specifier}`)]);
    } else {
      tiers.push([specifier, ...["include", "inc", "headers"].map((d) => `${d}/${specifier}`)]);
    }
    tiers.push(suffixFiles(specifier));
    for (let t = 0; t < tiers.length; t += 1) {
      const existing = [...new Set((tiers[t] as string[]).filter((c) => fileSet.has(c)))].sort();
      if (existing.length === 1) return resolvedRes(specifierRaw, fromFile, existing[0] as string, t === 0 ? "relative" : "package", existing);
      if (existing.length > 1) {
        if (t === tiers.length - 1) return ambiguousRes(specifierRaw, fromFile, existing, "package");
        return resolvedRes(specifierRaw, fromFile, existing[0] as string, "package", existing);
      }
    }
    if (opts.quoted === false || SYSTEM_HEADERS.has(specifier) || SYSTEM_HEADERS.has(basenamePosix(specifier))) {
      return externalRes(specifierRaw, fromFile, "system-include", `system header "${specifier}" is outside the supplied snapshot`);
    }
    return unresolvedRes(specifierRaw, fromFile, "missing-file", [`no header in the snapshot matches include "${specifier}"`], opts.quoted === true ? "relative" : "package", [specifier]);
  }

  function resolveCSharp(fromFile: string | null, specifierRaw: string): ModuleResolution {
    let specifier = specifierRaw.trim();
    if (specifier.endsWith(".*")) specifier = specifier.slice(0, -2);
    specifier = specifier.split("<")[0] as string;
    const segs = specifier.split(".");
    if (segs.some((s) => !isIdentSegment(s))) {
      return invalidRes(specifierRaw, fromFile, "unsupported-specifier", `csharp specifier "${specifierRaw}" is not a dotted namespace/type path`);
    }
    const typeMatchesFor = (namespace: string, typeName: string): string[] => {
      const files = new Set<string>();
      for (const g of graphs.values()) {
        if (g.lang !== "csharp") continue;
        const hasType = g.decls.some((r) => r.decl.name === typeName && TYPE_KINDS.has(r.decl.kind) &&
          (namespace === "" || g.namespaces.has(namespace) || r.decl.enclosingName === namespace ||
            (r.decl.enclosingName !== null && (namespace.endsWith(`.${r.decl.enclosingName}`) || r.decl.enclosingName.endsWith(namespace)))));
        if (hasType) files.add(g.path);
      }
      return [...files].sort();
    };
    if (segs.length >= 2) {
      const typeFiles = typeMatchesFor(segs.slice(0, -1).join("."), segs[segs.length - 1] as string);
      if (typeFiles.length === 1) return resolvedRes(specifierRaw, fromFile, typeFiles[0] as string, "package", typeFiles);
      if (typeFiles.length > 1) return ambiguousRes(specifierRaw, fromFile, typeFiles, "package");
    }
    const nsFiles = [...(csFilesByNamespace.get(specifier) ?? [])].sort();
    if (nsFiles.length > 0) return resolvedRes(specifierRaw, fromFile, nsFiles[0] as string, "package", nsFiles);
    if (segs.length === 1) {
      const typeFiles = typeMatchesFor("", segs[0] as string);
      if (typeFiles.length === 1) return resolvedRes(specifierRaw, fromFile, typeFiles[0] as string, "package", typeFiles);
      if (typeFiles.length > 1) return ambiguousRes(specifierRaw, fromFile, typeFiles, "package");
    }
    if (/^(System|Microsoft|Windows|mscorlib)\b/.test(specifier)) {
      return externalRes(specifierRaw, fromFile, "external-namespace", `namespace "${specifier}" is outside the supplied snapshot`);
    }
    return unresolvedRes(specifierRaw, fromFile, "namespace-not-found", [`no csharp namespace/type matches "${specifier}" in the snapshot`], "package");
  }

  function probeWithExts(base: string, exts: readonly string[]): ModuleHit {
    const candidates = [base, ...exts.map((e) => (base.endsWith(e) ? base : `${base}${e}`))];
    return firstExisting([...new Set(candidates)]);
  }

  function resolveRuby(fromFile: string | null, specifier: string, opts: ResolveOpts): ModuleResolution {
    if (specifier.startsWith("/")) return invalidRes(specifier, fromFile, "absolute-specifier", "absolute ruby load paths are refused");
    const hasExt = extensionOf(specifier) !== "";
    const withRb = (s: string): string[] => hasExt ? [s] : [`${s}.rb`, s];
    const tiers: string[][] = [];
    const relative = opts.stmt?.requireRelative === true || specifier.startsWith("./") || specifier.startsWith("../");
    if (relative) {
      if (fromFile === null) return invalidRes(specifier, fromFile, "missing-importer", "require_relative needs an importing file");
      const joined = joinPosix(dirnamePosix(fromFile), specifier);
      if (joined === null) return invalidRes(specifier, fromFile, "outside-workspace", "require_relative escapes the workspace root");
      tiers.push(withRb(joined));
    } else {
      if (fromFile !== null) tiers.push(withRb((joinPosix(dirnamePosix(fromFile), specifier) ?? specifier)));
      tiers.push(withRb(specifier), withRb(`lib/${specifier}`), withRb(`src/${specifier}`), withRb(`app/${specifier}`));
    }
    for (const tier of tiers) {
      const hit = firstExisting(tier);
      if (hit.status === "resolved") return resolvedRes(specifier, fromFile, hit.targetFile as string, "package", hit.candidates);
    }
    const suffix = suffixFiles(hasExt ? specifier : `${specifier}.rb`);
    const rbSuffix = suffixFiles(specifier).filter((p) => extensionOf(p) === ".rb");
    const all = [...new Set([...suffix, ...rbSuffix])].sort();
    if (all.length === 1) return resolvedRes(specifier, fromFile, all[0] as string, "package", all);
    if (all.length > 1) return ambiguousRes(specifier, fromFile, all, "package");
    if (!relative && !specifier.includes("/")) {
      return externalRes(specifier, fromFile, "external-library", `ruby library "${specifier}" (stdlib/gem) is outside the supplied snapshot`);
    }
    return unresolvedRes(specifier, fromFile, "missing-file", [`no ruby file matches require "${specifier}" in the snapshot`], "package");
  }

  function resolveLua(fromFile: string | null, specifier: string): ModuleResolution {
    if (specifier.includes(";")) {
      return unresolvedRes(specifier, fromFile, "dynamic-specifier-unsupported", ["lua package.path patterns with ';' are not resolved"], "package");
    }
    let converted = specifier;
    if (!converted.includes("/")) converted = converted.replace(/\./g, "/");
    converted = converted.replace(/^\.\//, "");
    const stems = [converted.endsWith(".lua") ? converted : `${converted}.lua`, `${converted}/init.lua`];
    const tiers: string[][] = [];
    if (fromFile !== null) {
      const dir = dirnamePosix(fromFile);
      tiers.push(stems.map((s) => (dir === "" ? s : `${dir}/${s}`)));
    }
    tiers.push(stems);
    for (const tier of tiers) {
      const hit = firstExisting(tier);
      if (hit.status === "resolved") return resolvedRes(specifier, fromFile, hit.targetFile as string, "package", hit.candidates);
    }
    const suffix = suffixFiles(stems[0] as string);
    const initSuffix = suffixFiles(stems[1] as string);
    const all = [...new Set([...suffix, ...initSuffix])].sort();
    if (all.length === 1) return resolvedRes(specifier, fromFile, all[0] as string, "package", all);
    if (all.length > 1) return ambiguousRes(specifier, fromFile, all, "package");
    return unresolvedRes(specifier, fromFile, "module-not-found", [`no lua module file matches require "${specifier}" in the snapshot`], "package");
  }

  function resolveLuau(fromFile: string | null, specifier: string): ModuleResolution {
    const stemsFor = (base: string): string[] => [base.endsWith(".luau") ? base : `${base}.luau`, `${base}/init.luau`];
    const probeTier = (tier: readonly string[]): ModuleResolution | null => {
      const hit = firstExisting(tier);
      return hit.status === "resolved" && hit.targetFile !== undefined ? resolvedRes(specifier, fromFile, hit.targetFile, "package", hit.candidates) : null;
    };
    const uniqueSuffix = (converted: string): ModuleResolution | null => {
      const stems = stemsFor(converted);
      const all = [...new Set([...suffixFiles(stems[0] as string), ...suffixFiles(stems[1] as string)])].sort();
      if (all.length === 1) return resolvedRes(specifier, fromFile, all[0] as string, "package", all);
      if (all.length > 1) return ambiguousRes(specifier, fromFile, all, "package");
      return null;
    };
    // `@Alias/...` (.luaurc aliases) and `@self/...` (importer directory).
    if (specifier.startsWith("@")) {
      const m = /^@([^/]+)(?:\/(.*))?$/.exec(specifier);
      const alias = m?.[1] ?? "";
      const rest = m?.[2] ?? "";
      let prefix: string | null = null;
      if (alias === "self") prefix = fromFile !== null ? dirnamePosix(fromFile) : null;
      else if (luauAliases.has(alias)) prefix = luauAliases.get(alias) as string;
      if (prefix === null) {
        return unresolvedRes(specifier, fromFile, "missing-file", [`luau alias "@${alias}" is not defined by any .luaurc in the snapshot`], "package");
      }
      const base = rest === "" ? prefix : prefix === "" ? rest : `${prefix}/${rest}`;
      const hit = probeTier(stemsFor(base));
      if (hit !== null) return hit;
      return unresolvedRes(specifier, fromFile, "missing-file", [`luau alias "@${alias}" maps to "${prefix}" but no module file matches "${specifier}"`], "package");
    }
    // Static instance-path requires: `script.Parent.Module`, `game.Services.X`.
    const chain = /^(script|game|workspace)((?:\.[A-Za-z_][A-Za-z0-9_]*)+)$/.exec(specifier);
    if (chain !== null) {
      const head = chain[1] as string;
      const segs = (chain[2] as string).slice(1).split(".");
      if (head === "script") {
        let ups = 0;
        while (segs[ups] === "Parent") ups += 1;
        const rest = segs.slice(ups).join("/");
        if (fromFile !== null && rest !== "") {
          const base = joinPosix(dirnamePosix(fromFile), `${"../".repeat(ups)}${rest}`);
          if (base !== null) {
            const hit = probeTier(stemsFor(base));
            if (hit !== null) return hit;
          }
        }
        const suffix = rest === "" ? null : uniqueSuffix(rest);
        if (suffix !== null) return suffix;
        return unresolvedRes(specifier, fromFile, "missing-file", [`no luau file in the snapshot matches instance path "${specifier}"`], "package");
      }
      const rest = segs.join("/");
      const hit = probeTier(stemsFor(rest));
      if (hit !== null) return hit;
      const suffix = uniqueSuffix(rest);
      if (suffix !== null) return suffix;
      return unresolvedRes(specifier, fromFile, "missing-file", [`no luau file in the snapshot matches instance path "${specifier}"`], "package");
    }
    // Relative string requires: `require("./module")`, `require("../shared/util")`.
    if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..") {
      if (fromFile === null) return invalidRes(specifier, fromFile, "missing-importer", "relative luau requires need an importing file");
      const joined = joinPosix(dirnamePosix(fromFile), specifier);
      if (joined === null || joined === "") return invalidRes(specifier, fromFile, "outside-workspace", "relative luau require escapes the workspace root");
      const hit = probeTier(stemsFor(joined));
      if (hit !== null) return { ...hit, via: "relative" };
      return unresolvedRes(specifier, fromFile, "missing-file", [`no luau file in the snapshot matches "${joined}"`], "relative");
    }
    // Dotted module paths (`require("src.Helper")`) and plain paths/names:
    // importer-relative, then workspace-root, then a unique suffix — never guessed.
    const converted = specifier.includes("/") || specifier.endsWith(".luau") ? specifier : specifier.replace(/\./g, "/");
    const tiers: string[][] = [];
    if (fromFile !== null) {
      const dir = dirnamePosix(fromFile);
      tiers.push(stemsFor(dir === "" ? converted : `${dir}/${converted}`));
    }
    tiers.push(stemsFor(converted));
    for (const tier of tiers) {
      const hit = probeTier(tier);
      if (hit !== null) return hit;
    }
    const suffix = uniqueSuffix(converted);
    if (suffix !== null) return suffix;
    if (!specifier.includes("/") && !specifier.includes(".")) {
      return externalRes(specifier, fromFile, "external-module", `luau bare require "${specifier}" has no matching module file in the supplied snapshot`);
    }
    return unresolvedRes(specifier, fromFile, "missing-file", [`no luau file in the snapshot matches require "${specifier}"`], "package");
  }

  function resolveBash(fromFile: string | null, specifier: string): ModuleResolution {
    if (/[$`]/.test(specifier)) {
      return unresolvedRes(specifier, fromFile, "dynamic-source", ["dynamic bash source paths (variables/substitution) are not resolved"], "relative");
    }
    if (specifier.startsWith("/")) return invalidRes(specifier, fromFile, "absolute-specifier", "absolute bash source paths are refused");
    const bases: string[] = [];
    if (fromFile !== null) {
      const joined = joinPosix(dirnamePosix(fromFile), specifier);
      if (joined === null) return invalidRes(specifier, fromFile, "outside-workspace", "bash source path escapes the workspace root");
      bases.push(joined);
    }
    bases.push(specifier);
    for (const base of bases) {
      const hit = probeWithExts(base, extensionOf(base) === "" ? [".sh", ".bash"] : []);
      if (hit.status === "resolved") return resolvedRes(specifier, fromFile, hit.targetFile as string, "relative", hit.candidates);
    }
    const suffix = suffixFiles(specifier);
    if (suffix.length === 1) return resolvedRes(specifier, fromFile, suffix[0] as string, "relative", suffix);
    if (suffix.length > 1) return ambiguousRes(specifier, fromFile, suffix, "relative");
    return unresolvedRes(specifier, fromFile, "missing-file", [`no script in the snapshot matches source "${specifier}"`], "relative");
  }

  function resolvePhpNamespace(fromFile: string | null, specifierRaw: string): ModuleResolution {
    const absolute = specifierRaw.startsWith("\\");
    const specifier = specifierRaw.replace(/^\\+/, "");
    if (specifier === "") return invalidRes(specifierRaw, fromFile, "empty-specifier", "empty php namespace specifier");
    const segs = specifier.split("\\");
    if (segs.some((s) => !isIdentSegment(s))) {
      return invalidRes(specifierRaw, fromFile, "unsupported-specifier", `php namespace specifier "${specifierRaw}" is not a namespaced identifier path`);
    }
    const currentNs = fromFile !== null ? graphs.get(fromFile)?.packageName ?? null : null;
    const candidates: string[] = [];
    if (!absolute && segs.length === 1) {
      // Single segment: import alias first (handled by binding traces), then
      // current-namespace relative, then a unique simple-name declaration.
      if (fromFile !== null) {
        const entry = (graphs.get(fromFile)?.importBindingsByLocal.get(specifier) ??
          [...(graphs.get(fromFile)?.importBindingsByLocal.entries() ?? [])].find(([k]) => k.toLowerCase() === specifier.toLowerCase())?.[1])?.[0];
        if (entry !== undefined) candidates.push(entry.stmt.specifier ?? specifier);
      }
      if (currentNs !== null && currentNs !== "") candidates.push(`${currentNs}\\${specifier}`);
      candidates.push(specifier);
    } else if (!absolute && segs.length > 1 && currentNs !== null && currentNs !== "") {
      candidates.push(`${currentNs}\\${specifier}`, specifier);
    } else {
      candidates.push(specifier);
    }
    const files = new Set<string>();
    for (const fqn of [...new Set(candidates)]) {
      for (const rec of phpDeclsForFqn(fqn)) files.add(rec.file);
    }
    const sorted = [...files].sort();
    if (sorted.length === 1) return resolvedRes(specifierRaw, fromFile, sorted[0] as string, "package", sorted);
    if (sorted.length > 1) return ambiguousRes(specifierRaw, fromFile, sorted, "package");
    // Namespace (not a type) directly: files declaring that namespace.
    const nsFiles = [...(phpFilesByNamespace.get(specifier) ?? [])].sort();
    if (nsFiles.length > 0) return resolvedRes(specifierRaw, fromFile, nsFiles[0] as string, "package", nsFiles);
    return externalRes(specifierRaw, fromFile, "external-namespace", `php namespace "${specifier}" is outside the supplied snapshot (vendor/stdlib) or undeclared`);
  }

  function resolvePhpInclude(fromFile: string | null, specifier: string): ModuleResolution {
    if (/[$`{\\]/.test(specifier) && !specifier.startsWith("./") && !specifier.startsWith("../")) {
      // Backslash path separators are tolerated below via normalization; `$`/backtick/`{` mean a dynamic expression leaked through.
      if (/[$`]/.test(specifier)) {
        return unresolvedRes(specifier, fromFile, "dynamic-specifier", ["php include/require with a dynamic (variable/interpolated) path is not resolved"], "relative");
      }
    }
    if (specifier.startsWith("/")) return invalidRes(specifier, fromFile, "absolute-specifier", "php absolute include paths are outside the workspace snapshot");
    const posixSpec = specifier.replace(/\\/g, "/");
    const anchored = posixSpec.startsWith("./") || posixSpec.startsWith("../");
    const bases: string[] = [];
    if (fromFile !== null) {
      const joined = joinPosix(dirnamePosix(fromFile), posixSpec);
      if (joined === null) return invalidRes(specifier, fromFile, "outside-workspace", "php include path escapes the workspace root");
      bases.push(joined);
    } else {
      bases.push(posixSpec.replace(/^\.\//, ""));
    }
    for (const base of bases) {
      // Anchored (`./`,`../`, incl. `__DIR__`-derived) paths load exactly as written.
      const probes = anchored || base.endsWith(".php") ? [base] : [base, `${base}.php`];
      const hit = firstExisting(probes);
      if (hit.status === "resolved") return resolvedRes(specifier, fromFile, hit.targetFile as string, "relative", hit.candidates);
    }
    return unresolvedRes(specifier, fromFile, "missing-file", [`no php file in the snapshot matches include "${specifier}" relative to the includer (include_path is not modeled)`], "relative");
  }

  function resolvePhp(fromFile: string | null, specifier: string, opts: ResolveOpts): ModuleResolution {
    const stmtKind = opts.stmt?.kind;
    if (stmtKind === "require" || stmtKind === "include") return resolvePhpInclude(fromFile, specifier);
    if (specifier.includes("/") || extensionOf(specifier) === ".php") return resolvePhpInclude(fromFile, specifier);
    return resolvePhpNamespace(fromFile, specifier);
  }

  const SFC_EXTS = [".vue", ".svelte", ".astro", ".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".cjs", ".json", ".ets", ".arkts"] as const;
  function probeSfcBase(base: string): ModuleHit {
    const candidates: string[] = [base];
    const ext = extensionOf(base);
    if (ext === "") {
      for (const e of SFC_EXTS) candidates.push(`${base}${e}`);
      for (const e of SFC_EXTS) candidates.push(`${base}/index${e}`);
    } else if (ext === ".js") {
      candidates.push(base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx"));
    } else if (ext === ".mjs") {
      candidates.push(base.replace(/\.mjs$/, ".mts"));
    }
    return firstExisting([...new Set(candidates)]);
  }
  function resolveSfc(fromFile: string | null, specifier: string): ModuleResolution {
    let base: string | null = null;
    let via: ModuleResolution["via"] = "relative";
    if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..") {
      if (fromFile === null) return invalidRes(specifier, fromFile, "missing-importer", "relative SFC imports need an importing file");
      base = joinPosix(dirnamePosix(fromFile), specifier);
    } else if (specifier.startsWith("@/")) {
      base = joinPosix("src", specifier.slice(2)); via = "package";
    } else if (specifier.startsWith("~/")) {
      base = joinPosix("src", specifier.slice(2)); via = "package";
    } else if (specifier.startsWith("$lib/")) {
      base = joinPosix("src/lib", specifier.slice(5)); via = "package";
    } else if (specifier.startsWith("/")) {
      base = specifier.slice(1); via = "package";
    }
    if (base === null) {
      return externalRes(specifier, fromFile, "external-module", `bare SFC specifier "${specifier}" is outside the supplied snapshot (no node_modules lookup)`);
    }
    if (base === "") return invalidRes(specifier, fromFile, "empty-specifier", "empty SFC specifier");
    const hit = probeSfcBase(base);
    return fromModuleHit(specifier, fromFile, hit, via, "module-not-found", `no SFC/TS/JS file in the snapshot matches "${specifier}"`);
  }
  function resolveCustomFile(fromFile: string | null, specifier: string): ModuleResolution {
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      if (fromFile === null) return invalidRes(specifier, fromFile, "missing-importer", "relative template/XML includes need an importing file");
      const joined = joinPosix(dirnamePosix(fromFile), specifier);
      if (joined === null) return invalidRes(specifier, fromFile, "outside-workspace", "include path escapes the workspace root");
      const hit = probeWithExts(joined, [".liquid", ".twig", ".html", ".xml", ".properties"]);
      return fromModuleHit(specifier, fromFile, hit, "relative", "missing-file", `no file in the snapshot matches include "${specifier}"`);
    }
    const hit = probeWithExts(specifier.replace(/^\//, ""), [".liquid", ".twig", ".html", ".xml", ".properties"]);
    if (hit.status === "resolved") return resolvedRes(specifier, fromFile, hit.targetFile as string, "package", hit.candidates);
    if (hit.status === "ambiguous") return ambiguousRes(specifier, fromFile, hit.candidates, "package");
    if (specifier.includes("/") || extensionOf(specifier) !== "") {
      return unresolvedRes(specifier, fromFile, "missing-file", [`no file in the snapshot matches include "${specifier}"`], "package");
    }
    // Bare names (mybatis refid fragments, liquid partials): same-file or
    // suffix match only; never guessed across the workspace.
    const sameDir = fromFile !== null ? suffixFiles(`${dirnamePosix(fromFile)}/${specifier}`) : [];
    if (sameDir.length > 0) return resolvedRes(specifier, fromFile, sameDir[0] as string, "package", sameDir);
    return unresolvedRes(specifier, fromFile, "fragment-unresolved", [`bare include/fragment "${specifier}" has no same-directory file in the snapshot`], "package");
  }

  function resolveLexical(fromFile: string | null, specifier: string, lang: string): ModuleResolution {
    // WASM-language module resolution (partial): relative-to-importer probing
    // with the importer's own extension, then a unique workspace suffix match.
    // Bare specifiers are external — never guessed into the snapshot. (Name
    // kept from the former lexical tier; facts are now real WASM ASTs.)
    const ownExt = fromFile !== null ? extensionOf(fromFile) : "";
    const altExts: Record<string, readonly string[]> = {
      kotlin: [".kt", ".kts"], pascal: [".pas", ".dpr", ".dpk", ".lpr"], scala: [".scala", ".sc"],
      objc: [".m", ".mm", ".h"], cfml: [".cfc", ".cfm", ".cfs"], cobol: [".cbl", ".cob", ".cobol", ".cpy"],
      erlang: [".erl", ".hrl"], terraform: [".tf", ".tfvars", ".tofu"], dart: [".dart"], swift: [".swift"],
      luau: [".luau"], r: [".r", ".R"], solidity: [".sol"], nix: [".nix"], cfscript: [".cfs"],
      cfquery: [".cfquery"], vbnet: [".vb"],
    };
    const exts = [...new Set([ownExt, ...(altExts[lang] ?? [])].filter((e) => e !== ""))];
    if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..") {
      if (fromFile === null) return invalidRes(specifier, fromFile, "missing-importer", "relative specifiers need an importing file (WASM-language resolution)");
      const joined = joinPosix(dirnamePosix(fromFile), specifier === "." ? "." : specifier);
      if (joined === null) return invalidRes(specifier, fromFile, "outside-workspace", "relative specifier escapes the workspace root");
      const hit = probeWithExts(joined, exts);
      return fromModuleHit(specifier, fromFile, hit, "relative", "missing-file", `no ${lang} file in the snapshot matches "${joined}" (partial)`);
    }
    const exact = probeWithExts(specifier.replace(/^\//, ""), exts);
    if (exact.status === "resolved") return resolvedRes(specifier, fromFile, exact.targetFile as string, "package", exact.candidates);
    if (exact.status === "ambiguous") return ambiguousRes(specifier, fromFile, exact.candidates, "package");
    const suffix = suffixFiles(specifier).filter((f) => exts.includes(extensionOf(f)) || extensionOf(f) === "");
    if (suffix.length === 1) return resolvedRes(specifier, fromFile, suffix[0] as string, "package", suffix);
    // Pascal `uses` names are unit names matched case-insensitively against
    // file stems (Delphi/Lazarus unit search is case-insensitive); a unique
    // stem match resolves, ambiguity stays ambiguous.
    if (lang === "pascal" && !specifier.includes("/") && extensionOf(specifier) === "") {
      const ci = sortedKept.filter((f) => exts.includes(extensionOf(f)) && stemOf(f).toLowerCase() === specifier.toLowerCase());
      if (ci.length === 1) return resolvedRes(specifier, fromFile, ci[0] as string, "package", ci);
      if (ci.length > 1) return ambiguousRes(specifier, fromFile, ci, "package");
    }
    if (suffix.length > 1) return ambiguousRes(specifier, fromFile, suffix, "package");
    if (!specifier.includes("/") && extensionOf(specifier) === "") {
      return externalRes(specifier, fromFile, "external-module", `${lang} bare specifier "${specifier}" is outside the supplied snapshot (resolution is file/name-based within the snapshot only)`);
    }
    return unresolvedRes(specifier, fromFile, "missing-file", [`no ${lang} file in the snapshot matches "${specifier}" (partial)`], "package");
  }

  function resolveGeneric(fromFile: string | null, specifier: string): ModuleResolution {
    if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === ".") {
      if (fromFile === null) return invalidRes(specifier, fromFile, "missing-importer", "relative specifiers need an importing file");
      const joined = joinPosix(dirnamePosix(fromFile), specifier === "." ? "." : specifier);
      if (joined === null) return invalidRes(specifier, fromFile, "outside-workspace", "relative specifier escapes the workspace root");
      const hit = probeWithExts(joined, [".py", ".rb", ".lua", ".sh", ".bash", ".rs", ".go", ".java", ".cs", ".c", ".h", ".cpp", ".hpp", ".json", ".yaml", ".yml"]);
      return fromModuleHit(specifier, fromFile, hit, "relative", "missing-file", `no file in the snapshot matches "${joined}"`);
    }
    const all = suffixFiles(specifier);
    if (all.length === 1) return resolvedRes(specifier, fromFile, all[0] as string, "package", all);
    if (all.length > 1) return ambiguousRes(specifier, fromFile, all, "package");
    return unresolvedRes(specifier, fromFile, "module-not-found", [`no file in the snapshot matches "${specifier}"`], "package");
  }

  const moduleResolutionCache = new Map<string, ModuleResolution>();
  function resolveModuleInternal(fromFile: string | null, specifier: string, opts: ResolveOpts = {}): ModuleResolution {
    const cacheKey = `${fromFile ?? ""}\u0000${specifier}\u0000${opts.quoted === true ? "q" : opts.quoted === false ? "s" : ""}\u0000${opts.macroInclude === true ? "m" : ""}`;
    const hitCache = moduleResolutionCache.get(cacheKey);
    if (hitCache !== undefined) return hitCache;
    const computed = resolveModuleUncached(fromFile, specifier, opts);
    moduleResolutionCache.set(cacheKey, computed);
    return computed;
  }

  function resolveModuleUncached(fromFileRaw: string | null, specifier: string, opts: ResolveOpts): ModuleResolution {
    const fromFile = fromFileRaw !== null && normalizeWorkspacePath(fromFileRaw) !== null ? (normalizeWorkspacePath(fromFileRaw) as string) : fromFileRaw;
    if (fromFileRaw !== null && fromFileRaw !== fromFile) {
      return invalidRes(specifier, fromFileRaw, "invalid-importer", `importing file "${fromFileRaw}" is not a valid workspace-relative path`);
    }
    const invalid = commonInvalid(specifier);
    // PHP namespace specifiers legitimately contain `\`; let the php handler
    // (or the namespace-shaped inference below) judge them instead.
    const namespaceShaped = /^\\?[A-Za-z_][A-Za-z0-9_]*(\\[A-Za-z_][A-Za-z0-9_]*)+$/.test(specifier);
    if (invalid && !namespaceShaped) return invalidRes(specifier, fromFile, invalid.reason, invalid.limit);
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(specifier) || specifier.startsWith("//")) {
      return externalRes(specifier, fromFile, "external-specifier", "URL specifiers are outside the supplied snapshot and are not fetched");
    }
    const lang = opts.stmt ? (graphs.get(fromFile ?? "")?.lang ?? null) : fromFile !== null ? (graphs.get(fromFile)?.lang ?? null) : null;
    switch (lang) {
      case "python": return resolvePython(fromFile, specifier);
      case "rust": return resolveRust(fromFile, specifier);
      case "go": return resolveGo(fromFile, specifier);
      case "java": return resolveJava(fromFile, specifier);
      case "c": case "cpp": return resolveCc(fromFile, specifier, opts);
      case "csharp": return resolveCSharp(fromFile, specifier);
      case "ruby": return resolveRuby(fromFile, specifier, opts);
      case "lua": return resolveLua(fromFile, specifier);
      case "luau": return resolveLuau(fromFile, specifier);
      case "bash": return resolveBash(fromFile, specifier);
      case "php": return resolvePhp(fromFile, specifier, opts);
      case "vue": case "svelte": case "astro": case "arkts": case "razor": return resolveSfc(fromFile, specifier);
      case "xml": case "properties": case "liquid": case "twig": return resolveCustomFile(fromFile, specifier);
      default:
        if (lang !== null && MULTILANG_WASM_GRAMMARS.has(lang)) return resolveLexical(fromFile, specifier, lang);
        break;
    }
    // No importer language: infer from the specifier shape.
    if (specifier.includes("::")) return resolveRust(fromFile, specifier);
    if (specifier.includes("\\")) return resolvePhpNamespace(fromFile, specifier);
    if (extensionOf(specifier) === ".php") return resolvePhpInclude(fromFile, specifier);
    for (const mod of goModules) {
      if (specifier === mod.modulePath || specifier.startsWith(`${mod.modulePath}/`)) return resolveGo(fromFile, specifier);
    }
    const ext = extensionOf(specifier);
    if ([".h", ".hpp", ".hh", ".hxx"].includes(ext)) return resolveCc(fromFile, specifier, opts);
    if (["vue", "svelte", "astro"].includes(ext.slice(1))) return resolveSfc(fromFile, specifier);
    if (["xml", "liquid", "twig", "properties"].includes(ext.slice(1))) return resolveCustomFile(fromFile, specifier);
    if (ext === ".rb") return resolveRuby(fromFile, specifier, opts);
    if (ext === ".lua") return resolveLua(fromFile, specifier);
    if (ext === ".sh" || ext === ".bash") return resolveBash(fromFile, specifier);
    if (specifier.includes("/")) {
      const goAttempt = resolveGo(fromFile, specifier);
      if (goAttempt.status === "resolved" || goAttempt.status === "ambiguous") return goAttempt;
      const generic = resolveGeneric(fromFile, specifier);
      if (generic.status === "resolved" || generic.status === "ambiguous") return generic;
      return goAttempt;
    }
    if (specifier.includes(".")) {
      const attempts = [resolvePython(fromFile, specifier), resolveJava(fromFile, specifier), resolveCSharp(fromFile, specifier), resolveGo(fromFile, specifier)];
      for (const attempt of attempts) if (attempt.status === "resolved") return attempt;
      for (const attempt of attempts) if (attempt.status === "ambiguous") return attempt;
      return attempts[0] as ModuleResolution;
    }
    return resolveGeneric(fromFile, specifier);
  }

  function stmtResolution(file: string, stmt: NormStmt): ModuleResolution {
    if (stmt.specifier === null) {
      return unresolvedRes("", file, "dynamic-specifier", ["import-like statement has no literal specifier in the supplied facts (dynamic argument)"], "package");
    }
    return resolveModuleInternal(file, stmt.specifier, { quoted: stmt.quoted, macroInclude: stmt.macroInclude, stmt });
  }

  // ---- exports ----
  function declExportPriority(decl: MultilangDeclaration): number {
    if (TYPE_KINDS.has(decl.kind)) return 0;
    if (CALLABLE_KINDS.has(decl.kind)) return 1;
    return 2;
  }

  function buildExportsFor(g: FileGraphML): void {
    const candidates: { rec: ExportRec; offset: number; priority: number }[] = [];
    const push = (rec: ExportRec, offset: number, priority: number): void => {
      candidates.push({ rec, offset, priority });
    };
    const lang = g.lang;
    const isTypeDeclSameFile = (name: string): boolean =>
      g.decls.some((r) => r.decl.name === name && TYPE_KINDS.has(r.decl.kind));

    if (lang === "json" || lang === "yaml") {
      for (const key of g.facts.topLevelKeys) {
        push({
          exportedName: key.name, sourceName: key.name, localName: key.name,
          isReExport: false, isTypeOnly: false,
          decl: { decl: { name: key.name, kind: "variable", exported: true, visibility: null, enclosingName: null, signature: key.text, text: key.text, range: key.range }, file: g.path },
        }, key.range.startUtf16, 2);
      }
    } else if (lang === "python") {
      for (const rec of g.decls) {
        const d = rec.decl;
        if (d.name === null || d.name.startsWith("_") || d.enclosingName !== null) continue;
        if (d.kind === "namespace" || d.kind === "module") continue;
        push({ exportedName: d.name, sourceName: d.name, localName: d.name, decl: rec, stmt: g.stmts.find((s) => s.range.startUtf16 === d.range.startUtf16), isReExport: false, isTypeOnly: false },
          d.range.startUtf16, declExportPriority(d));
      }
      if (basenamePosix(g.path) === "__init__.py") {
        for (const stmt of g.stmts) {
          if (stmt.kind !== "import") continue;
          for (const b of stmt.bindings) {
            const exportedName = b.localName;
            if (exportedName === null || exportedName.startsWith("_")) continue;
            push({ exportedName, sourceName: b.sourceName, localName: b.localName, stmt, binding: b, isReExport: true, isTypeOnly: b.isTypeOnly },
              stmt.range.startUtf16, 3);
          }
        }
      }
    } else if (lang === "rust") {
      for (const rec of g.decls) {
        const d = rec.decl;
        if (d.name === null || !d.exported) continue;
        if (d.kind === "field" || d.kind === "variable" || d.kind === "namespace") continue;
        push({ exportedName: d.name, sourceName: d.name, localName: d.name, decl: rec, isReExport: false, isTypeOnly: false }, d.range.startUtf16, declExportPriority(d));
      }
      for (const stmt of g.stmts) {
        if (stmt.kind !== "use" || !stmt.isReExport) continue;
        for (const b of stmt.bindings) {
          const exportedName = b.exportedName ?? b.localName;
          if (exportedName === null) continue;
          push({ exportedName, sourceName: b.sourceName, localName: b.localName, stmt, binding: b, isReExport: true, isTypeOnly: false }, stmt.range.startUtf16, 3);
        }
      }
    } else if (lang === "go") {
      const group = goPackageGroupOf(g);
      for (const peerPath of group) {
        // *_test.go files are a separate compilation of the package; their
        // declarations do not become exports of the non-test package files.
        if (peerPath !== g.path && peerPath.endsWith("_test.go")) continue;
        const peer = graphs.get(peerPath) as FileGraphML;
        for (const rec of peer.decls) {
          const d = rec.decl;
          if (d.name === null || !d.exported || d.kind === "namespace" || d.kind === "module") continue;
          push({ exportedName: d.name, sourceName: d.name, localName: d.name, decl: rec, isReExport: false, isTypeOnly: false }, d.range.startUtf16 + peerPath.length, declExportPriority(d));
        }
      }
    } else if (lang === "c" || lang === "cpp") {
      for (const rec of g.decls) {
        const d = rec.decl;
        if (d.name === null) continue;
        if (!(CALLABLE_KINDS.has(d.kind) || TYPE_KINDS.has(d.kind) || d.kind === "const" || (d.kind === "field" && d.exported))) continue;
        if (d.visibility === "private") continue;
        const text = d.text.trim();
        if (/^static\b/.test(text)) continue;
        push({ exportedName: d.name, sourceName: d.name, localName: d.name, decl: rec, isReExport: false, isTypeOnly: false }, d.range.startUtf16, declExportPriority(d));
      }
    } else if (lang === "lua") {
      for (const rec of g.decls) {
        const d = rec.decl;
        if (d.name === null || d.kind !== "function") continue;
        const isLocal = /^local\s+function\b/.test(d.text.trim());
        if (d.name.includes(".")) {
          push({ exportedName: d.name, sourceName: d.name, localName: d.name, decl: rec, isReExport: false, isTypeOnly: false }, d.range.startUtf16, 1);
          const last = d.name.split(".").pop() as string;
          push({ exportedName: last, sourceName: d.name, localName: last, decl: rec, isReExport: false, isTypeOnly: false }, d.range.startUtf16, 1);
        } else if (!isLocal) {
          push({ exportedName: d.name, sourceName: d.name, localName: d.name, decl: rec, isReExport: false, isTypeOnly: false }, d.range.startUtf16, 1);
        }
      }
    } else if (lang === "bash") {
      for (const rec of g.decls) {
        const d = rec.decl;
        if (d.name === null) continue;
        if (d.kind === "function" || (d.kind === "variable" && d.exported)) {
          push({ exportedName: d.name, sourceName: d.name, localName: d.name, decl: rec, isReExport: false, isTypeOnly: false }, d.range.startUtf16, declExportPriority(d));
        }
      }
    } else if (lang === "ruby") {
      for (const rec of g.decls) {
        const d = rec.decl;
        if (d.name === null) continue;
        if (d.kind === "class" || d.kind === "module" || d.kind === "const" || d.kind === "method" || d.kind === "function") {
          push({ exportedName: d.name, sourceName: d.name, localName: d.name, decl: rec, isReExport: false, isTypeOnly: false }, d.range.startUtf16, declExportPriority(d));
        }
      }
    } else if (lang === "php") {
      for (const rec of g.decls) {
        const d = rec.decl;
        if (d.name === null || d.kind === "namespace" || d.kind === "module") continue;
        const topLevel = d.enclosingName === null || g.namespaces.has(d.enclosingName);
        const include = topLevel
          ? (TYPE_KINDS.has(d.kind) || d.kind === "function" || d.kind === "const")
          : ((d.kind === "method" || d.kind === "constructor") && d.exported);
        if (!include) continue;
        push({ exportedName: d.name, sourceName: d.name, localName: d.name, decl: rec, isReExport: false, isTypeOnly: false }, d.range.startUtf16, declExportPriority(d));
      }
    } else if (lang === "vue" || lang === "svelte" || lang === "astro" || lang === "arkts" || lang === "razor" || (lang !== null && MULTILANG_WASM_GRAMMARS.has(lang))) {
      for (const rec of g.decls) {
        const d = rec.decl;
        if (d.name === null || !d.exported) continue;
        if (d.kind === "namespace" || d.kind === "module") continue;
        push({ exportedName: d.name, sourceName: d.name, localName: d.name, decl: rec, stmt: g.stmts.find((s) => s.range.startUtf16 === d.range.startUtf16), isReExport: false, isTypeOnly: false }, d.range.startUtf16, declExportPriority(d));
        // The file-level component declaration is the default export.
        if (d.signature.startsWith("<") && d.signature.endsWith("component>")) {
          push({ exportedName: "default", sourceName: "default", localName: d.name, decl: rec, isReExport: false, isTypeOnly: false }, d.range.startUtf16, declExportPriority(d));
        }
      }
    } else {
      // Java / C# and any other language with an explicit exported flag.
      for (const rec of g.decls) {
        const d = rec.decl;
        if (d.name === null || !d.exported) continue;
        if (d.kind === "constructor" && isTypeDeclSameFile(d.name)) continue;
        if (d.kind === "namespace" || d.kind === "module") continue;
        push({ exportedName: d.name, sourceName: d.name, localName: d.name, decl: rec, isReExport: false, isTypeOnly: false }, d.range.startUtf16, declExportPriority(d));
      }
    }

    candidates.sort((a, b) => a.offset - b.offset || a.priority - b.priority);
    for (const cand of candidates) {
      const name = cand.rec.exportedName;
      const existing = g.exportsByName.get(name);
      if (existing === undefined) {
        g.exportsByName.set(name, [cand.rec]);
        continue;
      }
      const first = existing[0] as ExportRec;
      // A type declaration supersedes a same-named constructor record.
      if (first.decl && cand.rec.decl && first.decl.decl.kind === "constructor" && TYPE_KINDS.has(cand.rec.decl.decl.kind)) {
        existing[0] = cand.rec;
        continue;
      }
      if (cand.rec.decl?.decl.kind === "constructor" && first.decl && TYPE_KINDS.has(first.decl.decl.kind)) continue;
      existing.push(cand.rec);
    }
  }

  function goPackageGroupOf(g: FileGraphML): string[] {
    const dir = dirnamePosix(g.path);
    const files = goFilesInDir(dir);
    if (g.packageName === null) return files;
    return files.filter((p) => {
      const peer = graphs.get(p);
      return peer !== undefined && (peer.packageName === g.packageName || peer.packageName === null);
    });
  }

  for (const g of graphs.values()) buildExportsFor(g);

  // ---- provenance steps ----
  function stepFrom(file: string, via: ProvenanceStep["via"], extra: Partial<ProvenanceStep> = {}): ProvenanceStep {
    return { file, via, isTypeOnly: false, ...extra };
  }
  function stmtStep(file: string, via: ProvenanceStep["via"], stmt: NormStmt, extra: Partial<ProvenanceStep> = {}): ProvenanceStep {
    return stepFrom(file, via, {
      statementText: stmt.text,
      statementRange: stmt.range,
      ...(stmt.specifier !== null ? { specifier: stmt.specifier } : {}),
      ...extra,
    });
  }
  function declStep(rec: DeclRec, extra: Partial<ProvenanceStep> = {}): ProvenanceStep {
    return stepFrom(rec.file, "declaration", {
      localName: rec.decl.name, sourceName: rec.decl.name,
      exportedName: rec.decl.name, statementText: rec.decl.text, statementRange: rec.decl.range,
      ...extra,
    });
  }
  function declTrace(rec: DeclRec, exportedName: string, extraSteps: ProvenanceStep[] = [], confidenceOverride?: ResolverConfidence): TraceInternal {
    return {
      status: "resolved",
      origin: {
        file: rec.file,
        name: rec.decl.name,
        exportedName,
        kind: rec.file === rec.file && (extensionOf(rec.file) === ".json" || extensionOf(rec.file) === ".yaml" || extensionOf(rec.file) === ".yml") ? "json" : "declaration",
      },
      declaration: declarationRefOf(rec),
      chain: [...extraSteps, declStep(rec, { exportedName })],
      limits: [],
      ...(confidenceOverride !== undefined ? { confidenceOverride } : {}),
    };
  }
  function unresolvedTrace(reason: string, limits: readonly string[], chain: ProvenanceStep[] = []): TraceInternal {
    return { status: "unresolved", reason, chain, limits };
  }

  function chooseDecl(recs: DeclRec[]): DeclRec[] {
    const nonCtor = recs.filter((r) => r.decl.kind !== "constructor");
    if (nonCtor.length > 0 && recs.some((r) => TYPE_KINDS.has(r.decl.kind))) return nonCtor;
    return recs;
  }

  // ---- cross-file structure helpers ----
  function transitiveVia(file: string, edgeKind: "include" | "require" | "source" | "import"): { file: string; viaStmt?: NormStmt }[] {
    const out: { file: string; viaStmt?: NormStmt }[] = [];
    const visited = new Set<string>([file]);
    const queue: string[] = [file];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      const g = graphs.get(current);
      if (g === undefined) continue;
      for (const stmt of g.stmts) {
        const wanted = edgeKind === "include" ? stmt.kind === "include"
          : stmt.kind === "require" || stmt.kind === "source" || stmt.kind === "import";
        if (!wanted) continue;
        const resolution = stmtResolution(current, stmt);
        if (resolution.status !== "resolved" || resolution.targetFile === undefined) continue;
        const targets = [...new Set([resolution.targetFile, ...(resolution.candidates ?? [])])];
        for (const target of targets) {
          if (graphOf(target) === undefined) continue;
          if (!visited.has(target)) {
            visited.add(target);
            out.push({ file: target, viaStmt: stmt });
            queue.push(target);
          }
        }
      }
    }
    return out;
  }
  function graphOf(path: string): FileGraphML | undefined {
    return graphs.get(path);
  }
  function declCandidatesInFiles(files: readonly string[], name: string, filter: (d: MultilangDeclaration) => boolean): DeclRec[] {
    const out: DeclRec[] = [];
    for (const file of files) {
      const g = graphs.get(file);
      if (g === undefined) continue;
      for (const rec of g.declsByName.get(name) ?? []) if (filter(rec.decl)) out.push(rec);
    }
    return out;
  }
  function uniqueDeclTrace(recs: DeclRec[], name: string, makeSteps: (rec: DeclRec) => ProvenanceStep[], confidenceOverride?: ResolverConfidence, ambiguousReason = "duplicate-declaration"): TraceInternal | null {
    const chosen = chooseDecl(recs);
    const distinctFiles = new Set(chosen.map((r) => `${r.file}#${r.decl.name}`));
    if (chosen.length === 0) return null;
    if (distinctFiles.size > 1 || chosen.length > 1) {
      return {
        status: "ambiguous", reason: ambiguousReason,
        chain: chosen.map((r) => declStep(r)),
        limits: [`"${name}" is declared ${chosen.length} times; refusing to guess`],
      };
    }
    const rec = chosen[0] as DeclRec;
    return declTrace(rec, name, makeSteps(rec), confidenceOverride);
  }

  // Visible-decl fallback shared by resolveBinding (mode "local") and
  // traceExport (mode "export"): declarations visible through package peers,
  // includes, requires, sources, using namespaces, or wildcard/glob imports.
  function visibleTrace(file: string, name: string, mode: "local" | "export", stack: ReadonlySet<string>, depth: number): TraceInternal | null {
    const g = graphs.get(file);
    if (g === undefined) return null;
    const lang = g.lang;
    const exportFilter = (d: MultilangDeclaration): boolean => mode === "local" ? true : isExportedDeclForTrace(d, lang);

    if (lang === "go") {
      const group = goPackageGroupOf(g);
      const own = declCandidatesInFiles(group, name, exportFilter);
      const ownTrace = uniqueDeclTrace(own, name, () => []);
      if (ownTrace !== null) return ownTrace;
      for (const stmt of g.stmts) {
        if (stmt.kind !== "import") continue;
        const resolution = stmtResolution(file, stmt);
        if (resolution.status !== "resolved" || resolution.targetFile === undefined) continue;
        // Unnamed import: the target package's declared name is the local
        // package binding (`bar.Exported()`), never guessed from the path.
        const isUnnamed = stmt.bindings.some((b) => b.category === "package" && b.localName === null);
        if (isUnnamed) {
          const pkgName = goPackageNameByDir.get(dirnamePosix(resolution.targetFile)) ?? null;
          if (pkgName !== null && pkgName === name) {
            return {
              status: "resolved",
              origin: { file: resolution.targetFile, name: pkgName, kind: "namespace" },
              chain: [stmtStep(file, "import", stmt, { targetFile: resolution.targetFile, sourceName: resolution.specifier, localName: name })],
              limits: [],
            };
          }
        }
        const isDot = stmt.bindings.some((b) => b.category === "wildcard");
        if (!isDot) continue;
        const inner = traceExportInternal(resolution.targetFile, name, stack, depth + 1);
        if (inner.status === "resolved") {
          return { ...inner, chain: [stmtStep(file, "import", stmt, { specifier: stmt.specifier ?? resolution.specifier, targetFile: resolution.targetFile, sourceName: name, localName: name }), ...inner.chain], confidenceOverride: "textual-candidate" };
        }
      }
      return null;
    }
    if (lang === "java") {
      if (g.packageName !== null) {
        const peers = [...(javaFilesByPackage.get(g.packageName) ?? [])].filter((p) => p !== file);
        const peerDecls = declCandidatesInFiles(peers, name, (d) => TYPE_KINDS.has(d.kind) ? exportFilter(d) : mode === "local" && TYPE_KINDS.has(d.kind));
        const peerTrace = uniqueDeclTrace(peerDecls.filter((r) => TYPE_KINDS.has(r.decl.kind)), name, (rec) => [stepFrom(file, "declaration", { sourceName: name, localName: name, targetFile: rec.file })]);
        if (peerTrace !== null) return peerTrace;
      }
      for (const stmt of g.stmts) {
        if (stmt.kind !== "import") continue;
        const resolution = stmtResolution(file, stmt);
        if (resolution.status !== "resolved" || resolution.targetFile === undefined) continue;
        const isWildcard = stmt.bindings.some((b) => b.category === "wildcard") || (stmt.specifier ?? "").endsWith(".*");
        if (!isWildcard) continue;
        const inner = traceExportInternal(resolution.targetFile, name, stack, depth + 1);
        if (inner.status !== "resolved") {
          // Wildcard packages resolve to one representative file; search peers.
          const pkg = (stmt.specifier ?? "").replace(/\.\*$/, "");
          const peers = [...(javaFilesByPackage.get(pkg) ?? [])];
          const peerDecls = declCandidatesInFiles(peers, name, exportFilter);
          const peerTrace = uniqueDeclTrace(peerDecls, name, (rec) => [stmtStep(file, "import", stmt, { targetFile: rec.file, sourceName: name, localName: name })], "textual-candidate");
          if (peerTrace !== null) return peerTrace;
          continue;
        }
        return { ...inner, chain: [stmtStep(file, "import", stmt, { targetFile: resolution.targetFile, sourceName: name, localName: name }), ...inner.chain], confidenceOverride: "textual-candidate" };
      }
      return null;
    }
    if (lang === "csharp") {
      const ownNamespaces = g.namespaces;
      const peerFiles = sortedKept.filter((p) => {
        if (p === file) return false;
        const peer = graphs.get(p);
        return peer?.lang === "csharp" && [...peer.namespaces].some((ns) => ownNamespaces.has(ns));
      });
      const peerDecls = declCandidatesInFiles(peerFiles, name, exportFilter);
      const peerTrace = uniqueDeclTrace(peerDecls, name, (rec) => [stepFrom(file, "declaration", { sourceName: name, localName: name, targetFile: rec.file })]);
      if (peerTrace !== null) return peerTrace;
      for (const stmt of g.stmts) {
        if (stmt.kind !== "use") continue;
        const resolution = stmtResolution(file, stmt);
        if (resolution.status !== "resolved") continue;
        const isStatic = stmt.bindings.some((b) => b.category === "static");
        const isPackage = stmt.bindings.some((b) => b.category === "package");
        if (!isStatic && !isPackage) continue;
        const targets = [...new Set([resolution.targetFile, ...(resolution.candidates ?? [])].filter((t): t is string => t !== undefined))];
        const decls = declCandidatesInFiles(targets, name, exportFilter);
        const trace = uniqueDeclTrace(decls, name, (rec) => [stmtStep(file, "import", stmt, { targetFile: rec.file, sourceName: name, localName: name })], isStatic ? "textual-candidate" : undefined);
        if (trace !== null) return trace;
      }
      return null;
    }
    if (lang === "c" || lang === "cpp") {
      const included = transitiveVia(file, "include");
      const files = included.map((e) => e.file);
      const decls = declCandidatesInFiles(files, name, exportFilter);
      return uniqueDeclTrace(decls, name, (rec) => {
        const via = included.find((e) => e.file === rec.file)?.viaStmt;
        return via ? [stmtStep(file, "include" as ProvenanceStep["via"], via, { targetFile: rec.file, sourceName: name, localName: name })] : [];
      });
    }
    if (lang === "ruby") {
      const required = transitiveVia(file, "require");
      for (const target of required) {
        const inner = traceExportInternal(target.file, name, stack, depth + 1);
        if (inner.status === "resolved") return { ...inner, chain: [stmtStep(file, "import", target.viaStmt as NormStmt, { targetFile: target.file, sourceName: name, localName: name }), ...inner.chain] };
      }
      return null;
    }
    if (lang === "lua" || lang === "bash") {
      const required = transitiveVia(file, "require");
      for (const target of required) {
        const inner = traceExportInternal(target.file, name, stack, depth + 1);
        if (inner.status === "resolved") return { ...inner, chain: [stmtStep(file, "import", target.viaStmt as NormStmt, { targetFile: target.file, sourceName: name, localName: name }), ...inner.chain] };
      }
      return null;
    }
    if (lang === "python") {
      for (const stmt of g.stmts) {
        if (!stmt.isFromImport || !stmt.bindings.some((b) => b.category === "wildcard")) continue;
        const resolution = stmtResolution(file, stmt);
        if (resolution.status !== "resolved" || resolution.targetFile === undefined) continue;
        const inner = traceExportInternal(resolution.targetFile, name, stack, depth + 1);
        if (inner.status === "resolved") {
          return { ...inner, chain: [stmtStep(file, "import", stmt, { targetFile: resolution.targetFile, sourceName: name, localName: name }), ...inner.chain], confidenceOverride: "textual-candidate" };
        }
      }
      return null;
    }
    if (lang === "php") {
      const peerFilter = (d: MultilangDeclaration): boolean =>
        (TYPE_KINDS.has(d.kind) || d.kind === "function" || d.kind === "const") && exportFilter(d);
      const peerDecls = declCandidatesInFiles(packagePeerFiles(file), name, peerFilter);
      const peerTrace = uniqueDeclTrace(peerDecls, name, (rec) => [stepFrom(file, "declaration", { sourceName: name, localName: name, targetFile: rec.file })]);
      if (peerTrace !== null && peerTrace.status === "resolved") return peerTrace;
      if (peerTrace !== null && peerTrace.status === "ambiguous") return peerTrace;
      const seenTargets = new Set<string>();
      for (const target of [...transitiveVia(file, "require"), ...transitiveVia(file, "include")]) {
        if (seenTargets.has(target.file)) continue;
        seenTargets.add(target.file);
        const inner = traceExportInternal(target.file, name, stack, depth + 1);
        if (inner.status === "resolved") return { ...inner, chain: [stmtStep(file, "import", target.viaStmt as NormStmt, { targetFile: target.file, sourceName: name, localName: name }), ...inner.chain] };
      }
      return null;
    }
    if (lang !== null && MULTILANG_WASM_GRAMMARS.has(lang)) {
      // WASM-AST visibility: a resolved import/include edge makes the target
      // file's exported declarations visible by name, with resolved-config
      // confidence via finalize(). Lexical-recovery facts (missing grammar /
      // unparseable shape, evidenceTier textual-candidate) stay honest
      // textual-candidate through the override.
      const lexicalOrigin = factsByPath.get(file)?.evidenceTier === "textual-candidate";
      for (const stmt of g.stmts) {
        if (stmt.kind !== "import" && stmt.kind !== "require" && stmt.kind !== "include" && stmt.kind !== "use" && stmt.kind !== "source") continue;
        const resolution = stmtResolution(file, stmt);
        if (resolution.status !== "resolved" || resolution.targetFile === undefined) continue;
        const targets = [...new Set([resolution.targetFile, ...(resolution.candidates ?? [])])];
        const decls = declCandidatesInFiles(targets, name, exportFilter);
        const trace = uniqueDeclTrace(decls, name, (rec) => [stmtStep(file, "import", stmt, { targetFile: rec.file, sourceName: name, localName: name })], lexicalOrigin ? "textual-candidate" : undefined);
        if (trace !== null) return trace;
      }
      return null;
    }
    if (lang === "rust") {
      for (const stmt of g.stmts) {
        if (stmt.kind !== "use") continue;
        for (const b of stmt.bindings) {
          if (b.category !== "wildcard" || b.path === undefined) continue;
          const hit = resolveRustPath(file, b.path);
          if (hit.status !== "resolved" || hit.targetFile === undefined) continue;
          const inner = traceExportInternal(hit.targetFile, name, stack, depth + 1);
          if (inner.status === "resolved") {
            return { ...inner, chain: [stmtStep(file, "import", stmt, { specifier: b.path, targetFile: hit.targetFile, sourceName: name, localName: name }), ...inner.chain], confidenceOverride: "textual-candidate" };
          }
        }
      }
      return null;
    }
    return null;
  }

  function isExportedDeclForTrace(d: MultilangDeclaration, lang: string | null): boolean {
    if (d.name === null) return false;
    switch (lang) {
      case "python": return d.enclosingName === null && !d.name.startsWith("_");
      case "rust": case "go": case "java": case "csharp": return d.exported;
      case "c": case "cpp": return (CALLABLE_KINDS.has(d.kind) || TYPE_KINDS.has(d.kind) || d.kind === "const" || (d.kind === "field" && d.exported)) && d.visibility !== "private" && !/^static\b/.test(d.text.trim());
      case "ruby": return d.kind === "class" || d.kind === "module" || d.kind === "const" || d.kind === "method" || d.kind === "function";
      case "lua": return d.kind === "function" && (!/^local\s+function\b/.test(d.text.trim()) || d.name.includes("."));
      case "bash": return d.kind === "function";
      case "php": return d.enclosingName === null ? true : (d.kind === "method" || d.kind === "constructor") && d.exported;
      default: return d.exported;
    }
  }

  // ---- traces ----
  function traceExportInternal(fileRaw: string, exportedName: string, stack: ReadonlySet<string>, depth: number): TraceInternal {
    const key = `${fileRaw}#${exportedName}`;
    if (stack.has(key)) {
      return unresolvedTrace("export-cycle", ["re-export cycle detected; chain truncated at the repeated binding"], [stepFrom(fileRaw, "star-re-export", { exportedName })]);
    }
    if (depth > maxChainDepth) return unresolvedTrace("chain-too-deep", [`re-export chain exceeded ${maxChainDepth} hops`]);
    const nextStack = new Set(stack);
    nextStack.add(key);
    const file = normalizeWorkspacePath(fileRaw) ?? fileRaw;
    const g = graphs.get(file);
    if (g === undefined) return unresolvedTrace("file-not-in-snapshot", [`"${file}" is not in the supplied snapshot`]);

    const records = g.exportsByName.get(exportedName) ?? [];
    const distinctDeclKeys = new Set(records.map((r) => (r.decl ? `${r.decl.file}#${r.decl.decl.name}#decl` : `${r.stmt?.specifier ?? ""}#${r.sourceName}#reexport`)));
    if (records.length > 1 && distinctDeclKeys.size > 1) {
      const onlyDecl = records.filter((r) => r.decl !== undefined);
      if (onlyDecl.length === 1 && records.every((r) => r.decl !== undefined)) {
        // fall through with the single declaration record below
      } else {
        return {
          status: "ambiguous", reason: "ambiguous-export",
          chain: records.map((r) => r.stmt ? stmtStep(file, r.isReExport ? "re-export" : "local-export", r.stmt, { exportedName, sourceName: r.sourceName, localName: r.localName }) : declStep(r.decl as DeclRec, { exportedName })),
          limits: [`"${exportedName}" is exported ${records.length} times from ${file}; refusing to guess`],
        };
      }
    }
    if (records.length >= 1) {
      const record = (records.find((r) => r.decl !== undefined) ?? records[0]) as ExportRec;
      if (record.decl !== undefined) {
        return declTrace(record.decl, exportedName, record.stmt ? [stmtStep(record.decl.file, "local-export", record.stmt, { exportedName, sourceName: record.sourceName, localName: record.localName })] : []);
      }
      // Re-export record.
      const stmt = record.stmt as NormStmt;
      const stepExtra: Partial<ProvenanceStep> = { exportedName, sourceName: record.sourceName, localName: record.localName };
      if (g.lang === "rust" && record.binding?.path !== undefined) {
        const hit = resolveRustPath(file, record.binding.path);
        const step = stmtStep(file, "re-export", stmt, { ...stepExtra, specifier: record.binding.path, ...(hit.targetFile !== undefined ? { targetFile: hit.targetFile } : {}) });
        if (hit.status === "ambiguous") return { status: "ambiguous", reason: "ambiguous-target", chain: [step], limits: ["multiple rust modules match this re-export; refusing to guess"] };
        if (hit.status !== "resolved" || hit.targetFile === undefined) {
          return unresolvedTrace(hit.status === "external" ? "external-crate" : (hit.reason ?? "module-not-found"), [`rust re-export "${record.binding.path}" does not resolve in the snapshot`], [step]);
        }
        if (hit.isModule) {
          return {
            status: "resolved",
            origin: { file: hit.targetFile, name: hit.itemName ?? record.sourceName, exportedName, kind: "named" },
            chain: [step, stepFrom(hit.targetFile, "declaration", { localName: hit.itemName, sourceName: hit.itemName, exportedName })],
            limits: [],
          };
        }
        const inner = traceExportInternal(hit.targetFile, record.sourceName ?? exportedName, nextStack, depth + 1);
        return { ...inner, chain: [step, ...inner.chain] };
      }
      const resolution = stmtResolution(file, stmt);
      const step = stmtStep(file, "re-export", stmt, { ...stepExtra, ...(resolution.targetFile !== undefined ? { targetFile: resolution.targetFile } : {}) });
      if (resolution.status === "ambiguous") return { status: "ambiguous", reason: resolution.reason ?? "ambiguous-target", chain: [step], limits: resolution.limits };
      if (resolution.status !== "resolved" || resolution.targetFile === undefined) {
        return unresolvedTrace(resolution.reason ?? "module-unresolved", resolution.limits.length > 0 ? [...resolution.limits] : [`re-export specifier "${stmt.specifier ?? ""}" does not resolve`], [step]);
      }
      // Python package re-export of a submodule (`from . import sibling`).
      if (g.lang === "python" && stmt.isFromImport && record.sourceName !== null && !record.sourceName.includes(".")) {
        const targetDir = dirnamePosix(resolution.targetFile);
        const subHit = firstExisting([`${targetDir}/${record.sourceName}.py`, `${targetDir}/${record.sourceName}/__init__.py`]);
        if (subHit.status === "resolved" && subHit.targetFile !== undefined) {
          return {
            status: "resolved",
            origin: { file: subHit.targetFile, name: record.sourceName, exportedName, kind: "named" },
            chain: [step, stepFrom(subHit.targetFile, "declaration", { localName: record.sourceName, sourceName: record.sourceName, exportedName })],
            limits: [],
          };
        }
        if (resolution.targetFile === file) {
          return unresolvedTrace("export-not-found", [`"${exportedName}" is not provided by ${file}`], [step]);
        }
      }
      const inner = traceExportInternal(resolution.targetFile, record.sourceName ?? exportedName, nextStack, depth + 1);
      return { ...inner, chain: [step, ...inner.chain] };
    }

    // Python: a package submodule is importable from its __init__ even when
    // the __init__ body never imports it.
    if (g.lang === "python" && basenamePosix(file) === "__init__.py" && isIdentSegment(exportedName)) {
      const dir = dirnamePosix(file);
      const subHit = firstExisting([`${dir}/${exportedName}.py`, `${dir}/${exportedName}/__init__.py`, `${dir}/${exportedName}.pyi`]);
      if (subHit.status === "resolved" && subHit.targetFile !== undefined) {
        return {
          status: "resolved",
          origin: { file: subHit.targetFile, name: exportedName, exportedName, kind: "named" },
          chain: [stepFrom(file, "declaration", { exportedName, targetFile: subHit.targetFile }), stepFrom(subHit.targetFile, "declaration", { localName: exportedName, sourceName: exportedName, exportedName })],
          limits: [],
        };
      }
    }

    const visible = visibleTrace(file, exportedName, "export", nextStack, depth);
    if (visible !== null) return visible;
    return unresolvedTrace("export-not-found", [`${file} does not export "${exportedName}" in the supplied facts`]);
  }

  function bindingOriginTrace(file: string, entry: { binding: NormBinding; stmt: NormStmt }, stack: ReadonlySet<string>, depth: number): TraceInternal {
    const { binding, stmt } = entry;
    const g = graphs.get(file) as FileGraphML;
    const isTypeOnly = binding.isTypeOnly;
    const baseStepExtra: Partial<ProvenanceStep> = { sourceName: binding.sourceName, localName: binding.localName, exportedName: binding.sourceName, isTypeOnly };

    if (binding.category === "package") {
      const resolution = stmtResolution(file, stmt);
      const step = stmtStep(file, "import", stmt, { ...baseStepExtra, ...(resolution.targetFile !== undefined ? { targetFile: resolution.targetFile } : {}) });
      if (resolution.status === "ambiguous") return { status: "ambiguous", reason: resolution.reason ?? "ambiguous-target", chain: [step], limits: resolution.limits };
      if (resolution.status !== "resolved" || resolution.targetFile === undefined) {
        return unresolvedTrace(resolution.reason ?? "module-unresolved", [...resolution.limits], [step]);
      }
      let pkgName: string | null = binding.sourceName;
      if (g.lang === "go") pkgName = goPackageNameByDir.get(dirnamePosix(resolution.targetFile)) ?? binding.localName ?? binding.sourceName;
      if (g.lang === "csharp") pkgName = binding.sourceName ?? binding.localName;
      return {
        status: "resolved",
        origin: { file: resolution.targetFile, name: pkgName, kind: "namespace" },
        chain: [step],
        limits: [],
      };
    }
    if (binding.category === "module") {
      const resolution = stmtResolution(file, stmt);
      const step = stmtStep(file, "import", stmt, { ...baseStepExtra, ...(resolution.targetFile !== undefined ? { targetFile: resolution.targetFile } : {}) });
      if (resolution.status === "ambiguous") return { status: "ambiguous", reason: resolution.reason ?? "ambiguous-target", chain: [step], limits: resolution.limits };
      if (resolution.status !== "resolved" || resolution.targetFile === undefined) {
        return unresolvedTrace(resolution.reason ?? "module-unresolved", [...resolution.limits], [step]);
      }
      const originName = g.lang === "lua" || g.lang === "luau"
        ? stemOf(resolution.targetFile) === "init" ? basenamePosix(dirnamePosix(resolution.targetFile)) : stemOf(resolution.targetFile)
        : (binding.sourceName ?? "").split(".").pop() ?? binding.localName;
      return {
        status: "resolved",
        origin: { file: resolution.targetFile, name: originName, kind: "named" },
        chain: [step],
        limits: [],
      };
    }

    // Named / static bindings.
    if (g.lang === "rust" && binding.path !== undefined) {
      const hit = resolveRustPath(file, binding.path);
      const step = stmtStep(file, "import", stmt, { ...baseStepExtra, specifier: binding.path, ...(hit.targetFile !== undefined ? { targetFile: hit.targetFile } : {}) });
      if (hit.status === "ambiguous") return { status: "ambiguous", reason: "ambiguous-target", chain: [step], limits: ["multiple rust modules match this import; refusing to guess"] };
      if (hit.status === "external") return unresolvedTrace("external-crate", [`rust crate import "${binding.path}" is not in the snapshot`], [step]);
      if (hit.status !== "resolved" || hit.targetFile === undefined) return unresolvedTrace(hit.reason ?? "module-not-found", [`rust import "${binding.path}" does not resolve in the snapshot`], [step]);
      if (hit.isModule) {
        return {
          status: "resolved",
          origin: { file: hit.targetFile, name: hit.itemName ?? binding.sourceName, kind: "named" },
          chain: [step, stepFrom(hit.targetFile, "declaration", { localName: hit.itemName, sourceName: hit.itemName })],
          limits: [],
        };
      }
      const inner = traceExportInternal(hit.targetFile, binding.sourceName ?? binding.localName ?? "", stack, depth + 1);
      return { ...inner, chain: [step, ...inner.chain] };
    }

    const resolution = stmtResolution(file, stmt);
    const step = stmtStep(file, "import", stmt, { ...baseStepExtra, ...(resolution.targetFile !== undefined ? { targetFile: resolution.targetFile } : {}) });
    if (resolution.status === "ambiguous") return { status: "ambiguous", reason: resolution.reason ?? "ambiguous-target", chain: [step], limits: resolution.limits };
    if (resolution.status !== "resolved" || resolution.targetFile === undefined) {
      return unresolvedTrace(resolution.reason ?? "module-unresolved", [...resolution.limits], [step]);
    }
    if (g.lang === "python" && stmt.isFromImport && binding.sourceName !== null && !binding.sourceName.includes(".")) {
      const targetDir = dirnamePosix(resolution.targetFile);
      const subHit = firstExisting([`${targetDir}/${binding.sourceName}.py`, `${targetDir}/${binding.sourceName}/__init__.py`, `${targetDir}/${binding.sourceName}.pyi`]);
      if (subHit.status === "resolved" && subHit.targetFile !== undefined) {
        return {
          status: "resolved",
          origin: { file: subHit.targetFile, name: binding.sourceName, exportedName: binding.sourceName, kind: "named" },
          chain: [step, stepFrom(subHit.targetFile, "declaration", { localName: binding.sourceName, sourceName: binding.sourceName, exportedName: binding.sourceName })],
          limits: [],
        };
      }
    }
    const wanted = g.lang === "csharp"
      ? (binding.sourceName ?? "").split(".").pop() ?? ""
      : (binding.sourceName ?? binding.localName ?? "");
    const inner = traceExportInternal(resolution.targetFile, wanted, stack, depth + 1);
    return { ...inner, chain: [step, ...inner.chain] };
  }

  function resolveLocalInternal(fileRaw: string, localName: string, stack: ReadonlySet<string>, depth: number): TraceInternal {
    const key = `${fileRaw}#local:${localName}`;
    if (stack.has(key)) return unresolvedTrace("binding-cycle", ["local binding cycle detected"]);
    if (depth > maxChainDepth) return unresolvedTrace("chain-too-deep", [`binding chain exceeded ${maxChainDepth} hops`]);
    const nextStack = new Set(stack);
    nextStack.add(key);
    const file = normalizeWorkspacePath(fileRaw) ?? fileRaw;
    const g = graphs.get(file);
    if (g === undefined) return unresolvedTrace("file-not-in-snapshot", [`"${file}" is not in the supplied snapshot`]);

    const importEntries = g.importBindingsByLocal.get(localName) ?? [];
    let declRecs = chooseDecl(g.declsByName.get(localName) ?? []);
    // Lua `local M = require(...)`: the variable declaration and the require
    // binding describe one binding; the import must not be shadowed by it.
    if (importEntries.length === 1 && (importEntries[0] as { stmt: NormStmt }).stmt.kind === "require") {
      declRecs = declRecs.filter((r) => r.decl.kind !== "variable");
    }
    if (importEntries.length === 1 && g.lang === "rust" && (importEntries[0] as { stmt: NormStmt }).stmt.kind === "import") {
      declRecs = declRecs.filter((r) => r.decl.kind !== "module");
    }
    const distinctImports = new Set(importEntries.map((e) => `${e.stmt.specifier ?? ""}#${e.binding.sourceName}#${e.binding.path ?? ""}`));
    if (distinctImports.size > 1 || (importEntries.length === 1 && declRecs.length > 0 && g.lang !== "lua" && g.lang !== "luau")) {
      return {
        status: "ambiguous", reason: "duplicate-local-binding", chain: [],
        limits: [`local name "${localName}" is bound more than once in ${file}; refusing to guess`],
      };
    }
    if (declRecs.length > 1) {
      const distinct = new Set(declRecs.map((r) => `${r.file}#${r.decl.kind}#${r.decl.range.startUtf16}`));
      if (distinct.size > 1) {
        return {
          status: "ambiguous", reason: "duplicate-local-binding",
          chain: declRecs.map((r) => declStep(r, { localName })),
          limits: [`local name "${localName}" is declared ${declRecs.length} times in ${file}; refusing to guess`],
        };
      }
    }
    if (importEntries.length >= 1) {
      const entry = importEntries[0] as { binding: NormBinding; stmt: NormStmt };
      return bindingOriginTrace(file, entry, nextStack, depth + 1);
    }
    if (declRecs.length === 1) {
      const rec = declRecs[0] as DeclRec;
      return {
        status: "resolved",
        origin: { file: rec.file, name: localName, exportedName: isExportedDeclForTrace(rec.decl, g.lang) ? localName : undefined, kind: "declaration" },
        declaration: declarationRefOf(rec),
        chain: [declStep(rec, { localName, exportedName: isExportedDeclForTrace(rec.decl, g.lang) ? localName : undefined })],
        limits: [],
      };
    }
    const visible = visibleTrace(file, localName, "local", nextStack, depth);
    if (visible !== null) return visible;
    const limitsArr = [`no import or declaration binds "${localName}" in ${file}`];
    if (g.stmts.some((s) => s.partial)) limitsArr.push("file contains partial import statements (glob/dot/dynamic); the binding may come from one of those");
    return unresolvedTrace("binding-not-found", limitsArr);
  }

  const traceExportCache = new Map<string, TraceInternal>();
  function traceExportTop(file: string, exportedName: string): TraceInternal {
    const key = `${file}\u0000${exportedName}`;
    const hit = traceExportCache.get(key);
    if (hit !== undefined) return hit;
    const traced = traceExportInternal(file, exportedName, new Set(), 0);
    traceExportCache.set(key, traced);
    return traced;
  }
  const resolveLocalCache = new Map<string, TraceInternal>();
  function resolveLocalTop(file: string, localName: string): TraceInternal {
    const key = `${file}\u0000${localName}`;
    const hit = resolveLocalCache.get(key);
    if (hit !== undefined) return hit;
    const traced = resolveLocalInternal(file, localName, new Set(), 0);
    resolveLocalCache.set(key, traced);
    return traced;
  }

  function finalize(trace: TraceInternal, file: string, name: string): BindingResolution {
    const isTypeOnly = trace.chain.some((s) => s.isTypeOnly);
    let confidence: ResolverConfidence = "unresolved";
    if (trace.status === "resolved") {
      confidence = trace.confidenceOverride ?? (trace.chain.some((s) => s.specifier !== undefined) ? "resolved-config" : "verified-syntax");
      const originFile = trace.origin?.file ?? file;
      if (factsByPath.get(originFile)?.evidenceTier === "textual-candidate") {
        confidence = "textual-candidate";
      }
    }
    return {
      status: trace.status,
      confidence,
      ...(trace.reason !== undefined ? { reason: trace.reason } : {}),
      file,
      name,
      ...(trace.origin !== undefined ? { origin: trace.origin } : {}),
      ...(trace.declaration !== undefined ? { declaration: trace.declaration } : {}),
      chain: trace.chain,
      isTypeOnly,
      limits: trace.limits,
    };
  }

  // ---- import sites / importers ----
  interface ImportSite {
    file: string;
    stmt: NormStmt;
    binding: NormBinding | null;
    resolution: ModuleResolution;
    targetFiles: string[];
  }
  let importSitesCache: ImportSite[] | undefined;
  function packagePeerFiles(file: string): string[] {
    const g = graphs.get(file);
    if (g === undefined) return [file];
    if (g.lang === "go") return goPackageGroupOf(g);
    if (g.lang === "java" && g.packageName !== null) return [...(javaFilesByPackage.get(g.packageName) ?? [file])];
    if ((g.lang === "kotlin" || g.lang === "scala") && g.packageName !== null) return [...(pkgFilesByPackage.get(g.packageName) ?? [file])];
    if (g.lang === "objc") {
      // Header/implementation siblings share a stem (`Helper.h`/`Helper.m`/
      // `Helper.mm` in one directory): the interface and its implementation
      // are one module surface, so an importer of the header imports the
      // implementation's methods.
      const dir = dirnamePosix(file);
      const stem = stemOf(file);
      const out = new Set<string>([file]);
      for (const p of sortedKept) {
        if (dirnamePosix(p) === dir && stemOf(p) === stem && ["objc", "c", "cpp"].includes(graphs.get(p)?.lang ?? "")) out.add(p);
      }
      return [...out].sort();
    }
    if (g.lang === "csharp") {
      const out = new Set<string>([file]);
      for (const ns of g.namespaces) for (const peer of csFilesByNamespace.get(ns) ?? []) out.add(peer);
      return [...out].sort();
    }
    if (g.lang === "php") {
      const out = new Set<string>([file]);
      if (g.packageName !== null) for (const peer of phpFilesByNamespace.get(g.packageName) ?? []) out.add(peer);
      for (const ns of g.namespaces) for (const peer of phpFilesByNamespace.get(ns) ?? []) out.add(peer);
      return [...out].sort();
    }
    return [file];
  }
  function samePackageGroup(a: string, b: string): boolean {
    if (a === b) return true;
    const ga = graphs.get(a);
    const gb = graphs.get(b);
    if (ga === undefined || gb === undefined) return false;
    if (ga.lang === "go" && gb.lang === "go") return dirnamePosix(a) === dirnamePosix(b) && goPackageGroupOf(ga).includes(b);
    if (ga.lang === "java" && gb.lang === "java") return ga.packageName !== null && ga.packageName === gb.packageName;
    if ((ga.lang === "kotlin" || ga.lang === "scala") && ga.lang === gb.lang) return ga.packageName !== null && ga.packageName === gb.packageName;
    if ((ga.lang === "objc" || gb.lang === "objc") && dirnamePosix(a) === dirnamePosix(b) && stemOf(a) === stemOf(b) && (ga.lang === "objc" || ga.lang === "c" || ga.lang === "cpp") && (gb.lang === "objc" || gb.lang === "c" || gb.lang === "cpp")) return true;
    if (ga.lang === "csharp" && gb.lang === "csharp") return [...ga.namespaces].some((ns) => gb.namespaces.has(ns));
    if (ga.lang === "php" && gb.lang === "php") {
      return (ga.packageName !== null && ga.packageName === gb.packageName) || [...ga.namespaces].some((ns) => gb.namespaces.has(ns));
    }
    return false;
  }

  // ObjC header-mediated reachability: a .m file imports a header in its own
  // directory, that header imports the surface header of the target, and the
  // target implementation is the surface header's same-stem sibling
  // (EXTNilTest.m -> EXTNilTest.h -> EXTNil.h -> EXTNil.m). Bounded BFS over
  // resolved include edges plus same-stem siblings (quoted-import basename
  // fallback mirrors header search paths when the relative file is absent).
  function objcHeaderChainReaches(fromFile: string, targetFile: string): boolean {
    if (fromFile === targetFile) return true;
    const visited = new Set<string>([fromFile]);
    const queue: string[] = [fromFile];
    while (queue.length > 0 && visited.size <= 300) {
      const cur = queue.shift() as string;
      const cg = graphs.get(cur);
      if (cg === undefined) continue;
      const reached = new Set<string>();
      for (const p of sortedKept) {
        if (dirnamePosix(p) === dirnamePosix(cur) && stemOf(p) === stemOf(cur)) reached.add(p);
      }
      for (const stmt of cg.stmts) {
        if (stmt.specifier === null || stmt.kind === "package") continue;
        const res = stmtResolution(cur, stmt);
        if (res.status === "resolved" && res.targetFile !== undefined) reached.add(res.targetFile);
        else if (res.candidates !== undefined) for (const c of res.candidates) reached.add(c);
        else {
          const base = basenamePosix(stmt.specifier);
          for (const p of sortedKept) if (basenamePosix(p) === base) reached.add(p);
        }
      }
      // Headers the ObjC grammar cannot parse still carry their import
      // lines in the snapshot content; scan them directly (quoted form).
      const curContent = contentByPath.get(cur) ?? "";
      for (const m of curContent.matchAll(/^\s*#\s*(?:import|include)\s+"([^"\n]+)"/gm)) {
        const spec = m[1] as string;
        const res = resolveModuleInternal(cur, spec);
        if (res.status === "resolved" && res.targetFile !== undefined) reached.add(res.targetFile);
        else if (res.candidates !== undefined && res.candidates.length > 0) for (const c of res.candidates) reached.add(c);
        else {
          const base = basenamePosix(spec);
          for (const p of sortedKept) if (basenamePosix(p) === base) reached.add(p);
        }
      }
      for (const p of reached) {
        if (p === targetFile) return true;
        if (!visited.has(p)) { visited.add(p); queue.push(p); }
      }
    }
    return false;
  }

  function importSites(): ImportSite[] {
    if (importSitesCache !== undefined) return importSitesCache;
    const sites: ImportSite[] = [];
    for (const path of keptPaths) {
      const g = graphs.get(path) as FileGraphML;
      for (const stmt of g.stmts) {
        if (stmt.kind === "package") continue;
        if (stmt.specifier === null) continue;
        const resolution = stmtResolution(path, stmt);
        if (resolution.status !== "resolved" || resolution.targetFile === undefined) continue;
        let targetFiles = [resolution.targetFile];
        if (g.lang === "go") targetFiles = goPackageGroupOf(graphs.get(resolution.targetFile) as FileGraphML);
        else if ((g.lang === "java" || g.lang === "csharp") && stmt.bindings.some((b) => b.category === "wildcard" || b.category === "package")) {
          targetFiles = packagePeerFiles(resolution.targetFile);
        } else if (g.lang === "csharp" && resolution.candidates !== undefined) {
          targetFiles = [...resolution.candidates];
        }
        if (stmt.bindings.length === 0) {
          sites.push({ file: path, stmt, binding: null, resolution, targetFiles });
        } else {
          for (const binding of stmt.bindings) sites.push({ file: path, stmt, binding, resolution, targetFiles });
        }
      }
    }
    importSitesCache = sites;
    return sites;
  }

  function siteBindingTrace(site: ImportSite): TraceInternal {
    const { binding, stmt } = site;
    if (binding === null) return unresolvedTrace("no-binding", ["statement has no bindings"]);
    if (binding.category === "wildcard" || binding.category === "side-effect") {
      return unresolvedTrace("no-named-binding", ["statement binds no individual name"], [stmtStep(site.file, "import", stmt, { sourceName: binding.sourceName, localName: binding.localName })]);
    }
    if (binding.localName !== null && binding.localName !== "_" && binding.category !== "package") {
      return resolveLocalTop(site.file, binding.localName);
    }
    if (binding.category === "package") {
      const pkgName = site.file !== "" ? (graphs.get(site.file)?.lang === "go" ? goPackageNameByDir.get(dirnamePosix(site.resolution.targetFile as string)) ?? null : binding.sourceName) : null;
      return {
        status: "resolved",
        origin: { file: site.resolution.targetFile as string, name: pkgName ?? binding.localName, kind: "namespace" },
        chain: [stmtStep(site.file, "import", stmt, { targetFile: site.resolution.targetFile, sourceName: binding.sourceName, localName: binding.localName })],
        limits: [],
      };
    }
    return unresolvedTrace("no-binding", ["binding has no local name"]);
  }

  function matchesOriginName(origin: BindingOrigin | undefined, targetFile: string, exportedName: string, originFile: string): boolean {
    if (origin === undefined) return false;
    if (origin.file !== originFile && origin.file !== targetFile && !samePackageGroup(origin.file, targetFile)) return false;
    return origin.name === exportedName || origin.exportedName === exportedName;
  }

  function collectImporters(targetFileRaw: string, exportedName: string | null, options: ImporterQueryOptions): { direct: ImporterEntry[]; viaReexport: ImporterEntry[] } {
    const targetFile = normalizeWorkspacePath(targetFileRaw) ?? targetFileRaw;
    const includeTypeOnly = options.includeTypeOnly ?? false;
    const direct: ImporterEntry[] = [];
    const viaReexport: ImporterEntry[] = [];
    if (!fileSet.has(targetFile)) return { direct, viaReexport };
    const targetPeers = packagePeerFiles(targetFile);
    const targetExportsName = exportedName !== null &&
      (traceExportTop(targetFile, exportedName).status === "resolved" ||
        targetPeers.some((p) => traceExportTop(p, exportedName).status === "resolved"));

    for (const site of importSites()) {
      // A file never imports itself for this query: e.g. an ObjC
      // implementation importing its own header (a sibling peer) must not
      // surface as its own importer.
      if (site.file === targetFile) continue;
      const binding = site.binding;
      const isTypeOnly = binding?.isTypeOnly ?? false;
      if (isTypeOnly && !includeTypeOnly) continue;
      const step = stmtStep(site.file, "import", site.stmt, {
        specifier: site.stmt.specifier ?? site.resolution.specifier,
        targetFile: site.resolution.targetFile,
        sourceName: binding?.sourceName ?? null,
        localName: binding?.localName ?? null,
        exportedName: binding?.sourceName ?? null,
        isTypeOnly,
      });
      const entryFor = (via: "direct" | "re-export", chain: ProvenanceStep[], confidence: ResolverConfidence): ImporterEntry => ({
        importerFile: site.file,
        localName: binding?.localName ?? (site.stmt.kind === "import" && graphs.get(site.file)?.lang === "go" ? goPackageNameByDir.get(dirnamePosix(site.resolution.targetFile as string)) ?? null : null),
        sourceName: binding?.sourceName ?? null,
        specifier: site.stmt.specifier ?? site.resolution.specifier,
        via,
        isTypeOnly,
        confidence,
        resolution: site.resolution,
        statementText: site.stmt.text,
        statementRange: site.stmt.range,
        chain,
      });
      const isDirectTarget = site.resolution.targetFile === targetFile || site.targetFiles.includes(targetFile) || targetPeers.some((p) => site.targetFiles.includes(p));
      if (isDirectTarget) {
        if (exportedName === null) {
          direct.push(entryFor("direct", [step], "resolved-config"));
          continue;
        }
        const category = binding?.category ?? "side-effect";
        // Dart library imports bind no individual local name: the whole
        // library's top-level declarations become visible unqualified, so
        // a namespace import of the target library is a direct importer of
        // every exported member (guarded by targetExportsName).
        if (graphs.get(site.file)?.lang === "dart" && binding !== null && binding.kind === "namespace" && targetExportsName) {
          direct.push(entryFor("direct", [step], "resolved-config"));
          continue;
        }
        // Pascal `uses <Unit>` binds the unit, not an individual symbol:
        // importing the unit that declares the target makes the importer a
        // direct importer of every unit member (guarded likewise).
        if (graphs.get(site.file)?.lang === "pascal" && binding !== null && targetExportsName &&
          (binding.localName?.toLowerCase() === stemOf(site.resolution.targetFile as string).toLowerCase() ||
            binding.sourceName?.toLowerCase() === stemOf(site.resolution.targetFile as string).toLowerCase())) {
          direct.push(entryFor("direct", [step], "resolved-config"));
          continue;
        }
        if (category === "named" || category === "static") {
          const trace = siteBindingTrace(site);
          if (trace.status === "resolved" && matchesOriginName(trace.origin, targetFile, exportedName, trace.origin?.file ?? targetFile)) {
            direct.push(entryFor("direct", [step, ...trace.chain], finalize(trace, site.file, exportedName).confidence));
          }
          continue;
        }
        // Lua `local M = require("mod")` binds the whole module table
        // (category "module"): importing it imports every exported member,
        // so a member export (`calculator.add`, queried as `add`) gains the
        // require site as a direct importer — this is what lets queryTests
        // surface `tests/test_calculator.lua`. Guarded by targetExportsName
        // so a missing member never gains module importers.
        if (category === "module" && (graphs.get(site.file)?.lang === "lua" || graphs.get(site.file)?.lang === "luau") && site.stmt.kind === "require" && targetExportsName) {
          direct.push(entryFor("direct", [step], "resolved-config"));
          continue;
        }
        if (["package", "wildcard", "side-effect"].includes(category) && targetExportsName) {
          const confidence: ResolverConfidence = category === "wildcard" ? "textual-candidate" : "resolved-config";
          direct.push(entryFor("direct", [step], confidence));
        }
        continue;
      }
      // Via a re-exporting intermediate: the imported binding must trace
      // through re-export steps to the target origin.
      if (binding === null || binding.category === "wildcard" || binding.category === "side-effect" || binding.category === "package" || binding.category === "module") continue;
      const trace = siteBindingTrace(site);
      if (trace.status !== "resolved" || trace.origin === undefined) continue;
      if (exportedName === null) {
        if (trace.origin.file === targetFile || targetPeers.includes(trace.origin.file)) {
          viaReexport.push(entryFor("re-export", [step, ...trace.chain], finalize(trace, site.file, trace.origin.name ?? "").confidence));
        }
      } else if (matchesOriginName(trace.origin, targetFile, exportedName, trace.origin.file)) {
        viaReexport.push(entryFor("re-export", [step, ...trace.chain], finalize(trace, site.file, exportedName).confidence));
      }
    }
    const byEntry = (a: ImporterEntry, b: ImporterEntry): number =>
      a.importerFile.localeCompare(b.importerFile) ||
      (a.statementRange?.startUtf16 ?? 0) - (b.statementRange?.startUtf16 ?? 0) ||
      (a.localName ?? "").localeCompare(b.localName ?? "") ||
      (a.sourceName ?? "").localeCompare(b.sourceName ?? "");
    const dedupe = (list: ImporterEntry[]): ImporterEntry[] => {
      const seen = new Set<string>();
      return list.filter((e) => {
        const key = `${e.importerFile}#${e.statementRange?.startUtf16 ?? 0}#${e.localName ?? ""}#${e.sourceName ?? ""}#${e.specifier}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    };
    direct.sort(byEntry);
    viaReexport.sort(byEntry);
    // A site classified direct wins over a duplicate via-re-export entry.
    const directKeys = new Set(direct.map((e) => `${e.importerFile}#${e.statementRange?.startUtf16 ?? 0}#${e.localName ?? ""}`));
    return {
      direct: dedupe(direct),
      viaReexport: dedupe(viaReexport.filter((e) => !directKeys.has(`${e.importerFile}#${e.statementRange?.startUtf16 ?? 0}#${e.localName ?? ""}`))),
    };
  }

  // ---- callers ----
  interface TargetInfo {
    originFile: string;
    originName: string | null;
    declRec?: DeclRec;
    trace: TraceInternal;
  }
  function targetInfoFor(targetFile: string, exportedName: string): TargetInfo | null {
    const trace = traceExportTop(targetFile, exportedName);
    if (trace.status === "resolved" && trace.origin !== undefined) {
      // The trace declaration may come from a peer header (ObjC .h/.m pair)
      // whose range offsets do not exist in the origin file; fall back to
      // the same-named declaration in the origin file itself.
      const declRec = trace.declaration
        ? graphs.get(trace.origin.file)?.decls.find((r) => r.decl.name === trace.origin?.name && r.decl.range.startUtf16 === trace.declaration?.range.startUtf16)
          ?? graphs.get(trace.origin.file)?.decls.find((r) => r.decl.name === trace.origin?.name)
        : undefined;
      return { originFile: trace.origin.file, originName: trace.origin.name ?? exportedName, declRec, trace };
    }
    // Declaration fallback: unexported/package-local definitions (Go helpers,
    // Lua locals) are still call targets even though they are not exports.
    const peerFiles = [targetFile, ...packagePeerFiles(targetFile)];
    const recs = declCandidatesInFiles([...new Set(peerFiles)], exportedName, () => true);
    const chosen = chooseDecl(recs);
    if (chosen.length === 1) {
      const rec = chosen[0] as DeclRec;
      return { originFile: rec.file, originName: rec.decl.name, declRec: rec, trace: declTrace(rec, exportedName) };
    }
    return null;
  }

  function originMatchesTarget(origin: BindingOrigin | undefined, target: TargetInfo, exportedName: string): boolean {
    if (origin === undefined) return false;
    const fileOk = origin.file === target.originFile || origin.file === target.trace.origin?.file || samePackageGroup(origin.file, target.originFile);
    if (!fileOk) return false;
    return origin.name === exportedName || origin.exportedName === exportedName ||
      (target.originName !== null && origin.name === target.originName) ||
      (target.declRec !== undefined && origin.name === target.declRec.decl.name);
  }

  function resolvedImportTargetsOf(file: string): { files: Set<string>; siteByFile: Map<string, ImportSite> } {
    const files = new Set<string>();
    const siteByFile = new Map<string, ImportSite>();
    for (const site of importSites()) {
      if (site.file !== file) continue;
      for (const t of site.targetFiles) {
        files.add(t);
        if (!siteByFile.has(t)) siteByFile.set(t, site);
      }
      if (site.resolution.targetFile !== undefined) {
        files.add(site.resolution.targetFile);
        if (!siteByFile.has(site.resolution.targetFile)) siteByFile.set(site.resolution.targetFile, site);
      }
    }
    return { files, siteByFile };
  }

  // PHP caller matching (T22): scoped calls (`Alias::m()`, `self::m()`,
  // `\Fqn\Klass::m()`, same-namespace `Klass::m()`) and qualified
  // function/new names (`Field\FirstName()`, `new Field\FirstName()`),
  // following PHP name resolution: leading `\` is absolute, a first segment
  // matching a `use` alias (case-insensitive) is replaced by the import, any
  // other name is relative to the current namespace.
  interface PhpClassHit { rec: DeclRec; confidence: ResolverConfidence }
  function phpImportSpecifierFor(file: string, localName: string): string | null {
    const g = graphs.get(file);
    if (g === undefined) return null;
    const entries = g.importBindingsByLocal.get(localName) ??
      [...g.importBindingsByLocal.entries()].find(([k]) => k.toLowerCase() === localName.toLowerCase())?.[1];
    const entry = entries?.[0];
    return entry !== undefined && entry.stmt.specifier !== null ? entry.stmt.specifier : null;
  }
  function phpTypeDeclsForFqn(fqn: string): DeclRec[] {
    return phpDeclsForFqn(fqn).filter((r) => TYPE_KINDS.has(r.decl.kind));
  }
  function phpResolveClassDecl(file: string, classPartRaw: string, enclosingMethod: string | null): PhpClassHit | null {
    const classPart = classPartRaw.trim();
    if (classPart === "self") {
      const methodRec = enclosingMethod !== null ? (graphs.get(file)?.declsByName.get(enclosingMethod) ?? [])[0] : undefined;
      const ownerName = methodRec?.decl.enclosingName ?? null;
      const rec = ownerName !== null ? (graphs.get(file)?.declsByName.get(ownerName) ?? []).find((r) => TYPE_KINDS.has(r.decl.kind)) : undefined;
      return rec !== undefined ? { rec, confidence: "verified-syntax" } : null;
    }
    if (classPart === "parent" || classPart === "static" || classPart === "") return null;
    const currentNs = graphs.get(file)?.packageName ?? null;
    const absolute = classPart.startsWith("\\");
    const written = classPart.replace(/^\\+/, "");
    const segs = written.split("\\");
    const tryFqns: { fqn: string; confidence: ResolverConfidence }[] = [];
    if (absolute) {
      tryFqns.push({ fqn: written, confidence: "resolved-config" });
    } else if (segs.length === 1) {
      const imported = phpImportSpecifierFor(file, written);
      if (imported !== null) tryFqns.push({ fqn: imported, confidence: "resolved-config" });
      if (currentNs !== null && currentNs !== "") tryFqns.push({ fqn: `${currentNs}\\${written}`, confidence: "resolved-config" });
      tryFqns.push({ fqn: written, confidence: "textual-candidate" });
    } else {
      const importedHead = phpImportSpecifierFor(file, segs[0] as string);
      if (importedHead !== null) tryFqns.push({ fqn: `${importedHead}\\${segs.slice(1).join("\\")}`, confidence: "resolved-config" });
      if (currentNs !== null && currentNs !== "") tryFqns.push({ fqn: `${currentNs}\\${written}`, confidence: "resolved-config" });
      tryFqns.push({ fqn: written, confidence: "resolved-config" });
    }
    for (const { fqn, confidence } of tryFqns) {
      const recs = phpTypeDeclsForFqn(fqn);
      const distinct = new Set(recs.map((r) => `${r.file}#${r.decl.range.startUtf16}`));
      if (recs.length === 1 && distinct.size === 1) return { rec: recs[0] as DeclRec, confidence };
      if (recs.length > 1) return null; // ambiguous owner: never guess
    }
    if (segs.length === 1) {
      const unique: DeclRec[] = [];
      for (const p of sortedKept) {
        const pg = graphs.get(p);
        if (pg?.lang !== "php") continue;
        for (const r of pg.declsByName.get(written) ?? []) if (TYPE_KINDS.has(r.decl.kind)) unique.push(r);
        if (unique.length > 1) return null;
      }
      if (unique.length === 1) return { rec: unique[0] as DeclRec, confidence: "textual-candidate" };
    }
    return null;
  }
  function phpCallerMatch(
    path: string,
    call: MultilangSyntaxFileFacts["calls"][number],
    target: TargetInfo,
  ): { confidence: ResolverConfidence; via: "direct"; specifier: string; chain: ProvenanceStep[]; localName: string } | null {
    const sameDecl = (rec: DeclRec): boolean =>
      target.declRec !== undefined && rec.file === target.declRec.file && rec.decl.range.startUtf16 === target.declRec.decl.range.startUtf16;
    const text = call.calleeText.trim();
    const scopedAt = text.lastIndexOf("::");
    if (scopedAt !== -1) {
      const classPart = text.slice(0, scopedAt).trim();
      const member = text.slice(scopedAt + 2).trim();
      if (classPart.startsWith("$") || member === "" || target.declRec === undefined) return null;
      const hit = phpResolveClassDecl(path, classPart, call.enclosingName);
      if (hit === null) return null;
      const ownerOk = target.declRec.decl.enclosingName !== null &&
        target.declRec.decl.enclosingName.toLowerCase() === (hit.rec.decl.name ?? "").toLowerCase() &&
        target.declRec.file === hit.rec.file;
      const memberOk = (target.declRec.decl.name ?? "").toLowerCase() === member.toLowerCase();
      if (!ownerOk || !memberOk) return null;
      return {
        confidence: hit.confidence, via: "direct", specifier: classPart,
        chain: [stepFrom(path, "import", { specifier: classPart, targetFile: hit.rec.file, sourceName: member, localName: classPart.split("\\")[0] ?? classPart })],
        localName: classPart.split("\\")[0] ?? classPart,
      };
    }
    if (!text.includes("\\") || text.includes("->") || text.includes("?->")) return null;
    const written = text.replace(/^\\+/, "");
    const segs = written.split("\\");
    const currentNs = graphs.get(path)?.packageName ?? null;
    const tryFqns: string[] = [];
    if (text.startsWith("\\")) tryFqns.push(written);
    else {
      const importedHead = phpImportSpecifierFor(path, segs[0] as string);
      if (importedHead !== null && segs.length > 1) tryFqns.push(`${importedHead}\\${segs.slice(1).join("\\")}`);
      if (currentNs !== null && currentNs !== "") tryFqns.push(`${currentNs}\\${written}`);
      tryFqns.push(written);
    }
    for (const fqn of tryFqns) {
      for (const rec of phpDeclsForFqn(fqn)) {
        if (sameDecl(rec)) {
          return {
            confidence: "resolved-config", via: "direct", specifier: text,
            chain: [stepFrom(path, "import", { specifier: text, targetFile: rec.file, sourceName: rec.decl.name, localName: segs[0] ?? text })],
            localName: segs[0] ?? text,
          };
        }
      }
    }
    return null;
  }

  function callersOfBindingImpl(targetFileRaw: string, exportedName: string, _options: ImporterQueryOptions): CallerEntry[] {
    void _options;
    const targetFile = normalizeWorkspacePath(targetFileRaw) ?? targetFileRaw;
    if (!fileSet.has(targetFile)) return [];
    const target = targetInfoFor(targetFile, exportedName);
    if (target === null) return [];
    const out: CallerEntry[] = [];

    for (const path of keptPaths) {
      const g = graphs.get(path) as FileGraphML;
      const importTargets = resolvedImportTargetsOf(path);
      const hasImportToTarget = importTargets.files.has(targetFile) || importTargets.files.has(target.originFile) ||
        [...importTargets.files].some((f) => samePackageGroup(f, targetFile) || samePackageGroup(f, target.originFile));
      for (const call of g.facts.calls) {
        const calleeKind: CallerEntry["calleeKind"] = call.kind === "new" ? "new" : (call.kind as string) === "tagged-template" ? "tagged-template" : "call";
        const prop = call.calleePropertyName;
        const base = call.calleeBaseName;
        let matched: { confidence: ResolverConfidence; via: "direct" | "re-export"; specifier: string; chain: ProvenanceStep[]; localName: string } | null = null;

        if (matched === null && g.lang === "php") {
          matched = phpCallerMatch(path, call, target);
        }
        const plainName = prop === null ? base : null;
        if (plainName !== null) {
          const trace = resolveLocalTop(path, plainName);
          if (trace.status === "resolved" && originMatchesTarget(trace.origin, target, exportedName)) {
            const firstStep = trace.chain[0];
            matched = {
              confidence: finalize(trace, path, plainName).confidence,
              via: firstStep?.targetFile !== undefined && firstStep.targetFile !== trace.origin?.file && siteChainHasReexport(trace.chain) ? "re-export" : "direct",
              specifier: firstStep?.specifier ?? "",
              chain: trace.chain,
              localName: plainName,
            };
          }
        }
        if (matched === null && prop !== null && base !== null) {
          // self/this method calls inside the declaring type.
          if (base === "self" || base === "this") {
            const enclosingDecl = call.enclosingName !== null ? chooseDecl(g.declsByName.get(call.enclosingName) ?? [])[0] : undefined;
            const typeName = enclosingDecl?.decl.enclosingName ?? null;
            const targetDecl = target.declRec?.decl;
            if (path === target.originFile && prop === (targetDecl?.name ?? exportedName) &&
              (typeName === null || targetDecl === undefined || targetDecl.enclosingName === null || targetDecl.enclosingName === typeName)) {
              matched = { confidence: "verified-syntax", via: "direct", specifier: "", chain: [declStep(target.declRec as DeclRec)], localName: base };
            }
          }
        }
        if (matched === null && prop !== null && base !== null && base !== "self" && base !== "this") {
          const baseTrace = resolveLocalTop(path, base);
          if (baseTrace.status === "resolved" && baseTrace.origin !== undefined) {
            const origin = baseTrace.origin;
            const isModuleOrNamespace = origin.kind === "namespace" || origin.kind === "named";
            const originDeclRec = origin.file !== path ? declCandidatesInFiles([origin.file], origin.name ?? "", () => true)[0] : undefined;
            const isTypeOrigin = originDeclRec !== undefined && TYPE_KINDS.has(originDeclRec.decl.kind);
            if (isModuleOrNamespace || isTypeOrigin) {
              const propTrace = traceExportTop(origin.file, prop).status === "resolved"
                ? traceExportTop(origin.file, prop)
                : (() => {
                    const recs = declCandidatesInFiles(packagePeerFiles(origin.file), prop, () => true);
                    const chosen = chooseDecl(recs);
                    return chosen.length === 1 ? declTrace(chosen[0] as DeclRec, prop) : null;
                  })();
              if (propTrace !== null && propTrace.status === "resolved" && originMatchesTarget(propTrace.origin, target, exportedName)) {
                const chain = [...baseTrace.chain, ...propTrace.chain];
                matched = {
                  confidence: finalize(propTrace, path, prop).confidence,
                  via: siteChainHasReexport(chain) ? "re-export" : "direct",
                  specifier: baseTrace.chain[0]?.specifier ?? "",
                  chain,
                  localName: base,
                };
              }
            }
          }
        }
        if (matched === null && call.calleeText.includes("::")) {
          const segments = call.calleeText.split("::").map((s) => s.trim()).filter((s) => s !== "");
          const member = segments[segments.length - 1] ?? prop;
          if (member !== null && member !== undefined && member === (target.declRec?.decl.name ?? exportedName)) {
            const before = segments.slice(0, -1);
            const declNameOk = target.declRec !== undefined &&
              (before.includes(target.declRec.decl.enclosingName ?? "") || before.includes(target.originName ?? ""));
            const sameFile = path === target.originFile;
            const sameCrate = g.lang === "rust" && graphs.get(target.originFile)?.lang === "rust" &&
              (before[0] === "crate" || before[0] === "self" || before[0] === "super" || hasImportToTarget ||
                crateRootDirOf(path) === crateRootDirOf(target.originFile));
            if (declNameOk && (sameFile || hasImportToTarget || sameCrate)) {
              const site = importTargets.siteByFile.get(target.originFile) ?? importTargets.siteByFile.get(targetFile);
              matched = {
                confidence: "resolved-config", via: "direct",
                specifier: site?.stmt.specifier ?? "",
                chain: site ? [stmtStep(path, "import", site.stmt, { targetFile: target.originFile, sourceName: exportedName, localName: base })] : [],
                localName: base ?? call.calleeText,
              };
            }
          }
        }
        if (matched === null && prop !== null && base !== null) {
          // Generic member call: only with a proven import relationship to
          // the target and no contradictory local type for the base.
          const targetDeclName = target.declRec?.decl.name ?? target.originName ?? exportedName;
          if (prop === targetDeclName && hasImportToTarget && !(base === "self" || base === "this")) {
            const baseDecls = g.declsByName.get(base) ?? [];
            const baseIsType = baseDecls.some((r) => TYPE_KINDS.has(r.decl.kind));
            const baseTrace = resolveLocalTop(path, base);
            const baseResolvesElsewhere = baseTrace.status === "resolved" && baseTrace.origin !== undefined &&
              baseTrace.origin.file !== target.originFile && !samePackageGroup(baseTrace.origin.file, target.originFile) &&
              baseDecls.some((r) => TYPE_KINDS.has(r.decl.kind));
            // A capitalised receiver that does not trace to the target
            // origin is an external class (`[NSNull null]`, `[JSON kink]`),
            // never an instance of the target: abstain here and let the
            // owner-type structural rule below decide class receivers.
            const capitalizedExternal = /^[A-Z_]/.test(base) && !(baseTrace.status === "resolved" && baseTrace.origin?.file === target.originFile) && base !== (target.declRec?.decl.enclosingName ?? "");
            if (!baseIsType && !baseResolvesElsewhere && !capitalizedExternal) {
              const site = importTargets.siteByFile.get(target.originFile) ?? importTargets.siteByFile.get(targetFile) ??
                [...importTargets.siteByFile.values()][0];
              matched = {
                confidence: "textual-candidate", via: "direct",
                specifier: site?.stmt.specifier ?? "",
                chain: site ? [stmtStep(path, "import", site.stmt, { targetFile: target.originFile, sourceName: prop, localName: base })] : [],
                localName: base,
              };
            }
          }
          if (matched === null && (base === "self" || base === "this") && hasImportToTarget && prop === (target.declRec?.decl.name ?? exportedName)) {
            const site = importTargets.siteByFile.get(target.originFile) ?? importTargets.siteByFile.get(targetFile);
            if (site) {
              matched = {
                confidence: "textual-candidate", via: "direct", specifier: site.stmt.specifier ?? "",
                chain: [stmtStep(path, "import", site.stmt, { targetFile: target.originFile, sourceName: prop, localName: base })],
                localName: base,
              };
            }
          }
        }
        // Structural owner/plain matching for the WASM languages (T22
        // parity): same-module/package static member calls
        // (`Utils.calculateArea()`), Erlang remote calls (`utils:capitalize`),
        // Razor component calls (`@Greeter.Greet()`), Terraform `var.*`
        // references, instance calls whose method is unique in the
        // visibility group, Dart library-import plain calls, R package
        // functions after library(), and COBOL CALL "PROGRAM". Every rule
        // requires the target declaration itself plus unique-owner evidence
        // in the snapshot; ambiguous or shadowed names abstain (precision
        // over recall) instead of guessing.
        if (matched === null && target.declRec !== undefined && (MULTILANG_WASM_GRAMMARS.has(g.lang ?? "") || g.lang === "razor")) {
          const tdecl = target.declRec.decl;
          const ciLang = g.lang === "vbnet" || g.lang === "cobol" || g.lang === "pascal";
          const eqName = (a: string | null, b: string | null): boolean => a !== null && b !== null && (ciLang ? a.toLowerCase() === b.toLowerCase() : a === b);
          const site = importTargets.siteByFile.get(target.originFile) ?? importTargets.siteByFile.get(targetFile);
          const importsTargetOrSibling = hasImportToTarget || [...importTargets.files].some((f) => samePackageGroup(f, target.originFile) || samePackageGroup(f, targetFile));
          // SwiftPM: Sources/<Module>/ files form the <Module> target, so a
          // file importing that module (`import Logging`, incl. @testable)
          // sees the target even across the Tests/ boundary.
          const swiftModuleDir = basenamePosix(dirnamePosix(target.originFile));
          const swiftModuleVisible = g.lang === "swift" && g.stmts.some((s) => s.kind === "import" && (s.specifier === swiftModuleDir || s.bindings.some((b) => b.localName === swiftModuleDir || b.sourceName === swiftModuleDir)));
          const objcVisible = g.lang === "objc" && objcHeaderChainReaches(path, target.originFile);
          const groupOk = path === target.originFile || samePackageGroup(path, target.originFile) || dirnamePosix(path) === dirnamePosix(target.originFile) || importsTargetOrSibling || swiftModuleVisible || objcVisible;
          const chainForLocal = (localName: string): ProvenanceStep[] => site !== undefined
            ? [stmtStep(path, "import", site.stmt, { targetFile: target.originFile, sourceName: tdecl.name, localName })]
            : [declStep(target.declRec as DeclRec)];
          if (prop !== null && base !== null && eqName(prop, tdecl.name ?? exportedName)) {
            let evidence: "owner-type" | "owner-module" | "owner-component-file" | "owner-var" | null = null;
            if (eqName(base, tdecl.enclosingName)) evidence = "owner-type";
            else if (g.lang === "erlang" && eqName(base, graphs.get(target.originFile)?.packageName ?? null)) evidence = "owner-module";
            else if (g.lang === "razor" && base === stemOf(target.originFile)) evidence = "owner-component-file";
            else if (g.lang === "terraform" && base === "var" && tdecl.kind === "variable") evidence = "owner-var";
            if (evidence !== null) {
              const owners = new Set<string>();
              for (const p of sortedKept) {
                const pg = graphs.get(p);
                if (pg === undefined) continue;
                for (const r of pg.decls) {
                  if (!eqName(r.decl.name, prop)) continue;
                  if (evidence === "owner-type" && eqName(r.decl.enclosingName, base)) owners.add(p);
                  else if (evidence === "owner-module" && eqName(pg.packageName, base)) owners.add(p);
                  else if (evidence === "owner-component-file" && stemOf(p) === base) owners.add(p);
                  else if (evidence === "owner-var" && r.decl.kind === "variable") owners.add(p);
                }
              }
              const visible = evidence === "owner-module" ? true : groupOk;
              if (visible && owners.size === 1 && owners.has(target.originFile)) {
                matched = { confidence: "resolved-config", via: "direct", specifier: site?.stmt.specifier ?? "", chain: chainForLocal(base), localName: base };
              }
            }
            if (matched === null) {
              const baseDecls = g.declsByName.get(base) ?? [];
              const baseIsInstance = baseDecls.some((r) => r.decl.kind === "variable" || r.decl.kind === "property" || r.decl.kind === "field");
              // A capitalised receiver with no local declaration is a class
              // receiver, not an instance: `[NSNull null]` must never bind
              // to EXTNil's `null` (class receivers bind via owner-type).
              const objcInstance = g.lang === "objc" && importsTargetOrSibling && baseDecls.length === 0 && !/^[A-Z_]/.test(base);
              // Kotlin/Scala extension functions are top-level declarations
              // invoked on a receiver of the extended type (`x.escape()`);
              // the receiver name is neither the owner type nor necessarily
              // a local declaration, so a unique snapshot-wide extension
              // declaration in visibility range is the evidence (guarded
              // again by the uniqueness check below). Only a REAL extension
              // declaration may bind this way: Kotlin `fun Receiver.name(`
              // (a dot before the name in the `fun` head) or Scala
              // `extension (...) def name`. An ordinary top-level function
              // (`fun normalize()`) is NOT an extension, so an external
              // receiver's same-named method must never bind to it.
              const isRealExtensionDecl = ((): boolean => {
                if (tdecl.enclosingName !== null || (tdecl.kind !== "function" && tdecl.kind !== "method")) return false;
                const headText = tdecl.text.length > 0 ? tdecl.text : tdecl.signature;
                const declName = tdecl.name;
                if (declName === null) return false;
                if (g.lang === "kotlin") {
                  const funHead = /\bfun\b[^;{=]*/.exec(headText)?.[0] ?? "";
                  const at = funHead.lastIndexOf(declName);
                  return at > 0 && funHead.slice(0, at).includes(".");
                }
                if (g.lang === "scala") {
                  return /\bextension\s*\(/.test(headText.slice(0, headText.indexOf(declName) + declName.length));
                }
                return false;
              })();
              const extensionTarget = isRealExtensionDecl;
              if ((baseIsInstance || objcInstance || extensionTarget) && groupOk) {
                const groupFiles = new Set<string>([path, target.originFile, ...packagePeerFiles(target.originFile), ...packagePeerFiles(path)]);
                for (const p of sortedKept) {
                  if (dirnamePosix(p) === dirnamePosix(target.originFile) || dirnamePosix(p) === dirnamePosix(path)) groupFiles.add(p);
                }
                const hits = new Set<string>();
                for (const p of groupFiles) {
                  const pg = graphs.get(p);
                  if (pg === undefined) continue;
                  for (const r of pg.decls) {
                    if (eqName(r.decl.name, prop) && (r.decl.kind === "method" || r.decl.kind === "function")) hits.add(`${p}#${String(r.decl.range.startUtf16)}`);
                  }
                }
                const only = [...hits][0];
                let extensionUnique = true;
                if (extensionTarget && !baseIsInstance && !objcInstance) {
                  extensionUnique = false;
                  const everywhere = new Set<string>();
                  for (const p of sortedKept) {
                    const pg = graphs.get(p);
                    if (pg === undefined) continue;
                    for (const r of pg.decls) {
                      if (eqName(r.decl.name, prop) && (r.decl.kind === "method" || r.decl.kind === "function")) everywhere.add(`${p}#${String(r.decl.range.startUtf16)}`);
                    }
                  }
                  extensionUnique = everywhere.size === 1 && [...everywhere][0] === only;
                }
                if (extensionUnique && hits.size === 1 && only !== undefined && only.startsWith(`${target.originFile}#`)) {
                  matched = { confidence: "resolved-config", via: "direct", specifier: site?.stmt.specifier ?? "", chain: chainForLocal(base), localName: base };
                }
              }
            }
            // Solidity `using SafeMath for uint;` makes the library's
            // functions callable in dot notation on any uint receiver,
            // including chained results (`rootK.mul(5).add(...)`): the
            // using-for directive naming the target's library plus a
            // unique library declaration for the property is the evidence.
            if (matched === null && g.lang === "solidity" && tdecl.enclosingName !== null && path !== target.originFile) {
              const content = contentByPath.get(path) ?? "";
              const usingLibs = new Set<string>();
              for (const m of content.matchAll(/\busing\s+([A-Za-z_][\w]*)\s+for\b/g)) usingLibs.add(m[1] as string);
              if (usingLibs.has(tdecl.enclosingName)) {
                const baseDecls = g.declsByName.get(base) ?? [];
                const baseIsType = baseDecls.some((r) => TYPE_KINDS.has(r.decl.kind));
                const hits = new Set<string>();
                for (const p of sortedKept) {
                  const pg = graphs.get(p);
                  if (pg === undefined) continue;
                  for (const r of pg.decls) {
                    if (eqName(r.decl.name, prop) && r.decl.enclosingName !== null && usingLibs.has(r.decl.enclosingName)) hits.add(`${p}#${String(r.decl.range.startUtf16)}`);
                  }
                }
                const onlyHit = [...hits][0];
                if (!baseIsType && hits.size === 1 && onlyHit !== undefined && onlyHit.startsWith(`${target.originFile}#`)) {
                  matched = { confidence: "resolved-config", via: "direct", specifier: site?.stmt.specifier ?? "", chain: chainForLocal(base), localName: base };
                }
              }
            }
            // Nix attribute access (`naersk.buildPackage { ... }`): the base
            // is a local binding assigned from `pkgs.callPackage <target>`
            // (readme.nix shape) or any callPackage application, and the
            // attribute name is declared exactly once in the snapshot.
            if (matched === null && g.lang === "nix" && tdecl.enclosingName === null && (tdecl.kind === "variable" || tdecl.kind === "function" || tdecl.kind === "method")) {
              const baseRecs = g.declsByName.get(base) ?? [];
              const baseText = baseRecs.map((r) => r.decl.text).join("\n");
              const strongRef = baseText.includes(basenamePosix(target.originFile));
              const callPackageAssign = /\bcallPackage\b/.test(baseText);
              const uniqFiles = new Set<string>();
              for (const p of sortedKept) {
                const pg = graphs.get(p);
                if (pg === undefined) continue;
                for (const r of pg.decls) if (eqName(r.decl.name, prop) && (r.decl.kind === "variable" || r.decl.kind === "function" || r.decl.kind === "method")) uniqFiles.add(p);
              }
              if (baseRecs.length > 0 && (strongRef || callPackageAssign) && uniqFiles.size === 1 && uniqFiles.has(target.originFile)) {
                matched = { confidence: "resolved-config", via: "direct", specifier: site?.stmt.specifier ?? "", chain: chainForLocal(base), localName: base };
              }
            }
            // R qualified calls bind only to their own package: `pkg::fn`
            // requires pkg === the target function's owning package; any
            // other qualifier (stats::median, alphapkg::betaOnly) never binds.
            if (matched === null && g.lang === "r" && tdecl.kind === "function" && path !== target.originFile && !rAmbiguousPackages.has(base) && rOwningPackageName(target.originFile) === base) {
              const shadow = (g.declsByName.get(prop) ?? []).length > 0;
              const uniqFiles = new Set<string>();
              for (const p of sortedKept) {
                const pg = graphs.get(p);
                if (pg === undefined) continue;
                for (const r of pg.decls) if (eqName(r.decl.name, prop) && r.decl.kind === "function") uniqFiles.add(p);
              }
              if (!shadow && uniqFiles.size === 1 && uniqFiles.has(target.originFile)) {
                matched = { confidence: "textual-candidate", via: "direct", specifier: base, chain: [declStep(target.declRec as DeclRec)], localName: base };
              }
            }
          }
          if (matched === null && prop === null && base !== null && eqName(base, tdecl.name ?? exportedName)) {
            if (g.lang === "dart" && tdecl.enclosingName === null && path !== target.originFile && hasImportToTarget) {
              const named = g.declsByName.get(base) ?? [];
              const topShadow = named.some((r) => r.decl.enclosingName === null && r.file !== target.originFile);
              const encDecl = call.enclosingName !== null ? chooseDecl(g.declsByName.get(call.enclosingName) ?? [])[0] : undefined;
              const encType = encDecl?.decl.enclosingName ?? null;
              const instShadow = encType !== null && named.some((r) => r.decl.enclosingName === encType);
              if (!topShadow && !instShadow) {
                matched = { confidence: "resolved-config", via: "direct", specifier: site?.stmt.specifier ?? "", chain: chainForLocal(base), localName: base };
              }
            } else if (g.lang === "r" && tdecl.kind === "function" && path !== target.originFile) {
              // Provenance: SOME library()/require() is not proof — only
              // loading the TARGET's owning (DESCRIPTION-declared) package,
              // or a resolved source()/import edge to this target, binds.
              const hasWorkspaceLoad = rLoadsOwningPackage(path, target.originFile) || hasImportToTarget || rSamePackageTestFile(path, target.originFile);
              const shadow = (g.declsByName.get(base) ?? []).length > 0;
              const uniqFiles = new Set<string>();
              for (const p of sortedKept) {
                const pg = graphs.get(p);
                if (pg === undefined) continue;
                for (const r of pg.decls) if (eqName(r.decl.name, base) && r.decl.kind === "function") uniqFiles.add(p);
              }
              if (hasWorkspaceLoad && !shadow && uniqFiles.size === 1 && uniqFiles.has(target.originFile)) {
                matched = { confidence: "textual-candidate", via: "direct", specifier: "", chain: [declStep(target.declRec as DeclRec)], localName: base };
              }
            } else if (g.lang === "razor" && tdecl.enclosingName === null && path !== target.originFile && stemOf(target.originFile) === base) {
              // `<Child />` component usage: the PascalCase tag names the
              // file-stem component; bind only when the stem is unique in
              // the snapshot and the caller declares no shadow of its own.
              const uniqFiles = new Set<string>();
              for (const p of sortedKept) {
                if (stemOf(p) !== base) continue;
                const pg = graphs.get(p);
                if (pg !== undefined && pg.decls.some((r) => eqName(r.decl.name, base))) uniqFiles.add(p);
              }
              const shadow = (g.declsByName.get(base) ?? []).some((r) => r.file !== target.originFile);
              if (!shadow && uniqFiles.size === 1 && uniqFiles.has(target.originFile)) {
                matched = { confidence: "resolved-config", via: "direct", specifier: site?.stmt.specifier ?? "", chain: chainForLocal(base), localName: base };
              }
            } else if (g.lang === "cobol" && tdecl.kind === "module" && path !== target.originFile) {
              const uniqFiles = new Set<string>();
              for (const p of sortedKept) {
                const pg = graphs.get(p);
                if (pg === undefined) continue;
                for (const r of pg.decls) if (eqName(r.decl.name, base) && r.decl.kind === "module") uniqFiles.add(p);
              }
              const shadow = g.decls.some((r) => eqName(r.decl.name, base) && r.decl.kind === "module");
              if (!shadow && uniqFiles.size === 1 && uniqFiles.has(target.originFile)) {
                matched = { confidence: "resolved-config", via: "direct", specifier: "", chain: [declStep(target.declRec as DeclRec)], localName: base };
              }
            }
          }
        }
        if (matched !== null) {
          out.push({
            file: path,
            localName: matched.localName,
            calleeText: call.calleeText,
            calleeKind,
            enclosingName: call.enclosingName,
            range: call.range,
            via: matched.via,
            confidence: matched.confidence,
            specifier: matched.specifier,
            chain: matched.chain,
          });
        }
      }
    }
    out.sort((a, b) => a.file.localeCompare(b.file) || a.range.startUtf16 - b.range.startUtf16 || a.calleeText.localeCompare(b.calleeText));
    const seen = new Set<string>();
    return out.filter((e) => {
      const key = `${e.file}#${e.range.startUtf16}#${e.calleeText}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function siteChainHasReexport(chain: readonly ProvenanceStep[]): boolean {
    return chain.some((s) => s.via === "re-export" || s.via === "star-re-export" || s.via === "namespace-re-export" || s.via === "local-export");
  }

  // ---- listExports / findExporters ----
  const listExportsCache = new Map<string, ExportEntry[]>();
  function listExportsImpl(fileRaw: string): ExportEntry[] {
    const file = normalizeWorkspacePath(fileRaw) ?? fileRaw;
    const cached = listExportsCache.get(file);
    if (cached !== undefined) return cached;
    const g = graphs.get(file);
    if (g === undefined) { listExportsCache.set(file, []); return []; }
    const out: ExportEntry[] = [];
    for (const name of g.exportsByName.keys()) {
      const records = g.exportsByName.get(name) as ExportRec[];
      const record = records[0] as ExportRec;
      const trace = finalize(traceExportTop(file, name), file, name);
      out.push({
        file,
        exportedName: name,
        sourceName: record.sourceName,
        localName: record.localName,
        isTypeOnly: trace.isTypeOnly,
        isReExport: record.isReExport,
        status: trace.status,
        confidence: trace.confidence,
        ...(trace.reason !== undefined ? { reason: trace.reason } : {}),
        ...(trace.origin !== undefined ? { origin: trace.origin } : {}),
        ...(trace.declaration !== undefined ? { declaration: trace.declaration } : {}),
        chain: trace.chain,
        ...(record.stmt !== undefined ? { statementText: record.stmt.text, statementRange: record.stmt.range }
          : record.decl !== undefined ? { statementText: record.decl.decl.text, statementRange: record.decl.decl.range } : {}),
      });
    }
    listExportsCache.set(file, out);
    return out;
  }

  // ---- unresolved inventory ----
  function buildUnresolved(): UnresolvedEntry[] {
    const entries: UnresolvedEntry[] = [];
    const seen = new Set<string>();
    const push = (entry: UnresolvedEntry): void => {
      const key = [entry.file, entry.kind, entry.specifier, entry.sourceName, entry.localName, entry.exportedName, entry.reason].join("\u0000");
      if (seen.has(key)) return;
      seen.add(key);
      entries.push(entry);
    };
    for (const path of keptPaths) {
      const g = graphs.get(path) as FileGraphML;
      // Rust: calls inside non-evaluating macro invocations are not mined by
      // the syntax extractor and could invisibly call anything, so each such
      // invocation is an opaque unresolved fact — scoped coverage stays
      // partial instead of claiming complete-within-scope over them.
      if (g.lang === "rust") {
        for (const call of g.facts.calls) {
          if (call.kind !== "macro") continue;
          const macroName = call.calleeText.replace(/!$/, "").split("::").pop() ?? "";
          if (RUST_EVALUATING_MACROS.has(macroName)) continue;
          push({
            file: path, kind: "binding", specifier: null,
            sourceName: macroName === "" ? null : macroName, localName: call.calleeBaseName,
            exportedName: null, status: "unresolved", reason: "opaque-macro-call",
            confidence: "unresolved", statementText: call.text, statementRange: call.range,
          });
        }
      }
      for (const stmt of g.stmts) {
        if (stmt.kind === "package") continue;
        const isReExportStmt = stmt.isReExport || (g.lang === "python" && basenamePosix(path) === "__init__.py" && stmt.isFromImport);
        if (stmt.specifier === null) {
          push({
            file: path, kind: isReExportStmt ? "re-export" : "import", specifier: null,
            sourceName: stmt.bindings[0]?.sourceName ?? null, localName: stmt.bindings[0]?.localName ?? null,
            exportedName: null, status: "unresolved", reason: stmt.partial ? "dynamic-specifier" : "missing-specifier",
            confidence: "unresolved", statementText: stmt.text, statementRange: stmt.range,
          });
          continue;
        }
        const resolution = stmtResolution(path, stmt);
        if (resolution.status === "external") continue;
        if (resolution.status !== "resolved" || resolution.targetFile === undefined) {
          push({
            file: path, kind: isReExportStmt ? "re-export" : "import", specifier: stmt.specifier,
            sourceName: stmt.bindings[0]?.sourceName ?? null, localName: stmt.bindings[0]?.localName ?? null,
            exportedName: exportedNameForUnresolved(g, stmt),
            status: resolution.status === "ambiguous" ? "ambiguous" : "unresolved",
            reason: resolution.reason ?? "module-unresolved", confidence: "unresolved",
            statementText: stmt.text, statementRange: stmt.range,
          });
          continue;
        }
        // Resolved module: verify named bindings actually trace.
        for (const binding of stmt.bindings) {
          if (binding.category === "wildcard" || binding.category === "side-effect" || binding.category === "package" || binding.category === "module") continue;
          if (binding.localName === null || binding.localName === "_") continue;
          const trace = resolveLocalTop(path, binding.localName);
          if (trace.status !== "resolved") {
            push({
              file: path, kind: "binding", specifier: stmt.specifier,
              sourceName: binding.sourceName, localName: binding.localName, exportedName: binding.exportedName,
              status: trace.status === "ambiguous" ? "ambiguous" : "unresolved",
              reason: trace.reason ?? "export-not-found", confidence: "unresolved",
              statementText: stmt.text, statementRange: stmt.range,
            });
          }
        }
        if (isReExportStmt) {
          for (const rec of g.exportsByName.values()) {
            for (const record of rec) {
              if (!record.isReExport || record.stmt !== stmt) continue;
              const trace = finalize(traceExportTop(path, record.exportedName), path, record.exportedName);
              if (trace.status !== "resolved") {
                push({
                  file: path, kind: "re-export", specifier: stmt.specifier,
                  sourceName: record.sourceName, localName: record.localName, exportedName: record.exportedName,
                  status: trace.status === "ambiguous" ? "ambiguous" : "unresolved",
                  reason: trace.reason ?? "export-not-found", confidence: "unresolved",
                  statementText: stmt.text, statementRange: stmt.range,
                });
              }
            }
          }
        }
      }
    }
    entries.sort((a, b) =>
      a.file.localeCompare(b.file) ||
      (a.statementRange?.startUtf16 ?? 0) - (b.statementRange?.startUtf16 ?? 0) ||
      (a.sourceName ?? "").localeCompare(b.sourceName ?? "") ||
      (a.localName ?? "").localeCompare(b.localName ?? ""));
    if (entries.some((e) => e.reason === "export-cycle")) {
      noteLimit("re-export cycles detected in the snapshot; cyclic bindings are reported unresolved");
    }
    return entries;
  }

  function exportedNameForUnresolved(g: FileGraphML, stmt: NormStmt): string | null {
    if (!stmt.isReExport && !(g.lang === "python" && basenamePosix(g.path) === "__init__.py")) return null;
    for (const records of g.exportsByName.values()) {
      for (const r of records) if (r.stmt === stmt) return r.exportedName;
    }
    return null;
  }

  const unresolved = buildUnresolved();
  const frozenLimits = [...limits];

  const graph: ResolverGraph = {
    files: [...keptPaths],
    invalidPaths,
    limits: frozenLimits,
    unresolved,
    resolveModule(fromFile, specifier) {
      return resolveModuleInternal(fromFile, specifier);
    },
    lookupPackageExport(specifier, fromFile = null) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        return { specifier, fromFile, status: "invalid", reason: "invalid-package-specifier", confidence: "unresolved", limits: ["lookupPackageExport expects a bare package specifier"] };
      }
      // JS-style package.json lookup when a matching package is in the snapshot.
      const slash = specifier.indexOf("/");
      const scoped = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : slash === -1 ? specifier : specifier.slice(0, slash);
      const bucket = pkgsByName.get(scoped) ?? pkgsByName.get(specifier) ?? [];
      if (bucket.length === 1) {
        const record = bucket[0] as PkgRecordML;
        const subpath = specifier.slice(scoped.length).replace(/^\//, "");
        const entry = jsPackageEntry(record, subpath);
        if (entry !== null) {
          const hit = firstExisting([entry, `${entry}.js`, `${entry}.ts`, `${entry}/index.js`, `${entry}/index.ts`]);
          if (hit.status === "resolved" && hit.targetFile !== undefined) {
            return resolvedRes(specifier, fromFile, hit.targetFile, "package", hit.candidates);
          }
          return unresolvedRes(specifier, fromFile, "missing-file", [`package "${scoped}" entry "${entry}" is not in the snapshot`], "package");
        }
      }
      const attempt = resolveModuleInternal(fromFile, specifier);
      if (attempt.status === "resolved") return attempt;
      if (attempt.status === "ambiguous" || attempt.status === "external") return attempt;
      if (!specifier.includes("/") && !specifier.includes(".") && !specifier.includes("::")) {
        return unresolvedRes(specifier, fromFile, "package-not-found", [`package "${specifier}" is not in the supplied snapshot`], "package");
      }
      return attempt;
    },
    packages() {
      const out = allPkgs
        .filter((r) => r.name !== null)
        .map((r) => ({ name: r.name as string, packageJsonPath: r.packageJsonPath, directory: r.dir }));
      out.sort((a, b) => a.name.localeCompare(b.name) || a.packageJsonPath.localeCompare(b.packageJsonPath));
      return out;
    },
    fileInfo(file) {
      const normalized = normalizeWorkspacePath(file) ?? file;
      const g = graphs.get(normalized);
      if (g === undefined) return undefined;
      return { path: normalized, parseStatus: g.facts.parseStatus, grammar: g.facts.grammar };
    },
    resolveBinding(file, localName) {
      const normalized = normalizeWorkspacePath(file) ?? file;
      return finalize(resolveLocalTop(normalized, localName), normalized, localName);
    },
    traceExport(file, exportedName) {
      const normalized = normalizeWorkspacePath(file) ?? file;
      return finalize(traceExportTop(normalized, exportedName), normalized, exportedName);
    },
    listExports(file) {
      return listExportsImpl(file);
    },
    importersOfFile(targetFile, options = {}) {
      return collectImporters(targetFile, null, options);
    },
    importersOfBinding(targetFile, exportedName, options = {}) {
      return collectImporters(targetFile, exportedName, options);
    },
    callersOfBinding(targetFile, exportedName, options = {}) {
      return callersOfBindingImpl(targetFile, exportedName, options);
    },
    findExporters(targetFile, exportedName?) {
      const normalizedTarget = normalizeWorkspacePath(targetFile) ?? targetFile;
      const out: ExportEntry[] = [];
      for (const path of keptPaths) {
        for (const entry of listExportsImpl(path)) {
          if (entry.status !== "resolved" || entry.origin === undefined) continue;
          if (entry.origin.file !== normalizedTarget && !samePackageGroup(entry.origin.file, normalizedTarget)) continue;
          if (exportedName !== undefined && entry.origin.name !== exportedName && entry.origin.exportedName !== exportedName && entry.exportedName !== exportedName) continue;
          if (!out.some((e) => e.file === entry.file && e.exportedName === entry.exportedName)) out.push(entry);
        }
      }
      out.sort((a, b) => a.file.localeCompare(b.file) || a.exportedName.localeCompare(b.exportedName));
      return out;
    },
  };
  return graph;
}

function jsPackageEntry(record: { dir: string; manifest: Record<string, unknown> | null }, subpath: string): string | null {
  const manifest = record.manifest;
  if (manifest === null) return null;
  const pick = (value: unknown): string | null => {
    if (typeof value === "string") return value;
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const obj = value as Record<string, unknown>;
      for (const key of ["import", "default", "require", "types"]) {
        const inner = pick(obj[key]);
        if (inner !== null) return inner;
      }
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const inner = pick(item);
        if (inner !== null) return inner;
      }
    }
    return null;
  };
  let target: string | null = null;
  if ("exports" in manifest) {
    const exportsField = manifest["exports"];
    if (subpath === "") target = pick(exportsField);
    else if (typeof exportsField === "object" && exportsField !== null && !Array.isArray(exportsField)) {
      const obj = exportsField as Record<string, unknown>;
      target = pick(obj[`./${subpath}`]) ?? pick(obj[subpath]);
    }
  }
  if (target === null && subpath === "") {
    target = typeof manifest["module"] === "string" ? manifest["module"] : typeof manifest["main"] === "string" ? manifest["main"] : null;
  }
  if (target === null) return null;
  const clean = target.replace(/^\.\//, "");
  return record.dir === "" ? clean : `${record.dir}/${clean}`;
}

