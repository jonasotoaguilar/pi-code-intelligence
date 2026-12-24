/**
 * Deterministic offline lexical code-evidence provider for the slice-0 arm.
 *
 * This is benchmark-only plumbing, not a production retriever: it scans the
 * case's in-memory files line by line, ranks exact/quoted and identifier
 * matches above definition-shaped lines, and returns `text-match` evidence
 * with confidence `inferred` (a lexical hit is never presented as verified
 * syntax, whatever the language tier of the corpus). No network, no model,
 * no CIE index, no filesystem access: the same files + query always yield
 * the same evidence in the same order.
 */

import { createHash } from "node:crypto";

import type { Evidence } from "../../contracts/evidence.ts";
import type { CodeEvidenceProvider } from "../../lib/intelligence/context/engine.ts";

export type CaseFiles = Readonly<Record<string, string>>;

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

const STOPWORDS = new Set([
  "the", "a", "an", "of", "in", "on", "is", "are", "does", "do", "how", "what", "who",
  "which", "where", "when", "calls", "call", "to", "from", "within", "gateway",
]);

/** Quoted literals in the query, without the quotes; empty when there are none. */
export function quotedLiterals(query: string): string[] {
  const out: string[] = [];
  for (const match of query.matchAll(/"([^"\n]+)"|'([^'\n]+)'/g)) {
    const value = match[1] ?? match[2];
    if (value !== undefined && value.length > 0) out.push(value);
  }
  return out;
}

/**
 * Search terms derived from a query: quoted literals first (exact), then
 * identifier-shaped tokens (including dotted `TokenStore.put` forms and
 * their parts), then remaining content words. Stopwords are dropped.
 */
export function searchTerms(query: string): { literals: string[]; terms: string[] } {
  const literals = quotedLiterals(query);
  const unquoted = query.replace(/"[^"\n]+"|'[^'\n]+'/g, " ");
  const terms: string[] = [];
  const seen = new Set<string>();
  const push = (term: string): void => {
    const key = term.toLowerCase();
    if (term.length < 2 || STOPWORDS.has(key) || seen.has(key)) return;
    seen.add(key);
    terms.push(term);
  };
  for (const match of unquoted.matchAll(/[A-Za-z_$][\w$]*(?:\.[\w$]+)*/g)) {
    push(match[0]);
    for (const part of match[0].split(".")) push(part);
  }
  for (const match of unquoted.matchAll(/[\w$-]{3,}/g)) push(match[0]);
  return { literals, terms };
}

const DEFINITION_SHAPE =
  /\b(function|class|interface|def|fn|func|public|private|protected|export|const|let|var|struct|enum|type|void|module|package)\b/;

interface ScoredLine {
  readonly file: string;
  readonly line: number;
  readonly text: string;
  readonly score: number;
}

export function rankLines(files: CaseFiles, query: string): ScoredLine[] {
  const { literals, terms } = searchTerms(query);
  if (literals.length === 0 && terms.length === 0) return [];
  const scored: ScoredLine[] = [];
  for (const file of Object.keys(files).sort()) {
    const lines = (files[file] ?? "").split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const text = lines[index] ?? "";
      if (text.trim().length === 0) continue;
      let score = 0;
      for (const literal of literals) {
        if (text.includes(literal)) score += 100;
      }
      for (const term of terms) {
        const word = new RegExp(`(?<![\\w$])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`);
        if (word.test(text)) score += 10;
        else if (text.includes(term)) score += 4;
      }
      if (score === 0) continue;
      if (DEFINITION_SHAPE.test(text)) score += 3;
      scored.push({ file, line: index + 1, text, score });
    }
  }
  scored.sort(
    (a, b) => b.score - a.score || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line),
  );
  return scored;
}

export interface LexicalProviderOptions {
  readonly revision?: string;
}

/** A `CodeEvidenceProvider` over a fixed in-memory file set. */
export function lexicalCodeProvider(files: CaseFiles, options: LexicalProviderOptions = {}): CodeEvidenceProvider {
  const hashes = new Map(Object.entries(files).map(([rel, content]) => [rel, sha256(content)]));
  const revision = options.revision ?? "slice0-lexical";
  return async (request) => {
    const query = request.term ?? request.query;
    const ranked = rankLines(files, query).slice(0, Math.max(1, request.limit));
    const evidence: Evidence[] = ranked.map((hit) => ({
      id: `lex:${hit.file}:${hit.line}`,
      kind: "text-match",
      mode: "literal",
      line: hit.line,
      preview: hit.text.trim().slice(0, 200),
      provenance: { provider: "context-eval-lexical", operation: "text-search", revision },
      // Lexical hits are inferred text matches, never verified-syntax claims.
      confidence: "inferred",
      freshness: "current",
      refs: [
        {
          workspaceId: "context-eval",
          relativePath: hit.file,
          contentHash: hashes.get(hit.file) ?? sha256(""),
          startLine: hit.line,
          endLine: hit.line,
        },
      ],
    }));
    return {
      status: "ok",
      evidence,
      completeness: "complete-within-scope",
      limits: [`lexical-provider:scanned=${String(Object.keys(files).length)}-files`],
      unresolved: [],
    };
  };
}
