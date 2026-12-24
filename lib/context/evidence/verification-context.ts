/**
 * Verification Context (T2): session-scoped, in-memory, bounded evidence
 * records for verification runs captured elsewhere (Bash/hooks/static/CI/
 * subagent results). This module never executes commands, tests or linters,
 * never persists anything, and never substitutes a prior dynamic result for
 * an explicit required rerun: exit 0 alone never proves a named required
 * check is covered, and unknown/insufficient inputs are never fresh.
 *
 * Freshness is conservative and goes beyond file hashes: dependencies,
 * config, fixtures/data, lockfiles, tool versions, relevant env, dynamic/
 * external state and other-agent state are all compared when recorded, and
 * a category the recorded run did not capture (or the current snapshot does
 * not supply) degrades the verdict to `unknown`, never `fresh`.
 */

import { sha256Hex } from "../../storage/hash.ts";

/* -------------------------------------------------------------------------- */
/* Vocabulary                                                                 */
/* -------------------------------------------------------------------------- */

export const VERIFICATION_KINDS = [
  "bash",
  "lint",
  "typecheck",
  "build",
  "test",
  "coverage",
  "ci",
  "subagent",
  "semantic-analyzer",
  "unknown",
] as const;
export type VerificationKind = (typeof VERIFICATION_KINDS)[number];

export const VERIFICATION_STATES = [
  "completed",
  "failed",
  "pending",
  "omitted",
  "partial",
  "timeout",
  "cancelled",
  "stale",
  "unknown",
] as const;
export type VerificationState = (typeof VERIFICATION_STATES)[number];

/** Observed = a captured run result; inferred = derived/labelled, never a run. */
export const VERIFICATION_PROVENANCES = ["observed", "inferred", "unknown"] as const;
export type VerificationProvenance = (typeof VERIFICATION_PROVENANCES)[number];

/** Static diagnostics are not executed tests; the two are never conflated. */
export const VERIFICATION_MODES = ["executed", "static", "unknown"] as const;
export type VerificationMode = (typeof VERIFICATION_MODES)[number];

export type VerificationOutcome = "passed" | "failed" | "partial" | "unknown";
export type VerificationAvailability = "available" | "omitted" | "unavailable" | "unknown";
export type VerificationCompleteness = "complete" | "partial" | "unknown";

export const DEFAULT_MAX_VERIFICATION_RECORDS = 512;
export const HARD_MAX_VERIFICATION_RECORDS = 4096;
export const DEFAULT_MAX_DIAGNOSTIC_POINTERS = 50;
export const HARD_MAX_DIAGNOSTIC_POINTERS = 200;
export const DEFAULT_MAX_VERIFICATION_LIST = 100;
export const HARD_MAX_VERIFICATION_LIST = 512;

/* -------------------------------------------------------------------------- */
/* Record shapes                                                              */
/* -------------------------------------------------------------------------- */

export interface VerificationDiagnosticPointer {
  readonly file?: string;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly severity?: string;
  readonly code?: string;
  readonly message?: string;
  /** Producer-side id (test id, rule key, CI job, …); never raw output. */
  readonly ref?: string;
}

export interface VerificationCodeState {
  readonly revision?: string;
  readonly fingerprint?: string;
  readonly contentHash?: string;
  /** Path -> content hash for the files the run covered. */
  readonly fileHashes: Readonly<Record<string, string>>;
}

/**
 * The inputs a run depended on, as captured at run time. Every category is
 * optional in the input; the normalized record materializes empty maps.
 * `completeness: "unknown"` (the default when nothing was captured) means
 * freshness can never be proven. `dynamic` marks runs whose result depends
 * on live/external state beyond the recorded fingerprints.
 */
export interface VerificationInputs {
  readonly fileHashes: Readonly<Record<string, string>>;
  readonly dependencyHashes: Readonly<Record<string, string>>;
  readonly configHashes: Readonly<Record<string, string>>;
  readonly fixtureHashes: Readonly<Record<string, string>>;
  readonly lockfileHashes: Readonly<Record<string, string>>;
  readonly toolVersions: Readonly<Record<string, string>>;
  readonly env: Readonly<Record<string, string>>;
  readonly externalFingerprint?: string;
  readonly otherAgentState?: string;
  readonly completeness: VerificationCompleteness;
  readonly dynamic: boolean;
}

/** Loose input accepted by the normalizers; unknown fields are dropped. */
export interface VerificationRecordInput {
  readonly runId?: string;
  readonly id?: string;
  readonly kind?: string;
  readonly command?: string;
  readonly provider?: string;
  readonly tool?: string;
  readonly checkNames?: readonly string[];
  readonly workspace?: string;
  readonly project?: string;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly worktree?: string;
  readonly branchId?: string;
  readonly revision?: string;
  readonly codeState?: {
    readonly revision?: string;
    readonly fingerprint?: string;
    readonly contentHash?: string;
    readonly fileHashes?: Readonly<Record<string, string>>;
  };
  readonly inputs?: {
    readonly fileHashes?: Readonly<Record<string, string>>;
    readonly dependencyHashes?: Readonly<Record<string, string>>;
    readonly configHashes?: Readonly<Record<string, string>>;
    readonly fixtureHashes?: Readonly<Record<string, string>>;
    readonly dataHashes?: Readonly<Record<string, string>>;
    readonly lockfileHashes?: Readonly<Record<string, string>>;
    readonly toolVersions?: Readonly<Record<string, string>>;
    readonly toolVersion?: string;
    readonly env?: Readonly<Record<string, string>>;
    readonly externalFingerprint?: string;
    readonly otherAgentState?: string;
    readonly completeness?: string;
    readonly dynamic?: boolean;
    readonly hasUnknownInputs?: boolean;
  };
  readonly scopePaths?: readonly string[];
  readonly scope?: { readonly paths?: readonly string[]; readonly description?: string };
  readonly exitCode?: number;
  readonly outcome?: string;
  readonly resultSummary?: string;
  readonly summary?: string;
  readonly recordedAt?: string;
  readonly timestamp?: string;
  readonly startedAt?: string;
  readonly durationMs?: number;
  readonly diagnostics?: readonly VerificationDiagnosticPointer[];
  readonly limits?: readonly string[];
  readonly state?: string;
  readonly status?: string;
  readonly provenance?: string;
  readonly mode?: string;
  readonly availability?: string;
  readonly tainted?: boolean;
  readonly aborted?: boolean;
  readonly cancelled?: boolean;
  readonly timedOut?: boolean;
  readonly timeout?: boolean;
  readonly truncated?: boolean;
  readonly outputOmitted?: boolean;
  readonly omitted?: boolean;
  readonly forceRerun?: boolean;
  readonly complete?: boolean;
  [key: string]: unknown;
}

/** A normalized stored record. `ref` is the lookup key (alias of `runId`). */
export interface VerificationRecord {
  readonly runId: string;
  readonly ref: string;
  readonly kind: VerificationKind;
  readonly command?: string;
  readonly provider?: string;
  readonly checkNames: readonly string[];
  readonly workspace?: string;
  readonly project?: string;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly worktree?: string;
  readonly branchId?: string;
  readonly revision?: string;
  readonly codeState: VerificationCodeState;
  readonly inputs: VerificationInputs;
  readonly scopePaths: readonly string[];
  readonly scopeDescription?: string;
  readonly exitCode?: number;
  readonly outcome: VerificationOutcome;
  readonly resultSummary?: string;
  readonly recordedAt?: string;
  readonly durationMs?: number;
  readonly diagnostics: readonly VerificationDiagnosticPointer[];
  readonly limits: readonly string[];
  readonly state: VerificationState;
  readonly provenance: VerificationProvenance;
  readonly mode: VerificationMode;
  readonly availability: VerificationAvailability;
  readonly tainted: boolean;
  readonly aborted: boolean;
  readonly forceRerun: boolean;
  readonly invalidatedReasons: readonly string[];
  readonly dedupeKey: string;
  readonly sequence: number;
}

export interface VerificationRecordFilter {
  readonly kind?: VerificationKind | string;
  readonly state?: VerificationState | string;
  readonly sessionId?: string;
  readonly branchId?: string;
  readonly workspace?: string;
  readonly project?: string;
  readonly checkName?: string;
  readonly limit?: number;
}

export interface VerificationContextMetrics {
  readonly recorded: number;
  readonly deduped: number;
  readonly rejected: number;
  readonly invalidated: number;
  readonly evicted: number;
}

export interface VerificationContextStoreOptions {
  readonly maxRecords?: number;
  readonly maxPerKind?: number;
  readonly maxDiagnosticsPerRecord?: number;
}

/* -------------------------------------------------------------------------- */
/* Normalization helpers                                                      */
/* -------------------------------------------------------------------------- */

const KIND_SET: ReadonlySet<string> = new Set(VERIFICATION_KINDS);
const STATE_SET: ReadonlySet<string> = new Set(VERIFICATION_STATES);
const PROVENANCE_SET: ReadonlySet<string> = new Set(VERIFICATION_PROVENANCES);
const MODE_SET: ReadonlySet<string> = new Set(VERIFICATION_MODES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function optBounded(value: unknown, max: number): string | undefined {
  const text = optString(value);
  return text === undefined ? undefined : text.slice(0, max);
}

function optInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

function clampCap(value: number | undefined, fallback: number, min: number, hardMax: number): number {
  if (value === undefined || typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(hardMax, Math.max(min, Math.trunc(value)));
}

function normalizePathText(path: string): string {
  let normalized = path.replace(/\\/g, "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  return normalized;
}

function normalizeHashMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(value)) return out;
  for (const key of Object.keys(value).sort()) {
    const hash = optString(value[key]);
    if (hash !== undefined) out[normalizePathText(key)] = hash.slice(0, 256);
    if (Object.keys(out).length >= 512) break;
  }
  return out;
}

function mergeHashMaps(a: Record<string, string>, b: Record<string, string>): Record<string, string> {
  return { ...a, ...b };
}

function uniqueStrings(values: readonly string[], max: number, maxLen: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const text = typeof value === "string" ? value.trim().slice(0, maxLen) : "";
    if (text === "" || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

function stringList(value: unknown, max: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  return uniqueStrings(value.filter((v): v is string => typeof v === "string"), max, maxLen);
}

function normalizeCommand(value: unknown): string | undefined {
  const text = optString(value);
  return text === undefined ? undefined : text.replace(/\s+/g, " ").slice(0, 500);
}

/** Conservative kind inference from a captured command line; no match -> bash/unknown. */
export function inferVerificationKind(command: string | undefined): VerificationKind {
  if (command === undefined || command.trim() === "") return "unknown";
  const text = command.toLowerCase();
  if (/\b(coverage|c8\b|nyc\b|codecov|coverlet|llvm-cov)/.test(text)) return "coverage";
  if (/\btsc\b|typecheck|type-check/.test(text)) return "typecheck";
  if (/\b(eslint|biome|ruff|flake8|pylint|shellcheck|clippy)\b|\blint\b|\blint:/.test(text)) return "lint";
  if (
    /\b(vitest|jest|pytest|playwright test)\b|\btest\b|--test\b|cargo test|go test|mvn test|gradle test|ctest\b|node --test/.test(
      text,
    )
  ) {
    return "test";
  }
  if (/\bbuild\b|compile|cargo build|go build|make\b|cmake --build|gcc\b|clang\b/.test(text)) return "build";
  if (/\bci\b|github-action|gitlab-ci|circleci|jenkins/.test(text)) return "ci";
  if (/semantic|analyzer|analyser/.test(text)) return "semantic-analyzer";
  return "bash";
}

function normalizeKind(raw: Record<string, unknown>, command: string | undefined): VerificationKind {
  const declared = optString(raw.kind);
  if (declared !== undefined && KIND_SET.has(declared)) return declared as VerificationKind;
  const inferred = inferVerificationKind(command);
  return inferred;
}

const STATE_ALIASES: Readonly<Record<string, VerificationState>> = {
  success: "completed",
  succeeded: "completed",
  pass: "completed",
  passed: "completed",
  complete: "completed",
  done: "completed",
  fail: "failed",
  failure: "failed",
  error: "failed",
  running: "pending",
  "in-progress": "pending",
  queued: "pending",
  skipped: "omitted",
  skip: "omitted",
  truncated: "partial",
  "timed-out": "timeout",
  aborted: "cancelled",
  canceled: "cancelled",
  stale: "stale",
};

function normalizeState(
  raw: Record<string, unknown>,
  exitCode: number | undefined,
  timedOut: boolean,
  aborted: boolean,
  truncated: boolean,
): VerificationState {
  const declaredRaw = optString(raw.state ?? raw.status)?.toLowerCase();
  if (declaredRaw !== undefined) {
    if (STATE_SET.has(declaredRaw)) return declaredRaw as VerificationState;
    const alias = STATE_ALIASES[declaredRaw];
    if (alias !== undefined) return alias;
  }
  if (timedOut) return "timeout";
  if (aborted) return "cancelled";
  if (truncated) return "partial";
  if (exitCode !== undefined) return exitCode === 0 ? "completed" : "failed";
  return "unknown";
}

function normalizeOutcome(
  raw: Record<string, unknown>,
  state: VerificationState,
  exitCode: number | undefined,
): VerificationOutcome {
  const declared = optString(raw.outcome)?.toLowerCase();
  if (declared === "passed" || declared === "pass" || declared === "ok") return "passed";
  if (declared === "failed" || declared === "fail" || declared === "failure") return "failed";
  if (declared === "partial") return "partial";
  if (state === "failed") return "failed";
  if (state === "partial") return "partial";
  if (exitCode !== undefined) return exitCode === 0 ? "passed" : "failed";
  if (state === "completed" && declared === undefined && exitCode === undefined) return "unknown";
  return "unknown";
}

function normalizeDiagnostics(value: unknown, max: number): VerificationDiagnosticPointer[] {
  if (!Array.isArray(value)) return [];
  const out: VerificationDiagnosticPointer[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const fileRaw = optString(entry.file ?? entry.relativePath ?? entry.path);
    const startLine = optInt(entry.startLine ?? entry.line);
    const endLine = optInt(entry.endLine) ?? startLine;
    const range =
      startLine !== undefined && startLine >= 1 && endLine !== undefined && endLine >= startLine
        ? { startLine, endLine }
        : undefined;
    out.push({
      ...(fileRaw !== undefined ? { file: normalizePathText(fileRaw).slice(0, 1024) } : {}),
      ...(range !== undefined ? range : {}),
      ...(optString(entry.severity) !== undefined ? { severity: (optString(entry.severity) as string).slice(0, 32) } : {}),
      ...(optString(entry.code) !== undefined ? { code: (optString(entry.code) as string).slice(0, 128) } : {}),
      ...(optString(entry.message) !== undefined ? { message: (optString(entry.message) as string).slice(0, 500) } : {}),
      ...(optString(entry.ref ?? entry.id) !== undefined ? { ref: (optString(entry.ref ?? entry.id) as string).slice(0, 256) } : {}),
    });
    if (out.length >= max) break;
  }
  return out;
}

function normalizeInputs(raw: Record<string, unknown>, provider: string | undefined): VerificationInputs {
  const inputsRaw = isRecord(raw.inputs) ? raw.inputs : {};
  const fileHashes = normalizeHashMap(inputsRaw.fileHashes);
  const fixtureHashes = mergeHashMaps(normalizeHashMap(inputsRaw.fixtureHashes), normalizeHashMap(inputsRaw.dataHashes));
  const toolVersions = normalizeHashMap(inputsRaw.toolVersions);
  const singleToolVersion = optString(inputsRaw.toolVersion);
  if (singleToolVersion !== undefined) {
    const key = provider ?? "tool";
    if (toolVersions[key] === undefined) toolVersions[key] = singleToolVersion.slice(0, 128);
  }
  const declaredCompleteness = optString(inputsRaw.completeness)?.toLowerCase();
  const hasAnySnapshot =
    Object.keys(fileHashes).length > 0 ||
    Object.keys(toolVersions).length > 0 ||
    Object.keys(normalizeHashMap(inputsRaw.dependencyHashes)).length > 0 ||
    Object.keys(normalizeHashMap(inputsRaw.configHashes)).length > 0 ||
    Object.keys(fixtureHashes).length > 0 ||
    Object.keys(normalizeHashMap(inputsRaw.lockfileHashes)).length > 0 ||
    Object.keys(normalizeHashMap(inputsRaw.env)).length > 0 ||
    optString(inputsRaw.externalFingerprint) !== undefined ||
    optString(inputsRaw.otherAgentState) !== undefined;
  let completeness: VerificationCompleteness;
  if (declaredCompleteness === "complete" || declaredCompleteness === "partial" || declaredCompleteness === "unknown") {
    completeness = declaredCompleteness;
  } else if (inputsRaw.hasUnknownInputs === true) {
    completeness = "unknown";
  } else {
    completeness = hasAnySnapshot ? "complete" : "unknown";
  }
  return {
    fileHashes,
    dependencyHashes: normalizeHashMap(inputsRaw.dependencyHashes),
    configHashes: normalizeHashMap(inputsRaw.configHashes),
    fixtureHashes,
    lockfileHashes: normalizeHashMap(inputsRaw.lockfileHashes),
    toolVersions,
    env: normalizeHashMap(inputsRaw.env),
    ...(optString(inputsRaw.externalFingerprint) !== undefined
      ? { externalFingerprint: optString(inputsRaw.externalFingerprint) as string }
      : {}),
    ...(optString(inputsRaw.otherAgentState) !== undefined
      ? { otherAgentState: optString(inputsRaw.otherAgentState) as string }
      : {}),
    completeness,
    dynamic: inputsRaw.dynamic === true,
  };
}

function canonicalForKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalForKey).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalForKey(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function dedupeKeyOf(record: Omit<VerificationRecord, "runId" | "ref" | "dedupeKey" | "sequence">): string {
  return sha256Hex(
    new TextEncoder().encode(
      canonicalForKey({
        kind: record.kind,
        command: record.command ?? "",
        provider: record.provider ?? "",
        checkNames: record.checkNames,
        workspace: record.workspace ?? "",
        sessionId: record.sessionId ?? "",
        branchId: record.branchId ?? "",
        worktree: record.worktree ?? "",
        revision: record.revision ?? "",
        codeState: record.codeState,
        inputs: record.inputs,
        scopePaths: record.scopePaths,
        exitCode: record.exitCode ?? null,
        state: record.state,
        outcome: record.outcome,
        provenance: record.provenance,
        mode: record.mode,
      }),
    ),
  );
}

/**
 * Normalize loose captured input into a stored record (without a sequence).
 * Returns undefined for non-objects. The caller's input is never mutated and
 * the result shares no references with it.
 */
export function normalizeVerificationRecordInput(
  input: VerificationRecordInput | unknown,
  options: { readonly maxDiagnostics?: number; readonly sequence?: number } = {},
): VerificationRecord | undefined {
  if (!isRecord(input)) return undefined;
  const raw = input as Record<string, unknown>;
  // An empty object carries no captured run at all: reject it rather than
  // fabricating an unknown record nobody reported.
  if (
    optString(raw.command) === undefined &&
    optString(raw.kind) === undefined &&
    optString(raw.provider ?? raw.tool) === undefined &&
    optString(raw.runId ?? raw.id) === undefined &&
    raw.exitCode === undefined &&
    raw.state === undefined &&
    raw.status === undefined &&
    raw.codeState === undefined &&
    raw.inputs === undefined
  ) {
    return undefined;
  }
  const maxDiagnostics = clampCap(options.maxDiagnostics, DEFAULT_MAX_DIAGNOSTIC_POINTERS, 0, HARD_MAX_DIAGNOSTIC_POINTERS);
  const command = normalizeCommand(raw.command);
  const provider = optBounded(raw.provider ?? raw.tool, 128);
  const kind = normalizeKind(raw, command);
  const exitCode = optInt(raw.exitCode ?? raw.code);
  const abortedFlag = raw.aborted === true || raw.cancelled === true || raw.canceled === true;
  const timedOutFlag = raw.timedOut === true || raw.timeout === true;
  const truncatedFlag = raw.truncated === true;
  const state = normalizeState(raw, exitCode, timedOutFlag, abortedFlag, truncatedFlag);
  const outcome = normalizeOutcome(raw, state, exitCode);

  const codeRaw = isRecord(raw.codeState) ? raw.codeState : {};
  const inputs = normalizeInputs(raw, provider);
  const fileHashes = mergeHashMaps(normalizeHashMap(codeRaw.fileHashes), { ...inputs.fileHashes });
  const codeState: VerificationCodeState = {
    ...(optString(codeRaw.revision ?? raw.revision) !== undefined ? { revision: optString(codeRaw.revision ?? raw.revision) as string } : {}),
    ...(optString(codeRaw.fingerprint) !== undefined ? { fingerprint: optString(codeRaw.fingerprint) as string } : {}),
    ...(optString(codeRaw.contentHash) !== undefined ? { contentHash: optString(codeRaw.contentHash) as string } : {}),
    fileHashes,
  };
  const declaredCompleteness = isRecord(raw.inputs) ? optString(raw.inputs.completeness)?.toLowerCase() : undefined;
  const inputsWithFiles: VerificationInputs =
    Object.keys(fileHashes).length === Object.keys(inputs.fileHashes).length
      ? inputs
      : {
          ...inputs,
          fileHashes,
          // A declared unknown/partial completeness is never upgraded by code-state hashes.
          completeness:
            inputs.completeness === "unknown" && declaredCompleteness === undefined && Object.keys(fileHashes).length > 0
              ? "complete"
              : inputs.completeness,
        };

  const scopeRaw = isRecord(raw.scope) ? raw.scope : {};
  const scopePaths = uniqueStrings(
    [...stringList(raw.scopePaths, 256, 1024).map(normalizePathText), ...stringList(scopeRaw.paths, 256, 1024).map(normalizePathText)],
    256,
    1024,
  );

  const provenanceRaw = optString(raw.provenance)?.toLowerCase();
  const provenance: VerificationProvenance =
    provenanceRaw !== undefined && PROVENANCE_SET.has(provenanceRaw)
      ? (provenanceRaw as VerificationProvenance)
      : exitCode !== undefined || provider !== undefined
        ? "observed"
        : "inferred";

  const modeRaw = optString(raw.mode)?.toLowerCase();
  const mode: VerificationMode =
    modeRaw !== undefined && MODE_SET.has(modeRaw)
      ? (modeRaw as VerificationMode)
      : kind === "bash" || kind === "test" || kind === "coverage" || kind === "ci" || kind === "build"
        ? "executed"
        : "unknown";

  const availabilityRaw = optString(raw.availability)?.toLowerCase();
  const outputOmitted = raw.outputOmitted === true || raw.omitted === true;
  let availability: VerificationAvailability;
  if (availabilityRaw === "available" || availabilityRaw === "omitted" || availabilityRaw === "unavailable" || availabilityRaw === "unknown") {
    availability = availabilityRaw;
  } else if (outputOmitted) {
    availability = "omitted";
  } else {
    availability = "unknown";
  }
  if (state === "omitted" && availability === "unknown") availability = "omitted";

  const limits = stringList(raw.limits, 20, 300);
  if (outputOmitted && !limits.some((l) => l.includes("omitted"))) limits.push("output-omitted:original-output-not-retained");
  if (truncatedFlag && !limits.some((l) => l.includes("truncated"))) limits.push("truncated:captured-output-truncated");
  if (inputsWithFiles.completeness === "unknown" && !limits.some((l) => l.includes("unknown-inputs"))) {
    limits.push("unknown-inputs:freshness-cannot-be-proven");
  }

  const draft: Omit<VerificationRecord, "runId" | "ref" | "dedupeKey" | "sequence"> = {
    kind,
    ...(command !== undefined ? { command } : {}),
    ...(provider !== undefined ? { provider } : {}),
    checkNames: stringList(raw.checkNames, 32, 128),
    ...(optString(raw.workspace) !== undefined ? { workspace: optString(raw.workspace) as string } : {}),
    ...(optString(raw.project) !== undefined ? { project: optString(raw.project) as string } : {}),
    ...(optString(raw.sessionId) !== undefined ? { sessionId: optString(raw.sessionId) as string } : {}),
    ...(optString(raw.agentId) !== undefined ? { agentId: optString(raw.agentId) as string } : {}),
    ...(optString(raw.worktree) !== undefined ? { worktree: optString(raw.worktree) as string } : {}),
    ...(optString(raw.branchId) !== undefined ? { branchId: optString(raw.branchId) as string } : {}),
    ...(codeState.revision !== undefined ? { revision: codeState.revision } : {}),
    codeState,
    inputs: inputsWithFiles,
    scopePaths,
    ...(optString(scopeRaw.description) !== undefined ? { scopeDescription: optString(scopeRaw.description) as string } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    outcome,
    ...(optBounded(raw.resultSummary ?? raw.summary, 500) !== undefined
      ? { resultSummary: optBounded(raw.resultSummary ?? raw.summary, 500) as string }
      : {}),
    ...(optString(raw.recordedAt ?? raw.timestamp ?? raw.startedAt) !== undefined
      ? { recordedAt: optString(raw.recordedAt ?? raw.timestamp ?? raw.startedAt) as string }
      : {}),
    ...(optInt(raw.durationMs) !== undefined && (optInt(raw.durationMs) as number) >= 0 ? { durationMs: optInt(raw.durationMs) as number } : {}),
    diagnostics: normalizeDiagnostics(raw.diagnostics, maxDiagnostics),
    limits,
    state,
    provenance,
    mode,
    availability,
    tainted: raw.tainted === true,
    aborted: abortedFlag || state === "cancelled",
    forceRerun: raw.forceRerun === true,
    invalidatedReasons: [],
  };
  const dedupeKey = dedupeKeyOf(draft);
  const suppliedRef = optString(raw.runId ?? raw.id);
  const runId = suppliedRef ?? `vctx:${dedupeKey.slice(0, 24)}`;
  return { ...draft, runId, ref: runId, dedupeKey, sequence: options.sequence ?? 0 };
}

function cloneRecord(record: VerificationRecord): VerificationRecord {
  return {
    ...record,
    checkNames: [...record.checkNames],
    codeState: { ...record.codeState, fileHashes: { ...record.codeState.fileHashes } },
    inputs: {
      ...record.inputs,
      fileHashes: { ...record.inputs.fileHashes },
      dependencyHashes: { ...record.inputs.dependencyHashes },
      configHashes: { ...record.inputs.configHashes },
      fixtureHashes: { ...record.inputs.fixtureHashes },
      lockfileHashes: { ...record.inputs.lockfileHashes },
      toolVersions: { ...record.inputs.toolVersions },
      env: { ...record.inputs.env },
    },
    scopePaths: [...record.scopePaths],
    diagnostics: record.diagnostics.map((d) => ({ ...d })),
    limits: [...record.limits],
    invalidatedReasons: [...record.invalidatedReasons],
  };
}

/* -------------------------------------------------------------------------- */
/* Bash / tool-result normalization                                           */
/* -------------------------------------------------------------------------- */

export interface BashVerificationResultInput {
  readonly command?: string;
  readonly exitCode?: number;
  readonly code?: number;
  readonly status?: string;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly output?: string;
  readonly durationMs?: number;
  readonly timedOut?: boolean;
  readonly timeout?: boolean;
  readonly cancelled?: boolean;
  readonly canceled?: boolean;
  readonly aborted?: boolean;
  readonly truncated?: boolean;
  readonly outputOmitted?: boolean;
  readonly omitted?: boolean;
  readonly startedAt?: string;
  readonly timestamp?: string;
  readonly runId?: string;
  readonly provider?: string;
  readonly kind?: string;
  readonly checkNames?: readonly string[];
  readonly scopePaths?: readonly string[];
  readonly workspace?: string;
  readonly project?: string;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly worktree?: string;
  readonly branchId?: string;
  readonly revision?: string;
  readonly codeState?: VerificationRecordInput["codeState"];
  readonly inputs?: VerificationRecordInput["inputs"];
  [key: string]: unknown;
}

/**
 * Normalize a captured Bash/tool result into a Verification Context record
 * input. Raw output is never retained — only bounded availability/limits
 * and an exit-derived summary.
 */
export function verificationRecordFromBashResult(
  input: BashVerificationResultInput | unknown,
  context: Partial<VerificationRecordInput> = {},
): VerificationRecordInput | undefined {
  if (!isRecord(input)) return undefined;
  const raw = input as Record<string, unknown>;
  const hasOutput = typeof raw.stdout === "string" || typeof raw.stderr === "string" || typeof raw.output === "string";
  const omitted = raw.outputOmitted === true || raw.omitted === true || !hasOutput;
  const exitCode = optInt(raw.exitCode ?? raw.code);
  const limits: string[] = [];
  if (omitted) limits.push("output-omitted:original-output-not-retained");
  if (raw.truncated === true) limits.push("truncated:captured-output-truncated");
  if (raw.timedOut === true || raw.timeout === true) limits.push("timeout:captured-run-timed-out");
  const derivedState: VerificationState =
    raw.timedOut === true || raw.timeout === true
      ? "timeout"
      : raw.cancelled === true || raw.canceled === true || raw.aborted === true
        ? "cancelled"
        : raw.truncated === true
          ? "partial"
          : exitCode !== undefined
            ? exitCode === 0
              ? "completed"
              : "failed"
            : "unknown";
  return {
    ...context,
    runId: optString(raw.runId) ?? optString(context.runId),
    kind: optString(raw.kind) ?? optString(context.kind) ?? inferVerificationKind(normalizeCommand(raw.command)),
    command: normalizeCommand(raw.command) ?? normalizeCommand(context.command),
    provider: optString(raw.provider) ?? optString(context.provider) ?? "bash",
    checkNames: stringList(raw.checkNames, 32, 128).length > 0 ? stringList(raw.checkNames, 32, 128) : context.checkNames,
    workspace: optString(raw.workspace) ?? context.workspace,
    project: optString(raw.project) ?? context.project,
    sessionId: optString(raw.sessionId) ?? context.sessionId,
    agentId: optString(raw.agentId) ?? context.agentId,
    worktree: optString(raw.worktree) ?? context.worktree,
    branchId: optString(raw.branchId) ?? context.branchId,
    revision: optString(raw.revision) ?? context.revision,
    codeState: (raw.codeState as VerificationRecordInput["codeState"]) ?? context.codeState,
    inputs: (raw.inputs as VerificationRecordInput["inputs"]) ?? context.inputs,
    scopePaths: stringList(raw.scopePaths, 256, 1024).length > 0 ? stringList(raw.scopePaths, 256, 1024) : context.scopePaths,
    ...(exitCode !== undefined ? { exitCode } : {}),
    resultSummary: optBounded(raw.resultSummary ?? raw.summary, 500) ?? (exitCode !== undefined ? `bash exit ${exitCode}` : "bash result without exit code"),
    recordedAt: optString(raw.timestamp ?? raw.startedAt) ?? context.recordedAt ?? context.timestamp,
    ...(optInt(raw.durationMs) !== undefined ? { durationMs: optInt(raw.durationMs) as number } : {}),
    timedOut: raw.timedOut === true || raw.timeout === true,
    cancelled: raw.cancelled === true || raw.canceled === true || raw.aborted === true,
    aborted: raw.aborted === true,
    truncated: raw.truncated === true,
    outputOmitted: omitted,
    provenance: "observed",
    mode: "executed",
    availability: omitted ? "omitted" : "available",
    limits,
    state: derivedState,
    ...(optString(raw.status) !== undefined ? { status: optString(raw.status) as string } : {}),
  };
}

/* -------------------------------------------------------------------------- */
/* Freshness evaluation                                                       */
/* -------------------------------------------------------------------------- */

export type VerificationFreshnessVerdict = "fresh" | "stale" | "unknown";

export interface VerificationFreshnessCurrent {
  readonly fileHashes?: Readonly<Record<string, string>>;
  readonly dependencyHashes?: Readonly<Record<string, string>>;
  readonly configHashes?: Readonly<Record<string, string>>;
  readonly fixtureHashes?: Readonly<Record<string, string>>;
  readonly dataHashes?: Readonly<Record<string, string>>;
  readonly lockfileHashes?: Readonly<Record<string, string>>;
  readonly toolVersions?: Readonly<Record<string, string>>;
  readonly toolVersion?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly codeFingerprint?: string;
  readonly fingerprint?: string;
  readonly revision?: string;
  readonly externalFingerprint?: string;
  readonly otherAgentState?: string;
  readonly now?: string | number;
}

export interface VerificationFreshnessOptions {
  readonly maxAgeMs?: number;
  readonly now?: string | number;
}

export interface VerificationFreshnessEvaluation {
  readonly verdict: VerificationFreshnessVerdict;
  readonly fresh: boolean;
  readonly reasons: readonly string[];
  readonly staleCategories: readonly string[];
  readonly unknownCategories: readonly string[];
}

const NEVER_FRESH_STATES: ReadonlySet<VerificationState> = new Set([
  "pending",
  "omitted",
  "partial",
  "timeout",
  "cancelled",
  "unknown",
]);

function compareHashCategory(
  category: string,
  recorded: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>> | undefined,
  staleCategories: string[],
  unknownCategories: string[],
  reasons: string[],
): boolean {
  if (Object.keys(recorded).length === 0) return false;
  if (current === undefined) {
    unknownCategories.push(category);
    reasons.push(`${category}:current-missing:freshness-unknown`);
    return false;
  }
  let compared = true;
  for (const key of Object.keys(recorded)) {
    if (current[key] === undefined) {
      unknownCategories.push(category);
      reasons.push(`${category}:current-missing-key:${key}:freshness-unknown`);
      compared = false;
    } else if (current[key] !== recorded[key]) {
      staleCategories.push(category);
      reasons.push(`${category}:changed:${key}`);
      compared = false;
    }
  }
  for (const key of Object.keys(current)) {
    if (recorded[key] === undefined) {
      if (!unknownCategories.includes(category)) unknownCategories.push(category);
      reasons.push(`${category}:unrecorded-input:${key}:freshness-unknown`);
      compared = false;
    }
  }
  return compared;
}

function toTimeMs(value: string | number | undefined): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/**
 * Conservative freshness verdict for one record against a current-inputs
 * snapshot. Any recorded category that differs -> `stale`; any recorded
 * category that cannot be compared (missing current data, unknown/partial
 * completeness, dynamic state without a fingerprint, tainted/aborted,
 * non-completed states) -> `unknown`. `fresh` requires every recorded
 * category to compare equal and at least one comparable category to exist.
 */
export function evaluateVerificationFreshness(
  record: VerificationRecord,
  current?: VerificationFreshnessCurrent | unknown,
  options: VerificationFreshnessOptions = {},
): VerificationFreshnessEvaluation {
  const reasons: string[] = [];
  const staleCategories: string[] = [];
  const unknownCategories: string[] = [];
  const markUnknown = (category: string, reason: string): void => {
    if (!unknownCategories.includes(category)) unknownCategories.push(category);
    reasons.push(reason);
  };

  if (record.state === "stale") {
    return { verdict: "stale", fresh: false, reasons: ["state-stale:record-invalidated"], staleCategories: ["state"], unknownCategories: [] };
  }
  if (NEVER_FRESH_STATES.has(record.state)) {
    markUnknown("state", `state-${record.state}:never-fresh`);
  }
  if (record.tainted) markUnknown("tainted", "tainted-result:never-fresh");
  if (record.aborted) markUnknown("aborted", "aborted-result:never-fresh");
  if (record.inputs.completeness === "unknown") markUnknown("completeness", "inputs-completeness-unknown:never-fresh");
  if (record.inputs.completeness === "partial") markUnknown("completeness", "inputs-completeness-partial:never-fresh");

  const currentRecord = isRecord(current) ? (current as VerificationFreshnessCurrent) : undefined;
  if (currentRecord === undefined) {
    markUnknown("current", "current-inputs-missing:freshness-unknown");
    return { verdict: "unknown", fresh: false, reasons: [...new Set(reasons)], staleCategories, unknownCategories };
  }

  let comparable = false;
  const categories: ReadonlyArray<readonly [string, Readonly<Record<string, string>>, Readonly<Record<string, string>> | undefined]> = [
    ["file-hashes", record.inputs.fileHashes, currentRecord.fileHashes],
    ["dependency-hashes", record.inputs.dependencyHashes, currentRecord.dependencyHashes],
    ["config-hashes", record.inputs.configHashes, currentRecord.configHashes],
    ["fixture-hashes", record.inputs.fixtureHashes, mergeCurrentFixtures(currentRecord)],
    ["lockfile-hashes", record.inputs.lockfileHashes, currentRecord.lockfileHashes],
    ["tool-versions", record.inputs.toolVersions, mergeCurrentTools(currentRecord, record)],
    ["env", record.inputs.env, currentRecord.env],
  ];
  for (const [category, recordedMap, currentMap] of categories) {
    if (Object.keys(recordedMap).length === 0) continue;
    comparable = true;
    compareHashCategory(category, recordedMap, currentMap, staleCategories, unknownCategories, reasons);
  }

  const compareScalar = (
    category: string,
    recordedValue: string | undefined,
    currentValue: string | undefined,
  ): void => {
    if (recordedValue === undefined) return;
    comparable = true;
    if (currentValue === undefined) {
      markUnknown(category, `${category}:current-missing:freshness-unknown`);
    } else if (currentValue !== recordedValue) {
      if (!staleCategories.includes(category)) staleCategories.push(category);
      reasons.push(`${category}:changed`);
    }
  };
  compareScalar("code-fingerprint", record.codeState.fingerprint, currentRecord.codeFingerprint ?? currentRecord.fingerprint);
  compareScalar("revision", record.codeState.revision ?? record.revision, currentRecord.revision);
  if (record.codeState.contentHash !== undefined) {
    // contentHash has no dedicated current field; the fingerprint/file maps carry it.
    comparable = true;
    markUnknown("content-hash", "content-hash:current-missing:freshness-unknown");
  }
  compareScalar("external-fingerprint", record.inputs.externalFingerprint, currentRecord.externalFingerprint);
  compareScalar("other-agent-state", record.inputs.otherAgentState, currentRecord.otherAgentState);
  if (currentRecord.externalFingerprint !== undefined && record.inputs.externalFingerprint === undefined) {
    markUnknown("external-fingerprint", "external-fingerprint:unrecorded:freshness-unknown");
  }
  if (currentRecord.otherAgentState !== undefined && record.inputs.otherAgentState === undefined) {
    markUnknown("other-agent-state", "other-agent-state:unrecorded:freshness-unknown");
  }
  if (record.inputs.dynamic && record.inputs.externalFingerprint === undefined) {
    markUnknown("dynamic", "dynamic-inputs:no-fingerprint:freshness-unknown");
  }

  if (options.maxAgeMs !== undefined) {
    const recordedMs = toTimeMs(record.recordedAt);
    const nowMs = toTimeMs(options.now ?? currentRecord.now);
    if (recordedMs === undefined || nowMs === undefined) {
      markUnknown("age", "age:clock-evidence-missing:freshness-unknown");
    } else if (nowMs - recordedMs > options.maxAgeMs) {
      if (!staleCategories.includes("age")) staleCategories.push("age");
      reasons.push("age:expired");
    } else {
      comparable = true;
    }
  }

  if (!comparable && staleCategories.length === 0) {
    markUnknown("inputs", "insufficient-inputs:freshness-unknown");
  }

  const uniqueReasons = [...new Set(reasons)];
  if (staleCategories.length > 0) {
    return { verdict: "stale", fresh: false, reasons: uniqueReasons, staleCategories: [...new Set(staleCategories)], unknownCategories: [...new Set(unknownCategories)] };
  }
  if (unknownCategories.length > 0) {
    return { verdict: "unknown", fresh: false, reasons: uniqueReasons, staleCategories, unknownCategories: [...new Set(unknownCategories)] };
  }
  return { verdict: "fresh", fresh: true, reasons: uniqueReasons.length > 0 ? uniqueReasons : ["all-recorded-inputs-match"], staleCategories, unknownCategories };
}

function mergeCurrentFixtures(current: VerificationFreshnessCurrent): Readonly<Record<string, string>> | undefined {
  if (current.fixtureHashes === undefined && current.dataHashes === undefined) return undefined;
  return { ...(current.dataHashes ?? {}), ...(current.fixtureHashes ?? {}) };
}

function mergeCurrentTools(
  current: VerificationFreshnessCurrent,
  record: VerificationRecord,
): Readonly<Record<string, string>> | undefined {
  if (current.toolVersions === undefined && current.toolVersion === undefined) return undefined;
  const out: Record<string, string> = { ...(current.toolVersions ?? {}) };
  if (current.toolVersion !== undefined) {
    const key = record.provider ?? "tool";
    if (out[key] === undefined) out[key] = current.toolVersion;
  }
  return out;
}

/** True only when {@link evaluateVerificationFreshness} returns `fresh`. */
export function isFreshVerification(
  record: VerificationRecord,
  current?: VerificationFreshnessCurrent | unknown,
  options: VerificationFreshnessOptions = {},
): boolean {
  return evaluateVerificationFreshness(record, current, options).fresh;
}

/* -------------------------------------------------------------------------- */
/* Required-check coverage                                                    */
/* -------------------------------------------------------------------------- */

export interface RequiredVerificationCheck {
  readonly name: string;
  readonly kind?: VerificationKind | string;
  readonly command?: string;
  readonly scopePaths?: readonly string[];
  /** Inferred records may satisfy only when explicitly allowed (default false). */
  readonly allowInferred?: boolean;
}

export interface RequiredCoverageQuery {
  readonly checks: readonly RequiredVerificationCheck[];
  readonly current?: VerificationFreshnessCurrent | unknown;
  readonly maxAgeMs?: number;
  readonly now?: string | number;
  /** An explicit request: invocation+scope must match exactly, no substitution. */
  readonly explicit?: boolean;
  /** Force a rerun: prior results never satisfy, whatever they say. */
  readonly force?: boolean;
}

export type RequiredCheckStatus = "proven" | "not-proven" | "unknown";

export interface RequiredCheckCoverage {
  readonly name: string;
  readonly proven: boolean;
  readonly status: RequiredCheckStatus;
  readonly reason: string;
  readonly recordRef?: string;
  readonly freshness?: VerificationFreshnessVerdict;
}

export interface RequiredCoverageResult {
  readonly proven: boolean;
  readonly status: RequiredCheckStatus;
  readonly checks: readonly RequiredCheckCoverage[];
  readonly reasons: readonly string[];
}

function normalizeForCommandMatch(command: string): string {
  return command.replace(/\s+/g, " ").trim();
}

function scopeCovers(recordPaths: readonly string[], required: readonly string[]): boolean {
  if (required.length === 0) return true;
  if (recordPaths.length === 0) return false;
  const available = new Set(recordPaths.map(normalizePathText));
  return required.every((path) => available.has(normalizePathText(path)));
}

function scopeEquals(recordPaths: readonly string[], required: readonly string[]): boolean {
  const a = [...new Set(recordPaths.map(normalizePathText))].sort();
  const b = [...new Set(required.map(normalizePathText))].sort();
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function recordMatchesCheck(
  record: VerificationRecord,
  check: RequiredVerificationCheck,
  explicit: boolean,
): string | undefined {
  const name = check.name.trim();
  if (record.checkNames.length > 0) {
    if (!record.checkNames.includes(name)) return "no-matching-named-check";
  } else if (check.kind !== undefined) {
    if (record.kind !== check.kind) return "kind-mismatch:no-named-check";
  } else if (record.kind !== name && record.command === undefined) {
    return "no-matching-named-check";
  } else if (record.kind !== name && !KIND_SET.has(name)) {
    return "no-matching-named-check";
  }
  if (check.kind !== undefined && record.kind !== check.kind) return "kind-mismatch";
  if (check.command !== undefined) {
    if (record.command === undefined || normalizeForCommandMatch(record.command) !== normalizeForCommandMatch(check.command)) {
      return explicit ? "invocation-mismatch:command-differs" : "command-mismatch";
    }
  }
  const requiredScope = check.scopePaths ?? [];
  if (requiredScope.length > 0) {
    if (record.scopePaths.length === 0) return "scope-unknown:record-has-no-scope";
    if (explicit ? !scopeEquals(record.scopePaths, requiredScope) : !scopeCovers(record.scopePaths, requiredScope)) {
      return explicit ? "scope-mismatch:scope-differs" : "scope-mismatch";
    }
  }
  return undefined;
}

/**
 * Whether every named required check is proven by fresh, completed, observed
 * evidence. Exit 0 is necessary but never sufficient: the record must match
 * the check's name/kind/command/scope, be fresh against the current inputs,
 * and not be forced/obsolete. `force`/`explicit` queries model an explicit
 * rerun request, which a prior dynamic result satisfies only on an exact
 * invocation+scope match (and never under `force`).
 */
export function evaluateRequiredCoverage(
  records: readonly VerificationRecord[],
  query: RequiredCoverageQuery,
): RequiredCoverageResult {
  const results: RequiredCheckCoverage[] = [];
  for (const check of query.checks) {
    if (query.force === true) {
      results.push({
        name: check.name,
        proven: false,
        status: "not-proven",
        reason: "force-rerun-required:explicit-request-never-satisfied-by-prior-result",
      });
      continue;
    }
    let best: RequiredCheckCoverage | undefined;
    let mismatchReason: string | undefined;
    for (const record of records) {
      const mismatch = recordMatchesCheck(record, check, query.explicit === true);
      if (mismatch !== undefined) {
        if (mismatchReason === undefined && mismatch.includes("mismatch")) mismatchReason = mismatch;
        continue;
      }
      const freshness = evaluateVerificationFreshness(record, query.current, {
        ...(query.maxAgeMs !== undefined ? { maxAgeMs: query.maxAgeMs } : {}),
        ...(query.now !== undefined ? { now: query.now } : {}),
      });
      let coverage: RequiredCheckCoverage;
      if (record.forceRerun) {
        coverage = { name: check.name, proven: false, status: "not-proven", reason: "force-rerun-required:record-marked-for-rerun", recordRef: record.ref, freshness: freshness.verdict };
      } else if (record.state === "omitted" || record.state === "pending") {
        coverage = { name: check.name, proven: false, status: "unknown", reason: `state-${record.state}:coverage-unknown`, recordRef: record.ref, freshness: freshness.verdict };
      } else if (record.state !== "completed") {
        coverage = { name: check.name, proven: false, status: record.state === "stale" || freshness.verdict === "stale" ? "unknown" : "not-proven", reason: `state-${record.state}:not-completed`, recordRef: record.ref, freshness: freshness.verdict };
      } else if (record.exitCode !== undefined && record.exitCode !== 0) {
        coverage = { name: check.name, proven: false, status: "not-proven", reason: `check-failed:exit-${record.exitCode}`, recordRef: record.ref, freshness: freshness.verdict };
      } else if (record.outcome !== "passed") {
        coverage = { name: check.name, proven: false, status: "not-proven", reason: "outcome-not-passed:exit-0-alone-is-insufficient", recordRef: record.ref, freshness: freshness.verdict };
      } else if (record.provenance !== "observed" && check.allowInferred !== true) {
        coverage = { name: check.name, proven: false, status: "not-proven", reason: `provenance-${record.provenance}:observed-evidence-required`, recordRef: record.ref, freshness: freshness.verdict };
      } else if (!freshness.fresh) {
        coverage = {
          name: check.name,
          proven: false,
          status: freshness.verdict === "unknown" ? "unknown" : "not-proven",
          reason: `not-fresh:${freshness.verdict}:${freshness.reasons[0] ?? "unknown"}`,
          recordRef: record.ref,
          freshness: freshness.verdict,
        };
      } else {
        coverage = { name: check.name, proven: true, status: "proven", reason: "fresh-completed-observed-pass", recordRef: record.ref, freshness: "fresh" };
      }
      if (coverage.proven) {
        best = coverage;
        break;
      }
      // Prefer an unknown (could-not-rule-out) verdict over a plain not-proven one.
      if (best === undefined || (best.status === "not-proven" && coverage.status === "unknown")) best = coverage;
    }
    results.push(best ?? { name: check.name, proven: false, status: "not-proven", reason: mismatchReason ?? "no-matching-record:exit-0-alone-never-proves-coverage" });
  }
  const proven = results.length > 0 && results.every((r) => r.proven);
  const status: RequiredCheckStatus = proven
    ? "proven"
    : results.some((r) => r.status === "unknown")
      ? "unknown"
      : "not-proven";
  return { proven, status, checks: results, reasons: results.map((r) => `${r.name}:${r.reason}`) };
}

/* -------------------------------------------------------------------------- */
/* Invalidation                                                               */
/* -------------------------------------------------------------------------- */

export type VerificationChangeCategory =
  | "file"
  | "dependency"
  | "config"
  | "fixture"
  | "lockfile"
  | "tool"
  | "env"
  | "external"
  | "dynamic"
  | "other-agent"
  | "unknown";

export interface VerificationChange {
  readonly category: VerificationChangeCategory | string;
  readonly paths?: readonly string[];
  readonly keys?: readonly string[];
  readonly tool?: string;
  readonly reason?: string;
}

function mapForCategory(record: VerificationRecord, category: string): Readonly<Record<string, string>> {
  switch (category) {
    case "file":
      return record.inputs.fileHashes;
    case "dependency":
      return record.inputs.dependencyHashes;
    case "config":
      return record.inputs.configHashes;
    case "fixture":
      return record.inputs.fixtureHashes;
    case "lockfile":
      return record.inputs.lockfileHashes;
    case "env":
      return record.inputs.env;
    default:
      return {};
  }
}

function changeMatchesRecord(record: VerificationRecord, change: VerificationChange): boolean {
  if (record.state === "stale") return false;
  const category = change.category;
  const reason = change.reason ?? category;
  void reason;
  if (category === "unknown") return true;
  if (category === "external" || category === "dynamic" || category === "other-agent") {
    const paths = (change.paths ?? []).map(normalizePathText);
    if (paths.length > 0 && paths.some((p) => record.scopePaths.map(normalizePathText).includes(p))) return true;
    const recordedCategory =
      category === "other-agent" ? record.inputs.otherAgentState : record.inputs.externalFingerprint;
    if (recordedCategory !== undefined) return true;
    if (record.inputs.dynamic) return true;
    // Without a recorded fingerprint/completeness proof the record cannot
    // prove it is unaffected by an external/other-agent change.
    return record.inputs.completeness !== "complete" || recordedCategory === undefined;
  }
  if (category === "tool") {
    if (change.tool === undefined) return true;
    if (record.provider === change.tool) return true;
    return record.inputs.toolVersions[change.tool] !== undefined;
  }
  const paths = [...(change.paths ?? []), ...(change.keys ?? [])].map(normalizePathText);
  if (paths.length === 0) return true;
  const map = mapForCategory(record, category);
  if (paths.some((p) => map[p] !== undefined)) return true;
  if (category === "file" && paths.some((p) => record.scopePaths.map(normalizePathText).includes(p))) return true;
  if (category === "file" && paths.some((p) => record.codeState.fileHashes[p] !== undefined)) return true;
  return false;
}

/* -------------------------------------------------------------------------- */
/* Store                                                                      */
/* -------------------------------------------------------------------------- */

export interface VerificationContextStore {
  record(input: VerificationRecordInput | unknown): VerificationRecord | undefined;
  recordMany(inputs: readonly (VerificationRecordInput | unknown)[]): readonly VerificationRecord[];
  get(ref: string): VerificationRecord | undefined;
  list(filter?: VerificationRecordFilter): readonly VerificationRecord[];
  checkRequiredCoverage(query: RequiredCoverageQuery): RequiredCoverageResult;
  evaluateFreshness(
    refOrRecord: string | VerificationRecord,
    current?: VerificationFreshnessCurrent | unknown,
    options?: VerificationFreshnessOptions,
  ): VerificationFreshnessEvaluation | undefined;
  invalidate(filter: { readonly ref?: string; readonly kind?: string; readonly state?: string }, reason?: string): number;
  applyChange(change: VerificationChange): number;
  markForceRerun(refOrFilter: string | { readonly kind?: string; readonly checkName?: string }, reason?: string): number;
  clear(scope?: { readonly workspace?: string; readonly sessionId?: string; readonly branchId?: string }): number;
  clearAll(): void;
  size(): number;
  metrics(): VerificationContextMetrics;
}

/**
 * Bounded FIFO in-memory store. Re-recording the same ref replaces the entry
 * (refreshing FIFO position); recording an identical record dedupes. All
 * reads return detached copies. No persistence, no execution, no clock.
 */
export function createVerificationContextStore(options: VerificationContextStoreOptions = {}): VerificationContextStore {
  const maxRecords = clampCap(options.maxRecords, DEFAULT_MAX_VERIFICATION_RECORDS, 1, HARD_MAX_VERIFICATION_RECORDS);
  const maxPerKind = options.maxPerKind === undefined ? undefined : clampCap(options.maxPerKind, 1, 1, HARD_MAX_VERIFICATION_RECORDS);
  const maxDiagnostics = clampCap(options.maxDiagnosticsPerRecord, DEFAULT_MAX_DIAGNOSTIC_POINTERS, 0, HARD_MAX_DIAGNOSTIC_POINTERS);
  const byRef = new Map<string, VerificationRecord>();
  const byDedupe = new Map<string, string>();
  let sequence = 0;
  let recorded = 0;
  let deduped = 0;
  let rejected = 0;
  let invalidated = 0;
  let evicted = 0;

  const evictOverflow = (): void => {
    while (byRef.size > maxRecords) {
      const oldest = byRef.keys().next().value;
      if (oldest === undefined) break;
      const entry = byRef.get(oldest);
      byRef.delete(oldest);
      if (entry !== undefined && byDedupe.get(entry.dedupeKey) === oldest) byDedupe.delete(entry.dedupeKey);
      evicted += 1;
    }
    if (maxPerKind !== undefined) {
      for (const kind of VERIFICATION_KINDS) {
        const refsOfKind = [...byRef.values()].filter((r) => r.kind === kind).map((r) => r.ref);
        while (refsOfKind.length > maxPerKind) {
          const ref = refsOfKind.shift() as string;
          const entry = byRef.get(ref);
          byRef.delete(ref);
          if (entry !== undefined && byDedupe.get(entry.dedupeKey) === ref) byDedupe.delete(entry.dedupeKey);
          evicted += 1;
        }
      }
    }
  };

  const matchesFilter = (entry: VerificationRecord, filter: VerificationRecordFilter | undefined): boolean => {
    if (filter === undefined) return true;
    if (filter.kind !== undefined && entry.kind !== filter.kind) return false;
    if (filter.state !== undefined && entry.state !== filter.state) return false;
    if (filter.sessionId !== undefined && entry.sessionId !== filter.sessionId) return false;
    if (filter.branchId !== undefined && entry.branchId !== filter.branchId) return false;
    if (filter.workspace !== undefined && entry.workspace !== filter.workspace) return false;
    if (filter.project !== undefined && entry.project !== filter.project) return false;
    if (filter.checkName !== undefined && !entry.checkNames.includes(filter.checkName)) return false;
    return true;
  };

  const transitionStale = (entry: VerificationRecord, reason: string): VerificationRecord => {
    const updated: VerificationRecord = {
      ...cloneRecord(entry),
      state: "stale",
      invalidatedReasons: [...entry.invalidatedReasons, reason],
    };
    byRef.set(entry.ref, updated);
    return updated;
  };

  const store: VerificationContextStore = {
    record(input) {
      sequence += 1;
      const normalized = normalizeVerificationRecordInput(input, { maxDiagnostics, sequence });
      if (normalized === undefined) {
        rejected += 1;
        return undefined;
      }
      const existingByRef = byRef.get(normalized.ref);
      const suppliedRef = isRecord(input) ? optString((input as Record<string, unknown>).runId ?? (input as Record<string, unknown>).id) : undefined;
      if (existingByRef === undefined && suppliedRef === undefined) {
        // Cross-ref dedupe applies only to generated refs: an explicitly
        // new run (new runId) supersedes a forced/stale earlier capture.
        const dedupeRef = byDedupe.get(normalized.dedupeKey);
        const dedupeExisting = dedupeRef !== undefined ? byRef.get(dedupeRef) : undefined;
        if (dedupeExisting !== undefined && dedupeExisting.dedupeKey === normalized.dedupeKey) {
          deduped += 1;
          return cloneRecord(dedupeExisting);
        }
      } else if (existingByRef !== undefined && existingByRef.dedupeKey === normalized.dedupeKey) {
        // Identical re-record of the same ref: keep the stored entry.
        // (A later force/invalidation mark on it must survive re-recording
        // the original capture; a genuinely new run supersedes via a new ref.)
        const sameForce = existingByRef.forceRerun || normalized.forceRerun;
        if (sameForce !== existingByRef.forceRerun) {
          const updated = { ...cloneRecord(existingByRef), forceRerun: sameForce };
          byRef.set(updated.ref, updated);
          return cloneRecord(updated);
        }
        deduped += 1;
        return cloneRecord(existingByRef);
      }
      if (existingByRef !== undefined && byDedupe.get(existingByRef.dedupeKey) === existingByRef.ref) {
        byDedupe.delete(existingByRef.dedupeKey);
      }
      byRef.delete(normalized.ref);
      byRef.set(normalized.ref, normalized);
      byDedupe.set(normalized.dedupeKey, normalized.ref);
      recorded += 1;
      evictOverflow();
      const stored = byRef.get(normalized.ref);
      return stored !== undefined ? cloneRecord(stored) : cloneRecord(normalized);
    },

    recordMany(inputs) {
      const out: VerificationRecord[] = [];
      for (const input of inputs) {
        const entry = store.record(input);
        if (entry !== undefined) out.push(entry);
      }
      return out;
    },

    get(ref) {
      const entry = byRef.get(ref);
      return entry !== undefined ? cloneRecord(entry) : undefined;
    },

    list(filter) {
      const limit = clampCap(filter?.limit, DEFAULT_MAX_VERIFICATION_LIST, 0, HARD_MAX_VERIFICATION_LIST);
      const out: VerificationRecord[] = [];
      for (const entry of byRef.values()) {
        if (!matchesFilter(entry, filter)) continue;
        out.push(cloneRecord(entry));
        if (out.length >= limit) break;
      }
      return out;
    },

    checkRequiredCoverage(query) {
      return evaluateRequiredCoverage([...byRef.values()].map(cloneRecord), query);
    },

    evaluateFreshness(refOrRecord, current, freshnessOptions) {
      const entry = typeof refOrRecord === "string" ? byRef.get(refOrRecord) : refOrRecord;
      if (entry === undefined) return undefined;
      return evaluateVerificationFreshness(entry, current, freshnessOptions);
    },

    invalidate(filter, reason = "invalidated") {
      let count = 0;
      for (const entry of [...byRef.values()]) {
        if (entry.state === "stale") continue;
        const matches =
          filter.ref !== undefined
            ? entry.ref === filter.ref
            : (filter.kind === undefined || entry.kind === filter.kind) &&
              (filter.state === undefined || entry.state === filter.state);
        if (!matches) continue;
        transitionStale(entry, reason);
        invalidated += 1;
        count += 1;
      }
      return count;
    },

    applyChange(change) {
      let count = 0;
      for (const entry of [...byRef.values()]) {
        if (!changeMatchesRecord(entry, change)) continue;
        transitionStale(entry, change.reason ?? `change:${change.category}`);
        invalidated += 1;
        count += 1;
      }
      return count;
    },

    markForceRerun(refOrFilter, reason = "explicit-rerun-required") {
      let count = 0;
      for (const entry of [...byRef.values()]) {
        const matches =
          typeof refOrFilter === "string"
            ? entry.ref === refOrFilter
            : (refOrFilter.kind === undefined || entry.kind === refOrFilter.kind) &&
              (refOrFilter.checkName === undefined || entry.checkNames.includes(refOrFilter.checkName));
        if (!matches || entry.forceRerun) continue;
        byRef.set(entry.ref, { ...cloneRecord(entry), forceRerun: true, invalidatedReasons: [...entry.invalidatedReasons, reason] });
        count += 1;
      }
      return count;
    },

    clear(scope) {
      let removed = 0;
      for (const entry of [...byRef.values()]) {
        if (scope !== undefined) {
          if (scope.workspace !== undefined && entry.workspace !== scope.workspace) continue;
          if (scope.sessionId !== undefined && entry.sessionId !== scope.sessionId) continue;
          if (scope.branchId !== undefined && entry.branchId !== scope.branchId) continue;
        }
        byRef.delete(entry.ref);
        if (byDedupe.get(entry.dedupeKey) === entry.ref) byDedupe.delete(entry.dedupeKey);
        removed += 1;
      }
      return removed;
    },

    clearAll() {
      byRef.clear();
      byDedupe.clear();
    },

    size() {
      return byRef.size;
    },

    metrics() {
      return { recorded, deduped, rejected, invalidated, evicted };
    },
  };
  return store;
}
