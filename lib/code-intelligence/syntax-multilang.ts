/**
 * CIE multi-language syntax facts extractor (T7 first multi-language slice, S2-S3/S5):
 * declarations, complete import-like statements, and call sites for the 13 non-JS/TS
 * grammars of the shared registry (python, rust, go, java, c, cpp, csharp, ruby, lua,
 * bash, json, yaml, php), plus T22 SFC grammars (vue/svelte/astro: script/frontmatter
 * blocks delegated to the TS/JS extractor in `./syntax.ts` with ranges remapped to the
 * original file; template/style are never parsed as code), custom file-level
 * grammars (xml/properties/liquid/twig: bounded textual scans, no AST backend),
 * and the 18 real tree-sitter WASM grammars of `./wasm-syntax.ts` (arkts, swift,
 * kotlin, dart, pascal, scala, luau, objc, r, solidity, nix, cfml, cfscript,
 * cfquery, cobol, vbnet, erlang, terraform — actual AST walks, probed node
 * tables; the bounded lexical extractor survives only as a labelled fallback
 * when a WASM grammar cannot be loaded/parsed in this process). JS/TS/TSX/JSX
 * stay in `./syntax.ts`; this module imports nothing from `lib/pi/`
 * (lib-core isolation) and talks to `@ast-grep/napi` directly.
 *
 * Fact honesty, per language:
 * - Statements are COMPLETE source statements (multiline blocks included), never line
 *   fragments. `kind` is language-appropriate (`import`/`include`/`require`/`use`/
 *   `package`/`source`/`export`). No semantic resolution is claimed: Go package names
 *   are not guessed from import paths (unnamed imports carry `partial: true` and a null
 *   local binding), Ruby/Lua `require` with a non-literal argument is `partial` with a
 *   null specifier, and Rust glob `use` reports `isNamespace` + `partial`.
 * - A parenthesized Go `import (...)` block is a grouping, not one import: this module
 *   emits ONE statement per `import_spec` inside it (the spec is the complete import).
 * - Calls are syntactic callee text only. Ruby bare identifiers (`helper` with no
 *   receiver/arguments) are references, not `call` nodes, and are not call facts.
 *   Rust `macro_invocation` token trees: calls inside the well-known evaluating
 *   macros (`println!`, `format!`, `vec!`, … — see `RUST_EVALUATING_MACROS`) are
 *   extracted from the syntactic `identifier(token_tree)` shapes in the token
 *   stream (never from string literals); every other macro invocation stays
 *   opaque — its token tree is not mined, a limit reason is recorded, and the
 *   multilang resolver reports it as an unresolved `opaque-macro-call` so
 *   caller coverage can never claim complete over macro-generated code.
 * - JSON/YAML have no imports/declarations/calls. They parse `ok` and expose only
 *   `topLevelKeys` (top-level object keys with the value kind) as structural facts.
 *   A top-level JSON array / YAML sequence yields no keys (documented, not an error).
 * - Bash emits one `command` call fact per simple command (excluding `source`/`.`,
 *   which are `source` statements); `export` is both a statement and a variable decl.
 * - PHP (T22): `namespace` is a `package` statement (braced namespaces also declare
 *   a `namespace`); `use` imports emit one statement per binding (group uses expand
 *   per clause, full FQN specifier, alias as local name); `require`/`include` (+`_once`)
 *   are `require`/`include` statements whose specifier is a literal string or a
 *   `__DIR__ . '/path'`/`dirname(__FILE__) . '/path'` concatenation — anything dynamic
 *   (variables, interpolation, `$_SERVER` document roots) is `partial` with a null
 *   specifier. Trait `use` inside a class body is a binding-less `use` statement.
 *   Visibility defaults to `public` (the PHP default) where no modifier is written.
 * - Any grammar `ERROR` node makes the file `parser-failure` (never a fabricated `ok`)
 *   with the ERROR line range in `errors` and a limit reason naming the suppression:
 *   orphan fragments inside an ERROR node are grammar recovery inventions (e.g. bash
 *   keywords `then`/`fi` parsed as commands) and are suppressed, complete facts
 *   outside ERROR nodes are retained, and complete body-bearing constructs inside an
 *   ERROR node (e.g. a balanced bash function definition the grammar wrapped into the
 *   ERROR) are recovered. YAML additionally recovers structurally complete
 *   top-level pairs that are direct children of a document-level ERROR (the whole
 *   document flattened by an unclosed flow collection); pairs touching an ERROR
 *   node are never emitted.
 *
 * Dynamic grammar loading and the process-wide registration constraint: `@ast-grep/napi`
 * honours only the FIRST `registerDynamicLanguage` call in a process (probed: a later
 * call naming new languages silently leaves them unregistered). The shared loader in
 * `lib/pi/tools/rewrite-ast.ts` therefore registers every dynamic grammar in one batched
 * call; this module's default loader does exactly the same (all 12, one call, cached),
 * so whichever loader runs first leaves every grammar usable and the other's ignored
 * re-registration is harmless. `ensureLanguage` then PROBES a parse instead of trusting
 * its own registration result, so a process where some other code already consumed the
 * single registration slot with a subset still reports honest `grammar-unavailable` for
 * the missing grammars. Registration is cached process-wide with the backend object;
 * no parse root is ever retained — only the backend and the probe-result cache.
 *
 * Ranges: identical contract to `./syntax.ts` — backend `Pos.index` values are UTF-16
 * code-unit offsets, recomputed here into 1-based lines and explicit UTF-8 byte offsets
 * (end-exclusive). Bounded by the 1 MiB source cap, per-kind fact caps, and text caps;
 * one file is parsed at a time (cost guard). Grammar-unavailable / parser failures /
 * oversize / unreadable inputs return labelled statuses and partial facts, never throw.
 */

import { readFile, stat } from "node:fs/promises";

import {
  extractSyntaxFactsFromSource,
  SYNTAX_MAX_FACTS_PER_KIND,
  SYNTAX_MAX_SOURCE_BYTES,
  type SyntaxAstBackend,
  type SyntaxAstNodeLike,
  type SyntaxBinding,
  type SyntaxFileFacts,
  type SyntaxParseError,
  type SyntaxParseStatus,
  type SyntaxRange,
} from "./syntax.ts";
import {
  ensureWasmGrammar,
  extractWasmSyntaxFacts,
  type WasmEnsureOptions,
} from "./wasm-syntax.ts";

export {
  ensureWasmGrammar,
  isWasmGrammarLoaded,
  preloadWasmGrammars,
  wasmSyntaxStats,
  __resetWasmSyntaxForTests,
  extractWasmSyntaxFacts,
} from "./wasm-syntax.ts";
export type { WasmEnsureOptions } from "./wasm-syntax.ts";

/** The 13 dynamic grammars this slice extracts under (mirrors the shared registry minus builtin JS/TS), plus SFC and custom file-level grammars (T22). */
export type MultilangGrammarId =
  | "python"
  | "rust"
  | "go"
  | "java"
  | "c"
  | "cpp"
  | "csharp"
  | "ruby"
  | "lua"
  | "bash"
  | "json"
  | "yaml"
  | "php"
  | "vue"
  | "svelte"
  | "astro"
  | "xml"
  | "properties"
  | "liquid"
  | "twig"
  | "arkts"
  | "razor"
  | "swift"
  | "kotlin"
  | "dart"
  | "pascal"
  | "scala"
  | "luau"
  | "objc"
  | "r"
  | "solidity"
  | "nix"
  | "cfml"
  | "cfscript"
  | "cfquery"
  | "cobol"
  | "vbnet"
  | "erlang"
  | "terraform";

/** Single-file-component grammars: script/frontmatter blocks delegate to the builtin JS/TS extractor in `./syntax.ts` (no extra grammar package). */
export const MULTILANG_SFC_GRAMMARS: ReadonlySet<string> = new Set(["vue", "svelte", "astro"]);

/** Custom file-level grammars extracted with bounded textual scans (no AST grammar, like the upstream file-level languages): xml/properties/liquid/twig. */
export const MULTILANG_CUSTOM_FILE_GRAMMARS: ReadonlySet<string> = new Set(["xml", "properties", "liquid", "twig"]);

/** Grammars delegating whole files/blocks to an installed grammar: ArkTS -> TypeScript (whole file), Razor -> C#/TS blocks. */
export const MULTILANG_TS_DELEGATED_GRAMMARS: ReadonlySet<string> = new Set(["arkts"]);

/**
 * Languages served by REAL tree-sitter WASM grammars via `./wasm-syntax.ts`
 * (T22): `web-tree-sitter` parses the actual AST; extracted facts are
 * verified-syntax when the parse has no ERROR nodes. The bounded lexical
 * extractor remains ONLY as a labelled fallback when a grammar cannot be
 * loaded/parsed in this process (textual-candidate, never an AST claim).
 */
export const MULTILANG_WASM_GRAMMARS: ReadonlySet<string> = new Set([
  "arkts", "swift", "kotlin", "dart", "pascal", "scala", "luau", "objc", "r", "solidity", "nix",
  "cfml", "cfscript", "cfquery", "cobol", "vbnet", "erlang", "terraform",
]);

/**
 * @deprecated No grammar is lexical-only any more (all 18 former lexical
 * grammars now have real WASM ASTs). Retained empty for import compatibility;
 * lexical extraction survives only as the labelled missing-grammar fallback
 * inside `extractWasmFacts` below.
 */
export const MULTILANG_LEXICAL_GRAMMARS: ReadonlySet<string> = new Set<string>();

/** Optional `@ast-grep/lang-*` package per DYNAMIC grammar (mirrors `lib/pi/tools/ast-languages.ts`; duplicated because lib core cannot import lib/pi). SFC/custom grammars have no package. */
const MULTILANG_PACKAGE_BY_GRAMMAR: Readonly<Record<string, string>> = Object.freeze({
  python: "@ast-grep/lang-python",
  rust: "@ast-grep/lang-rust",
  go: "@ast-grep/lang-go",
  java: "@ast-grep/lang-java",
  c: "@ast-grep/lang-c",
  cpp: "@ast-grep/lang-cpp",
  csharp: "@ast-grep/lang-csharp",
  ruby: "@ast-grep/lang-ruby",
  lua: "@ast-grep/lang-lua",
  bash: "@ast-grep/lang-bash",
  json: "@ast-grep/lang-json",
  yaml: "@ast-grep/lang-yaml",
  php: "@ast-grep/lang-php",
});

/** Every DYNAMIC (@ast-grep/lang-*) grammar this slice extracts under, in registry order. SFC/custom grammars need no registration. */
export const MULTILANG_GRAMMARS: readonly MultilangGrammarId[] = Object.freeze(
  Object.keys(MULTILANG_PACKAGE_BY_GRAMMAR) as MultilangGrammarId[],
);

/**
 * Rust std/core macros whose non-format arguments are evaluated expressions, so a
 * syntactic call shape inside their token tree is a defensible call fact
 * (`println!("{}", add())`). Any other macro may discard, stringify, or generate
 * code from its tokens, so calls inside it are NOT mined (see header).
 */
export const RUST_EVALUATING_MACROS: ReadonlySet<string> = Object.freeze(new Set([
  "println", "print", "eprintln", "eprint", "format", "format_args", "write", "writeln",
  "vec", "assert", "assert_eq", "assert_ne", "debug_assert", "debug_assert_eq", "debug_assert_ne",
  "panic", "todo", "unreachable", "dbg",
]));

/** Extension (lowercase, with dot) to grammar for this slice only. */
const MULTILANG_GRAMMAR_BY_EXTENSION: Readonly<Record<string, MultilangGrammarId>> = Object.freeze({
  ".py": "python",
  ".pyi": "python",
  ".rs": "rust",
  ".go": "go",
  ".java": "java",
  ".c": "c",
  ".h": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".hh": "cpp",
  ".hxx": "cpp",
  ".cs": "csharp",
  ".rb": "ruby",
  ".lua": "lua",
  ".sh": "bash",
  ".bash": "bash",
  ".json": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".php": "php",
  ".vue": "vue",
  ".svelte": "svelte",
  ".astro": "astro",
  ".xml": "xml",
  ".properties": "properties",
  ".liquid": "liquid",
  ".twig": "twig",
  ".ets": "arkts",
  ".cshtml": "razor",
  ".razor": "razor",
  ".swift": "swift",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".dart": "dart",
  ".pas": "pascal",
  ".dpr": "pascal",
  ".dpk": "pascal",
  ".lpr": "pascal",
  ".scala": "scala",
  ".sc": "scala",
  ".luau": "luau",
  ".m": "objc",
  ".mm": "objc",
  ".r": "r",
  ".sol": "solidity",
  ".nix": "nix",
  ".cfc": "cfml",
  ".cfm": "cfml",
  ".cfs": "cfscript",
  ".cfquery": "cfquery",
  ".cbl": "cobol",
  ".cob": "cobol",
  ".cobol": "cobol",
  ".cpy": "cobol",
  ".vb": "vbnet",
  ".erl": "erlang",
  ".hrl": "erlang",
  ".escript": "erlang",
  ".tf": "terraform",
  ".tfvars": "terraform",
  ".tofu": "terraform",
});

/** The grammar for one path, or `null` when outside this slice (JS/TS stays in `syntax.ts`). */
export function multilangGrammarForPath(path: string): MultilangGrammarId | null {
  const basename = path.slice(path.lastIndexOf("/") + 1);
  const dot = basename.lastIndexOf(".");
  if (dot <= 0) return null;
  return MULTILANG_GRAMMAR_BY_EXTENSION[basename.slice(dot).toLowerCase()] ?? null;
}

/** Default per-file source cap in UTF-8 bytes; larger sources are refused before parsing. */
export const MULTILANG_MAX_SOURCE_BYTES = SYNTAX_MAX_SOURCE_BYTES;

/** Per-kind fact cap; exceeding it truncates that kind and records a limit reason. */
export const MULTILANG_MAX_FACTS_PER_KIND = SYNTAX_MAX_FACTS_PER_KIND;

const MAX_ERRORS = 20;
const MAX_TEXT_CHARS = 8192;
const MAX_SIGNATURE_CHARS = 240;

/** Backend seam re-export: identical shape to `SyntaxAstBackend` in `./syntax.ts`. */
export type MultilangAstBackend = SyntaxAstBackend;
/** Loads a backend lazily, or resolves `null` when unavailable (missing optional package). */
export type MultilangBackendLoader = () => Promise<MultilangAstBackend | null>;

/** Node slice with the optional tree-sitter field accessor some adapters use. */
export interface MultilangAstNodeLike extends SyntaxAstNodeLike {
  field?(name: string): MultilangAstNodeLike | null | undefined;
}

export type MultilangStatementKind =
  | "import"
  | "export"
  | "include"
  | "require"
  | "use"
  | "package"
  | "source";

/** One COMPLETE import-like statement (multiline blocks are single facts; see header for Go). */
export interface MultilangStatementFact {
  readonly kind: MultilangStatementKind;
  /** Exact source slice of the whole statement. */
  readonly text: string;
  readonly range: SyntaxRange;
  /** Unquoted module/file specifier, or null when not syntactically present (see `partial`). */
  readonly specifier: string | null;
  readonly bindings: readonly SyntaxBinding[];
  /** Names this statement declares (package clause, bash export), when applicable. */
  readonly declaredNames: readonly string[];
  readonly isNamespace: boolean;
  readonly isSideEffect: boolean;
  /** True when part of the statement's meaning is not syntactically recoverable (dot/blank Go imports, globs, dynamic requires, static C# using). */
  readonly partial: boolean;
  /** Syntactic target shape: a module/package/file/namespace, or `unknown` when not determinable. */
  readonly targetKind: "module" | "package" | "file" | "namespace" | "unknown";
}

export type MultilangDeclarationKind =
  | "function"
  | "method"
  | "constructor"
  | "class"
  | "struct"
  | "interface"
  | "enum"
  | "trait"
  | "type-alias"
  | "module"
  | "namespace"
  | "const"
  | "variable"
  | "field"
  | "property"
  | "record"
  | "union";

/** One declared symbol. `name` is null only when no identifier is syntactically present. */
export interface MultilangDeclaration {
  readonly name: string | null;
  readonly kind: MultilangDeclarationKind;
  /** True only where the language spells it syntactically: Rust `pub`, Java/C# `public`, C++ `public:` section, Go exported-name convention, bash `export`. */
  readonly exported: boolean;
  /** Syntactic visibility token (`pub`, `public`, `private`, …) when present; null otherwise. */
  readonly visibility: string | null;
  /** Nearest enclosing named type/function/module, when syntactically known. */
  readonly enclosingName: string | null;
  /** Bounded signature text (never the whole body for functions). */
  readonly signature: string;
  readonly text: string;
  readonly range: SyntaxRange;
}

/** One syntactic call/command site. Callee facts are text only — no resolution claims. */
export interface MultilangCallFact {
  readonly kind: "call" | "new" | "command" | "macro";
  /** Exact callee source text (`obj.method`, `app::free_fn`, `fmt.Println`, `helper`, …). */
  readonly calleeText: string;
  /** Leftmost identifier of the callee (`obj`, `app`, `fmt`). */
  readonly calleeBaseName: string | null;
  /** Trailing member name of a member callee (`method`, `free_fn`, `Println`); null for plain identifiers. */
  readonly calleePropertyName: string | null;
  readonly text: string;
  readonly enclosingName: string | null;
  readonly range: SyntaxRange;
}

/** One top-level JSON/YAML key with its value kind (the only structural facts for data languages). */
export interface MultilangTopLevelKey {
  readonly name: string;
  readonly text: string;
  /** Normalised value kind: `object`/`array`/`string`/`number`/`boolean`/`null`/`scalar` (YAML plain scalars are not typed). */
  readonly valueKind: string;
  readonly range: SyntaxRange;
}

/** All facts extracted from one source, with honest coverage metadata. */
export interface MultilangSyntaxFileFacts {
  readonly path: string;
  /** Grammar id (`python`, `rust`, …), or the caller-supplied override string; null for unsupported extensions. */
  readonly grammar: string | null;
  /** Same value as `grammar`; named for callers that think in languages. */
  readonly language: string | null;
  readonly parseStatus: SyntaxParseStatus;
  readonly provenance: "verified-syntax";
  readonly confidence: "verified-syntax" | "none";
  /** Honesty tier beyond the legacy literal fields: "textual-candidate" for bounded lexical fallback grammars, "delegated-ast" for ArkTS/Razor block delegation, "wasm-ast" for real tree-sitter WASM parses; undefined = native AST grammar. */
  readonly evidenceTier?: "textual-candidate" | "delegated-ast" | "wasm-ast";
  readonly errors: readonly SyntaxParseError[];
  readonly truncated: boolean;
  readonly limitReasons: readonly string[];
  readonly source: {
    readonly byteLength: number;
    readonly utf16Length: number;
    readonly lineCount: number;
  };
  /** Every import-like statement in document order. */
  readonly statements: readonly MultilangStatementFact[];
  readonly declarations: readonly MultilangDeclaration[];
  readonly calls: readonly MultilangCallFact[];
  /** JSON/YAML only; empty for code grammars and for top-level arrays/sequences. */
  readonly topLevelKeys: readonly MultilangTopLevelKey[];
}

// ---- Slice 4: content-addressed persistence metadata ----------------------
// Multi-language facts persist in the SAME blob_facts store as JS/TS facts
// (`./manifest.ts`), keyed by content hash + parser + parser version + kind,
// where the kind additionally carries the grammar and its honesty tier
// (`multilang:<grammar>:<tier>`). The tier is a static property of the
// grammar (never upgraded on restore): verified-syntax (native/WASM AST),
// delegated-ast (SFC blocks, Razor, ArkTS), textual-partial (custom
// file-level grammars). Environment-dependent outcomes (grammar unavailable,
// textual-candidate lexical fallback) are never persisted — they are
// re-derived per build so a later working backend is never poisoned by an
// earlier missing one, and a cached fact can never be served as a tier it
// did not earn.

/** Honesty tier label a persisted multilang fact is keyed/served under. */
export type MultilangGrammarTier = "verified-syntax" | "delegated-ast" | "textual-partial";

/** Static grammar → tier mapping used for store keys and restore validation. */
export function multilangGrammarTier(grammar: string): MultilangGrammarTier {
  if (MULTILANG_CUSTOM_FILE_GRAMMARS.has(grammar)) return "textual-partial";
  if (MULTILANG_SFC_GRAMMARS.has(grammar) || grammar === "razor" || grammar === "arkts") return "delegated-ast";
  return "verified-syntax";
}

/** blob_facts kind for one grammar's persisted facts: grammar + tier metadata. */
export function multilangFactsKind(grammar: string): string {
  return `multilang:${grammar}:${multilangGrammarTier(grammar)}`;
}

/** Evidence-tier values a persisted payload may carry for this grammar. */
function allowedPersistedEvidenceTiers(grammar: string): readonly (string | undefined)[] {
  if (grammar === "arkts") return ["delegated-ast", "wasm-ast"];
  if (grammar === "razor") return ["delegated-ast"];
  if (MULTILANG_WASM_GRAMMARS.has(grammar)) return ["wasm-ast"];
  return [undefined];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Full range shape: every field present, integral, and consistently ordered. */
function isValidRange(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { startLine, endLine, startColumnUtf16, endColumnUtf16, startUtf16, endUtf16, startByte, endByte } = value;
  if (![startLine, endLine, startColumnUtf16, endColumnUtf16, startUtf16, endUtf16, startByte, endByte].every(isNonNegativeInt)) return false;
  if ((startLine as number) < 1) return false;
  if ((endLine as number) < (startLine as number)) return false;
  if ((endUtf16 as number) < (startUtf16 as number) || (endByte as number) < (startByte as number)) return false;
  if (endLine === startLine && (endColumnUtf16 as number) < (startColumnUtf16 as number)) return false;
  return true;
}

const DECLARATION_KINDS: ReadonlySet<string> = new Set([
  "function", "method", "constructor", "class", "struct", "interface", "enum", "trait",
  "type-alias", "module", "namespace", "const", "variable", "field", "property", "record", "union",
]);
const STATEMENT_KINDS: ReadonlySet<string> = new Set(["import", "export", "include", "require", "use", "package", "source"]);
const CALL_KINDS: ReadonlySet<string> = new Set(["call", "new", "command", "macro"]);
const TARGET_KINDS: ReadonlySet<string> = new Set(["module", "package", "file", "namespace", "unknown"]);
const BINDING_KINDS: ReadonlySet<string> = new Set(["named", "default", "namespace"]);

function isStringOrNull(value: unknown): boolean {
  return typeof value === "string" || value === null;
}

function isStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function isValidDeclaration(value: unknown): boolean {
  if (!isRecord(value)) return false;
  // `name` must be present: a non-empty string, or explicit null only when no
  // identifier is syntactically present. A missing/empty name is malformed.
  if (!("name" in value) || !(value["name"] === null || (typeof value["name"] === "string" && value["name"] !== ""))) return false;
  if (typeof value["kind"] !== "string" || !DECLARATION_KINDS.has(value["kind"])) return false;
  if (typeof value["exported"] !== "boolean") return false;
  if (!isStringOrNull(value["visibility"]) || !isStringOrNull(value["enclosingName"])) return false;
  if (typeof value["signature"] !== "string" || typeof value["text"] !== "string") return false;
  return isValidRange(value["range"]);
}

function isValidBinding(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (typeof value["kind"] !== "string" || !BINDING_KINDS.has(value["kind"])) return false;
  if (!isStringOrNull(value["sourceName"]) || !isStringOrNull(value["localName"]) || !isStringOrNull(value["exportedName"])) return false;
  if (typeof value["isTypeOnly"] !== "boolean" || typeof value["text"] !== "string") return false;
  return isValidRange(value["range"]);
}

function isValidStatement(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (typeof value["kind"] !== "string" || !STATEMENT_KINDS.has(value["kind"])) return false;
  if (typeof value["text"] !== "string") return false;
  if (!isStringOrNull(value["specifier"])) return false;
  if (!Array.isArray(value["bindings"]) || !value["bindings"].every(isValidBinding)) return false;
  if (!isStringArray(value["declaredNames"])) return false;
  if (typeof value["isNamespace"] !== "boolean" || typeof value["isSideEffect"] !== "boolean" || typeof value["partial"] !== "boolean") return false;
  if (typeof value["targetKind"] !== "string" || !TARGET_KINDS.has(value["targetKind"])) return false;
  return isValidRange(value["range"]);
}

function isValidCall(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (typeof value["kind"] !== "string" || !CALL_KINDS.has(value["kind"])) return false;
  if (typeof value["calleeText"] !== "string" || value["calleeText"] === "") return false;
  if (!isStringOrNull(value["calleeBaseName"]) || !isStringOrNull(value["calleePropertyName"])) return false;
  if (typeof value["text"] !== "string") return false;
  if (!isStringOrNull(value["enclosingName"])) return false;
  return isValidRange(value["range"]);
}

function isValidTopLevelKey(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (typeof value["name"] !== "string" || value["name"] === "") return false;
  if (typeof value["text"] !== "string") return false;
  if (typeof value["valueKind"] !== "string" || value["valueKind"] === "") return false;
  return isValidRange(value["range"]);
}

/**
 * Structural + honesty validation of a stored payload before it may be
 * served: grammar/language must match the requested grammar, the status
 * must be content-determined (`ok`/`parser-failure` — never a cached
 * `grammar-unavailable`), an `ok` fact must carry verified confidence,
 * and the evidence tier must be one this grammar can legitimately persist
 * (a textual-candidate fallback under a verified grammar is rejected).
 */
export function validateMultilangFactsPayload(payload: unknown, grammar: string): MultilangSyntaxFileFacts | null {
  if (typeof payload !== "object" || payload === null) return null;
  const rec = payload as Record<string, unknown>;
  if (rec["grammar"] !== grammar || rec["language"] !== grammar) return null;
  if (rec["parseStatus"] !== "ok" && rec["parseStatus"] !== "parser-failure") return null;
  if (rec["provenance"] !== "verified-syntax") return null;
  if (rec["parseStatus"] === "ok" && rec["confidence"] !== "verified-syntax") return null;
  if (rec["confidence"] !== "verified-syntax" && rec["confidence"] !== "none") return null;
  if (!allowedPersistedEvidenceTiers(grammar).includes(rec["evidenceTier"] as string | undefined)) return null;
  if (!Array.isArray(rec["errors"]) || typeof rec["truncated"] !== "boolean") return null;
  if (!rec["errors"].every((e) => typeof e === "object" && e !== null && typeof (e as { message?: unknown }).message === "string")) return null;
  if (!Array.isArray(rec["statements"]) || !rec["statements"].every(isValidStatement)) return null;
  if (!Array.isArray(rec["declarations"]) || !rec["declarations"].every(isValidDeclaration)) return null;
  if (!Array.isArray(rec["calls"]) || !rec["calls"].every(isValidCall)) return null;
  if (!Array.isArray(rec["topLevelKeys"]) || !rec["topLevelKeys"].every(isValidTopLevelKey)) return null;
  if (!isStringArray(rec["limitReasons"])) return null;
  if (!rec["errors"].every((e) => e === null || typeof e !== "object" || !("range" in (e as Record<string, unknown>)) || isValidRange((e as Record<string, unknown>)["range"])) ) return null;
  const source = rec["source"] as Record<string, unknown> | null;
  if (typeof source !== "object" || source === null ||
      !isNonNegativeInt(source["byteLength"]) || !isNonNegativeInt(source["utf16Length"]) ||
      !isNonNegativeInt(source["lineCount"])) return null;
  return payload as MultilangSyntaxFileFacts;
}

/**
 * Restores stored facts onto the CURRENT path (facts are content-addressed,
 * so the same bytes in another worktree/path reuse them verbatim) when the
 * payload validates and matches the current byte length exactly.
 */
export function restoreMultilangSyntaxFacts(
  payload: unknown,
  grammar: string,
  path: string,
  byteLength: number,
): MultilangSyntaxFileFacts | null {
  const validated = validateMultilangFactsPayload(payload, grammar);
  if (validated === null) return null;
  if (validated.source.byteLength !== byteLength) return null;
  return { ...validated, path };
}

/** True when freshly extracted facts may be written to the store. */
export function isPersistableMultilangFacts(facts: MultilangSyntaxFileFacts): boolean {
  return facts.grammar !== null && validateMultilangFactsPayload(facts, facts.grammar) !== null;
}

export interface ExtractMultilangSyntaxFromSourceInput {
  readonly path: string;
  readonly backend: MultilangAstBackend;
  /** Defaults to `multilangGrammarForPath(path)`; pass explicitly to probe a supplied/fake grammar. */
  readonly grammar?: string;
  readonly maxSourceBytes?: number;
  /**
   * Worktree scope key for the WASM parse cache (pass the workspace root):
   * caches never cross worktrees/branches. Defaults to the empty scope.
   */
  readonly cacheScope?: string;
}

export interface ExtractMultilangSyntaxFromFileOptions {
  /** Backend loader; defaults to `loadDefaultMultilangBackend`. Pass the shared rewrite-ast loader in production wiring. */
  readonly loadBackend?: MultilangBackendLoader;
  readonly grammar?: string;
  readonly maxSourceBytes?: number;
  /** Worktree scope key for the WASM parse cache (see `ExtractMultilangSyntaxFromSourceInput.cacheScope`). */
  readonly cacheScope?: string;
  /** Explicit WASM grammar location override (tests/missing-grammar honesty probes). */
  readonly wasmPath?: string;
}

/**
 * Lazily loads `@ast-grep/napi` and registers ALL 12 dynamic grammars in a single batched
 * `registerDynamicLanguage` call on first use (see the module header for why one batched
 * call is the only safe shape in a process that may also use the rewrite-ast loader).
 * A missing/broken package simply stays unregistered and probes unavailable by name.
 */
let defaultBackendPromise: Promise<MultilangAstBackend | null> | undefined;

export function loadDefaultMultilangBackend(): Promise<MultilangAstBackend | null> {
  defaultBackendPromise ??= (async (): Promise<MultilangAstBackend | null> => {
    try {
      const mod = (await import("@ast-grep/napi")) as unknown as {
        readonly parse?: unknown;
        readonly pattern?: unknown;
        readonly registerDynamicLanguage?: unknown;
      };
      if (typeof mod.parse !== "function" || typeof mod.pattern !== "function") return null;
      const parseFn = mod.parse as (lang: string, src: string) => { root(): MultilangAstNodeLike };
      let registrationPromise: Promise<void> | undefined;
      const registerAll = (): Promise<void> => {
        registrationPromise ??= (async (): Promise<void> => {
          if (typeof mod.registerDynamicLanguage !== "function") return;
          const registrations: Record<string, unknown> = {};
          for (const grammar of MULTILANG_GRAMMARS) {
            try {
              const pkg = MULTILANG_PACKAGE_BY_GRAMMAR[grammar];
              if (pkg === undefined) continue;
              const langMod = (await import(pkg)) as {
                readonly default?: unknown;
              };
              const registration = langMod.default ?? langMod;
              if (registration === null || typeof registration !== "object") continue;
              // Accessing `libraryPath` is deliberate: the getter resolves (and may throw
              // for) the parser prebuild, so a broken package fails now, by name.
              const libraryPath = (registration as { readonly libraryPath?: unknown }).libraryPath;
              if (typeof libraryPath !== "string" || libraryPath === "") continue;
              registrations[grammar] = registration;
            } catch {
              // This grammar stays unavailable; the rest still register.
            }
          }
          if (Object.keys(registrations).length === 0) return;
          try {
            (mod.registerDynamicLanguage as (langs: Record<string, unknown>) => void)(registrations);
          } catch {
            // Another loader already consumed the single process-wide registration slot;
            // the probe in ensureLanguage reports what is actually usable.
          }
        })();
        return registrationPromise;
      };
      const probeCache = new Map<string, Promise<boolean>>();
      const probe = (grammar: string): Promise<boolean> => {
        let cached = probeCache.get(grammar);
        if (cached === undefined) {
          cached = (async (): Promise<boolean> => {
            await registerAll();
            try {
              parseFn(grammar, "");
              return true;
            } catch {
              return false;
            }
          })();
          probeCache.set(grammar, cached);
        }
        return cached;
      };
      return {
        parse: (grammar, source) => parseFn(grammar, source),
        pattern: (grammar, source) =>
          (mod.pattern as (lang: string, src: string) => unknown)(grammar, source),
        ensureLanguage: async (grammar) => probe(grammar),
      };
    } catch {
      return null;
    }
  })();
  return defaultBackendPromise;
}

/** UTF-8 byte offset for every UTF-16 index (mid-surrogate entries point at the pair's end). */
function bytePrefixByUtf16(source: string): Uint32Array {
  const prefix = new Uint32Array(source.length + 1);
  let bytes = 0;
  let index = 0;
  while (index < source.length) {
    const codePoint = source.codePointAt(index) as number;
    const byteLength = codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
    const units = codePoint > 0xffff ? 2 : 1;
    bytes += byteLength;
    prefix[index + 1] = bytes;
    if (units === 2) prefix[index + 2] = bytes;
    index += units;
  }
  prefix[source.length] = bytes;
  return prefix;
}

/** Line-start UTF-16 offsets (index just past each `\n`); line 1 starts at 0. */
function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let at = source.indexOf("\n"); at !== -1; at = source.indexOf("\n", at + 1)) {
    starts.push(at + 1);
  }
  return starts;
}

function lineAt(lineStarts: readonly number[], index: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high + 1) / 2);
    if ((lineStarts[mid] as number) <= index) low = mid;
    else high = mid - 1;
  }
  return low;
}

const IDENTIFIER_KINDS: ReadonlySet<string> = new Set([
  "identifier",
  "type_identifier",
  "field_identifier",
  "package_identifier",
  "namespace_identifier",
  "blank_identifier",
  "constant",
  "variable_name",
]);

const BODY_KINDS: ReadonlySet<string> = new Set([
  "block",
  "compound_statement",
  "declaration_list",
  "field_declaration_list",
  "class_body",
  "interface_body",
  "enum_body",
  "enum_variant_list",
  "enumerator_list",
  "body_statement",
  "constructor_body",
  "argument_list",
]);

/**
 * Container kinds that mark a node inside an ERROR subtree as a complete construct
 * (BODY_KINDS minus `argument_list`, so bare calls never qualify): the node has a
 * balanced body of its own, so it cannot be a recovery fragment.
 */
const RECOVERY_CONTAINER_KINDS: ReadonlySet<string> = new Set([
  "block",
  "compound_statement",
  "declaration_list",
  "field_declaration_list",
  "class_body",
  "interface_body",
  "enum_body",
  "enum_variant_list",
  "enumerator_list",
  "body_statement",
  "constructor_body",
]);

interface WalkContext {
  readonly enclosingName: string | null;
  /** `class` | `impl` | `trait` | `module` | `namespace` | `function` | null — drives method-vs-function. */
  readonly enclosingKind: string | null;
  /** C++ access-section token (`public`/`private`/`protected`) for the current class section. */
  readonly visibility: string | null;
  /** Bash `export` declaration_command in scope for its variable assignments. */
  readonly exported: boolean;
  readonly insideError: boolean;
  /** C#: inside a field_declaration (its variable_declaration child must not re-emit as a local variable). */
  readonly insideFieldDeclaration?: boolean;
  /** Lua: a `local M = require(...)` declaration whose whole node/text backs the require statement. */
  readonly pendingRequireLocal?: string;
  readonly pendingRequireNode?: MultilangAstNodeLike;
}

// ---- SFC + custom file-level extraction (T22) ---------------------------------
// SFC (vue/svelte/astro): <script>/frontmatter blocks delegate to the builtin
// TS/JS extractor (`./syntax.ts`) and every range is remapped onto the original
// file. Template/style regions are NOT parsed as code; the only template facts
// are PascalCase component-usage call sites (`<Header />`), a syntactic usage
// shape, labelled in limitReasons. Custom file-level languages (xml/properties/
// liquid/twig) use bounded textual scans and never touch the AST backend.

function rangeInSource(
  source: string,
  lineStarts: readonly number[],
  bytePrefix: Uint32Array,
  startRaw: number,
  endRaw: number,
): SyntaxRange {
  const startUtf16 = Math.max(0, Math.min(source.length, Math.floor(startRaw)));
  const endUtf16 = Math.max(startUtf16, Math.min(source.length, Math.floor(endRaw)));
  const startLineIndex = lineAt(lineStarts, startUtf16);
  const endLineIndex = lineAt(lineStarts, endUtf16);
  return {
    startLine: startLineIndex + 1,
    endLine: endLineIndex + 1,
    startColumnUtf16: startUtf16 - (lineStarts[startLineIndex] as number),
    endColumnUtf16: endUtf16 - (lineStarts[endLineIndex] as number),
    startUtf16,
    endUtf16,
    startByte: bytePrefix[startUtf16] as number,
    endByte: bytePrefix[endUtf16] as number,
  };
}

interface SfcBlock {
  readonly contentStart: number;
  readonly content: string;
  readonly tagStart: number;
  readonly tagEnd: number;
  readonly grammar: string;
  readonly label: string;
}

function sfcBlockGrammar(attrs: string | undefined): string {
  const a = attrs ?? "";
  if (/lang\s*=\s*["'](ts|typescript)["']/i.test(a)) return "TypeScript";
  if (/lang\s*=\s*["']tsx["']/i.test(a)) return "Tsx";
  return "JavaScript";
}

function sfcStem(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return stem.replace(/^\++/, "");
}

function extractSfcFacts(
  source: string,
  path: string,
  grammar: string,
  backend: MultilangAstBackend,
  baseSource: MultilangSyntaxFileFacts["source"],
): MultilangSyntaxFileFacts {
  const lineStarts = lineStartsOf(source);
  const bytePrefix = bytePrefixByUtf16(source);
  const rangeIn = (s: number, e: number): SyntaxRange => rangeInSource(source, lineStarts, bytePrefix, s, e);
  const blocks: SfcBlock[] = [];
  const maskSpans: { readonly start: number; readonly end: number }[] = [];
  let hasScriptTag = false;
  const scriptRe = /<script(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/script\s*>)/g;
  for (let m = scriptRe.exec(source); m !== null; m = scriptRe.exec(source)) {
    hasScriptTag = true;
    maskSpans.push({ start: m.index, end: m.index + m[0].length });
    if (m[2] === undefined) continue; // self-closing <script ... /> has no body
    const contentStart = m.index + m[0].indexOf(">") + 1;
    blocks.push({ contentStart, content: m[2], tagStart: m.index, tagEnd: contentStart, grammar: sfcBlockGrammar(m[1]), label: "script" });
  }
  const styleRe = /<style(\s[^>]*?)?(?:\/>|>[\s\S]*?<\/style\s*>)/g;
  for (let m = styleRe.exec(source); m !== null; m = styleRe.exec(source)) {
    maskSpans.push({ start: m.index, end: m.index + m[0].length });
  }
  if (grammar === "astro") {
    const firstLineEnd = source.indexOf("\n");
    const firstLine = firstLineEnd === -1 ? source : source.slice(0, firstLineEnd);
    if (/^---[ \t\r]*$/.test(firstLine) && firstLineEnd !== -1) {
      const fenceRe = /^---[ \t\r]*$/gm;
      fenceRe.lastIndex = firstLineEnd + 1;
      const close = fenceRe.exec(source);
      if (close !== null) {
        const contentStart = firstLineEnd + 1;
        blocks.push({ contentStart, content: source.slice(contentStart, close.index), tagStart: 0, tagEnd: contentStart, grammar: "TypeScript", label: "frontmatter" });
        maskSpans.push({ start: 0, end: close.index + close[0].length });
      }
    }
  }
  blocks.sort((a, b) => a.contentStart - b.contentStart);

  const statements: MultilangStatementFact[] = [];
  const declarations: MultilangDeclaration[] = [];
  const calls: MultilangCallFact[] = [];
  const errors: SyntaxParseError[] = [];
  const limitReasons: string[] = [
    `${grammar}: template/style regions are not parsed as code; only <script>/frontmatter blocks (delegated to the TS/JS extractor) and PascalCase template component usages contribute facts`,
  ];
  let truncated = false;
  const noteTrunc = (reason: string): void => { truncated = true; if (!limitReasons.includes(reason)) limitReasons.push(reason); };
  let failed = false;

  for (const block of blocks) {
    let bf: SyntaxFileFacts;
    try {
      bf = extractSyntaxFactsFromSource(block.content, { path, backend, grammar: block.grammar });
    } catch (error) {
      failed = true;
      errors.push({ message: `sfc ${block.label} block at line ${rangeIn(block.tagStart, block.tagStart).startLine}: parser-failure: ${error instanceof Error ? error.message : String(error)}`, range: rangeIn(block.tagStart, block.tagEnd) });
      continue;
    }
    const remap = (r: SyntaxRange): SyntaxRange => rangeIn(block.contentStart + r.startUtf16, block.contentStart + r.endUtf16);
    if (bf.parseStatus !== "ok" || bf.errors.length > 0) {
      failed = true;
      if (bf.errors.length === 0) errors.push({ message: `sfc ${block.label} block at line ${rangeIn(block.tagStart, block.tagStart).startLine}: ${bf.parseStatus}`, range: rangeIn(block.tagStart, block.tagEnd) });
      for (const e of bf.errors) {
        errors.push({ message: `sfc ${block.label} block at line ${rangeIn(block.tagStart, block.tagStart).startLine}: ${e.message}`, ...(e.range !== undefined ? { range: remap(e.range) } : {}), ...(e.text !== undefined ? { text: e.text } : {}) });
      }
    }
    for (const stmt of bf.statements) {
      if (statements.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("statement facts truncated at cap"); break; }
      statements.push({
        kind: stmt.kind,
        text: stmt.text,
        range: remap(stmt.range),
        specifier: stmt.specifier,
        bindings: stmt.bindings.map((b) => ({ ...b, range: remap(b.range) })),
        declaredNames: stmt.declaredNames,
        isNamespace: stmt.isNamespace,
        isSideEffect: stmt.isSideEffect,
        partial: false,
        targetKind: stmt.specifier !== null ? "module" : "unknown",
      });
    }
    for (const d of bf.declarations) {
      if (declarations.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("declaration facts truncated at cap"); break; }
      declarations.push({ name: d.name, kind: d.kind, exported: d.exported, visibility: null, enclosingName: null, signature: d.signature, text: d.text, range: remap(d.range) });
    }
    for (const c of bf.calls) {
      if (calls.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("call facts truncated at cap"); break; }
      calls.push({ kind: c.kind === "new" ? "new" : "call", calleeText: c.calleeText, calleeBaseName: c.calleeBaseName, calleePropertyName: c.calleePropertyName, text: c.text, enclosingName: c.enclosingName, range: remap(c.range) });
    }
  }

  if (blocks.length === 0 && hasScriptTag && grammar !== "astro") {
    failed = true;
    errors.push({ message: "sfc: <script> element(s) present but no complete script block could be read (unterminated or self-closing-only); template facts only" });
  }
  if (grammar === "astro" && /^---[ \t\r]*$/.test((source.split("\n")[0] ?? "")) && !blocks.some((b) => b.label === "frontmatter")) {
    failed = true;
    errors.push({ message: "sfc astro: frontmatter fence opened but never closed; frontmatter not parsed" });
  }

  // Component (file-level) declaration, exported as the component itself.
  const firstBlock = blocks[0];
  const compStart = firstBlock !== undefined ? firstBlock.tagStart : 0;
  const compEnd = firstBlock !== undefined ? firstBlock.tagEnd : Math.min(source.length, source.indexOf("\n") === -1 ? source.length : source.indexOf("\n"));
  declarations.push({
    name: sfcStem(path),
    kind: "class",
    exported: true,
    visibility: null,
    enclosingName: null,
    signature: `<${grammar} component>`,
    text: source.slice(compStart, Math.min(source.length, compStart + 200)),
    range: rangeIn(compStart, compEnd),
  });

  // PascalCase template component usages (outside script/style/frontmatter spans).
  const inMask = (index: number): boolean => maskSpans.some((s) => index >= s.start && index < s.end);
  const tagRe = /<([A-Z][A-Za-z0-9]*(?:\.[A-Z][A-Za-z0-9]*)*)/g;
  for (let m = tagRe.exec(source); m !== null; m = tagRe.exec(source)) {
    if (inMask(m.index)) continue;
    if (calls.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("call facts truncated at cap"); break; }
    const tag = m[1] as string;
    calls.push({ kind: "call", calleeText: tag, calleeBaseName: tag.split(".")[0] ?? tag, calleePropertyName: null, text: m[0], enclosingName: null, range: rangeIn(m.index, m.index + m[0].length) });
  }

  const byStart = <T extends { readonly range: SyntaxRange }>(a: T, b: T): number => a.range.startUtf16 - b.range.startUtf16 || a.range.endUtf16 - b.range.endUtf16;
  statements.sort(byStart); declarations.sort(byStart); calls.sort(byStart);
  return {
    path, grammar, language: grammar,
    parseStatus: failed ? "parser-failure" : "ok",
    provenance: "verified-syntax",
    confidence: blocks.length > 0 || !failed ? "verified-syntax" : "none",
    errors, truncated, limitReasons, source: baseSource,
    statements, declarations, calls, topLevelKeys: [],
  };
}

function extractCustomFileFacts(
  source: string,
  path: string,
  grammar: string,
  baseSource: MultilangSyntaxFileFacts["source"],
): MultilangSyntaxFileFacts {
  const lineStarts = lineStartsOf(source);
  const bytePrefix = bytePrefixByUtf16(source);
  const rangeIn = (s: number, e: number): SyntaxRange => rangeInSource(source, lineStarts, bytePrefix, s, e);
  const statements: MultilangStatementFact[] = [];
  const declarations: MultilangDeclaration[] = [];
  const topLevelKeys: MultilangTopLevelKey[] = [];
  const errors: SyntaxParseError[] = [];
  const limitReasons: string[] = [`${grammar}: custom file-level extractor (bounded textual scan); no AST grammar is claimed and template/markup expressions are not evaluated`];
  let truncated = false;
  const noteTrunc = (reason: string): void => { truncated = true; if (!limitReasons.includes(reason)) limitReasons.push(reason); };
  const pushDecl = (d: MultilangDeclaration): void => {
    if (declarations.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("declaration facts truncated at cap"); return; }
    declarations.push(d);
  };
  const pushStmt = (s: MultilangStatementFact): void => {
    if (statements.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("statement facts truncated at cap"); return; }
    statements.push(s);
  };
  const mkDecl = (name: string, kind: MultilangDeclarationKind, start: number, end: number, signature: string, exported: boolean): MultilangDeclaration => ({
    name, kind, exported, visibility: null, enclosingName: null, signature: signature.slice(0, 240), text: source.slice(start, Math.min(end, start + MAX_TEXT_CHARS)), range: rangeIn(start, end),
  });
  const mkStmt = (kind: MultilangStatementKind, start: number, end: number, specifier: string | null): MultilangStatementFact => ({
    kind, text: source.slice(start, Math.min(end, start + MAX_TEXT_CHARS)), range: rangeIn(start, end), specifier, bindings: [], declaredNames: [], isNamespace: false, isSideEffect: false, partial: specifier === null, targetKind: specifier !== null ? "file" : "unknown",
  });

  if (grammar === "xml") {
    const tagRe = /<([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)(\/?)>/g;
    for (let m = tagRe.exec(source); m !== null; m = tagRe.exec(source)) {
      const el = m[1] as string;
      const start = m.index;
      const end = start + m[0].length;
      const attrs = new Map<string, string>();
      const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      for (let a = attrRe.exec(m[2] ?? ""); a !== null; a = attrRe.exec(m[2] ?? "")) attrs.set(a[1] as string, a[2] ?? a[3] ?? "");
      if (el === "include" || el.endsWith(":include")) {
        pushStmt(mkStmt("include", start, end, attrs.get("refid") ?? attrs.get("href") ?? null));
      }
      const ns = attrs.get("namespace");
      if (ns !== undefined) pushDecl(mkDecl(ns, "namespace", start, end, `<${el} namespace="${ns}">`, false));
      for (const [attr, value] of attrs) {
        if (attr === "xmlns") pushDecl(mkDecl("xmlns", "namespace", start, end, `<${el} xmlns="${value}">`, false));
        else if (attr.startsWith("xmlns:")) pushDecl(mkDecl(attr.slice(6), "namespace", start, end, `<${el} ${attr}="${value}">`, false));
      }
      const id = attrs.get("id");
      if (id !== undefined && id !== "") pushDecl(mkDecl(id, "variable", start, end, `<${el} id="${id}">`, true));
      const nameAttr = attrs.get("name");
      if (nameAttr !== undefined && nameAttr !== "" && (el === "property" || el === "entry" || el === "key")) pushDecl(mkDecl(nameAttr, "property", start, end, `<${el} name="${nameAttr}">`, true));
    }
    const lastOpen = source.lastIndexOf("<");
    if (lastOpen > source.lastIndexOf(">")) {
      errors.push({ message: `xml: unterminated tag at line ${rangeIn(lastOpen, lastOpen).startLine}; complete tags before it are retained`, range: rangeIn(lastOpen, source.length) });
    }
  } else if (grammar === "properties") {
    const physical = source.split("\n");
    let offset = 0;
    for (let i = 0; i < physical.length; i++) {
      const rawLine = physical[i] as string;
      const lineStart = offset;
      offset += rawLine.length + 1;
      let logical = rawLine;
      while (/\\$/.test(logical) && i + 1 < physical.length) {
        logical = logical.slice(0, -1);
        i += 1;
        const next = physical[i] as string;
        offset += next.length + 1;
        logical += next.replace(/^\s+/, "");
      }
      const trimmed = logical.trim();
      if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith("!")) continue;
      let sep = -1;
      for (let j = 0; j < logical.length; j++) {
        const ch = logical[j] as string;
        if (ch === "\\") { j++; continue; }
        if (ch === "=" || ch === ":" || ch === " " || ch === "\t") { sep = j; break; }
      }
      const rawKey = sep === -1 ? logical : logical.slice(0, sep);
      const rawValue = sep === -1 ? "" : logical.slice(sep).replace(/^[\s:=]+/, "");
      const key = rawKey.trim().replace(/\\(.)/g, "$1");
      if (key === "") continue;
      const end = lineStart + rawLine.length;
      pushDecl(mkDecl(key, "variable", lineStart, end, `${key}=${rawValue.trim().slice(0, 80)}`, true));
      if (topLevelKeys.length < MULTILANG_MAX_FACTS_PER_KIND) topLevelKeys.push({ name: key, text: logical.trim(), valueKind: "string", range: rangeIn(lineStart, end) });
      else noteTrunc("top-level key facts truncated at cap");
    }
  } else if (grammar === "liquid" || grammar === "twig") {
    const tagRe = /\{%-?\s*([A-Za-z]+)\s*([^%]*?)-?%\}/g;
    let tagCount = 0;
    for (let m = tagRe.exec(source); m !== null; m = tagRe.exec(source)) {
      tagCount++;
      const tag = (m[1] as string).toLowerCase();
      const args = (m[2] ?? "").trim();
      const start = m.index;
      const end = start + m[0].length;
      const quoted = /"([^"]+)"|'([^']+)'/.exec(args);
      const ident = /^([A-Za-z_][A-Za-z0-9_-]*)/.exec(args.replace(/^\(/, ""))?.[1];
      const isInclude = grammar === "liquid" ? (tag === "include" || tag === "render") : (tag === "extends" || tag === "include" || tag === "use" || tag === "embed");
      if (isInclude) pushStmt(mkStmt("include", start, end, quoted?.[1] ?? quoted?.[2] ?? null));
      else if (tag === "import") pushStmt(mkStmt("import", start, end, quoted?.[1] ?? quoted?.[2] ?? null));
      else if (tag === "assign" || tag === "capture" || tag === "set") {
        if (ident !== undefined) pushDecl(mkDecl(ident, "variable", start, end, m[0].slice(0, 240), false));
      } else if (tag === "block") {
        if (ident !== undefined) pushDecl(mkDecl(ident, "module", start, end, m[0].slice(0, 240), false));
      } else if (tag === "macro") {
        const name = /^([A-Za-z_][A-Za-z0-9_-]*)\s*\(/.exec(args)?.[1] ?? ident;
        if (name !== undefined) pushDecl(mkDecl(name, "function", start, end, m[0].slice(0, 240), false));
      }
    }
    const occurrences = source.split("{%").length - 1;
    if (occurrences > tagCount) {
      errors.push({ message: `${grammar}: ${String(occurrences - tagCount)} unclosed {% tag(s); complete tags are retained` });
      limitReasons.push(`${grammar}: unclosed tag(s) present; facts from complete tags retained, file status is parser-failure`);
    }
  }

  const byStart = <T extends { readonly range: SyntaxRange }>(a: T, b: T): number => a.range.startUtf16 - b.range.startUtf16 || a.range.endUtf16 - b.range.endUtf16;
  statements.sort(byStart); declarations.sort(byStart); topLevelKeys.sort(byStart);
  const failed = errors.length > 0;
  return {
    path, grammar, language: grammar,
    parseStatus: failed ? "parser-failure" : "ok",
    provenance: "verified-syntax",
    confidence: failed && declarations.length === 0 && statements.length === 0 ? "none" : "verified-syntax",
    errors, truncated, limitReasons, source: baseSource,
    statements, declarations, calls: [], topLevelKeys,
  };
}

// ---- T22 remaining-19: ArkTS/Razor delegation + bounded lexical fallbacks ----
// ArkTS (.ets) delegates the whole file to the builtin TypeScript extractor
// (ArkTS is a TS superset; ArkTS-only declarative syntax may parser-fail
// honestly). Razor (.cshtml/.razor) delegates @code/@functions/@{ } blocks to
// the C# grammar (wrapped so members parse) and <script> blocks to TS/JS, with
// every range remapped onto the original file; @using/@model lines and markup
// `@expr()` / PascalCase component usages are bounded textual facts. The 17
// WASM-only languages have NO installed grammar here: a bounded regex/lexical
// extractor produces declarations/import-like statements/calls with
// evidenceTier "textual-candidate", confidence "none" (the legacy
// `provenance: "verified-syntax"` field is the shared literal type forced by
// query.ts consumers outside this slice; evidenceTier + limitReasons + the
// resolver's textual-candidate confidences carry the truth — never an AST
// claim), partial limits, comment/string masking, and the shared caps.

function evidenceTierOf(grammar: string | null): "textual-candidate" | "delegated-ast" | "wasm-ast" | undefined {
  if (grammar !== null && MULTILANG_WASM_GRAMMARS.has(grammar)) return "wasm-ast";
  if (grammar === "razor") return "delegated-ast";
  return undefined;
}

interface LexMaskResult { readonly code: string; readonly masked: string; readonly unterminated: boolean }

function lexCommentStyles(lang: string): { line: readonly string[]; block: readonly (readonly [string, string])[] } {
  const slash: (readonly [string, string])[] = [["/*", "*/"]];
  switch (lang) {
    case "swift": case "kotlin": case "dart": case "scala": case "objc": case "solidity": case "cfscript": case "terraform":
      return { line: ["//", ...(lang === "terraform" ? ["#"] : [])], block: slash };
    case "nix": return { line: ["#"], block: slash };
    case "r": return { line: ["#"], block: [] };
    case "luau": return { line: ["--"], block: [["--[[", "]]"]] };
    case "pascal": return { line: ["//"], block: [["{", "}"], ["(*", "*)"]] };
    case "vbnet": return { line: ["'"], block: [] };
    case "erlang": return { line: ["%"], block: [] };
    case "cobol": return { line: ["*>"], block: [] };
    case "cfml": return { line: [], block: [["<!---", "-->"], ["<!--", "-->"]] };
    case "cfquery": return { line: ["--"], block: [["<!--", "-->"]] };
    default: return { line: [], block: [] };
  }
}

function lexStringClosers(lang: string): readonly { open: string; close: string; dbl?: boolean }[] {
  const std = [
    { open: '"""', close: '"""' }, { open: "'''", close: "'''" }, { open: "```", close: "```" },
    { open: '"', close: '"' }, { open: "'", close: "'" }, { open: "`", close: "`" },
  ];
  switch (lang) {
    case "vbnet": return [{ open: '"', close: '"', dbl: true }];
    case "pascal": return [{ open: "'", close: "'", dbl: true }];
    case "luau": return [{ open: "[[", close: "]]" }, { open: '"', close: '"' }, { open: "'", close: "'" }];
    case "nix": return [{ open: "''", close: "''" }, { open: '"', close: '"' }];
    case "cobol": return [{ open: '"', close: '"' }, { open: "'", close: "'" }];
    case "erlang": return [{ open: '"', close: '"' }];
    case "cfml": case "cfquery": return [{ open: '"', close: '"' }, { open: "'", close: "'" }];
    default: return std;
  }
}

function maskLexical(source: string, lang: string): LexMaskResult {
  const styles = lexCommentStyles(lang);
  const strings = lexStringClosers(lang);
  const blank = (ch: string): string => (ch === "\n" ? "\n" : " ");
  let code = "";
  let masked = "";
  let unterminated = false;
  let i = 0;
  let lineStart = true;
  const startsWith = (s: string, at: number): boolean => source.startsWith(s, at);
  while (i < source.length) {
    const ch = source[i] as string;
    // COBOL fixed-format: * or / in column 1 starts a comment line.
    if (lang === "cobol" && lineStart && (ch === "*" || ch === "/") && !(source[i + 1] === ">")) {
      while (i < source.length && source[i] !== "\n") { code += " "; masked += " "; i++; }
      continue;
    }
    let handled = false;
    for (const [open, close] of styles.block) {
      if (!startsWith(open, i)) continue;
      const endAt = source.indexOf(close, i + open.length);
      const stop = endAt === -1 ? source.length : endAt + close.length;
      if (endAt === -1) unterminated = true;
      for (let j = i; j < stop; j++) { const c = source[j] as string; code += blank(c); masked += blank(c); if (c === "\n") lineStart = true; else if (c !== " " && c !== "\t" && c !== "\r") lineStart = false; }
      i = stop; handled = true; break;
    }
    if (handled) continue;
    let lineComment: string | null = null;
    for (const lc of styles.line) if (startsWith(lc, i)) { lineComment = lc; break; }
    if (lineComment !== null) {
      while (i < source.length && source[i] !== "\n") { code += " "; masked += " "; i++; }
      continue;
    }
    let str: { open: string; close: string; dbl?: boolean } | null = null;
    for (const s of strings) if (startsWith(s.open, i)) { str = s; break; }
    if (str !== null) {
      const openLen = str.open.length;
      let j = i + openLen;
      let closed = false;
      while (j < source.length) {
        const c = source[j] as string;
        if (str.dbl !== true && c === "\\") { j += 2; continue; }
        if (str.dbl === true && c === str.close && source[j + 1] === str.close) { j += 2; continue; }
        if (startsWith(str.close, j)) { j += str.close.length; closed = true; break; }
        if (c === "\n" && str.open.length === 1) break; // unterminated single-line string: stop at EOL
        j++;
      }
      if (!closed) unterminated = true;
      const stop = Math.min(j, source.length);
      for (let k = i; k < stop; k++) {
        const c = source[k] as string;
        code += c;
        masked += blank(c);
        lineStart = c === "\n";
      }
      i = stop; handled = true;
    }
    if (handled) continue;
    code += ch; masked += ch;
    if (ch === "\n") lineStart = true;
    else if (ch !== " " && ch !== "\t" && ch !== "\r") lineStart = false;
    i++;
  }
  return { code, masked, unterminated };
}

interface LexDeclRule {
  readonly re: RegExp;
  readonly kind: MultilangDeclarationKind;
  readonly nameGroup?: number;
  readonly altGroup?: number;
  readonly fixedName?: string;
}

const LEX_DECL_SOURCE_CODE: ReadonlySet<string> = new Set(["cfml", "cfquery", "terraform"]);

function lexDeclRules(lang: string): readonly LexDeclRule[] {
  const r = (re: RegExp, kind: MultilangDeclarationKind, nameGroup = 1, altGroup?: number): LexDeclRule =>
    altGroup !== undefined ? { re, kind, nameGroup, altGroup } : { re, kind, nameGroup };
  switch (lang) {
    case "swift": return [
      r(/\b(?:class|struct|enum|actor|protocol|extension)\s+([A-Za-z_]\w*)/g, "class"),
      r(/\bfunc\s+([A-Za-z_]\w*)/g, "function"),
      r(/\btypealias\s+(\w+)/g, "type-alias"),
      r(/\b(?:let|var)\s+([A-Za-z_]\w*)/g, "variable"),
    ];
    case "kotlin": return [
      r(/\b(?:data\s+|sealed\s+|inner\s+|annotation\s+)?(?:class|interface|object|enum\s+class)\s+(\w+)/g, "class"),
      r(/\bfun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?(\w+)\s*\(/g, "function"),
      r(/\btypealias\s+(\w+)/g, "type-alias"),
      r(/\b(?:val|var)\s+(\w+)/g, "variable"),
    ];
    case "dart": return [
      r(/\b(?:class|mixin|enum|extension)\s+(\w+)/g, "class"),
      r(/(?:^|\n)[ \t]*(?:static\s+|factory\s+|external\s+)*(?:[\w<>?]+\s+)?([A-Za-z_]\w*)\s*\([^)]*\)\s*(?:async\s*)?(?:\{|=>)/g, "function"),
      r(/\b(?:final|const|var)\s+(?:[\w<>?]+\s+)?(\w+)\s*=/g, "variable"),
    ];
    case "pascal": return [
      r(/^\s*unit\s+([A-Za-z_]\w*)\s*;/gim, "module"),
      r(/\btype\s+([A-Za-z_]\w*)\s*=\s*(?:class|record|interface|object)\b/gi, "class"),
      r(/\b(?:function|procedure)\s+([A-Za-z_]\w*)/gi, "function"),
      r(/^\s*const\s+([A-Za-z_]\w*)/gim, "const"),
      r(/^\s*var\s+([A-Za-z_]\w*)/gim, "variable"),
    ];
    case "scala": return [
      r(/\btrait\s+(\w+)/g, "trait"),
      r(/\b(?:class|object|enum)\s+(\w+)/g, "class"),
      r(/\bdef\s+(\w+)\s*(?:\(|=|:)/g, "function"),
      r(/\btype\s+(\w+)\s*=/g, "type-alias"),
      r(/\b(?:val|var)\s+(\w+)/g, "variable"),
    ];
    case "luau": return [
      r(/\bfunction\s+([A-Za-z_][\w.]*)\s*\(/g, "function"),
      r(/\blocal\s+([A-Za-z_]\w*)\s*=/g, "variable"),
      r(/\bexport\s+type\s+(\w+)/g, "type-alias"),
    ];
    case "objc": return [
      r(/@protocol\s+(\w+)/g, "interface"),
      r(/@(?:interface|implementation|class)\s+(\w+)/g, "class"),
      r(/^\s*[-+]\s*\([^)]*\)\s*([A-Za-z_]\w*)/gm, "method"),
      r(/\b@property\b[^;\n]*?([A-Za-z_]\w*)\s*;/g, "property"),
      r(/\btypedef\b[^;\n]*?\b([A-Za-z_]\w*)\s*;/g, "type-alias"),
    ];
    case "r": return [
      r(/\b([A-Za-z_.][\w.]*)\s*(?:<-|=)\s*function\s*\(/g, "function"),
      r(/\b([A-Za-z_.][\w.]*)\s*<-\s*(?!function\b)/g, "variable"),
    ];
    case "solidity": return [
      r(/\binterface\s+(\w+)/g, "interface"),
      r(/\b(?:contract|library)\s+(\w+)/g, "class"),
      r(/\bfunction\s+(\w+)\s*\(/g, "function"),
      r(/\bmodifier\s+(\w+)/g, "function"),
      r(/\bstruct\s+(\w+)/g, "struct"),
      r(/\benum\s+(\w+)/g, "enum"),
      r(/\bevent\s+(\w+)\s*\(/g, "variable"),
    ];
    case "nix": return [
      r(/(?:^|\n)[ \t]*(?:let\s+)?([A-Za-z_][\w'-]*)\s*=/g, "variable"),
    ];
    case "cfml": return [
      r(/<cfcomponent\b[^>]*?\bname\s*=\s*(?:"([^"]+)"|'([^']+)')/gi, "class", 1, 2),
      r(/<cffunction\b[^>]*?\bname\s*=\s*(?:"([^"]+)"|'([^']+)')/gi, "function", 1, 2),
      r(/<cfset\s+([A-Za-z_]\w*)\s*=/gi, "variable"),
      r(/<cfquery\b[^>]*?\bname\s*=\s*(?:"([^"]+)"|'([^']+)')/gi, "variable", 1, 2),
    ];
    case "cfscript": return [
      r(/\bcomponent\s+(\w+)/g, "class"),
      r(/\binterface\s+(\w+)/g, "interface"),
      r(/\bfunction\s+(\w+)\s*\(/g, "function"),
      r(/\b(?:var|local|const|let)\s+(\w+)\s*=/g, "variable"),
    ];
    case "cfquery": return [
      r(/<cfquery\b[^>]*?\bname\s*=\s*(?:"([^"]+)"|'([^']+)')/gi, "variable", 1, 2),
    ];
    case "cobol": return [
      r(/\bPROGRAM-ID\.\s*([A-Za-z][\w-]*)/gi, "module"),
      r(/^\s*(?:01|05|77)\s+([A-Za-z][\w-]*)/gim, "variable"),
      r(/^([A-Z][A-Z0-9-]*)\.\s*$/gim, "function"),
    ];
    case "vbnet": return [
      r(/\bModule\s+(\w+)/gi, "module"),
      r(/\b(?:Class|Interface|Structure|Enum)\s+(\w+)/gi, "class"),
      r(/\b(?:Function|Sub)\s+(\w+)/gi, "function"),
      r(/\bProperty\s+(\w+)/gi, "property"),
      r(/\bConst\s+(\w+)/gi, "const"),
      r(/\bDim\s+(\w+)/gi, "variable"),
    ];
    case "erlang": return [
      r(/-module\(\s*([\w@]+)\s*\)/g, "module"),
      r(/^([a-z][\w@]*)\s*\([^)]*\)\s*(?:when\b[^->]*)?->/gm, "function"),
      r(/^\s*([A-Z][\w]*)\s*=/gm, "variable"),
    ];
    case "terraform": return [
      r(/^\s*(?:resource|data)\s+"([^"]+)"(?:\s+"([^"]+)")?/gm, "variable", 2, 1),
      r(/^\s*variable\s+"([^"]+)"/gm, "variable"),
      r(/^\s*output\s+"([^"]+)"/gm, "property"),
      r(/^\s*module\s+"([^"]+)"/gm, "module"),
      r(/^\s*provider\s+"([^"]+)"/gm, "namespace"),
      { re: /^\s*locals\b/gm, kind: "namespace", fixedName: "locals" },
    ];
    default: return [];
  }
}

const LEX_CALL_KEYWORDS: ReadonlySet<string> = new Set([
  "if", "for", "while", "switch", "catch", "return", "function", "func", "fun", "def", "procedure",
  "select", "when", "new", "typeof", "sizeof", "class", "struct", "interface", "enum", "trait",
  "object", "var", "let", "const", "val", "import", "export", "package", "module", "unit",
]);

function extractLexicalFacts(
  source: string,
  path: string,
  grammar: string,
  baseSource: MultilangSyntaxFileFacts["source"],
): MultilangSyntaxFileFacts {
  const lineStarts = lineStartsOf(source);
  const bytePrefix = bytePrefixByUtf16(source);
  const rangeIn = (s: number, e: number): SyntaxRange => rangeInSource(source, lineStarts, bytePrefix, s, e);
  const { code, masked, unterminated } = maskLexical(source, grammar);
  const statements: MultilangStatementFact[] = [];
  const declarations: MultilangDeclaration[] = [];
  const calls: MultilangCallFact[] = [];
  const limitReasons: string[] = [
    `${grammar}: textual-candidate lexical fallback (partial) — no AST grammar is installed or claimed; declarations/imports/calls are bounded regex facts over comment/string-masked source, so dynamic, overloaded, macro-generated, or string-built code may be missed or misattributed`,
  ];
  if (unterminated) limitReasons.push(`${grammar}: unterminated comment/string masked to end-of-file; facts after it are not claimed`);
  let truncated = false;
  const noteTrunc = (reason: string): void => { truncated = true; if (!limitReasons.includes(reason)) limitReasons.push(reason); };

  const declNameOffsets = new Set<number>();
  const seenDecl = new Set<string>();
  const declSrc = LEX_DECL_SOURCE_CODE.has(grammar) ? code : masked;
  for (const rule of lexDeclRules(grammar)) {
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(declSrc); m !== null; m = rule.re.exec(declSrc)) {
      const name = rule.fixedName ?? (m[rule.nameGroup ?? 1] ?? (rule.altGroup !== undefined ? m[rule.altGroup] : undefined));
      if (name === undefined || name === "") continue;
      const key = `${m.index}:${name}:${rule.kind}`;
      if (seenDecl.has(key)) continue;
      seenDecl.add(key);
      if (declarations.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("declaration facts truncated at cap"); break; }
      const nameAt = m[0].indexOf(name);
      if (nameAt >= 0) declNameOffsets.add(m.index + nameAt);
      const exported = !(rule.kind === "variable" || rule.kind === "property" || rule.kind === "field");
      declarations.push({
        name, kind: rule.kind, exported, visibility: null, enclosingName: null,
        signature: m[0].trim().slice(0, MAX_SIGNATURE_CHARS),
        text: source.slice(m.index, Math.min(m.index + m[0].length, m.index + MAX_TEXT_CHARS)),
        range: rangeIn(m.index, m.index + m[0].length),
      });
    }
  }

  const pushStmt = (kind: MultilangStatementKind, start: number, end: number, specifier: string | null, bindings: MultilangStatementFact["bindings"] = [], declaredNames: readonly string[] = []): void => {
    if (statements.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("statement facts truncated at cap"); return; }
    statements.push({
      kind, text: source.slice(start, Math.min(end, start + MAX_TEXT_CHARS)), range: rangeIn(start, end),
      specifier, bindings, declaredNames, isNamespace: bindings.some((b) => b.kind === "namespace"),
      isSideEffect: bindings.length === 0, partial: specifier === null,
      targetKind: kind === "package" ? "package" : specifier !== null ? "module" : "unknown",
    });
  };
  const binding = (sourceName: string, localName: string | null, kind: SyntaxBinding["kind"], start: number, end: number): SyntaxBinding => ({
    kind, sourceName, localName, exportedName: null, isTypeOnly: false, text: sourceName, range: rangeIn(start, end),
  });
  const lastSeg = (spec: string): string => spec.split(/[.\/\\:]+/).filter((s) => s.length > 0).pop() ?? spec;

  const each = (re: RegExp, src: string, fn: (m: RegExpExecArray) => void): void => {
    re.lastIndex = 0;
    for (let m = re.exec(src); m !== null; m = re.exec(src)) fn(m);
  };
  switch (grammar) {
    case "swift":
      each(/^\s*@testable\s+import\s+([A-Za-z_][\w.]*)/gm, code, (m) => pushStmt("import", m.index, m.index + m[0].length, m[1] as string, [binding(lastSeg(m[1] as string), lastSeg(m[1] as string), "named", m.index, m.index + m[0].length)]));
      each(/^\s*import\s+([A-Za-z_][\w.]*)/gm, code, (m) => pushStmt("import", m.index, m.index + m[0].length, m[1] as string, [binding(lastSeg(m[1] as string), lastSeg(m[1] as string), "named", m.index, m.index + m[0].length)]));
      break;
    case "kotlin":
      each(/^\s*import\s+([A-Za-z_][\w.]*?)\s*$/gm, code, (m) => {
        let spec = m[1] as string; let b: SyntaxBinding;
        if (spec.endsWith(".*")) { spec = spec.slice(0, -2); b = binding("*", null, "namespace", m.index, m.index + m[0].length); }
        else b = binding(lastSeg(spec), lastSeg(spec), "named", m.index, m.index + m[0].length);
        pushStmt("import", m.index, m.index + m[0].length, spec, [b]);
      });
      break;
    case "dart":
      each(/\b(import|export|part)\s+(?:"([^"]+)"|'([^']+)')/g, code, (m) => {
        const spec = (m[2] ?? m[3]) as string;
        const kind: MultilangStatementKind = m[1] === "export" ? "export" : m[1] === "part" ? "source" : "import";
        pushStmt(kind, m.index, m.index + m[0].length, spec, kind === "import" ? [binding(lastSeg(spec.replace(/\.[^/]+$/, "")), lastSeg(spec.replace(/\.[^/]+$/, "")), "namespace", m.index, m.index + m[0].length)] : []);
      });
      break;
    case "pascal":
      each(/\buses\s+([^;]+);/gi, code, (m) => {
        for (const part of (m[1] as string).split(",")) {
          const name = part.trim().split(/\s+/)[0] as string;
          if (name !== "") pushStmt("use", m.index, m.index + m[0].length, name, [binding(name, name, "named", m.index, m.index + m[0].length)]);
        }
      });
      break;
    case "scala":
      each(/^\s*package\s+([A-Za-z_][\w.]*)/gm, code, (m) => pushStmt("package", m.index, m.index + m[0].length, m[1] as string, [], [m[1] as string]));
      each(/^\s*import\s+([A-Za-z_][\w.]*)(?:\s*\.\s*\{([^}]*)\})?/gm, code, (m) => {
        let spec = m[1] as string;
        const braces = m[2] as string | undefined;
        const binds: SyntaxBinding[] = [];
        if (braces !== undefined) {
          for (const raw of braces.split(",")) {
            const item = raw.trim(); if (item === "") continue;
            const as = /^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/.exec(item);
            binds.push(as !== null ? binding(as[1] as string, as[2] as string, "named", m.index, m.index + m[0].length) : binding(item, item, "named", m.index, m.index + m[0].length));
          }
        } else if (spec.endsWith("._")) { spec = spec.slice(0, -2); binds.push(binding("*", null, "namespace", m.index, m.index + m[0].length)); }
        else binds.push(binding(lastSeg(spec), lastSeg(spec), "named", m.index, m.index + m[0].length));
        pushStmt("import", m.index, m.index + m[0].length, spec, binds);
      });
      break;
    case "luau":
      each(/(?:\blocal\s+([A-Za-z_]\w*)\s*=\s*)?\brequire\s*\(\s*(?:"([^"]+)"|'([^']+)')\s*\)/g, code, (m) => {
        const spec = (m[2] ?? m[3]) as string;
        const local = m[1] as string | undefined;
        pushStmt("require", m.index, m.index + m[0].length, spec, local !== undefined ? [binding(spec, local, "named", m.index, m.index + m[0].length)] : []);
      });
      each(/(?:\blocal\s+([A-Za-z_]\w*)\s*=\s*)?\brequire\s+(?:"([^"]+)"|'([^']+)')(?!\s*\()/g, code, (m) => {
        const spec = (m[2] ?? m[3]) as string;
        const local = m[1] as string | undefined;
        pushStmt("require", m.index, m.index + m[0].length, spec, local !== undefined ? [binding(spec, local, "named", m.index, m.index + m[0].length)] : []);
      });
      break;
    case "objc":
      each(/^\s*#\s*(?:import|include)\s*(?:"([^"]+)"|<([^>]+)>)/gm, code, (m) => pushStmt("include", m.index, m.index + m[0].length, (m[1] ?? m[2]) as string));
      break;
    case "r":
      each(/\b(?:library|require)\s*\(\s*"?([A-Za-z_.][\w.]*)"?\s*\)/g, code, (m) => pushStmt("import", m.index, m.index + m[0].length, m[1] as string, [binding(m[1] as string, m[1] as string, "namespace", m.index, m.index + m[0].length)]));
      each(/\bsource\s*\(\s*(?:"([^"]+)"|'([^']+)')\s*\)/g, code, (m) => pushStmt("source", m.index, m.index + m[0].length, (m[1] ?? m[2]) as string));
      break;
    case "solidity":
      each(/^\s*import\s+(?:(\*)\s+as\s+(\w+)|(\{[^}]*\})\s+from\s+)?"([^"]+)"/gm, code, (m) => {
        const binds: SyntaxBinding[] = [];
        if (m[2] !== undefined) binds.push(binding("*", m[2], "namespace", m.index, m.index + m[0].length));
        else if (m[3] !== undefined) for (const raw of (m[3] as string).replace(/[{}]/g, "").split(",")) { const n = raw.trim(); if (n !== "") binds.push(binding(n, n, "named", m.index, m.index + m[0].length)); }
        pushStmt("import", m.index, m.index + m[0].length, m[4] as string, binds);
      });
      break;
    case "nix":
      each(/(?:([A-Za-z_][\w'-]*)\s*=\s*)?\bimport\s+(\.\.?\/[^\s;]+|<[^>]+>|\/[^\s;]+)/g, code, (m) => {
        const spec = (m[2] as string).replace(/;$/, "").replace(/\)$/, "");
        pushStmt("import", m.index, m.index + m[0].length, spec, m[1] !== undefined ? [binding(spec, m[1] as string, "named", m.index, m.index + m[0].length)] : []);
      });
      break;
    case "cfml":
      each(/<cfinclude\b[^>]*?\btemplate\s*=\s*(?:"([^"]+)"|'([^']+)')/gi, code, (m) => pushStmt("include", m.index, m.index + m[0].length, (m[1] ?? m[2]) as string));
      break;
    case "cfquery": {
      const m = /\bdatasource\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(code);
      if (m !== null) pushStmt("source", m.index, m.index + m[0].length, (m[1] ?? m[2]) as string);
      break;
    }
    case "cobol":
      each(/\bCOPY\s+([A-Za-z][\w-]*)\s*\./gi, code, (m) => pushStmt("include", m.index, m.index + m[0].length, m[1] as string));
      break;
    case "vbnet":
      each(/^\s*Imports\s+([A-Za-z_][\w.]*)/gim, code, (m) => pushStmt("import", m.index, m.index + m[0].length, m[1] as string, [binding(lastSeg(m[1] as string), lastSeg(m[1] as string), "named", m.index, m.index + m[0].length)]));
      break;
    case "erlang":
      each(/-include\(\s*"([^"]+)"\s*\)/g, code, (m) => pushStmt("include", m.index, m.index + m[0].length, m[1] as string));
      each(/-import\(\s*([\w@]+)\s*,\s*\[([^\]]*)\]\)/g, code, (m) => {
        const binds = (m[2] as string).split(",").map((s) => s.trim().split("/")[0] as string).filter((s) => s !== "")
          .map((n) => binding(n, n, "named", m.index, m.index + m[0].length));
        pushStmt("use", m.index, m.index + m[0].length, m[1] as string, binds);
      });
      each(/^\s*-module\(\s*([\w@]+)\s*\)/gm, code, (m) => pushStmt("package", m.index, m.index + m[0].length, m[1] as string, [], [m[1] as string]));
      break;
    case "terraform":
      each(/\bsource\s*=\s*"([^"]+)"/g, code, (m) => pushStmt("source", m.index, m.index + m[0].length, m[1] as string));
      break;
    default: break;
  }

  const seenCall = new Set<string>();
  const pushCall = (calleeText: string, start: number, end: number): void => {
    const property = calleeText.includes(".") ? (calleeText.split(".").pop() as string) : null;
    const base = calleeText.split(".")[0] ?? calleeText;
    if (LEX_CALL_KEYWORDS.has(property ?? base)) return;
    const key = `${start}:${calleeText}`;
    if (seenCall.has(key)) return;
    seenCall.add(key);
    if (calls.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("call facts truncated at cap"); return; }
    calls.push({
      kind: "call", calleeText, calleeBaseName: base, calleePropertyName: property,
      text: source.slice(start, Math.min(end, start + MAX_TEXT_CHARS)), enclosingName: null, range: rangeIn(start, end),
    });
  };
  if (grammar === "cobol") {
    each(/\bCALL\s+(?:"([^"]+)"|'([^']+)'|([A-Za-z][\w-]*))/gi, code, (m) => {
      const name = (m[1] ?? m[2] ?? m[3]) as string;
      pushCall(name, m.index, m.index + m[0].length);
    });
  }
  {
    const callRe = /([A-Za-z_][\w]*(?:[.!:][\w]+)*)\s*\(/g;
    for (let m = callRe.exec(masked); m !== null; m = callRe.exec(masked)) {
      const callee = (m[1] as string).replace(/\s+/g, "");
      if (declNameOffsets.has(m.index)) continue;
      pushCall(callee, m.index, m.index + (m[1] as string).length);
    }
  }

  const byStart = <T extends { readonly range: SyntaxRange }>(a: T, b: T): number => a.range.startUtf16 - b.range.startUtf16 || a.range.endUtf16 - b.range.endUtf16;
  statements.sort(byStart); declarations.sort(byStart); calls.sort(byStart);
  return {
    path, grammar, language: grammar,
    parseStatus: "ok",
    provenance: "verified-syntax",
    confidence: "none",
    evidenceTier: "textual-candidate",
    errors: [], truncated, limitReasons, source: baseSource,
    statements, declarations, calls, topLevelKeys: [],
  };
}

function extractArktsFacts(
  source: string,
  path: string,
  backend: MultilangAstBackend,
  baseSource: MultilangSyntaxFileFacts["source"],
): MultilangSyntaxFileFacts {
  const limitReasons = [`arkts: delegated-ast (partial) — whole file parsed with the builtin TypeScript grammar; ArkTS-only declarative syntax (@Component struct/build, decorators beyond TS) may parser-fail honestly`];
  try {
    const bf = extractSyntaxFactsFromSource(source, { path, backend, grammar: "TypeScript" });
    const failed = bf.parseStatus !== "ok" || bf.errors.length > 0;
    return {
      path, grammar: "arkts", language: "arkts",
      parseStatus: failed ? "parser-failure" : "ok",
      provenance: "verified-syntax",
      confidence: failed && bf.declarations.length === 0 ? "none" : "verified-syntax",
      evidenceTier: "delegated-ast",
      errors: bf.errors, truncated: bf.truncated, limitReasons, source: baseSource,
      statements: bf.statements.map((stmt) => ({
        kind: stmt.kind, text: stmt.text, range: stmt.range, specifier: stmt.specifier,
        bindings: stmt.bindings, declaredNames: stmt.declaredNames, isNamespace: stmt.isNamespace,
        isSideEffect: stmt.isSideEffect, partial: false, targetKind: stmt.specifier !== null ? "module" : "unknown",
      })),
      declarations: bf.declarations.map((d) => ({ name: d.name, kind: d.kind, exported: d.exported, visibility: null, enclosingName: null, signature: d.signature, text: d.text, range: d.range })),
      calls: bf.calls.map((c) => ({ kind: c.kind === "new" ? "new" as const : "call" as const, calleeText: c.calleeText, calleeBaseName: c.calleeBaseName, calleePropertyName: c.calleePropertyName, text: c.text, enclosingName: c.enclosingName, range: c.range })),
      topLevelKeys: [],
    };
  } catch (error) {
    return {
      path, grammar: "arkts", language: "arkts", parseStatus: "parser-failure",
      provenance: "verified-syntax", confidence: "none", evidenceTier: "delegated-ast",
      errors: [{ message: `parser-failure: arkts TS delegation failed: ${error instanceof Error ? error.message : String(error)}` }],
      truncated: false, limitReasons, source: baseSource,
      statements: [], declarations: [], calls: [], topLevelKeys: [],
    };
  }
}

function findBalancedBlockEnd(source: string, openBrace: number): number {
  let depth = 0;
  let i = openBrace;
  while (i < source.length) {
    const ch = source[i] as string;
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch; i++;
      while (i < source.length && source[i] !== quote) { if (source[i] === "\\") i++; i++; }
      i++; continue;
    }
    if (ch === "/" && source[i + 1] === "/") { while (i < source.length && source[i] !== "\n") i++; continue; }
    if (ch === "/" && source[i + 1] === "*") { const e = source.indexOf("*/", i + 2); i = e === -1 ? source.length : e + 2; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") { depth--; if (depth === 0) return i; }
    i++;
  }
  return -1;
}

function extractRazorFacts(
  source: string,
  path: string,
  backend: MultilangAstBackend,
  baseSource: MultilangSyntaxFileFacts["source"],
): MultilangSyntaxFileFacts {
  const lineStarts = lineStartsOf(source);
  const bytePrefix = bytePrefixByUtf16(source);
  const rangeIn = (s: number, e: number): SyntaxRange => rangeInSource(source, lineStarts, bytePrefix, s, e);
  const statements: MultilangStatementFact[] = [];
  const declarations: MultilangDeclaration[] = [];
  const calls: MultilangCallFact[] = [];
  const errors: SyntaxParseError[] = [];
  const limitReasons = [`razor: delegated-ast (partial) — @code/@functions/@{ } blocks delegate to the C# grammar and <script> blocks to TS/JS with ranges remapped to the original file; markup contributes only @using/@model statements, @expr() calls, and PascalCase component usages (markup expressions are not parsed as code)`];
  const maskSpans: { start: number; end: number }[] = [];
  let failed = false;
  let truncated = false;
  const noteTrunc = (reason: string): void => { truncated = true; if (!limitReasons.includes(reason)) limitReasons.push(reason); };

  const remapRange = (r: SyntaxRange, delta: number): SyntaxRange => rangeIn(r.startUtf16 + delta, r.endUtf16 + delta);

  const delegateCsharp = (content: string, contentStart: number, prefix: string, label: string): void => {
    maskSpans.push({ start: contentStart - 1, end: contentStart + content.length + 1 });
    const wrapped = prefix + content + "}";
    let bf: MultilangSyntaxFileFacts;
    try {
      bf = extractMultilangSyntaxFactsFromSource(wrapped, { path, backend, grammar: "csharp" });
    } catch (error) {
      failed = true;
      errors.push({ message: `razor ${label} block at line ${rangeIn(contentStart, contentStart).startLine}: parser-failure: ${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    const delta = contentStart - prefix.length;
    if (bf.parseStatus !== "ok" || bf.errors.length > 0) {
      failed = true;
      for (const e of bf.errors) errors.push({ message: `razor ${label} block at line ${rangeIn(contentStart, contentStart).startLine}: ${e.message}` });
      // Bounded lexical fallback for this block only: method shapes + calls.
      const methodRe = /\b(?:void|int|string|bool|var|Task(?:<[^>\n]+>)?|async\s+Task(?:<[^>\n]+>)?)\s+([A-Za-z_]\w*)\s*\(/g;
      for (let m = methodRe.exec(content); m !== null; m = methodRe.exec(content)) {
        if (declarations.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("declaration facts truncated at cap"); break; }
        const at = contentStart + m.index;
        declarations.push({ name: m[1] as string, kind: "method", exported: true, visibility: null, enclosingName: null, signature: m[0].trim().slice(0, MAX_SIGNATURE_CHARS), text: m[0], range: rangeIn(at, at + m[0].length) });
      }
      const callRe = /([A-Za-z_][\w]*(?:\.[A-Za-z_]\w*)*)\s*\(/g;
      for (let m = callRe.exec(content); m !== null; m = callRe.exec(content)) {
        if (calls.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("call facts truncated at cap"); break; }
        const callee = m[1] as string;
        const at = contentStart + m.index;
        calls.push({ kind: "call", calleeText: callee, calleeBaseName: callee.split(".")[0] ?? callee, calleePropertyName: callee.includes(".") ? (callee.split(".").pop() as string) : null, text: m[0], enclosingName: null, range: rangeIn(at, at + callee.length) });
      }
      return;
    }
    for (const stmt of bf.statements) {
      if (stmt.range.startUtf16 < prefix.length) continue;
      if (statements.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("statement facts truncated at cap"); break; }
      statements.push({ ...stmt, range: remapRange(stmt.range, delta), bindings: stmt.bindings.map((b) => ({ ...b, range: remapRange(b.range, delta) })) });
    }
    for (const d of bf.declarations) {
      if (d.range.startUtf16 < prefix.length) continue;
      if (declarations.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("declaration facts truncated at cap"); break; }
      declarations.push({ ...d, enclosingName: null, range: remapRange(d.range, delta) });
    }
    for (const c of bf.calls) {
      if (c.range.startUtf16 < prefix.length) continue;
      if (calls.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("call facts truncated at cap"); break; }
      calls.push({ ...c, range: remapRange(c.range, delta) });
    }
  };

  const blockRe = /@(?:code|functions)\s*\{/g;
  for (let m = blockRe.exec(source); m !== null; m = blockRe.exec(source)) {
    const brace = m.index + m[0].length - 1;
    const end = findBalancedBlockEnd(source, brace);
    if (end === -1) { failed = true; errors.push({ message: `razor @code block at line ${rangeIn(m.index, m.index).startLine}: unclosed brace; block not parsed`, range: rangeIn(m.index, source.length) }); continue; }
    delegateCsharp(source.slice(brace + 1, end), brace + 1, "class __RazorBlock { ", "@code");
  }
  const inlineRe = /@\{/g;
  for (let m = inlineRe.exec(source); m !== null; m = inlineRe.exec(source)) {
    const brace = m.index + 1;
    const end = findBalancedBlockEnd(source, brace);
    if (end === -1) { failed = true; errors.push({ message: `razor @{ } block at line ${rangeIn(m.index, m.index).startLine}: unclosed brace; block not parsed`, range: rangeIn(m.index, source.length) }); continue; }
    delegateCsharp(source.slice(brace + 1, end), brace + 1, "class __RazorBlock { void __RazorMethod() { ", "@{ }");
  }

  const scriptRe = /<script(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/script\s*>)/g;
  for (let m = scriptRe.exec(source); m !== null; m = scriptRe.exec(source)) {
    maskSpans.push({ start: m.index, end: m.index + m[0].length });
    if (m[2] === undefined) continue;
    const contentStart = m.index + m[0].indexOf(">") + 1;
    try {
      const bf = extractSyntaxFactsFromSource(m[2], { path, backend, grammar: sfcBlockGrammar(m[1]) });
      const remap = (r: SyntaxRange): SyntaxRange => rangeIn(contentStart + r.startUtf16, contentStart + r.endUtf16);
      if (bf.parseStatus !== "ok" || bf.errors.length > 0) {
        failed = true;
        for (const e of bf.errors) errors.push({ message: `razor <script> block at line ${rangeIn(m.index, m.index).startLine}: ${e.message}` });
      }
      for (const stmt of bf.statements) {
        if (statements.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("statement facts truncated at cap"); break; }
        statements.push({ kind: stmt.kind, text: stmt.text, range: remap(stmt.range), specifier: stmt.specifier, bindings: stmt.bindings.map((b) => ({ ...b, range: remap(b.range) })), declaredNames: stmt.declaredNames, isNamespace: stmt.isNamespace, isSideEffect: stmt.isSideEffect, partial: false, targetKind: stmt.specifier !== null ? "module" : "unknown" });
      }
      for (const d of bf.declarations) {
        if (declarations.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("declaration facts truncated at cap"); break; }
        declarations.push({ name: d.name, kind: d.kind, exported: d.exported, visibility: null, enclosingName: null, signature: d.signature, text: d.text, range: remap(d.range) });
      }
      for (const c of bf.calls) {
        if (calls.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("call facts truncated at cap"); break; }
        calls.push({ kind: c.kind === "new" ? "new" : "call", calleeText: c.calleeText, calleeBaseName: c.calleeBaseName, calleePropertyName: c.calleePropertyName, text: c.text, enclosingName: c.enclosingName, range: remap(c.range) });
      }
    } catch (error) {
      failed = true;
      errors.push({ message: `razor <script> block at line ${rangeIn(m.index, m.index).startLine}: parser-failure: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  const inMask = (index: number): boolean => maskSpans.some((s) => index >= s.start && index < s.end);
  const usingRe = /^\s*@(using|model)\s+([A-Za-z_][\w.]*)/gm;
  for (let m = usingRe.exec(source); m !== null; m = usingRe.exec(source)) {
    if (inMask(m.index)) continue;
    maskSpans.push({ start: m.index, end: m.index + m[0].length });
    const spec = m[2] as string;
    const last = spec.split(".").pop() as string;
    if (statements.length < MULTILANG_MAX_FACTS_PER_KIND) {
      statements.push({
        kind: "use", text: m[0], range: rangeIn(m.index, m.index + m[0].length), specifier: spec,
        bindings: [{ kind: m[1] === "using" ? "namespace" : "named", sourceName: last, localName: last, exportedName: null, isTypeOnly: false, text: spec, range: rangeIn(m.index, m.index + m[0].length) }],
        declaredNames: [], isNamespace: m[1] === "using", isSideEffect: false, partial: false, targetKind: "namespace",
      });
    } else noteTrunc("statement facts truncated at cap");
  }
  const exprRe = /@([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\(/g;
  for (let m = exprRe.exec(source); m !== null; m = exprRe.exec(source)) {
    if (inMask(m.index)) continue;
    if (calls.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("call facts truncated at cap"); break; }
    const callee = m[1] as string;
    calls.push({ kind: "call", calleeText: callee, calleeBaseName: callee.split(".")[0] ?? callee, calleePropertyName: callee.includes(".") ? (callee.split(".").pop() as string) : null, text: m[0], enclosingName: null, range: rangeIn(m.index + 1, m.index + 1 + callee.length) });
  }
  // Component (file-level) declaration: a .razor file IS its component,
  // named by the PascalCase file stem at line 1 (mirrors the SFC stem decl).
  const razorStem = sfcStem(path);
  if (/^[A-Z][A-Za-z0-9]*$/.test(razorStem)) {
    const firstBreak = source.indexOf("\n");
    const compEnd = firstBreak === -1 ? source.length : firstBreak;
    declarations.push({
      name: razorStem,
      kind: "class",
      exported: true,
      visibility: null,
      enclosingName: null,
      signature: "<razor component>",
      text: source.slice(0, Math.min(source.length, 200)),
      range: rangeIn(0, compEnd),
    });
  }
  const tagRe = /<([A-Z][A-Za-z0-9]*(?:\.[A-Z][A-Za-z0-9]*)*)/g;
  for (let m = tagRe.exec(source); m !== null; m = tagRe.exec(source)) {
    if (inMask(m.index)) continue;
    if (calls.length >= MULTILANG_MAX_FACTS_PER_KIND) { noteTrunc("call facts truncated at cap"); break; }
    const tag = m[1] as string;
    calls.push({ kind: "call", calleeText: tag, calleeBaseName: tag.split(".")[0] ?? tag, calleePropertyName: null, text: m[0], enclosingName: null, range: rangeIn(m.index, m.index + m[0].length) });
  }

  const byStart = <T extends { readonly range: SyntaxRange }>(a: T, b: T): number => a.range.startUtf16 - b.range.startUtf16 || a.range.endUtf16 - b.range.endUtf16;
  statements.sort(byStart); declarations.sort(byStart); calls.sort(byStart);
  return {
    path, grammar: "razor", language: "razor",
    parseStatus: failed ? "parser-failure" : "ok",
    provenance: "verified-syntax",
    confidence: failed && declarations.length === 0 && statements.length === 0 ? "none" : "verified-syntax",
    evidenceTier: "delegated-ast",
    errors, truncated, limitReasons, source: baseSource,
    statements, declarations, calls, topLevelKeys: [],
  };
}

/**
 * Converts raw WASM AST facts (UTF-16 offsets from `./wasm-syntax.ts`) into
 * the shared fact shapes, or returns null when the grammar is not loaded in
 * this process. ERROR-node parses are `parser-failure` with facts outside
 * ERROR nodes retained; a parse that yields no facts at all (e.g. cfquery's
 * `<cfquery>` tag wrapper or free-form COBOL, which their grammars cannot
 * represent) falls back to bounded lexical recovery, labelled
 * textual-candidate — never silently upgraded to an AST claim.
 */
function extractWasmFacts(
  source: string,
  path: string,
  grammar: string,
  baseSource: MultilangSyntaxFileFacts["source"],
  cacheScope?: string,
): MultilangSyntaxFileFacts | null {
  const raw = extractWasmSyntaxFacts(grammar, source, {
    maxFactsPerKind: MULTILANG_MAX_FACTS_PER_KIND,
    ...(cacheScope !== undefined ? { cacheScope } : {}),
  });
  if (raw === null) return null;
  const lineStarts = lineStartsOf(source);
  const bytePrefix = bytePrefixByUtf16(source);
  const rangeIn = (start: number, end: number): SyntaxRange => rangeInSource(source, lineStarts, bytePrefix, start, end);
  const textIn = (start: number, end: number): string =>
    source.slice(Math.max(0, start), Math.min(source.length, Math.max(start, end), start + MAX_TEXT_CHARS));
  const errors: SyntaxParseError[] = raw.errors.map((e) => ({
    message: e.message,
    text: textIn(e.start, e.end).slice(0, 200),
    range: rangeIn(e.start, e.end),
  }));
  const failed = errors.length > 0;
  const limitReasons: string[] = [...raw.limitReasons];
  if (failed) {
    limitReasons.push(
      "parser-failure: facts inside ERROR node(s) suppressed; complete facts outside ERROR nodes retained (see errors for line ranges)",
    );
  }
  const statements: MultilangStatementFact[] = raw.statements.map((stmt) => ({
    kind: stmt.kind,
    text: textIn(stmt.start, stmt.end),
    range: rangeIn(stmt.start, stmt.end),
    specifier: stmt.specifier,
    bindings: stmt.bindings.map((b) => ({
      kind: b.kind,
      sourceName: b.sourceName,
      localName: b.localName,
      exportedName: null,
      isTypeOnly: b.isTypeOnly,
      text: textIn(b.start, b.end),
      range: rangeIn(b.start, b.end),
    })),
    declaredNames: stmt.declaredNames,
    isNamespace: stmt.isNamespace,
    isSideEffect: stmt.isSideEffect,
    partial: stmt.partial,
    targetKind: stmt.targetKind,
  }));
  const declarations: MultilangDeclaration[] = raw.declarations.map((d) => {
    const text = textIn(d.start, d.end);
    return {
      name: d.name,
      kind: d.kind as MultilangDeclarationKind,
      exported: d.exported,
      visibility: d.visibility,
      enclosingName: d.enclosingName,
      signature: text.slice(0, MAX_SIGNATURE_CHARS),
      text,
      range: rangeIn(d.start, d.end),
    };
  });
  const calls: MultilangCallFact[] = raw.calls.map((c) => ({
    kind: c.kind,
    calleeText: c.calleeText,
    calleeBaseName: c.calleeBaseName,
    calleePropertyName: c.calleePropertyName,
    text: textIn(c.start, c.end),
    enclosingName: c.enclosingName,
    range: rangeIn(c.start, c.end),
  }));
  if (failed && declarations.length === 0 && statements.length === 0 && calls.length === 0) {
    const lex = extractLexicalFacts(source, path, grammar, baseSource);
    return {
      ...lex,
      parseStatus: "parser-failure",
      confidence: "none",
      evidenceTier: "textual-candidate",
      errors,
      truncated: lex.truncated || raw.truncated,
      limitReasons: [
        `${grammar}: tree-sitter WASM parse produced ERROR nodes and no AST facts (grammar cannot represent this source shape); facts below are bounded lexical recovery over the same source (partial)`,
        ...limitReasons,
        ...lex.limitReasons,
      ],
    };
  }
  return {
    path, grammar, language: grammar,
    parseStatus: failed ? "parser-failure" : "ok",
    provenance: "verified-syntax",
    confidence: failed && declarations.length === 0 && statements.length === 0 ? "none" : "verified-syntax",
    evidenceTier: "wasm-ast",
    errors, truncated: raw.truncated, limitReasons, source: baseSource,
    statements, declarations, calls, topLevelKeys: [],
  };
}

/** Async source extraction: preloads the WASM grammar (when applicable) then extracts synchronously. */
export async function extractMultilangSyntaxFactsFromSourceAsync(
  source: string,
  input: ExtractMultilangSyntaxFromSourceInput & { readonly wasm?: WasmEnsureOptions },
): Promise<MultilangSyntaxFileFacts> {
  const grammar = input.grammar ?? multilangGrammarForPath(input.path);
  if (grammar !== null && MULTILANG_WASM_GRAMMARS.has(grammar)) {
    await ensureWasmGrammar(grammar, {
      ...input.wasm,
      rootHint: input.wasm?.rootHint ?? input.cacheScope,
    });
  }
  return extractMultilangSyntaxFactsFromSource(source, input);
}

/**
 * Extracts multi-language syntax facts from one already-read source with a supplied
 * backend (sync; the caller gates `ensureLanguage` — see the FromFile variant). Never
 * throws for grammar/parser/limit conditions: they become labelled statuses.
 */
export function extractMultilangSyntaxFactsFromSource(
  source: string,
  input: ExtractMultilangSyntaxFromSourceInput,
): MultilangSyntaxFileFacts {
  const grammar = input.grammar ?? multilangGrammarForPath(input.path);
  const maxSourceBytes = input.maxSourceBytes ?? MULTILANG_MAX_SOURCE_BYTES;
  const byteLength = Buffer.byteLength(source, "utf8");
  const baseSource = {
    byteLength,
    utf16Length: source.length,
    lineCount: source.split("\n").length,
  };
  const empty = (
    parseStatus: SyntaxParseStatus,
    errors: readonly SyntaxParseError[],
    truncated = false,
    limitReasons: readonly string[] = [],
  ): MultilangSyntaxFileFacts => ({
    path: input.path,
    grammar,
    language: grammar,
    parseStatus,
    provenance: "verified-syntax",
    confidence: "none",
    evidenceTier: evidenceTierOf(grammar),
    errors,
    truncated,
    limitReasons,
    source: baseSource,
    statements: [],
    declarations: [],
    calls: [],
    topLevelKeys: [],
  });

  if (grammar === null) {
    return empty("unsupported-extension", [
      { message: `unsupported-extension: no syntax grammar for path "${input.path}"; handled by caller` },
    ]);
  }
  if (byteLength > maxSourceBytes) {
    return empty(
      "too-large",
      [{ message: `source-too-large: ${byteLength} bytes exceeds the ${maxSourceBytes}-byte cap; not parsed` }],
      true,
      [`source byte length ${byteLength} > cap ${maxSourceBytes}`],
    );
  }

  if (MULTILANG_SFC_GRAMMARS.has(grammar)) {
    return extractSfcFacts(source, input.path, grammar, input.backend, baseSource);
  }
  if (MULTILANG_CUSTOM_FILE_GRAMMARS.has(grammar)) {
    return extractCustomFileFacts(source, input.path, grammar, baseSource);
  }
  if (grammar === "razor") {
    return extractRazorFacts(source, input.path, input.backend, baseSource);
  }
  if (MULTILANG_WASM_GRAMMARS.has(grammar)) {
    const wasm = extractWasmFacts(source, input.path, grammar, baseSource, input.cacheScope);
    if (wasm !== null) return wasm;
    // WASM grammar not loaded in this process: honest labelled fallback only
    // (ArkTS keeps its TS delegation; everything else bounded lexical).
    if (grammar === "arkts") {
      return extractArktsFacts(source, input.path, input.backend, baseSource);
    }
    const lex = extractLexicalFacts(source, input.path, grammar, baseSource);
    return {
      ...lex,
      limitReasons: [
        `${grammar}: tree-sitter WASM grammar not loaded in this process (preload via ensureWasmGrammar); bounded lexical fallback (partial) — never an AST claim`,
        ...lex.limitReasons,
      ],
    };
  }

  let root: MultilangAstNodeLike;
  try {
    root = input.backend.parse(grammar, source).root() as MultilangAstNodeLike;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return empty("parser-failure", [{ message: `parser-failure: ${detail}` }]);
  }

  const lineStarts = lineStartsOf(source);
  const bytePrefix = bytePrefixByUtf16(source);
  const limitReasons: string[] = [];
  let truncated = false;
  const noteTruncation = (reason: string): void => {
    truncated = true;
    if (!limitReasons.includes(reason)) limitReasons.push(reason);
  };

  const clampIndex = (index: number): number =>
    Math.max(0, Math.min(source.length, Math.floor(index)));
  const makeRange = (startRaw: number, endRaw: number): SyntaxRange => {
    const startUtf16 = clampIndex(startRaw);
    const endUtf16 = Math.max(startUtf16, clampIndex(endRaw));
    const startLineIndex = lineAt(lineStarts, startUtf16);
    const endLineIndex = lineAt(lineStarts, endUtf16);
    return {
      startLine: startLineIndex + 1,
      endLine: endLineIndex + 1,
      startColumnUtf16: startUtf16 - (lineStarts[startLineIndex] as number),
      endColumnUtf16: endUtf16 - (lineStarts[endLineIndex] as number),
      startUtf16,
      endUtf16,
      startByte: bytePrefix[startUtf16] as number,
      endByte: bytePrefix[endUtf16] as number,
    };
  };
  const nodeRange = (node: MultilangAstNodeLike): SyntaxRange => {
    const range = node.range();
    return makeRange(range.start.index, range.end.index);
  };
  const slice = (node: MultilangAstNodeLike, cap = MAX_TEXT_CHARS): { text: string; truncated: boolean } => {
    const range = node.range();
    const start = clampIndex(range.start.index);
    const end = Math.max(start, clampIndex(range.end.index));
    if (end - start <= cap) return { text: source.slice(start, end), truncated: false };
    noteTruncation("fact text truncated at cap");
    return { text: source.slice(start, start + cap), truncated: true };
  };
  const sliceBetween = (startRaw: number, endRaw: number): string =>
    source.slice(clampIndex(startRaw), clampIndex(endRaw));

  const errors: SyntaxParseError[] = [];
  const errorStarts = new Set<number>();
  const statements: MultilangStatementFact[] = [];
  const declarations: MultilangDeclaration[] = [];
  const calls: MultilangCallFact[] = [];
  const topLevelKeys: MultilangTopLevelKey[] = [];

  // ---- generic node helpers -------------------------------------------------
  const kids = (node: MultilangAstNodeLike): readonly MultilangAstNodeLike[] =>
    node.children() as readonly MultilangAstNodeLike[];
  const childOfKind = (node: MultilangAstNodeLike, kinds: ReadonlySet<string>): MultilangAstNodeLike | undefined =>
    kids(node).find((child) => kinds.has(child.kind()));
  const childrenOfKind = (node: MultilangAstNodeLike, kind: string): MultilangAstNodeLike[] =>
    kids(node).filter((child) => child.kind() === kind);
  const hasChildKind = (node: MultilangAstNodeLike, kind: string): boolean =>
    kids(node).some((child) => child.kind() === kind);
  const fieldNode = (node: MultilangAstNodeLike, name: string): MultilangAstNodeLike | undefined => {
    try {
      const found = node.field?.(name);
      return found ?? undefined;
    } catch {
      return undefined;
    }
  };
  const directChildText = (node: MultilangAstNodeLike, kinds: ReadonlySet<string>): string | null =>
    childOfKind(node, kinds)?.text() ?? null;

  const collectLeaves = (node: MultilangAstNodeLike, out: MultilangAstNodeLike[] = []): MultilangAstNodeLike[] => {
    const children = kids(node);
    if (children.length === 0 || node.isLeaf()) {
      out.push(node);
      return out;
    }
    for (const child of children) collectLeaves(child, out);
    return out;
  };
  const subtreeHasError = (node: MultilangAstNodeLike): boolean =>
    node.kind() === "ERROR" || kids(node).some((child) => subtreeHasError(child));
  const isIdentifierLeaf = (node: MultilangAstNodeLike): boolean =>
    IDENTIFIER_KINDS.has(node.kind()) || /identifier$/.test(node.kind());
  /** Leftmost identifier-ish leaf text (the `obj` of `obj.method`, the `app` of `app::fn`). */
  const firstIdentifierText = (node: MultilangAstNodeLike): string | null => {
    for (const leaf of collectLeaves(node)) {
      if (isIdentifierLeaf(leaf)) return leaf.text();
    }
    return null;
  };
  /** Rightmost identifier-ish leaf text (the `method` of `obj.method`, the `fn` of `app::fn`). */
  const lastIdentifierText = (node: MultilangAstNodeLike): string | null => {
    const leaves = collectLeaves(node);
    for (let i = leaves.length - 1; i >= 0; i--) {
      const leaf = leaves[i] as MultilangAstNodeLike;
      if (isIdentifierLeaf(leaf)) return leaf.text();
    }
    return null;
  };
  /** Name of a declaration: an explicit tree-sitter `name` field when present, else a direct identifier child. */
  const declaredNameOf = (node: MultilangAstNodeLike): string | null => {
    const named = fieldNode(node, "name");
    if (named !== undefined) return firstIdentifierText(named) ?? named.text();
    return directChildText(node, IDENTIFIER_KINDS);
  };

  /** Unquoted string content: `string_content`-style descendant, else delimiter stripping (`"x"`, `'x'`, `<x>`, backs). */
  const stringInnerText = (node: MultilangAstNodeLike): string => {
    const contentKinds = new Set(["string_content", "interpreted_string_literal_content", "string_fragment"]);
    for (const leaf of collectLeaves(node)) {
      if (contentKinds.has(leaf.kind())) return leaf.text();
    }
    const raw = node.text();
    if (raw.length >= 2) {
      const first = raw[0] as string;
      const last = raw[raw.length - 1] as string;
      if ((first === '"' && last === '"') || (first === "'" && last === "'") || (first === "`" && last === "`") || (first === "<" && last === ">")) {
        return raw.slice(1, -1);
      }
    }
    return raw;
  };

  const signatureOf = (node: MultilangAstNodeLike, wholeText: string): string => {
    let end: number | undefined;
    const params = childOfKind(node, new Set(["parameters", "parameter_list", "formal_parameters"]));
    if (params !== undefined) {
      end = params.range().end.index;
      const idx = kids(node).indexOf(params);
      const next = kids(node)[idx + 1];
      if (next !== undefined && !BODY_KINDS.has(next.kind())) end = next.range().end.index;
    } else {
      const body = childOfKind(node, BODY_KINDS);
      if (body !== undefined) end = body.range().start.index;
    }
    let signature: string;
    if (end !== undefined) {
      signature = source.slice(clampIndex(node.range().start.index), clampIndex(end)).trimEnd();
    } else {
      signature = wholeText.split("\n")[0]?.trimEnd() ?? wholeText;
    }
    const flat = signature.replace(/\s+/g, " ").trim();
    return flat.length > MAX_SIGNATURE_CHARS ? `${flat.slice(0, MAX_SIGNATURE_CHARS)}...` : flat;
  };

  const emitStatement = (stmt: MultilangStatementFact): void => {
    if (statements.length >= MULTILANG_MAX_FACTS_PER_KIND) {
      noteTruncation("statement facts truncated at cap");
      return;
    }
    statements.push(stmt);
  };
  const emitDeclaration = (decl: MultilangDeclaration): void => {
    if (declarations.length >= MULTILANG_MAX_FACTS_PER_KIND) {
      noteTruncation("declaration facts truncated at cap");
      return;
    }
    declarations.push(decl);
  };
  const emitCall = (call: MultilangCallFact): void => {
    if (calls.length >= MULTILANG_MAX_FACTS_PER_KIND) {
      noteTruncation("call facts truncated at cap");
      return;
    }
    calls.push(call);
  };

  const mkBinding = (node: MultilangAstNodeLike, partial: {
    kind: SyntaxBinding["kind"];
    sourceName: string | null;
    localName: string | null;
    exportedName?: string | null;
  }): SyntaxBinding => ({
    kind: partial.kind,
    sourceName: partial.sourceName,
    localName: partial.localName,
    exportedName: partial.exportedName ?? null,
    isTypeOnly: false,
    text: slice(node).text,
    range: nodeRange(node),
  });

  const baseStatement = (node: MultilangAstNodeLike, over: Partial<MultilangStatementFact> & { kind: MultilangStatementKind }): MultilangStatementFact => ({
    kind: over.kind,
    text: over.text ?? slice(node, source.length).text,
    range: over.range ?? nodeRange(node),
    specifier: over.specifier ?? null,
    bindings: over.bindings ?? [],
    declaredNames: over.declaredNames ?? [],
    isNamespace: over.isNamespace ?? false,
    isSideEffect: over.isSideEffect ?? false,
    partial: over.partial ?? false,
    targetKind: over.targetKind ?? "module",
  });

  /** Emit one declaration fact for `node` (text/signature derived from the node itself). */
  const emitDeclFor = (
    node: MultilangAstNodeLike,
    name: string | null,
    kind: MultilangDeclarationKind,
    ctx: WalkContext,
    over: { exported?: boolean; visibility?: string | null } = {},
  ): void => {
    const { text } = slice(node);
    emitDeclaration({
      name,
      kind,
      exported: over.exported ?? false,
      visibility: over.visibility ?? null,
      enclosingName: ctx.enclosingName,
      signature: signatureOf(node, text),
      text,
      range: nodeRange(node),
    });
  };

  // ---- visibility helpers ---------------------------------------------------
  const rustVisibility = (node: MultilangAstNodeLike): { exported: boolean; visibility: string | null } => {
    const vis = childOfKind(node, new Set(["visibility_modifier"]));
    if (vis === undefined) return { exported: false, visibility: null };
    const text = vis.text().trim();
    return { exported: text.startsWith("pub"), visibility: text };
  };
  const javaStyleVisibility = (node: MultilangAstNodeLike): { exported: boolean; visibility: string | null } => {
    const texts: string[] = [];
    for (const child of kids(node)) {
      if (child.kind() === "modifiers" || child.kind() === "modifier") texts.push(child.text());
    }
    const tokens = texts.join(" ").split(/\s+/).filter(Boolean);
    const visibility = tokens.find((t) => t === "public" || t === "private" || t === "protected") ?? null;
    return { exported: visibility === "public", visibility };
  };
  const goExported = (name: string | null): boolean =>
    name !== null && /^[A-Z]/.test(name);

  // ---- call helper ----------------------------------------------------------
  const ARG_KINDS: ReadonlySet<string> = new Set(["argument_list", "arguments", "token_tree"]);
  const MEMBER_CALLEE_KINDS: ReadonlySet<string> = new Set([
    "attribute",
    "selector_expression",
    "field_expression",
    "scoped_identifier",
    "qualified_identifier",
    "member_access_expression",
    "dot_index_expression",
    "colon_index_expression",
  ]);
  /**
   * Emits a call fact for a call-shaped node. `calleeExtraSkip` drops leading children
   * (Java/C# `new`) from the callee text. Returns the callee text for callers that need
   * to special-case it (require detection), or null when suppressed by `suppress`.
   */
  const emitCallFor = (
    node: MultilangAstNodeLike,
    ctx: WalkContext,
    opts: { kind?: MultilangCallFact["kind"]; calleeSkipKinds?: ReadonlySet<string>; suppress?: boolean } = {},
  ): string | null => {
    const children = kids(node);
    const argIndex = children.findIndex((c) => ARG_KINDS.has(c.kind()));
    const skip = opts.calleeSkipKinds ?? new Set<string>();
    let calleeStartIdx = 0;
    while (calleeStartIdx < children.length && skip.has((children[calleeStartIdx] as MultilangAstNodeLike).kind())) {
      calleeStartIdx++;
    }
    const calleeEnd = argIndex === -1 ? node.range().end.index : (children[argIndex] as MultilangAstNodeLike).range().start.index;
    const firstCallee = children[calleeStartIdx];
    const calleeText =
      firstCallee !== undefined
        ? sliceBetween(firstCallee.range().start.index, calleeEnd).trimEnd()
        : "";
    if (opts.suppress === true) return calleeText;
    // Leaves of the callee part only (children before the argument list, minus skipped).
    const calleeLeaves: MultilangAstNodeLike[] = [];
    const calleeChildren = children.slice(calleeStartIdx, argIndex === -1 ? children.length : argIndex);
    for (const child of calleeChildren) collectLeaves(child, calleeLeaves);
    const base = calleeLeaves.find((leaf) => isIdentifierLeaf(leaf) || leaf.kind() === "self")?.text() ?? null;
    const calleeKind = calleeChildren.find((c) => !skip.has(c.kind()))?.kind() ?? "";
    let property: string | null = null;
    if (MEMBER_CALLEE_KINDS.has(calleeKind) || calleeChildren.length > 1) {
      for (let i = calleeLeaves.length - 1; i >= 0; i--) {
        const leaf = calleeLeaves[i] as MultilangAstNodeLike;
        if (isIdentifierLeaf(leaf)) {
          property = leaf.text();
          break;
        }
      }
      if (property === base) property = null;
    }
    emitCall({
      kind: opts.kind ?? "call",
      calleeText,
      calleeBaseName: base,
      calleePropertyName: property,
      text: slice(node).text,
      enclosingName: ctx.enclosingName,
      range: nodeRange(node),
    });
    return calleeText;
  };

  // ---- per-language statement helpers ---------------------------------------
  const pythonImportBindings = (nameNode: MultilangAstNodeLike): SyntaxBinding => {
    if (nameNode.kind() === "aliased_import") {
      const source = kids(nameNode).find((c) => c.kind() === "dotted_name" || c.kind() === "identifier");
      const alias = kids(nameNode).filter((c) => c.kind() === "identifier").at(-1);
      const sourceName = source?.text() ?? null;
      return mkBinding(nameNode, {
        kind: "named",
        sourceName,
        localName: alias?.text() ?? (sourceName !== null ? sourceName.split(".")[0] ?? sourceName : null),
      });
    }
    const sourceName = nameNode.text();
    return mkBinding(nameNode, {
      kind: "named",
      sourceName,
      localName: sourceName.split(".")[0] ?? sourceName,
    });
  };

  const rustUseBindingsFromList = (list: MultilangAstNodeLike): SyntaxBinding[] => {
    const out: SyntaxBinding[] = [];
    for (const child of kids(list)) {
      if (child.kind() === "identifier") {
        out.push(mkBinding(child, { kind: "named", sourceName: child.text(), localName: child.text() }));
      } else if (child.kind() === "use_as_clause") {
        const parts = kids(child);
        const sourceNode = parts[0];
        const localNode = parts.filter((c) => c.kind() === "identifier").at(-1);
        out.push(mkBinding(child, {
          kind: "named",
          sourceName: sourceNode?.text() ?? null,
          localName: localNode?.text() ?? sourceNode?.text() ?? null,
        }));
      } else if (child.kind() === "scoped_identifier" || child.kind() === "use_wildcard") {
        out.push(mkBinding(child, {
          kind: child.kind() === "use_wildcard" ? "namespace" : "named",
          sourceName: lastIdentifierText(child),
          localName: child.kind() === "use_wildcard" ? null : lastIdentifierText(child),
        }));
      }
    }
    return out;
  };

  /** First string-literal argument of a call's argument list, unquoted; null when dynamic/absent. */
  const firstStringArgument = (node: MultilangAstNodeLike): { specifier: string | null; node: MultilangAstNodeLike | null } => {
    const list = childOfKind(node, new Set(["argument_list", "arguments"]));
    if (list === undefined) return { specifier: null, node: null };
    const str = kids(list).find((c) => c.kind() === "string" || c.kind() === "string_literal");
    if (str === undefined) return { specifier: null, node: null };
    return { specifier: stringInnerText(str), node: str };
  };

  /** C/C++ declarator helpers: `int f()` / `ptr* f()` / `ns::f()` -> name + is-function. */
  const findFunctionDeclarator = (node: MultilangAstNodeLike): MultilangAstNodeLike | undefined => {
    if (node.kind() === "function_declarator") return node;
    for (const child of kids(node)) {
      const found = findFunctionDeclarator(child);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const cDeclaratorName = (declarator: MultilangAstNodeLike): string | null => {
    if (declarator.kind() === "function_declarator") {
      const inner = kids(declarator)[0];
      if (inner === undefined) return null;
      // Out-of-line definitions `ns::fn`: the rightmost identifier is the function name.
      return lastIdentifierText(inner) ?? firstIdentifierText(inner);
    }
    if (declarator.kind() === "init_declarator") {
      const inner = kids(declarator).find((c) => c.kind() !== "=");
      return inner !== undefined ? (firstIdentifierText(inner) ?? inner.text()) : null;
    }
    return firstIdentifierText(declarator) ?? directChildText(declarator, IDENTIFIER_KINDS);
  };

  // ---- main walk --------------------------------------------------------------
  interface PendingLocal { readonly name: string; readonly node: MultilangAstNodeLike }
  const pendingLuaLocal = (node: MultilangAstNodeLike): PendingLocal | null => {
    const assign = childOfKind(node, new Set(["assignment_statement"]));
    if (assign === undefined) return null;
    const varList = childOfKind(assign, new Set(["variable_list"]));
    const firstVar = varList !== undefined ? kids(varList).find((c) => c.kind() === "identifier") : undefined;
    return firstVar !== undefined ? { name: firstVar.text(), node } : null;
  };

  const isMethodCtx = (ctx: WalkContext): boolean =>
    ctx.enclosingKind === "class" || ctx.enclosingKind === "impl" || ctx.enclosingKind === "trait" || ctx.enclosingKind === "module";

  const descend = (node: MultilangAstNodeLike, ctx: WalkContext): void => {
    let current = ctx;
    for (const child of kids(node)) {
      if (child.kind() === "access_specifier") {
        current = { ...current, visibility: child.text().trim() };
      }
      visit(child, current);
    }
  };

  const functionCtx = (ctx: WalkContext, name: string | null): WalkContext => ({
    enclosingName: name ?? ctx.enclosingName,
    enclosingKind: "function",
    visibility: null,
    exported: false,
    insideError: ctx.insideError,
  });

  function visit(node: MultilangAstNodeLike, ctx: WalkContext): void {
    const kind = node.kind();
    if (kind === "ERROR") {
      const range = nodeRange(node);
      if (!ctx.insideError && errors.length < MAX_ERRORS) {
        const start = node.range().start.index;
        if (!errorStarts.has(start)) {
          errorStarts.add(start);
          const { text } = slice(node, 200);
          errors.push({
            message: `parse ERROR node at line ${range.startLine}: ${JSON.stringify(text.slice(0, 80))}; facts inside the ERROR node are suppressed, facts outside ERROR nodes are retained`,
            text,
            range,
          });
        }
      }
      const suppressionReason =
        "parser-failure: facts inside ERROR node(s) suppressed (complete body-bearing constructs recovered); facts outside ERROR nodes retained (see errors for line ranges)";
      if (!limitReasons.includes(suppressionReason)) limitReasons.push(suppressionReason);
      // Descend suppressed: tree-sitter recovery invents orphan fragments there
      // (bash `then`/`fi` become commands), which must not become facts. Complete
      // body-bearing constructs are recovered by the insideError gate in visit().
      // The retained root tree still lets the YAML pass below recover complete
      // document-level pairs. Sibling ERROR nodes are visited and reported too.
      for (const child of kids(node)) visit(child, { ...ctx, insideError: true });
      return;
    }
    if (ctx.insideError) {
      const recoverable =
        node.isNamed?.() !== false &&
        !subtreeHasError(node) &&
        kids(node).some((child) => RECOVERY_CONTAINER_KINDS.has(child.kind()));
      if (!recoverable) {
        for (const child of kids(node)) visit(child, ctx);
        return;
      }
      ctx = { ...ctx, insideError: false };
    }

    switch (grammar) {
      case "python": visitPython(node, ctx); return;
      case "rust": visitRust(node, ctx); return;
      case "go": visitGo(node, ctx); return;
      case "java": visitJava(node, ctx); return;
      case "c":
      case "cpp": visitC(node, ctx); return;
      case "csharp": visitCSharp(node, ctx); return;
      case "ruby": visitRuby(node, ctx); return;
      case "lua": visitLua(node, ctx); return;
      case "bash": visitBash(node, ctx); return;
      case "php": visitPhp(node, ctx); return;
      default:
        descend(node, ctx);
        return;
    }
  }

  // ---- Python ---------------------------------------------------------------
  function visitPython(node: MultilangAstNodeLike, ctx: WalkContext): void {
    const kind = node.kind();
    if (kind === "import_statement") {
      const nameNodes = kids(node).filter((c) => c.kind() === "dotted_name" || c.kind() === "aliased_import");
      const bindings = nameNodes.map(pythonImportBindings);
      emitStatement(baseStatement(node, {
        kind: "import",
        specifier: bindings[0]?.sourceName ?? null,
        bindings,
        partial: nameNodes.length > 1,
      }));
      return;
    }
    if (kind === "import_from_statement") {
      const moduleNode = fieldNode(node, "module_name") ?? childOfKind(node, new Set(["dotted_name", "relative_import"]));
      const bindings: SyntaxBinding[] = [];
      let partial = false;
      // Names follow the `import` keyword; the module node itself precedes it (identity
      // comparisons against field() results are unreliable — wrappers differ per call).
      const importKeywordIndex = kids(node).findIndex((c) => c.kind() === "import");
      for (const [index, child] of kids(node).entries()) {
        if (index <= importKeywordIndex) continue;
        if (child.kind() === "dotted_name") bindings.push(pythonImportBindings(child));
        else if (child.kind() === "aliased_import") bindings.push(pythonImportBindings(child));
        else if (child.kind() === "wildcard_import") {
          partial = true;
          bindings.push(mkBinding(child, { kind: "namespace", sourceName: "*", localName: null }));
        }
      }
      emitStatement(baseStatement(node, {
        kind: "import",
        specifier: moduleNode?.text() ?? null,
        bindings,
        partial,
        isNamespace: bindings.some((b) => b.kind === "namespace"),
      }));
      return;
    }
    if (kind === "future_import_statement") {
      const nameNodes = kids(node).filter((c) => c.kind() === "dotted_name" || c.kind() === "aliased_import");
      emitStatement(baseStatement(node, {
        kind: "import",
        specifier: "__future__",
        bindings: nameNodes.map(pythonImportBindings),
      }));
      return;
    }
    if (kind === "function_definition") {
      const name = declaredNameOf(node);
      emitDeclFor(node, name, isMethodCtx(ctx) ? "method" : "function", ctx);
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "class_definition") {
      const name = declaredNameOf(node);
      emitDeclFor(node, name, "class", ctx);
      descend(node, { ...ctx, enclosingName: name ?? ctx.enclosingName, enclosingKind: "class", visibility: null });
      return;
    }
    if (kind === "type_alias_statement") {
      const left = fieldNode(node, "left");
      emitDeclFor(node, left !== undefined ? firstIdentifierText(left) : null, "type-alias", ctx);
      descend(node, ctx);
      return;
    }
    if (kind === "assignment") {
      const left = fieldNode(node, "left") ?? kids(node)[0];
      if (left !== undefined && left.kind() === "identifier") {
        emitDeclFor(node, left.text(), "variable", ctx);
      } else if (left !== undefined && (left.kind() === "pattern_list" || left.kind() === "tuple_pattern" || left.kind() === "list_pattern")) {
        for (const leaf of collectLeaves(left)) {
          if (leaf.kind() === "identifier") emitDeclFor(node, leaf.text(), "variable", ctx);
        }
      }
      descend(node, ctx);
      return;
    }
    if (kind === "call") {
      emitCallFor(node, ctx);
      descend(node, ctx);
      return;
    }
    descend(node, ctx);
  }

  // ---- Rust macro token trees ----------------------------------------------
  // Inside a `token_tree`, tree-sitter-rust keeps a flat token stream: a call is
  // the syntactic shape `path(token_tree)` (path = identifiers joined by `.`/`::`,
  // optional turbofish), a member call is `base.method(token_tree)`. We only mine
  // that shape, skip string literals (their text is never tokenized as code) and
  // macro-definition/method-variable guards (`fn name()`, `$name(...)`), and only
  // for macros in RUST_EVALUATING_MACROS — unknown macro arguments may be
  // discarded/stringified/generated, so mining them would be guessing.
  const RUST_TOKEN_KEYWORDS: ReadonlySet<string> = new Set([
    "as", "async", "await", "break", "const", "continue", "dyn", "else", "enum", "extern",
    "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut",
    "pub", "ref", "return", "static", "struct", "trait", "true", "type", "unsafe", "use", "where", "while",
  ]);
  const RUST_TOKEN_GUARD_PREV: ReadonlySet<string> = new Set([
    "fn", "struct", "enum", "trait", "type", "mod", "let", "mut", "pub", "const", "static", "union", "impl",
  ]);
  const isRustSegment = (node: MultilangAstNodeLike): boolean =>
    node.kind() === "identifier" || node.kind() === "type_identifier" || node.kind() === "field_identifier" ||
    node.kind() === "crate" || node.kind() === "self" || node.kind() === "super";
  const isParenTokenTree = (node: MultilangAstNodeLike): boolean =>
    node.kind() === "token_tree" && kids(node)[0]?.text() === "(";
  const OPAQUE_MACRO_LIMIT =
    "rust: opaque macro invocation(s) are not mined for calls; macro-generated/unknown code may call functions invisibly (caller evidence is partial)";

  function rustMacroName(node: MultilangAstNodeLike): string {
    const before = kids(node).filter((c) => c.kind() !== "token_tree");
    const leaves: MultilangAstNodeLike[] = [];
    for (const child of before) collectLeaves(child, leaves);
    for (let i = leaves.length - 1; i >= 0; i--) {
      const leaf = leaves[i] as MultilangAstNodeLike;
      if (isIdentifierLeaf(leaf)) return leaf.text();
    }
    return "";
  }

  function scanRustTokenList(tokens: readonly MultilangAstNodeLike[], ctx: WalkContext): void {
    let i = 0;
    while (i < tokens.length) {
      const child = tokens[i] as MultilangAstNodeLike;
      const kind = child.kind();
      if (kind === "macro_invocation") {
        handleRustMacro(child, ctx);
        i++;
        continue;
      }
      if (kind === "call_expression") {
        emitCallFor(child, ctx);
        descend(child, ctx);
        i++;
        continue;
      }
      if (kind === "token_tree") {
        scanRustTokenTree(child, ctx);
        i++;
        continue;
      }
      if (isRustSegment(child)) {
        const prev = tokens[i - 1];
        if (prev !== undefined && (prev.text() === "." || prev.text() === "::" || prev.text() === "$" || RUST_TOKEN_GUARD_PREV.has(prev.text()))) {
          i++;
          continue;
        }
        if (RUST_TOKEN_KEYWORDS.has(child.text())) {
          i++;
          continue;
        }
        const segments: MultilangAstNodeLike[] = [child];
        let j = i;
        let malformed = false;
        for (;;) {
          const sep = tokens[j + 1];
          if (sep === undefined || (sep.text() !== "." && sep.text() !== "::")) break;
          const next = tokens[j + 2];
          if (sep.text() === "::" && next?.text() === "<") {
            // Turbofish `path::<T>(...)`: skip the balanced <...> then expect `(`.
            let depth = 0;
            let k = j + 2;
            while (k < tokens.length) {
              const t = (tokens[k] as MultilangAstNodeLike).text();
              if (t === "<") depth++;
              else if (t === ">") {
                depth--;
                if (depth === 0) break;
              }
              k++;
            }
            if (depth !== 0) malformed = true;
            j = k;
            break;
          }
          if (next !== undefined && isRustSegment(next) && !RUST_TOKEN_KEYWORDS.has(next.text())) {
            segments.push(next);
            j += 2;
            continue;
          }
          break;
        }
        const arg = malformed ? undefined : tokens[j + 1];
        if (arg !== undefined && isParenTokenTree(arg)) {
          const start = child.range().start.index;
          const argStart = arg.range().start.index;
          const end = arg.range().end.index;
          const base = segments.find((s) => isIdentifierLeaf(s) || s.kind() === "self")?.text() ?? (segments[0] as MultilangAstNodeLike).text();
          let property: string | null = segments.length > 1 ? (segments[segments.length - 1] as MultilangAstNodeLike).text() : null;
          if (property === base) property = null;
          let fullText = sliceBetween(start, end);
          if (fullText.length > MAX_TEXT_CHARS) {
            noteTruncation("fact text truncated at cap");
            fullText = fullText.slice(0, MAX_TEXT_CHARS);
          }
          emitCall({
            kind: "call",
            calleeText: sliceBetween(start, argStart).trimEnd(),
            calleeBaseName: base,
            calleePropertyName: property,
            text: fullText,
            enclosingName: ctx.enclosingName,
            range: makeRange(start, end),
          });
          scanRustTokenTree(arg, ctx);
          i = j + 2;
          continue;
        }
        i++;
        continue;
      }
      // Any other composite token (grouping kinds tree-sitter keeps here): scan its
      // children as a token list, except literals whose text is never code.
      if (kids(child).length > 0 && kind !== "string_literal" && kind !== "char_literal" && kind !== "byte_literal" && kind !== "raw_string_literal") {
        scanRustTokenList(kids(child), ctx);
      }
      i++;
    }
  }

  function scanRustTokenTree(tokenTree: MultilangAstNodeLike, ctx: WalkContext): void {
    const all = kids(tokenTree);
    const first = all[0];
    const last = all[all.length - 1];
    const delimiters = new Set(["(", "[", "{", ")", "]", "}"]);
    const inner = all.length >= 2 && first !== undefined && last !== undefined && delimiters.has(first.text()) && delimiters.has(last.text())
      ? all.slice(1, -1)
      : all;
    scanRustTokenList(inner, ctx);
  }

  function handleRustMacro(node: MultilangAstNodeLike, ctx: WalkContext): void {
    emitCallFor(node, ctx, { kind: "macro" });
    if (!RUST_EVALUATING_MACROS.has(rustMacroName(node))) {
      if (!limitReasons.includes(OPAQUE_MACRO_LIMIT)) limitReasons.push(OPAQUE_MACRO_LIMIT);
      return;
    }
    const tree = childOfKind(node, new Set(["token_tree"]));
    if (tree !== undefined) scanRustTokenTree(tree, ctx);
  }

  // ---- Rust -------------------------------------------------------------------
  function visitRust(node: MultilangAstNodeLike, ctx: WalkContext): void {
    const kind = node.kind();
    if (kind === "use_declaration") {
      const body = kids(node).find((c) => c.kind() !== "use" && c.kind() !== ";");
      if (body !== undefined) {
        if (body.kind() === "scoped_use_list") {
          const prefix = kids(body)[0];
          const list = childOfKind(body, new Set(["use_list"]));
          emitStatement(baseStatement(node, {
            kind: "use",
            specifier: prefix?.text() ?? null,
            bindings: list !== undefined ? rustUseBindingsFromList(list) : [],
            text: slice(node).text,
          }));
        } else if (body.kind() === "use_wildcard") {
          emitStatement(baseStatement(node, {
            kind: "use",
            specifier: body.text(),
            bindings: [mkBinding(body, { kind: "namespace", sourceName: "*", localName: null })],
            isNamespace: true,
            partial: true,
          }));
        } else {
          const last = lastIdentifierText(body);
          emitStatement(baseStatement(node, {
            kind: "use",
            specifier: body.text(),
            bindings: [mkBinding(body, { kind: "named", sourceName: last, localName: last })],
          }));
        }
      }
      return;
    }
    if (kind === "mod_item") {
      const name = directChildText(node, new Set(["identifier"]));
      emitDeclFor(node, name, "module", ctx, rustVisibility(node));
      if (!hasChildKind(node, "declaration_list") && name !== null) {
        emitStatement(baseStatement(node, {
          kind: "import",
          specifier: name,
          bindings: [mkBinding(node, { kind: "named", sourceName: name, localName: name })],
        }));
      }
      descend(node, { ...ctx, enclosingName: name ?? ctx.enclosingName, enclosingKind: "module" });
      return;
    }
    if (kind === "impl_item") {
      const selfType = directChildText(node, new Set(["type_identifier"]));
      descend(node, { ...ctx, enclosingName: selfType ?? ctx.enclosingName, enclosingKind: "impl" });
      return;
    }
    const rustDeclKinds: Readonly<Record<string, MultilangDeclarationKind>> = {
      struct_item: "struct",
      enum_item: "enum",
      trait_item: "trait",
      union_item: "union",
      type_item: "type-alias",
      const_item: "const",
      static_item: "variable",
    };
    if (kind in rustDeclKinds) {
      const name = directChildText(node, new Set(["type_identifier", "identifier"]));
      const declKind = rustDeclKinds[kind] as MultilangDeclarationKind;
      emitDeclFor(node, name, declKind, ctx, rustVisibility(node));
      const isTypeContainer = declKind === "struct" || declKind === "enum" || declKind === "trait" || declKind === "union";
      descend(node, isTypeContainer
        ? { ...ctx, enclosingName: name ?? ctx.enclosingName, enclosingKind: "class", visibility: null }
        : ctx);
      return;
    }
    if (kind === "function_item") {
      const name = directChildText(node, new Set(["identifier"]));
      emitDeclFor(node, name, isMethodCtx(ctx) ? "method" : "function", ctx, rustVisibility(node));
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "let_declaration") {
      const name = directChildText(node, new Set(["identifier"]));
      if (name !== null) emitDeclFor(node, name, "variable", ctx);
      descend(node, ctx);
      return;
    }
    if (kind === "call_expression") {
      emitCallFor(node, ctx);
      descend(node, ctx);
      return;
    }
    if (kind === "macro_invocation") {
      handleRustMacro(node, ctx);
      return;
    }
    descend(node, ctx);
  }

  // ---- Go ---------------------------------------------------------------------
  function visitGo(node: MultilangAstNodeLike, ctx: WalkContext): void {
    const kind = node.kind();
    if (kind === "package_clause") {
      const name = directChildText(node, new Set(["package_identifier"]));
      emitStatement(baseStatement(node, {
        kind: "package",
        specifier: name,
        declaredNames: name !== null ? [name] : [],
        targetKind: "package",
      }));
      return;
    }
    if (kind === "import_declaration") {
      const specs: MultilangAstNodeLike[] = [];
      for (const child of kids(node)) {
        if (child.kind() === "import_spec") specs.push(child);
        else if (child.kind() === "import_spec_list") specs.push(...childrenOfKind(child, "import_spec"));
      }
      for (const spec of specs) {
        const strNode = kids(spec).find((c) => c.kind() === "interpreted_string_literal" || c.kind() === "raw_string_literal");
        const specifier = strNode !== undefined ? stringInnerText(strNode) : null;
        const nameChild = kids(spec).find((c) => c.kind() === "package_identifier" || c.kind() === "dot" || c.kind() === "blank_identifier");
        let binding: SyntaxBinding;
        let partial = false;
        if (nameChild?.kind() === "package_identifier") {
          binding = mkBinding(spec, { kind: "named", sourceName: specifier, localName: nameChild.text() });
        } else if (nameChild?.kind() === "blank_identifier") {
          binding = mkBinding(spec, { kind: "named", sourceName: specifier, localName: "_" });
        } else if (nameChild?.kind() === "dot") {
          partial = true;
          binding = mkBinding(spec, { kind: "namespace", sourceName: specifier, localName: null });
        } else {
          // Package name is not syntactically present (path last segment is not the package name in general).
          partial = true;
          binding = mkBinding(spec, { kind: "named", sourceName: specifier, localName: null });
        }
        emitStatement(baseStatement(spec, { kind: "import", specifier, bindings: [binding], partial, isNamespace: binding.kind === "namespace" }));
      }
      return;
    }
    if (kind === "function_declaration") {
      const name = directChildText(node, new Set(["identifier"]));
      emitDeclFor(node, name, "function", ctx, { exported: goExported(name) });
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "method_declaration") {
      const name = directChildText(node, new Set(["field_identifier"]));
      emitDeclFor(node, name, "method", ctx, { exported: goExported(name) });
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "method_elem") {
      const name = directChildText(node, new Set(["field_identifier"]));
      emitDeclFor(node, name, "method", ctx, { exported: goExported(name) });
      return;
    }
    if (kind === "type_spec") {
      const name = directChildText(node, new Set(["type_identifier"]));
      const typeNode = kids(node).find((c) => c.kind() === "struct_type" || c.kind() === "interface_type");
      const declKind: MultilangDeclarationKind = typeNode?.kind() === "struct_type" ? "struct" : typeNode?.kind() === "interface_type" ? "interface" : "type-alias";
      emitDeclFor(node, name, declKind, ctx, { exported: goExported(name) });
      descend(node, { ...ctx, enclosingName: name ?? ctx.enclosingName, enclosingKind: "class" });
      return;
    }
    if (kind === "const_spec" || kind === "var_spec") {
      for (const child of kids(node)) {
        if (child.kind() === "identifier") {
          emitDeclFor(node, child.text(), kind === "const_spec" ? "const" : "variable", ctx, { exported: goExported(child.text()) });
        }
      }
      descend(node, ctx);
      return;
    }
    if (kind === "short_var_declaration") {
      const list = kids(node)[0];
      if (list !== undefined) {
        for (const child of kids(list)) {
          if (child.kind() === "identifier" && child.text() !== "_") emitDeclFor(node, child.text(), "variable", ctx);
        }
      }
      descend(node, ctx);
      return;
    }
    if (kind === "call_expression") {
      emitCallFor(node, ctx);
      descend(node, ctx);
      return;
    }
    descend(node, ctx);
  }

  // ---- Java ---------------------------------------------------------------------
  function visitJava(node: MultilangAstNodeLike, ctx: WalkContext): void {
    const kind = node.kind();
    if (kind === "package_declaration") {
      const scoped = childOfKind(node, new Set(["scoped_identifier"]));
      emitStatement(baseStatement(node, { kind: "package", specifier: scoped?.text() ?? null, targetKind: "package" }));
      return;
    }
    if (kind === "import_declaration") {
      const scoped = childOfKind(node, new Set(["scoped_identifier"]));
      const base = scoped?.text() ?? null;
      const wildcard = hasChildKind(node, "asterisk");
      const isStatic = hasChildKind(node, "static");
      const last = scoped !== undefined ? lastIdentifierText(scoped) : null;
      emitStatement(baseStatement(node, {
        kind: "import",
        specifier: wildcard && base !== null ? `${base}.*` : base,
        bindings: [mkBinding(node, wildcard
          ? { kind: "namespace", sourceName: "*", localName: null }
          : { kind: "named", sourceName: last, localName: last })],
        isNamespace: wildcard,
        partial: isStatic && last === null,
      }));
      return;
    }
    const javaTypeKinds: Readonly<Record<string, MultilangDeclarationKind>> = {
      class_declaration: "class",
      interface_declaration: "interface",
      enum_declaration: "enum",
      record_declaration: "record",
    };
    if (kind in javaTypeKinds) {
      const name = directChildText(node, new Set(["identifier"]));
      const vis = javaStyleVisibility(node);
      emitDeclFor(node, name, javaTypeKinds[kind] as MultilangDeclarationKind, ctx, vis);
      descend(node, { ...ctx, enclosingName: name ?? ctx.enclosingName, enclosingKind: "class", visibility: null });
      return;
    }
    if (kind === "constructor_declaration") {
      const name = directChildText(node, new Set(["identifier"]));
      emitDeclFor(node, name, "constructor", ctx, javaStyleVisibility(node));
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "method_declaration") {
      const named = fieldNode(node, "name");
      const name = named?.text() ?? directChildText(node, new Set(["identifier"]));
      emitDeclFor(node, name, "method", ctx, javaStyleVisibility(node));
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "field_declaration") {
      const vis = javaStyleVisibility(node);
      for (const declarator of childrenOfKind(node, "variable_declarator")) {
        const name = directChildText(declarator, new Set(["identifier"]));
        emitDeclFor(declarator, name, "field", ctx, vis);
      }
      descend(node, ctx);
      return;
    }
    if (kind === "method_invocation") {
      emitCallFor(node, ctx);
      descend(node, ctx);
      return;
    }
    if (kind === "object_creation_expression") {
      emitCallFor(node, ctx, { kind: "new", calleeSkipKinds: new Set(["new"]) });
      descend(node, ctx);
      return;
    }
    descend(node, ctx);
  }

  // ---- C / C++ ------------------------------------------------------------------
  function visitC(node: MultilangAstNodeLike, ctx: WalkContext): void {
    const kind = node.kind();
    const isCpp = grammar === "cpp";
    if (kind === "preproc_include") {
      const strNode = kids(node).find((c) => c.kind() === "system_lib_string" || c.kind() === "string_literal");
      emitStatement(baseStatement(node, {
        kind: "include",
        specifier: strNode !== undefined ? stringInnerText(strNode) : null,
        partial: strNode === undefined,
        targetKind: "file",
      }));
      return;
    }
    if (kind === "preproc_def" || kind === "preproc_function_def") {
      const name = directChildText(node, new Set(["identifier"]));
      if (name !== null) emitDeclFor(node, name, "const", ctx);
      return;
    }
    if (isCpp && kind === "using_declaration") {
      const nameNode = kids(node).find((c) => c.kind() === "qualified_identifier" || c.kind() === "identifier");
      const isNamespaceUsing = hasChildKind(node, "namespace");
      const specifier = nameNode?.text() ?? null;
      const last = nameNode !== undefined ? lastIdentifierText(nameNode) : null;
      emitStatement(baseStatement(node, {
        kind: "use",
        specifier,
        bindings: [mkBinding(node, isNamespaceUsing
          ? { kind: "namespace", sourceName: specifier, localName: null }
          : { kind: "named", sourceName: last, localName: last })],
        isNamespace: isNamespaceUsing,
      }));
      return;
    }
    if (isCpp && kind === "namespace_definition") {
      const nameNode = childOfKind(node, new Set(["namespace_identifier", "nested_namespace_specifier"]));
      const name = nameNode?.text() ?? null;
      emitDeclFor(node, name, "namespace", ctx);
      descend(node, { ...ctx, enclosingName: name ?? ctx.enclosingName, enclosingKind: "namespace" });
      return;
    }
    if (kind === "class_specifier" && isCpp) {
      const name = directChildText(node, new Set(["type_identifier"]));
      emitDeclFor(node, name, "class", ctx);
      descend(node, { ...ctx, enclosingName: name ?? ctx.enclosingName, enclosingKind: "class", visibility: null });
      return;
    }
    const specifierKinds: Readonly<Record<string, MultilangDeclarationKind>> = {
      struct_specifier: "struct",
      union_specifier: "union",
      enum_specifier: "enum",
    };
    if (kind in specifierKinds) {
      const name = directChildText(node, new Set(["type_identifier"]));
      if (name !== null) emitDeclFor(node, name, specifierKinds[kind] as MultilangDeclarationKind, ctx);
      descend(node, { ...ctx, enclosingName: name ?? ctx.enclosingName, enclosingKind: "class", visibility: ctx.visibility });
      return;
    }
    if (kind === "type_definition") {
      const direct = kids(node).filter((c) => c.kind() === "type_identifier");
      const name = direct.at(-1)?.text() ?? null;
      if (name !== null) emitDeclFor(node, name, "type-alias", ctx);
      descend(node, ctx);
      return;
    }
    if (isCpp && kind === "alias_declaration") {
      const name = directChildText(node, new Set(["type_identifier", "identifier"]));
      emitDeclFor(node, name, "type-alias", ctx);
      descend(node, ctx);
      return;
    }
    if (kind === "access_specifier") {
      descend(node, { ...ctx, visibility: node.text().trim() });
      return;
    }
    if (kind === "function_definition") {
      const declarator = findFunctionDeclarator(node);
      const name = declarator !== undefined ? cDeclaratorName(declarator) : null;
      const inClass = ctx.enclosingKind === "class";
      emitDeclFor(node, name, inClass ? "method" : "function", ctx, {
        exported: inClass && ctx.visibility === "public",
        visibility: inClass ? ctx.visibility : null,
      });
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "declaration") {
      const inClass = ctx.enclosingKind === "class";
      for (const child of kids(node)) {
        const childKind = child.kind();
        if (childKind === "function_declarator" || childKind === "pointer_declarator" || childKind === "reference_declarator" || childKind === "parenthesized_declarator") {
          const fnDecl = findFunctionDeclarator(child) ?? (childKind === "function_declarator" ? child : undefined);
          if (fnDecl !== undefined) {
            emitDeclFor(child, cDeclaratorName(fnDecl), inClass ? "method" : "function", ctx, {
              exported: inClass && ctx.visibility === "public",
              visibility: inClass ? ctx.visibility : null,
            });
          } else {
            const name = cDeclaratorName(child);
            if (name !== null) emitDeclFor(child, name, inClass ? "field" : "variable", ctx, { visibility: inClass ? ctx.visibility : null, exported: inClass && ctx.visibility === "public" });
          }
        } else if (childKind === "init_declarator" || childKind === "identifier" || childKind === "field_identifier" || childKind === "array_declarator") {
          const name = cDeclaratorName(child);
          if (name !== null) {
            emitDeclFor(child, name, inClass ? "field" : "variable", ctx, {
              visibility: inClass ? ctx.visibility : null,
              exported: inClass && ctx.visibility === "public",
            });
          }
        }
      }
      descend(node, ctx);
      return;
    }
    if (kind === "field_declaration") {
      const inClass = ctx.enclosingKind === "class";
      const names: string[] = [];
      for (const child of kids(node)) {
        if (child.kind() === "field_identifier") names.push(child.text());
        else if (child.kind() === "init_declarator" || child.kind() === "pointer_declarator" || child.kind() === "array_declarator" || child.kind() === "function_declarator") {
          const n = cDeclaratorName(child);
          if (n !== null) names.push(n);
        }
      }
      for (const name of names) {
        emitDeclFor(node, name, "field", ctx, {
          visibility: inClass ? ctx.visibility : null,
          exported: inClass && ctx.visibility === "public",
        });
      }
      descend(node, ctx);
      return;
    }
    if (kind === "call_expression") {
      emitCallFor(node, ctx);
      descend(node, ctx);
      return;
    }
    descend(node, ctx);
  }

  // ---- C# -----------------------------------------------------------------------
  function visitCSharp(node: MultilangAstNodeLike, ctx: WalkContext): void {
    const kind = node.kind();
    if (kind === "using_directive") {
      const children = kids(node);
      const eqIndex = children.findIndex((c) => c.kind() === "=");
      const isStatic = hasChildKind(node, "static");
      if (eqIndex !== -1) {
        const alias = children.find((c) => c.kind() === "identifier")?.text() ?? null;
        const target = children[eqIndex + 1];
        const specifier = target?.text() ?? null;
        emitStatement(baseStatement(node, {
          kind: "use",
          specifier,
          bindings: [mkBinding(node, { kind: "named", sourceName: specifier, localName: alias })],
        }));
      } else {
        const target = [...children].reverse().find((c) => c.kind() === "qualified_name" || c.kind() === "identifier");
        const specifier = target?.text() ?? null;
        const last = target !== undefined ? lastIdentifierText(target) : null;
        emitStatement(baseStatement(node, {
          kind: "use",
          specifier,
          bindings: [mkBinding(node, isStatic
            ? { kind: "named", sourceName: specifier, localName: null }
            : { kind: "named", sourceName: last, localName: last })],
          partial: isStatic,
        }));
      }
      return;
    }
    if (kind === "namespace_declaration" || kind === "file_scoped_namespace_declaration") {
      const nameNode = kids(node).find((c) => c.kind() === "identifier" || c.kind() === "qualified_name");
      const name = nameNode?.text() ?? null;
      emitDeclFor(node, name, "namespace", ctx);
      descend(node, { ...ctx, enclosingName: name ?? ctx.enclosingName, enclosingKind: "namespace" });
      return;
    }
    const csTypeKinds: Readonly<Record<string, MultilangDeclarationKind>> = {
      class_declaration: "class",
      interface_declaration: "interface",
      enum_declaration: "enum",
      struct_declaration: "struct",
      record_declaration: "record",
    };
    if (kind in csTypeKinds) {
      const name = directChildText(node, new Set(["identifier"]));
      emitDeclFor(node, name, csTypeKinds[kind] as MultilangDeclarationKind, ctx, javaStyleVisibility(node));
      descend(node, { ...ctx, enclosingName: name ?? ctx.enclosingName, enclosingKind: "class", visibility: null });
      return;
    }
    if (kind === "constructor_declaration") {
      const name = directChildText(node, new Set(["identifier"]));
      emitDeclFor(node, name, "constructor", ctx, javaStyleVisibility(node));
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "method_declaration") {
      const name = directChildText(node, new Set(["identifier"]));
      emitDeclFor(node, name, "method", ctx, javaStyleVisibility(node));
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "field_declaration") {
      const vis = javaStyleVisibility(node);
      // C# nests declarators under a variable_declaration child: `int x` inside the field.
      const varDecl = childOfKind(node, new Set(["variable_declaration"]));
      const declarators = varDecl !== undefined ? childrenOfKind(varDecl, "variable_declarator") : childrenOfKind(node, "variable_declarator");
      for (const declarator of declarators) {
        const name = directChildText(declarator, new Set(["identifier"]));
        emitDeclFor(declarator, name, "field", ctx, vis);
      }
      descend(node, { ...ctx, insideFieldDeclaration: true });
      return;
    }
    if (kind === "property_declaration") {
      const name = directChildText(node, new Set(["identifier"]));
      emitDeclFor(node, name, "property", ctx, javaStyleVisibility(node));
      descend(node, ctx);
      return;
    }
    if (kind === "delegate_declaration") {
      const name = [...kids(node)].reverse().find((c) => c.kind() === "identifier")?.text() ?? null;
      emitDeclFor(node, name, "type-alias", ctx, javaStyleVisibility(node));
      descend(node, ctx);
      return;
    }
    if (kind === "variable_declaration") {
      if (ctx.insideFieldDeclaration !== true) {
        for (const declarator of childrenOfKind(node, "variable_declarator")) {
          const name = directChildText(declarator, new Set(["identifier"]));
          if (name !== null) emitDeclFor(declarator, name, "variable", ctx);
        }
      }
      descend(node, ctx);
      return;
    }
    if (kind === "invocation_expression") {
      emitCallFor(node, ctx);
      descend(node, ctx);
      return;
    }
    if (kind === "object_creation_expression") {
      emitCallFor(node, ctx, { kind: "new", calleeSkipKinds: new Set(["new"]) });
      descend(node, ctx);
      return;
    }
    descend(node, ctx);
  }

  // ---- PHP ------------------------------------------------------------------------
  function visitPhp(node: MultilangAstNodeLike, ctx: WalkContext): void {
    const kind = node.kind();
    const phpVisibility = (n: MultilangAstNodeLike): string | null =>
      childOfKind(n, new Set(["visibility_modifier"]))?.text().trim() ?? null;
    const phpDirectName = (n: MultilangAstNodeLike): string | null =>
      kids(n).find((c) => c.kind() === "name")?.text() ?? null;
    const phpStringLiteral = (n: MultilangAstNodeLike): string | null => {
      if (n.kind() !== "string") return null;
      // Interpolated strings (`"a $x"`) are dynamic, never a static path.
      if (kids(n).some((c) => c.kind() === "variable_name" || c.kind() === "interpolation")) return null;
      let out = "";
      for (const leaf of collectLeaves(n)) if (leaf.kind() === "string_content") out += leaf.text();
      return out;
    };
    const phpConcatParts = (n: MultilangAstNodeLike, out: MultilangAstNodeLike[] = []): MultilangAstNodeLike[] => {
      if (n.kind() !== "binary_expression") { out.push(n); return out; }
      for (const c of kids(n)) {
        if (c.kind() === ".") continue;
        phpConcatParts(c, out);
      }
      return out;
    };
    const phpStaticIncludePath = (expr: MultilangAstNodeLike): string | null => {
      let target = expr;
      while (target.kind() === "parenthesized_expression") {
        const inner = kids(target).find((c) => c.isNamed?.() !== false && c.kind() !== "(" && c.kind() !== ")");
        if (inner === undefined) return null;
        target = inner;
      }
      const literal = phpStringLiteral(target);
      if (literal !== null) return literal;
      if (target.kind() !== "binary_expression") return null;
      const parts = phpConcatParts(target);
      const head = parts[0];
      const tail = parts.slice(1);
      if (head === undefined || tail.length === 0) return null;
      const isDir = head.kind() === "name" && head.text() === "__DIR__";
      const isDirnameFile = head.kind() === "function_call_expression" &&
        kids(head).some((c) => c.kind() === "name" && c.text() === "dirname") &&
        kids(head).some((c) => c.kind() === "name" && c.text() === "__FILE__");
      if (!isDir && !isDirnameFile) return null;
      let rest = "";
      for (const part of tail) {
        const text = phpStringLiteral(part);
        if (text === null) return null;
        rest += text;
      }
      return rest.startsWith("/") ? `.${rest}` : `./${rest}`;
    };
    const phpUseBinding = (clause: MultilangAstNodeLike, prefix: string | null): { specifier: string; binding: SyntaxBinding } | null => {
      const nameNode = kids(clause).find((c) => c.kind() === "qualified_name" || c.kind() === "name");
      if (nameNode === undefined) return null;
      const written = nameNode.text().replace(/^\\/, "");
      const specifier = prefix !== null && prefix !== "" ? `${prefix}\\${written}` : written;
      const afterAs = kids(clause).slice(kids(clause).findIndex((c) => c.kind() === "as") + 1);
      const alias = kids(clause).some((c) => c.kind() === "as") ? afterAs.find((c) => c.kind() === "name")?.text() ?? null : null;
      const sourceName = specifier.split("\\").pop() ?? specifier;
      return { specifier, binding: mkBinding(clause, { kind: "named", sourceName, localName: alias ?? sourceName }) };
    };
    const emitPhpCall = (n: MultilangAstNodeLike, callKind: "call" | "new"): void => {
      const children = kids(n);
      const args = children.find((c) => c.kind() === "arguments" || c.kind() === "argument_list");
      const calleeChildren = children.filter((c) => c !== args && c.kind() !== "new");
      const first = calleeChildren[0];
      if (first === undefined) return;
      const calleeEnd = args !== undefined ? args.range().start.index : n.range().end.index;
      const calleeText = sliceBetween(first.range().start.index, calleeEnd).trim();
      if (calleeText === "") return;
      let base: string | null = null;
      let prop: string | null = null;
      const scopedAt = calleeText.lastIndexOf("::");
      const arrowAt = Math.max(calleeText.lastIndexOf("->"), calleeText.lastIndexOf("?->"));
      if (scopedAt !== -1) {
        base = calleeText.slice(0, scopedAt).trim();
        prop = calleeText.slice(scopedAt + 2).trim();
      } else if (arrowAt !== -1) {
        const receiver = calleeText.slice(0, arrowAt).trim();
        base = receiver.startsWith("$") ? receiver.slice(1).split("->").pop()?.split("?->").pop() ?? null : null;
        prop = [...calleeChildren].reverse().find((c) => c.kind() === "name")?.text() ?? calleeText.slice(arrowAt).replace(/^[?]?->/, "").trim();
      } else if (!calleeText.startsWith("$")) {
        base = calleeText.replace(/^\\/, "");
      }
      emitCall({ kind: callKind, calleeText, calleeBaseName: base, calleePropertyName: prop, text: slice(n).text, enclosingName: ctx.enclosingName, range: nodeRange(n) });
    };

    if (kind === "namespace_definition") {
      const ns = childOfKind(node, new Set(["namespace_name"]))?.text().replace(/^\\/, "") ?? null;
      const body = childOfKind(node, new Set(["declaration_list", "compound_statement"]));
      emitStatement(baseStatement(node, { kind: "package", specifier: ns, declaredNames: ns !== null ? [ns] : [], targetKind: "namespace" }));
      if (body !== undefined) {
        emitDeclFor(node, ns, "namespace", ctx);
        descend(node, { ...ctx, enclosingName: ns ?? ctx.enclosingName, enclosingKind: "namespace" });
      }
      return;
    }
    if (kind === "namespace_use_declaration") {
      const group = childOfKind(node, new Set(["namespace_use_group"]));
      const prefixNode = childOfKind(node, new Set(["namespace_name"]));
      const prefix = group !== undefined ? (prefixNode?.text().replace(/^\\/, "") ?? null) : null;
      const clauses = group !== undefined ? childrenOfKind(group, "namespace_use_clause") : childrenOfKind(node, "namespace_use_clause");
      for (const clause of clauses) {
        const parsed = phpUseBinding(clause, prefix);
        if (parsed === null) continue;
        emitStatement(baseStatement(node, { kind: "use", specifier: parsed.specifier, bindings: [parsed.binding], targetKind: "namespace" }));
      }
      return;
    }
    if (kind === "use_declaration") {
      const traitName = kids(node).find((c) => c.kind() === "qualified_name" || c.kind() === "name");
      emitStatement(baseStatement(node, { kind: "use", specifier: traitName?.text().replace(/^\\/, "") ?? null, targetKind: "namespace" }));
      return;
    }
    if (kind === "require_expression" || kind === "require_once_expression" || kind === "include_expression" || kind === "include_once_expression") {
      const expr = kids(node).find((c) => !["require", "require_once", "include", "include_once"].includes(c.kind()));
      const specifier = expr !== undefined ? phpStaticIncludePath(expr) : null;
      emitStatement(baseStatement(node, {
        kind: kind.startsWith("include") ? "include" : "require",
        specifier, partial: specifier === null, targetKind: "file",
      }));
      descend(node, ctx);
      return;
    }
    const phpTypeKinds: Readonly<Record<string, MultilangDeclarationKind>> = {
      class_declaration: "class", interface_declaration: "interface", trait_declaration: "trait", enum_declaration: "enum",
    };
    if (kind in phpTypeKinds) {
      const name = phpDirectName(node);
      emitDeclFor(node, name, phpTypeKinds[kind] as MultilangDeclarationKind, ctx, { exported: true, visibility: "public" });
      descend(node, { ...ctx, enclosingName: name ?? ctx.enclosingName, enclosingKind: "class", visibility: null });
      return;
    }
    if (kind === "method_declaration") {
      const name = phpDirectName(node);
      const vis = phpVisibility(node) ?? "public";
      const declKind: MultilangDeclarationKind = /^__construct$/i.test(name ?? "") ? "constructor" : "method";
      emitDeclFor(node, name, declKind, ctx, { exported: vis !== "private", visibility: vis });
      // Promoted constructor properties: `__construct(private string $x)`.
      const params = childOfKind(node, new Set(["formal_parameters"]));
      if (params !== undefined) {
        for (const param of childrenOfKind(params, "simple_parameter")) {
          const pVis = phpVisibility(param);
          const varNode = childOfKind(param, new Set(["variable_name"]));
          if (pVis !== null && varNode !== undefined) {
            emitDeclFor(varNode, varNode.text().replace(/^\$/, ""), "property", { ...ctx, enclosingName: ctx.enclosingName }, { exported: pVis !== "private", visibility: pVis });
          }
        }
      }
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "function_definition") {
      const name = phpDirectName(node);
      emitDeclFor(node, name, "function", ctx, { exported: true });
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "property_declaration") {
      const vis = phpVisibility(node) ?? "public";
      for (const element of childrenOfKind(node, "property_element")) {
        const varNode = childOfKind(element, new Set(["variable_name"]));
        if (varNode !== undefined) emitDeclFor(element, varNode.text().replace(/^\$/, ""), "property", ctx, { exported: vis !== "private", visibility: vis });
      }
      descend(node, ctx);
      return;
    }
    if (kind === "const_declaration") {
      const vis = phpVisibility(node);
      for (const element of childrenOfKind(node, "const_element")) {
        const name = phpDirectName(element);
        if (name !== null) emitDeclFor(element, name, "const", ctx, { exported: vis !== "private", visibility: vis });
      }
      descend(node, ctx);
      return;
    }
    if (kind === "enum_case") {
      const name = phpDirectName(node);
      if (name !== null) emitDeclFor(node, name, "const", ctx, { exported: true });
      descend(node, ctx);
      return;
    }
    if (kind === "function_call_expression" || kind === "member_call_expression" || kind === "scoped_call_expression") {
      emitPhpCall(node, "call");
      descend(node, ctx);
      return;
    }
    if (kind === "object_creation_expression") {
      const callee = kids(node).find((c) => c.kind() !== "new");
      if (callee !== undefined && callee.kind() !== "anonymous_class_declaration") emitPhpCall(node, "new");
      descend(node, ctx);
      return;
    }
    descend(node, ctx);
  }

  // ---- Ruby -----------------------------------------------------------------------
  function visitRuby(node: MultilangAstNodeLike, ctx: WalkContext): void {
    const kind = node.kind();
    if (kind === "call") {
      const children = kids(node);
      const first = children[0];
      const methodNode = children.find((c) => c.kind() === "identifier" && c !== first) ?? first;
      const receiverless = first === methodNode;
      const methodName = methodNode?.kind() === "identifier" ? methodNode.text() : null;
      if (receiverless && (methodName === "require" || methodName === "require_relative" || methodName === "load")) {
        const { specifier } = firstStringArgument(node);
        emitStatement(baseStatement(node, {
          kind: "require",
          specifier,
          partial: specifier === null,
          isSideEffect: true,
          targetKind: "file",
        }));
        descend(node, ctx);
        return;
      }
      if (receiverless && methodName === "include") {
        const list = childOfKind(node, new Set(["argument_list"]));
        const arg = list !== undefined ? kids(list).find((c) => c.kind() === "constant") : undefined;
        emitStatement(baseStatement(node, {
          kind: "include",
          specifier: arg?.text() ?? null,
          bindings: arg !== undefined ? [mkBinding(arg, { kind: "named", sourceName: arg.text(), localName: arg.text() })] : [],
          partial: arg === undefined,
          targetKind: "module",
        }));
        descend(node, ctx);
        return;
      }
      emitCallFor(node, ctx);
      descend(node, ctx);
      return;
    }
    if (kind === "class" || kind === "module") {
      const name = directChildText(node, new Set(["constant"]));
      emitDeclFor(node, name, kind === "class" ? "class" : "module", ctx);
      descend(node, { ...ctx, enclosingName: name ?? ctx.enclosingName, enclosingKind: kind === "class" ? "class" : "module", visibility: null });
      return;
    }
    if (kind === "method" || kind === "singleton_method") {
      const name = directChildText(node, new Set(["identifier"]));
      emitDeclFor(node, name, isMethodCtx(ctx) || kind === "singleton_method" ? "method" : "function", ctx);
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "assignment") {
      const left = kids(node)[0];
      if (left?.kind() === "constant") emitDeclFor(node, left.text(), "const", ctx);
      descend(node, ctx);
      return;
    }
    descend(node, ctx);
  }

  // ---- Lua ------------------------------------------------------------------------
  function visitLua(node: MultilangAstNodeLike, ctx: WalkContext): void {
    const kind = node.kind();
    if (kind === "variable_declaration") {
      const pending = pendingLuaLocal(node);
      const assign = childOfKind(node, new Set(["assignment_statement"]));
      const varList = assign !== undefined ? childOfKind(assign, new Set(["variable_list"])) : undefined;
      if (varList !== undefined) {
        for (const child of kids(varList)) {
          if (child.kind() === "identifier") emitDeclFor(node, child.text(), "variable", ctx);
        }
      }
      const exprList = assign !== undefined ? childOfKind(assign, new Set(["expression_list"])) : undefined;
      const hasFunctionValue = exprList !== undefined && kids(exprList).some((c) => c.kind() === "function_definition");
      const localCtx: WalkContext = pending !== null
        ? { ...ctx, pendingRequireLocal: pending.name, pendingRequireNode: pending.node }
        : ctx;
      // Function-valued locals become the enclosing name for their body (JS-style attribution).
      for (const child of kids(node)) {
        if (child.kind() === "assignment_statement") {
          const valueCtx: WalkContext = hasFunctionValue && varList !== undefined
            ? { ...localCtx, enclosingName: kids(varList).find((c) => c.kind() === "identifier")?.text() ?? localCtx.enclosingName, enclosingKind: "function" }
            : localCtx;
          visit(child, valueCtx);
        } else {
          visit(child, localCtx);
        }
      }
      return;
    }
    if (kind === "function_declaration") {
      const nameNode = kids(node).find((c) =>
        c.kind() === "identifier" || c.kind() === "dot_index_expression" || c.kind() === "method_index_expression");
      const name = nameNode?.text() ?? null;
      emitDeclFor(node, name, "function", ctx);
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "function_definition") {
      // Anonymous function value; named context comes from the assignment handler.
      descend(node, { ...ctx, enclosingKind: "function" });
      return;
    }
    if (kind === "assignment_statement" && ctx.enclosingKind !== "function") {
      const varList = childOfKind(node, new Set(["variable_list"]));
      const exprList = childOfKind(node, new Set(["expression_list"]));
      const fnValue = exprList !== undefined && kids(exprList).some((c) => c.kind() === "function_definition");
      if (fnValue && varList !== undefined) {
        const name = varList.text().trim();
        emitDeclFor(node, name, "function", ctx);
        descend(node, { ...ctx, enclosingName: name, enclosingKind: "function" });
        return;
      }
      descend(node, ctx);
      return;
    }
    if (kind === "function_call") {
      const calleeText = emitCallFor(node, ctx, { suppress: true });
      if (calleeText === "require") {
        const { specifier } = firstStringArgument(node);
        const pendingNode = ctx.pendingRequireNode;
        emitStatement(baseStatement(pendingNode ?? node, {
          kind: "require",
          specifier,
          bindings: [mkBinding(node, { kind: "named", sourceName: specifier, localName: ctx.pendingRequireLocal ?? null })],
          partial: specifier === null,
          isSideEffect: ctx.pendingRequireLocal === undefined,
          targetKind: "module",
          text: pendingNode !== undefined ? slice(pendingNode).text : undefined,
          range: pendingNode !== undefined ? nodeRange(pendingNode) : undefined,
        }));
        descend(node, { ...ctx, pendingRequireLocal: undefined, pendingRequireNode: undefined });
        return;
      }
      emitCallFor(node, ctx);
      descend(node, ctx);
      return;
    }
    descend(node, ctx);
  }

  // ---- Bash -------------------------------------------------------------------------
  const bashUnquoteArg = (node: MultilangAstNodeLike): string =>
    node.kind() === "string" ? stringInnerText(node) : node.text();

  function visitBash(node: MultilangAstNodeLike, ctx: WalkContext): void {
    const kind = node.kind();
    if (kind === "function_definition") {
      const word = kids(node).find((c) => c.kind() === "word");
      const name = word?.text() ?? null;
      emitDeclFor(node, name, "function", ctx);
      descend(node, functionCtx(ctx, name));
      return;
    }
    if (kind === "declaration_command") {
      const children = kids(node);
      const isExport = children[0]?.kind() === "export";
      const assignments = childrenOfKind(node, "variable_assignment");
      if (isExport) {
        const bindings: SyntaxBinding[] = [];
        for (const assignment of assignments) {
          const varName = childOfKind(assignment, new Set(["variable_name"]));
          if (varName !== undefined) bindings.push(mkBinding(assignment, { kind: "named", sourceName: varName.text(), localName: varName.text() }));
        }
        if (bindings.length === 0) {
          for (const child of children) {
            if (child.kind() === "word") bindings.push(mkBinding(child, { kind: "named", sourceName: child.text(), localName: child.text() }));
          }
        }
        emitStatement(baseStatement(node, {
          kind: "export",
          specifier: null,
          bindings,
          declaredNames: bindings.map((b) => b.localName).filter((n): n is string => n !== null),
          targetKind: "unknown",
        }));
      }
      descend(node, { ...ctx, exported: isExport });
      return;
    }
    if (kind === "variable_assignment") {
      const varName = childOfKind(node, new Set(["variable_name"]));
      if (varName !== undefined) emitDeclFor(node, varName.text(), "variable", ctx, { exported: ctx.exported });
      descend(node, ctx);
      return;
    }
    if (kind === "command") {
      const nameNode = childOfKind(node, new Set(["command_name"]));
      const calleeText = nameNode !== undefined ? nameNode.text() : "";
      if (calleeText === "source" || calleeText === ".") {
        const arg = kids(node).find((c) => c !== nameNode && (c.kind() === "word" || c.kind() === "string"));
        emitStatement(baseStatement(node, {
          kind: "source",
          specifier: arg !== undefined ? bashUnquoteArg(arg) : null,
          partial: arg === undefined,
          isSideEffect: true,
          targetKind: "file",
        }));
        descend(node, ctx);
        return;
      }
      emitCall({
        kind: "command",
        calleeText,
        calleeBaseName: calleeText !== "" ? calleeText : null,
        calleePropertyName: null,
        text: slice(node).text,
        enclosingName: ctx.enclosingName,
        range: nodeRange(node),
      });
      descend(node, ctx);
      return;
    }
    descend(node, ctx);
  }


  visit(root, { enclosingName: null, enclosingKind: null, visibility: null, exported: false, insideError: false });

  // ---- JSON / YAML structural facts --------------------------------------------
  const jsonValueKind = (node: MultilangAstNodeLike): string => {
    switch (node.kind()) {
      case "object": return "object";
      case "array": return "array";
      case "string": return "string";
      case "number": return "number";
      case "true":
      case "false": return "boolean";
      case "null": return "null";
      default: return "scalar";
    }
  };
  const yamlValueKind = (node: MultilangAstNodeLike): string => {
    let current = node;
    for (let depth = 0; depth < 4; depth++) {
      if (current.kind() === "block_node" || current.kind() === "flow_node") {
        const inner = kids(current).find((c) => c.isNamed?.() ?? false);
        if (inner === undefined) break;
        current = inner;
        continue;
      }
      break;
    }
    switch (current.kind()) {
      case "block_mapping":
      case "flow_mapping": return "object";
      case "block_sequence":
      case "flow_sequence": return "array";
      case "plain_scalar":
      case "single_quoted_scalar":
      case "double_quoted_scalar": return "string";
      default: return "scalar";
    }
  };
  const seenTopLevelKeys = new Set<string>();
  const addTopLevelKey = (name: string, pairNode: MultilangAstNodeLike, valueKind: string): void => {
    if (topLevelKeys.length >= MULTILANG_MAX_FACTS_PER_KIND) {
      noteTruncation("top-level key facts truncated at cap");
      return;
    }
    const range = nodeRange(pairNode);
    const seenKey = `${name}@${range.startUtf16}:${range.endUtf16}`;
    if (seenTopLevelKeys.has(seenKey)) return;
    seenTopLevelKeys.add(seenKey);
    topLevelKeys.push({ name, text: slice(pairNode).text, valueKind, range });
  };
  /** Emits one YAML pair as a top-level key; pairs touching an ERROR node are never emitted. */
  const addYamlPair = (pair: MultilangAstNodeLike): void => {
    if (subtreeHasError(pair)) return;
    const keyNode = kids(pair)[0];
    const valueNode = kids(pair).find((child, idx) => idx > 0 && child.kind() !== ":");
    if (keyNode === undefined) return;
    const keyInner = kids(keyNode).find((c) => c.isNamed?.() ?? false);
    const rawName = (keyInner ?? keyNode).text();
    const name = rawName.startsWith('"') || rawName.startsWith("'") ? stringInnerText(keyInner ?? keyNode) : rawName;
    addTopLevelKey(name, pair, valueNode !== undefined ? yamlValueKind(valueNode) : "scalar");
  };
  if (grammar === "json") {
    const doc = kids(root)[0];
    const topObject = doc?.kind() === "object" ? doc : undefined;
    if (topObject !== undefined) {
      for (const pair of childrenOfKind(topObject, "pair")) {
        const keyNode = kids(pair)[0];
        const valueNode = kids(pair).at(-1);
        if (keyNode !== undefined) {
          addTopLevelKey(stringInnerText(keyNode), pair, valueNode !== undefined ? jsonValueKind(valueNode) : "scalar");
        }
      }
    }
  } else if (grammar === "yaml") {
    for (const docNode of kids(root)) {
      if (docNode.kind() !== "document") continue;
      const content = kids(docNode).find((c) => c.isNamed?.() ?? false);
      if (content === undefined) continue;
      let mapping = content;
      if (mapping.kind() === "block_node" || mapping.kind() === "flow_node") {
        mapping = kids(mapping).find((c) => c.isNamed?.() ?? false) ?? mapping;
      }
      if (mapping.kind() !== "block_mapping" && mapping.kind() !== "flow_mapping") continue;
      for (const pair of kids(mapping)) {
        if (pair.kind() !== "block_mapping_pair" && pair.kind() !== "flow_mapping_pair") continue;
        addYamlPair(pair);
      }
    }
    // Document-level ERROR (root ERROR, or ERROR directly under a document): an
    // unclosed flow collection flattens the whole document, so no mapping node
    // exists for the loop above. Structurally complete pairs that remain direct
    // children of that ERROR (key + `:` + value, ERROR-free subtree) are honest
    // partial facts and are recovered; flattened fragments are not pairs and are
    // never fabricated into keys. The file stays parser-failure either way.
    if (errors.length > 0) {
      const documentLevelErrors: MultilangAstNodeLike[] = [];
      if (root.kind() === "ERROR") documentLevelErrors.push(root);
      for (const docNode of kids(root)) {
        if (docNode.kind() !== "document") continue;
        for (const child of kids(docNode)) {
          if (child.kind() === "ERROR") documentLevelErrors.push(child);
        }
      }
      for (const errorNode of documentLevelErrors) {
        for (const child of kids(errorNode)) {
          if (child.kind() !== "block_mapping_pair" && child.kind() !== "flow_mapping_pair") continue;
          if (!hasChildKind(child, ":")) continue;
          addYamlPair(child);
        }
      }
    }
  }

  // Deterministic order: by start offset (stable for ties), regardless of walk shape.
  const byStart = <T extends { readonly range: SyntaxRange }>(a: T, b: T): number =>
    a.range.startUtf16 - b.range.startUtf16 || a.range.endUtf16 - b.range.endUtf16;
  statements.sort(byStart);
  declarations.sort(byStart);
  calls.sort(byStart);
  topLevelKeys.sort(byStart);

  const parserFailed = errors.length > 0;
  return {
    path: input.path,
    grammar,
    language: grammar,
    parseStatus: parserFailed ? "parser-failure" : "ok",
    provenance: "verified-syntax",
    confidence: "verified-syntax",
    errors,
    truncated,
    limitReasons,
    source: baseSource,
    statements,
    declarations,
    calls,
    topLevelKeys,
  };
}

/**
 * Reads one file (bounded by `stat` size before reading), resolves its grammar, gates on
 * the backend's `ensureLanguage` hook when present (our default loader probes a real parse,
 * so a grammar preempted by another loader's subset registration reports unavailable by
 * name), and extracts multi-language syntax facts. All failure modes are labelled
 * statuses; nothing here throws for missing grammar/backend, over-cap, unreadable, or
 * unparsable input. One file is parsed per call (cost guard).
 */
export async function extractMultilangSyntaxFactsFromFile(
  path: string,
  options: ExtractMultilangSyntaxFromFileOptions = {},
): Promise<MultilangSyntaxFileFacts> {
  const maxSourceBytes = options.maxSourceBytes ?? MULTILANG_MAX_SOURCE_BYTES;
  const grammar = options.grammar ?? multilangGrammarForPath(path);
  const emptyFacts = (
    parseStatus: SyntaxParseStatus,
    errors: readonly SyntaxParseError[],
    source: MultilangSyntaxFileFacts["source"] = { byteLength: 0, utf16Length: 0, lineCount: 0 },
    truncated = false,
    limitReasons: readonly string[] = [],
  ): MultilangSyntaxFileFacts => ({
    path,
    grammar,
    language: grammar,
    parseStatus,
    provenance: "verified-syntax",
    confidence: "none",
    errors,
    truncated,
    limitReasons,
    source,
    statements: [],
    declarations: [],
    calls: [],
    topLevelKeys: [],
  });

  if (grammar === null) {
    return emptyFacts("unsupported-extension", [
      { message: `unsupported-extension: no syntax grammar for path "${path}"; handled by caller` },
    ]);
  }

  let size: number;
  try {
    size = (await stat(path)).size;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return emptyFacts("read-failure", [{ message: `read-failure: could not stat "${path}": ${detail}` }]);
  }
  if (size > maxSourceBytes) {
    return emptyFacts(
      "too-large",
      [{ message: `source-too-large: ${size} bytes exceeds the ${maxSourceBytes}-byte cap; not parsed` }],
      { byteLength: size, utf16Length: 0, lineCount: 0 },
      true,
      [`source byte length ${size} > cap ${maxSourceBytes}`],
    );
  }

  const isCustom = MULTILANG_CUSTOM_FILE_GRAMMARS.has(grammar) || MULTILANG_WASM_GRAMMARS.has(grammar);
  let backend: MultilangAstBackend | null = null;
  if (!isCustom) {
    const loadBackend = options.loadBackend ?? loadDefaultMultilangBackend;
    try {
      backend = await loadBackend();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return emptyFacts("grammar-unavailable", [
        { message: `grammar-unavailable: backend loader failed: ${detail}` },
      ]);
    }
    if (backend === null) {
      return emptyFacts("grammar-unavailable", [
        { message: "grammar-unavailable: optional @ast-grep/napi backend could not be loaded" },
      ]);
    }
    if (backend.ensureLanguage !== undefined) {
      let available = false;
      try {
        // SFC grammars have no package of their own: probe the delegated TS grammar.
        available = await backend.ensureLanguage(MULTILANG_SFC_GRAMMARS.has(grammar) ? "TypeScript" : grammar === "razor" ? "csharp" : grammar);
      } catch {
        available = false;
      }
      if (!available) {
        return emptyFacts("grammar-unavailable", [
          { message: `grammar-unavailable: grammar "${grammar}" is not available in the supplied backend` },
        ]);
      }
    }
  }

  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return emptyFacts("read-failure", [{ message: `read-failure: could not read "${path}": ${detail}` }]);
  }
  if (MULTILANG_WASM_GRAMMARS.has(grammar)) {
    await ensureWasmGrammar(grammar, {
      ...(options.wasmPath !== undefined ? { wasmPath: options.wasmPath } : {}),
      ...(options.cacheScope !== undefined ? { rootHint: options.cacheScope } : {}),
    });
  }
  return extractMultilangSyntaxFactsFromSource(source, {
    path,
    backend: backend ?? {
      parse: () => { throw new Error("custom file-level grammars do not use an AST backend"); },
      pattern: () => { throw new Error("custom file-level grammars do not use an AST backend"); },
    },
    grammar,
    maxSourceBytes,
    ...(options.cacheScope !== undefined ? { cacheScope: options.cacheScope } : {}),
  });
}
