/**
 * The syntax-aware matching backend of the `rewrite` tool (T3, S2-S3): a lazy, optional
 * `@ast-grep/napi` adapter isolated so the literal form never depends on it. This module owns
 * only AST concerns: which extensions have a grammar, loading the native backend on first AST
 * use, validating a pattern/replacement pair before any file is scanned, finding matches in
 * one already-read LF-normalized source string, and rendering a replacement template from a
 * match's captures. File opening, confinement, budgets and writes stay with the bounded
 * reader (`rewrite-file.ts`); this module never touches the filesystem and never invokes
 * ast-grep's own file traversal (`findInFiles`/`parseFiles`).
 *
 * Capture references follow the ast-grep meta-variable shapes this slice renders explicitly:
 * `$NAME` and `$$NAME` bind one node, `$$$NAME` binds a node sequence, with
 * `NAME = [A-Z][A-Z0-9_]*`. References are leaves of the parsed pattern/template, comments
 * excluded. ast-grep also binds a metavariable that is the *entire* content of a string or
 * template fragment (`"$A"`, `` `$A` ``): the capture value/rendering is the fragment's inner
 * text, so a reference inside a string renders in place there too. Partial fragments
 * (`"hello $A"`) and non-capture dollar text (`"$5"`, `"$x"`, a lone `"$"`) stay literal,
 * exactly as ast-grep matches them. Malformed `$$`/underscore-led references outside
 * fragments, and kind conflicts (one name bound both ways), are refused explicitly rather
 * than rendered ambiguously.
 *
 * Matching is streamed one match at a time under the preview output bound: rendered lengths
 * and line-feed counts are computed arithmetically from capture ranges (a replacement string
 * is built only when its span is retained, or when its length equals the matched span's —
 * the only case where it could be a no-op). Rendered spans are retained only while their
 * total stays within the output bound, plus a bounded prefix the anchored preview sample
 * can reach; an over-bound target retains shapes (numbers), never every rendered string.
 *
 * Rendering is manual because the pinned backend's `getTransformed` returns null for these
 * templates (parent probe, L33): a single capture renders its node's source slice, and a
 * multi capture renders the source slice from its first node's start to its last node's end,
 * which preserves the separators between nodes (commas and whitespace) exactly as written.
 */

import { createHash } from "node:crypto";

import {
  REWRITE_PREVIEW_MAX_OUTPUT_CHARS_PER_FILE,
  REWRITE_PREVIEW_MAX_PREVIEW_CHARS,
  type RewriteSpanShape,
} from "./rewrite-sample.ts";

/** Grammars of the first syntax slice: the exact extension allowlist of the AST form. */
export type AstGrammarId = "TypeScript" | "Tsx" | "JavaScript";

/** Extension (lowercase, with dot) to grammar. Every other extension is unsupported-language. */
export const AST_GRAMMAR_BY_EXTENSION: Readonly<Record<string, AstGrammarId>> = Object.freeze({
  ".ts": "TypeScript",
  ".mts": "TypeScript",
  ".cts": "TypeScript",
  ".tsx": "Tsx",
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
});

/** Every grammar of the first slice, in validation order for mixed scopes. */
export const ALL_AST_GRAMMARS: readonly AstGrammarId[] = Object.freeze(["TypeScript", "Tsx", "JavaScript"]);

/** The grammar for one repo-relative path, or `undefined` when the extension is not allowlisted. */
export function astGrammarForPath(path: string): AstGrammarId | undefined {
  const basename = path.slice(path.lastIndexOf("/") + 1);
  const dot = basename.lastIndexOf(".");
  if (dot <= 0) return undefined;
  return AST_GRAMMAR_BY_EXTENSION[basename.slice(dot).toLowerCase()];
}

/** The slice of an ast-grep node this module uses. Ranges are JS UTF-16 indices into the parsed source. */
export interface AstNodeLike {
  kind(): string;
  text(): string;
  range(): { readonly start: { readonly index: number }; readonly end: { readonly index: number } };
  children(): readonly AstNodeLike[];
  namedChildren(): readonly AstNodeLike[];
  isLeaf(): boolean;
  getMatch(name: string): AstNodeLike | null;
  getMultipleMatches(name: string): readonly AstNodeLike[];
  findAll(matcher: unknown): readonly AstNodeLike[];
}

/** The slice of an ast-grep root this module uses. */
export interface AstRootLike {
  root(): AstNodeLike;
}

/** The slice of `@ast-grep/napi` this module uses: in-memory parse and pattern compilation only. */
export interface AstGrepBackend {
  parse(grammar: AstGrammarId, source: string): AstRootLike;
  pattern(grammar: AstGrammarId, source: string): unknown;
}

/** Loads the backend for one AST operation, or resolves `null` when it is unavailable. */
export type AstBackendLoader = () => Promise<AstGrepBackend | null>;

export const REWRITE_AST_BACKEND_UNAVAILABLE_MESSAGE =
  "rewrite: syntax-aware matching is unavailable (unsupported-backend): the optional " +
  "@ast-grep/napi backend could not be loaded, so the AST form refuses rather than falling " +
  "back to literal matching; literal rewrite is unaffected and nothing was scanned.";

/**
 * Loads `@ast-grep/napi` lazily on first AST use and caches the outcome for the process: a
 * missing or broken native binding resolves `null` (the AST form then refuses by name) and
 * never affects literal rewrite or tool registration, which never call this.
 */
let defaultBackendPromise: Promise<AstGrepBackend | null> | undefined;

export function loadDefaultAstGrepBackend(): Promise<AstGrepBackend | null> {
  defaultBackendPromise ??= (async (): Promise<AstGrepBackend | null> => {
    try {
      const mod = (await import("@ast-grep/napi")) as unknown as {
        readonly parse?: unknown;
        readonly pattern?: unknown;
      };
      if (typeof mod.parse !== "function" || typeof mod.pattern !== "function") return null;
      return {
        parse: (grammar, source) => (mod.parse as (lang: AstGrammarId, src: string) => AstRootLike)(grammar, source),
        pattern: (grammar, source) =>
          (mod.pattern as (lang: AstGrammarId, src: string) => unknown)(grammar, source),
      };
    } catch {
      return null;
    }
  })();
  return defaultBackendPromise;
}

export type AstCaptureKind = "single" | "multi";

/** One capture reference found at a leaf of a parsed pattern or replacement template. */
export interface AstCaptureRef {
  readonly name: string;
  readonly kind: AstCaptureKind;
  readonly start: number;
  readonly end: number;
}

/** One replacement to splice into LF-normalized coordinates. */
export interface AstSpanMatch {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

const MULTI_CAPTURE = /^\$\$\$([A-Z][A-Z0-9_]*)$/;
const SINGLE_CAPTURE = /^\$(?:\$)?([A-Z][A-Z0-9_]*)$/;

/**
 * Classifies one leaf's text as a capture reference, literal text, or a malformed reference
 * this slice refuses explicitly. A lone `$` and lowercase-led `$abc` are ordinary JS
 * identifiers (ast-grep treats them as literals too), so they render as written. Inside a
 * string/template fragment only an exact whole-fragment reference counts (`"$A"`); every
 * other fragment text — partial references, `$5`, `$x`, a lone `$` — is literal and never
 * throws, mirroring ast-grep's fragment matching.
 */
function classifyCaptureText(
  text: string,
  inFragment: boolean,
): { readonly name: string; readonly kind: AstCaptureKind } | undefined {
  if (!text.startsWith("$")) return undefined;
  const multi = MULTI_CAPTURE.exec(text);
  if (multi !== null) return { name: multi[1] as string, kind: "multi" };
  const single = SINGLE_CAPTURE.exec(text);
  if (single !== null) return { name: single[1] as string, kind: "single" };
  if (inFragment) return undefined;
  if (text.startsWith("$$") || /^\$_/.test(text)) {
    throw new Error(
      `rewrite: capture reference "${text}" is malformed or names an unsupported capture ` +
        '(names must match [A-Z][A-Z0-9_]* as $NAME, $$NAME or $$$NAME); nothing was scanned.',
    );
  }
  return undefined;
}

/**
 * Collects capture references from a parsed pattern/template tree in document order. Only
 * leaf nodes count, and comments never do. A leaf that is a string/template fragment counts
 * only when its entire text is a capture reference (`"$A"`/`$A` as an identifier render and
 * bind alike); partial or non-capture fragments remain literal text.
 */
export function collectAstCaptureRefs(root: AstNodeLike): AstCaptureRef[] {
  const refs: AstCaptureRef[] = [];
  const walk = (node: AstNodeLike): void => {
    if (node.isLeaf()) {
      const kind = node.kind();
      if (kind === "comment") return;
      const text = node.text();
      const classified = classifyCaptureText(text, kind.endsWith("_fragment"));
      if (classified !== undefined) {
        refs.push({
          name: classified.name,
          kind: classified.kind,
          start: node.range().start.index,
          end: node.range().end.index,
        });
      }
      return;
    }
    for (const child of node.children()) walk(child);
  };
  walk(root);
  refs.sort((left, right) => left.start - right.start || left.end - right.end);
  return refs;
}

function errorNodesOf(root: AstNodeLike): readonly AstNodeLike[] {
  return root.findAll({ rule: { kind: "ERROR" } });
}

function parseOrRefuse(
  backend: AstGrepBackend,
  grammar: AstGrammarId,
  source: string,
  what: "pattern" | "replacement" | "source",
): AstNodeLike {
  try {
    return backend.parse(grammar, source).root();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `rewrite: could not parse the ${what} with grammar "${grammar}" (unsupported-grammar/backend): ${detail}; nothing was scanned.`,
    );
  }
}

/** The code nodes of a parsed pattern: named children that are not comments. */
function patternCodeNodes(root: AstNodeLike): readonly AstNodeLike[] {
  return root.namedChildren().filter((node) => node.kind() !== "comment");
}

function checkPatternTree(root: AstNodeLike, grammar: AstGrammarId): void {
  if (errorNodesOf(root).length > 0) {
    throw new Error(
      `rewrite: pattern is malformed for grammar "${grammar}" (parse ERROR node(s) in the pattern source); ` +
        "a malformed non-empty pattern can otherwise match nothing silently — nothing was scanned.",
    );
  }
  const codeNodes = patternCodeNodes(root);
  if (codeNodes.length === 0) {
    throw new Error(
      "rewrite: pattern contains no code node (it is empty or comment-only); nothing was scanned.",
    );
  }
  if (codeNodes.length > 1) {
    throw new Error(
      "rewrite: pattern spans multiple AST nodes/statements; syntax-aware rewrite matches exactly one " +
        "pattern node, so a multi-statement pattern is refused instead of guessing a span; nothing was scanned.",
    );
  }
}

function compileOrRefuse(backend: AstGrepBackend, grammar: AstGrammarId, pattern: string): unknown {
  try {
    return backend.pattern(grammar, pattern);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `rewrite: pattern is unsupported-grammar for grammar "${grammar}": ${detail}; nothing was scanned.`,
    );
  }
}

/**
 * Validates one LF-normalized pattern/replacement pair under one grammar: the pattern parses
 * with exactly one code node and compiles, its captures are unambiguous, and every
 * replacement reference is bound by the pattern with the same kind (single vs multi).
 */
function validateAstPatternForGrammar(
  backend: AstGrepBackend,
  grammar: AstGrammarId,
  pattern: string,
  replacement: string,
): ReadonlyMap<string, AstCaptureKind> {
  const patternRoot = parseOrRefuse(backend, grammar, pattern, "pattern");
  checkPatternTree(patternRoot, grammar);
  compileOrRefuse(backend, grammar, pattern);

  const captures = new Map<string, AstCaptureKind>();
  for (const ref of collectAstCaptureRefs(patternRoot)) {
    const existing = captures.get(ref.name);
    if (existing !== undefined && existing !== ref.kind) {
      throw new Error(
        `rewrite: capture $${ref.name} is ambiguous in the pattern (bound as both single-node and ` +
          "multi-node); nothing was scanned.",
      );
    }
    captures.set(ref.name, ref.kind);
  }

  if (replacement !== "") {
    const replacementRoot = parseOrRefuse(backend, grammar, replacement, "replacement");
    if (errorNodesOf(replacementRoot).length > 0) {
      throw new Error(
        `rewrite: replacement is malformed for grammar "${grammar}" (parse ERROR node(s) ` +
          "in the replacement template); nothing was scanned.",
      );
    }
    for (const ref of collectAstCaptureRefs(replacementRoot)) {
      const bound = captures.get(ref.name);
      const spelling = ref.kind === "multi" ? `$$$${ref.name}` : `$${ref.name}`;
      if (bound === undefined) {
        throw new Error(
          `rewrite: replacement references ${spelling}, which the pattern does not bind (unbound capture); ` +
            "nothing was scanned.",
        );
      }
      if (bound !== ref.kind) {
        throw new Error(
          `rewrite: replacement references ${spelling} as a ${ref.kind}-node capture, but the pattern binds ` +
            `$${ref.name} as a ${bound}-node capture — the kinds do not match (unbound for this use); nothing was scanned.`,
        );
      }
    }
  }
  return captures;
}

/**
 * Validates a pair against the actual target grammar(s) before any file is scanned. A
 * single-file scope (or a frozen plan's target set) names exact grammars and each must
 * validate; a directory/mixed scope passes the supported grammars and the pair must validate
 * under at least one of them — so a TypeScript angle-bracket pattern is accepted for `.ts`
 * targets and a JSX pattern for `.tsx` targets, while a pair valid under no supported
 * grammar (malformed, unbound, or ambiguous captures) still refuses with the first grammar's
 * reason. Per-file compilation/rendering in the file's own grammar stays authoritative.
 */
export function validateAstPattern(
  backend: AstGrepBackend,
  pattern: string,
  replacement: string,
  grammars: readonly AstGrammarId[] = ALL_AST_GRAMMARS,
): ReadonlyMap<string, AstCaptureKind> {
  const failures: Error[] = [];
  for (const grammar of grammars) {
    try {
      return validateAstPatternForGrammar(backend, grammar, pattern, replacement);
    } catch (error) {
      failures.push(error instanceof Error ? error : new Error(String(error)));
    }
  }
  if (grammars.length === 1) throw failures[0] ?? new Error("rewrite: pattern validation failed; nothing was scanned.");
  throw new Error(
    `rewrite: pattern/replacement pair does not validate under any supported grammar (${grammars.join(", ")}): ` +
      `${failures[0]?.message ?? "validation failed"}; nothing was scanned.`,
  );
}

/**
 * Compiles the pattern for one file grammar, refusing (never silently matching nothing) when
 * the pattern is malformed or unsupported under that grammar — for example a JSX pattern
 * against `.ts` files.
 */
export function compileAstPatternForGrammar(
  backend: AstGrepBackend,
  grammar: AstGrammarId,
  pattern: string,
): unknown {
  const root = parseOrRefuse(backend, grammar, pattern, "pattern");
  checkPatternTree(root, grammar);
  return compileOrRefuse(backend, grammar, pattern);
}

/**
 * The replacement template's capture references under one grammar. An empty replacement
 * (deletion of the matched node) has none and is allowed.
 */
export function replacementRefsForGrammar(
  backend: AstGrepBackend,
  grammar: AstGrammarId,
  replacement: string,
): readonly AstCaptureRef[] {
  if (replacement === "") return [];
  const root = parseOrRefuse(backend, grammar, replacement, "replacement");
  if (errorNodesOf(root).length > 0) {
    throw new Error(
      `rewrite: replacement is malformed for grammar "${grammar}" (parse ERROR node(s) in the ` +
        "replacement template); nothing was scanned.",
    );
  }
  return collectAstCaptureRefs(root);
}

/** Renders one template against one match's captures, splicing capture source slices in place. */
function renderReplacement(
  match: AstNodeLike,
  normalizedSource: string,
  replacement: string,
  refs: readonly AstCaptureRef[],
  pathLabel: string,
): string {
  let rendered = "";
  let position = 0;
  for (const ref of refs) {
    rendered += replacement.slice(position, ref.start);
    if (ref.kind === "single") {
      const capture = match.getMatch(ref.name);
      if (capture === null) {
        throw new Error(
          `rewrite: replacement capture $${ref.name} was not bound by a match in "${pathLabel}"; refusing rather than guessing.`,
        );
      }
      const range = capture.range();
      rendered += normalizedSource.slice(range.start.index, range.end.index);
    } else {
      const captures = match.getMultipleMatches(ref.name);
      if (captures.length > 0) {
        const first = captures[0] as AstNodeLike;
        const last = captures[captures.length - 1] as AstNodeLike;
        rendered += normalizedSource.slice(first.range().start.index, last.range().end.index);
      }
    }
    position = ref.end;
  }
  rendered += replacement.slice(position);
  return rendered;
}

/**
 * Renders only the first `maxChars` characters of a replacement, streaming template segments
 * and capture slices under the cap — neither the full template render nor any single capture
 * slice is materialized beyond it. This is the sole rendering the bounded preview sample
 * needs: the sample builder only ever consumes a prefix of each replacement, and line-ending
 * adaptation downstream (LF → CRLF/CR) never pulls characters from beyond a rendered prefix
 * of the same length into the window. Missing-capture refusal matches `renderReplacement`.
 */
function renderReplacementPrefix(
  match: AstNodeLike,
  normalizedSource: string,
  replacement: string,
  refs: readonly AstCaptureRef[],
  pathLabel: string,
  maxChars: number,
): string {
  let rendered = "";
  let position = 0;
  const appendSlice = (text: string, start: number, end: number): void => {
    const remaining = maxChars - rendered.length;
    if (remaining <= 0) return;
    rendered += text.slice(start, Math.min(end, start + remaining));
  };
  for (const ref of refs) {
    appendSlice(replacement, position, ref.start);
    if (rendered.length >= maxChars) break;
    if (ref.kind === "single") {
      const capture = match.getMatch(ref.name);
      if (capture === null) {
        throw new Error(
          `rewrite: replacement capture $${ref.name} was not bound by a match in "${pathLabel}"; refusing rather than guessing.`,
        );
      }
      const range = capture.range();
      appendSlice(normalizedSource, range.start.index, range.end.index);
    } else {
      const captures = match.getMultipleMatches(ref.name);
      if (captures.length > 0) {
        const first = captures[0] as AstNodeLike;
        const last = captures[captures.length - 1] as AstNodeLike;
        appendSlice(normalizedSource, first.range().start.index, last.range().end.index);
      }
    }
    position = ref.end;
  }
  if (rendered.length < maxChars) appendSlice(replacement, position, replacement.length);
  return rendered;
}

export interface AstSpanFindInput {
  readonly backend: AstGrepBackend;
  readonly grammar: AstGrammarId;
  readonly patternConfig: unknown;
  readonly replacement: string;
  readonly replacementRefs: readonly AstCaptureRef[];
  /** LF-normalized source the ranges index into. */
  readonly normalizedSource: string;
  /** Repo-relative path for refusal messages; never an absolute path. */
  readonly pathLabel: string;
}

/**
 * The result of streaming one source's matches. `planSpans` retains every rendered span only
 * while their total stays within the output bound — `undefined` once over it (the target
 * then has no issuable plan, and no rendered text is retained beyond that point).
 * `sampleSpans` retains the bounded prefix of kept spans the anchored preview sample can
 * reach, each replacement cut to a preview-budget prefix rendered under the cap (never a
 * full huge render). `spanShapes` carries every occurrence arithmetically (positions + rendered
 * length/line-feed count) so exact transformed-length and bound figures survive dropping
 * the rendered strings. Memory stays bounded by the output bound plus one rendered span.
 */
export interface AstScanResult {
  readonly planSpans: readonly AstSpanMatch[] | undefined;
  readonly sampleSpans: readonly AstSpanMatch[];
  readonly spanShapes: readonly RewriteSpanShape[];
  readonly occurrences: number;
  readonly skippedNestedMatches: number;
}

/** Line feeds in `source[start..end)` without slicing it. */
function countLfInRange(source: string, start: number, end: number): number {
  let count = 0;
  for (let at = source.indexOf("\n", start); at !== -1 && at < end; at = source.indexOf("\n", at + 1)) count += 1;
  return count;
}

/**
 * One match's rendered length and line-feed count, computed from capture ranges alone — no
 * rendered string is built. (Template literal segments are constant across matches; capture
 * references contain no line feeds.)
 */
function renderedMetrics(
  match: AstNodeLike,
  normalizedSource: string,
  templateLiteralLength: number,
  templateLfCount: number,
  refs: readonly AstCaptureRef[],
  pathLabel: string,
): { readonly length: number; readonly lfCount: number } {
  let length = templateLiteralLength;
  let lfCount = templateLfCount;
  for (const ref of refs) {
    if (ref.kind === "single") {
      const capture = match.getMatch(ref.name);
      if (capture === null) {
        throw new Error(
          `rewrite: replacement capture $${ref.name} was not bound by a match in "${pathLabel}"; refusing rather than guessing.`,
        );
      }
      const range = capture.range();
      length += range.end.index - range.start.index;
      lfCount += countLfInRange(normalizedSource, range.start.index, range.end.index);
    } else {
      const captures = match.getMultipleMatches(ref.name);
      if (captures.length > 0) {
        const firstStart = (captures[0] as AstNodeLike).range().start.index;
        const lastEnd = (captures[captures.length - 1] as AstNodeLike).range().end.index;
        length += lastEnd - firstStart;
        lfCount += countLfInRange(normalizedSource, firstStart, lastEnd);
      }
    }
  }
  return { length, lfCount };
}

/**
 * Streams the kept spans of one parsed source one match at a time: matches sorted
 * outermost-first, nested or overlapping matches skipped (and counted), and matches whose
 * rendered replacement equals the matched text claimed but not counted as occurrences (a
 * coincidental no-op span; detected by building the string only when the arithmetic lengths
 * are equal, the sole case where equality is possible). Throws a refusal when the source
 * itself has a parse ERROR node: matching a broken tree could place a replacement wrongly,
 * so the caller refuses the whole preview/apply.
 */
export function findAstSpans(input: AstSpanFindInput): AstScanResult {
  const { backend, grammar, patternConfig, replacement, replacementRefs, normalizedSource, pathLabel } = input;
  const root = parseOrRefuse(backend, grammar, normalizedSource, "source");
  if (errorNodesOf(root).length > 0) {
    throw new Error(
      `rewrite: source file "${pathLabel}" has a parse error (ERROR node(s)) under grammar "${grammar}"; ` +
        "refusing rather than matching a broken tree.",
    );
  }
  let matches: readonly AstNodeLike[];
  try {
    matches = root.findAll(patternConfig);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `rewrite: pattern matching failed for grammar "${grammar}" (unsupported-grammar/backend): ${detail}; nothing was scanned.`,
    );
  }
  const located = matches
    .map((node) => ({ node, start: node.range().start.index, end: node.range().end.index }))
    .sort((left, right) => left.start - right.start || right.end - left.end);
  for (const entry of located) {
    if (entry.start < 0 || entry.end < entry.start || entry.end > normalizedSource.length) {
      throw new Error(
        `rewrite: a match range in "${pathLabel}" falls outside the source under grammar "${grammar}"; refusing rather than splicing blindly.`,
      );
    }
  }

  const templateLiteralLength =
    replacement.length - replacementRefs.reduce((sum, ref) => sum + (ref.end - ref.start), 0);
  const templateLfCount = countLfInRange(replacement, 0, replacement.length);

  let planSpans: AstSpanMatch[] | undefined = [];
  let planRenderedChars = 0;
  const sampleSpans: AstSpanMatch[] = [];
  // Lower bound on transformed chars before the next kept span (normalized gaps never shrink
  // in original coordinates; adapted replacements are at least as long as rendered). A span
  // is sample-reachable only while this stays under the preview budget, so retention stops
  // there — the sample is provably full before any unretained span.
  let sampleLowerBound = 0;
  let previousOccurrenceEnd = -1;
  const spanShapes: RewriteSpanShape[] = [];
  let occurrences = 0;
  let skippedNestedMatches = 0;
  let claimedEnd = -1;
  for (const entry of located) {
    if (entry.start === entry.end || entry.start < claimedEnd) {
      skippedNestedMatches += 1;
      continue;
    }
    claimedEnd = entry.end;
    const metrics = renderedMetrics(
      entry.node,
      normalizedSource,
      templateLiteralLength,
      templateLfCount,
      replacementRefs,
      pathLabel,
    );
    // Built only when retained below, or now for the equal-length no-op comparison.
    let rendered: string | undefined;
    if (metrics.length === entry.end - entry.start) {
      rendered = renderReplacement(entry.node, normalizedSource, replacement, replacementRefs, pathLabel);
      if (rendered === normalizedSource.slice(entry.start, entry.end)) {
        // Coincidental no-op: the span stays claimed so nested matches remain skipped,
        // but it is not an occurrence.
        continue;
      }
    }
    occurrences += 1;
    spanShapes.push({ start: entry.start, end: entry.end, renderedLength: metrics.length, lfCount: metrics.lfCount });
    const gap = previousOccurrenceEnd < 0 ? 0 : entry.start - previousOccurrenceEnd;
    previousOccurrenceEnd = entry.end;
    if (planSpans !== undefined) {
      if (planRenderedChars + metrics.length <= REWRITE_PREVIEW_MAX_OUTPUT_CHARS_PER_FILE) {
        rendered ??= renderReplacement(entry.node, normalizedSource, replacement, replacementRefs, pathLabel);
        planSpans.push({ start: entry.start, end: entry.end, replacement: rendered });
        planRenderedChars += metrics.length;
      } else {
        // Over the output bound: drop every retained rendered string and build no more.
        planSpans = undefined;
      }
    }
    if (sampleLowerBound < REWRITE_PREVIEW_MAX_PREVIEW_CHARS) {
      // The sample consumes only a bounded prefix of each replacement, so render exactly
      // that prefix — streaming slices under the cap — instead of materializing a possibly
      // huge full replacement (one capture repeated by a long template) just to slice it
      // in the sample builder. An already-built string (equal-length comparison, or a
      // within-bound plan span) is likewise cut to the same prefix.
      const sampleReplacement =
        rendered !== undefined
          ? rendered.slice(0, REWRITE_PREVIEW_MAX_PREVIEW_CHARS)
          : renderReplacementPrefix(
              entry.node,
              normalizedSource,
              replacement,
              replacementRefs,
              pathLabel,
              REWRITE_PREVIEW_MAX_PREVIEW_CHARS,
            );
      sampleSpans.push({ start: entry.start, end: entry.end, replacement: sampleReplacement });
      sampleLowerBound += gap + metrics.length;
    }
  }
  return { planSpans, sampleSpans, spanShapes, occurrences, skippedNestedMatches };
}

/**
 * The deterministic signature of one target's kept spans (normalized start/end plus rendered
 * replacement per span), frozen into an AST plan so apply can prove it recomputed the exact
 * same match set from the same snapshot bytes.
 */
export function spanSignatureForSpans(spans: readonly AstSpanMatch[]): string {
  const payload = JSON.stringify(spans.map((span) => [span.start, span.end, span.replacement]));
  return createHash("sha256").update(payload).digest("hex");
}
