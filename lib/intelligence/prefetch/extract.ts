/**
 * The names one task text carries: paths and symbols, bounded, with no I/O and no clock.
 *
 * This is deliberately conservative. A prose word is not a symbol and a sentence is not a path,
 * because the arm may inject nothing when it cannot name something: a false positive would spend
 * a provider query and prompt bytes on evidence the task never asked for. Only two shapes count:
 *
 * - **path**: a token with a path separator, an explicit relative/absolute prefix, or a known
 *   source/document/configuration extension. A `path:line` suffix is accepted and dropped, so a
 *   stack frame names the file it points at.
 * - **symbol**: an identifier that reads as code — a qualified name (`Session.refresh`), or a bare
 *   name with an underscore, a digit or a camelCase hump. A lowercase English word is not a symbol.
 *
 * Both lists keep the order the task mentioned them in and stop at their cap, so the same task
 * text always yields the same names.
 */

import { mergePrefetchCaps, type PrefetchCaps } from "./caps.ts";

export interface PrefetchNames {
  readonly paths: readonly string[];
  readonly symbols: readonly string[];
}

/** Extensions that make one bare token a path. Bounded on purpose: an unknown one is no path. */
const PATH_EXTENSIONS: ReadonlySet<string> = new Set([
  "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "json", "jsonc",
  "md", "mdx", "markdown", "txt", "rst", "yml", "yaml", "toml", "ini", "cfg", "conf",
  "py", "go", "rs", "java", "kt", "rb", "php", "sh", "bash", "sql", "css", "scss", "html",
]);

/** Tokens split on whitespace and on the punctuation an inline name is wrapped in. */
const TOKEN_SEPARATOR = /[\s`"'()\[\]{},;|]+/u;
/** Leading decoration an inline name may carry; a leading dot is kept so `./x` stays a path. */
const LEADING = /^[`"'([{<]+/u;
/** Trailing sentence punctuation; a `path:line` colon is handled by the location pattern first. */
const TRAILING = /[.,;:!?'"`)\]}>,]+$/u;

const PATH_LOCATION = /^(.+?):(\d+)(?::\d+)?$/u;
/** A path candidate: path segments only, no glob or literal punctuation. */
const PATH_SHAPE = /^[\w@+.-]+(?:\/[\w@+.-]+)*$/u;
const QUALIFIED = /^[A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)+$/u;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;
/** A token that carries a known file extension is a path, never a qualified symbol name. */
function looksLikeFile(token: string): boolean {
  const extension = extensionOf(token);
  return extension !== undefined && PATH_EXTENSIONS.has(extension);
}

function extensionOf(value: string): string | undefined {
  return /\.([A-Za-z][A-Za-z0-9]{0,9})$/u.exec(value)?.[1]?.toLowerCase();
}

/** The path one token names, normalized without its `./` prefix and without a line suffix. */
function pathOf(token: string): string | undefined {
  const located = PATH_LOCATION.exec(token)?.[1] ?? token;
  if (located.length === 0 || !PATH_SHAPE.test(located)) {
    return undefined;
  }
  const normalized = located.startsWith("./") ? located.slice(2) : located;
  if (normalized.length === 0) {
    return undefined;
  }
  const explicit = normalized.startsWith("../") || normalized.startsWith("/");
  const multiSegment = normalized.includes("/");
  const extension = extensionOf(normalized);
  if (!explicit && !multiSegment && (extension === undefined || !PATH_EXTENSIONS.has(extension))) {
    return undefined;
  }
  return normalized;
}

/**
 * The symbol one token names. A dotted, lowercase-suffixed token is a file name and is rejected
 * here even when the extractor did not accept it as a path, so `notes.rst` never becomes a lookup.
 */
function symbolOf(token: string): string | undefined {
  if (token.length < 3 || looksLikeFile(token)) {
    return undefined;
  }
  if (QUALIFIED.test(token)) {
    return token;
  }
  if (!IDENTIFIER.test(token)) {
    return undefined;
  }
  const readsAsCode = token.includes("_") || /\d/u.test(token) || /[a-z][A-Z]/u.test(token);
  return readsAsCode ? token : undefined;
}

function uniqueBounded(values: readonly string[], limit: number): string[] {
  const kept: string[] = [];
  for (const value of values) {
    if (kept.includes(value)) {
      continue;
    }
    kept.push(value);
    if (kept.length >= limit) {
      break;
    }
  }
  return kept;
}

/** The paths and symbols one task text names, bounded by the caps this build documents. */
export function extractPrefetchNames(
  taskText: string,
  options: Partial<PrefetchCaps> | undefined = undefined,
): PrefetchNames {
  const caps = mergePrefetchCaps(options);
  const text = taskText.slice(0, caps.maxTaskTextChars);
  const paths: string[] = [];
  const symbols: string[] = [];
  for (const raw of text.split(TOKEN_SEPARATOR)) {
    const token = raw.replace(LEADING, "").replace(TRAILING, "");
    if (token.length === 0) {
      continue;
    }
    const path = pathOf(token);
    if (path !== undefined) {
      paths.push(path);
      continue;
    }
    const symbol = symbolOf(token);
    if (symbol !== undefined) {
      symbols.push(symbol);
    }
  }
  return {
    paths: uniqueBounded(paths, caps.maxPaths),
    symbols: uniqueBounded(symbols, caps.maxSymbols),
  };
}
