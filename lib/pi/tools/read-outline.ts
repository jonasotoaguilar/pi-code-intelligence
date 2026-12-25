/**
 * Bounded structural continuation for a truncated plain `read` (T1, S1–S3; multi-language T2, S4).
 *
 * The host's own `read` streams a text file through `operations.createReadStream`, shows at most
 * 2000 lines or 50 KiB, and reports the cut in `details.truncation`. For a plain direct full-file
 * read of a file whose extension has a registered grammar this module tees those exact stream
 * chunks into a capped capture (see `read.ts`, which supplies the tee as the host definition's
 * operations, so host output, validation, errors, renderers, `details` and `structuredContent`
 * stay native). Only when the host actually truncated, the capture is complete and within cap, the
 * bytes are valid UTF-8, and the parser succeeds does this module parse the captured bytes — never
 * a re-read of disk, which could differ from what the host streamed — and format a compact
 * model-text-only footer naming the symbols in the omitted tail. Any doubt omits the map and the
 * caller returns the host result unchanged; absence is never presented as empty coverage.
 *
 * The extension -> grammar registry is the one `rewrite` ships (`ast-languages.ts`): builtin
 * JS/TS/TSX/JSX plus every installed optional `@ast-grep/lang-*` grammar (python, rust, go, java,
 * c, cpp, csharp, ruby, lua, bash, json, yaml). Dynamic grammars are loaded and registered in one
 * batched first call by the rewrite backend (`rewrite-ast.ts`); `@ast-grep/napi` honours only the
 * first `registerDynamicLanguage` call in a process, so this module never registers on its own —
 * it awaits the backend's `ensureAstLanguage` gate and omits the map when a grammar is missing or
 * broken. Extensions the registry refuses (`.php`, `.vue`, and everything unregistered) get no map
 * and are never parsed under a wrong-language grammar.
 *
 * `@ast-grep/napi` is an optionalDependency, loaded lazily through that backend: a missing native
 * backend omits the map instead of breaking the plain read.
 *
 * The same extraction also backs the explicit `read({path, outline: true})` listing: one bounded
 * capture of the current bytes is decoded and parsed once, and a capped, body-free symbol list is
 * formatted from it (see `buildExplicitReadOutline` below). Unlike the footer, an explicit request
 * refuses by name when no exact listing exists.
 */

import { open as fsOpen } from "node:fs/promises";

import { astGrammarForPath, type AstGrammarId } from "./ast-languages.ts";
import { ensureAstLanguage, loadDefaultAstGrepBackend, type AstGrepBackend } from "./rewrite-ast.ts";

/** Marker opening the footer, so delivered-text checks and readers can name the block. */
export const READ_OUTLINE_MARKER = "[read outline:";

/** Bytes of one read stream this module will hold for parsing; past this the map is omitted. */
export const READ_OUTLINE_MAX_CAPTURE_BYTES = 1_048_576;

/** Symbols one footer may name. */
export const READ_OUTLINE_MAX_SYMBOLS = 12;

/** UTF-8 bytes one footer may occupy, header, entries and clipping line included. */
export const READ_OUTLINE_MAX_FOOTER_BYTES = 2048;

/** One entry line's character bound, so one long signature cannot eat the footer budget. */
const MAX_ENTRY_CHARS = 180;

export type ReadOutlineLanguage = AstGrammarId;

/** The ast-grep grammar for a path's extension, or `undefined` when the registry does not cover it. */
export function langForReadPath(path: string): ReadOutlineLanguage | undefined {
  return astGrammarForPath(path);
}

/* -------------------------------------------------------------------------- */
/* The capped tee over the host's stream                                        */
/* -------------------------------------------------------------------------- */

/**
 * What one tee captured: the chunks themselves (copied, so later reuse of a stream buffer cannot
 * rewrite them), their total size, and whether the stream ran to its end. `complete` is set only
 * when the generator finishes normally; an abort or an early close leaves it false, and a stream
 * past the cap is marked over-cap and its stored chunks dropped.
 */
export interface ReadCapture {
  readonly chunks: Buffer[];
  bytes: number;
  complete: boolean;
  overCap: boolean;
  /** Bytes this capture may hold; the outline cap by default, raised only for snapshot capture. */
  readonly maxBytes: number;
}

/**
 * A capture bounded at `maxBytes` (default the outline cap). Raising the cap is a snapshot-only
 * decision by the caller: {@link buildReadOutlineFooter} still refuses bytes past
 * {@link READ_OUTLINE_MAX_CAPTURE_BYTES}, so the shipped footer contract is unchanged.
 */
export function createReadCapture(maxBytes: number = READ_OUTLINE_MAX_CAPTURE_BYTES): ReadCapture {
  return { chunks: [], bytes: 0, complete: false, overCap: false, maxBytes };
}

function captureChunk(capture: ReadCapture, chunk: Uint8Array): void {
  if (capture.overCap) {
    return;
  }
  if (capture.bytes + chunk.byteLength > capture.maxBytes) {
    capture.overCap = true;
    capture.chunks.length = 0;
    capture.bytes = 0;
    return;
  }
  capture.chunks.push(Buffer.from(chunk));
  capture.bytes += chunk.byteLength;
}

/** The captured bytes, or an empty buffer when the stream ran past the cap (chunks were dropped). */
export function capturedBytes(capture: ReadCapture): Buffer {
  return Buffer.concat(capture.chunks);
}

/**
 * Stream a local file the way the host's fallback does (`readLocalFileChunks` in the pinned
 * `read.js`): a regular file up to its size when opened, so text appended during the read is not
 * counted; size-0 and other files until EOF; the handle always closes.
 */
export async function* readLocalFileChunks(path: string): AsyncIterable<Uint8Array> {
  const handle = await fsOpen(path, "r");
  try {
    const stats = await handle.stat();
    const end = stats.isFile() && stats.size > 0 ? stats.size - 1 : undefined;
    yield* handle.createReadStream({ end, autoClose: false });
  } finally {
    await handle.close();
  }
}

/**
 * Yield `source` unchanged while capturing a capped copy of it. The host consumes the stream to
 * its end for a plain read, so a capture that finishes normally is the whole file the host read;
 * anything else (abort, early close, error) is left incomplete for the caller to refuse.
 */
export async function* teeReadChunks(
  capture: ReadCapture,
  source: AsyncIterable<Uint8Array>,
): AsyncIterable<Uint8Array> {
  let finished = false;
  try {
    for await (const chunk of source) {
      captureChunk(capture, chunk);
      yield chunk;
    }
    finished = true;
  } finally {
    capture.complete = finished && !capture.overCap;
  }
}

/* -------------------------------------------------------------------------- */
/* Symbol extraction from the captured bytes                                    */
/* -------------------------------------------------------------------------- */

export interface ReadOutlineSymbol {
  readonly kind:
    | "function"
    | "class"
    | "interface"
    | "type"
    | "enum"
    | "method"
    | "struct"
    | "trait"
    | "module"
    | "namespace"
    | "impl"
    | "union"
    | "record"
    | "annotation"
    | "key";
  readonly name: string;
  /** Parameter/return suffix for functions and methods (`(a: string): void`); `""` otherwise. */
  readonly signature: string;
  /** 1-based first line of the declaration, exactly as the parser reports it. */
  readonly startLine: number;
  /** 1-based last line of the declaration. */
  readonly endLine: number;
}

/** The slice of an ast-grep node this module reads, so the parser stays behind the backend loader. */
interface AstNodeLike {
  kind(): string;
  text(): string;
  range(): {
    start: { line: number; column: number; index: number };
    end: { line: number; column: number; index: number };
  };
  children(): readonly AstNodeLike[];
  namedChildren(): readonly AstNodeLike[];
  field(name: string): AstNodeLike | null | undefined;
  isLeaf(): boolean;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** Node kinds whose `body` field is executable code a signature must never quote. */
const NESTED_FUNCTION_KINDS: ReadonlySet<string> = new Set([
  "arrow_function",
  "function_expression",
  "generator_function",
  "lambda",
  "closure_expression",
  "func_literal",
  "lambda_expression",
  "function_definition",
  "function_declaration",
  "method_definition",
  "method",
  "anonymous_function",
  "anonymous_method",
]);

/** Block-like node kinds that are executable bodies wherever they appear inside a signature. */
const NESTED_BODY_KINDS: ReadonlySet<string> = new Set([
  "statement_block",
  "block",
  "compound_statement",
  "block_body",
  "body_statement",
  "class_body",
  "constructor_body",
]);

/**
 * `node`'s exact text with every nested executable body replaced by a placeholder: a block body
 * becomes `{\u2026}` and an expression body (an arrow/lambda returning a value) becomes `\u2026`.
 * Parameter defaults are where such bodies hide in a signature (`x = () => { return \u2026; }`,
 * `cb=lambda: \u2026`, `[] { return \u2026; }()`); the declaration's own structure — names, types,
 * simple defaults, callback types — is kept byte for byte. Ranges are JS string indices (the
 * backend's documented unit), and the outermost replacement wins where bodies nest.
 */
function sanitizedNodeText(node: AstNodeLike): string {
  const full = node.text();
  const base = node.range().start.index;
  const replacements: { readonly start: number; readonly end: number; readonly text: string }[] = [];
  const placeholderFor = (body: AstNodeLike): string => (body.text().trimStart().startsWith("{") ? "{\u2026}" : "\u2026");
  const stack: AstNodeLike[] = [...node.children()];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) {
      break;
    }
    if (NESTED_FUNCTION_KINDS.has(current.kind())) {
      const body = current.field("body");
      if (body !== undefined && body !== null) {
        replacements.push({
          start: body.range().start.index - base,
          end: body.range().end.index - base,
          text: placeholderFor(body),
        });
      }
    }
    if (NESTED_BODY_KINDS.has(current.kind())) {
      replacements.push({
        start: current.range().start.index - base,
        end: current.range().end.index - base,
        text: placeholderFor(current),
      });
    }
    stack.push(...current.children());
  }
  if (replacements.length === 0) {
    return full;
  }
  replacements.sort((a, b) => a.start - b.start || b.end - a.end);
  let out = "";
  let cursor = 0;
  for (const replacement of replacements) {
    if (
      replacement.start < cursor ||
      replacement.start < 0 ||
      replacement.end < replacement.start ||
      replacement.end > full.length
    ) {
      continue;
    }
    out += full.slice(cursor, replacement.start) + replacement.text;
    cursor = replacement.end;
  }
  return out + full.slice(cursor);
}

/**
 * A signature node's text under the caller's body policy: the explicit outline sanitizes nested
 * executable bodies away, while the automatic tail footer keeps the legacy raw signature byte
 * for byte (its contract predates the explicit listing and is byte-unchanged).
 */
function signatureNodeText(node: AstNodeLike, sanitize: boolean): string {
  return sanitize ? sanitizedNodeText(node) : node.text();
}

function truncateChars(text: string, maxChars: number): string {
  const chars = [...text];
  return chars.length <= maxChars ? text : `${chars.slice(0, maxChars - 1).join("")}…`;
}

/** The 1-based line range of a node, unwrapping a position at the very start of the next line. */
function lineRange(node: AstNodeLike): { readonly startLine: number; readonly endLine: number } {
  const range = node.range();
  let endLine = range.end.line + 1;
  if (range.end.column === 0 && range.end.index > range.start.index) {
    endLine -= 1;
  }
  return { startLine: range.start.line + 1, endLine: Math.max(range.start.line + 1, endLine) };
}

/** Ancestor chain node kinds, innermost first, as a linked list so deep trees stay linear. */
interface Ancestor {
  readonly kind: string;
  readonly parent: Ancestor | undefined;
}

function nearestAncestorKind(ancestors: Ancestor | undefined, kinds: ReadonlySet<string>): string | undefined {
  for (let current = ancestors; current !== undefined; current = current.parent) {
    if (kinds.has(current.kind)) {
      return current.kind;
    }
  }
  return undefined;
}

function hasAncestor(ancestors: Ancestor | undefined, kinds: ReadonlySet<string>): boolean {
  return nearestAncestorKind(ancestors, kinds) !== undefined;
}

/* -------------------------------------------------------------------------- */
/* Builtin JS/TS extraction (preserved exactly from T1)                         */
/* -------------------------------------------------------------------------- */

const FUNCTION_KINDS: Readonly<Record<string, ReadOutlineSymbol["kind"]>> = {
  function_declaration: "function",
  generator_function_declaration: "function",
  function_signature: "function",
  class_declaration: "class",
  abstract_class_declaration: "class",
  interface_declaration: "interface",
  type_alias_declaration: "type",
  enum_declaration: "enum",
  method_definition: "method",
  method_signature: "method",
};

/** Values a `const`/`let`/`var` declarator may take and still be a named function or class. */
const DECLARATOR_VALUE_KINDS: ReadonlySet<string> = new Set([
  "arrow_function",
  "function_expression",
  "generator_function",
  "class",
]);

/** A name the map may state as-is: an identifier, a `#private` name, or a quoted/number method name. */
const SIMPLE_NAME = /^(?:[A-Za-z_$][\w$]*|#?[A-Za-z_$][\w$]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\d+(?:\.\d+)?)$/u;

const IDENT_NAME = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
const RAW_IDENT_NAME = /^r#[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
const BASH_NAME = /^[\p{L}_][\p{L}\p{M}\p{N}_-]*$/u;
const RUBY_NAME = /^(?:[\p{L}_][\p{L}\p{M}\p{N}_]*[?!=]?|\[\]=?|[+\-*\/%<>=!&|^~][+\-*\/%<>=!&|^~@]*)$/u;
const CPP_OPERATOR_NAME = /^operator[\p{L}\p{N}_+\-*\/%<>=!&|^~()[\]]+$/u;
const DESTRUCTOR_NAME = /^~[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;

/** A qualified name (`Foo::method`, `TailTable.method`, `TailTable:colon`): identifier segments only. */
function isQualifiedName(text: string): boolean {
  if (/\s/u.test(text)) {
    return false;
  }
  const segments = text.split(/::|[.:]/u);
  return segments.length > 1 && segments.every((segment) => IDENT_NAME.test(segment) || CPP_OPERATOR_NAME.test(segment));
}

/** True when `text` is a plain name a reader can address in any supported grammar (probed shapes). */
function validSymbolName(text: string): boolean {
  if (text.length === 0 || text.length > 80 || /\s/u.test(text)) {
    return false;
  }
  return (
    SIMPLE_NAME.test(text) ||
    IDENT_NAME.test(text) ||
    RAW_IDENT_NAME.test(text) ||
    BASH_NAME.test(text) ||
    RUBY_NAME.test(text) ||
    CPP_OPERATOR_NAME.test(text) ||
    DESTRUCTOR_NAME.test(text) ||
    isQualifiedName(text)
  );
}

/** The declarator name or declaration name, when it is a plain name the map may state exactly. */
function declaredName(node: AstNodeLike): string | undefined {
  const name = collapseWhitespace(node.field("name")?.text() ?? "");
  return SIMPLE_NAME.test(name) ? name : undefined;
}

/** `(params): Return` for a function or method node (or the function value a declarator holds). */
function functionSignature(node: AstNodeLike, sanitize = true): string {
  const paramsNode = node.field("parameters");
  const parameters =
    paramsNode === undefined || paramsNode === null ? "" : collapseWhitespace(signatureNodeText(paramsNode, sanitize));
  if (parameters === "") {
    return "";
  }
  const children = node.children();
  const parametersAt = children.findIndex((child) => child.kind() === "formal_parameters");
  const returnType =
    parametersAt === -1
      ? undefined
      : children
          .slice(parametersAt + 1)
          .find((child) => child.kind() === "type_annotation")
          ?.text();
  return truncateChars(`${parameters}${returnType === undefined ? "" : collapseWhitespace(returnType)}`, 80);
}

/**
 * The symbol `node` declares in a JS/TS parse, or `undefined` when its kind is not one this module
 * maps. Ranges use the enclosing `export`/`declare` statement when there is one, so a declaration
 * that starts on the `export` line is reported from that line, not from the keyword after it.
 */
function tsSymbolOf(node: AstNodeLike, parent: AstNodeLike | undefined, sanitize = true): ReadOutlineSymbol | undefined {
  const rangeNode =
    parent !== undefined &&
    (parent.kind() === "export_statement" ||
      parent.kind() === "ambient_declaration" ||
      parent.kind() === "expression_statement")
      ? parent
      : node;
  const { startLine, endLine } = lineRange(rangeNode);

  const directKind = FUNCTION_KINDS[node.kind()];
  if (directKind !== undefined) {
    const name = declaredName(node);
    if (name === undefined) {
      return undefined;
    }
    const signature =
      directKind === "function" || directKind === "method" ? functionSignature(node, sanitize) : "";
    return { kind: directKind, name, signature, startLine, endLine };
  }

  if (node.kind() === "variable_declarator") {
    const value = node.field("value");
    if (value === undefined || value === null || !DECLARATOR_VALUE_KINDS.has(value.kind())) {
      return undefined;
    }
    // Only a plain identifier binding is a name a reader can address; destructuring is not guessed.
    if (node.field("name")?.kind() !== "identifier") {
      return undefined;
    }
    const name = declaredName(node);
    if (name === undefined) {
      return undefined;
    }
    if (value.kind() === "class") {
      return { kind: "class", name, signature: "", startLine, endLine };
    }
    return { kind: "function", name, signature: functionSignature(value, sanitize), startLine, endLine };
  }

  // Function-valued class fields and object literal arrows (modern JS/TS idiom, analogous to
  // CommonJS assignments): `class C { handler = (x) => x }`, `{ method: (x) => x }`.
  if (node.kind() === "field_definition" || node.kind() === "public_field_definition") {
    const value = node.field("value");
    if (value === undefined || value === null || !DECLARATOR_VALUE_KINDS.has(value.kind())) {
      return undefined;
    }
    const nameNode = node.field("property") ?? node.field("name");
    const name = nameNode === undefined || nameNode === null ? undefined : collapseWhitespace(nameNode.text());
    if (name === undefined || !validSymbolName(name)) {
      return undefined;
    }
    if (value.kind() === "class") {
      return { kind: "class", name, signature: "", startLine, endLine };
    }
    return { kind: "function", name, signature: functionSignature(value, sanitize), startLine, endLine };
  }
  if (node.kind() === "pair") {
    const key = node.field("key");
    const value = node.field("value");
    if (key === undefined || key === null || value === undefined || value === null || !DECLARATOR_VALUE_KINDS.has(value.kind())) {
      return undefined;
    }
    if (key.kind() !== "property_identifier" && key.kind() !== "identifier") {
      return undefined;
    }
    const name = collapseWhitespace(key.text());
    if (!validSymbolName(name)) {
      return undefined;
    }
    if (value.kind() === "class") {
      return { kind: "class", name, signature: "", startLine, endLine };
    }
    return { kind: "function", name, signature: functionSignature(value, sanitize), startLine, endLine };
  }
  // Function-valued assignments are the dominant CommonJS/prototype style:
  // `exports.validateTimeout = function …`, `res.links = function (links) { … }`. The
  // structural provider indexes them as methods/exports, so the outline must list them too
  // or the advertised outline-first workflow misses nearly every method in such files.
  if (node.kind() === "assignment_expression") {
    const children = node.children();
    const eq = children.findIndex((child) => child.kind() === "=");
    const lhs = eq > 0 ? children[eq - 1] : undefined;
    const rhs = eq > 0 ? children[eq + 1] : undefined;
    if (lhs === undefined || rhs === undefined || !DECLARATOR_VALUE_KINDS.has(rhs.kind())) {
      return undefined;
    }
    const name = collapseWhitespace(lhs.text());
    if (!validSymbolName(name)) {
      return undefined;
    }
    if (rhs.kind() === "class") {
      return { kind: "class", name, signature: "", startLine, endLine };
    }
    return { kind: "function", name, signature: functionSignature(rhs, sanitize), startLine, endLine };
  }
  return undefined;
}

/* -------------------------------------------------------------------------- */
/* Generic extraction for the dynamic grammars (kinds/fields probed per       */
/* language; conservative: a shape is mapped only when its name node and      */
/* range are the probed ones, otherwise the node is skipped, never guessed)   */
/* -------------------------------------------------------------------------- */

const PARAM_KINDS: ReadonlySet<string> = new Set([
  "parameters",
  "parameter_list",
  "formal_parameters",
  "method_parameters",
  "lambda_parameters",
]);

const BODY_KINDS: ReadonlySet<string> = new Set([
  "block",
  "compound_statement",
  "declaration_list",
  "field_declaration_list",
  "class_body",
  "interface_body",
  "annotation_type_body",
  "body_statement",
  "constructor_body",
  "block_body",
]);

/** Parents whose first line is the declaration's first line (export, decorator, template header…). */
const RANGE_UNWRAP_PARENTS: ReadonlySet<string> = new Set([
  "export_statement",
  "ambient_declaration",
  "decorated_definition",
  "template_declaration",
  "variable_declaration",
]);

const CLASS_ANCESTORS: ReadonlySet<string> = new Set(["class_specifier", "struct_specifier"]);

/** The probed `name`-field declaration kinds and the footer kind each maps to. */
const DIRECT_NAME_KINDS: Readonly<Record<string, ReadOutlineSymbol["kind"]>> = {
  class_declaration: "class",
  interface_declaration: "interface",
  enum_declaration: "enum",
  struct_declaration: "struct",
  record_declaration: "record",
  annotation_type_declaration: "annotation",
  struct_item: "struct",
  enum_item: "enum",
  trait_item: "trait",
  type_item: "type",
  union_item: "union",
  mod_item: "module",
  class_definition: "class",
  namespace_definition: "namespace",
  namespace_declaration: "namespace",
  file_scoped_namespace_declaration: "namespace",
  alias_declaration: "type",
  class: "class",
  module: "module",
};

function genericName(node: AstNodeLike): string | undefined {
  const nameNode = node.field("name");
  if (nameNode === undefined || nameNode === null) {
    return undefined;
  }
  const text = collapseWhitespace(nameNode.text());
  return validSymbolName(text) ? text : undefined;
}

function paramsNodeOf(node: AstNodeLike): AstNodeLike | undefined {
  const fromField = node.field("parameters");
  if (fromField !== undefined && fromField !== null) {
    return fromField;
  }
  return node.children().find((child) => PARAM_KINDS.has(child.kind()));
}

/**
 * `(params) suffix` for a generic function/method node: the probed parameter node text plus the
 * collapsed text of the children between it and the body (`-> T`, a Go result, a C++ qualifier).
 * The suffix stops at the body, `;`, `=` or `=>`, so endless definitions never leak their value.
 */
function genericSignature(node: AstNodeLike, sanitize = true): string {
  const paramsNode = paramsNodeOf(node);
  if (paramsNode === undefined) {
    return "";
  }
  const parameters = collapseWhitespace(signatureNodeText(paramsNode, sanitize));
  if (parameters === "") {
    return "";
  }
  const shown = parameters.startsWith("(") ? parameters : `(${parameters})`;
  const children = node.children();
  // `field()` returns a fresh wrapper, not the child instance, so locate by exact range.
  const paramsRange = paramsNode.range();
  const at = children.findIndex(
    (child) =>
      child.range().start.index === paramsRange.start.index && child.range().end.index === paramsRange.end.index &&
      child.kind() === paramsNode.kind(),
  );
  if (at === -1) {
    return truncateChars(shown, 80);
  }
  const parts: string[] = [];
  for (let index = at + 1; index < children.length; index += 1) {
    const child = children[index] as AstNodeLike;
    const kind = child.kind();
    if (BODY_KINDS.has(kind) || kind === ";" || kind === "=" || kind === "=>") {
      break;
    }
    if (kind === ":") {
      continue;
    }
    if (kind === "end" || kind === "do") {
      break;
    }
    const text = collapseWhitespace(signatureNodeText(child, sanitize));
    if (text !== "") {
      parts.push(text);
    }
  }
  const suffix = parts.join(" ");
  return truncateChars(suffix === "" ? shown : `${shown} ${suffix}`, 80);
}

/** `(params)` for a Rust closure expression, pipes stripped and wrapped like other signatures. */
function closureSignature(closure: AstNodeLike, sanitize = true): string {
  const params = closure.namedChildren().find((child) => child.kind() === "closure_parameters");
  if (params === undefined) {
    return "";
  }
  let text = collapseWhitespace(signatureNodeText(params, sanitize));
  if (text.startsWith("|") && text.endsWith("|")) {
    text = text.slice(1, -1).trim();
  }
  return truncateChars(`(${text})`, 80);
}

/** A lambda's signature: its parameter text, parenthesised when the grammar writes it bare. */
function lambdaSignature(lambda: AstNodeLike, sanitize = true): string {
  const paramsNode = paramsNodeOf(lambda);
  if (paramsNode === undefined) {
    return "";
  }
  const parameters = collapseWhitespace(signatureNodeText(paramsNode, sanitize));
  if (parameters === "") {
    return "";
  }
  return truncateChars(parameters.startsWith("(") ? parameters : `(${parameters})`, 80);
}

/** The single named child of `node` when there is exactly one, else `undefined`. */
function singleNamedChild(node: AstNodeLike): AstNodeLike | undefined {
  const named = node.namedChildren();
  return named.length === 1 ? named[0] : undefined;
}

/** The range node for a generic symbol: an unwrapping parent when the probed shape has one. */
function rangeNodeFor(node: AstNodeLike, parent: AstNodeLike | undefined): AstNodeLike {
  if (parent === undefined) {
    return node;
  }
  if (RANGE_UNWRAP_PARENTS.has(parent.kind())) {
    return parent;
  }
  // Go single-spec declarations (`type X struct{…}`, `var f = func…`): the wrapper owns the
  // `type`/`var` keyword on the same line; a grouped declaration keeps each spec's own range.
  if (
    (parent.kind() === "type_declaration" || parent.kind() === "var_declaration") &&
    singleNamedChild(parent) === node
  ) {
    return parent;
  }
  return node;
}

/** Unwrap a C/C++ declarator through pointer/parenthesis/reference wrappers to its leaf name. */
function declaratorInnerName(node: AstNodeLike): string | undefined {
  const leafKinds = [
    "identifier",
    "field_identifier",
    "type_identifier",
    "operator_name",
    "destructor_name",
    "qualified_identifier",
  ];
  if (leafKinds.includes(node.kind())) {
    const text = collapseWhitespace(node.text());
    return validSymbolName(text) ? text : undefined;
  }
  if (
    !["parenthesized_declarator", "pointer_declarator", "reference_declarator", "rvalue_reference_declarator"].includes(
      node.kind(),
    )
  ) {
    return undefined;
  }
  const next = node.field("declarator") ?? singleNamedChild(node);
  return next === undefined ? undefined : declaratorInnerName(next);
}

/** The name inside a C/C++ `function_declarator`, only when it is a plain/qualified leaf name. */
function declaratorName(declarator: AstNodeLike): string | undefined {
  const inner = declarator.field("declarator");
  if (inner === undefined || inner === null) {
    return undefined;
  }
  return declaratorInnerName(inner);
}

/** The parameter list inside a C++ lambda expression (`[](int q){…}`), when directly probed. */
function cppLambdaParams(lambda: AstNodeLike): AstNodeLike | undefined {
  const direct = lambda.children().find((child) => child.kind() === "parameter_list");
  if (direct !== undefined) {
    return direct;
  }
  const declarator = lambda.children().find((child) => child.kind() === "abstract_function_declarator");
  return declarator?.children().find((child) => child.kind() === "parameter_list");
}

/** The one `func_literal` an expression list holds (Go function-valued bindings), or `undefined`. */
function singleFuncLiteral(expressionList: AstNodeLike): AstNodeLike | undefined {
  const inner = singleNamedChild(expressionList);
  return inner !== undefined && inner.kind() === "func_literal" ? inner : undefined;
}

/** The exact key text of one YAML mapping pair's key node, or `undefined` when not plainly readable. */
function yamlKeyName(node: AstNodeLike | undefined): string | undefined {
  if (node === undefined) {
    return undefined;
  }
  const kind = node.kind();
  if (kind === "double_quote_scalar" || kind === "single_quote_scalar") {
    const text = node.text();
    if (text.length < 2) {
      return undefined;
    }
    const inner = text.slice(1, -1);
    if (kind === "double_quote_scalar") {
      // Escapes are not decoded here; anything escaped is not stated exactly, so it is skipped.
      return inner.includes("\\") ? undefined : inner;
    }
    return inner.replaceAll("''", "'");
  }
  if (kind.endsWith("_scalar")) {
    return node.text();
  }
  return yamlKeyName(node.namedChildren()[0]);
}

/**
 * The symbol `node` declares in a dynamic-grammar parse, or `undefined` when its probed shape is
 * not one this module maps. Every branch keys off the node kinds and fields verified by probing
 * the installed grammars; a name is stated only when its name node is a plain leaf (or a probed
 * qualified form), and ranges are the declaration node's own parser ranges.
 */
function genericSymbolOf(
  node: AstNodeLike,
  parent: AstNodeLike | undefined,
  ancestors: Ancestor | undefined,
  grammar: AstGrammarId,
  sanitize = true,
): ReadOutlineSymbol | undefined {
  const { startLine, endLine } = lineRange(rangeNodeFor(node, parent));
  const kind = node.kind();
  const make = (symbolKind: ReadOutlineSymbol["kind"], name: string, signature = ""): ReadOutlineSymbol => ({
    kind: symbolKind,
    name,
    signature,
    startLine,
    endLine,
  });

  // JSON / YAML keys: the pair node is the key's whole span, nested pairs included.
  if (grammar === "json" && kind === "pair") {
    const keyNode = node.field("key") ?? node.namedChildren()[0];
    if (keyNode === undefined || keyNode === null) {
      return undefined;
    }
    let name: string | undefined;
    if (keyNode.text().startsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(keyNode.text());
        if (typeof parsed === "string") {
          name = parsed;
        }
      } catch {
        name = undefined;
      }
    }
    name ??= keyNode.namedChildren().find((child) => child.kind() === "string_content")?.text();
    if (name === undefined || name === "" || /[\r\n]/u.test(name)) {
      return undefined;
    }
    return make("key", name);
  }
  if (grammar === "yaml" && (kind === "block_mapping_pair" || kind === "flow_pair")) {
    const name = yamlKeyName(node.namedChildren()[0]);
    if (name === undefined || name === "" || /[\r\n]/u.test(name)) {
      return undefined;
    }
    return make("key", collapseWhitespace(name));
  }

  // Function-valued bindings, per grammar probed shape.
  if (kind === "assignment") {
    const left = node.field("left");
    const right = node.field("right");
    if (left !== undefined && left !== null && left.kind() === "identifier" && right !== undefined && right !== null) {
      const name = validSymbolName(collapseWhitespace(left.text())) ? collapseWhitespace(left.text()) : undefined;
      if (name !== undefined && right.kind() === "lambda") {
        return make("function", name, lambdaSignature(right, sanitize));
      }
      if (grammar === "ruby" && name !== undefined && right.kind() === "call") {
        const first = right.namedChildren()[0];
        if (first !== undefined && first.kind() === "identifier" && first.text() === "lambda") {
          const block = right.children().find((child) => child.kind() === "block");
          const params = block?.children().find((child) => child.kind() === "block_parameters");
          return make("function", name, params === undefined ? "" : truncateChars(collapseWhitespace(signatureNodeText(params, sanitize)), 80));
        }
      }
    }
    return undefined;
  }
  if (grammar === "lua" && kind === "assignment_statement") {
    const nameNode = node.field("name");
    const value = node.field("value");
    const varList = node.children().find((child) => child.kind() === "variable_list");
    if (
      nameNode === undefined ||
      nameNode === null ||
      value === undefined ||
      value === null ||
      value.kind() !== "function_definition" ||
      varList === undefined ||
      varList.namedChildren().length !== 1
    ) {
      return undefined;
    }
    const name = collapseWhitespace(nameNode.text());
    return validSymbolName(name) ? make("function", name, genericSignature(value, sanitize)) : undefined;
  }
  if (grammar === "lua" && kind === "field") {
    const nameNode = node.field("name");
    const value = node.field("value");
    if (
      nameNode === undefined ||
      nameNode === null ||
      nameNode.kind() !== "identifier" ||
      value === undefined ||
      value === null ||
      value.kind() !== "function_definition"
    ) {
      return undefined;
    }
    const name = genericName(node);
    return name === undefined ? undefined : make("function", name, genericSignature(value, sanitize));
  }
  if (grammar === "go" && kind === "var_spec") {
    const nameNode = node.field("name");
    const value = node.field("value");
    const literal = value !== undefined && value !== null ? singleFuncLiteral(value) : undefined;
    if (nameNode === undefined || nameNode === null || literal === undefined) {
      return undefined;
    }
    const name = genericName(node);
    return name === undefined ? undefined : make("function", name, genericSignature(literal, sanitize));
  }
  if (grammar === "go" && (kind === "short_var_declaration" || kind === "assignment_statement")) {
    const lists = node.children().filter((child) => child.kind() === "expression_list");
    const left = lists[0] !== undefined ? singleNamedChild(lists[0]) : undefined;
    const literal = lists[1] !== undefined ? singleFuncLiteral(lists[1]) : undefined;
    if (left === undefined || left.kind() !== "identifier" || literal === undefined) {
      return undefined;
    }
    const name = collapseWhitespace(left.text());
    return validSymbolName(name) ? make("function", name, genericSignature(literal, sanitize)) : undefined;
  }

  // Java/C#/C++ function-valued fields and Java local variables (`Runnable r = () -> {}`).
  if (grammar === "java" && kind === "field_declaration") {
    const declarator = node.field("declarator") ?? node.namedChildren().find((child) => child.kind() === "variable_declarator");
    const value = declarator?.field("value") ?? declarator?.namedChildren().find((child) => child.kind() === "lambda_expression" || child.kind() === "method_reference");
    if (declarator !== undefined && declarator !== null && value !== undefined && value !== null &&
        (value.kind() === "lambda_expression" || value.kind() === "method_reference")) {
      const nameNode = declarator.field("name") ?? declarator.namedChildren().find((child) => child.kind() === "identifier");
      const name = nameNode === undefined || nameNode === null ? undefined : collapseWhitespace(nameNode.text());
      if (name !== undefined && validSymbolName(name)) {
        return make("function", name, value.kind() === "lambda_expression" ? lambdaSignature(value, sanitize) : "");
      }
    }
  }
  if (grammar === "java" && kind === "variable_declarator" && parent?.kind() !== "field_declaration") {
    const value = node.field("value") ?? node.namedChildren().find((child) => child.kind() === "lambda_expression" || child.kind() === "method_reference");
    if (value !== undefined && value !== null && (value.kind() === "lambda_expression" || value.kind() === "method_reference")) {
      const nameNode = node.field("name") ?? node.namedChildren().find((child) => child.kind() === "identifier");
      const name = nameNode === undefined || nameNode === null ? undefined : collapseWhitespace(nameNode.text());
      if (name !== undefined && validSymbolName(name)) {
        return make("function", name, value.kind() === "lambda_expression" ? lambdaSignature(value, sanitize) : "");
      }
    }
  }
  if (grammar === "csharp" && kind === "variable_declarator") {
    const value = node.field("value") ?? node.namedChildren().find((child) => child.kind() === "lambda_expression" || child.kind() === "anonymous_method_expression");
    if (value !== undefined && value !== null && (value.kind() === "lambda_expression" || value.kind() === "anonymous_method_expression")) {
      const nameNode = node.field("name") ?? node.namedChildren().find((child) => child.kind() === "identifier");
      const name = nameNode === undefined || nameNode === null ? undefined : collapseWhitespace(nameNode.text());
      if (name !== undefined && validSymbolName(name)) {
        return make("function", name, lambdaSignature(value, sanitize));
      }
    }
  }

  // C / C++ functions and function declarations (prototypes), C++ lambdas in declarations.
  if ((grammar === "c" || grammar === "cpp") && kind === "function_definition") {
    const declarator = node.field("declarator");
    if (declarator === undefined || declarator === null || declarator.kind() !== "function_declarator") {
      return undefined;
    }
    const name = declaratorName(declarator);
    if (name === undefined) {
      return undefined;
    }
    const asMethod = hasAncestor(ancestors, CLASS_ANCESTORS) || name.includes("::");
    return make(asMethod ? "method" : "function", name, genericSignature(declarator, sanitize));
  }
  if ((grammar === "c" || grammar === "cpp") && kind === "declaration") {
    const init = node.namedChildren().find((child) => child.kind() === "init_declarator");
    if (init !== undefined) {
      const nameNode = init.field("declarator");
      const value = init.field("value");
      if (grammar === "cpp" &&
        nameNode !== undefined &&
        nameNode !== null &&
        nameNode.kind() === "identifier" &&
        value !== undefined &&
        value !== null &&
        value.kind() === "lambda_expression"
      ) {
        const name = collapseWhitespace(nameNode.text());
        const params = cppLambdaParams(value);
        return validSymbolName(name)
          ? make("function", name, params === undefined ? "" : truncateChars(collapseWhitespace(signatureNodeText(params, sanitize)), 80))
          : undefined;
      }
      if (nameNode !== undefined && nameNode !== null && nameNode.kind() === "function_declarator") {
        const name = declaratorName(nameNode);
        if (name !== undefined) {
          return make(hasAncestor(ancestors, CLASS_ANCESTORS) ? "method" : "function", name, genericSignature(nameNode, sanitize));
        }
      }
      return undefined;
    }
    const declarators = node.namedChildren().filter((child) => child.kind() === "function_declarator");
    const declarator = declarators.length === 1 ? declarators[0] : undefined;
    if (declarator === undefined) {
      return undefined;
    }
    const name = declaratorName(declarator);
    if (name === undefined) {
      return undefined;
    }
    const asMethod = hasAncestor(ancestors, CLASS_ANCESTORS);
    return make(asMethod ? "method" : "function", name, genericSignature(declarator, sanitize));
  }
  if (grammar === "cpp" && kind === "field_declaration") {
    const lambda = node.namedChildren().find((child) => child.kind() === "lambda_expression");
    const declarator = node.field("declarator");
    if (lambda !== undefined && declarator !== undefined && declarator !== null && declarator.kind() === "field_identifier") {
      const name = collapseWhitespace(declarator.text());
      const params = cppLambdaParams(lambda);
      if (validSymbolName(name)) {
        return make("function", name, params === undefined ? "" : truncateChars(collapseWhitespace(signatureNodeText(params, sanitize)), 80));
      }
    }
    const declaratorField = node.field("declarator");
    if (declaratorField === undefined || declaratorField === null || declaratorField.kind() !== "function_declarator") {
      return undefined;
    }
    const name = declaratorName(declaratorField);
    return name === undefined ? undefined : make("method", name, genericSignature(declaratorField, sanitize));
  }
  if ((grammar === "c" || grammar === "cpp") &&
      (kind === "struct_specifier" || kind === "union_specifier" || kind === "enum_specifier" || kind === "class_specifier")) {
    const nameNode = node.field("name");
    if (nameNode === undefined || nameNode === null || nameNode.kind() !== "type_identifier") {
      return undefined;
    }
    const name = collapseWhitespace(nameNode.text());
    if (!validSymbolName(name)) {
      return undefined;
    }
    const hasBody = node.children().some((child) => child.kind() === "field_declaration_list" || child.kind() === "enumerator_list");
    const parentKind = parent?.kind();
    const declarationParent =
      parentKind === "translation_unit" ||
      parentKind === "declaration_list" ||
      parentKind === "field_declaration_list" ||
      parentKind === "field_declaration" ||
      parentKind === "template_declaration";
    // A specifier used merely as a type (`struct S x;`) has no body and is not a declaration;
    // a body-less class is mapped only as a forward declaration in declaration position.
    if (!hasBody && !(kind === "class_specifier" && declarationParent)) {
      return undefined;
    }
    const symbolKind: ReadOutlineSymbol["kind"] =
      kind === "struct_specifier" ? "struct" : kind === "union_specifier" ? "union" : kind === "enum_specifier" ? "enum" : "class";
    return make(symbolKind, name);
  }
  if (kind === "type_definition") {
    const declarator = node.field("declarator");
    if (declarator === undefined || declarator === null || declarator.kind() !== "type_identifier") {
      return undefined;
    }
    const name = collapseWhitespace(declarator.text());
    return validSymbolName(name) ? make("type", name) : undefined;
  }

  if (grammar === "rust" && (kind === "const_item" || kind === "static_item")) {
    const value = node.field("value") ?? node.namedChildren().find((child) => child.kind() === "closure_expression");
    if (value !== undefined && value !== null && value.kind() === "closure_expression") {
      const name = genericName(node);
      if (name !== undefined) {
        return make("function", name, closureSignature(value, sanitize));
      }
    }
  }
  if (grammar === "rust" && kind === "let_declaration") {
    const value = node.field("value") ?? node.namedChildren().find((child) => child.kind() === "closure_expression");
    const nameNode = node.field("name") ?? node.namedChildren().find((child) => child.kind() === "identifier");
    if (value !== undefined && value !== null && value.kind() === "closure_expression" &&
        nameNode !== undefined && nameNode !== null && nameNode.kind() === "identifier") {
      const name = collapseWhitespace(nameNode.text());
      if (validSymbolName(name)) {
        return make("function", name, closureSignature(value, sanitize));
      }
    }
  }

  // Rust impl blocks: `impl Trait for Type` / `impl Type`, named by its probed type nodes.
  if (kind === "impl_item") {
    const typeNodes = node
      .namedChildren()
      .filter((child) => ["type_identifier", "generic_type", "scoped_type_identifier", "primitive_type"].includes(child.kind()));
    if (typeNodes.length === 0) {
      return undefined;
    }
    const parts = typeNodes.map((typeNode) => collapseWhitespace(typeNode.text()));
    if (parts.some((part) => part === "" || part.length > 60 || /[\r\n]/u.test(part) || !/^[\p{L}_]/u.test(part))) {
      return undefined;
    }
    return make("impl", parts.join(" for "));
  }

  // Go type declarations: the spec's own type child decides struct/interface/type.
  if (grammar === "go" && kind === "type_spec") {
    const name = genericName(node);
    if (name === undefined) {
      return undefined;
    }
    const typeNode = node.field("type");
    const symbolKind: ReadOutlineSymbol["kind"] =
      typeNode?.kind() === "struct_type" ? "struct" : typeNode?.kind() === "interface_type" ? "interface" : "type";
    return make(symbolKind, name);
  }
  if (grammar === "go" && kind === "type_alias") {
    const name = genericName(node);
    return name === undefined ? undefined : make("type", name);
  }
  if (grammar === "go" && kind === "method_elem") {
    const nameNode = node.namedChildren().find((child) => child.kind() === "field_identifier");
    const name = nameNode === undefined ? undefined : collapseWhitespace(nameNode.text());
    if (name === undefined || !validSymbolName(name)) {
      return undefined;
    }
    return make("method", name, genericSignature(node, sanitize));
  }

  // Language function/method forms whose name field and parameters were probed.
  if (grammar === "python" && kind === "function_definition") {
    const name = genericName(node);
    if (name === undefined) {
      return undefined;
    }
    const nearest = nearestAncestorKind(ancestors, new Set(["class_definition", "function_definition"]));
    return make(nearest === "class_definition" ? "method" : "function", name, genericSignature(node, sanitize));
  }
  if (grammar === "bash" && kind === "function_definition") {
    const name = genericName(node);
    return name === undefined ? undefined : make("function", name);
  }
  if (grammar === "lua" && kind === "function_declaration") {
    const nameNode = node.field("name");
    if (nameNode === undefined || nameNode === null) {
      return undefined;
    }
    const name = collapseWhitespace(nameNode.text());
    if (!validSymbolName(name)) {
      return undefined;
    }
    return make(nameNode.kind() === "method_index_expression" ? "method" : "function", name, genericSignature(node, sanitize));
  }
  if (grammar === "go" && kind === "function_declaration") {
    const name = genericName(node);
    return name === undefined ? undefined : make("function", name, genericSignature(node, sanitize));
  }
  if (kind === "function_item" || kind === "function_signature_item") {
    const name = genericName(node);
    if (name === undefined) {
      return undefined;
    }
    const nearest = nearestAncestorKind(
      ancestors,
      new Set(["function_item", "function_signature_item", "impl_item", "trait_item"]),
    );
    return make(nearest === "impl_item" || nearest === "trait_item" ? "method" : "function", name, genericSignature(node, sanitize));
  }
  if (kind === "method_declaration" || kind === "constructor_declaration") {
    const name = genericName(node);
    return name === undefined ? undefined : make("method", name, genericSignature(node, sanitize));
  }
  if (kind === "method") {
    const nameNode =
      node.field("name") ??
      node.children().find((child) => child.kind() === "setter" || child.kind() === "operator");
    if (nameNode === undefined || nameNode === null) {
      return undefined;
    }
    const name = collapseWhitespace(nameNode.text());
    if (!validSymbolName(name)) {
      return undefined;
    }
    const nearest = nearestAncestorKind(
      ancestors,
      new Set(["class", "module", "method", "singleton_method"]),
    );
    return make(nearest === "class" || nearest === "module" ? "method" : "function", name, genericSignature(node, sanitize));
  }
  if (kind === "singleton_method") {
    const name = genericName(node);
    return name === undefined ? undefined : make("method", name, genericSignature(node, sanitize));
  }
  if (kind === "delegate_declaration") {
    const name = genericName(node);
    return name === undefined ? undefined : make("type", name, genericSignature(node, sanitize));
  }

  const directKind = DIRECT_NAME_KINDS[kind];
  if (directKind !== undefined) {
    const name = genericName(node);
    return name === undefined || !validSymbolName(name) ? undefined : make(directKind, name);
  }
  return undefined;
}

/** The expected root kind per grammar; any other root means the parse cannot be trusted. */
const ROOT_KIND_BY_GRAMMAR: Readonly<Record<AstGrammarId, string>> = {
  TypeScript: "program",
  Tsx: "program",
  JavaScript: "program",
  python: "module",
  rust: "source_file",
  go: "source_file",
  java: "program",
  c: "translation_unit",
  cpp: "translation_unit",
  csharp: "compilation_unit",
  ruby: "program",
  lua: "chunk",
  bash: "program",
  json: "document",
  yaml: "stream",
};

const BUILTIN_GRAMMARS: ReadonlySet<AstGrammarId> = new Set(["TypeScript", "Tsx", "JavaScript"]);

/** Through a call, so an earlier check cannot narrow the signal for a later one (as in read.ts). */
function signalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * Why an extraction answered as it did: `ok` with the mapped symbols, `grammar-unavailable` when
 * the native backend or the language's optional grammar package could not be loaded/registered
 * (never said about the source), or `parser-failure` when a grammar was present but the tree
 * cannot be trusted for ranges. An explicit outline names the distinction; the footer omits either.
 */
export type ExtractSymbolsOutcome =
  | { readonly status: "ok"; readonly symbols: ReadOutlineSymbol[] }
  | { readonly status: "grammar-unavailable" | "parser-failure" };

/**
 * Every mapped declaration in one parse, in source order, with the refusal named. The optional
 * `backend` is the injection seam (tests): omitted loads the process backend, `null` is an
 * unavailable backend, and a backend whose grammar cannot be ensured or whose parse throws is
 * `grammar-unavailable` — a parse that returns a tree is then trusted or refused on the tree
 * alone (a non-root kind for the grammar, any `ERROR` node, `MISSING` recovery nodes and
 * zero-width empty leaves outside the builtin grammars are `parser-failure`). Signatures are
 * body-sanitized by default (the explicit outline's contract); `sanitizeSignatures: false`
 * reproduces the legacy raw signatures the automatic tail footer has always quoted, byte for
 * byte. The one empty
 * leaf a valid tree may legitimately carry is the root itself: an empty, whitespace-only or
 * comment-only file parses to an empty root leaf in the dynamic grammars (probed: python
 * `module* [0-0] ""`), which is an empty valid tree, not a missing recovery leaf.
 */
export async function extractSymbolsDetailed(
  language: AstGrammarId,
  source: string,
  backend?: AstGrepBackend | null,
  signal?: AbortSignal,
  options?: { readonly sanitizeSignatures?: boolean },
): Promise<ExtractSymbolsOutcome> {
  const sanitize = options?.sanitizeSignatures ?? true;
  const resolved = backend === undefined ? await loadDefaultAstGrepBackend() : backend;
  if (resolved === null) {
    return { status: "grammar-unavailable" };
  }
  if (signalAborted(signal)) {
    throw new Error("Operation aborted");
  }
  // Grammar resolution is the first await a cold process spends inside an outline, and the
  // backend/grammar load itself never consults the caller's signal: an abort raised while it
  // is in flight must cancel here (the host's `Operation aborted`), not be answered with a
  // listing for a call nobody is waiting on any more. Checked again after the parse returns.
  try {
    await ensureAstLanguage(resolved, language);
  } catch {
    return { status: "grammar-unavailable" };
  }
  if (signalAborted(signal)) {
    throw new Error("Operation aborted");
  }
  let root: AstNodeLike;
  try {
    root = resolved.parse(language, source).root() as unknown as AstNodeLike;
  } catch {
    return { status: "grammar-unavailable" };
  }
  if (signalAborted(signal)) {
    throw new Error("Operation aborted");
  }
  if (root.kind() !== ROOT_KIND_BY_GRAMMAR[language]) {
    return { status: "grammar-unavailable" };
  }
  const builtin = BUILTIN_GRAMMARS.has(language);
  const symbols: ReadOutlineSymbol[] = [];
  const stack: {
    readonly node: AstNodeLike;
    readonly parent: AstNodeLike | undefined;
    readonly ancestors: Ancestor | undefined;
  }[] = [{ node: root, parent: undefined, ancestors: undefined }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) {
      break;
    }
    const { node, parent, ancestors } = current;
    // Dynamic grammars can also recover with zero-width MISSING leaves (a `)` with empty text
    // and no ERROR node, probed in python); an empty leaf below the root is never a stated
    // range, so refuse. The root's own empty leaf (parent undefined) is the empty-file tree
    // probed above, not a recovery leaf, and is trusted as the valid empty listing.
    if (
      node.kind() === "ERROR" ||
      (!builtin && parent !== undefined && (node.kind() === "MISSING" || (node.isLeaf() && node.text() === "")))
    ) {
      return { status: "parser-failure" };
    }
    const symbol = builtin
      ? tsSymbolOf(node, parent, sanitize)
      : genericSymbolOf(node, parent, ancestors, language, sanitize);
    if (symbol !== undefined) {
      symbols.push(symbol);
    }
    const childAncestors: Ancestor = { kind: node.kind(), parent: ancestors };
    const children = node.children();
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child !== undefined) {
        stack.push({ node: child, parent: node, ancestors: childAncestors });
      }
    }
  }
  symbols.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  return { status: "ok", symbols };
}

/**
 * Every mapped declaration in one parse, in source order. `undefined` means no exact listing
 * exists — an unavailable grammar/backend or a parse that cannot be trusted for ranges — and
 * the footer caller omits the map rather than presenting recovered ranges as exact. Callers
 * that must name the refusal use {@link extractSymbolsDetailed}.
 */
export async function extractSymbols(
  language: AstGrammarId,
  source: string,
): Promise<ReadOutlineSymbol[] | undefined> {
  const outcome = await extractSymbolsDetailed(language, source);
  return outcome.status === "ok" ? outcome.symbols : undefined;
}

/* -------------------------------------------------------------------------- */
/* The footer                                                                   */
/* -------------------------------------------------------------------------- */

export interface ReadOutlineRequest {
  /** The path as the caller wrote it; only its extension decides the language here. */
  readonly path: string;
  /** The exact bytes the host streamed, captured by the tee. Never re-read from disk. */
  readonly bytes: Buffer;
  /** Whether that stream ran to its end. */
  readonly complete: boolean;
  /** Lines the host actually showed; the first omitted line is the next one. */
  readonly shownLines: number;
  /** The host's own next offset (`Use offset=<n> to continue`), stated in the footer. */
  readonly nextOffset: number;
}

function entryLine(symbol: ReadOutlineSymbol): string {
  const line = `- ${String(symbol.startLine)}-${String(symbol.endLine)} ${symbol.kind} ${symbol.name}${symbol.signature}`;
  return truncateChars(line, MAX_ENTRY_CHARS);
}

/**
 * The footer for a truncated read, or `undefined` when there is nothing exact to say: an incomplete
 * or over-cap capture, undecodable bytes, a failed parse, an unsupported extension, or no mapped
 * symbol in (or straddling) the omitted tail. Bounded to {@link READ_OUTLINE_MAX_SYMBOLS} entries
 * and {@link READ_OUTLINE_MAX_FOOTER_BYTES} bytes, with the omitted count stated when clipped.
 * Signatures here are the legacy raw declaration text, byte for byte as baselined — the
 * body-free sanitization is the explicit listing's contract only, not the footer's.
 */
export async function buildReadOutlineFooter(request: ReadOutlineRequest): Promise<string | undefined> {
  if (!request.complete || request.bytes.byteLength > READ_OUTLINE_MAX_CAPTURE_BYTES) {
    return undefined;
  }
  if (request.shownLines < 1 || request.nextOffset < 1) {
    return undefined;
  }
  const language = langForReadPath(request.path);
  if (language === undefined) {
    return undefined;
  }
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(request.bytes);
  } catch {
    return undefined;
  }
  const outcome = await extractSymbolsDetailed(language, source, undefined, undefined, {
    sanitizeSignatures: false,
  });
  if (outcome.status !== "ok") {
    return undefined;
  }
  const symbols = outcome.symbols;
  const firstOmittedLine = request.shownLines + 1;
  const relevant = symbols.filter((symbol) => symbol.endLine >= firstOmittedLine);
  if (relevant.length === 0) {
    return undefined;
  }
  const header = `${READ_OUTLINE_MARKER} symbols in the omitted tail of ${request.path}; next offset=${String(request.nextOffset)}]`;
  const clippedLine = (omitted: number): string =>
    `… and ${String(omitted)} more symbols omitted; next offset=${String(request.nextOffset)}`;
  const lines: string[] = [header];
  let shown = 0;
  for (const symbol of relevant) {
    if (shown >= READ_OUTLINE_MAX_SYMBOLS) {
      break;
    }
    const entry = entryLine(symbol);
    const omittedAfter = relevant.length - shown - 1;
    const reserve = omittedAfter > 0 ? Buffer.byteLength(clippedLine(omittedAfter), "utf8") + 1 : 0;
    const candidateBytes = Buffer.byteLength(lines.join("\n"), "utf8") + 1 + Buffer.byteLength(entry, "utf8");
    if (candidateBytes + reserve > READ_OUTLINE_MAX_FOOTER_BYTES) {
      break;
    }
    lines.push(entry);
    shown += 1;
  }
  if (shown === 0) {
    return undefined;
  }
  let omitted = relevant.length - shown;
  // The clipping line itself must fit: drop trailing entries until header, entries and it do.
  while (omitted > 0 && Buffer.byteLength([...lines, clippedLine(omitted)].join("\n"), "utf8") > READ_OUTLINE_MAX_FOOTER_BYTES) {
    lines.pop();
    shown -= 1;
    omitted += 1;
    if (shown === 0) {
      return undefined;
    }
  }
  if (omitted > 0) {
    lines.push(clippedLine(omitted));
  }
  const footer = lines.join("\n");
  return Buffer.byteLength(footer, "utf8") <= READ_OUTLINE_MAX_FOOTER_BYTES ? footer : undefined;
}

/* -------------------------------------------------------------------------- */
/* The explicit outline listing (`read({path, outline: true})`)                */
/* -------------------------------------------------------------------------- */

/** Symbols one explicit outline may list. */
export const READ_EXPLICIT_OUTLINE_MAX_SYMBOLS = 100;

/** UTF-8 bytes one explicit outline listing may occupy, header, entries and clipping line included. */
export const READ_EXPLICIT_OUTLINE_MAX_BYTES = 8192;

/**
 * The explicit listing formatted from already-extracted symbols: exact duplicates collapse (same
 * kind, name, signature and range stated once), then at most
 * {@link READ_EXPLICIT_OUTLINE_MAX_SYMBOLS} entries within {@link READ_EXPLICIT_OUTLINE_MAX_BYTES}
 * bytes, with the exact omitted count stated when clipped. No file body is ever part of an entry:
 * a line is a range, a kind, a name and a bounded signature only.
 */
export function formatExplicitReadOutline(
  path: string,
  symbols: readonly ReadOutlineSymbol[],
): { readonly text: string; readonly symbols: readonly ReadOutlineSymbol[]; readonly omitted: number } {
  const seen = new Set<string>();
  const unique: ReadOutlineSymbol[] = [];
  for (const symbol of symbols) {
    const key = JSON.stringify([symbol.kind, symbol.name, symbol.signature, symbol.startLine, symbol.endLine]);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(symbol);
    }
  }
  const header = `${READ_OUTLINE_MARKER} ${path}]`;
  if (unique.length === 0) {
    return { text: `${header}\n(no symbols)`, symbols: [], omitted: 0 };
  }
  const clippedLine = (omitted: number): string => `… and ${String(omitted)} more symbols omitted`;
  const lines: string[] = [header];
  let shown = 0;
  for (const symbol of unique) {
    if (shown >= READ_EXPLICIT_OUTLINE_MAX_SYMBOLS) {
      break;
    }
    const entry = entryLine(symbol);
    const omittedAfter = unique.length - shown - 1;
    const reserve = omittedAfter > 0 ? Buffer.byteLength(clippedLine(omittedAfter), "utf8") + 1 : 0;
    const candidateBytes = Buffer.byteLength(lines.join("\n"), "utf8") + 1 + Buffer.byteLength(entry, "utf8");
    if (candidateBytes + reserve > READ_EXPLICIT_OUTLINE_MAX_BYTES) {
      break;
    }
    lines.push(entry);
    shown += 1;
  }
  let omitted = unique.length - shown;
  while (omitted > 0 && Buffer.byteLength([...lines, clippedLine(omitted)].join("\n"), "utf8") > READ_EXPLICIT_OUTLINE_MAX_BYTES) {
    lines.pop();
    shown -= 1;
    omitted += 1;
    if (shown === 0) {
      break;
    }
  }
  if (omitted > 0) {
    lines.push(clippedLine(omitted));
  }
  return { text: lines.join("\n"), symbols: unique.slice(0, shown), omitted };
}

/** Why an explicit outline refused, named so the caller can say exactly which bound or state refused it. */
export type ExplicitReadOutlineResult =
  | { readonly status: "ok"; readonly text: string; readonly symbols: readonly ReadOutlineSymbol[]; readonly omitted: number }
  | { readonly status: "unsupported-language" | "incomplete" | "over-cap" | "invalid-utf8" | "parser-failure" | "grammar-unavailable" };

/**
 * The explicit outline for one captured byte buffer, or the named reason none exists: an incomplete
 * capture, bytes past {@link READ_OUTLINE_MAX_CAPTURE_BYTES}, an extension with no registered
 * grammar, a registered grammar whose optional backend/package is unavailable, bytes that are
 * not valid UTF-8, or a parse the extractor cannot trust. The caller owns
 * the single bounded capture; this function never touches disk.
 */
export async function buildExplicitReadOutline(
  request: {
    readonly path: string;
    readonly bytes: Buffer;
    readonly complete: boolean;
  },
  /** Injection seam (tests): the AST backend to extract with; omitted loads the process backend. */
  options?: { readonly backend?: AstGrepBackend | null; readonly signal?: AbortSignal },
): Promise<ExplicitReadOutlineResult> {
  if (options?.signal?.aborted === true) {
    throw new Error("Operation aborted");
  }
  if (!request.complete) {
    return { status: "incomplete" };
  }
  if (request.bytes.byteLength > READ_OUTLINE_MAX_CAPTURE_BYTES) {
    return { status: "over-cap" };
  }
  const language = langForReadPath(request.path);
  if (language === undefined) {
    return { status: "unsupported-language" };
  }
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(request.bytes);
  } catch {
    return { status: "invalid-utf8" };
  }
  const outcome = await extractSymbolsDetailed(language, source, options?.backend, options?.signal);
  if (outcome.status !== "ok") {
    return { status: outcome.status };
  }
  const symbols = outcome.symbols;
  const formatted = formatExplicitReadOutline(request.path, symbols);
  return { status: "ok", text: formatted.text, symbols: formatted.symbols, omitted: formatted.omitted };
}
