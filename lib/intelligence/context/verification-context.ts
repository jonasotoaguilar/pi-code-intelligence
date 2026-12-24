/**
 * Verification Context adapter (T2): pure mapping from already-captured
 * static diagnostics, executed test outcomes and CIE evidence items into
 * Verification Context records, plus a thin integration helper over the
 * existing EvidenceRegistry. Nothing here executes a command, test or
 * linter, touches storage, or changes shipped registry semantics: indexed
 * verification pointers enter the registry only as locators (`textual-
 * locator`) or dynamic output (`shell-dynamic`), never as reusable fact.
 *
 * Static diagnostics are labelled `static`, captured test outcomes are
 * labelled `executed`, and CIE relations are `inferred` — a CIE item is
 * never presented as a completed verification run.
 */

import type { EvidenceRecordInput, EvidenceRegistry } from "../../context/evidence/registry.ts";
import {
  normalizeVerificationRecordInput,
  type VerificationDiagnosticPointer,
  type VerificationKind,
  type VerificationRecord,
  type VerificationRecordInput,
} from "../../context/evidence/verification-context.ts";
import type { StaticAnalysisResult, StaticDiagnostic } from "./static-analysis.ts";
import type { StaticProducerResult } from "./static-wiring.ts";
import type { TestOutcomeInput } from "./verification.ts";

/** Shared captured-evidence context supplied by the (future) wiring layer. */
export interface VerificationAdapterContext {
  readonly workspace?: string;
  readonly project?: string;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly worktree?: string;
  readonly branchId?: string;
  readonly revision?: string;
  readonly recordedAt?: string;
  readonly timestamp?: string;
  readonly runId?: string;
  readonly provider?: string;
  readonly command?: string;
  readonly checkNames?: readonly string[];
  readonly scopePaths?: readonly string[];
  readonly exitCode?: number;
  readonly codeState?: VerificationRecordInput["codeState"];
  readonly inputs?: VerificationRecordInput["inputs"];
}

export type VerificationEvidenceLabel = "static" | "executed" | "observed" | "inferred" | "stale" | "partial";

function baseFields(ctx: VerificationAdapterContext): Partial<VerificationRecordInput> {
  return {
    ...(ctx.runId !== undefined ? { runId: ctx.runId } : {}),
    ...(ctx.workspace !== undefined ? { workspace: ctx.workspace } : {}),
    ...(ctx.project !== undefined ? { project: ctx.project } : {}),
    ...(ctx.sessionId !== undefined ? { sessionId: ctx.sessionId } : {}),
    ...(ctx.agentId !== undefined ? { agentId: ctx.agentId } : {}),
    ...(ctx.worktree !== undefined ? { worktree: ctx.worktree } : {}),
    ...(ctx.branchId !== undefined ? { branchId: ctx.branchId } : {}),
    ...(ctx.revision !== undefined ? { revision: ctx.revision } : {}),
    ...(ctx.recordedAt !== undefined ? { recordedAt: ctx.recordedAt } : {}),
    ...(ctx.timestamp !== undefined ? { timestamp: ctx.timestamp } : {}),
    ...(ctx.command !== undefined ? { command: ctx.command } : {}),
    ...(ctx.checkNames !== undefined ? { checkNames: ctx.checkNames } : {}),
    ...(ctx.scopePaths !== undefined ? { scopePaths: ctx.scopePaths } : {}),
    ...(ctx.codeState !== undefined ? { codeState: ctx.codeState } : {}),
    ...(ctx.inputs !== undefined ? { inputs: ctx.inputs } : {}),
  };
}

function kindForStaticKind(kind: string): VerificationKind {
  switch (kind) {
    case "type":
      return "typecheck";
    case "lint":
      return "lint";
    case "test":
      return "test";
    case "build":
      return "build";
    case "security":
    case "parser":
      return "semantic-analyzer";
    default:
      return "unknown";
  }
}

function defaultCheckNames(kind: VerificationKind): readonly string[] {
  return kind === "typecheck" || kind === "lint" || kind === "test" || kind === "build" ? [kind] : [];
}

function diagnosticPointers(diagnostics: readonly StaticDiagnostic[]): VerificationDiagnosticPointer[] {
  return diagnostics.map((d) => ({
    ...(d.file !== undefined ? { file: d.file } : {}),
    ...(d.range !== undefined ? { startLine: d.range.startLine, endLine: d.range.endLine } : {}),
    severity: d.severity,
    ...(d.code !== "" ? { code: d.code } : {}),
    ...(d.message !== "" ? { message: d.message } : {}),
    ref: d.key,
  }));
}

/**
 * Map one captured static-analysis result to a Verification Context record.
 * Error diagnostics mean the captured run failed; an empty capture is a
 * passed run only when the caller supplies exit code 0.
 */
export function verificationRecordFromStaticResult(
  result: StaticAnalysisResult,
  ctx: VerificationAdapterContext = {},
): VerificationRecordInput {
  const kind = kindForStaticKind(result.kind);
  const mode = result.kind === "test" ? "executed" : "static";
  const hasErrors = result.diagnostics.some((d) => d.severity === "error");
  const exitCode = ctx.exitCode;
  let state: string;
  if (result.status === "unknown") state = "unknown";
  else if (result.status === "partial") state = "partial";
  else if (exitCode !== undefined) state = exitCode === 0 ? "completed" : "failed";
  else state = hasErrors ? "failed" : "completed";
  const outcome = hasErrors ? "failed" : exitCode === 0 ? "passed" : "unknown";
  const limits = [...result.limits, ...result.parseIssues.map((issue) => `parse-issue:${issue.code}`)];
  if (result.truncated) limits.push("truncated:captured-output-truncated");
  return {
    ...baseFields(ctx),
    kind,
    provider: ctx.provider ?? result.tool,
    ...(exitCode !== undefined ? { exitCode } : {}),
    checkNames: ctx.checkNames ?? defaultCheckNames(kind),
    state,
    outcome,
    provenance: "observed",
    mode,
    availability: "available",
    resultSummary: `${result.tool} ${mode === "executed" ? "executed test" : "static"} capture: ${result.counts.errors} error(s), ${result.counts.warnings} warning(s)`,
    diagnostics: diagnosticPointers(result.diagnostics),
    limits,
  };
}

/**
 * Map a static-wiring producer result. `executed-test` producers stay
 * executed and distinct from static diagnostics; an unavailable producer
 * is an omitted record, never a clean run.
 */
export function verificationRecordFromStaticProducer(
  producer: StaticProducerResult,
  ctx: VerificationAdapterContext = {},
): VerificationRecordInput {
  const base = verificationRecordFromStaticResult(producer.diagnostics, ctx);
  if (producer.status === "unavailable") {
    return {
      ...base,
      state: "omitted",
      outcome: "unknown",
      provenance: "unknown",
      mode: "unknown",
      availability: "unavailable",
      checkNames: [],
      limits: [...new Set([...(base.limits ?? []), ...producer.limits])],
      resultSummary: `producer unavailable: ${producer.provenance}`,
    };
  }
  const mode = producer.mode === "executed-test" ? "executed" : producer.mode === "static" ? "static" : "unknown";
  const kind: VerificationKind = mode === "executed" ? "test" : (base.kind as VerificationKind);
  const hasErrors = producer.diagnostics.diagnostics.some((d) => d.severity === "error");
  let state: string;
  if (producer.status === "unknown") state = "unknown";
  else if (producer.status === "partial") state = "partial";
  else if (ctx.exitCode !== undefined) state = ctx.exitCode === 0 ? "completed" : "failed";
  else state = hasErrors ? "failed" : "completed";
  return {
    ...base,
    kind,
    mode,
    state,
    outcome: hasErrors ? "failed" : ctx.exitCode === 0 ? "passed" : base.outcome,
    checkNames: ctx.checkNames ?? defaultCheckNames(kind),
    provenance: "observed",
    availability: "available",
    limits: [...new Set([...(base.limits ?? []), ...producer.limits])],
    resultSummary: base.resultSummary,
  };
}

function normalizedTestStatus(value: unknown): "passed" | "failed" | "skipped" | "unknown" {
  const text = typeof value === "string" ? value.toLowerCase() : "";
  if (text === "passed" || text === "pass" || text === "ok" || text === "succeeded") return "passed";
  if (text === "failed" || text === "fail" || text === "error") return "failed";
  if (text === "skipped" || text === "skip" || text === "pending") return "skipped";
  return "unknown";
}

/**
 * Aggregate captured test outcomes into one executed test record. Only
 * failures become diagnostic pointers; passes are never fabricated from an
 * empty or all-skipped outcome set.
 */
export function verificationRecordFromTestOutcomes(
  outcomes: readonly TestOutcomeInput[],
  ctx: VerificationAdapterContext = {},
): VerificationRecordInput {
  const statuses = outcomes.map((o) => normalizedTestStatus(o.status));
  const hasFailed = statuses.includes("failed");
  const hasPassed = statuses.includes("passed");
  const hasSkipped = statuses.includes("skipped");
  const allPassed = outcomes.length > 0 && statuses.every((s) => s === "passed");
  let state: string;
  let outcome: string;
  if (outcomes.length === 0) {
    state = "unknown";
    outcome = "unknown";
  } else if (hasFailed) {
    state = "failed";
    outcome = "failed";
  } else if (allPassed) {
    state = "completed";
    outcome = "passed";
  } else if (hasPassed || hasSkipped) {
    state = "partial";
    outcome = "partial";
  } else {
    state = "unknown";
    outcome = "unknown";
  }
  const exitCode = ctx.exitCode ?? (hasFailed ? 1 : allPassed ? 0 : undefined);
  const diagnostics: VerificationDiagnosticPointer[] = [];
  outcomes.forEach((entry, index) => {
    if (statuses[index] !== "failed") return;
    const file = entry.file ?? entry.relativePath ?? entry.path;
    const range = entry.range ?? (typeof entry.startLine === "number" ? { startLine: entry.startLine, endLine: entry.endLine ?? entry.startLine } : undefined);
    diagnostics.push({
      ...(typeof file === "string" && file !== "" ? { file } : {}),
      ...(range !== undefined ? { startLine: range.startLine, endLine: range.endLine } : {}),
      severity: "error",
      code: "test-failed",
      ref: entry.id ?? entry.name ?? `test-${index}`,
    });
  });
  return {
    ...baseFields(ctx),
    kind: "test",
    provider: ctx.provider ?? "test-outcomes",
    ...(exitCode !== undefined ? { exitCode } : {}),
    checkNames: outcomes.length > 0 ? (ctx.checkNames ?? ["test"]) : [],
    state,
    outcome,
    provenance: "observed",
    mode: "executed",
    availability: "available",
    resultSummary: `captured test outcomes: ${outcomes.length} outcome(s), ${statuses.filter((s) => s === "failed").length} failed, ${statuses.filter((s) => s === "passed").length} passed, ${statuses.filter((s) => s === "skipped").length} skipped`,
    diagnostics,
    limits: hasSkipped ? ["test-skipped:captured-outcome-skipped"] : [],
  };
}

/** Structural view of the captured-diagnostics store in `static-wiring.ts`. */
export interface CapturedEvidenceStoreLike {
  readonly diagnostics: () => readonly StaticDiagnostic[];
  readonly testOutcomes: () => readonly TestOutcomeInput[];
}

/**
 * Aggregate a captured-evidence store into separate static and executed
 * records. Empty halves are omitted rather than fabricated.
 */
export function verificationRecordFromCapturedStore(
  store: CapturedEvidenceStoreLike,
  ctx: VerificationAdapterContext = {},
): VerificationRecordInput[] {
  const records: VerificationRecordInput[] = [];
  const diagnostics = store.diagnostics();
  if (diagnostics.length > 0) {
    const firstKind = diagnostics[0]?.kind ?? "unknown";
    const truncated = diagnostics.some((d) => d.truncated === true);
    const synthetic: StaticAnalysisResult = {
      status: truncated ? "partial" : "complete",
      tool: diagnostics[0]?.tool ?? "unknown",
      ...(diagnostics[0]?.toolVersion !== undefined ? { toolVersion: diagnostics[0].toolVersion } : {}),
      kind: firstKind,
      diagnostics,
      parseIssues: [],
      limits: [],
      runHash: diagnostics[0]?.runHash ?? "",
      truncated,
      totalSeen: diagnostics.length,
      counts: {
        total: diagnostics.length,
        errors: diagnostics.filter((d) => d.severity === "error").length,
        warnings: diagnostics.filter((d) => d.severity === "warning").length,
        infos: diagnostics.filter((d) => d.severity === "info").length,
        notes: diagnostics.filter((d) => d.severity === "note").length,
      },
    };
    records.push(
      verificationRecordFromStaticResult(synthetic, {
        ...ctx,
        ...(ctx.runId !== undefined ? { runId: `${ctx.runId}:static` } : {}),
      }),
    );
  }
  const outcomes = store.testOutcomes();
  if (outcomes.length > 0) {
    records.push(
      verificationRecordFromTestOutcomes(outcomes, {
        ...ctx,
        ...(ctx.runId !== undefined ? { runId: `${ctx.runId}:tests` } : {}),
      }),
    );
  }
  return records;
}

/** Plural alias for {@link verificationRecordFromCapturedStore}. */
export const verificationRecordsFromCapturedStore = verificationRecordFromCapturedStore;

/* -------------------------------------------------------------------------- */
/* CIE evidence items                                                         */
/* -------------------------------------------------------------------------- */

/** Structural CIE/Captured evidence item (registry keys + optional labels). */
export interface CieEvidenceItemInput {
  readonly workspace?: string;
  readonly sessionId?: string;
  readonly branchId?: string;
  readonly worktree?: string;
  readonly revision?: string;
  readonly path?: string;
  readonly file?: string;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly range?: { readonly startLine: number; readonly endLine: number };
  readonly contentHash?: string;
  readonly hash?: string;
  readonly kind?: string;
  readonly label?: string;
  readonly freshnessClass?: string;
  readonly sourceTool?: string;
  readonly complete?: boolean;
  readonly observedInTranscript?: boolean;
  readonly symbol?: string;
}

const REGISTRY_FRESHNESS_CLASSES: ReadonlySet<string> = new Set([
  "verified-range",
  "partial-cropped",
  "textual-locator",
  "recall",
  "shell-dynamic",
  "handoff",
  "unknown",
]);

function cieRange(item: CieEvidenceItemInput): { startLine: number; endLine: number } | undefined {
  const start = item.range?.startLine ?? item.startLine;
  const end = item.range?.endLine ?? item.endLine ?? start;
  return start !== undefined && end !== undefined && start >= 1 && end >= start ? { startLine: start, endLine: end } : undefined;
}

/**
 * Map a CIE item to an existing EvidenceRegistry record. Only complete keys
 * (workspace/path/range/hash) are recorded; anything less is refused rather
 * than fabricated.
 */
export function evidenceRecordFromCieItem(item: CieEvidenceItemInput): EvidenceRecordInput | undefined {
  const workspace = item.workspace;
  const path = item.path ?? item.file;
  const range = cieRange(item);
  const hash = item.contentHash ?? item.hash;
  if (
    workspace === undefined || workspace === "" ||
    path === undefined || path === "" ||
    range === undefined ||
    hash === undefined || hash === ""
  ) {
    return undefined;
  }
  const freshnessClass = item.freshnessClass !== undefined && REGISTRY_FRESHNESS_CLASSES.has(item.freshnessClass)
    ? (item.freshnessClass as EvidenceRecordInput["freshnessClass"])
    : "unknown";
  return {
    workspace,
    path,
    startLine: range.startLine,
    endLine: range.endLine,
    contentHash: hash,
    sourceTool: item.sourceTool ?? "cie",
    ...(item.symbol !== undefined ? { symbol: item.symbol } : {}),
    complete: item.complete === true,
    freshnessClass,
    ...(item.sessionId !== undefined ? { sessionId: item.sessionId } : {}),
    ...(item.branchId !== undefined ? { branchId: item.branchId } : {}),
    ...(item.worktree !== undefined ? { worktree: item.worktree } : {}),
    ...(item.revision !== undefined ? { revision: item.revision } : {}),
    observedInTranscript: item.observedInTranscript === true,
  };
}

/** Record a CIE item in the shipped registry; false when keys are incomplete. */
export function recordCieEvidenceInRegistry(registry: EvidenceRegistry, item: CieEvidenceItemInput): boolean {
  const evidence = evidenceRecordFromCieItem(item);
  if (evidence === undefined) return false;
  registry.record(evidence);
  return true;
}

function kindForCieItem(item: CieEvidenceItemInput): VerificationKind {
  switch (item.kind) {
    case "test":
      return "test";
    case "type":
    case "typecheck":
      return "typecheck";
    case "lint":
      return "lint";
    case "build":
      return "build";
    default:
      return "unknown";
  }
}

/**
 * Map a CIE item to Verification Context evidence. A CIE relation is static
 * and inferred: state/outcome stay unknown and it names no check, so it can
 * never prove required verification coverage.
 */
export function verificationRecordFromCieItem(
  item: CieEvidenceItemInput,
  ctx: VerificationAdapterContext = {},
): VerificationRecordInput {
  const path = item.path ?? item.file;
  const range = cieRange(item);
  const hash = item.contentHash ?? item.hash;
  const fileHashes: Record<string, string> = { ...(ctx.codeState?.fileHashes ?? {}) };
  if (path !== undefined && hash !== undefined) fileHashes[path] = hash;
  return {
    ...baseFields(ctx),
    workspace: item.workspace ?? ctx.workspace,
    sessionId: item.sessionId ?? ctx.sessionId,
    branchId: item.branchId ?? ctx.branchId,
    worktree: item.worktree ?? ctx.worktree,
    revision: item.revision ?? ctx.revision,
    kind: kindForCieItem(item),
    provider: ctx.provider ?? item.sourceTool ?? "cie",
    checkNames: [],
    codeState: {
      revision: item.revision ?? ctx.codeState?.revision ?? ctx.revision,
      fingerprint: ctx.codeState?.fingerprint,
      fileHashes,
    },
    scopePaths: path !== undefined ? [path] : (ctx.scopePaths ?? []),
    state: "unknown",
    outcome: "unknown",
    provenance: "inferred",
    mode: "static",
    availability: "unknown",
    resultSummary: item.label !== undefined ? `CIE evidence (${item.label}): not a verification run` : "CIE evidence: not a verification run",
    diagnostics:
      path !== undefined && range !== undefined
        ? [{ file: path, startLine: range.startLine, endLine: range.endLine, ...(hash !== undefined ? { ref: hash } : {}) }]
        : [],
    limits: ["cie-evidence:not-a-verification-run", "cie-evidence:inferred-static-relation"],
  };
}

/* -------------------------------------------------------------------------- */
/* Labels + EvidenceRegistry integration                                      */
/* -------------------------------------------------------------------------- */

/**
 * Honest labels for a record: its execution mode, provenance, and a stale/
 * partial marker when applicable. Static is never labelled executed and
 * inferred is never labelled observed.
 */
export function labelVerificationRecord(
  record: VerificationRecord | VerificationRecordInput,
): readonly VerificationEvidenceLabel[] {
  const normalized = normalizeVerificationRecordInput(record);
  const source = normalized ?? record;
  const labels: VerificationEvidenceLabel[] = [];
  const mode = (source as { readonly mode?: string }).mode;
  if (mode === "static") labels.push("static");
  else if (mode === "executed") labels.push("executed");
  const provenance = (source as { readonly provenance?: string }).provenance;
  if (provenance === "observed") labels.push("observed");
  else if (provenance === "inferred") labels.push("inferred");
  const state = (source as { readonly state?: string }).state;
  if (state === "stale") labels.push("stale");
  else if (state === "partial") labels.push("partial");
  return labels;
}

/**
 * Index a verification record's diagnostic pointers in the shipped
 * EvidenceRegistry as locator/dynamic candidates. Registry semantics are
 * unchanged: `query()` still refuses these classes, so indexing never makes
 * verification evidence reusable as fact. Returns pointers indexed.
 */
export function indexVerificationRecordInEvidenceRegistry(
  registry: EvidenceRegistry,
  record: VerificationRecord | VerificationRecordInput,
  options: {
    readonly workspace?: string;
    readonly currentHashByPath?: Readonly<Record<string, string>>;
    readonly observedInTranscript?: boolean;
  } = {},
): number {
  const normalized = normalizeVerificationRecordInput(record);
  if (normalized === undefined) return 0;
  const workspace = options.workspace ?? normalized.workspace;
  if (workspace === undefined) return 0;
  const freshnessClass: EvidenceRecordInput["freshnessClass"] =
    normalized.mode === "executed" ? "shell-dynamic" : normalized.mode === "static" ? "textual-locator" : "unknown";
  let indexed = 0;
  for (const pointer of normalized.diagnostics) {
    if (pointer.file === undefined || pointer.startLine === undefined || pointer.endLine === undefined) continue;
    const hash =
      options.currentHashByPath?.[pointer.file] ??
      normalized.codeState.fileHashes[pointer.file] ??
      normalized.inputs.fileHashes[pointer.file];
    if (hash === undefined) continue;
    registry.record({
      workspace,
      path: pointer.file,
      startLine: pointer.startLine,
      endLine: pointer.endLine,
      contentHash: hash,
      sourceTool: normalized.provider ?? normalized.kind,
      complete: normalized.state === "completed" && normalized.limits.length === 0,
      freshnessClass,
      ...(normalized.sessionId !== undefined ? { sessionId: normalized.sessionId } : {}),
      ...(normalized.branchId !== undefined ? { branchId: normalized.branchId } : {}),
      ...(normalized.worktree !== undefined ? { worktree: normalized.worktree } : {}),
      ...(normalized.revision !== undefined ? { revision: normalized.revision } : {}),
      observedInTranscript: options.observedInTranscript === true,
    });
    indexed += 1;
  }
  return indexed;
}

/* -------------------------------------------------------------------------- */
/* Combined captured-evidence adaptation                                      */
/* -------------------------------------------------------------------------- */

export interface CapturedVerificationEvidenceInput {
  readonly staticResult?: StaticAnalysisResult;
  readonly producer?: StaticProducerResult;
  readonly testOutcomes?: readonly TestOutcomeInput[];
  readonly cieItems?: readonly CieEvidenceItemInput[];
}

export interface CapturedVerificationAdaptation {
  readonly verificationRecords: readonly VerificationRecordInput[];
  readonly evidenceRecords: readonly EvidenceRecordInput[];
  readonly labels: readonly VerificationEvidenceLabel[];
}

/**
 * Adapt every captured shape supplied into verification records, registry
 * evidence records and honest labels. Inputs are never mutated and the
 * output order is deterministic (static, producer, tests, CIE items).
 */
export function adaptCapturedVerificationEvidence(
  input: CapturedVerificationEvidenceInput,
  ctx: VerificationAdapterContext = {},
): CapturedVerificationAdaptation {
  const verificationRecords: VerificationRecordInput[] = [];
  if (input.staticResult !== undefined) {
    verificationRecords.push(verificationRecordFromStaticResult(input.staticResult, ctx));
  }
  if (input.producer !== undefined) {
    verificationRecords.push(verificationRecordFromStaticProducer(input.producer, ctx));
  }
  if (input.testOutcomes !== undefined) {
    verificationRecords.push(verificationRecordFromTestOutcomes(input.testOutcomes, ctx));
  }
  const evidenceRecords: EvidenceRecordInput[] = [];
  for (const item of input.cieItems ?? []) {
    verificationRecords.push(verificationRecordFromCieItem(item, ctx));
    const evidence = evidenceRecordFromCieItem(item);
    if (evidence !== undefined) evidenceRecords.push(evidence);
  }
  const labels: VerificationEvidenceLabel[] = [];
  for (const record of verificationRecords) {
    for (const label of labelVerificationRecord(record)) {
      if (!labels.includes(label)) labels.push(label);
    }
  }
  return { verificationRecords, evidenceRecords, labels };
}
