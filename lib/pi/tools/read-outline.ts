/**
 * Bounded structural continuation for a truncated plain `read` (T1, S1–S3).
 *
 * The host's own `read` streams a text file through `operations.createReadStream`, shows at most
 * 2000 lines or 50 KiB, and reports the cut in `details.truncation`. For a plain direct full-file
 * read of a supported TS/JS file this module tees those exact stream chunks into a capped capture
 * (see `read.ts`, which supplies the tee as the host definition's operations, so host output,
 * validation, errors, renderers, `details` and `structuredContent` stay native). Only when the host
 * actually truncated, the capture is complete and within cap, the bytes are valid UTF-8, and the
 * parser succeeds does this module parse the captured bytes — never a re-read of disk, which could
 * differ from what the host streamed — and format a compact model-text-only footer naming the
 * symbols in the omitted tail. Any doubt omits the map and the caller returns the host result
 * unchanged; absence is never presented as empty coverage.
 *
 * `@ast-grep/napi` is an optionalDependency, loaded lazily here: a missing native backend omits the
 * map instead of breaking the plain read.
 */

import { open as fsOpen } from "node:fs/promises";
import { extname } from "node:path";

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

export type ReadOutlineLanguage = "TypeScript" | "Tsx" | "JavaScript";

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, ReadOutlineLanguage>> = {
  ".ts": "TypeScript",
  ".mts": "TypeScript",
  ".cts": "TypeScript",
  ".tsx": "Tsx",
  ".jsx": "Tsx",
  ".js": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
};

/** The ast-grep language for a path's extension, or `undefined` when this module does not cover it. */
export function langForReadPath(path: string): ReadOutlineLanguage | undefined {
  return LANGUAGE_BY_EXTENSION[extname(path).toLowerCase()];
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
}

export function createReadCapture(): ReadCapture {
  return { chunks: [], bytes: 0, complete: false, overCap: false };
}

function captureChunk(capture: ReadCapture, chunk: Uint8Array): void {
  if (capture.overCap) {
    return;
  }
  if (capture.bytes + chunk.byteLength > READ_OUTLINE_MAX_CAPTURE_BYTES) {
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
  readonly kind: "function" | "class" | "interface" | "type" | "enum" | "method";
  readonly name: string;
  /** Parameter/return suffix for functions and methods (`(a: string): void`); `""` otherwise. */
  readonly signature: string;
  /** 1-based first line of the declaration, exactly as the parser reports it. */
  readonly startLine: number;
  /** 1-based last line of the declaration. */
  readonly endLine: number;
}

/** The slice of an ast-grep node this module reads, so the parser stays behind the dynamic import. */
interface AstNodeLike {
  kind(): string;
  text(): string;
  range(): {
    start: { line: number; column: number; index: number };
    end: { line: number; column: number; index: number };
  };
  children(): readonly AstNodeLike[];
  field(name: string): AstNodeLike | undefined;
}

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

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function truncateChars(text: string, maxChars: number): string {
  const chars = [...text];
  return chars.length <= maxChars ? text : `${chars.slice(0, maxChars - 1).join("")}…`;
}

/** The declarator name or declaration name, when it is a plain name the map may state exactly. */
function declaredName(node: AstNodeLike): string | undefined {
  const name = collapseWhitespace(node.field("name")?.text() ?? "");
  return SIMPLE_NAME.test(name) ? name : undefined;
}

/** `(params): Return` for a function or method node (or the function value a declarator holds). */
function functionSignature(node: AstNodeLike): string {
  const parameters = collapseWhitespace(node.field("parameters")?.text() ?? "");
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

/** The 1-based line range of a node, unwrapping a position at the very start of the next line. */
function lineRange(node: AstNodeLike): { readonly startLine: number; readonly endLine: number } {
  const range = node.range();
  let endLine = range.end.line + 1;
  if (range.end.column === 0 && range.end.index > range.start.index) {
    endLine -= 1;
  }
  return { startLine: range.start.line + 1, endLine: Math.max(range.start.line + 1, endLine) };
}

/**
 * The symbol `node` declares, or `undefined` when its kind is not one this module maps. Ranges use
 * the enclosing `export`/`declare` statement when there is one, so a declaration that starts on the
 * `export` line is reported from that line, not from the keyword after it.
 */
function symbolOf(node: AstNodeLike, parent: AstNodeLike | undefined): ReadOutlineSymbol | undefined {
  const rangeNode =
    parent !== undefined && (parent.kind() === "export_statement" || parent.kind() === "ambient_declaration")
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
      directKind === "function" || directKind === "method" ? functionSignature(node) : "";
    return { kind: directKind, name, signature, startLine, endLine };
  }

  if (node.kind() === "variable_declarator") {
    const value = node.field("value");
    if (value === undefined || !DECLARATOR_VALUE_KINDS.has(value.kind())) {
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
    return { kind: "function", name, signature: functionSignature(value), startLine, endLine };
  }
  return undefined;
}

/**
 * Every mapped declaration in one parse, in source order. `undefined` means the parse cannot be
 * trusted for ranges — a native import failure, a thrown parse, a non-program root, or any `ERROR`
 * node — and the caller omits the map rather than presenting recovered ranges as exact.
 */
async function extractSymbols(
  language: ReadOutlineLanguage,
  source: string,
): Promise<ReadOutlineSymbol[] | undefined> {
  let astGrep: {
    Lang: Record<string, string>;
    parseAsync: (lang: string, src: string) => Promise<{ root(): AstNodeLike }>;
  };
  try {
    astGrep = (await import("@ast-grep/napi")) as never;
  } catch {
    return undefined;
  }
  let root: AstNodeLike;
  try {
    root = (await astGrep.parseAsync(astGrep.Lang[language] ?? language, source)).root();
  } catch {
    return undefined;
  }
  if (root.kind() !== "program") {
    return undefined;
  }
  const symbols: ReadOutlineSymbol[] = [];
  const stack: { readonly node: AstNodeLike; readonly parent: AstNodeLike | undefined }[] = [
    { node: root, parent: undefined },
  ];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) {
      break;
    }
    const { node, parent } = current;
    if (node.kind() === "ERROR") {
      return undefined;
    }
    const symbol = symbolOf(node, parent);
    if (symbol !== undefined) {
      symbols.push(symbol);
    }
    const children = node.children();
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child !== undefined) {
        stack.push({ node: child, parent: node });
      }
    }
  }
  symbols.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  return symbols;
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
  const symbols = await extractSymbols(language, source);
  if (symbols === undefined) {
    return undefined;
  }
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
