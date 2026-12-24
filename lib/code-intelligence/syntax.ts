/**
 * CIE syntax/statement extractor (T2, S2-S3): the first fast syntax tier over a supplied
 * ast-grep backend. It parses one JS/TS/TSX/JSX source and returns structured, deterministic
 * facts — declarations/symbols, COMPLETE import/export statements (never line fragments),
 * and call sites with syntactic (never semantic) callee facts — plus honest metadata:
 * grammar id, parse status, ERROR handling, limit/truncation signals, and
 * `verified-syntax` provenance/confidence.
 *
 * Backend seam: this module deliberately does NOT import `lib/pi/tools/rewrite-ast.ts`
 * statically. The repository boundary rule (see `scripts/check-boundaries.ts`,
 * `lib-core-isolation`) forbids `lib/` core modules from importing the `lib/pi/` host
 * adapter, so the backend is an injected, structurally compatible interface
 * (`SyntaxAstBackend`, same shape as `AstGrepBackend` there). Production wiring passes
 * the shared `loadDefaultAstGrepBackend` loader from `rewrite-ast.ts` as `loadBackend`;
 * tests inject fakes/wrappers the same way. When no loader is supplied,
 * `loadDefaultSyntaxBackend` lazily loads `@ast-grep/napi` directly — used ONLY for the
 * builtin JS/TS grammars, and it never registers dynamic languages (that remains the
 * shared loader's single batched registration in `rewrite-ast.ts`). Relocating the shared
 * loader into core later is a parent decision; this file keeps the seam identical either way.
 *
 * Ranges and the `Pos.index` unit question (probed against `@ast-grep/napi` 0.51.4): the
 * backend's `range().start.index`/`end.index` are JS UTF-16 code-unit offsets into the
 * parsed source (verified with an emoji/CJK fixture: a comment containing two emoji and a
 * CJK run ends at index 9, its UTF-16 length, not its 14-byte UTF-8 length). This module
 * never trusts the backend's line/column fields; it recomputes every range from the UTF-16
 * offsets against the source text and reports BOTH units explicitly:
 * - `startUtf16`/`endUtf16`: UTF-16 code-unit offsets, end exclusive (slice the source).
 * - `startByte`/`endByte`: UTF-8 byte offsets, end exclusive (valid at node boundaries).
 * - `startLine`/`endLine`: 1-based lines (a line break is `\n`; `\r\n` counts once).
 * - `startColumnUtf16`/`endColumnUtf16`: 0-based UTF-16 code units from the line start.
 *
 * Bounds: per-file source cap (default 1 MiB of UTF-8 bytes, refused before parsing),
 * per-kind fact cap, error cap, and per-text caps. No parsed root/AST is retained in any
 * module cache — only the lazily loaded backend object itself is cached, so repeated
 * parses always re-parse and never leak roots. Grammar-unavailable, unsupported
 * extensions, over-cap sources, and parser failures return labelled statuses and partial
 * (possibly empty) facts; this module never throws for those conditions.
 */

import { readFile, stat } from "node:fs/promises";

/** Grammars this slice extracts under. Mirrors the builtin JS/TS entries of the shared registry in `lib/pi/tools/ast-languages.ts`. */
export type SyntaxGrammarId = "TypeScript" | "Tsx" | "JavaScript";

/** Extension (lowercase, with dot) to grammar, mirroring the shared registry for JS/TS only. */
const SYNTAX_GRAMMAR_BY_EXTENSION: Readonly<Record<string, SyntaxGrammarId>> = Object.freeze({
  ".ts": "TypeScript",
  ".mts": "TypeScript",
  ".cts": "TypeScript",
  ".tsx": "Tsx",
  ".js": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
  ".jsx": "JavaScript",
});

const SYNTAX_BUILTIN_GRAMMARS: ReadonlySet<string> = new Set(["TypeScript", "Tsx", "JavaScript"]);

/** The grammar for one path, or `null` when the extension is outside this slice (caller handles explicitly). */
export function syntaxGrammarForPath(path: string): SyntaxGrammarId | null {
  const basename = path.slice(path.lastIndexOf("/") + 1);
  const dot = basename.lastIndexOf(".");
  if (dot <= 0) return null;
  return SYNTAX_GRAMMAR_BY_EXTENSION[basename.slice(dot).toLowerCase()] ?? null;
}

/** Default per-file source cap in UTF-8 bytes; larger sources are refused before parsing. */
export const SYNTAX_MAX_SOURCE_BYTES = 1024 * 1024;

/** Per-kind fact cap; exceeding it truncates that kind and records a limit reason. */
export const SYNTAX_MAX_FACTS_PER_KIND = 10_000;

const MAX_ERRORS = 20;
const MAX_TEXT_CHARS = 8192;
const MAX_SIGNATURE_CHARS = 240;

/** The slice of an ast-grep node this module uses (structurally the same slice as `AstNodeLike`). */
export interface SyntaxAstNodeLike {
  kind(): string;
  text(): string;
  range(): { readonly start: { readonly index: number }; readonly end: { readonly index: number } };
  children(): readonly SyntaxAstNodeLike[];
  isLeaf(): boolean;
  isNamed?(): boolean;
}

/** The slice of an ast-grep root this module uses. */
export interface SyntaxAstRootLike {
  root(): SyntaxAstNodeLike;
}

/**
 * The backend seam: in-memory parse only. Structurally compatible with `AstGrepBackend`
 * from `lib/pi/tools/rewrite-ast.ts`, so the shared `loadDefaultAstGrepBackend` loader can
 * be passed straight in as a `SyntaxBackendLoader`. `grammar` is a plain string here so
 * caller-supplied/fake grammars can be probed honestly instead of failing type checks.
 */
export interface SyntaxAstBackend {
  parse(grammar: string, source: string): SyntaxAstRootLike;
  pattern(grammar: string, source: string): unknown;
  /**
   * Optional capability hook (same contract as the shared backend): resolves true when
   * `grammar` can actually be parsed. `false`/throw becomes `grammar-unavailable`.
   * Backends without the hook are trusted; a parse throw then becomes `parser-failure`.
   */
  ensureLanguage?(grammar: string): Promise<boolean>;
}

/** Loads a backend lazily, or resolves `null` when unavailable (missing optional package). */
export type SyntaxBackendLoader = () => Promise<SyntaxAstBackend | null>;

/**
 * A fully located source range. All offsets are end-exclusive. See the module header for
 * the UTF-16-vs-byte contract (backend `Pos.index` is UTF-16; bytes are recomputed here).
 */
export interface SyntaxRange {
  readonly startLine: number;
  readonly endLine: number;
  readonly startColumnUtf16: number;
  readonly endColumnUtf16: number;
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly startByte: number;
  readonly endByte: number;
}

export type SyntaxParseStatus =
  | "ok"
  | "grammar-unavailable"
  | "parser-failure"
  | "unsupported-extension"
  | "too-large"
  | "read-failure";

/** Syntactic target kind of an export statement's declared/re-exported value, when determinable. */
export type SyntaxTargetKind =
  | "factory"
  | "const"
  | "let"
  | "var"
  | "function"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "new"
  | "import"
  | "identifier"
  | "expression"
  | "unknown";

/** One imported/exported binding of an import/export statement. */
export interface SyntaxBinding {
  readonly kind: "named" | "default" | "namespace";
  /** Name in the source module (`"default"`/`"*"` for default/namespace bindings); null only for `export *`. */
  readonly sourceName: string | null;
  /** Local alias bound by an import (or the local name for a local export); null for re-exports. */
  readonly localName: string | null;
  /** Name exported as, for export statements; null for imports and bare `export *`. */
  readonly exportedName: string | null;
  readonly isTypeOnly: boolean;
  readonly text: string;
  readonly range: SyntaxRange;
}

/** One COMPLETE import or export statement (multiline statements are single facts). */
export interface SyntaxStatementFact {
  readonly kind: "import" | "export";
  /** Exact source slice of the whole statement, terminator included when present. */
  readonly text: string;
  readonly range: SyntaxRange;
  /** Unquoted module specifier, or null for local exports/declarations. */
  readonly specifier: string | null;
  readonly bindings: readonly SyntaxBinding[];
  /** Names this statement declares (export declarations) or locally exports; empty for imports/re-exports. */
  readonly declaredNames: readonly string[];
  readonly isTypeOnly: boolean;
  readonly isDefault: boolean;
  readonly isNamespace: boolean;
  readonly isReExport: boolean;
  readonly isSideEffect: boolean;
  readonly targetKind: SyntaxTargetKind;
  /**
   * True for synthesized CommonJS facts (`module.exports = …`, `exports.x = …`,
   * `const x = require(…)`), which have no ESM import/export statement in the
   * source. Optional so hand-built facts remain valid.
   */
  readonly cjs?: boolean;
}

export type SyntaxDeclarationKind =
  | "variable"
  | "function"
  | "class"
  | "interface"
  | "type-alias"
  | "enum"
  | "method"
  | "field";

/** One declared symbol. `name` is null only for anonymous default-exported functions/classes. */
export interface SyntaxDeclaration {
  readonly name: string | null;
  readonly kind: SyntaxDeclarationKind;
  /** `const`/`let`/`var` for variable declarations; absent otherwise. */
  readonly declaratorKind?: "const" | "let" | "var";
  /**
   * Syntactic initializer kind for variable declarations, normalised: `call` for a call
   * expression, otherwise the raw node kind (`arrow_function`, `number`, `object`, …).
   * Null when there is no initializer. Absent for non-variable declarations.
   */
  readonly initializerKind?: string | null;
  readonly exported: boolean;
  readonly isDefault: boolean;
  readonly ambient: boolean;
  /** Bounded first-line/parameter signature text (never the whole body for functions). */
  readonly signature: string;
  readonly text: string;
  readonly range: SyntaxRange;
}

/** One call/new/tagged-template site. Callee facts are syntactic text only — no resolution claims. */
export interface SyntaxCallFact {
  readonly kind: "call" | "new" | "tagged-template";
  /** Exact callee source text (`s`, `JSON.stringify`, `a.b.c`, `import`, …). */
  readonly calleeText: string;
  /** Leftmost identifier of the callee (`JSON` for `JSON.stringify`, `a` for `a.b.c`). */
  readonly calleeBaseName: string | null;
  /** Trailing `.property` of a member callee (`stringify`, `c`); null for plain identifiers. */
  readonly calleePropertyName: string | null;
  readonly text: string;
  /** Nearest enclosing named function/method/arrow-variable/field, when syntactically known. */
  readonly enclosingName: string | null;
  readonly range: SyntaxRange;
}

/** One labelled parse problem (ERROR node or backend failure). */
export interface SyntaxParseError {
  readonly message: string;
  readonly text?: string;
  readonly range?: SyntaxRange;
}

/** All facts extracted from one source, with honest coverage metadata. */
export interface SyntaxFileFacts {
  readonly path: string;
  readonly grammar: string | null;
  readonly parseStatus: SyntaxParseStatus;
  /** This tier is parser-verified syntax; never a semantic-resolution claim. */
  readonly provenance: "verified-syntax";
  readonly confidence: "verified-syntax" | "none";
  readonly errors: readonly SyntaxParseError[];
  readonly truncated: boolean;
  readonly limitReasons: readonly string[];
  readonly source: {
    readonly byteLength: number;
    readonly utf16Length: number;
    readonly lineCount: number;
  };
  /** Every import/export statement in document order. */
  readonly statements: readonly SyntaxStatementFact[];
  readonly imports: readonly SyntaxStatementFact[];
  readonly exports: readonly SyntaxStatementFact[];
  readonly declarations: readonly SyntaxDeclaration[];
  readonly calls: readonly SyntaxCallFact[];
}

export interface ExtractSyntaxFromSourceInput {
  readonly path: string;
  readonly backend: SyntaxAstBackend;
  /** Defaults to `syntaxGrammarForPath(path)`; pass explicitly to probe a supplied/fake grammar. */
  readonly grammar?: string;
  readonly maxSourceBytes?: number;
}

export interface ExtractSyntaxFromFileOptions {
  /** Backend loader; defaults to `loadDefaultSyntaxBackend`. Pass the shared rewrite-ast loader in production wiring. */
  readonly loadBackend?: SyntaxBackendLoader;
  readonly grammar?: string;
  readonly maxSourceBytes?: number;
}

/**
 * Lazily loads `@ast-grep/napi` for the builtin JS/TS grammars only, caching the backend
 * object (never a parse root) for the process. A missing/broken native binding resolves
 * `null`. This never registers dynamic languages; grammars outside the builtin set report
 * unavailable through `ensureLanguage`.
 */
let defaultBackendPromise: Promise<SyntaxAstBackend | null> | undefined;

export function loadDefaultSyntaxBackend(): Promise<SyntaxAstBackend | null> {
  defaultBackendPromise ??= (async (): Promise<SyntaxAstBackend | null> => {
    try {
      const mod = (await import("@ast-grep/napi")) as unknown as {
        readonly parse?: unknown;
        readonly pattern?: unknown;
      };
      if (typeof mod.parse !== "function" || typeof mod.pattern !== "function") return null;
      return {
        parse: (grammar, source) =>
          (mod.parse as (lang: string, src: string) => SyntaxAstRootLike)(grammar, source),
        pattern: (grammar, source) =>
          (mod.pattern as (lang: string, src: string) => unknown)(grammar, source),
        ensureLanguage: async (grammar) => SYNTAX_BUILTIN_GRAMMARS.has(grammar),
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

interface WalkContext {
  readonly enclosingName: string | null;
  readonly exported: boolean;
  readonly isDefault: boolean;
  readonly ambient: boolean;
  readonly insideError: boolean;
}

const DECLARATION_STATEMENT_KINDS: ReadonlySet<string> = new Set([
  "lexical_declaration",
  "variable_declaration",
  "function_declaration",
  "generator_function_declaration",
  "class_declaration",
  "abstract_class_declaration",
  "interface_declaration",
  "type_alias_declaration",
  "enum_declaration",
]);

const IDENTIFIER_KINDS: ReadonlySet<string> = new Set([
  "identifier",
  "type_identifier",
  "property_identifier",
  "shorthand_property_identifier",
  "shorthand_property_identifier_pattern",
]);

/**
 * Extracts syntax facts from one already-read source with a supplied backend (sync; the
 * caller is responsible for any `ensureLanguage` gate — see `extractSyntaxFactsFromFile`).
 * Never throws for grammar/parser/limit conditions: they become labelled statuses.
 */
export function extractSyntaxFactsFromSource(
  source: string,
  input: ExtractSyntaxFromSourceInput,
): SyntaxFileFacts {
  const grammar = input.grammar ?? syntaxGrammarForPath(input.path);
  const maxSourceBytes = input.maxSourceBytes ?? SYNTAX_MAX_SOURCE_BYTES;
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
  ): SyntaxFileFacts => ({
    path: input.path,
    grammar,
    parseStatus,
    provenance: "verified-syntax",
    confidence: "none",
    errors,
    truncated,
    limitReasons,
    source: baseSource,
    statements: [],
    imports: [],
    exports: [],
    declarations: [],
    calls: [],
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

  let root: SyntaxAstNodeLike;
  try {
    root = input.backend.parse(grammar, source).root();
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
  const nodeRange = (node: SyntaxAstNodeLike): SyntaxRange => {
    const range = node.range();
    return makeRange(range.start.index, range.end.index);
  };
  const slice = (node: SyntaxAstNodeLike, cap = MAX_TEXT_CHARS): { text: string; truncated: boolean } => {
    const range = node.range();
    const start = clampIndex(range.start.index);
    const end = Math.max(start, clampIndex(range.end.index));
    if (end - start <= cap) return { text: source.slice(start, end), truncated: false };
    noteTruncation("fact text truncated at cap");
    return { text: source.slice(start, start + cap), truncated: true };
  };

  const errors: SyntaxParseError[] = [];
  const statements: SyntaxStatementFact[] = [];
  const declarations: SyntaxDeclaration[] = [];
  const calls: SyntaxCallFact[] = [];
  const locallyExportedNames = new Set<string>();

  const childOfKind = (node: SyntaxAstNodeLike, kinds: ReadonlySet<string>): SyntaxAstNodeLike | undefined =>
    node.children().find((child) => kinds.has(child.kind()));
  const childrenOfKind = (node: SyntaxAstNodeLike, kind: string): SyntaxAstNodeLike[] =>
    node.children().filter((child) => child.kind() === kind);
  const hasChildKind = (node: SyntaxAstNodeLike, kind: string): boolean =>
    node.children().some((child) => child.kind() === kind);

  const stringInnerText = (node: SyntaxAstNodeLike): string => {
    const fragment = childOfKind(node, new Set(["string_fragment"]));
    const raw = fragment !== undefined ? fragment.text() : node.text().slice(1, -1);
    return raw.replace(/\\(['"\\/bfnrt])/g, (_m, ch: string) => {
      switch (ch) {
        case "n": return "\n";
        case "r": return "\r";
        case "t": return "\t";
        case "b": return "\b";
        case "f": return "\f";
        default: return ch;
      }
    });
  };

  /** Binding identifiers bound by a destructuring pattern node, in document order. */
  const patternIdentifiers = (node: SyntaxAstNodeLike, out: string[]): void => {
    const kind = node.kind();
    if (IDENTIFIER_KINDS.has(kind)) {
      out.push(node.text());
      return;
    }
    if (kind === "pair_pattern") {
      for (const child of node.children()) {
        if (child.kind() !== ":" && child.kind() !== "property_identifier") patternIdentifiers(child, out);
      }
      return;
    }
    if (kind === "assignment_pattern" || kind === "rest_pattern") {
      const first = node.children()[0];
      if (first !== undefined) patternIdentifiers(first, out);
      return;
    }
    for (const child of node.children()) {
      if (child.kind() === "{" || child.kind() === "}" || child.kind() === "[" || child.kind() === "]" || child.kind() === ",") continue;
      patternIdentifiers(child, out);
    }
  };

  const declaratorNames = (declarator: SyntaxAstNodeLike): string[] => {
    const pattern = declarator.children()[0];
    if (pattern === undefined) return [];
    if (IDENTIFIER_KINDS.has(pattern.kind())) return [pattern.text()];
    const out: string[] = [];
    patternIdentifiers(pattern, out);
    return out;
  };

  const declarationNamesOf = (node: SyntaxAstNodeLike): string[] => {
    switch (node.kind()) {
      case "lexical_declaration":
      case "variable_declaration": {
        const names: string[] = [];
        for (const declarator of childrenOfKind(node, "variable_declarator")) names.push(...declaratorNames(declarator));
        return names;
      }
      case "function_declaration":
      case "generator_function_declaration":
      case "enum_declaration":
        return namesOfFirstIdentifier(node);
      case "class_declaration":
      case "abstract_class_declaration":
      case "interface_declaration":
      case "type_alias_declaration": {
        const name = childOfKind(node, new Set(["type_identifier"]));
        return name !== undefined ? [name.text()] : [];
      }
      default:
        return [];
    }
  };

  const namesOfFirstIdentifier = (node: SyntaxAstNodeLike): string[] => {
    for (const child of node.children()) {
      if (child.kind() === "formal_parameters") break;
      if (IDENTIFIER_KINDS.has(child.kind())) return [child.text()];
    }
    return [];
  };

  const specifierBinding = (
    specifier: SyntaxAstNodeLike,
    statementKind: "import" | "export",
    isReExport: boolean,
  ): SyntaxBinding => {
    const typeOnly = hasChildKind(specifier, "type");
    const identifiers = specifier.children().filter((child) => IDENTIFIER_KINDS.has(child.kind()) || child.kind() === "string");
    const sourceNode = identifiers[0];
    const aliasNode = identifiers[1];
    const sourceName =
      sourceNode === undefined ? null : sourceNode.kind() === "string" ? stringInnerText(sourceNode) : sourceNode.text();
    const aliasName =
      aliasNode === undefined ? null : aliasNode.kind() === "string" ? stringInnerText(aliasNode) : aliasNode.text();
    const range = nodeRange(specifier);
    const { text } = slice(specifier);
    if (statementKind === "import") {
      return {
        kind: "named",
        sourceName,
        localName: aliasName ?? sourceName,
        exportedName: null,
        isTypeOnly: typeOnly,
        text,
        range,
      };
    }
    return {
      kind: "named",
      sourceName,
      localName: isReExport ? null : sourceName,
      exportedName: aliasName ?? sourceName,
      isTypeOnly: typeOnly,
      text,
      range,
    };
  };

  const parseImportStatement = (node: SyntaxAstNodeLike): SyntaxStatementFact => {
    const bindings: SyntaxBinding[] = [];
    const clause = childOfKind(node, new Set(["import_clause"]));
    const typeOnly = hasChildKind(node, "type");
    if (clause !== undefined) {
      for (const child of clause.children()) {
        if (child.kind() === "identifier") {
          bindings.push({
            kind: "default",
            sourceName: "default",
            localName: child.text(),
            exportedName: null,
            isTypeOnly: typeOnly,
            text: child.text(),
            range: nodeRange(child),
          });
        } else if (child.kind() === "namespace_import") {
          const local = childOfKind(child, IDENTIFIER_KINDS);
          bindings.push({
            kind: "namespace",
            sourceName: "*",
            localName: local?.text() ?? null,
            exportedName: null,
            isTypeOnly: typeOnly,
            text: slice(child).text,
            range: nodeRange(child),
          });
        } else if (child.kind() === "named_imports") {
          for (const spec of childrenOfKind(child, "import_specifier")) {
            bindings.push(specifierBinding(spec, "import", false));
          }
        }
      }
    }
    const stringNode = childOfKind(node, new Set(["string"]));
    return {
      kind: "import",
      text: slice(node, source.length).text,
      range: nodeRange(node),
      specifier: stringNode !== undefined ? stringInnerText(stringNode) : null,
      bindings,
      declaredNames: [],
      isTypeOnly: typeOnly,
      isDefault: bindings.some((b) => b.kind === "default"),
      isNamespace: bindings.some((b) => b.kind === "namespace"),
      isReExport: false,
      isSideEffect: clause === undefined,
      targetKind: "import",
    };
  };

  const variableTargetKind = (lexical: SyntaxAstNodeLike): SyntaxTargetKind => {
    const declaratorKind = lexical.children().find((c) => ["const", "let", "var"].includes(c.kind()))?.kind();
    const declarators = childrenOfKind(lexical, "variable_declarator");
    if (declarators.length !== 1) {
      return declaratorKind === "let" ? "let" : declaratorKind === "var" ? "var" : "const";
    }
    const value = declaratorInitializer(declarators[0] as SyntaxAstNodeLike);
    if (value === undefined) return declaratorKind === "let" ? "let" : declaratorKind === "var" ? "var" : "const";
    switch (value.kind()) {
      case "call_expression": return "factory";
      case "arrow_function":
      case "function_expression": return "function";
      case "class": return "class";
      case "new_expression": return "new";
      case "identifier": return "identifier";
      default: return declaratorKind === "let" ? "let" : declaratorKind === "var" ? "var" : "const";
    }
  };

  const declaratorInitializer = (declarator: SyntaxAstNodeLike): SyntaxAstNodeLike | undefined => {
    const children = declarator.children();
    const eq = children.findIndex((c) => c.kind() === "=");
    return eq === -1 ? undefined : children[eq + 1];
  };

  const parseExportStatement = (node: SyntaxAstNodeLike): SyntaxStatementFact => {
    const range = nodeRange(node);
    const text = slice(node, source.length).text;
    const stringNode = childOfKind(node, new Set(["string"]));
    const specifier = stringNode !== undefined ? stringInnerText(stringNode) : null;
    const isReExport = specifier !== null;
    const typeOnly = hasChildKind(node, "type");
    const isDefault = hasChildKind(node, "default");
    const declarationChild = node.children().find((c) => DECLARATION_STATEMENT_KINDS.has(c.kind()));
    const clause = childOfKind(node, new Set(["export_clause"]));
    const namespaceExport = childOfKind(node, new Set(["namespace_export"]));
    const bindings: SyntaxBinding[] = [];
    let declaredNames: string[] = [];
    let targetKind: SyntaxTargetKind = "unknown";
    let isNamespace = false;

    if (clause !== undefined) {
      for (const spec of childrenOfKind(clause, "export_specifier")) {
        bindings.push(specifierBinding(spec, "export", isReExport));
      }
      if (!isReExport) {
        declaredNames = bindings.map((b) => b.sourceName).filter((n): n is string => n !== null);
        targetKind = "identifier";
      } else {
        targetKind = "import";
      }
    } else if (namespaceExport !== undefined) {
      isNamespace = true;
      const local = childOfKind(namespaceExport, IDENTIFIER_KINDS);
      bindings.push({
        kind: "namespace",
        sourceName: "*",
        localName: null,
        exportedName: local?.text() ?? null,
        isTypeOnly: typeOnly,
        text: slice(namespaceExport).text,
        range: nodeRange(namespaceExport),
      });
      targetKind = "import";
    } else if (declarationChild !== undefined) {
      declaredNames = declarationNamesOf(declarationChild);
      switch (declarationChild.kind()) {
        case "lexical_declaration":
        case "variable_declaration":
          targetKind = variableTargetKind(declarationChild);
          break;
        case "function_declaration":
        case "generator_function_declaration":
          targetKind = "function";
          break;
        case "class_declaration":
        case "abstract_class_declaration":
          targetKind = "class";
          break;
        case "interface_declaration":
          targetKind = "interface";
          break;
        case "type_alias_declaration":
          targetKind = "type";
          break;
        case "enum_declaration":
          targetKind = "enum";
          break;
        default:
          targetKind = "unknown";
      }
    } else if (hasChildKind(node, "*")) {
      isNamespace = true;
      const star = childOfKind(node, new Set(["*"])) as SyntaxAstNodeLike;
      bindings.push({
        kind: "namespace",
        sourceName: "*",
        localName: null,
        exportedName: null,
        isTypeOnly: typeOnly,
        text: "*",
        range: nodeRange(star),
      });
      targetKind = "import";
    } else {
      // `export default <expression>` / `export default function|class ...` shapes.
      const expr = node.children().find((c) => !["export", "default", ";"].includes(c.kind()));
      if (expr !== undefined) {
        if (expr.kind() === "identifier") {
          declaredNames = [expr.text()];
          targetKind = "identifier";
          bindings.push({
            kind: "default",
            sourceName: "default",
            localName: expr.text(),
            exportedName: "default",
            isTypeOnly: typeOnly,
            text: slice(expr).text,
            range: nodeRange(expr),
          });
        } else if (expr.kind() === "function_declaration" || expr.kind() === "generator_function_declaration") {
          declaredNames = declarationNamesOf(expr);
          targetKind = "function";
        } else if (expr.kind() === "class_declaration" || expr.kind() === "abstract_class_declaration") {
          declaredNames = declarationNamesOf(expr);
          targetKind = "class";
        } else if (expr.kind() === "arrow_function" || expr.kind() === "function_expression") {
          targetKind = "function";
        } else if (expr.kind() === "class") {
          targetKind = "class";
        } else {
          targetKind = "expression";
        }
      }
    }
    if (isDefault && bindings.length === 0 && declarationChild === undefined && clause === undefined) {
      bindings.push({
        kind: "default",
        sourceName: "default",
        localName: declaredNames[0] ?? null,
        exportedName: "default",
        isTypeOnly: typeOnly,
        text: slice(node).text,
        range,
      });
    }
    return {
      kind: "export",
      text,
      range,
      specifier,
      bindings,
      declaredNames,
      isTypeOnly: typeOnly,
      isDefault,
      isNamespace,
      isReExport,
      isSideEffect: false,
      targetKind,
    };
  };

  // ---- CommonJS + prototype-assignment helpers (T7 offline defects) -------------
  /** Flatten a (possibly chained) assignment_expression into (lhs, rhs) pairs, outermost first. */
  const flattenAssignments = (
    node: SyntaxAstNodeLike,
  ): readonly { readonly lhs: SyntaxAstNodeLike; readonly rhs: SyntaxAstNodeLike }[] => {
    if (node.kind() !== "assignment_expression") return [];
    const children = node.children();
    const eq = children.findIndex((c) => c.kind() === "=");
    const lhs = children[0];
    const rhs = eq === -1 ? undefined : children[eq + 1];
    if (lhs === undefined || rhs === undefined) return [];
    return [{ lhs, rhs }, ...flattenAssignments(rhs)];
  };

  /** Dotted member-chain text (`Reply.prototype.send`) for identifier/member LHS nodes, else null. */
  const memberChainText = (node: SyntaxAstNodeLike): string | null => {
    if (IDENTIFIER_KINDS.has(node.kind())) return node.text();
    if (node.kind() !== "member_expression") return null;
    const base = memberChainText(node.children()[0] as SyntaxAstNodeLike);
    if (base === null) return null;
    const prop = node.children().filter((c) => IDENTIFIER_KINDS.has(c.kind()) || c.kind() === "string" || c.kind() === "number").at(-1);
    if (prop === undefined) return null;
    const propText = prop.kind() === "string" ? stringInnerText(prop) : prop.text();
    return `${base}.${propText}`;
  };

  /** Specifier of a `require("...")` call node, else null. */
  const requireSpecifierOf = (node: SyntaxAstNodeLike | undefined): string | null => {
    if (node === undefined || node.kind() !== "call_expression") return null;
    const callee = node.children()[0];
    if (callee === undefined || callee.kind() !== "identifier" || callee.text() !== "require") return null;
    const args = childOfKind(node, new Set(["arguments"]));
    const str = args !== undefined ? args.children().find((c) => c.kind() === "string") : undefined;
    return str !== undefined ? stringInnerText(str) : null;
  };

  const FUNCTION_VALUED_KINDS: ReadonlySet<string> = new Set(["function_expression", "arrow_function"]);

  const rhsTargetKind = (rhs: SyntaxAstNodeLike): SyntaxTargetKind => {
    switch (rhs.kind()) {
      case "call_expression": return "factory";
      case "function_expression":
      case "arrow_function": return "function";
      case "class": return "class";
      case "new_expression": return "new";
      case "identifier": return "identifier";
      default: return "expression";
    }
  };

  /** Synthesized export fact for a CJS assignment pair, or null when the pair is not a CJS export. */
  const cjsExportFactFor = (
    stmtNode: SyntaxAstNodeLike,
    lhs: SyntaxAstNodeLike,
    rhs: SyntaxAstNodeLike,
  ): SyntaxStatementFact | null => {
    const chain = memberChainText(lhs)?.replace(/\s+/g, "");
    if (chain === undefined) return null;
    const base = {
      kind: "export" as const,
      text: slice(stmtNode, source.length).text,
      range: nodeRange(stmtNode),
      cjs: true,
    };
    const rhsBinding = (kind: SyntaxBinding["kind"], sourceName: string, localName: string | null, exportedName: string): SyntaxBinding => ({
      kind,
      sourceName,
      localName,
      exportedName,
      isTypeOnly: false,
      text: slice(rhs).text,
      range: nodeRange(rhs),
    });
    if (chain === "module.exports") {
      const spec = requireSpecifierOf(rhs);
      if (rhs.kind() === "identifier") {
        return {
          ...base, specifier: null, bindings: [rhsBinding("default", "default", rhs.text(), "default")],
          declaredNames: [rhs.text()], isTypeOnly: false, isDefault: true, isNamespace: false,
          isReExport: false, isSideEffect: false, targetKind: "identifier",
        };
      }
      if (spec !== null) {
        return {
          ...base, specifier: spec, bindings: [rhsBinding("default", "default", null, "default")],
          declaredNames: [], isTypeOnly: false, isDefault: true, isNamespace: false,
          isReExport: true, isSideEffect: false, targetKind: "import",
        };
      }
      return {
        ...base, specifier: null, bindings: [rhsBinding("default", "default", null, "default")],
        declaredNames: [], isTypeOnly: false, isDefault: true, isNamespace: false,
        isReExport: false, isSideEffect: false, targetKind: rhsTargetKind(rhs),
      };
    }
    const namedPrefix = chain.startsWith("exports.")
      ? "exports."
      : chain.startsWith("module.exports.")
        ? "module.exports."
        : null;
    if (namedPrefix !== null) {
      const name = chain.slice(namedPrefix.length);
      if (name.length === 0 || name.includes(".")) return null;
      const spec = requireSpecifierOf(rhs);
      if (rhs.kind() === "identifier") {
        return {
          ...base, specifier: null, bindings: [rhsBinding("named", name, rhs.text(), name)],
          declaredNames: [], isTypeOnly: false, isDefault: false, isNamespace: false,
          isReExport: false, isSideEffect: false, targetKind: "identifier",
        };
      }
      if (spec !== null) {
        return {
          ...base, specifier: spec, bindings: [rhsBinding("named", "default", null, name)],
          declaredNames: [], isTypeOnly: false, isDefault: false, isNamespace: false,
          isReExport: true, isSideEffect: false, targetKind: "import",
        };
      }
      return {
        ...base, specifier: null, bindings: [rhsBinding("named", name, null, name)],
        declaredNames: [name], isTypeOnly: false, isDefault: false, isNamespace: false,
        isReExport: false, isSideEffect: false, targetKind: rhsTargetKind(rhs),
      };
    }
    return null;
  };

  /** Synthesized import fact for a `const x = require("...")` declarator, or null. */
  const cjsRequireImportFactFor = (declarator: SyntaxAstNodeLike): SyntaxStatementFact | null => {
    const init = declaratorInitializer(declarator);
    const spec = requireSpecifierOf(init);
    if (spec === null || init === undefined) return null;
    const pattern = declarator.children()[0];
    if (pattern === undefined) return null;
    const bindings: SyntaxBinding[] = [];
    const pushBinding = (kind: SyntaxBinding["kind"], sourceName: string, localNode: SyntaxAstNodeLike): void => {
      bindings.push({
        kind, sourceName, localName: localNode.text(), exportedName: null, isTypeOnly: false,
        text: slice(localNode).text, range: nodeRange(localNode),
      });
    };
    if (IDENTIFIER_KINDS.has(pattern.kind())) {
      pushBinding("default", "default", pattern);
    } else if (pattern.kind() === "object_pattern") {
      for (const child of pattern.children()) {
        if (child.kind() === "shorthand_property_identifier_pattern") {
          pushBinding("named", child.text(), child);
        } else if (child.kind() === "pair_pattern") {
          const keyNode = child.children().find((c) => c.kind() === "property_identifier");
          const valueNode = child.children().find((c) => IDENTIFIER_KINDS.has(c.kind()));
          if (keyNode !== undefined && valueNode !== undefined) pushBinding("named", keyNode.text(), valueNode);
        }
      }
    } else {
      return null;
    }
    if (bindings.length === 0) return null;
    return {
      kind: "import",
      text: slice(declarator).text,
      range: nodeRange(declarator),
      specifier: spec,
      bindings,
      declaredNames: [],
      isTypeOnly: false,
      isDefault: bindings.some((b) => b.kind === "default"),
      isNamespace: false,
      isReExport: false,
      isSideEffect: false,
      targetKind: "import",
      cjs: true,
    };
  };

  const isCjsExportLhs = (chain: string): boolean =>
    chain === "module.exports" || chain.startsWith("exports.") || chain.startsWith("module.exports.");

  // Pre-pass: statement facts in document order + locally exported names.
  const collectStatements = (node: SyntaxAstNodeLike): void => {
    const kind = node.kind();
    if (kind === "import_statement" || kind === "export_statement") {
      const fact = kind === "import_statement" ? parseImportStatement(node) : parseExportStatement(node);
      if (statements.length < SYNTAX_MAX_FACTS_PER_KIND) {
        statements.push(fact);
        if (fact.kind === "export" && !fact.isReExport && fact.specifier === null) {
          for (const name of fact.declaredNames) locallyExportedNames.add(name);
          for (const b of fact.bindings) if (b.localName !== null) locallyExportedNames.add(b.localName);
        }
      } else {
        noteTruncation("statement facts truncated at cap");
      }
    }
    if (kind === "expression_statement") {
      const assign = node.children().find((c) => c.kind() === "assignment_expression");
      if (assign !== undefined) {
        for (const { lhs, rhs } of flattenAssignments(assign)) {
          const fact = cjsExportFactFor(node, lhs, rhs);
          if (fact === null) continue;
          if (statements.length < SYNTAX_MAX_FACTS_PER_KIND) {
            statements.push(fact);
            if (!fact.isReExport && fact.specifier === null) {
              for (const name of fact.declaredNames) locallyExportedNames.add(name);
              for (const b of fact.bindings) if (b.localName !== null) locallyExportedNames.add(b.localName);
            }
          } else {
            noteTruncation("statement facts truncated at cap");
          }
        }
      }
    } else if (kind === "variable_declarator") {
      const fact = cjsRequireImportFactFor(node);
      if (fact !== null) {
        if (statements.length < SYNTAX_MAX_FACTS_PER_KIND) statements.push(fact);
        else noteTruncation("statement facts truncated at cap");
      }
    }
    for (const child of node.children()) collectStatements(child);
  };
  collectStatements(root);

  const signatureOf = (node: SyntaxAstNodeLike, wholeText: string): string => {
    let end: number | undefined;
    const children = node.children();
    const paramsIndex = children.findIndex((c) => c.kind() === "formal_parameters");
    if (paramsIndex !== -1) {
      end = children[paramsIndex]?.range().end.index;
      const next = children[paramsIndex + 1];
      if (next?.kind() === "type_annotation") end = next.range().end.index;
    } else {
      const body = childOfKind(node, new Set(["class_body", "interface_body", "enum_body"]));
      if (body !== undefined) end = body.range().start.index;
    }
    let signature: string;
    if (end !== undefined) {
      const range = node.range();
      signature = source.slice(clampIndex(range.start.index), clampIndex(end)).trimEnd();
    } else {
      signature = wholeText.split("\n")[0]?.trimEnd() ?? wholeText;
    }
    return signature.length > MAX_SIGNATURE_CHARS ? `${signature.slice(0, MAX_SIGNATURE_CHARS)}...` : signature;
  };

  const emitDeclaration = (decl: SyntaxDeclaration): void => {
    if (declarations.length >= SYNTAX_MAX_FACTS_PER_KIND) {
      noteTruncation("declaration facts truncated at cap");
      return;
    }
    declarations.push(decl);
  };

  const calleeFacts = (node: SyntaxAstNodeLike): { calleeText: string; base: string | null; property: string | null } => {
    if (node.kind() === "new_expression") {
      const callee = node.children().find((c) => c.kind() !== "new" && c.kind() !== "arguments");
      const calleeText = callee?.text() ?? "";
      let base = calleeText;
      let cursor = callee;
      while (cursor?.kind() === "member_expression") cursor = cursor.children()[0];
      if (cursor !== undefined && IDENTIFIER_KINDS.has(cursor.kind())) base = cursor.text();
      return { calleeText, base: callee === undefined ? null : base, property: null };
    }
    const callee = node.children()[0];
    if (callee === undefined) return { calleeText: "", base: null, property: null };
    const calleeText = callee.text();
    let baseNode: SyntaxAstNodeLike | undefined = callee;
    while (baseNode?.kind() === "member_expression" || baseNode?.kind() === "subscript_expression") {
      baseNode = baseNode.children()[0];
    }
    const propertyNode =
      callee.kind() === "member_expression"
        ? callee.children().filter((c) => IDENTIFIER_KINDS.has(c.kind())).at(-1)
        : undefined;
    return {
      calleeText,
      base: baseNode !== undefined && IDENTIFIER_KINDS.has(baseNode.kind()) ? baseNode.text() : callee.kind() === "import" ? "import" : null,
      property: propertyNode?.text() ?? null,
    };
  };

  const visit = (node: SyntaxAstNodeLike, ctx: WalkContext): void => {
    const kind = node.kind();
    const descend = (childCtx: WalkContext): void => {
      for (const child of node.children()) visit(child, childCtx);
    };

    switch (kind) {
      case "import_statement":
        return; // bindings already captured; nothing callable inside
      case "export_statement": {
        const childCtx: WalkContext = {
          enclosingName: ctx.enclosingName,
          exported: true,
          isDefault: hasChildKind(node, "default"),
          ambient: ctx.ambient,
          insideError: ctx.insideError,
        };
        for (const child of node.children()) {
          if (child.kind() === "export_clause" || child.kind() === "namespace_export" || child.kind() === "string") continue;
          visit(child, childCtx);
        }
        return;
      }
      case "ambient_declaration":
        descend({ ...ctx, ambient: true });
        return;
      case "lexical_declaration":
      case "variable_declaration": {
        const declaratorKindNode = node.children().find((c) => ["const", "let", "var"].includes(c.kind()));
        const declaratorKind = (declaratorKindNode?.kind() as "const" | "let" | "var" | undefined) ?? "var";
        for (const child of node.children()) {
          if (child.kind() !== "variable_declarator") continue;
          const names = declaratorNames(child);
          const initializer = declaratorInitializer(child);
          const initializerKind =
            initializer === undefined ? null : initializer.kind() === "call_expression" ? "call" : initializer.kind();
          const { text } = slice(child);
          for (const name of names) {
            emitDeclaration({
              name,
              kind: "variable",
              declaratorKind,
              initializerKind,
              exported: ctx.exported || locallyExportedNames.has(name),
              isDefault: ctx.isDefault,
              ambient: ctx.ambient,
              signature: signatureOf(child, text),
              text,
              range: nodeRange(child),
            });
          }
          // Only a function-valued initializer becomes the enclosing context for its
          // body; a plain initializer call (`const a = s()`) stays attributed to the
          // enclosing function, not to the variable being declared.
          const functionValued =
            initializer?.kind() === "arrow_function" || initializer?.kind() === "function_expression";
          const valueCtx: WalkContext = {
            ...ctx,
            enclosingName: functionValued ? (names[0] ?? ctx.enclosingName) : ctx.enclosingName,
          };
          for (const grandchild of child.children()) visit(grandchild, valueCtx);
        }
        // Visit non-declarator children too (notably ERROR recovery nodes, which the
        // grammar places as siblings of the declarator, e.g. `const x = ;`).
        for (const child of node.children()) {
          if (child.kind() !== "variable_declarator" && !["const", "let", "var"].includes(child.kind())) {
            visit(child, ctx);
          }
        }
        return;
      }
      case "function_declaration":
      case "generator_function_declaration": {
        const name = namesOfFirstIdentifier(node)[0] ?? null;
        const { text } = slice(node);
        emitDeclaration({
          name,
          kind: "function",
          exported: ctx.exported || (name !== null && locallyExportedNames.has(name)),
          isDefault: ctx.isDefault,
          ambient: ctx.ambient,
          signature: signatureOf(node, text),
          text,
          range: nodeRange(node),
        });
        descend({ ...ctx, enclosingName: name ?? ctx.enclosingName });
        return;
      }
      case "class_declaration":
      case "abstract_class_declaration": {
        const name = declarationNamesOf(node)[0] ?? null;
        const { text } = slice(node);
        emitDeclaration({
          name,
          kind: "class",
          exported: ctx.exported || (name !== null && locallyExportedNames.has(name)),
          isDefault: ctx.isDefault,
          ambient: ctx.ambient,
          signature: signatureOf(node, text),
          text,
          range: nodeRange(node),
        });
        descend(ctx);
        return;
      }
      case "interface_declaration":
      case "type_alias_declaration":
      case "enum_declaration": {
        const name = declarationNamesOf(node)[0] ?? null;
        const { text } = slice(node);
        emitDeclaration({
          name,
          kind: node.kind() === "interface_declaration" ? "interface" : node.kind() === "enum_declaration" ? "enum" : "type-alias",
          exported: ctx.exported || (name !== null && locallyExportedNames.has(name)),
          isDefault: false,
          ambient: ctx.ambient,
          signature: signatureOf(node, text),
          text,
          range: nodeRange(node),
        });
        descend(ctx);
        return;
      }
      case "method_definition":
      case "public_field_definition": {
        const isMethod = kind === "method_definition";
        const nameNode = node.children().find((c) => IDENTIFIER_KINDS.has(c.kind()) || c.kind() === "string" || c.kind() === "number");
        const name = nameNode?.text() ?? null;
        const { text } = slice(node);
        emitDeclaration({
          name: nameNode !== undefined && nameNode.kind() === "string" ? stringInnerText(nameNode) : name,
          kind: isMethod ? "method" : "field",
          exported: false,
          isDefault: false,
          ambient: ctx.ambient,
          signature: signatureOf(node, text),
          text,
          range: nodeRange(node),
        });
        descend({ ...ctx, enclosingName: name ?? ctx.enclosingName });
        return;
      }
      case "call_expression": {
        const tagged = node.children().some((c) => c.kind() === "template_string");
        const callee = calleeFacts(node);
        if (calls.length >= SYNTAX_MAX_FACTS_PER_KIND) {
          noteTruncation("call facts truncated at cap");
        } else {
          calls.push({
            kind: tagged ? "tagged-template" : "call",
            calleeText: callee.calleeText,
            calleeBaseName: callee.base,
            calleePropertyName: callee.property,
            text: slice(node).text,
            enclosingName: ctx.enclosingName,
            range: nodeRange(node),
          });
        }
        descend(ctx);
        return;
      }
      case "new_expression": {
        const callee = calleeFacts(node);
        if (calls.length >= SYNTAX_MAX_FACTS_PER_KIND) {
          noteTruncation("call facts truncated at cap");
        } else {
          calls.push({
            kind: "new",
            calleeText: callee.calleeText,
            calleeBaseName: callee.base,
            calleePropertyName: callee.property,
            text: slice(node).text,
            enclosingName: ctx.enclosingName,
            range: nodeRange(node),
          });
        }
        descend(ctx);
        return;
      }
      case "expression_statement": {
        const assign = node.children().find((c) => c.kind() === "assignment_expression");
        let methodName: string | null = null;
        let methodRhs: SyntaxAstNodeLike | undefined;
        if (assign !== undefined) {
          for (const { lhs, rhs } of flattenAssignments(assign)) {
            if (!FUNCTION_VALUED_KINDS.has(rhs.kind())) continue;
            const chain = memberChainText(lhs)?.replace(/\s+/g, "");
            if (chain === undefined || chain.includes("(") || isCjsExportLhs(chain)) continue;
            // `Reply.prototype.send = function …` / `Reply.build = () => …`: a
            // function-valued member assignment declares that method.
            methodName = chain;
            methodRhs = rhs;
            const paramsNode =
              childOfKind(rhs, new Set(["formal_parameters"])) ??
              (rhs.kind() === "arrow_function" && rhs.children()[0] !== undefined && IDENTIFIER_KINDS.has(rhs.children()[0]?.kind() as string)
                ? rhs.children()[0]
                : undefined);
            const stmtStart = clampIndex(node.range().start.index);
            const sigEnd = paramsNode !== undefined ? clampIndex(paramsNode.range().end.index) : undefined;
            const firstLine = slice(node).text.split("\n")[0] ?? "";
            let signature = sigEnd !== undefined && sigEnd > stmtStart ? source.slice(stmtStart, sigEnd).trimEnd() : firstLine;
            if (signature.length > MAX_SIGNATURE_CHARS) signature = `${signature.slice(0, MAX_SIGNATURE_CHARS)}...`;
            emitDeclaration({
              name: chain,
              kind: "method",
              exported: false,
              isDefault: false,
              ambient: ctx.ambient,
              signature,
              text: slice(node).text,
              range: nodeRange(node),
            });
            break;
          }
        }
        for (const child of node.children()) {
          if (methodRhs !== undefined && child.kind() === "assignment_expression") {
            const rhsStart = methodRhs.range().start.index;
            const rhsEnd = methodRhs.range().end.index;
            for (const grandchild of child.children()) {
              const gr = grandchild.range();
              const isRhs = gr.start.index === rhsStart && gr.end.index === rhsEnd;
              visit(grandchild, isRhs ? { ...ctx, enclosingName: methodName } : ctx);
            }
          } else {
            visit(child, ctx);
          }
        }
        return;
      }
      case "ERROR": {
        if (!ctx.insideError && errors.length < MAX_ERRORS) {
          const { text } = slice(node, 200);
          errors.push({
            message: `parse ERROR node: ${JSON.stringify(text.slice(0, 80))}`,
            text,
            range: nodeRange(node),
          });
        }
        descend({ ...ctx, insideError: true });
        return;
      }
      default:
        descend(ctx);
        return;
    }
  };

  visit(root, { enclosingName: null, exported: false, isDefault: false, ambient: false, insideError: false });

  const imports = statements.filter((s) => s.kind === "import");
  const exports = statements.filter((s) => s.kind === "export");
  const parserFailed = errors.length > 0;
  return {
    path: input.path,
    grammar,
    parseStatus: parserFailed ? "parser-failure" : "ok",
    provenance: "verified-syntax",
    // Facts that survived are individually parser-verified nodes; the parse status
    // above (not confidence) carries the partial-parse warning.
    confidence: "verified-syntax",
    errors,
    truncated,
    limitReasons,
    source: baseSource,
    statements,
    imports,
    exports,
    declarations,
    calls,
  };
}

/**
 * Reads one file (bounded by `stat` size before reading), resolves its grammar, gates on
 * the backend's `ensureLanguage` hook when present, and extracts syntax facts. All
 * failure modes are labelled statuses; nothing here throws for missing grammar, missing
 * optional backend (`loadBackend` resolving null), over-cap, unreadable, or unparsable
 * input.
 */
export async function extractSyntaxFactsFromFile(
  path: string,
  options: ExtractSyntaxFromFileOptions = {},
): Promise<SyntaxFileFacts> {
  const maxSourceBytes = options.maxSourceBytes ?? SYNTAX_MAX_SOURCE_BYTES;
  const grammar = options.grammar ?? syntaxGrammarForPath(path);
  const emptyFacts = (
    parseStatus: SyntaxParseStatus,
    errors: readonly SyntaxParseError[],
    source: SyntaxFileFacts["source"] = { byteLength: 0, utf16Length: 0, lineCount: 0 },
    truncated = false,
    limitReasons: readonly string[] = [],
  ): SyntaxFileFacts => ({
    path,
    grammar,
    parseStatus,
    provenance: "verified-syntax",
    confidence: "none",
    errors,
    truncated,
    limitReasons,
    source,
    statements: [],
    imports: [],
    exports: [],
    declarations: [],
    calls: [],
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

  const loadBackend = options.loadBackend ?? loadDefaultSyntaxBackend;
  let backend: SyntaxAstBackend | null;
  try {
    backend = await loadBackend();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    backend = null;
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
      available = await backend.ensureLanguage(grammar);
    } catch {
      available = false;
    }
    if (!available) {
      return emptyFacts("grammar-unavailable", [
        { message: `grammar-unavailable: grammar "${grammar}" is not available in the supplied backend` },
      ]);
    }
  }

  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return emptyFacts("read-failure", [{ message: `read-failure: could not read "${path}": ${detail}` }]);
  }
  return extractSyntaxFactsFromSource(source, { path, backend, grammar, maxSourceBytes });
}
