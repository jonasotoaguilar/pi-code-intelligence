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
  ALL_AST_GRAMMARS,
  DYNAMIC_AST_GRAMMARS,
  astLanguageSpecForGrammar,
  expandoCharForGrammar,
  isBuiltinAstGrammar,
  type AstGrammarId,
} from "./ast-languages.ts";
import {
  REWRITE_PREVIEW_MAX_OUTPUT_CHARS_PER_FILE,
  REWRITE_PREVIEW_MAX_PREVIEW_CHARS,
  type RewriteSpanShape,
} from "./rewrite-sample.ts";

/** The grammar registry, re-exported so existing imports from this module keep working. */
export {
  ALL_AST_GRAMMARS,
  AST_GRAMMAR_BY_EXTENSION,
  DYNAMIC_AST_GRAMMARS,
  astGrammarForPath,
  type AstGrammarId,
} from "./ast-languages.ts";

/** The slice of an ast-grep node this module uses. Ranges are JS UTF-16 indices into the parsed source. */
export interface AstNodeLike {
  kind(): string;
  text(): string;
  range(): { readonly start: { readonly index: number }; readonly end: { readonly index: number } };
  children(): readonly AstNodeLike[];
  namedChildren(): readonly AstNodeLike[];
  isLeaf(): boolean;
  /** Present on real `@ast-grep/napi` nodes; absent on minimal injected fakes. */
  isNamed?(): boolean;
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
  /**
   * Optional capability hook: resolves true when `grammar` can actually be parsed/matched by
   * this backend (builtin grammars always; dynamic grammars once their package is loaded and
   * registered). Backends without the hook (injected test seams) are trusted as before, and a
   * `false`/throw here becomes an explicit `unsupported-language` refusal via `ensureAstLanguage`.
   */
  ensureLanguage?(grammar: AstGrammarId): Promise<boolean>;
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
        readonly registerDynamicLanguage?: unknown;
      };
      if (typeof mod.parse !== "function" || typeof mod.pattern !== "function") return null;
      // `@ast-grep/napi` honours only the first `registerDynamicLanguage` call in a process: a
      // later call naming a NEW language silently leaves it unregistered (probed), while one
      // batched call registering every loadable dynamic grammar makes all of them usable. So
      // the first dynamic `ensureLanguage` loads every `@ast-grep/lang-*` package, registers
      // them in that single call, and caches the registered set; a package that fails to load
      // (or whose lazy `libraryPath` getter throws for want of a prebuild) is simply absent
      // from the set and refuses by name. Registration is cached process-wide with the backend.
      let dynamicBatch: Promise<ReadonlySet<string>> | undefined;
      const registerAllDynamic = (): Promise<ReadonlySet<string>> => {
        dynamicBatch ??= (async (): Promise<ReadonlySet<string>> => {
          if (typeof mod.registerDynamicLanguage !== "function") return new Set<string>();
          const registrations: Record<string, unknown> = {};
          for (const grammar of DYNAMIC_AST_GRAMMARS) {
            const packageName = astLanguageSpecForGrammar(grammar).packageName;
            if (packageName === undefined) continue;
            try {
              const langMod = (await import(packageName)) as { readonly default?: unknown };
              const registration = langMod.default ?? langMod;
              if (registration === null || typeof registration !== "object") continue;
              // Accessing `libraryPath` here is deliberate: the getter resolves (and may throw
              // for) the parser prebuild, so a broken package fails now, by name, not at parse.
              const libraryPath = (registration as { readonly libraryPath?: unknown }).libraryPath;
              if (typeof libraryPath !== "string" || libraryPath === "") continue;
              registrations[grammar] = registration;
            } catch {
              // This grammar stays unavailable; the batch registers the rest.
            }
          }
          if (Object.keys(registrations).length === 0) return new Set<string>();
          try {
            (mod.registerDynamicLanguage as (langs: Record<string, unknown>) => void)(registrations);
          } catch {
            return new Set<string>();
          }
          return new Set(Object.keys(registrations));
        })();
        return dynamicBatch;
      };
      return {
        parse: (grammar, source) => (mod.parse as (lang: AstGrammarId, src: string) => AstRootLike)(grammar, source),
        pattern: (grammar, source) =>
          (mod.pattern as (lang: AstGrammarId, src: string) => unknown)(grammar, source),
        ensureLanguage: async (grammar) =>
          isBuiltinAstGrammar(grammar) ? true : (await registerAllDynamic()).has(grammar),
      };
    } catch {
      return null;
    }
  })();
  return defaultBackendPromise;
}

/**
 * Refuses (by name, `unsupported-language`) when the backend reports `grammar` unavailable.
 * A backend without the `ensureLanguage` hook is trusted as before — injected fakes keep their
 * existing parse/pattern refusal behaviour. Awaiting this is the async gate preview/apply run
 * before the synchronous validate/compile/match functions for any grammar they touch.
 */
export async function ensureAstLanguage(backend: AstGrepBackend, grammar: AstGrammarId): Promise<void> {
  if (backend.ensureLanguage === undefined) return;
  let available = false;
  try {
    available = await backend.ensureLanguage(grammar);
  } catch {
    available = false;
  }
  if (!available) {
    throw new Error(
      `rewrite: grammar "${grammar}" is unsupported-language (unsupported-backend): its optional grammar ` +
        `package could not be loaded or registered, so the AST form refuses rather than falling back to ` +
        "literal matching or silently matching nothing; nothing was scanned.",
    );
  }
}

/** The subset of `grammars` the backend reports available (all of them when it has no capability hook). */
export async function availableAstGrammars(
  backend: AstGrepBackend,
  grammars: readonly AstGrammarId[],
): Promise<AstGrammarId[]> {
  if (backend.ensureLanguage === undefined) return [...grammars];
  const available: AstGrammarId[] = [];
  for (const grammar of grammars) {
    try {
      if (await backend.ensureLanguage(grammar)) available.push(grammar);
    } catch {
      // Unavailable: excluded from validation candidates, refused by name if a file needs it.
    }
  }
  return available;
}

/** One genuine `$NAME`/`$$NAME`/`$$$NAME` token found in a pattern/template source. */
interface MetaToken {
  readonly start: number;
  /** End index one past the name (the token may legitimately be followed by punctuation). */
  readonly end: number;
  readonly run: number;
  readonly name: string;
  readonly kind: AstCaptureKind;
}

/**
 * Genuine capture tokens in `source`: a `$`-run of 1-3 followed by `[A-Z][A-Z0-9_]*`, not
 * preceded by an identifier character (so `a$B` stays one identifier) and not followed by a
 * lowercase letter (so `$Abc` stays an identifier, matching leaf classification). Literal
 * `$` text — `$5`, `$home`, `$stdout`, a lone `$`, `$$` inside a string — never matches
 * `[A-Z]`-led names at all, and tokens starting inside an excluded range (string content or
 * comments, by parser position — see `prepareAstSource`) are skipped.
 */
function scanMetaTokens(
  source: string,
  excluded: readonly (readonly [number, number])[],
): MetaToken[] {
  const tokens: MetaToken[] = [];
  const pattern = /(?<![A-Za-z0-9_$µ_])(\$+)([A-Z][A-Z0-9_]*)(?![a-z])/g;
  for (const match of source.matchAll(pattern)) {
    const run = (match[1] as string).length;
    if (run > 3) continue;
    const start = match.index;
    if (excluded.some(([from, to]) => start >= from && start < to)) continue;
    tokens.push({
      start,
      end: start + run + (match[2] as string).length,
      run,
      name: match[2] as string,
      kind: run === 3 ? "multi" : "single",
    });
  }
  return tokens;
}

/** Rewrites each token's `$`-run 1:1 to the expando character (offsets preserved). */
function applyTokenRewrite(source: string, expando: string, tokens: readonly MetaToken[]): string {
  if (tokens.length === 0) return source;
  let out = "";
  let position = 0;
  for (const token of tokens) {
    out += source.slice(position, token.start) + expando.repeat(token.run);
    position = token.start + token.run;
  }
  return out + source.slice(position);
}

/**
 * The pattern/template source to parse and compile for one grammar: genuine `$NAME` capture
 * tokens (see `scanMetaTokens`) rewritten 1:1 to the grammar's expando character when that
 * character is not `$` (lengths and therefore every capture offset are preserved). Identity
 * for `$` grammars, so JS/TS behaviour is unchanged. This standalone form has no parser
 * positions, so it cannot exclude string/comment interiors; the internal paths use
 * `prepareAstSource`, which does.
 */
export function astSourceForGrammar(grammar: AstGrammarId, source: string): string {
  const expando = expandoCharForGrammar(grammar);
  if (expando === "$") return source;
  return applyTokenRewrite(source, expando, scanMetaTokens(source, []));
}

/**
 * One literal string-content guard: a pattern string fragment containing literal `$NAME`
 * text (e.g. python `"cost $HOME"`) is compiled as a whole-fragment capture `capture`, and
 * a match is kept only when that capture's text equals `expected` exactly. ast-grep treats
 * `$NAME` inside a partial string fragment as a (broken) meta reference in the dynamic
 * grammars — probed: python `print("cost $HOME")` matches nothing even against itself —
 * while `$5`/`$home` partial fragments already match literally and need no guard.
 */
export interface AstLiteralGuard {
  readonly capture: string;
  readonly expected: string;
}

/** A prepared pattern/template source plus the start offsets of its rewritten capture tokens. */
interface PreparedAstSource {
  readonly source: string;
  /** Token starts in the rewritten source, or undefined for `$` grammars (legacy collection). */
  readonly captureTokenStarts: ReadonlySet<number> | undefined;
  /** Literal string-content guards (patterns only; always empty for templates). */
  readonly literalGuards: readonly AstLiteralGuard[];
}

const EXACT_META_TOKEN = /^\${1,3}[A-Z][A-Z0-9_]*$/;
const META_LIKE_IN_CONTENT = /\$+[A-Z][A-Z0-9_]*/;

interface LiteralScan {
  readonly excluded: Array<readonly [number, number]>;
  readonly guardSpots: Array<{ readonly start: number; readonly end: number; readonly text: string }>;
}

/**
 * Ranges of literal interiors in a parsed original source: comment leaves and string/char
 * content leaves (and template fragments), EXCEPT a content leaf whose whole text is one
 * capture token (`"$A"` — a whole-fragment capture, which stays a genuine token). Partial
 * fragments (`"cost $A"`, `"$5"`, `"$$"`) stay excluded, so their `$` text is never rewritten.
 * For patterns, a content leaf containing meta-like `$NAME` text additionally becomes a
 * literal guard spot (see `AstLiteralGuard`).
 */
function scanLiteralRanges(root: AstNodeLike, purpose: "pattern" | "replacement"): LiteralScan {
  const excluded: Array<readonly [number, number]> = [];
  const guardSpots: LiteralScan["guardSpots"] = [];
  const walk = (node: AstNodeLike): void => {
    if (node.isLeaf()) {
      const kind = node.kind();
      const text = node.text();
      const isContent =
        (kind.includes("string") && kind.includes("content")) ||
        kind.endsWith("_fragment") ||
        (kind.includes("char") && kind.includes("content"));
      if ((kind === "comment" || isContent) && !EXACT_META_TOKEN.test(text)) {
        const range = node.range();
        excluded.push([range.start.index, range.end.index] as const);
        if (purpose === "pattern" && isContent && META_LIKE_IN_CONTENT.test(text)) {
          guardSpots.push({ start: range.start.index, end: range.end.index, text });
        }
      }
      return;
    }
    for (const child of node.children()) walk(child);
  };
  walk(root);
  return { excluded, guardSpots };
}

/**
 * Prepares one pattern/template for a grammar using parser positions: parses the ORIGINAL
 * source once to exclude string/comment interiors, rewrites only genuine capture tokens to
 * the expando character, and reports their starts so capture collection accepts exactly
 * those tokens — a literal expando-spelled identifier in the original (`_GNU_SOURCE` under
 * the `_` grammars, `µA` under the `µ` grammars) is never misread as a capture. Literal
 * meta-like string contents in patterns become whole-fragment guard captures (above). If
 * the original does not parse at all, the source passes through unchanged and the caller's
 * own parse/validation refuses it by name.
 */
function prepareAstSource(
  backend: AstGrepBackend,
  grammar: AstGrammarId,
  source: string,
  purpose: "pattern" | "replacement",
): PreparedAstSource {
  const expando = expandoCharForGrammar(grammar);
  if (expando === "$") return { source, captureTokenStarts: undefined, literalGuards: [] };
  let root: AstNodeLike;
  try {
    root = backend.parse(grammar, source).root();
  } catch {
    return { source, captureTokenStarts: undefined, literalGuards: [] };
  }
  const scan = scanLiteralRanges(root, purpose);
  const tokens = scanMetaTokens(source, scan.excluded);
  if (scan.guardSpots.length === 0) {
    return {
      source: applyTokenRewrite(source, expando, tokens),
      captureTokenStarts: new Set(tokens.map((token) => token.start)),
      literalGuards: [],
    };
  }
  type Event =
    | { readonly kind: "guard"; readonly start: number; readonly end: number; readonly text: string }
    | { readonly kind: "token"; readonly start: number; readonly end: number; readonly run: number };
  const events: Event[] = [
    ...scan.guardSpots.map((spot): Event => ({ kind: "guard", start: spot.start, end: spot.end, text: spot.text })),
    ...tokens.map((token): Event => ({ kind: "token", start: token.start, end: token.start + token.run, run: token.run })),
  ].sort((left, right) => left.start - right.start);
  let out = "";
  let position = 0;
  const captureTokenStarts = new Set<number>();
  const literalGuards: AstLiteralGuard[] = [];
  // Guard names share the matcher's meta-variable namespace with genuine user captures, so
  // a generated name that repeats a user name (the reported `$LITGUARD0` collision) would
  // bind the guarded string and the user's own node to ONE meta-variable and silently
  // match nothing. Start from every capture name the pattern actually binds, and lengthen
  // deterministically (`X` appends keep the name grammar-valid) until the guard name is
  // free; near misses (`$LITGUARD`, `$LITGUARD00`, `$XLITGUARD0`) are different names and
  // never lengthen anything. The choice depends only on this pattern source, so preview
  // and apply compile the identical guard name.
  const usedCaptureNames = new Set(tokens.map((token) => token.name));
  for (const event of events) {
    out += source.slice(position, event.start);
    if (event.kind === "guard") {
      let capture = `LITGUARD${String(literalGuards.length)}`;
      while (usedCaptureNames.has(capture)) capture += "X";
      usedCaptureNames.add(capture);
      literalGuards.push({ capture, expected: event.text });
      out += expando + capture;
    } else {
      captureTokenStarts.add(out.length);
      out += expando.repeat(event.run);
    }
    position = event.end;
  }
  out += source.slice(position);
  return { source: out, captureTokenStarts, literalGuards };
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
  prefixes: readonly string[] = ["$"],
): { readonly name: string; readonly kind: AstCaptureKind } | undefined {
  for (const prefix of prefixes) {
    if (!text.startsWith(prefix)) continue;
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const multi = new RegExp(`^${escaped}{3}([A-Z][A-Z0-9_]*)$`).exec(text);
    if (multi !== null) return { name: multi[1] as string, kind: "multi" };
    const single = new RegExp(`^${escaped}(?:${escaped})?([A-Z][A-Z0-9_]*)$`).exec(text);
    if (single !== null) return { name: single[1] as string, kind: "single" };
    if (inFragment) return undefined;
    if (text.startsWith(prefix.repeat(2)) || text.startsWith(`${prefix}_`)) {
      throw new Error(
        `rewrite: capture reference "${text}" is malformed or names an unsupported capture ` +
          "(names must match [A-Z][A-Z0-9_]* with one to three leading meta characters); nothing was scanned.",
      );
    }
    return undefined;
  }
  return undefined;
}

/**
 * Collects capture references from a parsed pattern/template tree in document order. Only
 * leaf nodes count, and comments never do. A leaf that is a string/template fragment counts
 * only when its entire text is a capture reference (`"$A"`/`$A` as an identifier render and
 * bind alike); partial or non-capture fragments remain literal text.
 */
export function collectAstCaptureRefs(
  root: AstNodeLike,
  metaPrefixes: readonly string[] = ["$"],
  captureTokenStarts?: ReadonlySet<number>,
): AstCaptureRef[] {
  const refs: AstCaptureRef[] = [];
  const walk = (node: AstNodeLike): void => {
    const kind = node.kind();
    if (kind === "comment") return;
    // Token-restricted collection (expando grammars): only nodes starting exactly at a
    // rewritten `$NAME` token count as captures. Every other expando-spelled identifier
    // (`_GNU_SOURCE`, a user-written `µA`) is literal text and is not even classified, so
    // it can neither bind nor throw as a malformed reference.
    if (captureTokenStarts !== undefined && !captureTokenStarts.has(node.range().start.index)) {
      if (node.isLeaf()) return;
      for (const child of node.children()) walk(child);
      return;
    }
    if (node.isLeaf()) {
      const classified = classifyCaptureText(node.text(), kind.endsWith("_fragment"), metaPrefixes);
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
    // Some grammars spell a capture as a non-leaf node whose whole text is the reference
    // (bash `simple_expansion` `$A` over `$` + `variable_name` children). Such a node counts
    // exactly like a leaf capture; its children are then not visited, so nothing double-counts.
    // Ordinary parents never have reference-shaped whole text (their text carries operators,
    // delimiters or quotes), so this cannot invent captures in the JS/TS grammars. This check
    // is exact-match only and never throws: a non-leaf whose text merely STARTS with a meta
    // prefix (a JSON ERROR node holding `$$A, "b": 2`) is not a capture — descend into it.
    if (!kind.endsWith("_fragment")) {
      const classified = exactCaptureRef(node.text(), metaPrefixes);
      if (classified !== undefined) {
        refs.push({
          name: classified.name,
          kind: classified.kind,
          start: node.range().start.index,
          end: node.range().end.index,
        });
        return;
      }
    }
    for (const child of node.children()) walk(child);
  };
  walk(root);
  refs.sort((left, right) => left.start - right.start || left.end - right.end);
  return refs;
}

/** Exact whole-text capture reference (prefix runs + NAME), or undefined; never throws. */
function exactCaptureRef(
  text: string,
  prefixes: readonly string[],
): { readonly name: string; readonly kind: AstCaptureKind } | undefined {
  for (const prefix of prefixes) {
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const multi = new RegExp(`^${escaped}{3}([A-Z][A-Z0-9_]*)$`).exec(text);
    if (multi !== null) return { name: multi[1] as string, kind: "multi" };
    const single = new RegExp(`^${escaped}(?:${escaped})?([A-Z][A-Z0-9_]*)$`).exec(text);
    if (single !== null) return { name: single[1] as string, kind: "single" };
  }
  return undefined;
}

/** The meta prefix a grammar's (possibly rewritten) capture references are spelled with. */
function metaPrefixesForGrammar(grammar: AstGrammarId): readonly string[] {
  return [expandoCharForGrammar(grammar)];
}

function errorNodesOf(root: AstNodeLike): readonly AstNodeLike[] {
  return root.findAll({ rule: { kind: "ERROR" } });
}

/**
 * Recovery markers tree-sitter inserts for malformed input, which a plain ERROR-kind search
 * misses (probed across grammars): a missing token is a ZERO-WIDTH node — anonymous closers
 * (`)`, `]`, `}`) in lua/c/cpp/rust/ruby/json, and named insertions (missing identifier,
 * `end`, …). Legitimate zero-width nodes in valid pattern parses are anonymous non-closers
 * (java's synthetic `;`, cpp's `...` pack marker), so those two shapes stay clean. napi
 * exposes no `isMissing()`, so this walk is the detection.
 */
const ZERO_WIDTH_CLOSING_KINDS: ReadonlySet<string> = new Set([
  ")", "]", "}", ">", '"', "'", "`",
  // Block-closing keywords tree-sitter inserts zero-width when the closer is missing
  // (ruby/lua `end`, bash `fi`/`done`/`esac` — probed: ruby `def µF()` gains a zero-width
  // anonymous `end` leaf at EOF with no ERROR node, so kind-only ERROR checks accept it).
  "end", "fi", "done", "esac",
]);

/** Depth-first search with early exit; `visit` returning true stops the walk. */
function walkTree(root: AstNodeLike, visit: (node: AstNodeLike) => boolean): boolean {
  const stack: AstNodeLike[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as AstNodeLike;
    if (visit(node)) return true;
    const children = node.children();
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index] as AstNodeLike);
  }
  return false;
}

/**
 * True when the tree carries an ERROR node or a zero-width MISSING/recovery insertion. The
 * root itself is exempt from the zero-width rule: an empty (or whitespace-only) source parses
 * to a zero-width named root (`module`, `source_file`, `program`, …) with no children, which
 * is a valid empty file, not recovery damage — its emptiness is decided by having no code,
 * and matching simply finds nothing there.
 */
function hasBadRecoveryNode(root: AstNodeLike): boolean {
  if (errorNodesOf(root).length > 0) return true;
  return walkTree(root, (node) => {
    if (node === root) return false;
    const range = node.range();
    if (range.start.index !== range.end.index) return false;
    return ZERO_WIDTH_CLOSING_KINDS.has(node.kind()) || node.isNamed?.() === true;
  });
}

/** True when some zero-width node has the given kind (the cpp `...` pack marker, B4). */
function hasZeroWidthKind(root: AstNodeLike, kind: string): boolean {
  return walkTree(root, (node) => {
    const range = node.range();
    return range.start.index === range.end.index && node.kind() === kind;
  });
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

/**
 * The source with every capture reference replaced by a grammar-valid placeholder literal.
 * Some grammars have no valid spelling for a meta token at all (JSON `$A`/`$$A` is an ERROR
 * node in the raw parse even though `pattern()` compiles it), so the raw ERROR check alone
 * would false-refuse valid patterns; re-parsing with placeholders separates meta-token ERRORs
 * from genuine syntax errors, which remain ERRORs after substitution.
 */
function metaRefPlaceholderSource(grammar: AstGrammarId, source: string): string {
  const prefix = expandoCharForGrammar(grammar);
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const placeholder = grammar === "json" ? "0" : "x";
  return source.replace(new RegExp(`${escaped}{1,3}[A-Z][A-Z0-9_]*`, "g"), placeholder);
}

/**
 * True when every ERROR/MISSING-recovery marker in `root` vanishes once capture references
 * are placeholders. The placeholder reparse must itself be recovery-free: a genuinely
 * malformed source (unbalanced brackets, missing `)`) stays malformed after substitution
 * and is never masked by the meta-token allowance.
 */
function errorsAreOnlyMetaTokens(
  backend: AstGrepBackend,
  grammar: AstGrammarId,
  sourceForParse: string,
  root: AstNodeLike,
): boolean {
  if (!hasBadRecoveryNode(root)) return true;
  const placeholder = metaRefPlaceholderSource(grammar, sourceForParse);
  const candidates = [placeholder];
  // A fragment that is a valid statement only with its terminator (cpp `std::cout << _A`
  // raw-parses as a declaration ERROR at top level; with `;` it is an expression statement)
  // is context, not malformation. Appending the terminator cannot mask genuine damage: an
  // unclosed `puts(x;` stays MISSING-`)` with or without it.
  const trimmedPlaceholder = placeholder.trimEnd();
  if (!trimmedPlaceholder.endsWith(";") && !trimmedPlaceholder.endsWith("}")) candidates.push(`${placeholder};`);
  for (const candidate of candidates) {
    try {
      const reparsed = parseOrRefuse(backend, grammar, candidate, "pattern");
      if (!hasBadRecoveryNode(reparsed)) return true;
    } catch {
      // Try the next candidate / fail closed below.
    }
  }
  return false;
}

/** Throws `message` when a parse tree carries ERROR nodes beyond meta-reference tokens. */
function refuseOnRealErrors(
  backend: AstGrepBackend,
  grammar: AstGrammarId,
  sourceForParse: string,
  root: AstNodeLike,
  message: string,
): void {
  if (!errorsAreOnlyMetaTokens(backend, grammar, sourceForParse, root)) throw new Error(message);
}

function checkPatternTree(
  backend: AstGrepBackend,
  grammar: AstGrammarId,
  sourceForParse: string,
  root: AstNodeLike,
): void {
  refuseOnRealErrors(
    backend,
    grammar,
    sourceForParse,
    root,
    `rewrite: pattern is malformed for grammar "${grammar}" (parse ERROR node(s) in the pattern source); ` +
      "a malformed non-empty pattern can otherwise match nothing silently — nothing was scanned.",
  );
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
 * Compiles a prepared pattern source, refusing by name on failure. B4 (cpp, probed):
 * `std::cout << _A;` parses as a parameter_pack_expansion carrying a zero-width `...`
 * marker, and the matcher compiled from that shape matches nothing in a function body —
 * a silent complete zero-match preview. The same source without the trailing `;` compiles
 * (through napi's pattern extraction) to the binary-expression matcher that does match,
 * so when — and only when — a cpp pattern tree carries that zero-width pack marker, the
 * semicolon-stripped form is compiled instead. Match spans then exclude the statement
 * `;`, which the source keeps; the un-stripped form is never silently accepted.
 */
function compilePatternSource(
  backend: AstGrepBackend,
  grammar: AstGrammarId,
  patternSource: string,
  patternRoot: AstNodeLike,
): unknown {
  if (grammar === "cpp" && patternSource.trimEnd().endsWith(";") && hasZeroWidthKind(patternRoot, "...")) {
    return compileOrRefuse(backend, grammar, patternSource.trimEnd().slice(0, -1));
  }
  // Go (probed): a selector call pattern parses as a type_conversion_expression at top level
  // and matches nothing; appending a newline triggers Go's semicolon insertion and the same
  // source parses as a call_expression statement, which is the matcher users mean. Other Go
  // pattern shapes (captured callee, function wrappers) parse identically with it.
  if (grammar === "go" && !patternSource.endsWith("\n")) {
    return compileOrRefuse(backend, grammar, `${patternSource}\n`);
  }
  return compileOrRefuse(backend, grammar, patternSource);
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
  const preparedPattern = prepareAstSource(backend, grammar, pattern, "pattern");
  const patternSource = preparedPattern.source;
  const patternRoot = parseOrRefuse(backend, grammar, patternSource, "pattern");
  checkPatternTree(backend, grammar, patternSource, patternRoot);
  compilePatternSource(backend, grammar, patternSource, patternRoot);

  const captures = new Map<string, AstCaptureKind>();
  for (const ref of collectAstCaptureRefs(patternRoot, metaPrefixesForGrammar(grammar), preparedPattern.captureTokenStarts)) {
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
    const preparedReplacement = prepareAstSource(backend, grammar, replacement, "replacement");
    const replacementSource = preparedReplacement.source;
    const replacementRoot = parseOrRefuse(backend, grammar, replacementSource, "replacement");
    refuseOnRealErrors(
      backend,
      grammar,
      replacementSource,
      replacementRoot,
      `rewrite: replacement is malformed for grammar "${grammar}" (parse ERROR node(s) ` +
        "in the replacement template); nothing was scanned.",
    );
    for (const ref of collectAstCaptureRefs(replacementRoot, metaPrefixesForGrammar(grammar), preparedReplacement.captureTokenStarts)) {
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
  return compileAstPattern(backend, grammar, pattern).config;
}

/** Everything one compiled pattern needs at match time, beyond the opaque matcher config. */
export interface AstCompiledPattern {
  readonly config: unknown;
  /** Literal string-content guards a match must satisfy exactly (see `AstLiteralGuard`). */
  readonly literalGuards: readonly AstLiteralGuard[];
  /**
   * True when compilation used the semicolon-stripped cpp form (B4) for a pattern written
   * WITH its `;`: the pattern is a statement pattern, so a match counts only when it is
   * the whole expression statement, its span owns the statement terminator (whitespace or
   * comments before the `;` included), and a replacement rendered without a terminator
   * regains exactly one. Bare patterns (no `;`) keep bare-expression semantics.
   */
  readonly extendMatchToSemicolon: boolean;
}

/** Validates and compiles one pattern for one grammar, reporting its match-time extras. */
export function compileAstPattern(
  backend: AstGrepBackend,
  grammar: AstGrammarId,
  pattern: string,
): AstCompiledPattern {
  const prepared = prepareAstSource(backend, grammar, pattern, "pattern");
  const patternSource = prepared.source;
  const root = parseOrRefuse(backend, grammar, patternSource, "pattern");
  checkPatternTree(backend, grammar, patternSource, root);
  return {
    config: compilePatternSource(backend, grammar, patternSource, root),
    literalGuards: prepared.literalGuards,
    extendMatchToSemicolon:
      grammar === "cpp" && patternSource.trimEnd().endsWith(";") && hasZeroWidthKind(root, "..."),
  };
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
  const preparedReplacement = prepareAstSource(backend, grammar, replacement, "replacement");
  const replacementSource = preparedReplacement.source;
  const root = parseOrRefuse(backend, grammar, replacementSource, "replacement");
  refuseOnRealErrors(
    backend,
    grammar,
    replacementSource,
    root,
    `rewrite: replacement is malformed for grammar "${grammar}" (parse ERROR node(s) in the ` +
      "replacement template); nothing was scanned.",
  );
  // Ref ranges index the rewritten source; the 1:1 rewrite keeps lengths/offsets identical
  // in the caller's original replacement string, which rendering slices.
  return collectAstCaptureRefs(root, metaPrefixesForGrammar(grammar), preparedReplacement.captureTokenStarts);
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
  /** Matches are kept only when every literal guard capture equals its expected text exactly. */
  readonly literalGuards?: readonly AstLiteralGuard[];
  /**
   * Statement mode (cpp semicolon-stripped compile, B4): keep only matches that are a
   * whole expression statement, extend the span over the statement terminator, and
   * re-emit one terminator when the rendered replacement lacks one.
   */
  readonly extendMatchEndToSemicolon?: boolean;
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
 * What may sit between a statement's expression and its `;`: whitespace (the terminator
 * may be on the next line) and comments, then exactly the terminator.
 */
const CPP_STATEMENT_TAIL = /^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*;$/;

/**
 * Statement-mode (B4) ownership: start offset -> end offsets of the source's
 * `expression_statement` nodes. A stripped-form match is a statement only when an
 * expression statement starts exactly at the match and nothing but tail trivia and its
 * `;` follows the match inside that statement — so `return std::cout << x;`, assignments,
 * call arguments and conditions never count, while a standalone statement does, wherever
 * its `;` sits. Range-based, so it needs no parent pointer the node interface lacks.
 */
function expressionStatementEndsByStart(root: AstNodeLike): Map<number, number[]> {
  const byStart = new Map<number, number[]>();
  walkTree(root, (node) => {
    if (node.kind() === "expression_statement") {
      const range = node.range();
      const ends = byStart.get(range.start.index);
      if (ends === undefined) byStart.set(range.start.index, [range.end.index]);
      else ends.push(range.end.index);
    }
    return false;
  });
  return byStart;
}

/** End index just past a quoted literal starting at `start`, or -1 when unterminated. */
function skipQuotedLiteral(text: string, start: number, quote: string): number {
  let index = start + 1;
  while (index < text.length) {
    const char = text[index] as string;
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === quote) return index + 1;
    if (char === "\n") return -1;
    index += 1;
  }
  return -1;
}

/**
 * End index just past a C++ raw string starting at `start`, or -1 when none starts there.
 * Every standard encoding prefix is recognized (`R`, `u8R`, `uR`, `UR`, `LR`) at a token
 * boundary; the delimiter (up to 16 chars, none of them whitespace, quote, paren or
 * backslash) and the raw body — quotes, comment markers, semicolons and newlines included
 * verbatim — run until the matching `)delim"` close.
 */
function rawStringEndAt(text: string, start: number): number {
  if (/[A-Za-z0-9_$µ_]/.test(text[start - 1] ?? "")) return -1;
  const prefix = /^(?:u8|u|U|L)?R"/.exec(text.slice(start));
  if (prefix === null) return -1;
  const quote = start + prefix[0].length - 1;
  const open = text.indexOf("(", quote + 1);
  if (open === -1 || open - (quote + 1) > 16) return -1;
  const delim = text.slice(quote + 1, open);
  if (/[\s)"\\]/.test(delim)) return -1;
  const close = `)${delim}"`;
  const end = text.indexOf(close, open + 1);
  return end === -1 ? -1 : end + close.length;
}

/**
 * End index just past the numeric literal starting at `start` (a digit). Consuming the
 * whole token is what makes apostrophes inside it safe: in hex (`0xAB'CD`), binary,
 * octal, decimal, fraction and exponent parts alike, a `'` between literal characters is
 * a digit separator, never a char-literal opener. A trailing suffix (or user-defined
 * literal suffix) is part of the same token.
 */
function consumeNumericLiteral(text: string, start: number): number {
  const isDec = (char: string | undefined): boolean => char !== undefined && char >= "0" && char <= "9";
  const isHex = (char: string | undefined): boolean =>
    isDec(char) || (char !== undefined && ((char >= "a" && char <= "f") || (char >= "A" && char <= "F")));
  let index = start;
  const takeWhile = (digit: (char: string | undefined) => boolean): void => {
    while (index < text.length && (digit(text[index]) || text[index] === "'")) index += 1;
  };
  if (text[index] === "0" && (text[index + 1] === "x" || text[index + 1] === "X")) {
    index += 2;
    takeWhile(isHex);
    if (text[index] === ".") {
      index += 1;
      takeWhile(isHex);
    }
    if (text[index] === "p" || text[index] === "P") {
      index += 1;
      if (text[index] === "+" || text[index] === "-") index += 1;
      takeWhile(isDec);
    }
  } else if (text[index] === "0" && (text[index + 1] === "b" || text[index + 1] === "B")) {
    index += 2;
    takeWhile((char) => char === "0" || char === "1");
  } else {
    takeWhile(isDec);
    if (text[index] === ".") {
      index += 1;
      takeWhile(isDec);
    }
    if (text[index] === "e" || text[index] === "E") {
      index += 1;
      if (text[index] === "+" || text[index] === "-") index += 1;
      takeWhile(isDec);
    }
  }
  while (index < text.length && /[A-Za-z0-9_]/.test(text[index] as string)) index += 1;
  return index;
}

/**
 * The last real code token of one template literal segment: forward-lexes the segment
 * (whitespace and line/block comments are trivia; quoted literals, raw strings under
 * every encoding prefix, and numeric literals — digit separators included — are single
 * tokens) and reports the offset just past that token plus its final character.
 * `undefined` when the segment is all trivia. An unterminated quote/comment ends the
 * scan — within one segment that means the rest is literal/comment text, not code this
 * segment can claim.
 */
function scanLiteralTail(text: string): { readonly codeEnd: number; readonly codeChar: string } | undefined {
  let codeEnd = -1;
  let codeChar = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index] as string;
    if (char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f" || char === "\v") {
      index += 1;
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      const newline = text.indexOf("\n", index + 2);
      index = newline === -1 ? text.length : newline;
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      if (end === -1) break;
      index = end + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      const end = skipQuotedLiteral(text, index, char);
      if (end === -1) break;
      codeEnd = end;
      codeChar = char;
      index = end;
      continue;
    }
    if (char === "R" || char === "u" || char === "U" || char === "L") {
      const end = rawStringEndAt(text, index);
      if (end !== -1) {
        codeEnd = end;
        codeChar = '"';
        index = end;
        continue;
      }
    }
    if (char >= "0" && char <= "9" && !/[A-Za-z0-9_$µ_]/.test(text[index - 1] ?? "")) {
      const end = consumeNumericLiteral(text, index);
      codeEnd = end;
      codeChar = text[end - 1] as string;
      index = end;
      continue;
    }
    codeEnd = index + 1;
    codeChar = char;
    index += 1;
  }
  return codeEnd === -1 ? undefined : { codeEnd, codeChar };
}

/**
 * Statement-mode terminator decision for one match, computed from template literal
 * segments and capture ranges alone (no rendered string is built): walk the rendered
 * segments from the end, skipping trailing whitespace/comments (and segments that are
 * only those), until the last real code token — a `;` there means the render is already
 * terminated. Reports whether a terminator is owed and the rendered offset just past
 * that token, where it belongs: immediately after the token, before any trailing
 * comments or newlines. `undefined` when the render has no code token at all (empty /
 * deletion), which owes nothing.
 */
function renderedTerminatorInfo(
  match: AstNodeLike,
  normalizedSource: string,
  replacement: string,
  refs: readonly AstCaptureRef[],
): { readonly needsTerminator: boolean; readonly insertOffset: number } | undefined {
  type Segment =
    | { readonly kind: "literal"; readonly start: number; readonly text: string }
    | { readonly kind: "capture"; readonly start: number; readonly length: number; readonly codeChar: string | undefined };
  const segments: Segment[] = [];
  let offset = 0;
  let position = 0;
  const pushLiteral = (text: string): void => {
    segments.push({ kind: "literal", start: offset, text });
    offset += text.length;
  };
  for (const ref of refs) {
    pushLiteral(replacement.slice(position, ref.start));
    if (ref.kind === "single") {
      const capture = match.getMatch(ref.name);
      const range = capture?.range();
      const length = range === undefined ? 0 : range.end.index - range.start.index;
      segments.push({
        kind: "capture",
        start: offset,
        length,
        codeChar: range === undefined || length === 0 ? undefined : normalizedSource[range.end.index - 1],
      });
      offset += length;
    } else {
      const captures = match.getMultipleMatches(ref.name);
      const first = captures[0];
      const last = captures[captures.length - 1];
      const length =
        first === undefined || last === undefined ? 0 : last.range().end.index - first.range().start.index;
      segments.push({
        kind: "capture",
        start: offset,
        length,
        codeChar: length === 0 ? undefined : normalizedSource[(last as AstNodeLike).range().end.index - 1],
      });
      offset += length;
    }
    position = ref.end;
  }
  pushLiteral(replacement.slice(position));
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index] as Segment;
    let found: { readonly codeChar: string; readonly insertOffset: number } | undefined;
    if (segment.kind === "literal") {
      const tail = scanLiteralTail(segment.text);
      if (tail !== undefined) found = { codeChar: tail.codeChar, insertOffset: segment.start + tail.codeEnd };
    } else if (segment.codeChar !== undefined) {
      found = { codeChar: segment.codeChar, insertOffset: segment.start + segment.length };
    }
    if (found !== undefined) {
      return { needsTerminator: found.codeChar !== ";", insertOffset: found.insertOffset };
    }
  }
  return undefined;
}

/** Inserts the owned statement terminator at `offset` in a rendered replacement. */
function insertStatementTerminator(rendered: string, offset: number): string {
  const at = Math.max(0, Math.min(offset, rendered.length));
  return rendered.slice(0, at) + ";" + rendered.slice(at);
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
  if (hasBadRecoveryNode(root)) {
    throw new Error(
      `rewrite: source file "${pathLabel}" has a parse error (ERROR/MISSING node(s)) under grammar "${grammar}"; ` +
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
  const guards = input.literalGuards ?? [];
  // Statement mode (B4): a match counts only as a whole expression statement, and its
  // span extends to that statement's end — over whitespace/comments and the `;` itself,
  // wherever the terminator sits. Non-statement matches are dropped here, before claims,
  // so they neither count as occurrences nor skip nested matches.
  const statementScoped = input.extendMatchEndToSemicolon === true;
  const statementEndsByStart = statementScoped ? expressionStatementEndsByStart(root) : undefined;
  const located = matches
    .flatMap((node) => {
      const start = node.range().start.index;
      const nodeEnd = node.range().end.index;
      if (!statementScoped) return [{ node, start, end: nodeEnd }];
      const ends = statementEndsByStart?.get(start) ?? [];
      const end = ends.find((statementEnd) => CPP_STATEMENT_TAIL.test(normalizedSource.slice(nodeEnd, statementEnd)));
      return end === undefined ? [] : [{ node, start, end }];
    })
    .filter((entry) =>
      guards.every((guard) => {
        const capture = entry.node.getMatch(guard.capture);
        if (capture === null) return false;
        const range = capture.range();
        return normalizedSource.slice(range.start.index, range.end.index) === guard.expected;
      }),
    )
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
    // Statement mode (B4): the span owns the source `;`, so a replacement rendered
    // without its own terminator regains exactly one (an empty render — deletion —
    // stays empty, and a render whose last code token is already `;` — trailing
    // comments do not count — keeps its single terminator). The decision and insertion
    // offset are arithmetic (last code token of the segments), so bound accounting below
    // stays exact without building the string.
    const terminatorInfo = statementScoped
      ? renderedTerminatorInfo(entry.node, normalizedSource, replacement, replacementRefs)
      : undefined;
    const needsTerminator = terminatorInfo?.needsTerminator ?? false;
    const effectiveLength = metrics.length + (needsTerminator ? 1 : 0);
    const buildRendered = (): string => {
      const text = renderReplacement(entry.node, normalizedSource, replacement, replacementRefs, pathLabel);
      return needsTerminator
        ? insertStatementTerminator(text, terminatorInfo?.insertOffset ?? text.length)
        : text;
    };
    // Built only when retained below, or now for the equal-length no-op comparison.
    let rendered: string | undefined;
    if (effectiveLength === entry.end - entry.start) {
      rendered = buildRendered();
      if (rendered === normalizedSource.slice(entry.start, entry.end)) {
        // Coincidental no-op: the span stays claimed so nested matches remain skipped,
        // but it is not an occurrence.
        continue;
      }
    }
    occurrences += 1;
    spanShapes.push({ start: entry.start, end: entry.end, renderedLength: effectiveLength, lfCount: metrics.lfCount });
    const gap = previousOccurrenceEnd < 0 ? 0 : entry.start - previousOccurrenceEnd;
    previousOccurrenceEnd = entry.end;
    if (planSpans !== undefined) {
      if (planRenderedChars + effectiveLength <= REWRITE_PREVIEW_MAX_OUTPUT_CHARS_PER_FILE) {
        rendered ??= buildRendered();
        planSpans.push({ start: entry.start, end: entry.end, replacement: rendered });
        planRenderedChars += effectiveLength;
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
      let sampleReplacement =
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
      // A prefix render that reached the whole (unterminated) render still owes the
      // owned terminator; a truncated prefix does not reach it.
      if (rendered === undefined && needsTerminator && effectiveLength <= REWRITE_PREVIEW_MAX_PREVIEW_CHARS) {
        sampleReplacement = insertStatementTerminator(
          sampleReplacement,
          terminatorInfo?.insertOffset ?? sampleReplacement.length,
        );
      }
      sampleSpans.push({ start: entry.start, end: entry.end, replacement: sampleReplacement });
      sampleLowerBound += gap + effectiveLength;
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
