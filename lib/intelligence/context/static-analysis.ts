/**
 * Normalized Static Analysis diagnostics adapter (T15, S8/S1-S5; Context Engine P3).
 *
 * Pure parsers/normalizers over already-produced tool output. This module never
 * executes a tool, never touches the filesystem or network, and imports no
 * scanner: callers run `tsc`/ESLint/SARIF producers themselves (opt-in, as
 * before) and hand the captured text here. It complements — never duplicates —
 * the existing bash-output adapter in `lib/output/adapters/typescript.ts`:
 * that adapter renders one `tsc` capture for display and only accepts the
 * non-pretty `error` form, whereas this module builds the typed, sorted,
 * deduplicated diagnostic model the Context Engine/Verification Gate consume
 * (pretty `tsc`, ESLint text/JSON, SARIF, test-failure summaries).
 *
 * Supported inputs:
 * - `tsc` non-pretty (`file(line,col): error TSxxxx: msg`, project-wide
 *   `error TSxxxx: msg`, indented continuations) and pretty
 *   (`file:line:col - error TSxxxx: msg` with source excerpts and the
 *   `Found N errors` footer; ANSI colour sequences are stripped).
 * - ESLint text: unix (`path:line:col: severity msg (rule)`), compact
 *   (`path: line L, col C, Error - msg (rule)`), and stylish (file headers,
 *   indented `line:col severity msg rule`, `✖ N problems` footer).
 * - ESLint JSON formatter output (array of `{filePath, messages[]}`).
 * - SARIF 2.1.0 JSON (`runs[].tool.driver`, `results[]` with ruleId/level/
 *   message/locations/relatedLocations); other versions are parsed best-effort
 *   but reported `partial` with an `unsupported-version` issue.
 * - Generic test-failure summary (`FAIL <path>` blocks, Jest/Vitest style).
 *
 * Limitations (honest by construction):
 * - Paths are workspace-relative when a `workspaceRoot` is supplied or the
 *   producer emits relative paths; absolute paths outside the root are kept
 *   absolute rather than fabricated into relative ones. `uriBaseId` and
 *   fixups in SARIF are not resolved.
 * - ESLint stylish/unix rule extraction splits the trailing rule column;
 *   a message containing a double-space-separated final token can be split.
 * - Ranges are exactly what the producer printed (1-based); no end position
 *   is invented beyond clamping a missing/inverted end to the start.
 * - Empty text is a clean zero only when the caller supplies `exitCode: 0`;
 *   otherwise it is `unknown`. Malformed input yields typed `parseIssues`
 *   and `partial`/`unknown` status — never a throw, never a silent drop,
 *   never a fabricated clean status.
 * - Output is bounded: diagnostic/message/related/issue caps truncate with
 *   explicit flags and `limits` notes.
 */

import { sha256Hex } from "../../storage/hash.ts";

export type DiagnosticSeverity = "error" | "warning" | "info" | "note";
export type DiagnosticKind = "type" | "lint" | "test" | "build" | "parser" | "security" | "unknown";
export type StaticAnalysisStatus = "complete" | "partial" | "unknown";
export type StaticAnalysisFormat = "tsc" | "eslint-text" | "eslint-json" | "sarif" | "test-failures";

export const DEFAULT_MAX_DIAGNOSTICS = 1000;
export const HARD_MAX_DIAGNOSTICS = 10_000;
export const DEFAULT_MAX_MESSAGE_LENGTH = 2000;
export const DEFAULT_MAX_RELATED = 20;
export const MAX_PARSE_ISSUES = 100;

const SEVERITIES: readonly DiagnosticSeverity[] = ["error", "warning", "info", "note"];
const SEVERITY_RANK: Readonly<Record<DiagnosticSeverity, number>> = { error: 0, warning: 1, info: 2, note: 3 };
const KINDS: readonly DiagnosticKind[] = ["type", "lint", "test", "build", "parser", "security", "unknown"];

/** 1-based inclusive diagnostic range, exactly as reported by the producer. */
export interface DiagnosticRange {
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
}

export interface RelatedLocation {
  readonly file?: string;
  readonly range?: DiagnosticRange;
  readonly message?: string;
  readonly code?: string;
}

/** One normalized diagnostic. `file`/`range` are absent for project-wide findings. */
export interface StaticDiagnostic {
  readonly source: string;
  readonly tool: string;
  readonly toolVersion?: string;
  readonly kind: DiagnosticKind;
  readonly severity: DiagnosticSeverity;
  readonly code: string;
  readonly rule?: string;
  readonly message: string;
  /** Workspace-relative (or, without a root, as-reported) POSIX path. */
  readonly file?: string;
  readonly range?: DiagnosticRange;
  readonly related?: readonly RelatedLocation[];
  readonly runHash: string;
  /** Canonical identity used for sort/dedupe; see {@link diagnosticKey}. */
  readonly key: string;
  readonly provenance: string;
  /** Bounded excerpt of the producer line this diagnostic came from. */
  readonly raw?: string;
  readonly truncated?: boolean;
}

/** Loose input accepted by {@link normalizeDiagnostic} (partial ranges allowed). */
export interface StaticDiagnosticInput {
  readonly source?: string;
  readonly tool?: string;
  readonly toolVersion?: string;
  readonly kind?: string;
  readonly severity?: string;
  readonly code?: string;
  readonly rule?: string;
  readonly message?: string;
  readonly file?: string | null;
  readonly range?: Partial<DiagnosticRange> | null;
  readonly related?: readonly RelatedLocation[];
  readonly runHash?: string;
  readonly provenance?: string;
  readonly raw?: string;
  readonly truncated?: boolean;
}

export interface DiagnosticParseIssue {
  readonly code:
    | "invalid-input"
    | "invalid-json"
    | "invalid-sarif"
    | "invalid-result"
    | "invalid-eslint-json"
    | "unsupported-version"
    | "unrecognized-line"
    | "count-mismatch"
    | "empty-input";
  readonly message: string;
  /** 1-based line in the captured text, when applicable. */
  readonly line?: number;
  /** 0-based result index for structured formats, when applicable. */
  readonly index?: number;
}

export interface DiagnosticCounts {
  readonly total: number;
  readonly errors: number;
  readonly warnings: number;
  readonly infos: number;
  readonly notes: number;
}

export interface StaticAnalysisResult {
  readonly status: StaticAnalysisStatus;
  readonly tool: string;
  readonly toolVersion?: string;
  readonly kind: DiagnosticKind;
  readonly diagnostics: readonly StaticDiagnostic[];
  readonly parseIssues: readonly DiagnosticParseIssue[];
  readonly limits: readonly string[];
  readonly runHash: string;
  /** True when the diagnostic (or message/related) caps dropped content. */
  readonly truncated: boolean;
  /** Diagnostics seen before dedupe/caps. */
  readonly totalSeen: number;
  readonly counts: DiagnosticCounts;
}

export interface StaticAnalysisOptions {
  readonly maxDiagnostics?: number;
  readonly maxMessageLength?: number;
  readonly maxRelated?: number;
  /** Absolute workspace root used to relativize absolute/`file://` paths. */
  readonly workspaceRoot?: string;
  /** Override the detected tool identity (producers rarely print a version). */
  readonly tool?: string;
  readonly toolVersion?: string;
  readonly source?: string;
  /** Producer exit status; only used to disambiguate empty text captures. */
  readonly exitCode?: number;
  readonly runHash?: string;
}

export interface DiagnosticFilter {
  readonly file?: string;
  readonly severity?: DiagnosticSeverity | readonly DiagnosticSeverity[];
  readonly code?: string;
  /** Substring match against `code` or `rule`. */
  readonly codeIncludes?: string;
  readonly kind?: DiagnosticKind;
  readonly tool?: string;
  /** Keep diagnostics whose range overlaps this range (same file). */
  readonly range?: Partial<DiagnosticRange>;
}

// ---------------------------------------------------------------------------
// Hashing / identity
// ---------------------------------------------------------------------------

/** Stable run hash from tool (+version) and the exact captured input. */
export function computeRunHash(tool: string, input: unknown, toolVersion?: string): string {
  const text = typeof input === "string" ? input : safeStringify(input);
  return sha256Hex(new TextEncoder().encode(`${tool}\u0000${toolVersion ?? ""}\u0000${text}`));
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Canonical identity of a diagnostic (excludes runHash/raw/provenance/related). */
export function diagnosticKey(d: StaticDiagnostic | StaticDiagnosticInput): string {
  const range = d.range;
  const parts = [
    typeof d.tool === "string" && d.tool !== "" ? d.tool : "unknown",
    typeof d.kind === "string" ? d.kind : "unknown",
    typeof d.severity === "string" ? d.severity : "info",
    d.code ?? d.rule ?? "",
    d.rule ?? "",
    d.file ?? "",
    range?.startLine !== undefined ? String(range.startLine) : "",
    range?.startColumn !== undefined ? String(range.startColumn) : "",
    range?.endLine !== undefined ? String(range.endLine) : "",
    range?.endColumn !== undefined ? String(range.endColumn) : "",
    d.message ?? "",
  ];
  return parts.join("\u0000");
}

// ---------------------------------------------------------------------------
// Path / range / scalar normalization
// ---------------------------------------------------------------------------

function resolveSegments(segments: readonly string[], absolute: boolean): string[] {
  const out: string[] = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (!absolute) out.push("..");
      continue;
    }
    out.push(seg);
  }
  return out;
}

function stripFileScheme(p: string): string {
  if (!/^file:\/\//i.test(p)) return p;
  let rest = p.slice("file://".length);
  // file://host/path — drop a non-empty host segment only when a path follows.
  if (!rest.startsWith("/") && rest.includes("/")) rest = rest.slice(rest.indexOf("/"));
  try {
    rest = decodeURIComponent(rest);
  } catch {
    // Keep the raw form; decoding failure must never throw.
  }
  return rest;
}

/**
 * Normalize a producer path to a workspace-relative POSIX path when possible:
 * strips `file://`, converts backslashes, resolves `.`/`..` segments, and
 * relativizes against `workspaceRoot`. Absolute paths outside the root are
 * returned absolute (never fabricated into relative form); `..` escapes in
 * relative paths are preserved. Returns null for empty/non-string input.
 */
export function normalizeWorkspaceRelativePath(path: unknown, workspaceRoot?: string): string | null {
  if (typeof path !== "string" || path.trim() === "") return null;
  const cleaned = stripFileScheme(path.trim()).replace(/\\/g, "/");
  const isAbsolute = cleaned.startsWith("/") || /^[a-zA-Z]:\//.test(cleaned);
  if (isAbsolute) {
    const absSegments = resolveSegments(cleaned.replace(/^[a-zA-Z]:/, "").split("/"), true);
    const absolute = (cleaned.startsWith("/") ? "/" : "") + absSegments.join("/");
    if (workspaceRoot !== undefined && workspaceRoot !== "") {
      const rootClean = stripFileScheme(workspaceRoot.trim()).replace(/\\/g, "/").replace(/\/+$/, "");
      const rootSegments = resolveSegments(rootClean.replace(/^[a-zA-Z]:/, "").split("/"), true);
      const rootAbs = (rootClean.startsWith("/") ? "/" : "") + rootSegments.join("/");
      if (absolute === rootAbs) return null;
      if (absolute.startsWith(`${rootAbs}/`)) {
        const rel = resolveSegments(absolute.slice(rootAbs.length + 1).split("/"), false);
        return rel.length > 0 ? rel.join("/") : null;
      }
      if (rootAbs === "" && !absolute.startsWith("/")) {
        // Relative root: fall through to relative handling below.
      } else {
        return absolute === "" ? null : absolute;
      }
    }
    return absolute === "" ? null : absolute;
  }
  const rel = resolveSegments(cleaned.split("/"), false);
  return rel.length > 0 ? rel.join("/") : null;
}

function validPosition(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

export function normalizeRange(range: Partial<DiagnosticRange> | null | undefined): DiagnosticRange | undefined {
  if (range === null || range === undefined || typeof range !== "object") return undefined;
  const startLine = validPosition(range.startLine);
  const startColumn = validPosition(range.startColumn) ?? 1;
  if (startLine === undefined) return undefined;
  let endLine = validPosition(range.endLine) ?? startLine;
  let endColumn = validPosition(range.endColumn) ?? startColumn;
  if (endLine < startLine || (endLine === startLine && endColumn < startColumn)) {
    endLine = startLine;
    endColumn = startColumn;
  }
  return { startLine, startColumn, endLine, endColumn };
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

interface ResolvedOptions {
  readonly maxDiagnostics: number;
  readonly maxMessageLength: number;
  readonly maxRelated: number;
  readonly workspaceRoot?: string;
  readonly tool?: string;
  readonly toolVersion?: string;
  readonly source?: string;
  readonly exitCode?: number;
  readonly runHash?: string;
}

function resolveOptions(options: StaticAnalysisOptions | undefined): ResolvedOptions {
  const o = options ?? {};
  return {
    maxDiagnostics: clampInt(o.maxDiagnostics, DEFAULT_MAX_DIAGNOSTICS, 1, HARD_MAX_DIAGNOSTICS),
    maxMessageLength: clampInt(o.maxMessageLength, DEFAULT_MAX_MESSAGE_LENGTH, 1, 100_000),
    maxRelated: clampInt(o.maxRelated, DEFAULT_MAX_RELATED, 0, 1000),
    workspaceRoot: o.workspaceRoot,
    tool: typeof o.tool === "string" && o.tool !== "" ? o.tool : undefined,
    toolVersion: typeof o.toolVersion === "string" && o.toolVersion !== "" ? o.toolVersion : undefined,
    source: typeof o.source === "string" && o.source !== "" ? o.source : undefined,
    exitCode: o.exitCode,
    runHash: o.runHash,
  };
}

// ---------------------------------------------------------------------------
// Diagnostic normalization / sort / dedupe / merge / query
// ---------------------------------------------------------------------------

export function normalizeDiagnostic(
  input: StaticDiagnosticInput,
  options?: StaticAnalysisOptions,
): StaticDiagnostic {
  const o = resolveOptions(options);
  const tool =
    typeof input.tool === "string" && input.tool !== "" ? input.tool : (o.tool ?? "unknown");
  const severity = (SEVERITIES as readonly string[]).includes(input.severity ?? "")
    ? (input.severity as DiagnosticSeverity)
    : "info";
  const kind = (KINDS as readonly string[]).includes(input.kind ?? "")
    ? (input.kind as DiagnosticKind)
    : "unknown";
  const rawMessage = typeof input.message === "string" ? input.message : "";
  const messageTruncated = rawMessage.length > o.maxMessageLength;
  const message = messageTruncated ? rawMessage.slice(0, o.maxMessageLength) : rawMessage;
  const code = typeof input.code === "string" && input.code !== "" ? input.code : (input.rule ?? "");
  const range = normalizeRange(input.range ?? undefined);
  const file =
    input.file === undefined || input.file === null
      ? undefined
      : (normalizeWorkspaceRelativePath(input.file, o.workspaceRoot) ?? undefined);

  let related: RelatedLocation[] | undefined;
  let relatedTruncated = false;
  if (input.related !== undefined) {
    relatedTruncated = input.related.length > o.maxRelated;
    related = input.related.slice(0, o.maxRelated).map((r) => {
      const out: { file?: string; range?: DiagnosticRange; message?: string; code?: string } = {};
      const rf =
        r.file !== undefined ? (normalizeWorkspaceRelativePath(r.file, o.workspaceRoot) ?? undefined) : undefined;
      if (rf !== undefined) out.file = rf;
      const rr = normalizeRange(r.range);
      if (rr !== undefined) out.range = rr;
      if (typeof r.message === "string" && r.message !== "") out.message = r.message;
      if (typeof r.code === "string" && r.code !== "") out.code = r.code;
      return out;
    });
    related.sort(compareRelated);
    if (related.length === 0) related = undefined;
  }

  const toolVersion = typeof input.toolVersion === "string" && input.toolVersion !== "" ? input.toolVersion : o.toolVersion;
  const base: StaticDiagnostic = {
    source: typeof input.source === "string" && input.source !== "" ? input.source : (o.source ?? tool),
    tool,
    ...(toolVersion !== undefined ? { toolVersion } : {}),
    kind,
    severity,
    code,
    ...(typeof input.rule === "string" && input.rule !== "" ? { rule: input.rule } : {}),
    message,
    ...(file !== undefined ? { file } : {}),
    ...(range !== undefined ? { range } : {}),
    ...(related !== undefined ? { related } : {}),
    runHash: typeof input.runHash === "string" && input.runHash !== "" ? input.runHash : "",
    key: "",
    provenance:
      typeof input.provenance === "string" && input.provenance !== "" ? input.provenance : `${tool}:${kind}`,
    ...(typeof input.raw === "string" && input.raw !== "" ? { raw: input.raw.slice(0, 500) } : {}),
    truncated: Boolean(input.truncated) || messageTruncated || relatedTruncated,
  };
  const key = diagnosticKey(base);
  const runHash =
    base.runHash !== "" ? base.runHash : (o.runHash ?? computeRunHash(tool, key, toolVersion));
  return { ...base, key, runHash };
}

function compareRelated(a: RelatedLocation, b: RelatedLocation): number {
  const fa = a.file ?? "";
  const fb = b.file ?? "";
  if (fa !== fb) return fa < fb ? -1 : 1;
  const la = a.range?.startLine ?? 0;
  const lb = b.range?.startLine ?? 0;
  if (la !== lb) return la - lb;
  const ma = a.message ?? "";
  const mb = b.message ?? "";
  return ma < mb ? -1 : ma > mb ? 1 : 0;
}

/** Canonical deterministic order: located before project-wide, then file/range/severity/code/message/tool. */
export function compareDiagnostics(a: StaticDiagnostic, b: StaticDiagnostic): number {
  const aHas = a.file !== undefined ? 0 : 1;
  const bHas = b.file !== undefined ? 0 : 1;
  if (aHas !== bHas) return aHas - bHas;
  const fa = a.file ?? "";
  const fb = b.file ?? "";
  if (fa !== fb) return fa < fb ? -1 : 1;
  const lineCmp = (a.range?.startLine ?? Number.MAX_SAFE_INTEGER) - (b.range?.startLine ?? Number.MAX_SAFE_INTEGER);
  if (lineCmp !== 0) return lineCmp;
  const colCmp = (a.range?.startColumn ?? Number.MAX_SAFE_INTEGER) - (b.range?.startColumn ?? Number.MAX_SAFE_INTEGER);
  if (colCmp !== 0) return colCmp;
  const endLineCmp = (a.range?.endLine ?? 0) - (b.range?.endLine ?? 0);
  if (endLineCmp !== 0) return endLineCmp;
  const endColCmp = (a.range?.endColumn ?? 0) - (b.range?.endColumn ?? 0);
  if (endColCmp !== 0) return endColCmp;
  const sevCmp = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
  if (sevCmp !== 0) return sevCmp;
  if (a.code !== b.code) return a.code < b.code ? -1 : 1;
  if (a.message !== b.message) return a.message < b.message ? -1 : 1;
  if (a.tool !== b.tool) return a.tool < b.tool ? -1 : 1;
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  return 0;
}

export function sortDiagnostics(
  diagnostics: readonly StaticDiagnostic[],
  options?: StaticAnalysisOptions,
): readonly StaticDiagnostic[] {
  return diagnostics.map((d) => normalizeDiagnostic(d, options)).sort(compareDiagnostics);
}

/** Sort canonically and drop exact-key duplicates (first in canonical order wins). */
export function dedupeDiagnostics(
  diagnostics: readonly StaticDiagnostic[],
  options?: StaticAnalysisOptions,
): readonly StaticDiagnostic[] {
  const sorted = sortDiagnostics(diagnostics, options);
  const seen = new Set<string>();
  const out: StaticDiagnostic[] = [];
  for (const d of sorted) {
    if (seen.has(d.key)) continue;
    seen.add(d.key);
    out.push(d);
  }
  return out;
}

/**
 * Merge diagnostic lists from several parsers/runs: normalized, canonically
 * sorted, deduplicated by key. A trailing plain options object (with any of
 * the {@link StaticAnalysisOptions} keys) is accepted as the final argument.
 */
export function mergeDiagnostics(
  ...args: readonly (readonly StaticDiagnostic[] | StaticAnalysisOptions)[]
): readonly StaticDiagnostic[] {
  let options: StaticAnalysisOptions | undefined;
  const lists: (readonly StaticDiagnostic[])[] = [];
  for (const arg of args) {
    if (Array.isArray(arg)) lists.push(arg);
    else if (arg !== null && typeof arg === "object") options = arg as StaticAnalysisOptions;
  }
  return dedupeDiagnostics(lists.flat(), options);
}

function comparePosition(aLine: number, aCol: number, bLine: number, bCol: number): number {
  if (aLine !== bLine) return aLine - bLine;
  return aCol - bCol;
}

export function rangesOverlap(a: DiagnosticRange, b: DiagnosticRange): boolean {
  return (
    comparePosition(a.startLine, a.startColumn, b.endLine, b.endColumn) <= 0 &&
    comparePosition(b.startLine, b.startColumn, a.endLine, a.endColumn) <= 0
  );
}

/** Diagnostics for one file whose range overlaps `range` (inclusive both ends). */
export function diagnosticsForRange(
  diagnostics: readonly StaticDiagnostic[],
  file: string,
  range: Partial<DiagnosticRange>,
): readonly StaticDiagnostic[] {
  const targetFile = normalizeWorkspaceRelativePath(file) ?? file;
  const targetRange = normalizeRange(range);
  if (targetRange === undefined) return [];
  return diagnostics.filter(
    (d) => d.file === targetFile && d.range !== undefined && rangesOverlap(d.range, targetRange),
  );
}

export function filterDiagnostics(
  diagnostics: readonly StaticDiagnostic[],
  filter: DiagnosticFilter,
): readonly StaticDiagnostic[] {
  const severities =
    filter.severity === undefined
      ? undefined
      : new Set<string>(Array.isArray(filter.severity) ? filter.severity : [filter.severity]);
  const targetFile = filter.file !== undefined ? (normalizeWorkspaceRelativePath(filter.file) ?? filter.file) : undefined;
  const targetRange = filter.range !== undefined ? normalizeRange(filter.range) : undefined;
  return diagnostics.filter((d) => {
    if (targetFile !== undefined && d.file !== targetFile) return false;
    if (severities !== undefined && !severities.has(d.severity)) return false;
    if (filter.code !== undefined && d.code !== filter.code) return false;
    if (
      filter.codeIncludes !== undefined &&
      !d.code.includes(filter.codeIncludes) &&
      !(d.rule ?? "").includes(filter.codeIncludes)
    )
      return false;
    if (filter.kind !== undefined && d.kind !== filter.kind) return false;
    if (filter.tool !== undefined && d.tool !== filter.tool) return false;
    if (targetRange !== undefined && (d.range === undefined || !rangesOverlap(d.range, targetRange))) return false;
    return true;
  });
}

/**
 * Group diagnostics by file. Project-wide diagnostics (no file) are grouped
 * under the `""` key so they are never silently dropped. Values are in
 * canonical sort order.
 */
export function groupByFile(
  diagnostics: readonly StaticDiagnostic[],
): ReadonlyMap<string, readonly StaticDiagnostic[]> {
  const sorted = [...diagnostics].sort(compareDiagnostics);
  const map = new Map<string, StaticDiagnostic[]>();
  for (const d of sorted) {
    const key = d.file ?? "";
    const list = map.get(key);
    if (list) list.push(d);
    else map.set(key, [d]);
  }
  return map;
}

export const groupDiagnosticsByFile = groupByFile;

// ---------------------------------------------------------------------------
// Result assembly
// ---------------------------------------------------------------------------

interface FinalizeMeta {
  readonly tool: string;
  readonly toolVersion?: string;
  readonly kind: DiagnosticKind;
  readonly runHash: string;
  readonly totalSeen: number;
  /** Base status when there are no issues/truncation (empty-input handling). */
  readonly baseStatus: StaticAnalysisStatus;
  readonly truncated?: boolean;
}

function finalize(
  raw: readonly StaticDiagnosticInput[],
  parseIssues: readonly DiagnosticParseIssue[],
  limits: readonly string[],
  meta: FinalizeMeta,
  options: ResolvedOptions,
): StaticAnalysisResult {
  const normalized = raw.map((d) => normalizeDiagnostic({ ...d, runHash: meta.runHash }, optionsToPublic(options)));
  const sorted = [...normalized].sort(compareDiagnostics);
  const seen = new Set<string>();
  const deduped: StaticDiagnostic[] = [];
  for (const d of sorted) {
    if (seen.has(d.key)) continue;
    seen.add(d.key);
    deduped.push(d);
  }
  const dupCount = sorted.length - deduped.length;
  const capped = deduped.slice(0, options.maxDiagnostics);
  const capTruncated = deduped.length > capped.length;
  const anyTruncated = Boolean(meta.truncated) || capTruncated || capped.some((d) => d.truncated === true);
  const allLimits = [...limits];
  if (capTruncated) {
    allLimits.push(
      `diagnostic cap reached (max ${options.maxDiagnostics}); ${deduped.length - capped.length} exceeded diagnostic(s) omitted`,
    );
  }
  if (dupCount > 0) allLimits.push(`removed ${dupCount} duplicate diagnostic(s)`);
  const issues = parseIssues.slice(0, MAX_PARSE_ISSUES);
  if (parseIssues.length > issues.length) {
    allLimits.push(`parse issue list capped at ${MAX_PARSE_ISSUES}; ${parseIssues.length - issues.length} omitted`);
  }
  let status: StaticAnalysisStatus;
  if (anyTruncated) status = capped.length > 0 ? "partial" : meta.baseStatus === "complete" ? "partial" : "unknown";
  else if (issues.length > 0) status = capped.length > 0 ? "partial" : "unknown";
  else status = meta.baseStatus;

  const counts: DiagnosticCounts = {
    total: capped.length,
    errors: capped.filter((d) => d.severity === "error").length,
    warnings: capped.filter((d) => d.severity === "warning").length,
    infos: capped.filter((d) => d.severity === "info").length,
    notes: capped.filter((d) => d.severity === "note").length,
  };
  return {
    status,
    tool: meta.tool,
    ...(meta.toolVersion !== undefined ? { toolVersion: meta.toolVersion } : {}),
    kind: meta.kind,
    diagnostics: capped,
    parseIssues: issues,
    limits: allLimits,
    runHash: meta.runHash,
    truncated: anyTruncated,
    totalSeen: meta.totalSeen,
    counts,
  };
}

function optionsToPublic(o: ResolvedOptions): StaticAnalysisOptions {
  return {
    maxDiagnostics: o.maxDiagnostics,
    maxMessageLength: o.maxMessageLength,
    maxRelated: o.maxRelated,
    workspaceRoot: o.workspaceRoot,
    tool: o.tool,
    toolVersion: o.toolVersion,
    source: o.source,
    exitCode: o.exitCode,
    runHash: o.runHash,
  };
}

/** Merge several parse results: diagnostics merged/deduped, issues/limits concatenated, worst status wins. */
export function mergeDiagnosticResults(
  results: readonly StaticAnalysisResult[],
  options?: StaticAnalysisOptions,
): StaticAnalysisResult {
  const o = resolveOptions(options);
  const diagnostics =
    options !== undefined
      ? mergeDiagnostics(results.flatMap((r) => [...r.diagnostics]), options)
      : mergeDiagnostics(results.flatMap((r) => [...r.diagnostics]));
  const capped = diagnostics.slice(0, o.maxDiagnostics);
  const truncated = diagnostics.length > capped.length || results.some((r) => r.truncated);
  const limits = [...results.flatMap((r) => [...r.limits])];
  if (diagnostics.length > capped.length) {
    limits.push(`diagnostic cap reached (max ${o.maxDiagnostics}); ${diagnostics.length - capped.length} exceeded diagnostic(s) omitted`);
  }
  const statusRank: Readonly<Record<StaticAnalysisStatus, number>> = { complete: 0, partial: 1, unknown: 2 };
  const status =
    capped.length === 0 && results.some((r) => r.status === "unknown")
      ? "unknown"
      : results.reduce<StaticAnalysisStatus>(
          (worst, r) => (statusRank[r.status] > statusRank[worst] ? r.status : worst),
          "complete",
        );
  const first = results[0];
  return {
    status: truncated && capped.length > 0 && status === "complete" ? "partial" : status,
    tool: first?.tool ?? "unknown",
    ...(first?.toolVersion !== undefined ? { toolVersion: first.toolVersion } : {}),
    kind: first?.kind ?? "unknown",
    diagnostics: capped,
    parseIssues: results.flatMap((r) => [...r.parseIssues]).slice(0, MAX_PARSE_ISSUES),
    limits,
    runHash: computeRunHash("merged", results.map((r) => r.runHash).join("\u0000")),
    truncated,
    totalSeen: results.reduce((sum, r) => sum + r.totalSeen, 0),
    counts: {
      total: capped.length,
      errors: capped.filter((d) => d.severity === "error").length,
      warnings: capped.filter((d) => d.severity === "warning").length,
      infos: capped.filter((d) => d.severity === "info").length,
      notes: capped.filter((d) => d.severity === "note").length,
    },
  };
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

const ANSI = /\u001b\[|\u001b\][^\u0007]*\u0007|\u001b[@-Z\\-_]/g;

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex -- stripping producer colour codes is the point.
  return text.replace(/\u001b\[[0-9;]*m/g, "").replace(ANSI, "");
}

function toTextLines(input: unknown): { lines: string[]; invalid: boolean } {
  if (typeof input !== "string") return { lines: [], invalid: true };
  return { lines: stripAnsi(input).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n"), invalid: false };
}

function snippet(line: string): string {
  return line.length > 200 ? `${line.slice(0, 197)}...` : line;
}

// ---------------------------------------------------------------------------
// tsc parser
// ---------------------------------------------------------------------------

const TSC_PRETTY = /^(.*):(\d+):(\d+) - (error|warning) (TS\d+):\s?(.*)$/;
const TSC_NONPRETTY = /^(.*)\((\d+),(\d+)\): (error|warning) (TS\d+):\s?(.*)$/;
const TSC_PROJECT = /^(error|warning) (TS\d+):\s?(.*)$/;
const TSC_FOOTER = /^Found (\d+) errors?(?:\b.*)?$/;

export function parseTypeScriptDiagnostics(
  input: unknown,
  options?: StaticAnalysisOptions,
): StaticAnalysisResult {
  try {
    return parseTscInternal(input, options);
  } catch (err) {
    return unexpected("tsc", "type", input, err, options);
  }
}

function parseTscInternal(input: unknown, options?: StaticAnalysisOptions): StaticAnalysisResult {
  const o = resolveOptions(options);
  const tool = o.tool ?? "tsc";
  const runHash = o.runHash ?? computeRunHash(tool, typeof input === "string" ? input : safeStringify(input), o.toolVersion);
  const { lines, invalid: invalidInput } = toTextLines(input);
  const issues: DiagnosticParseIssue[] = [];
  const limits: string[] = [];
  if (invalidInput) {
    issues.push({ code: "invalid-input", message: "tsc output must be a string" });
    return finalize([], issues, limits, { tool, toolVersion: o.toolVersion, kind: "type", runHash, totalSeen: 0, baseStatus: "unknown" }, o);
  }
  const nonBlank = lines.filter((l) => l.trim() !== "");
  if (nonBlank.length === 0) {
    if (o.exitCode === 0) {
      return finalize([], [], limits, { tool, toolVersion: o.toolVersion, kind: "type", runHash, totalSeen: 0, baseStatus: "complete" }, o);
    }
    issues.push({
      code: "empty-input",
      message: "empty tsc output without a successful exit status: a clean compile cannot be confirmed",
    });
    return finalize([], issues, limits, { tool, toolVersion: o.toolVersion, kind: "type", runHash, totalSeen: 0, baseStatus: "unknown" }, o);
  }

  const raw: StaticDiagnosticInput[] = [];
  let totalSeen = 0;
  let lastPretty = false;
  let footerErrors: number | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.trim() === "") continue;

    const footer = TSC_FOOTER.exec(line.trim());
    if (footer !== null) {
      footerErrors = Number(footer[1]);
      continue;
    }

    const pretty = TSC_PRETTY.exec(line);
    const plain = pretty === null ? TSC_NONPRETTY.exec(line) : null;
    const located = pretty ?? plain;
    if (located !== null) {
      const [, file, lineNo, colNo, sev, code, message] = located as unknown as [
        string, string, string, string, string, string, string,
      ];
      totalSeen += 1;
      lastPretty = pretty !== null;
      raw.push({
        source: o.source ?? tool,
        tool,
        toolVersion: o.toolVersion,
        kind: "type",
        severity: sev as DiagnosticSeverity,
        code,
        message,
        file,
        range: { startLine: Number(lineNo), startColumn: Number(colNo) },
        provenance: pretty !== null ? "tsc:pretty" : "tsc:text",
        raw: snippet(line),
      });
      continue;
    }

    const project = TSC_PROJECT.exec(line);
    if (project !== null) {
      totalSeen += 1;
      lastPretty = false;
      raw.push({
        source: o.source ?? tool,
        tool,
        toolVersion: o.toolVersion,
        kind: "type",
        severity: project[1] as DiagnosticSeverity,
        code: project[2] as string,
        message: project[3] as string,
        provenance: "tsc:text",
        raw: snippet(line),
      });
      continue;
    }

    // Pretty-mode source excerpts: gutter lines (`12 const x = …`) and tilde markers.
    if (lastPretty && raw.length > 0 && (/^\s*\d+\s+\S/.test(line) || /^[\s~]+$/.test(line) && line.includes("~"))) {
      continue;
    }

    if ((line.startsWith(" ") || line.startsWith("\t")) && raw.length > 0) {
      const last = raw[raw.length - 1] as StaticDiagnosticInput;
      raw[raw.length - 1] = { ...last, message: `${last.message ?? ""}\n${line.trim()}` };
      continue;
    }

    issues.push({ code: "unrecognized-line", message: `line is not a TypeScript diagnostic: ${JSON.stringify(snippet(line))}`, line: i + 1 });
  }

  if (footerErrors !== undefined) {
    const errorCount = raw.filter((d) => d.severity === "error").length;
    if (errorCount !== footerErrors) {
      issues.push({
        code: "count-mismatch",
        message: `tsc footer reports ${footerErrors} error(s) but ${errorCount} were parsed`,
      });
    }
  }
  if (raw.length === 0 && issues.length === 0) {
    issues.push({ code: "unrecognized-line", message: "text does not look like TypeScript diagnostics" });
  }
  return finalize(
    raw,
    issues,
    limits,
    { tool, toolVersion: o.toolVersion, kind: "type", runHash, totalSeen, baseStatus: "complete" },
    o,
  );
}

// ---------------------------------------------------------------------------
// ESLint text parser (unix / compact / stylish)
// ---------------------------------------------------------------------------

const ESLINT_UNIX = /^(.+):(\d+):(\d+):\s+(error|warning|info|note)\s+(.*\S)\s*$/i;
const ESLINT_COMPACT = /^(.+): line (\d+), col (\d+), (Error|Warning|Info|Note) - (.*\S)\s*$/;
const ESLINT_STYLISH = /^\s+(\d+):(\d+)\s+(error|warning|info|note)\s+(.*\S)\s*$/i;
const ESLINT_SUMMARY = /^(?:✖\s+)?(\d+) problems? \((\d+) errors?, (\d+) warnings?\)/;
const RULE_PAREN = /^([\s\S]*\S)\s+\(([^()\s]+)\)\s*$/;
const RULE_TOKEN = /^[A-Za-z@][\w\-@\/\.]*$/;

function splitRule(message: string): { message: string; rule?: string } {
  const m = RULE_PAREN.exec(message);
  if (m !== null && RULE_TOKEN.test(m[2] as string)) {
    return { message: m[1] as string, rule: m[2] as string };
  }
  return { message };
}

function splitStylishRule(rest: string): { message: string; rule?: string } {
  const m = /^([\s\S]*\S)\s{2,}([^\s]+)$/.exec(rest);
  if (m !== null && RULE_TOKEN.test(m[2] as string)) {
    return { message: m[1] as string, rule: m[2] as string };
  }
  return { message: rest };
}

export function parseEslintText(input: unknown, options?: StaticAnalysisOptions): StaticAnalysisResult {
  try {
    return parseEslintTextInternal(input, options);
  } catch (err) {
    return unexpected("eslint", "lint", input, err, options);
  }
}

function parseEslintTextInternal(input: unknown, options?: StaticAnalysisOptions): StaticAnalysisResult {
  const o = resolveOptions(options);
  const tool = o.tool ?? "eslint";
  const runHash = o.runHash ?? computeRunHash(tool, typeof input === "string" ? input : safeStringify(input), o.toolVersion);
  const { lines, invalid: invalidInput } = toTextLines(input);
  const issues: DiagnosticParseIssue[] = [];
  if (invalidInput) {
    issues.push({ code: "invalid-input", message: "eslint output must be a string" });
    return finalize([], issues, [], { tool, toolVersion: o.toolVersion, kind: "lint", runHash, totalSeen: 0, baseStatus: "unknown" }, o);
  }
  if (lines.every((l) => l.trim() === "")) {
    if (o.exitCode === 0) {
      return finalize([], [], [], { tool, toolVersion: o.toolVersion, kind: "lint", runHash, totalSeen: 0, baseStatus: "complete" }, o);
    }
    issues.push({ code: "empty-input", message: "empty eslint output without a successful exit status: a clean run cannot be confirmed" });
    return finalize([], issues, [], { tool, toolVersion: o.toolVersion, kind: "lint", runHash, totalSeen: 0, baseStatus: "unknown" }, o);
  }

  const raw: StaticDiagnosticInput[] = [];
  let totalSeen = 0;
  let currentFile: string | undefined;
  let pendingHeader: { file: string; line: number } | undefined;
  let summary: { errors: number; warnings: number } | undefined;

  const flushPending = (): void => {
    if (pendingHeader !== undefined) {
      issues.push({
        code: "unrecognized-line",
        message: `line is not an ESLint diagnostic: ${JSON.stringify(snippet(pendingHeader.file))}`,
        line: pendingHeader.line,
      });
      pendingHeader = undefined;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.trim() === "") continue;

    const summaryMatch = ESLINT_SUMMARY.exec(line.trim());
    if (summaryMatch !== null) {
      flushPending();
      summary = { errors: Number(summaryMatch[2]), warnings: Number(summaryMatch[3]) };
      continue;
    }

    const unix = ESLINT_UNIX.exec(line);
    if (unix !== null) {
      flushPending();
      const [, file, lineNo, colNo, sev, rest] = unix as unknown as [string, string, string, string, string, string];
      const { message, rule } = splitRule(rest);
      totalSeen += 1;
      raw.push({
        source: o.source ?? tool, tool, toolVersion: o.toolVersion, kind: "lint",
        severity: sev.toLowerCase() as DiagnosticSeverity,
        code: rule ?? "", rule, message, file,
        range: { startLine: Number(lineNo), startColumn: Number(colNo) },
        provenance: "eslint:unix", raw: snippet(line),
      });
      currentFile = undefined;
      continue;
    }

    const compact = ESLINT_COMPACT.exec(line);
    if (compact !== null) {
      flushPending();
      const [, file, lineNo, colNo, sev, rest] = compact as unknown as [string, string, string, string, string, string];
      const { message, rule } = splitRule(rest);
      totalSeen += 1;
      raw.push({
        source: o.source ?? tool, tool, toolVersion: o.toolVersion, kind: "lint",
        severity: sev.toLowerCase() as DiagnosticSeverity,
        code: rule ?? "", rule, message, file,
        range: { startLine: Number(lineNo), startColumn: Number(colNo) },
        provenance: "eslint:compact", raw: snippet(line),
      });
      currentFile = undefined;
      continue;
    }

    const stylish = ESLINT_STYLISH.exec(line);
    if (stylish !== null && currentFile !== undefined) {
      const [, lineNo, colNo, sev, rest] = stylish as unknown as [string, string, string, string, string];
      const { message, rule } = splitStylishRule(rest);
      totalSeen += 1;
      pendingHeader = undefined;
      raw.push({
        source: o.source ?? tool, tool, toolVersion: o.toolVersion, kind: "lint",
        severity: sev.toLowerCase() as DiagnosticSeverity,
        code: rule ?? "", rule, message, file: currentFile,
        range: { startLine: Number(lineNo), startColumn: Number(colNo) },
        provenance: "eslint:stylish", raw: snippet(line),
      });
      continue;
    }

    if (!line.startsWith(" ") && !line.startsWith("\t")) {
      // Stylish file header: a bare path line. Only honest if a diagnostic follows.
      flushPending();
      currentFile = line.trim();
      pendingHeader = { file: currentFile, line: i + 1 };
      continue;
    }

    flushPending();
    issues.push({ code: "unrecognized-line", message: `line is not an ESLint diagnostic: ${JSON.stringify(snippet(line))}`, line: i + 1 });
  }
  flushPending();

  if (summary !== undefined) {
    const errors = raw.filter((d) => d.severity === "error").length;
    const warnings = raw.filter((d) => d.severity === "warning").length;
    if (errors !== summary.errors || warnings !== summary.warnings) {
      issues.push({
        code: "count-mismatch",
        message: `eslint summary reports ${summary.errors} error(s) and ${summary.warnings} warning(s) but ${errors}/${warnings} were parsed`,
      });
    }
  }

  return finalize(
    raw,
    issues,
    [],
    { tool, toolVersion: o.toolVersion, kind: "lint", runHash, totalSeen, baseStatus: "complete" },
    o,
  );
}

// ---------------------------------------------------------------------------
// ESLint JSON parser
// ---------------------------------------------------------------------------

export function parseEslintJson(input: unknown, options?: StaticAnalysisOptions): StaticAnalysisResult {
  try {
    return parseEslintJsonInternal(input, options);
  } catch (err) {
    return unexpected("eslint", "lint", input, err, options);
  }
}

function parseEslintJsonInternal(input: unknown, options?: StaticAnalysisOptions): StaticAnalysisResult {
  const o = resolveOptions(options);
  const tool = o.tool ?? "eslint";
  const runHash = o.runHash ?? computeRunHash(tool, typeof input === "string" ? input : safeStringify(input), o.toolVersion);
  const issues: DiagnosticParseIssue[] = [];
  let parsed: unknown;
  if (typeof input === "string") {
    try {
      parsed = JSON.parse(input);
    } catch {
      issues.push({ code: "invalid-json", message: "eslint JSON output is not valid JSON" });
      return finalize([], issues, [], { tool, toolVersion: o.toolVersion, kind: "lint", runHash, totalSeen: 0, baseStatus: "unknown" }, o);
    }
  } else {
    parsed = input;
  }
  if (!Array.isArray(parsed)) {
    issues.push({ code: "invalid-eslint-json", message: "eslint JSON output must be an array of file results" });
    return finalize([], issues, [], { tool, toolVersion: o.toolVersion, kind: "lint", runHash, totalSeen: 0, baseStatus: "unknown" }, o);
  }

  const raw: StaticDiagnosticInput[] = [];
  let totalSeen = 0;
  let index = 0;
  for (const entry of parsed) {
    const entryIndex = index;
    index += 1;
    if (entry === null || typeof entry !== "object") {
      issues.push({ code: "invalid-result", message: "eslint file result is not an object", index: entryIndex });
      continue;
    }
    const fileResult = entry as { filePath?: unknown; messages?: unknown };
    const file = typeof fileResult.filePath === "string" ? fileResult.filePath : undefined;
    if (!Array.isArray(fileResult.messages)) {
      issues.push({ code: "invalid-result", message: "eslint file result has no messages array", index: entryIndex });
      continue;
    }
    for (const msg of fileResult.messages as unknown[]) {
      totalSeen += 1;
      if (msg === null || typeof msg !== "object") {
        issues.push({ code: "invalid-result", message: "eslint message is not an object", index: totalSeen - 1 });
        continue;
      }
      const m = msg as {
        line?: unknown; column?: unknown; endLine?: unknown; endColumn?: unknown;
        severity?: unknown; message?: unknown; ruleId?: unknown; fatal?: unknown;
      };
      const rule = typeof m.ruleId === "string" && m.ruleId !== "" ? m.ruleId : undefined;
      raw.push({
        source: o.source ?? tool, tool, toolVersion: o.toolVersion, kind: "lint",
        severity: m.fatal === true ? "error" : m.severity === 2 ? "error" : m.severity === 1 ? "warning" : "info",
        code: rule ?? "", rule,
        message: typeof m.message === "string" ? m.message : "",
        file,
        range: {
          startLine: typeof m.line === "number" ? m.line : 1,
          startColumn: typeof m.column === "number" ? m.column : 1,
          ...(typeof m.endLine === "number" ? { endLine: m.endLine } : {}),
          ...(typeof m.endColumn === "number" ? { endColumn: m.endColumn } : {}),
        },
        provenance: "eslint:json",
      });
    }
  }
  return finalize(
    raw,
    issues,
    [],
    { tool, toolVersion: o.toolVersion, kind: "lint", runHash, totalSeen, baseStatus: "complete" },
    o,
  );
}

// ---------------------------------------------------------------------------
// SARIF parser
// ---------------------------------------------------------------------------

function sarifKindFor(toolName: string, tags: readonly string[]): DiagnosticKind {
  const name = toolName.toLowerCase();
  const tagText = tags.join(" ").toLowerCase();
  if (/security|codeql|semgrep|bandit|snyk/.test(name) || /\bsecurity\b/.test(tagText)) return "security";
  if (/eslint|biome|ruff|flake8|pylint|clippy|shellcheck/.test(name)) return "lint";
  if (/tsc|typescript|mypy|pyright|gcc|clang/.test(name)) return "type";
  return "unknown";
}

function sarifLevel(level: unknown): DiagnosticSeverity | undefined {
  switch (level) {
    case "error": return "error";
    case "warning": return "warning";
    case "note": return "note";
    case "none": return "info";
    default: return undefined;
  }
}

interface SarifRuleInfo {
  readonly level?: DiagnosticSeverity;
  readonly message?: string;
  readonly tags: readonly string[];
}

export function parseSarif(input: unknown, options?: StaticAnalysisOptions): StaticAnalysisResult {
  try {
    return parseSarifInternal(input, options);
  } catch (err) {
    return unexpected("sarif", "unknown", input, err, options);
  }
}

function parseSarifInternal(input: unknown, options?: StaticAnalysisOptions): StaticAnalysisResult {
  const o = resolveOptions(options);
  const runHash =
    o.runHash ?? computeRunHash(o.tool ?? "sarif", typeof input === "string" ? input : safeStringify(input), o.toolVersion);
  const issues: DiagnosticParseIssue[] = [];
  let parsed: unknown = input;
  if (typeof input === "string") {
    try {
      parsed = JSON.parse(input);
    } catch {
      issues.push({ code: "invalid-json", message: "SARIF input is not valid JSON" });
      return finalize([], issues, [], { tool: o.tool ?? "unknown", toolVersion: o.toolVersion, kind: "unknown", runHash, totalSeen: 0, baseStatus: "unknown" }, o);
    }
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    issues.push({ code: "invalid-sarif", message: "SARIF document must be a JSON object" });
    return finalize([], issues, [], { tool: o.tool ?? "unknown", toolVersion: o.toolVersion, kind: "unknown", runHash, totalSeen: 0, baseStatus: "unknown" }, o);
  }
  const doc = parsed as { version?: unknown; runs?: unknown };
  const version = typeof doc.version === "string" ? doc.version : undefined;
  if (version !== "2.1.0") {
    issues.push({
      code: "unsupported-version",
      message: `unsupported SARIF version ${JSON.stringify(version ?? null)}; expected "2.1.0" (parsed best-effort)`,
    });
  }
  if (!Array.isArray(doc.runs)) {
    issues.push({ code: "invalid-sarif", message: "SARIF document has no runs array" });
    return finalize([], issues, [], { tool: o.tool ?? "unknown", toolVersion: o.toolVersion, kind: "unknown", runHash, totalSeen: 0, baseStatus: "unknown" }, o);
  }

  const raw: StaticDiagnosticInput[] = [];
  let totalSeen = 0;
  let firstTool = o.tool ?? "unknown";
  let firstVersion = o.toolVersion;
  let firstKind: DiagnosticKind = "unknown";

  for (const runValue of doc.runs as unknown[]) {
    if (runValue === null || typeof runValue !== "object") {
      issues.push({ code: "invalid-result", message: "SARIF run is not an object" });
      continue;
    }
    const run = runValue as {
      tool?: { driver?: { name?: unknown; version?: unknown; semver?: unknown; rules?: unknown } };
      results?: unknown;
    };
    const driver = run.tool?.driver ?? {};
    const toolName = o.tool ?? (typeof driver.name === "string" && driver.name !== "" ? driver.name : "unknown");
    const toolVersion =
      o.toolVersion ??
      (typeof driver.version === "string" ? driver.version : typeof driver.semver === "string" ? driver.semver : undefined);
    if (totalSeen === 0 && raw.length === 0) {
      firstTool = toolName;
      firstVersion = toolVersion;
    }

    const rules = new Map<string, SarifRuleInfo>();
    if (Array.isArray(driver.rules)) {
      for (const ruleValue of driver.rules as unknown[]) {
        if (ruleValue === null || typeof ruleValue !== "object") continue;
        const rule = ruleValue as {
          id?: unknown;
          defaultConfiguration?: { level?: unknown };
          shortDescription?: { text?: unknown };
          properties?: { tags?: unknown };
        };
        if (typeof rule.id !== "string" || rule.id === "") continue;
        const tags = Array.isArray(rule.properties?.tags)
          ? (rule.properties.tags as unknown[]).filter((t): t is string => typeof t === "string")
          : [];
        rules.set(rule.id, {
          level: sarifLevel(rule.defaultConfiguration?.level),
          message: typeof rule.shortDescription?.text === "string" ? rule.shortDescription.text : undefined,
          tags,
        });
      }
    }
    const runKind = sarifKindFor(toolName, [...rules.values()].flatMap((r) => [...r.tags]));
    if (raw.length === 0 && totalSeen === 0) firstKind = runKind;

    if (!Array.isArray(run.results)) {
      issues.push({ code: "invalid-result", message: "SARIF run has no results array" });
      continue;
    }

    for (const resultValue of run.results as unknown[]) {
      const resultIndex = totalSeen;
      totalSeen += 1;
      if (resultValue === null || typeof resultValue !== "object") {
        issues.push({ code: "invalid-result", message: "SARIF result is not an object", index: resultIndex });
        continue;
      }
      const result = resultValue as {
        ruleId?: unknown; rule?: { id?: unknown };
        level?: unknown; message?: { text?: unknown; id?: unknown };
        locations?: unknown; relatedLocations?: unknown;
      };
      const ruleId =
        typeof result.ruleId === "string" && result.ruleId !== ""
          ? result.ruleId
          : typeof result.rule?.id === "string" && result.rule.id !== ""
            ? result.rule.id
            : undefined;
      const ruleInfo = ruleId !== undefined ? rules.get(ruleId) : undefined;
      const messageText =
        typeof result.message?.text === "string"
          ? result.message.text
          : (ruleInfo?.message ?? (typeof result.message?.id === "string" ? result.message.id : ""));
      const severity = sarifLevel(result.level) ?? ruleInfo?.level ?? "warning";

      const locations = Array.isArray(result.locations) ? (result.locations as unknown[]) : [];
      let file: string | undefined;
      let range: Partial<DiagnosticRange> | undefined;
      const related: RelatedLocation[] = [];
      let locationBroken = false;
      const readLocation = (loc: unknown): RelatedLocation | undefined => {
        if (loc === null || typeof loc !== "object") return undefined;
        const physical = (loc as { physicalLocation?: unknown }).physicalLocation;
        if (physical === null || typeof physical !== "object") return undefined;
        const p = physical as {
          artifactLocation?: { uri?: unknown };
          region?: { startLine?: unknown; startColumn?: unknown; endLine?: unknown; endColumn?: unknown };
        };
        const uri = typeof p.artifactLocation?.uri === "string" ? p.artifactLocation.uri : undefined;
        const region = p.region ?? {};
        const range = normalizeRange({
          startLine: typeof region.startLine === "number" ? region.startLine : 1,
          startColumn: typeof region.startColumn === "number" ? region.startColumn : 1,
          ...(typeof region.endLine === "number" ? { endLine: region.endLine } : {}),
          ...(typeof region.endColumn === "number" ? { endColumn: region.endColumn } : {}),
        });
        return {
          ...(uri !== undefined ? { file: uri } : {}),
          ...(range !== undefined ? { range } : {}),
        };
      };

      if (locations.length > 0) {
        const primary = readLocation(locations[0]);
        if (primary !== undefined) {
          file = primary.file;
          range = primary.range;
        } else {
          locationBroken = true;
        }
        for (const extra of locations.slice(1)) {
          const loc = readLocation(extra);
          if (loc !== undefined) related.push(loc);
        }
      }
      if (Array.isArray(result.relatedLocations)) {
        for (const relValue of result.relatedLocations as unknown[]) {
          if (relValue === null || typeof relValue !== "object") continue;
          const rel = relValue as { message?: { text?: unknown } };
          const loc = readLocation(relValue);
          if (loc !== undefined) {
            related.push({
              ...loc,
              ...(typeof rel.message?.text === "string" ? { message: rel.message.text } : {}),
            });
          }
        }
      }
      if (messageText === "" || locationBroken || (locations.length === 0 && !Array.isArray(result.locations))) {
        issues.push({
          code: "invalid-result",
          message: `SARIF result ${resultIndex} is missing ${messageText === "" ? "message text" : "a usable location"}`,
          index: resultIndex,
        });
      }

      raw.push({
        source: o.source ?? toolName,
        tool: toolName,
        toolVersion,
        kind: runKind,
        severity,
        code: ruleId ?? "",
        rule: ruleId,
        message: messageText,
        file,
        range,
        related: related.length > 0 ? related : undefined,
        provenance: `sarif:${version ?? "unknown"}`,
      });
    }
  }

  return finalize(
    raw,
    issues,
    [],
    { tool: firstTool, toolVersion: firstVersion, kind: firstKind, runHash, totalSeen, baseStatus: "complete" },
    o,
  );
}

// ---------------------------------------------------------------------------
// Generic test-failure summary parser
// ---------------------------------------------------------------------------

const TEST_FAIL = /^\s*FAIL\s+(\S+)(?:\s+\(.*\))?\s*$/;
const TEST_PASS = /^\s*PASS\s+\S+/;
const TEST_SUMMARY = /^(Test Suites:|Tests:|Snapshots:|Time:|Ran all\b)/;

export function parseTestFailureText(input: unknown, options?: StaticAnalysisOptions): StaticAnalysisResult {
  try {
    return parseTestFailureInternal(input, options);
  } catch (err) {
    return unexpected("test-failures", "test", input, err, options);
  }
}

function parseTestFailureInternal(input: unknown, options?: StaticAnalysisOptions): StaticAnalysisResult {
  const o = resolveOptions(options);
  const tool = o.tool ?? "test-failures";
  const runHash = o.runHash ?? computeRunHash(tool, typeof input === "string" ? input : safeStringify(input), o.toolVersion);
  const { lines, invalid: invalidInput } = toTextLines(input);
  const issues: DiagnosticParseIssue[] = [];
  if (invalidInput) {
    issues.push({ code: "invalid-input", message: "test failure output must be a string" });
    return finalize([], issues, [], { tool, toolVersion: o.toolVersion, kind: "test", runHash, totalSeen: 0, baseStatus: "unknown" }, o);
  }
  if (lines.every((l) => l.trim() === "")) {
    if (o.exitCode === 0) {
      return finalize([], [], [], { tool, toolVersion: o.toolVersion, kind: "test", runHash, totalSeen: 0, baseStatus: "complete" }, o);
    }
    issues.push({ code: "empty-input", message: "empty test output without a successful exit status: a clean run cannot be confirmed" });
    return finalize([], issues, [], { tool, toolVersion: o.toolVersion, kind: "test", runHash, totalSeen: 0, baseStatus: "unknown" }, o);
  }

  const raw: StaticDiagnosticInput[] = [];
  let totalSeen = 0;
  let accepting = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.trim() === "") {
      accepting = false;
      continue;
    }
    const fail = TEST_FAIL.exec(line);
    if (fail !== null) {
      totalSeen += 1;
      raw.push({
        source: o.source ?? tool,
        tool,
        toolVersion: o.toolVersion,
        kind: "test",
        severity: "error",
        code: "test-failure",
        message: `FAIL ${fail[1] as string}`,
        file: fail[1] as string,
        provenance: "test-failures:text",
        raw: snippet(line),
      });
      accepting = true;
      continue;
    }
    if (TEST_PASS.test(line) || TEST_SUMMARY.test(line.trim())) {
      accepting = false;
      continue;
    }
    if (accepting && raw.length > 0) {
      const last = raw[raw.length - 1] as StaticDiagnosticInput;
      raw[raw.length - 1] = { ...last, message: `${last.message ?? ""}\n${line.trim()}` };
      continue;
    }
    issues.push({ code: "unrecognized-line", message: `line is not a test-failure block: ${JSON.stringify(snippet(line))}`, line: i + 1 });
  }

  return finalize(
    raw,
    issues,
    [],
    { tool, toolVersion: o.toolVersion, kind: "test", runHash, totalSeen, baseStatus: "complete" },
    o,
  );
}

// ---------------------------------------------------------------------------
// Dispatcher / safety net
// ---------------------------------------------------------------------------

export function parseStaticAnalysisText(
  format: StaticAnalysisFormat,
  input: unknown,
  options?: StaticAnalysisOptions,
): StaticAnalysisResult {
  switch (format) {
    case "tsc":
      return parseTypeScriptDiagnostics(input, options);
    case "eslint-text":
      return parseEslintText(input, options);
    case "eslint-json":
      return parseEslintJson(input, options);
    case "sarif":
      return parseSarif(input, options);
    case "test-failures":
      return parseTestFailureText(input, options);
    default: {
      const o = resolveOptions(options);
      const tool = o.tool ?? "unknown";
      return finalize(
        [],
        [{ code: "invalid-input", message: `unsupported static-analysis format: ${JSON.stringify(String(format))}` }],
        [],
        {
          tool,
          toolVersion: o.toolVersion,
          kind: "unknown",
          runHash: o.runHash ?? computeRunHash(tool, safeStringify(input), o.toolVersion),
          totalSeen: 0,
          baseStatus: "unknown",
        },
        o,
      );
    }
  }
}

function unexpected(
  tool: string,
  kind: DiagnosticKind,
  input: unknown,
  err: unknown,
  options?: StaticAnalysisOptions,
): StaticAnalysisResult {
  const o = resolveOptions(options);
  const runHash = o.runHash ?? computeRunHash(tool, safeStringify(input), o.toolVersion);
  return finalize(
    [],
    [{ code: "invalid-input", message: `parser failed unexpectedly: ${err instanceof Error ? err.message : String(err)}` }],
    [],
    { tool: o.tool ?? tool, toolVersion: o.toolVersion, kind, runHash, totalSeen: 0, baseStatus: "unknown" },
    o,
  );
}
