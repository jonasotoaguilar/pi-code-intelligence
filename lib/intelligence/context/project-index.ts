/**
 * Project documentation index + deterministic Rules Resolver (ADR-0019 T4, P3).
 *
 * In-memory only: bounded discovery over Markdown/MDX/reStructuredText/
 * AsciiDoc/text docs, a heading-aware chunker (headings, paragraphs, tables,
 * fenced code blocks), content-hash dedupe, and fielded BM25-like lexical
 * search over heading/path/body fields. No persistent store, no network, no
 * model — lexical ranking is used for *descriptive* documents only. Rules
 * resolution is deterministic (nearest scope wins, explicit tie-breaks) and
 * never BM25: explicit instruction files (AGENTS.md/CLAUDE.md/
 * .github/muse-instructions.md/docs/rules) are authoritative project
 * instructions; README/ADR/docs are descriptive documents and are excluded
 * from mandatory rules by default. This module only *returns* additional
 * context; it never overrides host/system instructions — the parent wiring
 * decides delivery, and rendered rules carry that boundary in their header.
 *
 * Freshness is caller-supplied: an index built under a workspace fingerprint
 * (see project-wiring `gitFingerprint`/`projectFingerprint`) is fresh only
 * under that same fingerprint. The bounded cache mirrors that keying.
 */

import { lstat, readdir, readFile } from "node:fs/promises";
import { basename, join, relative } from "node:path";

import type { RequestContext } from "../../../contracts/workspace.ts";
import { sha256Hex } from "../../storage/hash.ts";
import { comparePaths, isIgnoredDirectory } from "../../providers/knowledge/policy.ts";
import { resolveReadablePath } from "../../workspace/scope.ts";
import { isSensitiveFile } from "../../workspace/sensitive.ts";
import { isDecodableText } from "../../workspace/source.ts";
import type { ProjectContextOutcome, ProjectDocKind } from "./project.ts";

/* -------------------------------------------------------------------------- */
/* Tokenization (self-contained; T3 fielded index may replace this later)     */
/* -------------------------------------------------------------------------- */

/** Code-aware lowercase tokens: camelCase/snake/kebab/qualified splits, unicode letters+digits. */
export function tokenizeLexical(text: string): readonly string[] {
  const spaced = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  const matches = spaced.toLowerCase().match(/[\p{L}\p{N}]+(?:\.[\p{L}\p{N}]+)*/gu) ?? [];
  const out: string[] = [];
  for (const m of matches) {
    for (const part of m.split(".")) {
      if (part.length >= 2) out.push(part);
    }
  }
  return out;
}

function termCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of tokenizeLexical(text)) counts.set(t, (counts.get(t) ?? 0) + 1);
  return counts;
}

/* Precomputed BM25 statistics (S54): built once per index, keyed by the
   index object itself (WeakMap — follows the index lifecycle, no separate
   global cache). `builds` exposes the build count for tests/observability. */
interface PreparedDoc {
  readonly chunk: DocChunk;
  readonly counts: readonly [Map<string, number>, Map<string, number>, Map<string, number>];
  readonly lengths: readonly [number, number, number];
}
interface PreparedIndex {
  readonly docs: readonly PreparedDoc[];
  readonly fields: readonly { readonly weight: number; readonly df: ReadonlyMap<string, number>; readonly avgLen: number }[];
  readonly fileByPath: ReadonlyMap<string, IndexedDocFile>;
  builds: number;
}
const preparedByIndex = new WeakMap<ProjectDocIndex, PreparedIndex>();
const bmLength = (m: ReadonlyMap<string, number>): number => { let n = 0; for (const v of m.values()) n += v; return n; };
function prepareBm25(searchChunks: readonly DocChunk[], files: readonly IndexedDocFile[]): PreparedIndex {
  const docs: PreparedDoc[] = searchChunks.map((chunk) => {
    const counts: [Map<string, number>, Map<string, number>, Map<string, number>] = [
      termCounts(chunk.headingPath.join(" ")),
      termCounts(chunk.path),
      termCounts(chunk.text),
    ];
    return { chunk, counts, lengths: [bmLength(counts[0]), bmLength(counts[1]), bmLength(counts[2])] };
  });
  const weights = [3, 2, 1];
  const fields = weights.map((weight, fi) => {
    const df = new Map<string, number>();
    let total = 0;
    for (const d of docs) { total += d.lengths[fi] as number; for (const term of (d.counts[fi] as Map<string, number>).keys()) df.set(term, (df.get(term) ?? 0) + 1); }
    return { weight, df, avgLen: docs.length === 0 ? 1 : Math.max(1, total / docs.length) };
  });
  return { docs, fields, fileByPath: new Map(files.map((f) => [f.path, f])), builds: 1 };
}
/** How many times BM25 statistics were built for this index (1 once built/prepared). */
export function getBm25StatsBuildCount(index: ProjectDocIndex): number {
  return preparedByIndex.get(index)?.builds ?? 0;
}

/* -------------------------------------------------------------------------- */
/* Heading-aware chunker                                                      */
/* -------------------------------------------------------------------------- */

export type DocFormat = "markdown" | "rst" | "asciidoc" | "text";
export type DocChunkKind = "heading" | "paragraph" | "table" | "code-block" | "list-block";

export interface DocChunk {
  readonly id: string;
  readonly path: string;
  readonly kind: DocChunkKind;
  readonly format: DocFormat;
  readonly headingPath: readonly string[];
  readonly startLine: number;
  readonly endLine: number;
  readonly text: string;
  readonly language?: string;
  readonly contentHash: string;
}

export function detectDocFormat(path: string): DocFormat {
  const lower = path.toLowerCase();
  if (/\.(md|mdx|markdown)$/.test(lower)) return "markdown";
  if (/\.rst$/.test(lower)) return "rst";
  if (/\.(adoc|asciidoc)$/.test(lower)) return "asciidoc";
  return "text";
}

const DOC_EXTENSIONS: readonly string[] = [".md", ".mdx", ".markdown", ".rst", ".adoc", ".asciidoc", ".txt"];

export function isDocPath(path: string): boolean {
  const lower = path.toLowerCase();
  return DOC_EXTENSIONS.some((e) => lower.endsWith(e));
}

function byteLen(s: string): number { return Buffer.byteLength(s, "utf8"); }

function capBytes(text: string, max: number): string {
  if (byteLen(text) <= max) return text;
  const cut = Buffer.from(text, "utf8").subarray(0, max).toString("utf8");
  return cut.endsWith("\uFFFD") ? cut.slice(0, -1) : cut;
}

interface RawChunk {
  kind: DocChunkKind;
  headingPath: string[];
  startLine: number;
  endLine: number;
  text: string;
  language?: string;
}

function splitOversized(raw: RawChunk, maxChunkBytes: number, limits: string[]): RawChunk[] {
  if (raw.kind === "code-block" || raw.kind === "heading" || byteLen(raw.text) <= maxChunkBytes) {
    if (byteLen(raw.text) > maxChunkBytes && raw.kind !== "heading") limits.push(`max-chunk-bytes:${maxChunkBytes}`);
    return [raw.kind === "heading" ? { ...raw, text: capBytes(raw.text, maxChunkBytes) } : raw];
  }
  const lines = raw.text.split("\n");
  const out: RawChunk[] = [];
  let cur: string[] = [];
  let curStart = raw.startLine;
  const flush = (endLine: number): void => {
    if (cur.length === 0) return;
    out.push({ ...raw, text: cur.join("\n"), startLine: curStart, endLine });
    cur = [];
  };
  lines.forEach((line, i) => {
    if (cur.length > 0 && byteLen([...cur, line].join("\n")) > maxChunkBytes) {
      flush(raw.startLine + i - 1);
      curStart = raw.startLine + i;
    }
    // A single line over the cap is byte-capped as its own chunk (named).
    if (byteLen(line) > maxChunkBytes) {
      flush(raw.startLine + i - 1);
      limits.push(`max-chunk-bytes:${maxChunkBytes}`);
      out.push({ ...raw, text: capBytes(line, maxChunkBytes), startLine: raw.startLine + i, endLine: raw.startLine + i });
      curStart = raw.startLine + i + 1;
      return;
    }
    cur.push(line);
  });
  flush(raw.endLine);
  return out;
}

/**
 * Split documentation into heading-aware chunks. Markdown ATX + Setext,
 * reStructuredText underline headings, and AsciiDoc `=` headings are
 * recognised; fenced code, pipe tables, lists and paragraphs become their
 * own chunks carrying the current heading path and 1-based line range.
 * Oversized non-code chunks split by line; every cap violation is named.
 */
export function chunkDocumentation(
  text: string,
  options: {
    readonly path?: string;
    readonly format?: DocFormat;
    readonly maxChunkBytes?: number;
    readonly maxChunks?: number;
  } = {},
): { readonly chunks: readonly DocChunk[]; readonly limits: readonly string[] } {
  const path = options.path ?? "";
  const format = options.format ?? detectDocFormat(path);
  const maxChunkBytes = Math.max(16, Math.floor(options.maxChunkBytes ?? 4096) || 4096);
  const maxChunks = Math.max(1, Math.floor(options.maxChunks ?? 200) || 200);
  const limits: string[] = [];
  const lines = text.split("\n");
  const headingPath: string[] = [];
  const raw: RawChunk[] = [];

  const setHeading = (level: number, title: string, lineNo: number): void => {
    headingPath.length = Math.min(headingPath.length, level - 1);
    headingPath[level - 1] = title;
    raw.push({ kind: "heading", headingPath: [...headingPath], startLine: lineNo, endLine: lineNo, text: title });
  };

  let i = 0;
  const isBlank = (s: string): boolean => s.trim() === "";
  while (i < lines.length) {
    const line = lines[i] as string;
    const lineNo = i + 1;
    if (isBlank(line)) { i += 1; continue; }

    // Fenced code (markdown/asciidoc-ish ``` or ~~~)
    const fence = /^(`{3,}|~{3,})\s*([A-Za-z0-9_+-]*)\s*$/.exec(line.trim());
    if (fence !== null && (format === "markdown" || format === "text")) {
      const marker = fence[1] as string;
      const lang = fence[2] ?? "";
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] as string).trim().startsWith(marker.slice(0, 3))) {
        body.push(lines[i] as string);
        i += 1;
      }
      const endLine = Math.min(i + 1, lines.length);
      i += 1; // closing fence (or EOF)
      raw.push({ kind: "code-block", headingPath: [...headingPath], startLine: lineNo, endLine, text: body.join("\n"), ...(lang === "" ? {} : { language: lang }) });
      continue;
    }

    // AsciiDoc source blocks [source,lang] ----  (best-effort literal block)
    if (format === "asciidoc" && /^\[source/.test(line.trim())) {
      const langMatch = /\[source(?:,([A-Za-z0-9_+-]+))?\]/.exec(line.trim());
      const body: string[] = [];
      i += 1;
      if ((lines[i] ?? "").trim() === "----") i += 1;
      while (i < lines.length && (lines[i] as string).trim() !== "----") { body.push(lines[i] as string); i += 1; }
      const endLine = Math.min(i + 1, lines.length);
      i += 1;
      raw.push({ kind: "code-block", headingPath: [...headingPath], startLine: lineNo, endLine, text: body.join("\n"), ...(langMatch?.[1] === undefined ? {} : { language: langMatch[1] }) });
      continue;
    }

    // Headings
    if (format === "markdown" || format === "text" || format === "asciidoc") {
      const atx = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (atx !== null && format !== "asciidoc") { setHeading((atx[1] as string).length, (atx[2] as string).trim(), lineNo); i += 1; continue; }
      if (format === "asciidoc") {
        const ad = /^(={1,6})\s+(.+?)\s*$/.exec(line);
        if (ad !== null) { setHeading((ad[1] as string).length, (ad[2] as string).trim(), lineNo); i += 1; continue; }
      }
      if (format === "markdown" && i + 1 < lines.length) {
        const under = lines[i + 1] as string;
        if (/^=+\s*$/.test(under)) { setHeading(1, line.trim(), lineNo); i += 2; continue; }
        if (/^-+\s*$/.test(under)) { setHeading(2, line.trim(), lineNo); i += 2; continue; }
      }
    }
    if (format === "rst" && i + 1 < lines.length) {
      const under = (lines[i + 1] as string).trim();
      if (/^([=\-~^"#*+])\1{2,}\s*$/.test(under) && under.length >= line.trim().length) {
        const level = "=~^\"#*+".indexOf(under[0] as string) + 1 || 1;
        setHeading(level, line.trim(), lineNo);
        i += 2;
        continue;
      }
    }

    // Table: consecutive lines starting with |
    if (line.trim().startsWith("|")) {
      const body: string[] = [];
      const start = lineNo;
      while (i < lines.length && (lines[i] as string).trim().startsWith("|")) { body.push(lines[i] as string); i += 1; }
      raw.push({ kind: "table", headingPath: [...headingPath], startLine: start, endLine: start + body.length - 1, text: body.join("\n") });
      continue;
    }

    // List block
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      const body: string[] = [];
      const start = lineNo;
      while (i < lines.length && (/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i] as string) || (/^\s{2,}\S/.test(lines[i] as string) && (lines[i] as string).trim() !== ""))) {
        body.push(lines[i] as string); i += 1;
      }
      raw.push({ kind: "list-block", headingPath: [...headingPath], startLine: start, endLine: start + body.length - 1, text: body.join("\n") });
      continue;
    }

    // Paragraph: until blank line or a heading/fence/table/list start
    {
      const body: string[] = [line];
      const start = lineNo;
      i += 1;
      while (i < lines.length) {
        const next = lines[i] as string;
        if (isBlank(next)) break;
        if (/^#{1,6}\s+/.test(next) || next.trim().startsWith("```") || next.trim().startsWith("|")) break;
        if (format === "rst" && i + 1 < lines.length && /^([=\-~^"#*+])\1{2,}\s*$/.test((lines[i + 1] as string).trim())) break;
        body.push(next);
        i += 1;
      }
      raw.push({ kind: "paragraph", headingPath: [...headingPath], startLine: start, endLine: start + body.length - 1, text: body.join("\n") });
    }
  }

  const split: RawChunk[] = [];
  for (const c of raw) split.push(...splitOversized(c, maxChunkBytes, limits));
  let kept = split;
  if (split.length > maxChunks) {
    limits.push(`max-chunks:${maxChunks}`);
    kept = split.slice(0, maxChunks);
  }
  const chunks: DocChunk[] = kept.map((c) => {
    const contentHash = sha256Hex(Buffer.from(c.text, "utf8"));
    return {
      id: `${path}:${c.startLine}:${contentHash.slice(0, 12)}`,
      path,
      kind: c.kind,
      format,
      headingPath: c.headingPath,
      startLine: c.startLine,
      endLine: c.endLine,
      text: c.text,
      ...(c.language === undefined ? {} : { language: c.language }),
      contentHash,
    };
  });
  return { chunks, limits };
}

/* -------------------------------------------------------------------------- */
/* Index build (content-hash dedupe) + fielded lexical search                 */
/* -------------------------------------------------------------------------- */

export interface DocFileInput {
  readonly path: string;
  readonly text: string;
  readonly kind?: ProjectDocKind;
  readonly contentHash?: string;
}

export interface IndexedDocFile {
  readonly path: string;
  readonly kind: string;
  readonly format: DocFormat;
  readonly sizeBytes: number;
  readonly contentHash: string;
  readonly chunkCount: number;
  readonly duplicateOf?: string;
}

export interface ProjectDocIndex {
  readonly chunks: readonly DocChunk[];
  readonly files: readonly IndexedDocFile[];
  readonly limits: readonly string[];
  /** Workspace fingerprint this index was built under; freshness is equality with the caller's current fingerprint. */
  readonly fingerprint?: string;
  readonly stats: {
    readonly fileCount: number;
    readonly chunkCount: number;
    readonly duplicateFiles: number;
    readonly duplicateChunks: number;
  };
}

export function kindForDocPath(path: string): ProjectDocKind {
  const segments = path.split("/");
  const name = segments[segments.length - 1] ?? "";
  if (name === "AGENTS.md" || name === "CLAUDE.md") return "project-rules";
  if (segments.length === 1 && name.toLowerCase() === "readme.md") return "readme";
  if (segments[0] === "docs" && segments[1] === "adrs") return "adr";
  if (segments[0] === "docs" && segments[1] === "rules") return "project-rules";
  if (name === "SKILL.md" || segments.includes("skills")) return "skill";
  return "docs";
}

export function buildProjectDocIndex(
  filesIn: readonly DocFileInput[],
  options: {
    readonly fingerprint?: string;
    readonly maxFiles?: number;
    readonly maxChunksPerFile?: number;
    readonly maxChunkBytes?: number;
    readonly maxTotalChunks?: number;
    readonly excludePaths?: readonly string[];
  } = {},
): ProjectDocIndex {
  const limits: string[] = [];
  const pushOnce = (l: string): void => { if (!limits.includes(l)) limits.push(l); };
  const excluded = new Set((options.excludePaths ?? []).map((p) => (p.startsWith("./") ? p.slice(2) : p)));
  const sorted = [...filesIn].sort((a, b) => comparePaths(a.path, b.path));
  const maxFiles = Math.max(1, Math.floor(options.maxFiles ?? 500) || 500);
  const maxTotalChunks = Math.max(1, Math.floor(options.maxTotalChunks ?? 5000) || 5000);

  const files: IndexedDocFile[] = [];
  const chunks: DocChunk[] = [];
  // Searchable corpus (S54): includes duplicate files/chunks under their own
  // path/heading so alternative locations stay retrievable; the public
  // `chunks` list keeps the existing deduped shape.
  const searchableChunks: DocChunk[] = [];
  const byHash = new Map<string, string>();
  const seenChunkKeys = new Set<string>();
  let duplicateFiles = 0;
  let duplicateChunks = 0;
  let accepted = 0;

  for (const file of sorted) {
    const normPath = file.path.startsWith("./") ? file.path.slice(2) : file.path;
    if (excluded.has(normPath)) { pushOnce(`excluded:${normPath}`); continue; }
    const contentHash = file.contentHash ?? sha256Hex(Buffer.from(file.text, "utf8"));
    const firstPath = byHash.get(contentHash);
    const isDuplicateFile = firstPath !== undefined;
    if (isDuplicateFile) duplicateFiles += 1;
    else {
      if (accepted >= maxFiles) { pushOnce(`max-files:${maxFiles}`); break; }
      byHash.set(contentHash, normPath);
      accepted += 1;
    }
    const { chunks: fileChunks, limits: chunkLimits } = chunkDocumentation(file.text, {
      path: normPath,
      ...(options.maxChunksPerFile === undefined ? {} : { maxChunks: options.maxChunksPerFile }),
      ...(options.maxChunkBytes === undefined ? {} : { maxChunkBytes: options.maxChunkBytes }),
    });
    chunkLimits.forEach(pushOnce);
    let keptForFile = 0;
    for (const chunk of fileChunks) {
      let publicSkip = isDuplicateFile;
      if (!publicSkip && chunk.kind !== "heading") {
        const key = `${chunk.kind}:${chunk.contentHash}`;
        if (seenChunkKeys.has(key)) { duplicateChunks += 1; publicSkip = true; }
        else seenChunkKeys.add(key);
      }
      if (searchableChunks.length < maxTotalChunks) searchableChunks.push(chunk);
      else pushOnce(`max-total-chunks:${maxTotalChunks}`);
      if (publicSkip) continue;
      if (chunks.length >= maxTotalChunks) { pushOnce(`max-total-chunks:${maxTotalChunks}`); continue; }
      chunks.push(chunk);
      keptForFile += 1;
    }
    files.push({ path: normPath, kind: file.kind ?? kindForDocPath(normPath), format: detectDocFormat(normPath), sizeBytes: byteLen(file.text), contentHash, chunkCount: isDuplicateFile ? 0 : keptForFile, ...(isDuplicateFile ? { duplicateOf: firstPath as string } : {}) });
  }
  const fileHashByPath = new Map(files.map((f) => [f.path, f.contentHash]));
  void fileHashByPath;
  if (duplicateFiles > 0) pushOnce(`duplicate-files:${duplicateFiles}`);
  if (duplicateChunks > 0) pushOnce(`duplicate-chunks:${duplicateChunks}`);
  const index: ProjectDocIndex = {
    chunks,
    files,
    limits,
    ...(options.fingerprint === undefined ? {} : { fingerprint: options.fingerprint }),
    stats: { fileCount: files.filter((f) => f.duplicateOf === undefined).length, chunkCount: chunks.length, duplicateFiles, duplicateChunks },
  };
  preparedByIndex.set(index, prepareBm25(searchableChunks, files));
  return index;
}

export interface DocSearchHit {
  readonly chunkId: string;
  readonly path: string;
  readonly chunkKind: DocChunkKind;
  readonly format: DocFormat;
  readonly headingPath: readonly string[];
  readonly startLine: number;
  readonly endLine: number;
  readonly excerpt: string;
  readonly contentHash: string;
  readonly fileHash?: string;
  readonly score: number;
  readonly matchedTerms: readonly string[];
  readonly provenance: "project-docs:lexical-index";
  readonly indexFingerprint?: string;
}

const BM25_K1 = 1.2;
const BM25_B = 0.75;

function bm25FieldScore(
  queryTerms: readonly string[],
  fieldCounts: ReadonlyMap<string, number>,
  fieldLen: number,
  avgLen: number,
  df: ReadonlyMap<string, number>,
  totalDocs: number,
): number {
  if (fieldLen === 0 || totalDocs === 0) return 0;
  let score = 0;
  for (const term of queryTerms) {
    const tf = fieldCounts.get(term) ?? 0;
    if (tf === 0) continue;
    const docFreq = df.get(term) ?? 0;
    const idf = Math.log(1 + (totalDocs - docFreq + 0.5) / (docFreq + 0.5));
    const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (fieldLen / Math.max(1, avgLen)));
    score += idf * ((tf * (BM25_K1 + 1)) / denom);
  }
  return score;
}

/**
 * Fielded BM25-like search over heading/path/body. Scores are comparable
 * only within this index; ordering is score desc, then path/startLine/chunk
 * id — fully deterministic. Hits are labelled lexical index results, never
 * structural facts.
 */
export function searchProjectDocIndex(
  index: ProjectDocIndex,
  query: string,
  options: { readonly limit?: number; readonly kinds?: readonly DocChunkKind[]; readonly chunkKinds?: readonly DocChunkKind[] } = {},
): readonly DocSearchHit[] {
  const queryTerms = [...new Set(tokenizeLexical(query))];
  if (queryTerms.length === 0 || index.chunks.length === 0) return [];
  const limit = Math.max(1, Math.min(100, Math.floor(options.limit ?? 10) || 10));
  const kindFilter = new Set(options.kinds ?? options.chunkKinds ?? []);

  // Precomputed at build time (S54); lazily prepared once for indexes not
  // built via buildProjectDocIndex, then reused for every subsequent search.
  let prepared = preparedByIndex.get(index);
  if (prepared === undefined) {
    prepared = prepareBm25(index.chunks, index.files);
    preparedByIndex.set(index, prepared);
  }
  const docs = prepared.docs;
  const fields = prepared.fields.map((f, i) => ({ ...f, get: (d: PreparedDoc) => d.counts[i] as Map<string, number>, len: (d: PreparedDoc) => d.lengths[i] as number }));

  const hits: DocSearchHit[] = [];
  for (const doc of docs) {
    if (kindFilter.size > 0 && !kindFilter.has(doc.chunk.kind)) continue;
    let score = 0;
    const matched = new Set<string>();
    for (const field of fields) {
      const counts = field.get(doc);
      score += field.weight * bm25FieldScore(queryTerms, counts, field.len(doc), field.avgLen, field.df, docs.length);
      for (const t of queryTerms) if (counts.has(t)) matched.add(t);
    }
    if (score <= 0) continue;
    const fileHash = prepared.fileByPath.get(doc.chunk.path)?.contentHash;
    hits.push({
      chunkId: doc.chunk.id,
      path: doc.chunk.path,
      chunkKind: doc.chunk.kind,
      format: doc.chunk.format,
      headingPath: doc.chunk.headingPath,
      startLine: doc.chunk.startLine,
      endLine: doc.chunk.endLine,
      excerpt: capBytes(doc.chunk.text, 600),
      contentHash: doc.chunk.contentHash,
      ...(fileHash === undefined ? {} : { fileHash }),
      score: Math.round(score * 1_000_000) / 1_000_000,
      matchedTerms: [...matched].sort(comparePaths),
      provenance: "project-docs:lexical-index",
      ...(index.fingerprint === undefined ? {} : { indexFingerprint: index.fingerprint }),
    });
  }
  hits.sort((a, b) => b.score - a.score || comparePaths(a.path, b.path) || a.startLine - b.startLine || comparePaths(a.chunkId, b.chunkId));
  return hits.slice(0, limit);
}

/** Render bounded, labelled search hits for prompt delivery. */
export function renderDocSearchHits(hits: readonly DocSearchHit[], options: { readonly maxBytes?: number } = {}): string {
  const maxBytes = Math.max(256, Math.min(8192, Math.floor(options.maxBytes ?? 2048) || 2048));
  if (hits.length === 0) return "Project docs search: no lexical matches in the indexed documentation.";
  const lines = [`Project docs search (lexical index, labelled excerpts — not code facts):`];
  for (const hit of hits) {
    const firstLine = (hit.excerpt.split("\n")[0] ?? "").slice(0, 120);
    lines.push(`- ${hit.path}:${hit.startLine}-${hit.endLine} [${hit.chunkKind}${hit.headingPath.length > 0 ? `; ${hit.headingPath.join(" > ")}` : ""}; score ${hit.score}] ${firstLine}`);
  }
  let text = lines.join("\n");
  if (byteLen(text) > maxBytes) text = `${capBytes(text, maxBytes - 24)}\n…[truncated]`;
  return text;
}

/* -------------------------------------------------------------------------- */
/* Freshness cache (bounded, in-memory, fingerprint-keyed)                    */
/* -------------------------------------------------------------------------- */

export function isProjectDocIndexFresh(index: ProjectDocIndex, fingerprint: string | undefined): boolean {
  if (fingerprint === undefined || fingerprint === "") return false;
  return index.fingerprint !== undefined && index.fingerprint === fingerprint;
}

export interface ProjectDocIndexCache {
  readonly size: number;
  get(workspaceKey: string, fingerprint: string): ProjectDocIndex | undefined;
  set(workspaceKey: string, fingerprint: string, index: ProjectDocIndex): void;
  clear(): void;
}

export function createProjectDocIndexCache(maxEntries = 8): ProjectDocIndexCache {
  const bound = Math.max(1, Math.min(64, Math.floor(maxEntries) || 8));
  const entries = new Map<string, ProjectDocIndex>();
  const key = (ws: string, fp: string): string => `${ws}\u0000${fp}`;
  return {
    get size() { return entries.size; },
    get(ws, fp) { return entries.get(key(ws, fp)); },
    set(ws, fp, index) {
      const k = key(ws, fp);
      if (entries.has(k)) entries.delete(k);
      entries.set(k, index);
      while (entries.size > bound) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    clear() { entries.clear(); },
  };
}

/* -------------------------------------------------------------------------- */
/* Bounded workspace discovery                                                */
/* -------------------------------------------------------------------------- */

export interface DiscoveredDocFile extends DocFileInput {
  readonly sizeBytes: number;
  readonly contentHash: string;
}

export interface ProjectDocDiscoveryValue {
  readonly files: readonly DiscoveredDocFile[];
  readonly unresolved: readonly string[];
}

export interface ProjectDocDiscoveryOptions {
  readonly includeDotfiles?: boolean;
  readonly maxDepth?: number;
  readonly maxFiles?: number;
  readonly maxScanEntries?: number;
  readonly maxFileBytes?: number;
  readonly maxTotalBytes?: number;
  readonly excludePaths?: readonly string[];
  /** Directory segment names to skip entirely (in addition to ignored dirs). */
  readonly excludeSegments?: readonly string[];
}

function boundedInt(requested: number | undefined, fallback: number, hardMax: number, name: string, limits: string[]): number | undefined {
  if (requested === undefined) return fallback;
  if (!Number.isInteger(requested) || requested < 1) return undefined;
  if (requested > hardMax) { limits.push(`${name}:${hardMax}`); return hardMax; }
  return requested;
}

export async function discoverProjectDocFiles(
  ctx: RequestContext,
  options: ProjectDocDiscoveryOptions = {},
): Promise<ProjectContextOutcome<ProjectDocDiscoveryValue>> {
  const limits: string[] = [];
  const unresolved: string[] = [];
  const pushOnce = (l: string): void => { if (!limits.includes(l)) limits.push(l); };
  if (ctx.signal.aborted) return { status: "cancelled" };
  const maxDepth = boundedInt(options.maxDepth, 6, 8, "max-depth", limits);
  const maxFiles = boundedInt(options.maxFiles, 100, 500, "max-files", limits);
  const maxScanEntries = boundedInt(options.maxScanEntries, 2000, 10000, "max-scan-entries", limits);
  const maxFileBytes = boundedInt(options.maxFileBytes, 262144, 1048576, "max-file-bytes", limits);
  const maxTotalBytes = boundedInt(options.maxTotalBytes, 2097152, 8388608, "max-total-bytes", limits);
  if (maxDepth === undefined || maxFiles === undefined || maxScanEntries === undefined || maxFileBytes === undefined || maxTotalBytes === undefined) {
    return { status: "invalid", detail: "discovery caps must be positive integers" };
  }
  if (ctx.authorizedScope.readRoots.length === 0) {
    return { status: "denied", reason: "unknown-scope", detail: "no authorized read roots for this call" };
  }
  const readRoots: Array<{ declared: string; real: string }> = [];
  let firstDenial: { reason: string; detail: string } | undefined;
  for (const declared of ctx.authorizedScope.readRoots) {
    const guarded = await resolveReadablePath(ctx.authorizedScope, ctx.workspace, declared);
    if (guarded.status === "allowed") readRoots.push({ declared, real: guarded.realPath });
    else { firstDenial ??= guarded; unresolved.push(`${declared}: ${guarded.reason}`); }
  }
  if (readRoots.length === 0) {
    return { status: "denied", reason: (firstDenial?.reason as never) ?? "unknown-scope", detail: firstDenial?.detail ?? "no authorized read root could be resolved" };
  }

  const includeDotfiles = options.includeDotfiles ?? false;
  const excluded = new Set((options.excludePaths ?? []).map((p) => (p.startsWith("./") ? p.slice(2) : p)));
  const excludedSegments = new Set(options.excludeSegments ?? []);
  const startedAt = Date.now();
  const expired = (): boolean => ctx.signal.aborted || Date.now() - startedAt > ctx.deadlineMs;

  interface Candidate { rel: string; abs: string }
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  let scanned = 0;
  let scanCapped = false;
  let totalBytes = 0;

  const walk = async (absDir: string, relDir: string, depth: number, rootReal: string): Promise<void> => {
    if (scanCapped || expired()) return;
    let entries;
    try { entries = await readdir(absDir, { withFileTypes: true }); }
    catch { unresolved.push(`unreadable-dir:${relDir === "" ? "." : relDir}`); return; }
    entries.sort((a, b) => comparePaths(a.name, b.name));
    for (const entry of entries) {
      if (scanCapped || expired()) return;
      scanned += 1;
      if (scanned > maxScanEntries) { pushOnce(`max-scan-entries:${maxScanEntries}`); scanCapped = true; return; }
      const rel = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        if (isDocPath(entry.name)) unresolved.push(`symlink-skipped:${rel}`);
        continue;
      }
      if (entry.isDirectory()) {
        if (entry.name === ".git") continue;
        if (excludedSegments.has(entry.name)) { unresolved.push(`excluded-dir:${rel}`); continue; }
        if (!includeDotfiles && entry.name.startsWith(".")) continue;
        if (isIgnoredDirectory(entry.name) && !(includeDotfiles && entry.name.startsWith("."))) continue;
        if (isSensitiveFile(entry.name)) { unresolved.push(`sensitive-skipped:${rel}`); continue; }
        if (depth >= maxDepth) { pushOnce(`max-depth:${maxDepth}`); continue; }
        await walk(join(absDir, entry.name), rel, depth + 1, rootReal);
        continue;
      }
      if (!entry.isFile() || !isDocPath(entry.name)) continue;
      if (excluded.has(rel)) { unresolved.push(`excluded:${rel}`); continue; }
      if (!includeDotfiles && rel.split("/").some((s) => s.startsWith("."))) continue;
      if (isSensitiveFile(entry.name)) { unresolved.push(`sensitive-skipped:${rel}`); continue; }
      if (seen.has(rel)) continue;
      seen.add(rel);
      candidates.push({ rel, abs: join(absDir, entry.name) });
    }
  };

  for (const root of readRoots) {
    const relBase = relative(ctx.workspace.root, root.real).split("\\").join("/");
    const prefix = relBase === "" || relBase.startsWith("..") ? "" : `${relBase}/`;
    // Walk under the read root; rel paths are workspace-relative when the root is the workspace.
    const before = candidates.length;
    void before;
    await walk(root.real, prefix.replace(/\/$/, ""), 0, root.real);
    if (expired()) break;
  }
  if (ctx.signal.aborted) return { status: "cancelled" };
  if (expired()) return { status: "timeout", deadlineMs: ctx.deadlineMs };

  candidates.sort((a, b) => comparePaths(a.rel, b.rel));
  const files: DiscoveredDocFile[] = [];
  for (const candidate of candidates) {
    if (files.length >= maxFiles) { pushOnce(`max-files:${maxFiles}`); break; }
    const guarded = await resolveReadablePath(ctx.authorizedScope, ctx.workspace, candidate.rel);
    if (guarded.status === "denied") { unresolved.push(`${candidate.rel}: ${guarded.reason}`); continue; }
    let info;
    try { info = await lstat(candidate.abs); } catch { continue; }
    if (info.isSymbolicLink()) { unresolved.push(`symlink-skipped:${candidate.rel}`); continue; }
    if (!info.isFile()) continue;
    if (info.size > maxFileBytes) { unresolved.push(`oversized:${candidate.rel}`); continue; }
    if (totalBytes + info.size > maxTotalBytes) { pushOnce(`max-total-bytes:${maxTotalBytes}`); break; }
    let bytes: Buffer;
    try { bytes = await readFile(candidate.abs); } catch { unresolved.push(`unreadable:${candidate.rel}`); continue; }
    const text = bytes.toString("utf8");
    if (!isDecodableText(text)) { unresolved.push(`binary:${candidate.rel}`); continue; }
    totalBytes += bytes.byteLength;
    files.push({ path: candidate.rel, text, kind: kindForDocPath(candidate.rel), sizeBytes: info.size, contentHash: sha256Hex(bytes) });
  }
  const value: ProjectDocDiscoveryValue = { files, unresolved };
  if (limits.length > 0) return { status: "partial", value, limits };
  if (files.length === 0) return { status: "no-matches", value };
  return { status: "ok", value };
}

/** Discover + build under one fingerprint (freshness equality is the cache contract). */
export async function buildProjectDocIndexFromWorkspace(
  ctx: RequestContext,
  options: ProjectDocDiscoveryOptions & { readonly fingerprint?: string; readonly maxChunksPerFile?: number; readonly maxChunkBytes?: number; readonly maxTotalChunks?: number } = {},
): Promise<ProjectContextOutcome<ProjectDocIndex>> {
  const discovered = await discoverProjectDocFiles(ctx, options);
  if (discovered.status === "denied" || discovered.status === "invalid" || discovered.status === "cancelled" || discovered.status === "timeout" || discovered.status === "command-failure" || discovered.status === "not-a-git-repo") {
    return discovered;
  }
  const index = buildProjectDocIndex(discovered.value.files, {
    ...(options.fingerprint === undefined ? {} : { fingerprint: options.fingerprint }),
    ...(options.maxChunksPerFile === undefined ? {} : { maxChunksPerFile: options.maxChunksPerFile }),
    ...(options.maxChunkBytes === undefined ? {} : { maxChunkBytes: options.maxChunkBytes }),
    ...(options.maxTotalChunks === undefined ? {} : { maxTotalChunks: options.maxTotalChunks }),
  });
  const allLimits = [...new Set([...(discovered.status === "partial" || discovered.status === "truncated" ? discovered.limits : []), ...index.limits])];
  if (allLimits.length > 0) return { status: "partial", value: index, limits: allLimits };
  if (index.chunks.length === 0) return { status: "no-matches", value: index };
  return { status: "ok", value: index };
}

/* -------------------------------------------------------------------------- */
/* Deterministic Rules Resolver (never lexical ranking)                       */
/* -------------------------------------------------------------------------- */

export type RuleAuthority = "explicit-instruction" | "descriptive-document";

export interface ResolvedRule {
  readonly path: string;
  readonly scopeDir: string;
  readonly scopeDepth: number;
  readonly authority: RuleAuthority;
  readonly rank: number;
  readonly headingPath: readonly string[];
  readonly startLine: number;
  readonly endLine: number;
  readonly excerpt: string;
  readonly contentHash: string;
  readonly chunkHash: string;
  readonly provenance: string;
}

export interface ResolvedRules {
  readonly rules: readonly ResolvedRule[];
  readonly limits: readonly string[];
  readonly unresolved: readonly string[];
  readonly precedence: "nearest-scope-first";
}

/** Authority rank within one scope; lower wins. Descriptive documents rank last and are excluded by default. */
export function ruleRankForPath(path: string): { readonly authority: RuleAuthority; readonly rank: number } | undefined {
  const name = basename(path);
  if (name === "AGENTS.md") return { authority: "explicit-instruction", rank: 0 };
  if (name === "CLAUDE.md") return { authority: "explicit-instruction", rank: 1 };
  if (path === ".github/muse-instructions.md" || path.endsWith("/.github/muse-instructions.md")) return { authority: "explicit-instruction", rank: 2 };
  const segments = path.split("/");
  if (segments[0] === "docs" && segments[1] === "rules") return { authority: "explicit-instruction", rank: 3 };
  if (name.toLowerCase() === "readme.md") return { authority: "descriptive-document", rank: 10 };
  if (segments[0] === "docs" && segments[1] === "adrs") return { authority: "descriptive-document", rank: 11 };
  return undefined;
}

function scopeDirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

function isAncestorScope(scopeDir: string, targetDir: string): boolean {
  if (scopeDir === "") return true;
  return targetDir === scopeDir || targetDir.startsWith(`${scopeDir}/`);
}

/**
 * Resolve project rules deterministically for an optional target path.
 * Precedence: authority first (every `explicit-instruction` before every
 * `descriptive-document`, regardless of nesting depth), then nearest
 * enclosing scope within the same authority (a nested AGENTS.md beats the
 * root for files under it), then AGENTS > CLAUDE > muse-instructions >
 * docs/rules rank, then path/startLine. Files outside the target's ancestor
 * chain are excluded and named in `unresolved`, never ranked in. Descriptive
 * documents are included only with `includeDescriptiveDocuments`, ranked
 * below every explicit instruction and labelled as such.
 */
export function resolveProjectRulesFromDocs(
  filesIn: readonly DocFileInput[],
  options: {
    readonly targetPath?: string;
    readonly includeDescriptiveDocuments?: boolean;
    readonly maxRules?: number;
    readonly maxRuleBytes?: number;
  } = {},
): ResolvedRules {
  const limits: string[] = [];
  const unresolved: string[] = [];
  const maxRules = Math.max(1, Math.floor(options.maxRules ?? 50) || 50);
  const maxRuleBytes = Math.max(64, Math.floor(options.maxRuleBytes ?? 4096) || 4096);
  const targetDir = options.targetPath === undefined ? undefined : scopeDirOf(options.targetPath.startsWith("./") ? options.targetPath.slice(2) : options.targetPath);
  const includeDescriptive = options.includeDescriptiveDocuments ?? false;

  interface Scored { rule: ResolvedRule }
  const scored: Scored[] = [];
  const sorted = [...filesIn].sort((a, b) => comparePaths(a.path, b.path));
  for (const file of sorted) {
    const path = file.path.startsWith("./") ? file.path.slice(2) : file.path;
    const classification = ruleRankForPath(path);
    if (classification === undefined) continue;
    if (classification.authority === "descriptive-document" && !includeDescriptive) continue;
    const scopeDir = scopeDirOf(path);
    if (targetDir !== undefined && !isAncestorScope(scopeDir, targetDir)) {
      unresolved.push(`rule-scope-mismatch:${path}`);
      continue;
    }
    const fileHash = file.contentHash ?? sha256Hex(Buffer.from(file.text, "utf8"));
    const { chunks } = chunkDocumentation(file.text, { path });
    for (const chunk of chunks) {
      if (chunk.kind === "heading") continue;
      scored.push({
        rule: {
          path,
          scopeDir,
          scopeDepth: scopeDir === "" ? 0 : scopeDir.split("/").length,
          authority: classification.authority,
          rank: classification.rank,
          headingPath: chunk.headingPath,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          excerpt: capBytes(chunk.text, maxRuleBytes),
          contentHash: fileHash,
          chunkHash: chunk.contentHash,
          provenance: `project-rules:${classification.authority}:${path}`,
        },
      });
    }
  }
  // Authority outranks scope: descriptive documents (rank >= 10) must never
  // precede any explicit instruction (rank 0-3), however deeply nested.
  // Nearest-scope precedence is retained among rules of the same authority.
  const authorityOrder = (authority: ResolvedRule["authority"]): number =>
    authority === "explicit-instruction" ? 0 : 1;
  scored.sort((a, b) =>
    authorityOrder(a.rule.authority) - authorityOrder(b.rule.authority) ||
    b.rule.scopeDepth - a.rule.scopeDepth ||
    a.rule.rank - b.rule.rank ||
    comparePaths(a.rule.path, b.rule.path) ||
    a.rule.startLine - b.rule.startLine,
  );
  let rules = scored.map((s) => s.rule);
  if (rules.length > maxRules) { limits.push(`max-rules:${maxRules}`); rules = rules.slice(0, maxRules); }
  return { rules, limits, unresolved, precedence: "nearest-scope-first" };
}

/** Render resolved rules as bounded additional context. Never claims to override host instructions. */
export function renderResolvedRules(resolved: ResolvedRules, options: { readonly maxBytes?: number } = {}): string {
  const maxBytes = Math.max(64, Math.min(16384, Math.floor(options.maxBytes ?? 4096) || 4096));
  const header = "Project rules (additional context; deterministic nearest-scope-first precedence; this does not override host or system instructions)";
  if (resolved.rules.length === 0) {
    return `${header}\nProject rules: unknown — no explicit project instruction files resolved for this scope.`;
  }
  const lines = [header];
  let used = byteLen(header) + 1;
  for (const rule of resolved.rules) {
    const meta = `## ${rule.path} (${rule.authority}, scope:${rule.scopeDir === "" ? "." : rule.scopeDir}, sha256:${rule.contentHash.slice(0, 12)})`;
    const block = `${meta}\n${rule.excerpt}`;
    if (used + byteLen(block) + 1 > maxBytes) { lines.push("…[truncated: max-bytes]"); break; }
    lines.push(block);
    used += byteLen(block) + 1;
  }
  let text = lines.join("\n");
  if (byteLen(text) > maxBytes) text = `${capBytes(text, maxBytes - 24)}\n…[truncated]`;
  return text;
}

/** Async convenience: discover instruction files in the workspace and resolve them for a target. */
export async function resolveProjectRules(
  ctx: RequestContext,
  options: ProjectDocDiscoveryOptions & {
    readonly targetPath?: string;
    readonly includeDescriptiveDocuments?: boolean;
    readonly maxRules?: number;
    readonly maxRuleBytes?: number;
  } = {},
): Promise<ProjectContextOutcome<ResolvedRules>> {
  const discovered = await discoverProjectDocFiles(ctx, { ...options, includeDotfiles: options.includeDotfiles ?? true });
  if (discovered.status === "denied" || discovered.status === "invalid" || discovered.status === "cancelled" || discovered.status === "timeout" || discovered.status === "command-failure" || discovered.status === "not-a-git-repo") {
    return discovered;
  }
  const resolved = resolveProjectRulesFromDocs(discovered.value.files, options);
  const allLimits = [
    ...new Set([
      ...(discovered.status === "partial" || discovered.status === "truncated" ? discovered.limits : []),
      ...resolved.limits,
    ]),
  ];
  const value: ResolvedRules = { ...resolved, unresolved: [...discovered.value.unresolved, ...resolved.unresolved] };
  if (allLimits.length > 0) return { status: "partial", value, limits: allLimits };
  if (resolved.rules.length === 0) return { status: "no-matches", value };
  return { status: "ok", value };
}

