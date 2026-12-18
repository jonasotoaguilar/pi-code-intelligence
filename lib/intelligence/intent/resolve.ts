/**
 * Deterministic intent resolution (TECHNICAL_SPEC §3).
 *
 * The query alone decides which retrieval evidence is authoritative: a symbol name is looked up
 * structurally, a literal or path textually, and an ambiguous query falls back to hybrid instead
 * of a speculative single mode. No model call, no I/O, no clock: the same query always resolves
 * to the same intent.
 */

export const INTENT_SHAPES = [
  "identifier",
  "qualified-identifier",
  "file-path",
  "glob",
  "literal",
  "stack-trace",
  "question",
  "natural-language",
] as const;
export type IntentShape = (typeof INTENT_SHAPES)[number];

/** Which evidence is authoritative; `hybrid` keeps both providers in play. */
export type SearchMode = "structural" | "textual" | "hybrid";

export interface ResolvedIntent {
  readonly shape: IntentShape;
  readonly mode: SearchMode;
  /** Lookup terms in priority order: full name first, then a narrower form. */
  readonly terms: readonly string[];
  /** Free-text task the question itself asks for, when it is unambiguous. */
  readonly task?: "flow";
  readonly literal?: string;
  readonly path?: string;
  readonly line?: number;
  /** Why a single mode was not certain; empty when the shape is unambiguous. */
  readonly ambiguities: readonly string[];
}

/** Words that carry no lookup value, so a natural-language query does not search for them. */
const STOPWORDS: ReadonlySet<string> = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "to",
  "in",
  "on",
  "for",
  "with",
  "from",
  "by",
  "at",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "do",
  "does",
  "did",
  "how",
  "what",
  "where",
  "when",
  "why",
  "which",
  "who",
  "whose",
  "this",
  "that",
  "these",
  "those",
  "it",
  "its",
  "can",
  "could",
  "should",
  "would",
  "will",
  "work",
  "works",
  "working",
  "use",
  "used",
  "uses",
  "using",
  "handle",
  "handled",
  "handles",
  "call",
  "calls",
  "called",
  "get",
  "gets",
  "set",
  "find",
  "show",
  "list",
  "explain",
  "describe",
  "tell",
  "me",
  "we",
  "our",
  "you",
  "your",
  "there",
  "here",
  "about",
  "into",
  "over",
  "under",
  "after",
  "before",
  "between",
  "all",
  "any",
  "each",
  "some",
  "more",
  "most",
  "not",
  "no",
  "yes",
  "code",
  // Question phrasing and task vocabulary: a word that asks for something is not a symbol name.
  "if",
  "within",
  "inside",
  "break",
  "breaks",
  "breaking",
  "rename",
  "renames",
  "renamed",
  "renaming",
  "reach",
  "reaches",
  "reaching",
  "caller",
  "callers",
  "callee",
  "callees",
  "test",
  "tests",
  "tested",
  "testing",
  "file",
  "files",
  "function",
  "functions",
  "helper",
  "helpers",
  "implement",
  "implemented",
  "implementation",
  // Task vocabulary: asking where something is defined names the task, not a symbol.
  "define",
  "defines",
  "defined",
  "defining",
  "definition",
  "definitions",
  "behavior",
  "behave",
  "happens",
  "actually",
  "still",
]);

/** Tokens split on characters that cannot continue a word in any script. */
const CODE_TOKEN_SEPARATOR = /[^\p{L}\p{M}\p{Nd}\p{Pc}$.:-]+/u;
const WORD_SEPARATOR = /[^\p{L}\p{M}\p{Nd}\p{Pc}$]+/u;
/** A code shape is printable ASCII; anything else is prose in some script. */
const ASCII_TOKEN = /^[\x21-\x7E]+$/;
const WORD_TOKEN = /^[\p{L}\p{M}\p{Nd}\p{Pc}]+$/u;

/** True when every letter of the token belongs to the Latin script. */
function isLatinWord(token: string): boolean {
  if (!WORD_TOKEN.test(token)) {
    return false;
  }
  const letters = token.match(/\p{L}/gu);
  return letters !== null && letters.length > 0 && letters.every((letter) => /\p{Script=Latin}/u.test(letter));
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
/** `Foo.bar`, `Session::refresh`, `session.Manager.refresh`: every segment is an identifier. */
const QUALIFIED = /^[A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)+$/;
/** A path segment ends in a short extension; the whole thing has no whitespace. */
const PATH_WITH_EXTENSION = /^(?:[./~]*[\w@+.-]+\/)*[\w@+.-]+\.[A-Za-z][A-Za-z0-9]{0,9}$/;
const PATH_LOCATION = /^(.+?):(\d+)(?::(\d+))?$/;
const GLOB_CHARS = /[*?[]/;
const QUESTION_START =
  /^(?:how|what|where|when|why|which|who|whose|does|do|did|is|are|can|could|should|would|will|find|show|list|explain|describe|tell)(?![\p{L}\p{M}\p{Nd}\p{Pc}])/iu;
/** `?`, `？` (U+FF1F) and `؟` (U+061F): the shape signal is punctuation, not a word list. */
const QUESTION_END = /[?？؟]$/;
const STACK_FRAME = /^\s*at\s+(\S+)\s+\(([^()]+?):(\d+)(?::(\d+))?\)\s*$/;
const STACK_FRAME_ANONYMOUS = /^\s*at\s+([^()\s]+):(\d+)(?::(\d+))?\s*$/;
const SNIPPET_SUFFIX = /\(\)$/;

function unquote(query: string): { value: string; quoted: boolean } {
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ["`", "`"],
  ];
  for (const [open, close] of pairs) {
    if (query.length >= 2 && query.startsWith(open) && query.endsWith(close)) {
      return { value: query.slice(1, -1), quoted: true };
    }
  }
  return { value: query, quoted: false };
}

function basename(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] ?? path;
}

/** Identifier-like tokens inside free text: snake_case, camelCase, dotted and quoted names. */
function identifierTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const raw of text.split(CODE_TOKEN_SEPARATOR)) {
    const token = raw.replace(/^[.:-]+|[.:-]+$/g, "");
    if (token.length < 2) {
      continue;
    }
    // The English table only removes a whole Latin word, never a fragment or another script.
    if (isLatinWord(token) && STOPWORDS.has(token.toLowerCase())) {
      continue;
    }
    if (IDENTIFIER.test(token) || QUALIFIED.test(token)) {
      tokens.push(token);
    }
  }
  return tokens;
}

function keywords(text: string): string[] {
  const words: string[] = [];
  for (const raw of text.split(WORD_SEPARATOR)) {
    if (raw.length < 3) {
      continue;
    }
    // `refreshSession` also contributes `Session`, so a question about a camelCase name works.
    // Only a Latin word has camelCase parts; splitting another script would invent words.
    const camel = isLatinWord(raw) ? raw.split(/(?=[A-Z])/).filter((part) => part.length >= 3) : [];
    for (const candidate of [raw, ...camel]) {
      const normalised = candidate.toLowerCase();
      if ((isLatinWord(candidate) && STOPWORDS.has(normalised)) || words.includes(candidate)) {
        continue;
      }
      words.push(candidate);
    }
  }
  return words;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

/**
 * A token that can plausibly name a symbol: snake_case, camelCase, a digit, or a qualified name.
 * Ordinary lowercase English words and sentence-initial capitals are deliberately not strong.
 */
function looksLikeCodeIdentifier(token: string): boolean {
  return QUALIFIED.test(token) || token.includes("_") || /\d/.test(token) || /[a-z][A-Z]/.test(token);
}

/**
 * Lower is stronger. A code shape can only be ASCII, so an accented or non-Latin word is prose by
 * construction. A bare ASCII word is the only shape a configuration key can take, so it outranks
 * prose in another script; short Latin words are function-word shaped and rank last.
 */
const TERM_RANK_PATH = 0;
const TERM_RANK_CODE = 1;
const TERM_RANK_WORD = 2;
const TERM_RANK_ACCENTED = 3;
const TERM_RANK_OTHER_SCRIPT = 4;
const TERM_RANK_SHORT = 5;

function termRank(token: string, mixedScript: boolean): number {
  const ascii = ASCII_TOKEN.test(token);
  if (ascii && isPathLike(token)) {
    return TERM_RANK_PATH;
  }
  if (ascii && looksLikeCodeIdentifier(token)) {
    return TERM_RANK_CODE;
  }
  if (!isLatinWord(token)) {
    return TERM_RANK_OTHER_SCRIPT;
  }
  if (!ascii) {
    return TERM_RANK_ACCENTED;
  }
  // An ASCII-only query keeps its historical order; in a mixed-script query a two-letter
  // Latin word is function-word shaped prose rather than the configuration key being asked for.
  return token.length >= 3 || !mixedScript ? TERM_RANK_WORD : TERM_RANK_SHORT;
}

function naturalTerms(text: string): string[] {
  const ordered = unique([...identifierTokens(text), ...keywords(text)]);
  const mixedScript = /[^\x00-\x7F]/.test(text);
  const ranked = ordered.map((token, index) => ({ token, index, rank: termRank(token, mixedScript) }));
  ranked.sort((left, right) => left.rank - right.rank || left.index - right.index);
  return ranked.slice(0, 5).map(({ token }) => token);
}

/**
 * Terms worth a structural lookup. When the question names a code identifier, only such tokens are
 * looked up; a question with no identifier keeps every term, as it always did.
 */
export function explicitPathTerms(intent: ResolvedIntent): readonly string[] {
  return intent.terms.filter((term) => isPathLike(term));
}

export function structuralLookupTerms(intent: ResolvedIntent): readonly string[] {
  if (intent.shape !== "question" && intent.shape !== "natural-language") {
    return intent.terms;
  }
  const strong = intent.terms.filter(looksLikeCodeIdentifier);
  return strong.length > 0 ? strong : intent.terms;
}

/** `reach`, `flow`, `through`: the question asks how execution travels, not where something is. */
const FLOW_WORDS =
  /(?<![\p{L}\p{M}\p{Nd}\p{Pc}])(?:flows?|reach(?:es|ing)?|chains?|pipeline|through|end[- ]to[- ]end|sequence|journey|travels?|propagat(?:e|es|ed|ing)|steps?|paths?)(?![\p{L}\p{M}\p{Nd}\p{Pc}])/iu;

function flowTask(value: string): "flow" | undefined {
  return FLOW_WORDS.test(value) ? "flow" : undefined;
}

function stackTrace(query: string): { path: string; line?: number; symbol?: string } | undefined {
  const lines = query.split(/\r?\n/);
  const frames: Array<{ path: string; line: number; symbol?: string }> = [];
  for (const line of lines) {
    const named = STACK_FRAME.exec(line);
    if (named !== null) {
      const symbol = named[1];
      const path = named[2];
      const lineNumber = named[3];
      if (path === undefined || lineNumber === undefined) {
        continue;
      }
      frames.push({
        path,
        line: Number(lineNumber),
        ...(symbol === undefined || !/[A-Za-z_$]/.test(symbol) ? {} : { symbol }),
      });
      continue;
    }
    const anonymous = STACK_FRAME_ANONYMOUS.exec(line);
    const path = anonymous?.[1];
    const lineNumber = anonymous?.[2];
    if (path === undefined || lineNumber === undefined) {
      continue;
    }
    frames.push({ path, line: Number(lineNumber) });
  }
  const first = frames[0];
  if (first === undefined) {
    return undefined;
  }
  const isTrace = lines.length > 1 || /^\s*at\s/.test(query) || /^\w*Error\b/.test(query);
  if (!isTrace) {
    return undefined;
  }
  return first;
}

/** `Authorization: Bearer` or `max-size=1024`: a configuration line, not prose. */
const KEY_VALUE = /^\s*[A-Za-z][\w.-]*\s*:\s*\S/;
const ASSIGNMENT = /^\s*[A-Za-z][\w.-]*\s*=\s*\S/;
/** `error TS2307`, `HTTP 404`: a diagnostic code that a symbol cannot hold. */
const DIAGNOSTIC_CODE = /(?:^|\s)[A-Z]{1,6}\d{2,6}(?:\s|$)/;
/** `GET /api/v1/users`: an HTTP request line is a literal phrase, not prose with punctuation. */
const LITERAL_REQUEST_LINE = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT)\s+\/\S+$/i;

/** `application/json`, `Authorization: Bearer`, `max-size=1024`: punctuation a symbol cannot hold. */
function looksLiteral(value: string): boolean {
  // Letters in any script are prose, not the punctuation a literal is made of.
  if (/\s/.test(value) && /[^\p{L}\p{M}\p{Nd}\p{Pc}\s$]/u.test(value)) {
    return true;
  }
  return /[:=<>{}[\]|\\"']|\/\/|\/\*|[A-Za-z]\/[A-Za-z]|\d\.\d/.test(value);
}

/**
 * A bare `Foo.bar` is a qualified name while `session.ts` is a file: only a known file
 * extension, a slash or a relative prefix makes a single token a path.
 */
const FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts", "json", "jsonc", "md", "mdx", "txt",
  "yml", "yaml", "toml", "ini", "cfg", "conf", "lock", "env", "csv", "xml", "html", "htm",
  "css", "scss", "sass", "less", "sql", "sh", "bash", "zsh", "fish", "py", "pyi", "rb", "php",
  "go", "rs", "java", "kt", "kts", "scala", "swift", "c", "h", "cc", "cpp", "hpp", "cs", "fs",
  "ex", "exs", "erl", "hs", "lua", "dart", "gradle", "mk", "proto", "graphql", "gql", "vue",
  "svelte", "astro", "png", "jpg", "jpeg", "gif", "svg", "webp", "pdf", "log", "diff", "patch",
]);

function isPathLike(value: string): boolean {
  if (/^(?:\.{1,2}\/|\/)/.test(value) && !GLOB_CHARS.test(value)) {
    return true;
  }
  if (!PATH_WITH_EXTENSION.test(value)) {
    return false;
  }
  if (value.includes("/") || value.startsWith(".")) {
    return true;
  }
  const extension = /\.([A-Za-z][A-Za-z0-9]{0,9})$/.exec(value)?.[1];
  return extension !== undefined && FILE_EXTENSIONS.has(extension.toLowerCase()) && extension === extension.toLowerCase();
}

function pathLocation(value: string): { path: string; line?: number } | undefined {
  const located = PATH_LOCATION.exec(value);
  if (located !== null && located[1] !== undefined) {
    const candidate = located[1];
    const line = located[2];
    if (isPathLike(candidate) || candidate.includes("/")) {
      return { path: candidate, ...(line === undefined ? {} : { line: Number(line) }) };
    }
  }
  return isPathLike(value) ? { path: value } : undefined;
}

/** Resolves one query into the evidence mode and the terms worth looking up. */
export function resolveIntent(query: string): ResolvedIntent {
  const trimmed = query.trim();
  if (trimmed === "") {
    return { shape: "natural-language", mode: "hybrid", terms: [], ambiguities: ["empty-query"] };
  }

  const trace = stackTrace(trimmed);
  if (trace !== undefined) {
    const terms = unique([
      ...(trace.symbol === undefined ? [] : [trace.symbol]),
      ...identifierTokens(trimmed.split("\n")[0] ?? ""),
      basename(trace.path),
    ]);
    return {
      shape: "stack-trace",
      mode: "hybrid",
      terms,
      path: trace.path,
      ...(trace.line === undefined ? {} : { line: trace.line }),
      ambiguities: [],
    };
  }

  const { value, quoted } = unquote(trimmed);
  const hasWhitespace = /\s/.test(value);

  if (quoted) {
    return {
      shape: "literal",
      mode: "textual",
      terms: unique([value, ...identifierTokens(value)]),
      literal: value,
      ambiguities: [],
    };
  }

  if (!hasWhitespace && GLOB_CHARS.test(value)) {
    const literalGlob = value;
    return {
      shape: "glob",
      mode: "textual",
      terms: unique([literalGlob, basename(literalGlob).replaceAll("*", "")]),
      literal: literalGlob,
      ambiguities: [],
    };
  }

  const isQuestion = QUESTION_END.test(value) || QUESTION_START.test(value);
  const looksLikeSentence = hasWhitespace;

  if (!hasWhitespace) {
    const located = pathLocation(value);
    if (located !== undefined) {
      return {
        shape: "file-path",
        mode: "textual",
        terms: unique([located.path, basename(located.path)]),
        path: located.path,
        ...(located.line === undefined ? {} : { line: located.line }),
        ambiguities: [],
      };
    }

    if (QUALIFIED.test(value)) {
      const segments = value.split(/\.|::/);
      const last = segments[segments.length - 1];
      return {
        shape: "qualified-identifier",
        mode: "structural",
        terms: unique([value, ...(last === undefined ? [] : [last])]),
        ambiguities: [],
      };
    }

    const bare = value.replace(SNIPPET_SUFFIX, "");
    if (IDENTIFIER.test(bare) && !/^\d+$/.test(bare)) {
      return { shape: "identifier", mode: "structural", terms: [bare], ambiguities: [] };
    }

    const versioned = /^\d+$/.test(value) || /\d\.\d/.test(value);
    const url = /^[A-Za-z][\w+.-]*:\/\//.test(value);
    if (versioned || url) {
      return {
        shape: "literal",
        mode: "textual",
        terms: unique([value, ...identifierTokens(value)]),
        literal: value,
        ambiguities: [],
      };
    }

    if (looksLiteral(value) && !value.includes("/")) {
      return {
        shape: "literal",
        mode: "textual",
        terms: unique([value, ...identifierTokens(value)]),
        literal: value,
        ambiguities: [],
      };
    }

    if (value.includes("/")) {
      // `foo/bar` has no extension, no line and no literal punctuation: it may still be a path.
      return {
        shape: "literal",
        mode: "hybrid",
        terms: unique([value, basename(value)]),
        literal: value,
        ambiguities: ["path-or-literal"],
      };
    }
  }

  if (isQuestion) {
    const task = flowTask(value);
    return {
      shape: "question",
      mode: "hybrid",
      terms: naturalTerms(value),
      ...(task === undefined ? {} : { task }),
      ambiguities: [],
    };
  }

  if (looksLikeSentence) {
    const configurationLine =
      KEY_VALUE.test(value) || ASSIGNMENT.test(value) || DIAGNOSTIC_CODE.test(value) || LITERAL_REQUEST_LINE.test(value);
    if (!/[\r\n]/.test(value) && (configurationLine || (looksLiteral(value) && identifierTokens(value).length === 0))) {
      return {
        shape: "literal",
        mode: "textual",
        terms: unique([value, ...naturalTerms(value)]),
        literal: value,
        ambiguities: [],
      };
    }
    const task = flowTask(value);
    return {
      shape: "natural-language",
      mode: "hybrid",
      terms: naturalTerms(value),
      ...(task === undefined ? {} : { task }),
      ambiguities: [],
    };
  }

  return {
    shape: "literal",
    mode: "textual",
    terms: unique([value]),
    literal: value,
    ambiguities: [],
  };
}

/** Structural lookup is worth attempting when the query names something a graph can hold. */
export function wantsStructural(intent: ResolvedIntent): boolean {
  return intent.terms.length > 0;
}
