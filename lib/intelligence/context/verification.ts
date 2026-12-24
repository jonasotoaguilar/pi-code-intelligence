/**
 * Claim-level Verification Gate (Context Engine P5, T16, S8/S1–S5).
 *
 * A candidate claim (a definition, an import, a caller, a test, a text or knowledge assertion…)
 * is a hint until it is checked. This module is the deterministic gate between candidates and
 * anything presented as fact: pure, deterministic, with no filesystem, model, tool or network
 * call by default. Current bytes are checked only through an injected `verifySourceRange`-like
 * callback (the shape of `lib/workspace/source.ts`'s `verifySourceRange` / `SourceReadOutcome`),
 * CIE origin/confidence labels come from the claim, and static diagnostics, test outcomes and
 * knowledge assertions are supplied as plain data. Nothing here reads the filesystem itself.
 *
 * Authority rules (the contract the tests pin):
 * - A claim is `supported` only when ALL of these hold: current bytes verify at the claimed
 *   range (hash matches when an expected hash was given), the CIE origin label is a high tier
 *   (`verified-origin` / `resolved-config` / `verified-syntax`), the claim kind is recognized,
 *   no injected evidence contradicts it, and no conflicting claim points elsewhere.
 * - `stale` (including a hash mismatch the verifier failed to report) and an evidence-text
 *   mismatch contradict the claim as anchored. An overlapping error-severity static diagnostic
 *   or a failed matching test outcome also contradicts it. `partial` source, `textual-candidate` /
 *   `unresolved` / absent origin, warnings and skipped tests cap a claim at `partial`.
 *   `missing`, `denied`, unverified (no callback), malformed and cancelled claims stay
 *   `unresolved`. Uncertainty is listed, never hidden and never upgraded.
 * - Knowledge is advisory: a knowledge claim or assertion never counts as code truth without
 *   current-code verification. Even a code-verified knowledge claim keeps its advisory flags.
 * - An optional injected model verifier (`verifierClient`) is OFF by default, advisory-only,
 *   bounded by a timeout and cancellation, and can never change the deterministic status:
 *   it cannot upgrade an unresolved claim, refute verified bytes, or override a deterministic
 *   contradiction (it is not even called for contradicted/invalid claims). Its failures,
 *   timeouts and cancellations degrade to recorded limits, never to fabricated support.
 *
 * Malformed claims and malformed injected results become `unresolved` entries with explicit
 * reasons; this module does not throw for claim/verifier conditions. Inputs are never mutated,
 * results are sorted deterministically (file, range, kind, id), and every list is capped.
 */

import type { DenialReason } from "../../../contracts/evidence.ts";

export const VERIFICATION_STATUSES = ["supported", "contradicted", "partial", "unresolved"] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const VERIFICATION_CLAIM_KINDS = [
  "definition",
  "import",
  "export",
  "caller",
  "test",
  "impact",
  "text",
  "knowledge",
  "static",
] as const;
export type VerificationClaimKind = (typeof VERIFICATION_CLAIM_KINDS)[number];

/**
 * CIE origin/confidence labels, most- to least-proven. `verified-origin` (architecture doc) and
 * `resolved-config` (resolver) are the same high tier; `verified-syntax` is proven inside one
 * file by syntax facts; `textual-candidate` is a heuristic match with no verified binding origin.
 */
export const VERIFICATION_ORIGIN_LABELS = [
  "verified-origin",
  "resolved-config",
  "verified-syntax",
  "textual-candidate",
  "unresolved",
] as const;
export type VerificationOriginLabel = (typeof VERIFICATION_ORIGIN_LABELS)[number];
export type VerificationOriginTier = "high" | "textual" | "unresolved";

export type VerificationConfidence = "high" | "medium" | "low" | "unresolved";

/** Bounds: a batch, and the injected evidence scanned per batch, are always capped. */
export const DEFAULT_MAX_VERIFICATION_CLAIMS = 200;
export const MAX_VERIFICATION_CLAIMS = 1_000;
export const DEFAULT_MAX_VERIFICATION_DIAGNOSTICS = 500;
export const MAX_VERIFICATION_MATCHED = 20;
export const DEFAULT_VERIFIER_TIMEOUT_MS = 5_000;
export const MAX_VERIFIER_TIMEOUT_MS = 30_000;

export interface VerificationRange {
  readonly startLine: number;
  readonly endLine: number;
}

/**
 * One claim to verify. Accepting candidate-shaped aliases (`relativePath`/`symbol`/`contentHash`,
 * as on a retrieval `Candidate`) keeps the gate usable directly over candidate lists.
 */
export interface VerificationClaimInput {
  readonly id?: string;
  readonly statement?: string;
  readonly kind?: string;
  readonly target?: string;
  readonly file?: string;
  readonly relativePath?: string;
  readonly path?: string;
  readonly range?: VerificationRange;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly symbol?: string;
  readonly expectedHash?: string;
  readonly contentHash?: string;
  readonly originLabel?: string;
  readonly origin?: string;
  readonly evidenceText?: string;
  readonly expectedText?: string;
  /** Knowledge claims/assertions are advisory; this flag (or kind/source) marks them. */
  readonly advisory?: boolean;
  readonly source?: string;
  /** Claims sharing a key (or naming the same target+kind) at different locations conflict. */
  readonly conflictKey?: string;
  readonly contradicts?: readonly string[];
  readonly diagnostics?: readonly StaticDiagnosticInput[];
  readonly testOutcomes?: readonly TestOutcomeInput[];
  readonly knowledgeAssertions?: readonly KnowledgeAssertionInput[];
  [key: string]: unknown;
}

/** The normalized claim retained on every result (a copy; the input is never mutated). */
export interface NormalizedVerificationClaim {
  readonly id: string;
  readonly kind?: VerificationClaimKind;
  readonly statement?: string;
  readonly target?: string;
  readonly file?: string;
  readonly range?: VerificationRange;
  readonly expectedHash?: string;
  readonly originLabel?: VerificationOriginLabel;
  readonly evidenceText?: string;
}

/** Request handed to the injected current-bytes verifier — the `verifySourceRange` shape. */
export interface SourceVerificationRequest {
  readonly relativePath: string;
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly expectedContentHash?: string;
  readonly expectedText?: string;
  readonly target?: string;
  readonly symbol?: string;
}

/**
 * Minimal structural result of a current-bytes check. Deliberately loose (all fields optional
 * except `status`) so a real `SourceReadOutcome` from `verifySourceRange` is assignable to it,
 * while malformed results are normalized to `unresolved` instead of trusted.
 */
export interface SourceVerificationResult {
  readonly status: string;
  readonly contentHash?: string;
  readonly currentHash?: string;
  readonly text?: string;
  readonly lineCount?: number;
  readonly truncated?: boolean;
  readonly limit?: string;
  readonly detail?: string;
  readonly reason?: string;
  readonly current?: { readonly contentHash?: string; readonly lineCount?: number };
  readonly ref?: {
    readonly relativePath?: string;
    readonly contentHash?: string;
    readonly startLine?: number;
    readonly endLine?: number;
  };
  readonly stale?: { readonly detail?: string; readonly reason?: string };
}

export type SourceRangeVerifier = (
  request: SourceVerificationRequest,
) => SourceVerificationResult | Promise<SourceVerificationResult>;

export type SourceVerificationStatus =
  | "verified"
  | "partial"
  | "stale"
  | "missing"
  | "denied"
  | "unverified"
  | "invalid";

/**
 * Minimal static diagnostic. Normalized adapters (T15) and older minimal shapes
 * (`{path, line, severity, code, message}`) are both accepted; unknown shapes are ignored
 * with a recorded limit rather than guessed at.
 */
export interface StaticDiagnosticInput {
  readonly file?: string;
  readonly relativePath?: string;
  readonly path?: string;
  readonly range?: VerificationRange;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly line?: number;
  readonly severity?: string;
  readonly code?: string;
  readonly message?: string;
  readonly source?: string;
  readonly tool?: string;
  [key: string]: unknown;
}

export interface NormalizedStaticDiagnostic {
  readonly file?: string;
  readonly range?: VerificationRange;
  readonly severity: "error" | "warning" | "info";
  readonly code?: string;
  readonly message: string;
  readonly source?: string;
}

/** Minimal test outcome/oracle status. A pass corroborates; only verification supports. */
export interface TestOutcomeInput {
  readonly id?: string;
  readonly name?: string;
  readonly claimId?: string;
  readonly target?: string;
  readonly file?: string;
  readonly relativePath?: string;
  readonly path?: string;
  readonly range?: VerificationRange;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly status?: string;
  [key: string]: unknown;
}

export interface NormalizedTestOutcome {
  readonly id: string;
  readonly claimId?: string;
  readonly target?: string;
  readonly file?: string;
  readonly range?: VerificationRange;
  readonly status: "passed" | "failed" | "skipped" | "unknown";
}

/** An advisory knowledge assertion (docs/memory). It flags a claim; it never supports one. */
export interface KnowledgeAssertionInput {
  readonly id?: string;
  readonly claimId?: string;
  readonly target?: string;
  readonly file?: string;
  readonly relativePath?: string;
  readonly range?: VerificationRange;
  readonly statement?: string;
  [key: string]: unknown;
}

/** Advisory-only assessment from an optional future model/agent verifier stage. */
export interface VerificationModelAssessment {
  readonly verdict?: string;
  /** Alias accepted for `verdict` (some clients report their assessment as a status). */
  readonly status?: string;
  readonly detail?: string;
}

export interface VerificationModelRequest {
  readonly claim: NormalizedVerificationClaim;
  readonly deterministicStatus: VerificationStatus;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
}

/**
 * Optional injected model verifier. OFF by default (absent = never called). Advisory-only by
 * contract: its verdict is recorded, never applied to the deterministic status.
 */
export interface VerificationModelClient {
  readonly assessClaim?: (request: VerificationModelRequest) => Promise<VerificationModelAssessment>;
}

export interface VerificationDeps {
  /** Injected current-bytes verifier. Absent = every code claim stays unverified/unresolved. */
  readonly verifySourceRange?: SourceRangeVerifier;
  readonly diagnostics?: readonly StaticDiagnosticInput[];
  readonly testOutcomes?: readonly TestOutcomeInput[];
  readonly knowledgeAssertions?: readonly KnowledgeAssertionInput[];
  /** Optional model verifier; never called unless supplied, and never authoritative. */
  readonly verifierClient?: VerificationModelClient;
  readonly verifierTimeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly maxClaims?: number;
  readonly maxDiagnostics?: number;
}

export interface VerifiedAgainstCode {
  readonly status: SourceVerificationStatus;
  readonly contentHash?: string;
  readonly currentHash?: string;
  readonly lineCount?: number;
  readonly detail?: string;
}

export interface VerificationConflictRef {
  readonly claimId: string;
  readonly detail: string;
}

export interface VerificationModelResult {
  readonly status: "advisory" | "unavailable" | "timeout" | "cancelled" | "error" | "skipped";
  readonly verdict?: string;
  readonly detail?: string;
}

export interface VerificationResult {
  readonly id: string;
  readonly kind?: VerificationClaimKind;
  readonly statement?: string;
  readonly target?: string;
  readonly file?: string;
  readonly range?: VerificationRange;
  readonly status: VerificationStatus;
  readonly confidence: VerificationConfidence;
  readonly reasons: readonly string[];
  readonly limits: readonly string[];
  readonly unresolved: readonly string[];
  readonly conflicts: readonly VerificationConflictRef[];
  readonly conflicted: boolean;
  readonly invalid: boolean;
  readonly advisory: boolean;
  readonly advisoryKnowledge: boolean;
  readonly knowledgeFlags: readonly string[];
  readonly verifiedAgainstCode: VerifiedAgainstCode;
  readonly origin: { readonly label: VerificationOriginLabel | "unknown"; readonly tier: VerificationOriginTier };
  readonly evidenceTextStatus: "matched" | "mismatched" | "unchecked";
  readonly staticDiagnostics: readonly NormalizedStaticDiagnostic[];
  readonly staticContradictions: readonly NormalizedStaticDiagnostic[];
  readonly testOutcomes: readonly NormalizedTestOutcome[];
  readonly testContradictions: readonly NormalizedTestOutcome[];
  readonly modelAssessment?: VerificationModelResult;
  readonly claim: NormalizedVerificationClaim;
}

export interface VerificationSummary {
  readonly total: number;
  readonly supported: number;
  readonly contradicted: number;
  readonly partial: number;
  readonly unresolved: number;
  readonly advisory: number;
  readonly conflicted: number;
  readonly invalid: number;
  readonly byKind: Readonly<Record<string, number>>;
  readonly byStatus: Readonly<Record<VerificationStatus, number>>;
}

export interface VerificationCoverage extends VerificationSummary {
  readonly supportedRatio: number;
  readonly files: number;
  readonly byFile: Readonly<
    Record<string, { readonly total: number; readonly supported: number; readonly contradicted: number; readonly partial: number; readonly unresolved: number }>
  >;
}

export interface VerificationReport {
  readonly results: readonly VerificationResult[];
  readonly summary: VerificationSummary;
  readonly limits: readonly string[];
  readonly unresolved: readonly string[];
}

/* -------------------------------------------------------------------------- */
/* normalization helpers                                                      */
/* -------------------------------------------------------------------------- */

const CLAIM_KINDS: ReadonlySet<string> = new Set(VERIFICATION_CLAIM_KINDS);
const ORIGIN_LABELS: ReadonlySet<string> = new Set(VERIFICATION_ORIGIN_LABELS);
const HIGH_ORIGINS: ReadonlySet<string> = new Set(["verified-origin", "resolved-config", "verified-syntax"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function optInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

/** Workspace-relative POSIX normalization; unsafe paths return undefined (never escape scope). */
function safeRelativePath(raw: unknown): string | undefined {
  const value = optString(raw);
  if (value === undefined || value.includes("\u0000")) {
    return undefined;
  }
  const posix = value.replaceAll("\\", "/");
  if (posix.startsWith("/") || /^[A-Za-z]:\//.test(posix)) {
    return undefined;
  }
  const parts: string[] = [];
  for (const part of posix.split("/")) {
    if (part === "" || part === ".") {
      continue;
    }
    if (part === "..") {
      return undefined;
    }
    parts.push(part);
  }
  return parts.length > 0 && parts.join("/").length <= 4096 ? parts.join("/") : undefined;
}

function parseRange(raw: unknown): VerificationRange | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const start = optInt(raw.startLine ?? raw.from);
  const end = optInt(raw.endLine ?? raw.to ?? raw.startLine ?? raw.from);
  return start !== undefined && end !== undefined ? { startLine: start, endLine: end } : undefined;
}

function claimRangeOf(raw: Record<string, unknown>): VerificationRange | undefined {
  const fromField = parseRange(raw.range);
  if (fromField !== undefined) {
    return fromField;
  }
  const start = optInt(raw.startLine);
  const end = optInt(raw.endLine);
  if (start !== undefined) {
    return { startLine: start, endLine: end ?? start };
  }
  const line = optInt(raw.line);
  return line !== undefined ? { startLine: line, endLine: line } : undefined;
}

function rangesOverlap(a: VerificationRange, b: VerificationRange): boolean {
  return a.startLine <= b.endLine && b.startLine <= a.endLine;
}

function originTierOf(label: VerificationOriginLabel | undefined): VerificationOriginTier {
  if (label !== undefined && HIGH_ORIGINS.has(label)) {
    return "high";
  }
  return label === "textual-candidate" ? "textual" : "unresolved";
}

function normalizeDiagnostic(raw: unknown): NormalizedStaticDiagnostic | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const file = safeRelativePath(raw.file ?? raw.relativePath ?? raw.path);
  const message = optString(raw.message) ?? "";
  const severityRaw = optString(raw.severity)?.toLowerCase();
  const severity: NormalizedStaticDiagnostic["severity"] =
    severityRaw === "error" || severityRaw === "fatal" ? "error"
    : severityRaw === "info" || severityRaw === "hint" ? "info"
    : "warning";
  let range = parseRange(raw.range);
  if (range === undefined) {
    const line = optInt(raw.line ?? raw.startLine);
    if (line !== undefined) {
      range = { startLine: line, endLine: optInt(raw.endLine) ?? line };
    }
  }
  if (range !== undefined && (range.startLine < 1 || range.endLine < range.startLine)) {
    range = undefined;
  }
  const code = optString(raw.code);
  const source = optString(raw.source ?? raw.tool);
  return {
    ...(file !== undefined ? { file } : {}),
    ...(range !== undefined ? { range } : {}),
    severity,
    ...(code !== undefined ? { code } : {}),
    message: message.slice(0, 500),
    ...(source !== undefined ? { source } : {}),
  };
}

function normalizeTestOutcome(raw: unknown, index: number): NormalizedTestOutcome | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const statusRaw = optString(raw.status)?.toLowerCase();
  const status: NormalizedTestOutcome["status"] =
    statusRaw === "passed" || statusRaw === "pass" || statusRaw === "ok" || statusRaw === "succeeded" ? "passed"
    : statusRaw === "failed" || statusRaw === "fail" || statusRaw === "error" ? "failed"
    : statusRaw === "skipped" || statusRaw === "skip" || statusRaw === "pending" ? "skipped"
    : "unknown";
  let range = parseRange(raw.range);
  if (range === undefined) {
    const line = optInt(raw.line ?? raw.startLine);
    if (line !== undefined) {
      range = { startLine: line, endLine: optInt(raw.endLine) ?? line };
    }
  }
  return {
    id: optString(raw.id ?? raw.name) ?? `test-${index}`,
    ...(optString(raw.claimId) !== undefined ? { claimId: optString(raw.claimId) } : {}),
    ...(optString(raw.target) !== undefined ? { target: optString(raw.target) } : {}),
    ...(safeRelativePath(raw.file ?? raw.relativePath ?? raw.path) !== undefined
      ? { file: safeRelativePath(raw.file ?? raw.relativePath ?? raw.path) }
      : {}),
    ...(range !== undefined ? { range } : {}),
    status,
  };
}

interface ParsedClaim {
  readonly claim: NormalizedVerificationClaim;
  readonly raw: Record<string, unknown>;
  readonly invalidReasons: readonly string[];
  readonly limits: readonly string[];
  readonly advisory: boolean;
  readonly unknownKind: boolean;
  readonly conflictKey?: string;
  readonly contradicts: readonly string[];
}

function parseClaim(rawInput: unknown, index: number): ParsedClaim {
  const limits: string[] = [];
  const invalidReasons: string[] = [];
  if (!isRecord(rawInput)) {
    invalidReasons.push("invalid-claim:not-an-object");
    const claim: NormalizedVerificationClaim = { id: `invalid-${index}` };
    return { claim, raw: {}, invalidReasons, limits, advisory: false, unknownKind: false, contradicts: [] };
  }
  const raw = rawInput;
  const id = optString(raw.id) ?? `claim-${index}`;
  if (optString(raw.id) === undefined) {
    limits.push("missing-claim-id:assigned-deterministic-id");
  }

  const kindRaw = optString(raw.kind);
  let kind: VerificationClaimKind | undefined;
  let unknownKind = false;
  if (kindRaw !== undefined) {
    if (CLAIM_KINDS.has(kindRaw)) {
      kind = kindRaw as VerificationClaimKind;
    } else {
      unknownKind = true;
      limits.push(`unknown-claim-kind:${kindRaw.slice(0, 64)}`);
    }
  }

  const originRaw = optString(raw.originLabel ?? raw.origin);
  let originLabel: VerificationOriginLabel | undefined;
  if (originRaw !== undefined) {
    if (ORIGIN_LABELS.has(originRaw)) {
      originLabel = originRaw as VerificationOriginLabel;
    } else {
      limits.push(`unknown-origin-label:${originRaw.slice(0, 64)}`);
    }
  }

  const fileRawValue = raw.file ?? raw.relativePath ?? raw.path;
  let file: string | undefined;
  if (fileRawValue !== undefined) {
    file = safeRelativePath(fileRawValue);
    if (file === undefined) {
      invalidReasons.push("invalid-claim:unsafe-or-absolute-path");
    }
  }

  const range = claimRangeOf(raw);
  if (raw.range !== undefined || raw.startLine !== undefined || raw.endLine !== undefined || raw.line !== undefined) {
    if (range === undefined || range.startLine < 1 || range.endLine < range.startLine) {
      invalidReasons.push("invalid-claim:invalid-range");
    }
  }

  const expectedHash = optString(raw.expectedHash ?? raw.contentHash);
  if ((raw.expectedHash !== undefined || raw.contentHash !== undefined) && expectedHash === undefined) {
    invalidReasons.push("invalid-claim:invalid-expected-hash");
  }

  const statement = optString(raw.statement);
  const target = optString(raw.target ?? raw.symbol);
  if (
    optString(raw.id) === undefined &&
    statement === undefined &&
    target === undefined &&
    kind === undefined &&
    file === undefined &&
    !unknownKind
  ) {
    invalidReasons.push("invalid-claim:empty-claim");
  }

  const evidenceText = optString(raw.evidenceText ?? raw.expectedText);
  const advisory =
    kind === "knowledge" || raw.advisory === true || raw.source === "knowledge" || raw.knowledge === true;

  const claim: NormalizedVerificationClaim = {
    id,
    ...(kind !== undefined ? { kind } : {}),
    ...(statement !== undefined ? { statement: statement.slice(0, 2000) } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(file !== undefined ? { file } : {}),
    ...(range !== undefined && range.startLine >= 1 && range.endLine >= range.startLine ? { range } : {}),
    ...(expectedHash !== undefined ? { expectedHash } : {}),
    ...(originLabel !== undefined ? { originLabel } : {}),
    ...(evidenceText !== undefined ? { evidenceText: evidenceText.slice(0, 2000) } : {}),
  };
  const contradicts = Array.isArray(raw.contradicts)
    ? raw.contradicts.filter((v): v is string => typeof v === "string" && v.length > 0)
    : [];
  return {
    claim,
    raw,
    invalidReasons,
    limits,
    advisory,
    unknownKind,
    ...(optString(raw.conflictKey) !== undefined ? { conflictKey: optString(raw.conflictKey) } : {}),
    contradicts,
  };
}

/* -------------------------------------------------------------------------- */
/* core evaluation                                                            */
/* -------------------------------------------------------------------------- */

interface PreparedDeps {
  readonly verify: SourceRangeVerifier | undefined;
  readonly diagnostics: readonly NormalizedStaticDiagnostic[];
  readonly diagnosticsSkipped: number;
  readonly testOutcomes: readonly NormalizedTestOutcome[];
  readonly knowledgeAssertions: readonly KnowledgeAssertionInput[];
  readonly verifierClient: VerificationModelClient | undefined;
  readonly verifierTimeoutMs: number;
  readonly signal: AbortSignal | undefined;
}

function sanitizeMaxClaims(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_MAX_VERIFICATION_CLAIMS;
  }
  return Math.min(MAX_VERIFICATION_CLAIMS, Math.max(1, Math.trunc(value)));
}

function sanitizeTimeout(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
    return DEFAULT_VERIFIER_TIMEOUT_MS;
  }
  return Math.min(MAX_VERIFIER_TIMEOUT_MS, Math.trunc(value));
}

function prepareDeps(deps: VerificationDeps): PreparedDeps {
  const maxDiagnostics = sanitizeMaxClaims(deps.maxDiagnostics ?? DEFAULT_MAX_VERIFICATION_DIAGNOSTICS);
  const rawDiagnostics = [
    ...(Array.isArray(deps.diagnostics) ? deps.diagnostics : []),
  ];
  const diagnostics: NormalizedStaticDiagnostic[] = [];
  let skipped = 0;
  for (const raw of rawDiagnostics.slice(0, maxDiagnostics)) {
    const normalized = normalizeDiagnostic(raw);
    if (normalized === undefined) {
      skipped += 1;
    } else {
      diagnostics.push(normalized);
    }
  }
  skipped += Math.max(0, rawDiagnostics.length - maxDiagnostics);
  const testOutcomes = (Array.isArray(deps.testOutcomes) ? deps.testOutcomes : [])
    .slice(0, DEFAULT_MAX_VERIFICATION_DIAGNOSTICS)
    .map((raw, i) => normalizeTestOutcome(raw, i))
    .filter((v): v is NormalizedTestOutcome => v !== undefined);
  return {
    verify: deps.verifySourceRange,
    diagnostics,
    diagnosticsSkipped: skipped,
    testOutcomes,
    knowledgeAssertions: Array.isArray(deps.knowledgeAssertions) ? deps.knowledgeAssertions : [],
    verifierClient: deps.verifierClient,
    verifierTimeoutMs: sanitizeTimeout(deps.verifierTimeoutMs),
    signal: deps.signal,
  };
}

function hashOf(result: SourceVerificationResult): string | undefined {
  return result.contentHash ?? result.currentHash ?? result.ref?.contentHash ?? result.current?.contentHash;
}

function matchesDiag(d: NormalizedStaticDiagnostic, claim: NormalizedVerificationClaim): boolean {
  if (d.file === undefined || claim.file === undefined || d.file !== claim.file) {
    return false;
  }
  if (d.range === undefined || claim.range === undefined) {
    return true;
  }
  return rangesOverlap(d.range, claim.range);
}

function matchesTest(t: NormalizedTestOutcome, claim: NormalizedVerificationClaim): boolean {
  if (t.claimId !== undefined) {
    return t.claimId === claim.id;
  }
  if (t.file !== undefined && claim.file !== undefined && t.file !== claim.file) {
    return false;
  }
  if (t.file !== undefined && claim.file !== undefined) {
    return t.range === undefined || claim.range === undefined || rangesOverlap(t.range, claim.range);
  }
  return t.target !== undefined && claim.target !== undefined && t.target === claim.target;
}

function matchesKnowledge(raw: unknown, claim: NormalizedVerificationClaim): boolean {
  if (!isRecord(raw)) {
    return false;
  }
  if (optString(raw.claimId) !== undefined) {
    return raw.claimId === claim.id;
  }
  const file = safeRelativePath(raw.file ?? raw.relativePath);
  if (file !== undefined && claim.file !== undefined) {
    if (file !== claim.file) {
      return false;
    }
    const range = parseRange(raw.range);
    return range === undefined || claim.range === undefined || rangesOverlap(range, claim.range);
  }
  return optString(raw.target) !== undefined && claim.target !== undefined && raw.target === claim.target;
}

async function evaluateClaim(
  parsed: ParsedClaim,
  deps: PreparedDeps,
  extraDiagnostics: readonly NormalizedStaticDiagnostic[],
  extraTests: readonly NormalizedTestOutcome[],
): Promise<VerificationResult> {
  const { claim } = parsed;
  const reasons: string[] = [...parsed.invalidReasons];
  const limits: string[] = [...parsed.limits];
  const unresolved: string[] = [];
  const knowledgeFlags: string[] = [];
  let advisoryKnowledge = parsed.advisory;
  if (advisoryKnowledge) {
    knowledgeFlags.push("knowledge-claim:advisory-unless-code-verified");
  }

  const aborted = deps.signal?.aborted === true;
  const invalid = parsed.invalidReasons.length > 0;

  /* --- current bytes (injected only) --- */
  let sourceStatus: SourceVerificationStatus = "unverified";
  let verifiedAgainstCode: VerifiedAgainstCode = { status: "unverified" };
  let sourceText: string | undefined;
  let contradicted = false;
  let evidenceTextStatus: VerificationResult["evidenceTextStatus"] = "unchecked";

  if (invalid) {
    sourceStatus = "invalid";
    verifiedAgainstCode = { status: "invalid", detail: parsed.invalidReasons.join(";") };
  } else if (aborted) {
    reasons.push("cancelled:signal-aborted");
    unresolved.push("cancelled");
    verifiedAgainstCode = { status: "unverified", detail: "cancelled" };
  } else if (claim.file === undefined || claim.range === undefined) {
    unresolved.push(claim.file === undefined ? "no-file-location" : "no-range");
    limits.push("unverified:no-current-bytes-check-possible");
    verifiedAgainstCode = { status: "unverified" };
  } else if (deps.verify === undefined) {
    unresolved.push("no-source-verifier");
    limits.push("unverified:no-verifySourceRange-injected");
    verifiedAgainstCode = { status: "unverified" };
  } else {
    try {
      const rawResult: unknown = await deps.verify({
        relativePath: claim.file,
        file: claim.file,
        startLine: claim.range.startLine,
        endLine: claim.range.endLine,
        ...(claim.expectedHash !== undefined ? { expectedContentHash: claim.expectedHash } : {}),
        ...(claim.evidenceText !== undefined ? { expectedText: claim.evidenceText } : {}),
        ...(claim.target !== undefined ? { target: claim.target, symbol: claim.target } : {}),
      });
      if (!isRecord(rawResult) || typeof rawResult.status !== "string") {
        sourceStatus = "unverified";
        reasons.push("source-verifier-malformed-result");
        unresolved.push("source-verifier-malformed-result");
        verifiedAgainstCode = { status: "unverified", detail: "malformed verifier result" };
      } else {
        const result = rawResult as unknown as SourceVerificationResult;
        const hash = hashOf(result);
        const lineCount = typeof result.lineCount === "number" ? result.lineCount : result.current?.lineCount;
        sourceText = typeof result.text === "string" ? result.text : undefined;
        if (result.status === "verified" || result.status === "partial") {
          const hashMismatch = claim.expectedHash !== undefined && hash !== undefined && hash !== claim.expectedHash;
          if (result.status === "verified" && hashMismatch) {
            sourceStatus = "stale";
            contradicted = true;
            reasons.push("source-stale:content-hash-mismatch");
            verifiedAgainstCode = {
              status: "stale",
              ...(hash !== undefined ? { contentHash: hash, currentHash: hash } : {}),
              ...(lineCount !== undefined ? { lineCount } : {}),
              detail: "content-changed",
            };
          } else {
            sourceStatus = result.status;
            verifiedAgainstCode = {
              status: result.status,
              ...(hash !== undefined ? { contentHash: hash } : {}),
              ...(lineCount !== undefined ? { lineCount } : {}),
              ...(result.status === "partial"
                ? { detail: result.limit ?? "partial-source-verification" }
                : {}),
            };
            if (result.status === "partial") {
              limits.push(`partial-source:${result.limit ?? "truncated"}`);
            }
            if (claim.evidenceText !== undefined && sourceText !== undefined) {
              if (sourceText.includes(claim.evidenceText)) {
                evidenceTextStatus = "matched";
                reasons.push("evidence-text-matched-current-bytes");
              } else {
                evidenceTextStatus = "mismatched";
                contradicted = true;
                reasons.push("evidence-text-mismatch-range-text-mismatch");
              }
            }
          }
        } else if (result.status === "stale") {
          sourceStatus = "stale";
          contradicted = true;
          reasons.push("source-stale:content-changed-or-range-out-of-bounds");
          verifiedAgainstCode = {
            status: "stale",
            ...(hash !== undefined ? { contentHash: hash, currentHash: hash } : {}),
            ...(lineCount !== undefined ? { lineCount } : {}),
            detail: result.detail ?? result.stale?.detail ?? result.stale?.reason ?? "stale",
          };
        } else if (result.status === "missing") {
          sourceStatus = "missing";
          unresolved.push("source-missing");
          verifiedAgainstCode = { status: "missing", detail: result.detail ?? "the file no longer exists" };
        } else if (result.status === "denied") {
          sourceStatus = "denied";
          unresolved.push(`source-denied:${result.reason ?? "denied"}`);
          verifiedAgainstCode = { status: "denied", detail: result.detail ?? String(result.reason ?? "denied") };
        } else {
          sourceStatus = "unverified";
          reasons.push(`source-verifier-unknown-status:${result.status.slice(0, 64)}`);
          unresolved.push("source-verifier-malformed-result");
          verifiedAgainstCode = { status: "unverified", detail: result.status.slice(0, 200) };
        }
      }
    } catch (error) {
      sourceStatus = "unverified";
      reasons.push("source-verifier-failed");
      unresolved.push("source-verifier-failed");
      limits.push(`source-verifier-failed:${error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200)}`);
      verifiedAgainstCode = { status: "unverified", detail: "source verifier failed" };
    }
  }

  /* --- static diagnostics --- */
  const allDiagnostics = extraDiagnostics.length > 0
    ? [...deps.diagnostics, ...extraDiagnostics]
    : deps.diagnostics;
  const matchedDiagnostics = allDiagnostics.filter((d) => matchesDiag(d, claim));
  const staticDiagnostics = matchedDiagnostics.slice(0, MAX_VERIFICATION_MATCHED);
  if (matchedDiagnostics.length > staticDiagnostics.length) {
    limits.push(`static-diagnostics-truncated:${staticDiagnostics.length}/${matchedDiagnostics.length}`);
  }
  const staticContradictions = staticDiagnostics.filter((d) => d.severity === "error");
  let hasWarningDiagnostic = false;
  for (const d of staticDiagnostics) {
    if (d.severity === "error") {
      contradicted = true;
      reasons.push(`static-diagnostic-error:${d.code ?? d.message}`);
    } else {
      hasWarningDiagnostic = true;
      limits.push(`static-diagnostic:${d.severity}:${d.code ?? d.message}`);
    }
  }

  /* --- test outcomes --- */
  const allTests = extraTests.length > 0 ? [...deps.testOutcomes, ...extraTests] : deps.testOutcomes;
  const matchedTests = allTests.filter((t) => matchesTest(t, claim)).slice(0, MAX_VERIFICATION_MATCHED);
  const testContradictions = matchedTests.filter((t) => t.status === "failed");
  let hasSkippedTest = false;
  for (const t of matchedTests) {
    if (t.status === "failed") {
      contradicted = true;
      reasons.push(`test-failure:${t.id}`);
    } else if (t.status === "passed") {
      reasons.push(`test-passed:${t.id}`);
    } else if (t.status === "skipped") {
      hasSkippedTest = true;
      limits.push(`test-skipped:${t.id}`);
    } else {
      limits.push(`test-outcome-unknown:${t.id}`);
    }
  }

  /* --- advisory knowledge --- */
  const claimKnowledge = Array.isArray(parsed.raw.knowledgeAssertions) ? parsed.raw.knowledgeAssertions : [];
  const matchedKnowledge = [...deps.knowledgeAssertions, ...claimKnowledge].filter((k) => matchesKnowledge(k, claim));
  for (const k of matchedKnowledge.slice(0, MAX_VERIFICATION_MATCHED)) {
    advisoryKnowledge = true;
    const label = isRecord(k) ? (optString(k.id) ?? optString(k.statement)?.slice(0, 80) ?? "assertion") : "assertion";
    knowledgeFlags.push(`knowledge-assertion:${label}`);
  }
  if (matchedKnowledge.length > 0) {
    reasons.push("knowledge-advisory:not-code-truth");
  }

  /* --- per-claim diagnostics/tests attached to the claim itself --- */
  // (handled by caller merging into extraDiagnostics/extraTests)

  /* --- origin --- */
  const tier = originTierOf(claim.originLabel);

  /* --- verdict --- */
  let status: VerificationStatus;
  if (invalid || aborted) {
    status = "unresolved";
    if (invalid) {
      unresolved.push("invalid-claim");
    }
  } else if (contradicted) {
    status = "contradicted";
  } else if (sourceStatus === "verified") {
    if (tier !== "high") {
      status = "partial";
      reasons.push(`origin-${tier}:textual-or-unresolved-origin-caps-at-partial`);
      unresolved.push(tier === "textual" ? "origin-textual-candidate" : "origin-unresolved");
    } else if (claim.kind === undefined) {
      status = "partial";
      reasons.push("unknown-claim-kind:caps-at-partial");
      unresolved.push("unknown-claim-kind");
    } else if (hasWarningDiagnostic || hasSkippedTest) {
      status = "partial";
      reasons.push("corroboration-incomplete:warning-or-skipped-test");
    } else {
      status = "supported";
      reasons.push("verified-current-bytes-and-high-origin");
    }
  } else if (sourceStatus === "partial") {
    status = "partial";
    reasons.push("partial-source-verification");
  } else {
    status = "unresolved";
  }

  const confidence: VerificationConfidence =
    status === "supported" || status === "contradicted" ? "high"
    : status === "partial" ? (tier === "high" ? "medium" : "low")
    : tier === "textual" ? "low"
    : "unresolved";

  return {
    id: claim.id,
    ...(claim.kind !== undefined ? { kind: claim.kind } : {}),
    ...(claim.statement !== undefined ? { statement: claim.statement } : {}),
    ...(claim.target !== undefined ? { target: claim.target } : {}),
    ...(claim.file !== undefined ? { file: claim.file } : {}),
    ...(claim.range !== undefined ? { range: claim.range } : {}),
    status,
    confidence,
    reasons: [...new Set(reasons)],
    limits: [...new Set(limits)],
    unresolved: [...new Set(unresolved)],
    conflicts: [],
    conflicted: false,
    invalid,
    advisory: advisoryKnowledge,
    advisoryKnowledge,
    knowledgeFlags: [...new Set(knowledgeFlags)],
    verifiedAgainstCode,
    origin: { label: claim.originLabel ?? "unknown", tier },
    evidenceTextStatus,
    staticDiagnostics,
    staticContradictions,
    testOutcomes: matchedTests,
    testContradictions,
    claim,
  };
}

/** Run the optional model verifier without ever letting it change the deterministic status. */
async function applyModelVerifier(
  result: VerificationResult,
  deps: PreparedDeps,
): Promise<VerificationResult> {
  const unset = (modelAssessment: VerificationModelResult, extraLimits: readonly string[] = []): VerificationResult => ({
    ...result,
    limits: [...new Set([...result.limits, ...extraLimits])],
    modelAssessment,
  });
  if (deps.verifierClient === undefined) {
    return result;
  }
  if (result.invalid || result.status === "contradicted") {
    return unset({ status: "skipped", detail: "deterministic result is authoritative" });
  }
  if (deps.signal?.aborted === true) {
    const limits = [...new Set([...result.limits, "verifier-cancelled:signal-aborted"])];
    return { ...result, limits, modelAssessment: { status: "cancelled", detail: "signal aborted" } };
  }
  const assess = deps.verifierClient.assessClaim;
  if (typeof assess !== "function") {
    return unset({ status: "unavailable", detail: "verifierClient.assessClaim missing" }, ["verifier-unavailable:no-assessClaim"]);
  }
  const timeoutMs = deps.verifierTimeoutMs;
  let timedOut = false;
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  deps.signal?.addEventListener("abort", onExternalAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error("verifier-timeout"));
    }, timeoutMs);
  });
  try {
    const callPromise = Promise.resolve(
      assess({ claim: result.claim, deterministicStatus: result.status, signal: controller.signal, timeoutMs }),
    );
    // A losing promise must never surface as an unhandled rejection after a timeout.
    callPromise.catch(() => {});
    const assessment: unknown = await Promise.race([callPromise, timeoutPromise]);
    if (!isRecord(assessment)) {
      return unset({ status: "error", detail: "malformed verifier response" }, ["verifier-error:malformed-response"]);
    }
    const verdict = optString(assessment.verdict ?? assessment.status);
    const detail = optString(assessment.detail);
    if (verdict === undefined || !(VERIFICATION_STATUSES as readonly string[]).includes(verdict)) {
      return unset(
        { status: "error", detail: "malformed verifier verdict" },
        ["verifier-error:malformed-verdict"],
      );
    }
    return unset({
      status: "advisory",
      verdict,
      ...(detail !== undefined ? { detail } : {}),
    });
  } catch (error) {
    if (timedOut) {
      return unset({ status: "timeout", detail: `exceeded ${timeoutMs}ms` }, [`verifier-timeout:${timeoutMs}ms`]);
    }
    if (controller.signal.aborted) {
      return unset({ status: "cancelled", detail: "cancelled" }, ["verifier-cancelled"]);
    }
    const message = error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200);
    return unset({ status: "error", detail: message }, [`verifier-error:${message}`]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    deps.signal?.removeEventListener("abort", onExternalAbort);
  }
}

function locationSignature(claim: NormalizedVerificationClaim): string {
  return [
    claim.file ?? "",
    claim.range ? `${claim.range.startLine}-${claim.range.endLine}` : "",
    claim.expectedHash ?? "",
  ].join("|");
}

function applyConflicts(results: VerificationResult[], parsed: readonly ParsedClaim[]): VerificationResult[] {
  const byId = new Map<string, VerificationResult>();
  for (const r of results) {
    byId.set(r.id, r);
  }
  // Group by explicit conflictKey, else kind+target when a target is present.
  const groups = new Map<string, VerificationResult[]>();
  for (const r of results) {
    const p = parsed.find((c) => c.claim.id === r.id);
    const key = p?.conflictKey ?? (r.target !== undefined ? `${r.kind ?? "unknown"}:${r.target}` : undefined);
    if (key === undefined) {
      continue;
    }
    const group = groups.get(key) ?? [];
    group.push(r);
    groups.set(key, group);
  }
  const conflictsOf = new Map<string, VerificationConflictRef[]>();
  const addConflict = (a: string, b: string) => {
    const list = conflictsOf.get(a) ?? [];
    if (!list.some((c) => c.claimId === b)) {
      list.push({ claimId: b, detail: "conflicting claims for the same target at different locations" });
    }
    conflictsOf.set(a, list);
  };
  for (const group of groups.values()) {
    const signatures = new Set(group.map((r) => locationSignature(r.claim)));
    if (signatures.size <= 1 || group.length < 2) {
      continue;
    }
    for (const r of group) {
      for (const other of group) {
        if (other.id !== r.id) {
          addConflict(r.id, other.id);
        }
      }
    }
  }
  // Explicit contradicts edges are mutual.
  for (const p of parsed) {
    for (const targetId of p.contradicts) {
      if (byId.has(targetId) && targetId !== p.claim.id) {
        addConflict(p.claim.id, targetId);
        addConflict(targetId, p.claim.id);
      }
    }
  }
  if (conflictsOf.size === 0) {
    return results;
  }
  return results.map((r) => {
    const conflicts = conflictsOf.get(r.id);
    if (conflicts === undefined || conflicts.length === 0) {
      return r;
    }
    const sorted = [...conflicts].sort((a, b) => a.claimId.localeCompare(b.claimId));
    const downgraded = r.status === "supported";
    return {
      ...r,
      status: downgraded ? ("partial" as const) : r.status,
      reasons: downgraded ? [...r.reasons, "conflicting-claims:caps-at-partial"] : r.reasons,
      conflicts: sorted,
      conflicted: true,
    };
  });
}

function compareResults(a: VerificationResult, b: VerificationResult): number {
  return (
    (a.file ?? "").localeCompare(b.file ?? "") ||
    (a.range?.startLine ?? 0) - (b.range?.startLine ?? 0) ||
    (a.range?.endLine ?? 0) - (b.range?.endLine ?? 0) ||
    (a.kind ?? "").localeCompare(b.kind ?? "") ||
    a.id.localeCompare(b.id)
  );
}

async function evaluateBatch(
  claimsInput: unknown,
  depsInput: VerificationDeps,
): Promise<{ results: VerificationResult[]; limits: string[] }> {
  const limits: string[] = [];
  const deps = prepareDeps(depsInput);
  if (deps.diagnosticsSkipped > 0) {
    limits.push(`diagnostics-skipped-or-clipped:${deps.diagnosticsSkipped}`);
  }
  if (!Array.isArray(claimsInput)) {
    limits.push("invalid-input:claims-must-be-an-array");
    return { results: [], limits };
  }
  const maxClaims = sanitizeMaxClaims(depsInput.maxClaims);
  const clipped = claimsInput.slice(0, maxClaims);
  if (claimsInput.length > clipped.length) {
    limits.push(`maxClaims:${maxClaims} clipped ${claimsInput.length - clipped.length} claims`);
  }
  const parsed = clipped.map((raw, i) => parseClaim(raw, i));
  const evaluated: VerificationResult[] = [];
  for (const p of parsed) {
    const extraDiagnostics = (Array.isArray(p.raw.diagnostics) ? p.raw.diagnostics : [])
      .map((d) => normalizeDiagnostic(d))
      .filter((d): d is NormalizedStaticDiagnostic => d !== undefined);
    const extraTests = (Array.isArray(p.raw.testOutcomes) ? p.raw.testOutcomes : [])
      .map((t, i) => normalizeTestOutcome(t, i))
      .filter((t): t is NormalizedTestOutcome => t !== undefined);
    evaluated.push(await evaluateClaim(p, deps, extraDiagnostics, extraTests));
  }
  const conflicted = applyConflicts(evaluated, parsed);
  const withModel: VerificationResult[] = [];
  for (const r of conflicted) {
    withModel.push(await applyModelVerifier(r, deps));
  }
  withModel.sort(compareResults);
  return { results: withModel, limits };
}

/* -------------------------------------------------------------------------- */
/* public API                                                                 */
/* -------------------------------------------------------------------------- */

/** Verify a batch of claims and return a deterministic sorted report with summary counts. */
export async function verifyClaims(
  claims: readonly VerificationClaimInput[] | unknown,
  deps: VerificationDeps = {},
): Promise<VerificationReport> {
  const { results, limits } = await evaluateBatch(claims, deps);
  return {
    results,
    summary: summarizeVerifications(results),
    limits,
    unresolved: results.flatMap((r) => (r.status === "unresolved" ? [r.id] : [])),
  };
}

/** Verify one claim (no batch conflicts); convenience over {@link verifyClaims}. */
export async function verifyClaim(
  claim: VerificationClaimInput | unknown,
  deps: VerificationDeps = {},
): Promise<VerificationResult> {
  const { results } = await evaluateBatch([claim], deps);
  const first = results[0];
  if (first !== undefined) {
    return first;
  }
  // Unreachable for a single-element batch; kept honest rather than fabricated.
  return {
    id: "invalid-0",
    status: "unresolved",
    confidence: "unresolved",
    reasons: ["invalid-claim:no-result"],
    limits: [],
    unresolved: ["invalid-claim"],
    conflicts: [],
    conflicted: false,
    invalid: true,
    advisory: false,
    advisoryKnowledge: false,
    knowledgeFlags: [],
    verifiedAgainstCode: { status: "invalid" },
    origin: { label: "unknown", tier: "unresolved" },
    evidenceTextStatus: "unchecked",
    staticDiagnostics: [],
    staticContradictions: [],
    testOutcomes: [],
    testContradictions: [],
    claim: { id: "invalid-0" },
  };
}

/* -------------------------------------------------------------------------- */
/* helpers: filtering, dedupe, summary/coverage                               */
/* -------------------------------------------------------------------------- */

function rangeOfClaimLike(raw: unknown): VerificationRange | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  return claimRangeOf(raw);
}

function fileOfClaimLike(raw: unknown): string | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  return safeRelativePath(raw.file ?? raw.relativePath ?? raw.path);
}

/** Claims (raw inputs, input order preserved) located in one file. */
export function filterClaimsByFile(
  claims: readonly VerificationClaimInput[] | unknown,
  file: string,
): VerificationClaimInput[] {
  if (!Array.isArray(claims)) {
    return [];
  }
  const wanted = safeRelativePath(file) ?? file;
  return claims.filter((c) => fileOfClaimLike(c) === wanted) as VerificationClaimInput[];
}

/** Claims (raw inputs, input order preserved) whose range overlaps the given range in a file. */
export function claimsInRange(
  claims: readonly VerificationClaimInput[] | unknown,
  file: string,
  range: VerificationRange,
): VerificationClaimInput[] {
  if (!Array.isArray(claims) || range.startLine < 1 || range.endLine < range.startLine) {
    return [];
  }
  const wanted = safeRelativePath(file) ?? file;
  return claims.filter((c) => {
    if (fileOfClaimLike(c) !== wanted) {
      return false;
    }
    const r = rangeOfClaimLike(c);
    return r !== undefined && rangesOverlap(r, range);
  }) as VerificationClaimInput[];
}

/** Verification results located in one file, in report (deterministic) order. */
export function filterVerificationsByFile(
  results: readonly VerificationResult[],
  file: string,
): VerificationResult[] {
  const wanted = safeRelativePath(file) ?? file;
  return results.filter((r) => r.file === wanted);
}

/** Verification results whose range overlaps the given range in a file. */
export function filterVerificationsByRange(
  results: readonly VerificationResult[],
  file: string,
  range: VerificationRange,
): VerificationResult[] {
  if (range.startLine < 1 || range.endLine < range.startLine) {
    return [];
  }
  const wanted = safeRelativePath(file) ?? file;
  return results.filter(
    (r) => r.file === wanted && r.range !== undefined && rangesOverlap(r.range, range),
  );
}

function claimDedupeKey(raw: unknown, index: number): string {
  if (!isRecord(raw)) {
    return `invalid:${index}`;
  }
  const range = rangeOfClaimLike(raw);
  return [
    optString(raw.kind) ?? "",
    optString(raw.target ?? raw.symbol) ?? "",
    fileOfClaimLike(raw) ?? "",
    range ? `${range.startLine}-${range.endLine}` : "",
    optString(raw.expectedHash ?? raw.contentHash) ?? "",
    optString(raw.evidenceText ?? raw.expectedText) ?? "",
    optString(raw.statement) ?? "",
  ].join("|");
}

/** Drop exact semantic duplicates (same kind/target/file/range/hash/text/statement), keep first. */
export function dedupeClaims(
  claims: readonly VerificationClaimInput[] | unknown,
): VerificationClaimInput[] {
  if (!Array.isArray(claims)) {
    return [];
  }
  const seen = new Set<string>();
  const out: VerificationClaimInput[] = [];
  claims.forEach((c, i) => {
    const key = claimDedupeKey(c, i);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(c as VerificationClaimInput);
    }
  });
  return out;
}

/** Drop results with the same id/kind/file/range/status, keep first. */
export function dedupeVerifications(results: readonly VerificationResult[]): VerificationResult[] {
  const seen = new Set<string>();
  const out: VerificationResult[] = [];
  for (const r of results) {
    const key = [
      r.id,
      r.kind ?? "",
      r.file ?? "",
      r.range ? `${r.range.startLine}-${r.range.endLine}` : "",
      r.status,
    ].join("|");
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

/** Deterministic status/kind counts over a result list. */
export function summarizeVerifications(results: readonly VerificationResult[]): VerificationSummary {
  const byStatus: Record<VerificationStatus, number> = {
    supported: 0,
    contradicted: 0,
    partial: 0,
    unresolved: 0,
  };
  const byKind: Record<string, number> = {};
  let advisory = 0;
  let conflicted = 0;
  let invalid = 0;
  for (const r of results) {
    byStatus[r.status] += 1;
    const kind = r.kind ?? "unknown";
    byKind[kind] = (byKind[kind] ?? 0) + 1;
    if (r.advisory || r.advisoryKnowledge) {
      advisory += 1;
    }
    if (r.conflicted) {
      conflicted += 1;
    }
    if (r.invalid) {
      invalid += 1;
    }
  }
  const sortedKinds: Record<string, number> = {};
  for (const key of Object.keys(byKind).sort()) {
    sortedKinds[key] = byKind[key] ?? 0;
  }
  return {
    total: results.length,
    supported: byStatus.supported,
    contradicted: byStatus.contradicted,
    partial: byStatus.partial,
    unresolved: byStatus.unresolved,
    advisory,
    conflicted,
    invalid,
    byKind: sortedKinds,
    byStatus,
  };
}

/** Summary plus supported ratio and per-file counts, all deterministic. */
export function computeVerificationCoverage(results: readonly VerificationResult[]): VerificationCoverage {
  const summary = summarizeVerifications(results);
  const files = new Map<string, { total: number; supported: number; contradicted: number; partial: number; unresolved: number }>();
  for (const r of results) {
    const key = r.file ?? "(no-file)";
    const entry = files.get(key) ?? { total: 0, supported: 0, contradicted: 0, partial: 0, unresolved: 0 };
    entry.total += 1;
    entry[r.status] += 1;
    files.set(key, entry);
  }
  const sortedByFile: Record<string, VerificationCoverage["byFile"][string]> = {};
  for (const key of [...files.keys()].sort()) {
    sortedByFile[key] = files.get(key) as VerificationCoverage["byFile"][string];
  }
  return {
    ...summary,
    supportedRatio: summary.total === 0 ? 0 : summary.supported / summary.total,
    files: [...files.keys()].filter((k) => k !== "(no-file)").length,
    byFile: sortedByFile,
  };
}

export type { DenialReason };
