/**
 * ADR-0018 T3 comment/documentation extraction (in-memory prototype):
 * tier-honest lexical extraction of comment and documentation facts.
 *
 * This is a bounded lexical scanner, NOT an AST pass: it knows each
 * supported language's comment syntax (line/block markers, JSDoc-style
 * `/** *\/` blocks, Rustdoc `///`/`//!`, Python docstrings, Ruby `=begin`,
 * Lua long comments, Pascal brace/star blocks, Erlang `%`, XML/properties
 * textual forms, …) and skips string literals for the common string
 * families so comment markers inside strings are never facts. Associations
 * are derived only from supplied declaration ranges (leading comment →
 * following declaration with no blank-line gap, inline comment → enclosing
 * declaration range, Python docstring → enclosing def / file).
 *
 * Honesty contract:
 * - Tier is `lexer-associated` when an association above was derived from
 *   supplied declaration ranges, `lexer-unattached` when none applies, and
 *   `textual-partial` for textual languages (xml/properties/yaml/liquid/
 *   twig) which NEVER fabricate symbol associations.
 * - Comment facts carry `satisfiesStructuralCoverage: false` on every fact:
 *   they never satisfy structural code/coverage claims, regardless of tier.
 * - Extraction never throws: caps apply (fact count, text length, source
 *   size), unterminated blocks become truncated facts plus a limit, and
 *   unsupported languages yield no facts.
 *
 * No filesystem, no dependencies, no persistence (ADR-0018 in-memory first).
 */

import type { SyntaxRange } from "./syntax.ts";
import { syntaxGrammarForPath } from "./syntax.ts";
import { multilangGrammarForPath } from "./syntax-multilang.ts";

export const COMMENT_MAX_FACTS = 2_000;
export const COMMENT_MAX_TEXT_CHARS = 4_096;
export const COMMENT_MAX_SOURCE_CHARS = 1024 * 1024;
export const COMMENT_CACHE_MAX_ENTRIES = 512;

export type CommentFactKind = "documentation" | "comment" | "file-header" | "text-unit";
export type CommentTier = "lexer-associated" | "lexer-unattached" | "textual-partial";
export type CommentAssociation = "declaration" | "enclosing-declaration" | "file" | "unattached" | "text-unit";

export interface CommentTag {
  readonly label: string;
  /** Tag payload: issue reference text, TODO remainder (≤120 chars), or doc-tag name. */
  readonly value?: string;
}

export interface CommentDeclarationInput {
  readonly name: string | null;
  readonly kind?: string;
  readonly range: SyntaxRange;
  readonly signature?: string;
}

export interface CommentFact {
  readonly path: string;
  readonly language: string;
  readonly kind: CommentFactKind;
  /** Scanner style: `line`, `block`, `jsdoc`, `rustdoc`, `docstring`, … */
  readonly style: string;
  /** Comment text with markers (and JSDoc leading `*`) stripped; never the raw delimiters. */
  readonly text: string;
  readonly range: SyntaxRange;
  readonly tier: CommentTier;
  readonly association: CommentAssociation;
  readonly associatedSymbol: string | null;
  readonly associatedKind: string | null;
  readonly associatedRange: SyntaxRange | null;
  readonly tags: readonly CommentTag[];
  readonly truncated: boolean;
  /** Always false: comment facts never satisfy structural coverage (ADR-0018). */
  readonly satisfiesStructuralCoverage: false;
  readonly provenance: "comment-lexical";
}

export interface ExtractCommentFactsInput {
  readonly path: string;
  readonly content: string;
  /** Caller-supplied grammar/language override; defaults to path-derived. */
  readonly language?: string | null;
  readonly declarations?: readonly CommentDeclarationInput[];
  readonly maxFacts?: number;
  readonly maxTextChars?: number;
}

export interface ExtractCommentFactsResult {
  readonly facts: readonly CommentFact[];
  readonly limits: readonly string[];
  readonly truncated: boolean;
}

// ---------------------------------------------------------------------------
// Per-language conventions
// ---------------------------------------------------------------------------

type StringFamily = "c" | "python" | "ruby" | "lua" | "bash" | "pascal" | "quote";

interface Convention {
  readonly id: string;
  readonly line: readonly string[];
  /** Line markers that mark documentation (///, //!, ---). */
  readonly docLine: readonly string[];
  readonly block: readonly (readonly [string, string])[];
  readonly nestedBlock?: boolean;
  readonly strings: StringFamily;
  readonly pythonDocstring?: boolean;
  readonly rubyBlock?: boolean;
  readonly textual?: boolean;
}

const C_LIKE: Convention = {
  id: "c-like",
  line: ["//"], docLine: ["///", "//!", "//!!"],
  block: [["/*", "*/"]], strings: "c",
};
const HASH: Convention = { id: "hash", line: ["#"], docLine: [], block: [], strings: "quote" };

const BY_GRAMMAR: Readonly<Record<string, Convention>> = Object.freeze({
  javascript: C_LIKE, typescript: C_LIKE,
  python: { id: "python", line: ["#"], docLine: [], block: [], strings: "python", pythonDocstring: true },
  rust: { ...C_LIKE, id: "rust", nestedBlock: true },
  go: C_LIKE, java: C_LIKE, c: C_LIKE, cpp: C_LIKE, csharp: C_LIKE,
  php: { id: "php", line: ["//", "#"], docLine: ["///", "//!", "//!!"], block: [["/*", "*/"]], strings: "c" },
  ruby: { id: "ruby", line: ["#"], docLine: [], block: [], strings: "ruby", rubyBlock: true },
  lua: { id: "lua", line: ["--"], docLine: ["---"], block: [["--[[", "]]"], ["--[==[", "]==]"]], strings: "lua" },
  luau: { id: "lua", line: ["--"], docLine: ["---"], block: [["--[[", "]]"], ["--[==[", "]==]"]], strings: "lua" },
  bash: { ...HASH, id: "bash", strings: "bash" },
  swift: C_LIKE, kotlin: C_LIKE, scala: C_LIKE, dart: C_LIKE, arkts: C_LIKE,
  solidity: C_LIKE, objc: C_LIKE, cfscript: C_LIKE,
  pascal: { id: "pascal", line: ["//"], docLine: ["///"], block: [["{", "}"], ["(*", "*)"]], strings: "pascal" },
  erlang: { id: "erlang", line: ["%"], docLine: ["%%"], block: [], strings: "quote" },
  r: HASH,
  nix: { id: "nix", line: ["#"], docLine: [], block: [["/*", "*/"]], strings: "quote" },
  terraform: { id: "terraform", line: ["//", "#"], docLine: ["///"], block: [["/*", "*/"]], strings: "quote" },
  cobol: { id: "cobol", line: ["*>"], docLine: [], block: [], strings: "quote" },
  cfml: { id: "cfml", line: [], docLine: [], block: [["<!---", "--->"], ["<!--", "-->"]], strings: "quote", textual: true },
  cfquery: { id: "xml", line: [], docLine: [], block: [["<!--", "-->"]], strings: "quote", textual: true },
  xml: { id: "xml", line: [], docLine: [], block: [["<!--", "-->"]], strings: "quote", textual: true },
  vue: { ...C_LIKE, id: "sfc", block: [["/*", "*/"], ["<!--", "-->"]] },
  svelte: { ...C_LIKE, id: "sfc", block: [["/*", "*/"], ["<!--", "-->"]] },
  astro: { ...C_LIKE, id: "sfc", block: [["/*", "*/"], ["<!--", "-->"]] },
  razor: { ...C_LIKE, id: "razor", block: [["/*", "*/"], ["@*", "*@"]] },
  properties: { id: "properties", line: ["#", "!"], docLine: [], block: [], strings: "quote", textual: true },
  yaml: { ...HASH, id: "yaml", textual: true },
  liquid: { id: "liquid", line: [], docLine: [], block: [["<!--", "-->"], ["{% comment %}", "{% endcomment %}"]], strings: "quote", textual: true },
  twig: { id: "twig", line: [], docLine: [], block: [["<!--", "-->"], ["{#", "#}"]], strings: "quote", textual: true },
});

/** Convention/language id for a path, or null when no comment syntax is modelled (e.g. JSON). */
export function commentLanguageForPath(path: string): string | null {
  const grammar = syntaxGrammarForPath(path) !== null
    ? (syntaxGrammarForPath(path) === "JavaScript" ? "javascript" : "typescript")
    : multilangGrammarForPath(path);
  if (grammar === null) return null;
  const convention = BY_GRAMMAR[grammar];
  return convention === undefined ? null : grammar;
}

// ---------------------------------------------------------------------------
// Ranges
// ---------------------------------------------------------------------------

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

function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let at = source.indexOf("\n"); at !== -1; at = source.indexOf("\n", at + 1)) starts.push(at + 1);
  return starts;
}

function makeRangeFn(source: string): (start: number, end: number) => SyntaxRange {
  const lineStarts = lineStartsOf(source);
  const bytePrefix = bytePrefixByUtf16(source);
  const lineAt = (index: number): number => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high + 1) / 2);
      if ((lineStarts[mid] as number) <= index) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  return (startRaw, endRaw) => {
    const startUtf16 = Math.max(0, Math.min(source.length, Math.floor(startRaw)));
    const endUtf16 = Math.max(startUtf16, Math.min(source.length, Math.floor(endRaw)));
    const sLine = lineAt(startUtf16);
    const eLine = lineAt(endUtf16);
    return {
      startLine: sLine + 1, endLine: eLine + 1,
      startColumnUtf16: startUtf16 - (lineStarts[sLine] as number),
      endColumnUtf16: endUtf16 - (lineStarts[eLine] as number),
      startUtf16, endUtf16,
      startByte: bytePrefix[startUtf16] as number, endByte: bytePrefix[endUtf16] as number,
    };
  };
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

const INLINE_TAG = /\b(TODO|FIXME|XXX|HACK|NOTE)\b[ \t]*[:\-]?[ \t]*([^\n]*)/g;
// Issue refs only: `#<n>` and the explicit `GH-<n>` prefix, at a valid
// boundary (start, whitespace or punctuation before; never a word char
// glued on either side). Bare `LETTERS-<digit>` tokens such as UTF-8 or
// ISO-8859 are NOT issue refs and must never be labelled as such. A
// leading `\b` before `#` can never match (both sides are non-word), so
// the boundary is spelled out with a lookbehind instead.
const ISSUE_REF = /(?<![\p{L}\p{N}_])(?:GH-\d+|#\d+)(?![\p{L}\p{N}_])/gu;
const DOC_TAG = /(?:^|\n)[ \t]*\*?[ \t]*@([A-Za-z][A-Za-z0-9_-]*)\b/g;

export function extractCommentTags(text: string): readonly CommentTag[] {
  const tags: CommentTag[] = [];
  const seen = new Set<string>();
  const push = (label: string, value?: string): void => {
    const key = `${label}\0${value ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    tags.push(value === undefined || value === "" ? { label } : { label, value: value.slice(0, 120) });
  };
  for (const m of text.matchAll(INLINE_TAG)) push(m[1] as string, (m[2] ?? "").trim());
  for (const m of text.matchAll(ISSUE_REF)) push("issue-ref", m[0]);
  for (const m of text.matchAll(DOC_TAG)) push(m[1] as string);
  return tags;
}

// ---------------------------------------------------------------------------
// Scanner
// ---------------------------------------------------------------------------

interface RawFact {
  start: number;
  end: number;
  style: string;
  documentation: boolean;
  text: string;
  truncated: boolean;
  /** Python docstrings only: start-of-line standalone string token. */
  docstring?: boolean;
}

function cleanBlockText(inner: string, jsdoc: boolean): string {
  const lines = inner.split("\n");
  const cleaned = lines.map((line, idx) => {
    let l = line;
    if (jsdoc || idx > 0) l = l.replace(/^[ \t]*\*[ \t]?/, "");
    return l;
  });
  return cleaned.join("\n").trim();
}

function cleanLineText(rest: string): string {
  return rest.startsWith(" ") ? rest.slice(1) : rest;
}

/** Consumes a quoted string starting at i; returns the index past the closing quote (or EOF). */
function consumeString(content: string, i: number, family: StringFamily): number {
  const n = content.length;
  const quote = content[i] as string;
  // Lua long strings [[ ... ]]
  if (family === "lua" && quote === "[" && content[i + 1] === "[") {
    const close = content.indexOf("]]", i + 2);
    return close === -1 ? n : close + 2;
  }
  if (quote === "'" && content[i + 1] === "'" && family === "quote") {
    const close = content.indexOf("''", i + 2);
    return close === -1 ? n : close + 2;
  }
  let j = i + 1;
  while (j < n) {
    const ch = content[j] as string;
    if (family === "pascal" && ch === "'" && content[j + 1] === "'") { j += 2; continue; }
    if (family !== "pascal" && ch === "\\") { j += 2; continue; }
    if (ch === quote) return j + 1;
    if (ch === "\n" && quote !== "`") return j; // unterminated single-line string: stop at EOL
    j += 1;
  }
  return n;
}

function isStringStart(content: string, i: number, family: StringFamily): boolean {
  const ch = content[i] as string;
  if (family === "c") return ch === '"' || ch === "'" || ch === "`";
  if (family === "python") return ch === '"' || ch === "'";
  if (family === "ruby" || family === "quote" || family === "bash" || family === "pascal") return ch === '"' || ch === "'";
  if (family === "lua") return ch === '"' || ch === "'" || (ch === "[" && content[i + 1] === "[");
  return false;
}

function scanRaw(content: string, convention: Convention, limits: string[]): { readonly raw: RawFact[]; readonly truncated: boolean } {
  const raw: RawFact[] = [];
  const n = content.length;
  const blocks = [...convention.block].sort((a, b) => b[0].length - a[0].length);
  const lines = [...convention.line, ...convention.docLine.filter((m) => !convention.line.includes(m))]
    .sort((a, b) => b.length - a.length);
  let truncated = false;
  let i = 0;
  const atLineStart = (idx: number): boolean => {
    let j = idx - 1;
    while (j >= 0 && content[j] !== "\n") {
      const c = content[j] as string;
      if (c !== " " && c !== "\t" && c !== "\r") return false;
      j -= 1;
    }
    return true;
  };
  while (i < n) {
    // Ruby =begin block (must be at line start)
    if (convention.rubyBlock === true && content.startsWith("=begin", i) && atLineStart(i)) {
      const endMarker = content.indexOf("\n=end", i + 6);
      const end = endMarker === -1 ? n : endMarker + 5;
      raw.push({
        start: i, end, style: "ruby-block", documentation: false,
        text: content.slice(i + 6, endMarker === -1 ? n : endMarker).trim(),
        truncated: endMarker === -1,
      });
      if (endMarker === -1) { truncated = true; limits.push("comment-unterminated-block:ruby =begin without =end"); }
      i = end;
      continue;
    }
    // Python triple-quoted strings: docstring candidates when standalone on their lines
    if (convention.pythonDocstring === true && (content.startsWith('"""', i) || content.startsWith("'''", i))) {
      const delim = content.slice(i, i + 3);
      const close = content.indexOf(delim, i + 3);
      const end = close === -1 ? n : close + 3;
      const beforeOk = atLineStart(i);
      const afterIdx = end;
      let afterOk = afterIdx >= n || content[afterIdx] === "\n" || content[afterIdx] === "\r";
      if (!afterOk) {
        // allow trailing comment/whitespace to EOL
        const eol = content.indexOf("\n", afterIdx);
        const tail = content.slice(afterIdx, eol === -1 ? n : eol);
        afterOk = /^[ \t\r]*$/.test(tail) || /^[ \t]*#/.test(tail);
      }
      if (beforeOk && afterOk && close !== -1) {
        raw.push({
          start: i, end, style: "docstring", documentation: true, docstring: true,
          text: content.slice(i + 3, close).trim(), truncated: false,
        });
      }
      i = end;
      continue;
    }
    // Block comments
    let matchedBlock = false;
    for (const [open, closeMark] of blocks) {
      if (!content.startsWith(open, i)) continue;
      const jsdoc = open === "/*" && (content.startsWith("/**", i) && !content.startsWith("/**/", i) || content.startsWith("/*!", i));
      let end: number;
      let innerEnd: number;
      let unterminatedBlock = false;
      if (convention.nestedBlock === true && open === "/*") {
        // Nested block comments (Rust): depth must return to zero. An
        // inner `*/` that only closes the inner block leaves the outer
        // block unterminated — that is a truncated fact plus a named
        // limit, never a silent swallow of the remaining source.
        let depth = 1;
        let j = i + 2;
        end = n; innerEnd = n;
        while (j < n) {
          if (content.startsWith("/*", j)) { depth += 1; j += 2; continue; }
          if (content.startsWith("*/", j)) {
            depth -= 1;
            if (depth === 0) { end = j + 2; innerEnd = j; break; }
            j += 2; continue;
          }
          j += 1;
        }
        if (depth > 0) unterminatedBlock = true;
      } else {
        const close = content.indexOf(closeMark, i + open.length);
        if (close === -1) { end = n; innerEnd = n; unterminatedBlock = true; }
        else { end = close + closeMark.length; innerEnd = close; }
      }
      const unterminated = unterminatedBlock;
      if (unterminated) { truncated = true; limits.push(`comment-unterminated-block:${open} at offset ${i}`); }
      raw.push({
        start: i, end,
        style: jsdoc ? "jsdoc" : open === "<!--" ? "xml-comment" : "block",
        documentation: jsdoc,
        text: cleanBlockText(content.slice(i + open.length, innerEnd), jsdoc),
        truncated: unterminated,
      });
      i = end;
      matchedBlock = true;
      break;
    }
    if (matchedBlock) continue;
    // Line comments (longest marker first so /// wins over //)
    let matchedLine = false;
    for (const marker of lines) {
      if (!content.startsWith(marker, i)) continue;
      const eol = content.indexOf("\n", i);
      const end = eol === -1 ? n : eol;
      const isDoc = convention.docLine.includes(marker);
      raw.push({
        start: i, end,
        style: isDoc ? "rustdoc" : "line",
        documentation: isDoc,
        text: cleanLineText(content.slice(i + marker.length, end).replace(/\r$/, "")),
        truncated: false,
      });
      i = end;
      matchedLine = true;
      break;
    }
    if (matchedLine) continue;
    if (isStringStart(content, i, convention.strings)) {
      i = consumeString(content, i, convention.strings);
      continue;
    }
    i += 1;
  }
  return { raw, truncated };
}

/** Merges adjacent single-newline line comments of the same style into one fact. */
function mergeLineFacts(content: string, raw: readonly RawFact[]): RawFact[] {
  const out: RawFact[] = [];
  for (const fact of raw) {
    const prev = out[out.length - 1];
    if (
      prev !== undefined && fact.style === prev.style && fact.style !== "block" && fact.style !== "jsdoc" &&
      fact.documentation === prev.documentation &&
      /^[ \t]*\n[ \t]*$/.test(content.slice(prev.end, fact.start))
    ) {
      out[out.length - 1] = {
        ...prev, end: fact.end,
        text: `${prev.text}\n${fact.text}`,
        truncated: prev.truncated || fact.truncated,
      };
      continue;
    }
    out.push(fact);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Association
// ---------------------------------------------------------------------------

function isBlankLineGap(gap: string): boolean {
  return /\n[ \t]*\n/.test(gap);
}

function isDecoratorOnlyGap(gap: string): boolean {
  const lines = gap.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  return lines.length > 0 && lines.every((l) => l.startsWith("@") || l.startsWith("#[") || l.startsWith("#!"));
}

function prefixIsOnlyCommentsOrBlank(content: string, before: number, raw: readonly RawFact[]): boolean {
  let rest = content.slice(0, before);
  for (const f of raw) {
    if (f.start >= before) break;
    rest = rest.replace(content.slice(f.start, Math.min(f.end, before)), "");
  }
  return /^[ \t\r\n]*$/.test(rest);
}

export function extractCommentFacts(input: ExtractCommentFactsInput): ExtractCommentFactsResult {
  const limits: string[] = [];
  try {
    const language = input.language ?? commentLanguageForPath(input.path);
    if (language === null) return { facts: [], limits, truncated: false };
    const convention = BY_GRAMMAR[language] ?? BY_GRAMMAR[commentLanguageForPath(input.path) ?? ""];
    if (convention === undefined) return { facts: [], limits, truncated: false };
    const content = typeof input.content === "string" ? input.content : "";
    if (content.length > COMMENT_MAX_SOURCE_CHARS) {
      return { facts: [], limits: [`comment-source-too-large:${input.path}`], truncated: true };
    }
    const maxFacts = input.maxFacts !== undefined && input.maxFacts >= 0 ? Math.floor(input.maxFacts) : COMMENT_MAX_FACTS;
    const maxText = input.maxTextChars !== undefined && input.maxTextChars >= 0 ? Math.floor(input.maxTextChars) : COMMENT_MAX_TEXT_CHARS;
    const rangeOf = makeRangeFn(content);
    const scanned = scanRaw(content, convention, limits);
    const merged = mergeLineFacts(content, scanned.raw);
    let truncated = scanned.truncated;
    const decls = [...(input.declarations ?? [])]
      .filter((d) => d.name !== null && d.name !== "")
      .sort((a, b) => a.range.startUtf16 - b.range.startUtf16);
    const facts: CommentFact[] = [];
    let capped = false;
    for (const item of merged) {
      if (facts.length >= maxFacts) {
        if (!capped) { capped = true; limits.push(`comment-facts-truncated:${input.path} at cap ${maxFacts}`); }
        truncated = true;
        continue;
      }
      let text = item.text;
      let factTruncated = item.truncated;
      if (text.length > maxText) { text = text.slice(0, maxText); factTruncated = true; truncated = true; }
      let association: CommentAssociation = "unattached";
      let associated: CommentDeclarationInput | null = null;
      let kind: CommentFactKind = item.documentation ? "documentation" : "comment";
      if (convention.textual === true) {
        association = "text-unit";
        kind = "text-unit";
      } else if (item.docstring === true) {
        const containing = decls.find((d) => item.start >= d.range.startUtf16 && item.start < d.range.endUtf16);
        if (containing !== undefined) {
          associated = containing;
          association = "enclosing-declaration";
        } else if (prefixIsOnlyCommentsOrBlank(content, item.start, merged)) {
          association = "file";
        }
      } else {
        const containing = decls
          .filter((d) => item.start >= d.range.startUtf16 && item.end <= d.range.endUtf16)
          .sort((a, b) => (a.range.endUtf16 - a.range.startUtf16) - (b.range.endUtf16 - b.range.startUtf16))[0];
        if (containing !== undefined) {
          associated = containing;
          association = "enclosing-declaration";
        } else {
          const following = decls.find((d) => d.range.startUtf16 >= item.end);
          if (following !== undefined) {
            const gap = content.slice(item.end, following.range.startUtf16);
            if (!isBlankLineGap(gap) && (gap.trim() === "" || isDecoratorOnlyGap(gap))) {
              associated = following;
              association = "declaration";
            }
          }
          if (associated === null && prefixIsOnlyCommentsOrBlank(content, item.start, merged)) {
            association = "file";
          }
        }
      }
      if (association === "file" && kind === "comment") kind = "file-header";
      const tier: CommentTier =
        association === "text-unit" ? "textual-partial"
        : association === "unattached" ? "lexer-unattached"
        : "lexer-associated";
      facts.push({
        path: input.path,
        language,
        kind,
        style: item.style,
        text,
        range: rangeOf(item.start, item.end),
        tier,
        association,
        associatedSymbol: associated?.name ?? null,
        associatedKind: associated?.kind ?? null,
        associatedRange: associated?.range ?? (association === "file" ? rangeOf(0, content.length) : null),
        tags: extractCommentTags(text),
        truncated: factTruncated,
        satisfiesStructuralCoverage: false,
        provenance: "comment-lexical",
      });
    }
    return { facts, limits: [...new Set(limits)], truncated };
  } catch (error) {
    return {
      facts: [],
      limits: [`comment-extraction-failure:${input.path}:${error instanceof Error ? error.message : String(error)}`],
      truncated: true,
    };
  }
}

/** Stable association-relevant key for a declaration list (cache key material). */
export function commentDeclarationsKey(declarations: readonly CommentDeclarationInput[]): string {
  return [...declarations]
    .sort((a, b) => a.range.startUtf16 - b.range.startUtf16)
    .map((d) => `${d.name ?? ""}:${d.kind ?? ""}:${d.range.startUtf16}-${d.range.endUtf16}`)
    .join(",");
}

// ---------------------------------------------------------------------------
// Persistence (existing content-addressed blob_facts store, ADR-0018 T3)
// ---------------------------------------------------------------------------

/** Parser identity under which comment facts are keyed in `blob_facts`. */
export const COMMENT_FACTS_PARSER = "cie-comments";
export const CIE_COMMENT_FACTS_PARSER = COMMENT_FACTS_PARSER;
/** Parser version for comment facts; bump when extraction/tier semantics change. */
export const COMMENT_FACTS_PARSER_VERSION = "v1";
export const CIE_COMMENT_FACTS_PARSER_VERSION = COMMENT_FACTS_PARSER_VERSION;

/** True for textual languages (xml/properties/yaml/…) whose facts are `textual-partial` text units. */
export function isTextualCommentLanguage(language: string): boolean {
  return BY_GRAMMAR[language]?.textual === true;
}

/**
 * `blob_facts` kind for one language's comment facts: language plus the tier
 * class every fact in the payload must carry (textual languages are never
 * lexer-associated; code languages are never textual-partial).
 */
export function commentFactsKind(language: string): string {
  return `comments:${language}:${isTextualCommentLanguage(language) ? "textual-partial" : "lexer"}`;
}

/** Persisted payload shape: the full extraction result plus the metadata it depends on. */
export interface StoredCommentFactsPayload {
  readonly language: string;
  readonly parserVersion: string;
  readonly byteLength: number;
  readonly utf16Length: number;
  readonly declarationsKey: string;
  readonly facts: readonly CommentFact[];
  readonly limits: readonly string[];
  readonly truncated: boolean;
}

/** Expectation a stored payload is validated/restored against for one current file. */
export interface CommentFactsRestoreExpectation {
  readonly language: string;
  readonly path: string;
  readonly byteLength: number;
  readonly utf16Length?: number;
  readonly declarationsKey?: string;
}

export function buildStoredCommentFactsPayload(input: {
  readonly language: string;
  readonly byteLength: number;
  readonly utf16Length: number;
  readonly declarationsKey: string;
  readonly result: ExtractCommentFactsResult;
}): StoredCommentFactsPayload {
  return {
    language: input.language,
    parserVersion: COMMENT_FACTS_PARSER_VERSION,
    byteLength: input.byteLength,
    utf16Length: input.utf16Length,
    declarationsKey: input.declarationsKey,
    facts: input.result.facts,
    limits: input.result.limits,
    truncated: input.result.truncated,
  };
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeIntValue(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isValidStoredRange(value: unknown): value is SyntaxRange {
  if (!isRecordValue(value)) return false;
  const { startLine, endLine, startColumnUtf16, endColumnUtf16, startUtf16, endUtf16, startByte, endByte } = value;
  if (![startLine, endLine, startColumnUtf16, endColumnUtf16, startUtf16, endUtf16, startByte, endByte].every(isNonNegativeIntValue)) return false;
  if ((startLine as number) < 1 || (endLine as number) < (startLine as number)) return false;
  if ((endUtf16 as number) < (startUtf16 as number) || (endByte as number) < (startByte as number)) return false;
  if (endLine === startLine && (endColumnUtf16 as number) < (startColumnUtf16 as number)) return false;
  return true;
}

const COMMENT_FACT_KINDS: ReadonlySet<string> = new Set(["documentation", "comment", "file-header", "text-unit"]);
const COMMENT_TIERS: ReadonlySet<string> = new Set(["lexer-associated", "lexer-unattached", "textual-partial"]);
const COMMENT_ASSOCIATIONS: ReadonlySet<string> = new Set(["declaration", "enclosing-declaration", "file", "unattached", "text-unit"]);
const TRUNCATION_LIMIT_MARKERS = ["comment-extraction-failure", "comment-source-too-large", "comment-unterminated-block", "comment-facts-truncated"] as const;

function isValidStoredCommentFact(value: unknown, language: string, textual: boolean, byteLength: number, utf16Length: number | undefined): value is CommentFact {
  if (!isRecordValue(value)) return false;
  if (typeof value["path"] !== "string" || value["path"] === "") return false;
  if (value["language"] !== language) return false;
  if (typeof value["kind"] !== "string" || !COMMENT_FACT_KINDS.has(value["kind"])) return false;
  if (typeof value["style"] !== "string" || value["style"] === "") return false;
  if (typeof value["text"] !== "string" || value["text"].length > COMMENT_MAX_TEXT_CHARS) return false;
  if (!isValidStoredRange(value["range"])) return false;
  const range = value["range"] as SyntaxRange;
  if (range.endByte > byteLength) return false;
  if (utf16Length !== undefined && range.endUtf16 > utf16Length) return false;
  if (typeof value["tier"] !== "string" || !COMMENT_TIERS.has(value["tier"])) return false;
  if (typeof value["association"] !== "string" || !COMMENT_ASSOCIATIONS.has(value["association"])) return false;
  if (value["satisfiesStructuralCoverage"] !== false) return false;
  if (value["provenance"] !== "comment-lexical") return false;
  if (typeof value["truncated"] !== "boolean") return false;
  if (!(value["associatedSymbol"] === null || (typeof value["associatedSymbol"] === "string" && value["associatedSymbol"] !== ""))) return false;
  if (!(value["associatedKind"] === null || (typeof value["associatedKind"] === "string" && value["associatedKind"] !== ""))) return false;
  if (!(value["associatedRange"] === null || isValidStoredRange(value["associatedRange"]))) return false;
  const associatedRange = value["associatedRange"] as SyntaxRange | null;
  if (associatedRange !== null) {
    if (associatedRange.endByte > byteLength) return false;
    if (utf16Length !== undefined && associatedRange.endUtf16 > utf16Length) return false;
  }
  if (!Array.isArray(value["tags"])) return false;
  for (const tag of value["tags"] as unknown[]) {
    if (!isRecordValue(tag)) return false;
    if (typeof tag["label"] !== "string" || tag["label"] === "") return false;
    if (tag["value"] !== undefined && (typeof tag["value"] !== "string" || (tag["value"] as string).length > 120)) return false;
  }
  // Tier/association/kind honesty: the three fields must agree, and textual
  // languages never carry lexer tiers (or fabricated associations).
  const tier = value["tier"] as string;
  const association = value["association"] as string;
  const kind = value["kind"] as string;
  if (textual) {
    if (tier !== "textual-partial" || association !== "text-unit" || kind !== "text-unit") return false;
    if (value["associatedSymbol"] !== null || value["associatedKind"] !== null || value["associatedRange"] !== null) return false;
  } else {
    if (tier === "textual-partial" || association === "text-unit" || kind === "text-unit") return false;
    if (association === "unattached") {
      if (tier !== "lexer-unattached" || value["associatedSymbol"] !== null || value["associatedKind"] !== null || value["associatedRange"] !== null) return false;
    } else if (association === "file") {
      if (tier !== "lexer-associated" || value["associatedSymbol"] !== null || associatedRange === null) return false;
    } else {
      if (tier !== "lexer-associated" || typeof value["associatedSymbol"] !== "string" || associatedRange === null) return false;
    }
  }
  return true;
}

/**
 * Structural + honesty validation of a stored comment-facts payload before
 * it may be served: language, tier class, byte/UTF-16 length, declarations
 * key, per-fact shape/bounds/tier-association consistency, fact/text caps
 * and truncation honesty. Parser-failure / truncated results are valid
 * (they persist AS failures); fabricated or mismatched facts are not.
 */
export function validateCommentFactsPayload(payload: unknown, expected: Omit<CommentFactsRestoreExpectation, "path">): StoredCommentFactsPayload | null {
  if (!isRecordValue(payload)) return null;
  if (payload["language"] !== expected.language) return null;
  if (payload["parserVersion"] !== undefined && payload["parserVersion"] !== COMMENT_FACTS_PARSER_VERSION) return null;
  if (!isNonNegativeIntValue(payload["byteLength"]) || payload["byteLength"] !== expected.byteLength) return null;
  if (!isNonNegativeIntValue(payload["utf16Length"])) return null;
  const utf16Length = payload["utf16Length"] as number;
  if (expected.utf16Length !== undefined && utf16Length !== expected.utf16Length) return null;
  if (typeof payload["declarationsKey"] !== "string") {
    if (expected.declarationsKey !== undefined) return null;
  } else if (expected.declarationsKey !== undefined && payload["declarationsKey"] !== expected.declarationsKey) {
    return null;
  }
  if (typeof payload["truncated"] !== "boolean") return null;
  if (!Array.isArray(payload["limits"]) || !payload["limits"].every((l) => typeof l === "string")) return null;
  if (!Array.isArray(payload["facts"]) || payload["facts"].length > COMMENT_MAX_FACTS) return null;
  const textual = isTextualCommentLanguage(expected.language);
  const facts = payload["facts"] as unknown[];
  let previousStart = -1;
  for (const fact of facts) {
    if (!isValidStoredCommentFact(fact, expected.language, textual, expected.byteLength, expected.utf16Length ?? utf16Length)) return null;
    const start = (fact as CommentFact).range.startUtf16;
    if (start < previousStart) return null;
    previousStart = start;
  }
  const anyFactTruncated = facts.some((f) => (f as CommentFact).truncated);
  if (anyFactTruncated && payload["truncated"] !== true) return null;
  if (payload["truncated"] !== true && (payload["limits"] as string[]).some((l) => TRUNCATION_LIMIT_MARKERS.some((m) => l.includes(m)))) return null;
  return payload as unknown as StoredCommentFactsPayload;
}

/**
 * Restores stored facts onto the CURRENT path (facts are content-addressed,
 * so the same bytes in another worktree/path reuse them verbatim) when the
 * payload validates against the requested language/length/declarations.
 */
export function restoreCommentFacts(payload: unknown, expected: CommentFactsRestoreExpectation): ExtractCommentFactsResult | null {
  const validated = validateCommentFactsPayload(payload, expected);
  if (validated === null) return null;
  return {
    facts: validated.facts.map((f) => ({ ...f, path: expected.path })),
    limits: validated.limits,
    truncated: validated.truncated,
  };
}

/** True when a freshly extracted result may be written to the store under this metadata. */
export function isPersistableCommentFacts(
  result: ExtractCommentFactsResult,
  meta: { readonly language: string; readonly byteLength: number; readonly utf16Length: number; readonly declarationsKey: string },
): boolean {
  return validateCommentFactsPayload(buildStoredCommentFactsPayload({ ...meta, result }), meta) !== null;
}

/**
 * Bounded in-memory cache keyed by (contentHash, declarationsKey): the same
 * bytes with different supplied declarations are different association
 * results and are never confused. Evicts oldest-first (insertion order).
 */
export class CommentFactCache {
  readonly #map = new Map<string, ExtractCommentFactsResult>();
  readonly #maxEntries: number;
  constructor(maxEntries: number = COMMENT_CACHE_MAX_ENTRIES) {
    this.#maxEntries = Math.max(0, Math.floor(maxEntries));
  }
  get size(): number { return this.#map.size; }
  clear(): void { this.#map.clear(); }
  getOrExtract(input: ExtractCommentFactsInput & { readonly contentHash: string }): ExtractCommentFactsResult {
    const key = `${input.contentHash}\0${commentDeclarationsKey(input.declarations ?? [])}\0${input.path}`;
    const hit = this.#map.get(key);
    if (hit !== undefined) return hit;
    const result = extractCommentFacts(input);
    if (this.#maxEntries > 0) {
      while (this.#map.size >= this.#maxEntries) {
        const oldest = this.#map.keys().next().value;
        if (oldest === undefined) break;
        this.#map.delete(oldest);
      }
      this.#map.set(key, result);
    }
    return result;
  }
}
