/**
 * ADR-0018 T3 fielded lexical index (in-memory prototype): code-aware
 * tokenization plus a bounded fielded BM25-like index over CIE facts.
 *
 * Fields: name, signature, path, docs, comments, code. Scoring is classic
 * BM25 per field (idf × saturated tf / length norm) summed with frozen
 * per-field weights; callers may ablate a field by zeroing its weight
 * (see `ablateFieldWeights`) — the ablation surface tests and the parent
 * PR evaluation use. No embeddings, no models, no persistence.
 *
 * Honesty: this module ranks candidates only. It never upgrades a hit's
 * confidence; the provider labels lexical hits `inferred` with fielded
 * provenance, and comment documents are separate documents so a comment
 * match can never masquerade as the declaration it merely annotates.
 *
 * Bounds: document count, per-document terms and total terms capped;
 * truncation is reported in `stats`/`limits`, never hidden. Tokenizer
 * emits identifier pieces plus the joined compound, Unicode letters via
 * `\p{L}\p{N}` classes, camel/snake/kebab/qualified splitting, bounded
 * term length/count.
 */

export type LexicalField = "name" | "signature" | "path" | "docs" | "comments" | "code";

export const LEXICAL_FIELDS: readonly LexicalField[] = Object.freeze(["name", "signature", "path", "docs", "comments", "code"]);

/** Frozen default per-field weights (ablation baseline). Name dominates; code is the weakest field. */
export const DEFAULT_FIELD_WEIGHTS: Readonly<Record<LexicalField, number>> = Object.freeze({
  name: 8, docs: 4, signature: 3, comments: 3, path: 2, code: 1,
});

export const LEXICAL_DEFAULT_MAX_DOCUMENTS = 20_000;
export const LEXICAL_DEFAULT_MAX_TERMS_PER_DOCUMENT = 2_000;
export const LEXICAL_DEFAULT_MAX_TOTAL_TERMS = 400_000;
export const LEXICAL_DEFAULT_MAX_TERM_LENGTH = 64;

const STOPWORDS: ReadonlySet<string> = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "it", "its", "this", "that",
  "of", "to", "in", "on", "for", "with", "and", "or", "as", "at", "by", "from", "into",
  "when", "which", "how", "what", "who", "does", "do", "did", "can", "could", "should",
]);

export interface TokenizeOptions {
  readonly maxTerms?: number;
  readonly maxTermLength?: number;
  /** Drop the small English stopword set (prose fields/queries only; identifiers keep theirs). */
  readonly stopwords?: boolean;
  readonly minLength?: number;
}

function splitIdentifierPart(part: string): readonly string[] {
  // camelCase / PascalCase / acronym boundaries + letter↔digit boundaries, Unicode-aware enough:
  // transitions use simple character classes on the already-lowercased-or-not part.
  const pieces: string[] = [];
  let current = "";
  const flush = (): void => { if (current !== "") { pieces.push(current); current = ""; } };
  const chars = [...part];
  for (let idx = 0; idx < chars.length; idx += 1) {
    const ch = chars[idx] as string;
    const prev = idx > 0 ? (chars[idx - 1] as string) : "";
    const next = idx + 1 < chars.length ? (chars[idx + 1] as string) : "";
    const isUpper = /\p{Lu}/u.test(ch);
    const prevIsLowerOrDigit = prev !== "" && (/[\p{Ll}\p{Nd}]/u.test(prev));
    const prevIsUpper = prev !== "" && /\p{Lu}/u.test(prev);
    const nextIsLower = next !== "" && /\p{Ll}/u.test(next);
    const digitBoundary = (/\p{Nd}/u.test(ch) !== /\p{Nd}/u.test(prev)) && prev !== "" && /\p{L}/u.test(prev + ch);
    if (current !== "" && ((isUpper && prevIsLowerOrDigit) || (isUpper && prevIsUpper && nextIsLower) || digitBoundary)) {
      flush();
    }
    current += ch;
  }
  flush();
  return pieces;
}

/**
 * Code-aware tokenization: splits on anything that is not a Unicode
 * letter/number (`_`, `-`, `.`, `::`, `/`, whitespace, punctuation), then
 * camel/acronym/digit-splits each identifier part. Emits each piece
 * lowercased plus the joined compound (so `validateSessionToken` yields
 * `validate`, `session`, `token`, `validatesessiontoken`). Repeats are
 * preserved (term frequency) up to the caps.
 */
export function tokenizeCodeText(text: string, options: TokenizeOptions = {}): readonly string[] {
  const maxTerms = options.maxTerms ?? 2_000;
  const maxTermLength = options.maxTermLength ?? LEXICAL_DEFAULT_MAX_TERM_LENGTH;
  const minLength = options.minLength ?? 2;
  const dropStop = options.stopwords === true;
  if (typeof text !== "string" || text === "") return [];
  const out: string[] = [];
  const parts = text.split(/[^\p{L}\p{N}]+/u).filter((p) => p !== "");
  for (const part of parts) {
    if (out.length >= maxTerms) break;
    const lower = part.toLowerCase();
    const pieces = splitIdentifierPart(part).map((p) => p.toLowerCase());
    const emit = (term: string): void => {
      if (out.length >= maxTerms) return;
      if (term.length > maxTermLength) term = term.slice(0, maxTermLength);
      if (term.length < minLength) return;
      if (dropStop && STOPWORDS.has(term)) return;
      out.push(term);
    };
    if (pieces.length > 1) {
      emit(lower);
      for (const piece of pieces) emit(piece);
    } else {
      emit(lower);
    }
  }
  return out;
}

/** Returns a copy of `base` (or the frozen defaults) with the named fields ablated to weight 0. */
export function ablateFieldWeights(
  base: Partial<Record<LexicalField, number>> | undefined,
  ...fields: readonly LexicalField[]
): Record<LexicalField, number> {
  const weights: Record<LexicalField, number> = { ...DEFAULT_FIELD_WEIGHTS, ...(base ?? {}) };
  for (const field of fields) weights[field] = 0;
  return weights;
}

export function resolveFieldWeights(overrides?: Partial<Record<LexicalField, number>>): Record<LexicalField, number> {
  const weights: Record<LexicalField, number> = { ...DEFAULT_FIELD_WEIGHTS };
  if (overrides !== undefined) {
    for (const field of LEXICAL_FIELDS) {
      const value = overrides[field];
      if (value !== undefined && Number.isFinite(value) && value >= 0) weights[field] = value;
    }
  }
  return weights;
}

// ---------------------------------------------------------------------------
// Query routing
// ---------------------------------------------------------------------------

export type LexicalQueryClass = "code-shaped" | "explanatory";

const TAG_QUERY = /\b(TODO|FIXME|XXX|HACK)\b/i;
const QUESTION_WORD = /\b(which|how|what|who|where|when|why|does|do|did|can|could|should)\b/i;

/**
 * Routes a query the way ADR-0018 requires: explanatory/prose/tag queries
 * may consult docs+comments fields; code-shaped queries (a single
 * identifier-ish token — camel/snake/kebab/qualified/dotted — or a short
 * identifier phrase) stay on the structural path and pay no comment noise.
 */
export function classifyLexicalQuery(query: string): LexicalQueryClass {
  const q = typeof query === "string" ? query.trim() : "";
  if (q === "") return "code-shaped";
  if (TAG_QUERY.test(q)) return "explanatory";
  if (QUESTION_WORD.test(q)) return "explanatory";
  if (/\s/.test(q)) {
    // Any whitespace-separated phrase is prose in practice ("session
    // expiry"): a symbol lookup never contains a space, and the
    // provider only appends lexical candidates after structural ones, so
    // an identifier phrase still gets its structural answer first.
    return "explanatory";
  }
  return "code-shaped";
}

// ---------------------------------------------------------------------------
// Index
// ---------------------------------------------------------------------------

export interface LexicalDocumentInput {
  readonly id: string;
  readonly path: string;
  readonly name?: string;
  readonly kind?: string;
  readonly signature?: string;
  readonly docs?: string;
  readonly comments?: string | readonly string[];
  readonly code?: string;
  /** Caller metadata echoed on hits (e.g. comment tier / association). */
  readonly tier?: string;
  readonly range?: { readonly startLine: number; readonly endLine: number; readonly startUtf16: number };
  readonly contentHash?: string;
}

export interface LexicalFieldHit {
  readonly field: LexicalField;
  readonly score: number;
  readonly terms: readonly string[];
}

export interface LexicalHit {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly kind: string;
  readonly score: number;
  readonly fieldScores: Partial<Record<LexicalField, number>>;
  readonly matchedFields: readonly LexicalField[];
  readonly tier?: string;
  readonly range?: LexicalDocumentInput["range"];
  readonly doc: LexicalDocumentInput;
}

export interface FieldedLexicalStats {
  readonly documents: number;
  readonly duplicatesSkipped: number;
  readonly terms: number;
  readonly truncated: boolean;
}

export interface FieldedLexicalIndexOptions {
  readonly maxDocuments?: number;
  readonly maxTermsPerDocument?: number;
  readonly maxTotalTerms?: number;
  readonly weights?: Partial<Record<LexicalField, number>>;
}

export interface LexicalSearchOptions {
  readonly limit?: number;
  readonly weights?: Partial<Record<LexicalField, number>>;
  /** Restrict scoring to these fields (others contribute 0). */
  readonly fields?: readonly LexicalField[];
}

interface IndexedDoc {
  readonly doc: LexicalDocumentInput;
  readonly lengths: Partial<Record<LexicalField, number>>;
  /** term → field → tf */
  readonly terms: ReadonlyMap<string, Partial<Record<LexicalField, number>>>;
}

export interface FieldedLexicalIndex {
  readonly stats: FieldedLexicalStats;
  readonly limits: readonly string[];
  readonly weights: Readonly<Record<LexicalField, number>>;
  search(query: string, options?: LexicalSearchOptions): readonly LexicalHit[];
}

const BM25_K1 = 1.2;
const BM25_B = 0.75;

function fieldText(doc: LexicalDocumentInput, field: LexicalField): string {
  switch (field) {
    case "name": return doc.name ?? "";
    case "signature": return doc.signature ?? "";
    case "path": return doc.path ?? "";
    case "docs": return doc.docs ?? "";
    case "comments": return typeof doc.comments === "string" ? doc.comments : (doc.comments?.join("\n") ?? "");
    case "code": return doc.code ?? "";
  }
}

export function createFieldedLexicalIndex(
  documents: readonly LexicalDocumentInput[],
  options: FieldedLexicalIndexOptions = {},
): FieldedLexicalIndex {
  const limits: string[] = [];
  const maxDocuments = options.maxDocuments !== undefined && options.maxDocuments >= 0 ? Math.floor(options.maxDocuments) : LEXICAL_DEFAULT_MAX_DOCUMENTS;
  const maxTermsPerDoc = options.maxTermsPerDocument !== undefined && Number.isFinite(options.maxTermsPerDocument) && options.maxTermsPerDocument >= 0
    ? Math.floor(options.maxTermsPerDocument)
    : LEXICAL_DEFAULT_MAX_TERMS_PER_DOCUMENT;
  const maxTotalTerms = options.maxTotalTerms ?? LEXICAL_DEFAULT_MAX_TOTAL_TERMS;
  const capTermLength = LEXICAL_DEFAULT_MAX_TERM_LENGTH;
  const weights = resolveFieldWeights(options.weights);

  const seenIds = new Set<string>();
  const seenHashes = new Map<string, string>();
  const indexed: IndexedDoc[] = [];
  let duplicatesSkipped = 0;
  let totalTerms = 0;
  let truncated = false;

  for (const doc of documents ?? []) {
    if (typeof doc !== "object" || doc === null || typeof doc.id !== "string" || doc.id === "") continue;
    if (seenIds.has(doc.id)) { duplicatesSkipped += 1; continue; }
    if (doc.contentHash !== undefined && seenHashes.has(doc.contentHash)) { duplicatesSkipped += 1; continue; }
    seenIds.add(doc.id);
    if (doc.contentHash !== undefined) seenHashes.set(doc.contentHash, doc.id);
    if (indexed.length >= maxDocuments) {
      if (!truncated) limits.push(`fielded-lexical documents truncated at cap ${maxDocuments}`);
      truncated = true;
      continue;
    }
    const terms = new Map<string, Partial<Record<LexicalField, number>>>();
    const lengths: Partial<Record<LexicalField, number>> = {};
    let docTerms = 0;
    // maxTermsPerDocument is a DOCUMENT-total cap consumed in the fixed
    // LEXICAL_FIELDS order, not a per-field cap: tokenize one past the
    // remaining budget so overflow is detected, then slice it off.
    let remainingTerms = maxTermsPerDoc;
    let docTruncated = false;
    for (const field of LEXICAL_FIELDS) {
      const isProse = field === "docs" || field === "comments";
      let tokens = tokenizeCodeText(fieldText(doc, field), {
        maxTerms: remainingTerms + 1,
        maxTermLength: capTermLength,
        stopwords: isProse,
      });
      if (tokens.length > remainingTerms) {
        docTruncated = true;
        tokens = tokens.slice(0, remainingTerms);
      }
      lengths[field] = tokens.length;
      docTerms += tokens.length;
      remainingTerms -= tokens.length;
      for (const token of tokens) {
        let entry = terms.get(token);
        if (entry === undefined) { entry = {}; terms.set(token, entry); }
        entry[field] = (entry[field] ?? 0) + 1;
      }
    }
    if (docTruncated) {
      truncated = true;
      limits.push(`fielded-lexical terms truncated at maxTermsPerDocument:${maxTermsPerDoc}`);
    }
    if (totalTerms + docTerms > maxTotalTerms) {
      if (!truncated) limits.push(`fielded-lexical terms truncated at cap ${maxTotalTerms}`);
      truncated = true;
      continue;
    }
    totalTerms += docTerms;
    indexed.push({ doc, lengths, terms });
  }

  const n = indexed.length;
  // Per-field document frequency and average length.
  const df = new Map<string, Partial<Record<LexicalField, number>>>();
  const avgLen: Partial<Record<LexicalField, number>> = {};
  for (const field of LEXICAL_FIELDS) {
    let sum = 0;
    let docsWith = 0;
    void docsWith;
    for (const d of indexed) sum += d.lengths[field] ?? 0;
    avgLen[field] = n === 0 ? 0 : sum / n;
  }
  for (const d of indexed) {
    for (const [term, entry] of d.terms) {
      let rec = df.get(term);
      if (rec === undefined) { rec = {}; df.set(term, rec); }
      for (const field of LEXICAL_FIELDS) {
        if ((entry[field] ?? 0) > 0) rec[field] = (rec[field] ?? 0) + 1;
      }
    }
  }
  const idf = (term: string, field: LexicalField): number => {
    const freq = df.get(term)?.[field] ?? 0;
    if (freq === 0 || n === 0) return 0;
    return Math.log(1 + (n - freq + 0.5) / (freq + 0.5));
  };

  const search = (query: string, searchOptions: LexicalSearchOptions = {}): readonly LexicalHit[] => {
    const q = typeof query === "string" ? query.trim() : "";
    if (q === "" || n === 0) return [];
    const limit = searchOptions.limit !== undefined && searchOptions.limit >= 0 ? Math.floor(searchOptions.limit) : 20;
    if (limit === 0) return [];
    const activeWeights = resolveFieldWeights(searchOptions.weights ?? weights);
    const allowed = searchOptions.fields !== undefined ? new Set(searchOptions.fields) : null;
    const rawTokens = tokenizeCodeText(q, { maxTerms: 64, maxTermLength: capTermLength });
    const queryTerms = [...new Set(rawTokens.filter((t) => !STOPWORDS.has(t) || t.length > 3))];
    // Identifier-shaped terms (camel/snake) survive stopword filtering via
    // pieces; prose stopwords were already handled by length/term set above.
    if (queryTerms.length === 0) return [];
    const hits: LexicalHit[] = [];
    for (const entry of indexed) {
      const fieldScores: Partial<Record<LexicalField, number>> = {};
      const matched = new Set<LexicalField>();
      let score = 0;
      for (const term of queryTerms) {
        const tfEntry = entry.terms.get(term);
        if (tfEntry === undefined) continue;
        for (const field of LEXICAL_FIELDS) {
          if (allowed !== null && !allowed.has(field)) continue;
          const weight = activeWeights[field];
          if (weight <= 0) continue;
          const tf = tfEntry[field] ?? 0;
          if (tf <= 0) continue;
          const avg = avgLen[field] ?? 0;
          const len = entry.lengths[field] ?? 0;
          const norm = avg > 0 ? 1 - BM25_B + BM25_B * (len / avg) : 1;
          const denom = tf + BM25_K1 * norm;
          const part = weight * idf(term, field) * ((tf * (BM25_K1 + 1)) / denom);
          if (part <= 0) continue;
          fieldScores[field] = (fieldScores[field] ?? 0) + part;
          score += part;
          matched.add(field);
        }
      }
      if (score <= 0) continue;
      hits.push({
        id: entry.doc.id,
        path: entry.doc.path,
        name: entry.doc.name ?? "",
        kind: entry.doc.kind ?? "",
        score,
        fieldScores,
        matchedFields: LEXICAL_FIELDS.filter((f) => matched.has(f)),
        ...(entry.doc.tier !== undefined ? { tier: entry.doc.tier } : {}),
        ...(entry.doc.range !== undefined ? { range: entry.doc.range } : {}),
        doc: entry.doc,
      });
    }
    hits.sort((a, b) =>
      b.score - a.score ||
      a.path.localeCompare(b.path) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
    );
    return hits.slice(0, limit);
  };

  return {
    stats: { documents: n, duplicatesSkipped, terms: totalTerms, truncated },
    limits: [...new Set(limits)],
    weights,
    search,
  };
}

/** Convenience: build + search in one call (bounded by the same caps). */
export function searchFieldedLexical(
  index: FieldedLexicalIndex,
  query: string,
  options?: LexicalSearchOptions,
): readonly LexicalHit[] {
  return index.search(query, options);
}
