/**
 * Context Engine orchestrator (T18, S8/S9).
 *
 * Pure, dependency-injected composition of the committed Context Engine pieces:
 * the T13 Context Plan decides which sources run, in which order, and with what
 * budgets; T17 Engram supplies advisory knowledge; T14 project/git supplies
 * rules and change context; T15 static diagnostics attach to relevant files and
 * claims; T16 verifies claims built from code evidence. Code evidence itself
 * comes from an injected callback/provider (CIE query, an existing structural
 * provider adapted by {@link contextEngineFromProviders}, or a test fake).
 *
 * This module registers no model-facing tools, changes no configuration or
 * defaults, and imports no Pi host, filesystem, network or shell surface: every
 * effect arrives through the injected dependencies, and a missing dependency is
 * reported as a typed unavailable/limit section — never fabricated. Knowledge
 * items are forced advisory (`advisory: true`, `isCodeTruth: false`) and are
 * never presented as code truth. Inputs are never mutated, ordering is
 * deterministic, and one failing source degrades to a named limit while the
 * others proceed.
 */

import type {
  Completeness,
  Evidence,
  EvidenceOutcome,
  ImpactQuery,
  RelationQuery,
  SourceRef,
  SymbolQuery,
} from "../../../contracts/evidence.ts";
import type { StructuralProvider } from "../../../contracts/ports.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import { createEngramKnowledgeProvider } from "./engram.ts";
import type {
  EngramKnowledgeClient,
  EngramKnowledgeItem,
  EngramKnowledgeOutcome,
  EngramKnowledgeProvider,
  EngramScope,
} from "./engram.ts";
import type {
  BlameValue,
  ChangedFile,
  CoChangeValue,
  CommitSummary,
  DiffSummaryValue,
  ProjectContextOutcome,
  ProjectContextProvider,
  ProjectDoc,
} from "./project.ts";
import {
  deriveContextPlan,
  planForRequest,
  planToEvidenceOptions,
  planToExploreBudgets,
  type ContextBudgets,
  type ContextPlan,
  type ContextSource,
  type ContextTaskInput,
  type PlanRequestContext,
  type TaskKind,
} from "./plan.ts";
import {
  dedupeDiagnostics,
  groupByFile,
  type StaticAnalysisResult,
  type StaticDiagnostic,
} from "./static-analysis.ts";
import {
  dedupeClaims,
  verifyClaims,
  type SourceRangeVerifier,
  type StaticDiagnosticInput,
  type TestOutcomeInput,
  type VerificationClaimInput,
  type VerificationModelClient,
  type VerificationReport,
} from "./verification.ts";

/* -------------------------------------------------------------------------- */
/* Injected provider boundaries                                               */
/* -------------------------------------------------------------------------- */

export interface CodeEvidenceRequest {
  readonly query: string;
  readonly term?: string;
  readonly plan: ContextPlan;
  readonly operations: ContextPlan["operations"];
  readonly changedPaths: readonly string[];
  readonly limit: number;
  readonly signal: AbortSignal;
  readonly deadlineMs: number;
  readonly requestContext?: RequestContext;
}

export interface CodeEvidenceResult {
  readonly evidence?: readonly Evidence[];
  readonly claims?: readonly VerificationClaimInput[];
  readonly testOutcomes?: readonly TestOutcomeInput[];
  readonly completeness?: Completeness;
  readonly limits?: readonly string[];
  readonly unresolved?: readonly string[];
  readonly status?: "ok" | "complete" | "partial" | "unknown" | "empty" | "unavailable" | "timeout" | "cancelled";
  readonly detail?: string;
}

export type CodeEvidenceProvider = (request: CodeEvidenceRequest) => Promise<CodeEvidenceResult>;

export interface StaticDiagnosticsRequest {
  readonly query: string;
  readonly plan: ContextPlan;
  readonly signal: AbortSignal;
  readonly files: readonly string[];
  readonly changedPaths: readonly string[];
}

export type StaticDiagnosticsProvider = (
  request: StaticDiagnosticsRequest,
) => Promise<StaticAnalysisResult | readonly StaticDiagnostic[]>;

export interface ContextEngineDependencies {
  readonly codeEvidence?: CodeEvidenceProvider;
  readonly knowledge?: EngramKnowledgeProvider;
  readonly project?: ProjectContextProvider;
  readonly staticDiagnostics?: StaticDiagnosticsProvider | readonly StaticDiagnostic[] | StaticAnalysisResult;
  readonly verifySourceRange?: SourceRangeVerifier;
  /** Optional model verifier; off by default (absent = never called), advisory-only. */
  readonly verifierClient?: VerificationModelClient;
  readonly testOutcomes?: readonly TestOutcomeInput[];
  /** Injected clock for deadline decisions; defaults to the wall clock. */
  readonly now?: () => number;
}

/* -------------------------------------------------------------------------- */
/* Request and bundle shapes                                                  */
/* -------------------------------------------------------------------------- */

export interface BuildContextRequest extends ContextTaskInput {
  readonly role?: string;
  readonly modelProfile?: string;
  readonly request?: PlanRequestContext;
  readonly deadlineMs?: number;
  readonly budgetOverrides?: Partial<ContextBudgets>;
  readonly signal?: AbortSignal;
  /** Request context handed to providers that require one (project, structural). */
  readonly requestContext?: RequestContext;
  /** Symbol term for term-based code providers; defaults to the query text. */
  readonly term?: string;
  readonly knowledgeQuery?: string;
  readonly knowledgeProject?: string;
  readonly knowledgeScope?: EngramScope;
  /** Caller-supplied claims to verify alongside evidence-derived claims. */
  readonly claims?: readonly VerificationClaimInput[];
  /** Per-request pre-collected diagnostics, merged with dependency diagnostics. */
  readonly diagnostics?: readonly StaticDiagnostic[];
  readonly testOutcomes?: readonly TestOutcomeInput[];
  readonly includePatch?: boolean;
  readonly blamePath?: string;
  readonly blameStartLine?: number;
  readonly blameEndLine?: number;
  readonly coChangeTarget?: string;
  /** Per-source timeout override; defaults to the remaining plan deadline. */
  readonly sourceTimeoutMs?: number;
}

export type ContextSectionStatus =
  | "complete"
  | "partial"
  | "unknown"
  | "unavailable"
  | "timeout"
  | "cancelled"
  | "skipped"
  | "empty";

export interface ContextSourceSection {
  readonly source: ContextSource;
  readonly priority: number;
  readonly advisory: boolean;
  readonly status: ContextSectionStatus;
  /** Mode-gated project sections are not required for completeness. */
  readonly required: boolean;
  readonly count: number;
  readonly limits: readonly string[];
  readonly unresolved: readonly string[];
}

export interface ProjectContextBundle {
  readonly rules: readonly ProjectDoc[];
  readonly recentCommits: readonly CommitSummary[];
  readonly changedFiles: readonly ChangedFile[];
  readonly patch?: string;
  readonly coChange?: CoChangeValue;
  readonly blame?: BlameValue;
}

export interface ContextCoverage {
  readonly status: Completeness;
  readonly limits: readonly string[];
  readonly unresolved: readonly string[];
  readonly truncated: boolean;
}

export type ContextStopReason = "complete" | "budget-exhausted" | "cancelled" | "deadline-exceeded";

export interface ContextBudgetUsage {
  readonly maxItems: number;
  readonly maxBytes: number;
  readonly maxModelTokens: number;
  readonly usedItems: number;
  readonly usedBytes: number;
  readonly estimatedTokens: number;
  readonly stopReason: ContextStopReason;
}

export interface ContextBundle {
  readonly plan: ContextPlan;
  readonly sections: readonly ContextSourceSection[];
  readonly codeEvidence: readonly Evidence[];
  readonly knowledge: readonly EngramKnowledgeItem[];
  readonly projectContext: ProjectContextBundle;
  readonly diagnostics: readonly StaticDiagnostic[];
  readonly diagnosticsByFile: Readonly<Record<string, readonly StaticDiagnostic[]>>;
  readonly verification: VerificationReport;
  readonly coverage: ContextCoverage;
  readonly limits: readonly string[];
  readonly unresolved: readonly string[];
  readonly truncated: boolean;
  readonly budget: ContextBudgetUsage;
  readonly stopReason: ContextStopReason;
}

export interface ContextEngine {
  buildContext(request: BuildContextRequest): Promise<ContextBundle>;
  planFor(request: BuildContextRequest): ContextPlan;
}

/* -------------------------------------------------------------------------- */
/* Small pure helpers                                                         */
/* -------------------------------------------------------------------------- */

const encoder = new TextEncoder();
function byteLen(value: unknown): number {
  try {
    return encoder.encode(JSON.stringify(value) ?? "").length;
  } catch {
    return 0;
  }
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function byString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

class SourceTimeoutError extends Error {
  constructor() {
    super("source-timeout");
    this.name = "TimeoutError";
  }
}

type classifiedFailure = "timeout" | "cancelled" | "unavailable";

function classifyError(err: unknown): classifiedFailure {
  if (err instanceof SourceTimeoutError) return "timeout";
  const name = err instanceof Error ? err.name : "";
  const message = err instanceof Error ? err.message : String(err ?? "");
  const kind = (err as { readonly kind?: unknown } | null)?.kind;
  if (kind === "timeout" || /timeout|timed?\s*out/i.test(message) || name === "TimeoutError") return "timeout";
  if (kind === "cancelled" || name === "AbortError" || /abort|cancel/i.test(message)) return "cancelled";
  return "unavailable";
}

/** Detail text for a failure outcome whose variants do not all carry one. */
function failureDetail(outcome: { readonly status: string; readonly detail?: string; readonly deadlineMs?: number }): string {
  if (outcome.detail !== undefined) return outcome.detail;
  if (outcome.deadlineMs !== undefined) return `deadlineMs:${outcome.deadlineMs}`;
  return outcome.status;
}

function failureLimit(source: string, err: unknown): string {
  const name = err instanceof Error && err.name ? err.name : "Error";
  const kind = (err as { readonly kind?: unknown } | null)?.kind;
  const suffix = typeof kind === "string" && /^[a-z-]+$/.test(kind) ? `:${kind}` : "";
  return `${source}:provider-error:${name}${suffix}`;
}

/** Run a source factory with a linked signal and a hard per-source timeout. */
async function withSourceTimeout<T>(
  factory: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  external?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const onExternalAbort = (): void => controller.abort();
  if (external?.aborted) controller.abort();
  else external?.addEventListener("abort", onExternalAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = factory(controller.signal);
    // A timed-out factory may reject later; never surface that as unhandled.
    work.catch(() => undefined);
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new SourceTimeoutError());
      }, Math.max(1, Math.floor(timeoutMs)));
    });
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    external?.removeEventListener("abort", onExternalAbort);
  }
}

function evidenceFile(e: Evidence): string {
  return e.refs[0]?.relativePath ?? "";
}
function evidenceLine(e: Evidence): number {
  return e.refs[0]?.startLine ?? 0;
}
function compareEvidence(a: Evidence, b: Evidence): number {
  return (
    byString(evidenceFile(a), evidenceFile(b)) ||
    evidenceLine(a) - evidenceLine(b) ||
    byString(a.id, b.id)
  );
}

function derivationInput(request: BuildContextRequest): Parameters<typeof deriveContextPlan>[0] {
  return {
    query: request.query,
    prompt: request.prompt,
    kind: request.kind,
    changedPaths: request.changedPaths,
    testHints: request.testHints,
    hasDiff: request.hasDiff,
    hasFailingTests: request.hasFailingTests,
    errorExcerpt: request.errorExcerpt,
    role: request.role,
    modelProfile: request.modelProfile,
    budgetOverrides: request.budgetOverrides,
    deadlineMs: request.deadlineMs,
  };
}

function derivePlan(request: BuildContextRequest): ContextPlan {
  if (request.request !== undefined) {
    return planForRequest(request.request, derivationInput(request));
  }
  return deriveContextPlan(derivationInput(request));
}

/* -------------------------------------------------------------------------- */
/* Claim mapping (code evidence -> verification claims)                       */
/* -------------------------------------------------------------------------- */

function claimFromEvidence(e: Evidence): VerificationClaimInput {
  const ref = e.refs[0];
  const file = ref?.relativePath;
  const range =
    ref !== undefined ? { startLine: ref.startLine, endLine: ref.endLine } : undefined;
  const originLabel =
    e.confidence === "verified" ? "verified-origin" : e.confidence === "inferred" ? "verified-syntax" : "textual-candidate";
  const base: VerificationClaimInput = {
    id: `code:${e.id}`,
    file,
    range,
    expectedHash: ref?.contentHash,
    originLabel,
  };
  switch (e.kind) {
    case "symbol":
      return {
        ...base,
        kind: "definition",
        target: e.name,
        symbol: e.name,
        statement: `${e.name} (${e.symbolKind}) is defined${file ? ` in ${file}` : ""}`,
        evidenceText: e.signature,
      };
    case "relation":
      return {
        ...base,
        kind: e.relation === "calls" ? "caller" : "text",
        target: e.to,
        statement: `${e.from} ${e.relation} ${e.to}`,
      };
    case "source":
      return { ...base, kind: "text", target: ref?.symbol, statement: `source excerpt${file ? ` from ${file}` : ""}`, evidenceText: e.text };
    case "text-match":
      return { ...base, kind: "text", target: ref?.symbol, statement: `text match in ${file ?? ""}`, evidenceText: e.preview };
    case "document-section":
      return { ...base, kind: "text", statement: "document section", evidenceText: e.text };
    case "configuration":
      return { ...base, kind: "text", statement: "configuration entry", evidenceText: e.text };
  }
}

/* -------------------------------------------------------------------------- */
/* Core build                                                                 */
/* -------------------------------------------------------------------------- */

async function buildWithDeps(deps: ContextEngineDependencies, request: BuildContextRequest): Promise<ContextBundle> {
  const plan = derivePlan(request);
  const budgets = plan.budgets;
  const now = deps.now ?? ((): number => Date.now());
  const startedAt = now();
  const deadlineAt = startedAt + budgets.deadlineMs;
  const signal = request.signal;
  const query = request.query ?? request.prompt ?? "";
  const changedPaths = [...(request.changedPaths ?? [])];

  const sections: ContextSourceSection[] = [];
  let codeEvidence: Evidence[] = [];
  let providerClaims: VerificationClaimInput[] = [];
  let codeTestOutcomes: TestOutcomeInput[] = [];
  let knowledge: EngramKnowledgeItem[] = [];
  const rules: ProjectDoc[] = [];
  const recentCommits: CommitSummary[] = [];
  const changedFiles: ChangedFile[] = [];
  let patch: string | undefined;
  let coChange: CoChangeValue | undefined;
  let blame: BlameValue | undefined;
  let staticKept: StaticDiagnostic[] = [];
  let staticTruncated = false;
  const isAborted = (): boolean => signal?.aborted === true;

  let usedItems = 0;
  let usedBytes = 0;
  let truncated = false;
  let stopReason: ContextStopReason | null = null;

  const remainingMs = (): number => Math.max(1, deadlineAt - now());
  const perSourceMs = (): number => {
    const requested = request.sourceTimeoutMs ?? budgets.deadlineMs;
    const base = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : budgets.deadlineMs;
    return Math.max(1, Math.min(base, remainingMs()));
  };

  /** Take items within the remaining item/byte budget; records truncation limits on `bucket`. */
  const take = <T,>(items: readonly T[], bucket: string[]): T[] => {
    const kept: T[] = [];
    for (const item of items) {
      if (usedItems >= budgets.maxItems) {
        truncated = true;
        bucket.push(`${bucketSource(bucket)}:maxItems:${budgets.maxItems}`);
        break;
      }
      // +2 per item covers array separators in the final retained accounting,
      // so the reported usedBytes can never exceed the enforced budget.
      const est = byteLen(item) + 2;
      if (usedBytes + est > budgets.maxBytes) {
        truncated = true;
        bucket.push(`${bucketSource(bucket)}:maxBytes:${budgets.maxBytes}`);
        break;
      }
      kept.push(item);
      usedItems += 1;
      usedBytes += est;
    }
    if (kept.length < items.length && !bucket.some((l) => l.includes("maxItems:") || l.includes("maxBytes:"))) {
      truncated = true;
    }
    return kept;
  };
  // `take` labels limits with the section currently being collected; tracked here.
  let currentSource: ContextSource = "code-graph";
  function bucketSource(_bucket: string[]): string {
    return currentSource;
  }

  const preStop = (): ContextStopReason | null => {
    if (signal?.aborted) return "cancelled";
    if (now() >= deadlineAt) return "deadline-exceeded";
    if (usedItems >= budgets.maxItems || usedBytes >= budgets.maxBytes) return "budget-exhausted";
    return null;
  };

  const pushSection = (
    sourcePlan: ContextPlan["sources"][number],
    status: ContextSectionStatus,
    required: boolean,
    count: number,
    limits: readonly string[],
    unresolved: readonly string[],
  ): void => {
    sections.push({
      source: sourcePlan.source,
      priority: sourcePlan.priority,
      advisory: sourcePlan.advisory,
      status,
      required,
      count,
      limits: unique(limits),
      unresolved: unique(unresolved),
    });
  };

  const projectRulesRequired = (): boolean =>
    plan.projectContextMode === "rules-only" || plan.projectContextMode === "rules-and-history";
  const gitRequired = (): boolean =>
    plan.projectContextMode === "changed-only" ||
    plan.projectContextMode === "rules-and-history" ||
    plan.projectContextMode === "changed-and-history";

  const outcomeStatus = (status: string): ContextSectionStatus => {
    switch (status) {
      case "ok":
        return "complete";
      case "no-matches":
        return "empty";
      case "partial":
      case "truncated":
      case "stale":
        return "partial";
      case "timeout":
        return "timeout";
      case "cancelled":
        return "cancelled";
      default:
        return "unavailable";
    }
  };
  const worstOf = (a: ContextSectionStatus, b: ContextSectionStatus): ContextSectionStatus => {
    const rank: Record<ContextSectionStatus, number> = {
      complete: 0,
      empty: 1,
      skipped: 2,
      partial: 3,
      unknown: 4,
      unavailable: 5,
      timeout: 6,
      cancelled: 7,
    };
    return rank[b] > rank[a] ? b : a;
  };

  for (const sourcePlan of plan.sources) {
    const source = sourcePlan.source;
    currentSource = source;

    if (stopReason !== null) {
      const required = source === "project-rules-docs" ? projectRulesRequired() : source === "git-project-context" ? gitRequired() : true;
      pushSection(
        sourcePlan,
        stopReason === "cancelled" ? "cancelled" : "skipped",
        required,
        0,
        [`${source}:${stopReason}`],
        [],
      );
      continue;
    }
    const stop = preStop();
    if (stop !== null) {
      stopReason = stop;
      const required = source === "project-rules-docs" ? projectRulesRequired() : source === "git-project-context" ? gitRequired() : true;
      pushSection(sourcePlan, stop === "cancelled" ? "cancelled" : "skipped", required, 0, [`${source}:${stop}`], []);
      continue;
    }

    if (source === "code-graph") {
      if (deps.codeEvidence === undefined) {
        pushSection(sourcePlan, "unavailable", true, 0, ["code-graph:provider-unavailable"], ["code-graph:provider-unavailable"]);
        continue;
      }
      const limits: string[] = [];
      try {
        const result = await withSourceTimeout(
          (srcSignal) =>
            deps.codeEvidence!({
              query,
              term: request.term,
              plan,
              operations: plan.operations,
              changedPaths,
              limit: Math.max(1, budgets.maxItems - usedItems),
              signal: srcSignal,
              deadlineMs: remainingMs(),
              requestContext: request.requestContext,
            }),
          perSourceMs(),
          signal,
        );
        if (result === null || typeof result !== "object") throw new Error("malformed code evidence result");
        if (result.status === "timeout" || result.status === "cancelled" || result.status === "unavailable") {
          const status: ContextSectionStatus = result.status;
          pushSection(sourcePlan, status, true, 0, [...(result.limits ?? []), `code-graph:${result.detail ?? status}`], result.unresolved ?? []);
          continue;
        }
        const sorted = [...(result.evidence ?? [])].sort(compareEvidence);
        const kept = take(sorted, limits);
        codeEvidence = kept;
        providerClaims = [...(result.claims ?? [])];
        codeTestOutcomes = [...(result.testOutcomes ?? [])];
        const completeness: Completeness =
          result.completeness ??
          (result.status === "partial" ? "partial" : result.status === "unknown" ? "unknown" : "complete-within-scope");
        const truncatedHere = kept.length < sorted.length;
        const status: ContextSectionStatus =
          completeness === "complete-within-scope" ? (truncatedHere ? "partial" : "complete") : completeness === "partial" ? "partial" : truncatedHere ? "partial" : "unknown";
        pushSection(sourcePlan, status, true, kept.length, [...(result.limits ?? []), ...limits], result.unresolved ?? []);
      } catch (err) {
        const failure = classifyError(err);
        pushSection(sourcePlan, failure === "unavailable" ? "unavailable" : failure, true, 0, [failureLimit("code-graph", err)], []);
      }
      continue;
    }

    if (source === "knowledge-engram") {
      if (deps.knowledge === undefined) {
        pushSection(sourcePlan, "unavailable", true, 0, ["knowledge-engram:provider-unavailable"], ["knowledge-engram:provider-unavailable"]);
        continue;
      }
      const knowledgeQuery = (request.knowledgeQuery ?? query).trim();
      if (knowledgeQuery.length === 0) {
        pushSection(sourcePlan, "unavailable", true, 0, ["knowledge-engram:empty-query"], ["knowledge-engram:empty-query"]);
        continue;
      }
      try {
        const outcome: EngramKnowledgeOutcome = await withSourceTimeout(
          (srcSignal) =>
            deps.knowledge!.searchKnowledge(knowledgeQuery, {
              project: request.knowledgeProject,
              scope: request.knowledgeScope,
              limit: budgets.knowledgeCandidates,
              signal: srcSignal,
              timeoutMs: perSourceMs(),
            }),
          perSourceMs(),
          signal,
        );
        // Informational cap declarations from the provider are not incompleteness.
        const informative = (l: string): boolean => /^max\w+=\d+$/.test(l);
        const limits = (outcome.limits ?? []).filter((l) => !informative(l));
        const unresolved = [...(outcome.unresolved ?? [])];
        if (outcome.status === "available" || outcome.status === "partial" || outcome.status === "empty") {
          const bucket: string[] = [];
          const sortedItems = [...outcome.items].sort((a, b) => byString(a.id, b.id));
          const slotted = sortedItems.slice(0, Math.max(1, budgets.knowledgeSlots));
          if (sortedItems.length > slotted.length) unresolved.push(`knowledge-engram:knowledgeSlots:${budgets.knowledgeSlots}`);
          // Force the advisory contract on copies, whatever the provider claimed.
          const copies = slotted.map((item) => ({ ...item, advisory: true as const, isCodeTruth: false as const }));
          const kept = take(copies, bucket);
          knowledge = kept;
          const status: ContextSectionStatus =
            outcome.status === "empty" ? "empty" : outcome.status === "partial" || unresolved.length > 0 || kept.length < copies.length ? "partial" : "complete";
          pushSection(sourcePlan, status, true, kept.length, [...limits, ...bucket], unresolved);
        } else if (outcome.status === "timeout" || outcome.status === "cancelled") {
          pushSection(sourcePlan, outcome.status, true, 0, [...limits, `knowledge-engram:${outcome.detail}`], unresolved);
        } else {
          pushSection(sourcePlan, "unavailable", true, 0, [...limits, `knowledge-engram:${outcome.detail}`], unresolved);
        }
      } catch (err) {
        const failure = classifyError(err);
        pushSection(sourcePlan, failure === "unavailable" ? "unavailable" : failure, true, 0, [failureLimit("knowledge-engram", err)], []);
      }
      continue;
    }

    if (source === "project-rules-docs") {
      if (!projectRulesRequired()) {
        pushSection(sourcePlan, "skipped", false, 0, [`project-rules-docs:mode:${plan.projectContextMode}`], []);
        continue;
      }
      if (deps.project === undefined) {
        pushSection(sourcePlan, "unavailable", true, 0, ["project-rules-docs:provider-unavailable"], ["project-rules-docs:provider-unavailable"]);
        continue;
      }
      if (request.requestContext === undefined) {
        pushSection(sourcePlan, "unavailable", true, 0, ["project-rules-docs:request-context-missing"], ["project-rules-docs:request-context-missing"]);
        continue;
      }
      const limits: string[] = [];
      try {
        const outcome = await withSourceTimeout(
          () =>
            deps.project!.discoverProjectRules(request.requestContext!, {
              maxFiles: Math.max(1, Math.min(20, budgets.maxItems - usedItems)),
            }),
          perSourceMs(),
          signal,
        );
        if (outcome.status === "ok" || outcome.status === "partial" || outcome.status === "truncated" || outcome.status === "no-matches") {
          const sorted = [...outcome.value.items].sort((a, b) => byString(a.relativePath, b.relativePath));
          const kept = take(sorted, limits);
          rules.push(...kept);
          const extraLimits = "limits" in outcome ? outcome.limits : [];
          const status: ContextSectionStatus =
            outcome.status === "no-matches" ? "empty" : outcome.status === "ok" && kept.length === sorted.length ? "complete" : "partial";
          pushSection(sourcePlan, status, true, kept.length, [...extraLimits, ...limits], outcome.value.unresolved);
        } else {
          const status = outcomeStatus(outcome.status);
          pushSection(sourcePlan, status, true, 0, [`project-rules-docs:${outcome.status}:${failureDetail(outcome)}`], []);
        }
      } catch (err) {
        const failure = classifyError(err);
        pushSection(sourcePlan, failure === "unavailable" ? "unavailable" : failure, true, 0, [failureLimit("project-rules-docs", err)], []);
      }
      continue;
    }

    if (source === "git-project-context") {
      if (!gitRequired()) {
        pushSection(sourcePlan, "skipped", false, 0, [`git-project-context:mode:${plan.projectContextMode}`], []);
        continue;
      }
      if (deps.project === undefined) {
        pushSection(sourcePlan, "unavailable", true, 0, ["git-project-context:provider-unavailable"], ["git-project-context:provider-unavailable"]);
        continue;
      }
      if (request.requestContext === undefined) {
        pushSection(sourcePlan, "unavailable", true, 0, ["git-project-context:request-context-missing"], ["git-project-context:request-context-missing"]);
        continue;
      }
      const ctx = request.requestContext;
      const provider = deps.project;
      const limits: string[] = [];
      const unresolved: string[] = [];
      let status: ContextSectionStatus = "complete";
      let count = 0;
      const includeChanged = plan.projectContextMode === "changed-only" || plan.projectContextMode === "changed-and-history";
      const includeHistory = plan.projectContextMode === "rules-and-history" || plan.projectContextMode === "changed-and-history";
      const runSub = async <T,>(fn: (srcSignal: AbortSignal) => Promise<ProjectContextOutcome<T>>): Promise<ProjectContextOutcome<T> | undefined> => {
        try {
          return await withSourceTimeout(fn, perSourceMs(), signal);
        } catch (err) {
          const failure = classifyError(err);
          status = worstOf(status, failure === "unavailable" ? "unavailable" : failure);
          limits.push(failureLimit("git-project-context", err));
          return undefined;
        }
      };
      const applyOutcome = (outcome: ProjectContextOutcome<unknown> | undefined, apply: (value: never) => void): void => {
        if (outcome === undefined) return;
        if (outcome.status === "ok" || outcome.status === "partial" || outcome.status === "truncated" || outcome.status === "no-matches") {
          apply(outcome.value as never);
          status = worstOf(status, outcome.status === "no-matches" ? "empty" : outcome.status === "ok" ? "complete" : "partial");
          if ("limits" in outcome) limits.push(...outcome.limits);
        } else {
          status = worstOf(status, outcomeStatus(outcome.status));
          limits.push(`git-project-context:${outcome.status}:${failureDetail(outcome)}`);
        }
      };

      if (includeChanged) {
        const outcome = await runSub<DiffSummaryValue>((srcSignal) =>
          provider.diffSummary(ctx, { paths: changedPaths, includePatch: request.includePatch ?? false, signal: srcSignal }),
        );
        applyOutcome(outcome, (value: DiffSummaryValue) => {
          const sorted = [...value.files].sort((a, b) => byString(a.path, b.path));
          const kept = take(sorted, limits);
          changedFiles.push(...kept);
          count += kept.length;
          if (value.patch !== undefined) {
            const room = Math.max(0, budgets.maxBytes - usedBytes);
            if (Buffer.byteLength(value.patch, "utf8") <= room) {
              patch = value.patch;
              usedBytes += Buffer.byteLength(value.patch, "utf8");
            } else {
              truncated = true;
              limits.push(`git-project-context:maxBytes:${budgets.maxBytes}`);
              patch = value.patch.slice(0, Math.max(0, room));
              usedBytes += Buffer.byteLength(patch, "utf8");
            }
          }
        });
      }
      if ((includeHistory || includeChanged) && !isAborted() && now() < deadlineAt) {
        if (includeHistory) {
          const outcome = await runSub<{ commits: readonly CommitSummary[] }>((srcSignal) =>
            provider.recentCommits(ctx, { paths: changedPaths, maxCommits: Math.max(1, Math.min(20, budgets.maxItems - usedItems)), signal: srcSignal }),
          );
          applyOutcome(outcome, (value: { commits: readonly CommitSummary[] }) => {
            const kept = take(value.commits, limits);
            recentCommits.push(...kept);
            count += kept.length;
          });
          const target = request.coChangeTarget ?? changedPaths[0];
          if (target !== undefined && !isAborted() && now() < deadlineAt && usedItems < budgets.maxItems) {
            const co = await runSub<CoChangeValue>((srcSignal) => provider.coChange(ctx, { targetPath: target, signal: srcSignal }));
            applyOutcome(co, (value: CoChangeValue) => {
              const partners = [...value.partners].sort((a, b) => byString(a.path, b.path) || b.count - a.count);
              const kept = take(partners, limits);
              coChange = { ...value, partners: kept };
              count += kept.length;
            });
          }
        }
        if (request.blamePath !== undefined && !isAborted() && now() < deadlineAt && usedItems < budgets.maxItems) {
          const path = request.blamePath;
          const bl = await runSub<BlameValue>((srcSignal) =>
            provider.blame(ctx, { path, startLine: request.blameStartLine, endLine: request.blameEndLine, signal: srcSignal }),
          );
          applyOutcome(bl, (value: BlameValue) => {
            const kept = take(value.lines, limits);
            blame = { ...value, lines: kept };
            count += kept.length;
          });
        }
      }
      // A history+changed mode with no subcalls performed is still complete-empty.
      pushSection(sourcePlan, status, true, count, limits, unresolved);
      continue;
    }

    if (source === "static-analysis") {
      const hasDeps = deps.staticDiagnostics !== undefined;
      const hasRequest = request.diagnostics !== undefined && request.diagnostics.length > 0;
      if (!hasDeps && !hasRequest) {
        pushSection(sourcePlan, "unavailable", true, 0, ["static-analysis:provider-unavailable"], ["static-analysis:provider-unavailable"]);
        continue;
      }
      const limits: string[] = [];
      try {
        const collected: StaticDiagnostic[] = [];
        const providerStatusRef: { readonly value: "complete" | "partial" | "unknown" } = { value: "complete" };
        const consume = (value: StaticAnalysisResult | readonly StaticDiagnostic[]): void => {
          if (!("diagnostics" in value)) {
            collected.push(...value);
          } else {
            collected.push(...value.diagnostics);
            (providerStatusRef as { value: "complete" | "partial" | "unknown" }).value = value.status;
            limits.push(...value.limits);
            if (value.truncated) staticTruncated = true;
            if (value.parseIssues.length > 0) limits.push(`static-analysis:parse-issues:${value.parseIssues.length}`);
          }
        };
        if (hasDeps) {
          const provided = deps.staticDiagnostics!;
          if (typeof provided === "function") {
            const files = unique([...codeEvidence.map(evidenceFile).filter((f) => f.length > 0), ...changedPaths]);
            const produced = await withSourceTimeout(
              (srcSignal) => (provided as StaticDiagnosticsProvider)({ query, plan, signal: srcSignal, files, changedPaths }),
              perSourceMs(),
              signal,
            );
            consume(produced);
          } else if (Array.isArray(provided)) {
            consume(provided);
          } else {
            consume(provided);
          }
        }
        if (request.diagnostics !== undefined) consume(request.diagnostics);
        const deduped = dedupeDiagnostics(collected, {
          workspaceRoot: request.requestContext?.workspace.root,
        });
        const kept = take(deduped, limits);
        staticKept = [...kept];
        const providerStatus = providerStatusRef.value;
        const status: ContextSectionStatus =
          providerStatus === "unknown" ? "unknown" : providerStatus === "partial" || staticTruncated || kept.length < deduped.length ? "partial" : "complete";
        pushSection(sourcePlan, status, true, kept.length, limits, []);
      } catch (err) {
        const failure = classifyError(err);
        pushSection(sourcePlan, failure === "unavailable" ? "unavailable" : failure, true, 0, [failureLimit("static-analysis", err)], []);
      }
      continue;
    }

    // tests source: satisfied by explicitly supplied test outcomes (dependency,
    // per-request, or carried on the code-evidence result).
    const allTestOutcomes = [...(deps.testOutcomes ?? []), ...(request.testOutcomes ?? []), ...codeTestOutcomes];
    const suppliedExplicitly = deps.testOutcomes !== undefined || request.testOutcomes !== undefined;
    if (suppliedExplicitly || allTestOutcomes.length > 0) {
      pushSection(sourcePlan, "complete", true, allTestOutcomes.length, [], []);
    } else {
      pushSection(sourcePlan, "unavailable", true, 0, ["tests:provider-unavailable"], ["tests:provider-unavailable"]);
    }
  }

  /* Attach diagnostics to relevant files now that code evidence is known. */
  const relevantFiles = new Set<string>([...codeEvidence.map(evidenceFile).filter((f) => f.length > 0), ...changedPaths]);
  let diagnostics: StaticDiagnostic[] = staticKept;
  if (relevantFiles.size > 0) {
    diagnostics = staticKept.filter((d) => d.file === undefined || relevantFiles.has(d.file));
    const excluded = staticKept.length - diagnostics.length;
    if (excluded > 0) {
      const idx = sections.findIndex((s) => s.source === "static-analysis");
      if (idx >= 0) {
        const s = sections[idx]!;
        sections[idx] = { ...s, count: diagnostics.length, limits: unique([...s.limits, `static-analysis:excluded-unrelated:${excluded}`]) };
      }
    }
  }
  const byFile = groupByFile(diagnostics);
  const diagnosticsByFile: Record<string, readonly StaticDiagnostic[]> = {};
  for (const key of [...byFile.keys()].sort()) diagnosticsByFile[key] = byFile.get(key) ?? [];

  /* Verification over retained claims. */
  const allTestOutcomes = [...(deps.testOutcomes ?? []), ...(request.testOutcomes ?? []), ...codeTestOutcomes];
  const knowledgeAssertions = knowledge.map((item) => ({
    id: item.id,
    claimId: `knowledge:${item.id}`,
    statement: item.content,
  }));
  const claims = dedupeClaims([
    ...codeEvidence.map(claimFromEvidence),
    ...providerClaims,
    ...(request.claims ?? []),
    ...knowledge.map((item) => ({
      id: `knowledge:${item.id}`,
      kind: "knowledge",
      target: item.title ?? item.id,
      statement: item.content,
      advisory: true,
      source: "engram",
    })),
  ]);

  let verification: VerificationReport;
  const verifySkipped = signal?.aborted === true ? "cancelled" : now() >= deadlineAt && (stopReason === "deadline-exceeded" || stopReason === "cancelled") ? "deadline-exceeded" : null;
  if (verifySkipped !== null) {
    verification = {
      results: [],
      summary: {
        total: 0,
        supported: 0,
        contradicted: 0,
        partial: 0,
        unresolved: 0,
        advisory: 0,
        conflicted: 0,
        invalid: 0,
        byKind: {},
        byStatus: { supported: 0, contradicted: 0, partial: 0, unresolved: 0 },
      },
      limits: [`verification:${verifySkipped}`],
      unresolved: [],
    };
  } else {
    verification = await verifyClaims(claims, {
      verifySourceRange: deps.verifySourceRange,
      verifierClient: deps.verifierClient,
      diagnostics: diagnostics.map((d) => ({
        file: d.file,
        range: d.range !== undefined ? { startLine: d.range.startLine, endLine: d.range.endLine } : undefined,
        severity: d.severity,
        code: d.code,
        message: d.message,
        source: d.source,
      })),
      testOutcomes: allTestOutcomes,
      knowledgeAssertions,
      signal,
    });
  }

  /* Final budget accounting over retained collections (deterministic). */
  const partnersCount = coChange?.partners.length ?? 0;
  const blameCount = blame?.lines.length ?? 0;
  const finalUsedItems =
    codeEvidence.length + knowledge.length + rules.length + recentCommits.length + changedFiles.length + partnersCount + blameCount + diagnostics.length;
  let finalUsedBytes =
    byteLen(codeEvidence) + byteLen(knowledge) + byteLen(rules) + byteLen(recentCommits) + byteLen(changedFiles) + byteLen(diagnostics);
  if (coChange !== undefined) finalUsedBytes += byteLen(coChange.partners);
  if (blame !== undefined) finalUsedBytes += byteLen(blame.lines);
  if (patch !== undefined) finalUsedBytes += Buffer.byteLength(patch, "utf8");
  // The took-by-budget counter may have reserved bytes for diagnostics later
  // filtered out; the retained total above is the honest final figure and is
  // never larger than the enforced budget for items kept through `take`.
  if (finalUsedBytes > budgets.maxBytes) {
    truncated = true;
  }
  const finalStopReason: ContextStopReason = stopReason ?? (truncated ? "budget-exhausted" : "complete");

  const limits = unique([
    ...sections.flatMap((s) => s.limits),
    ...verification.limits.filter((l) => !l.startsWith("verification:")),
    ...(verifySkipped !== null ? [`verification:${verifySkipped}`] : []),
  ]);
  const unresolved = unique([...sections.flatMap((s) => s.unresolved), ...verification.unresolved]);

  const anyItems = finalUsedItems > 0;
  const requiredSections = sections.filter((s) => s.required);
  const satisfied = (s: ContextSourceSection): boolean => s.status === "complete" || s.status === "empty";
  const hasUnavailable = requiredSections.some((s) => ["unavailable", "timeout", "cancelled", "unknown"].includes(s.status));
  const hasPartial = requiredSections.some((s) => s.status === "partial" || (s.status === "skipped" && s.limits.some((l) => l.includes("budget-exhausted"))));
  const verificationBad = verifySkipped !== null || verification.results.some((r) => r.status !== "supported");

  let coverageStatus: Completeness;
  if (finalStopReason === "cancelled" || finalStopReason === "deadline-exceeded") {
    coverageStatus = anyItems || requiredSections.some(satisfied) ? "partial" : "unknown";
  } else if (hasUnavailable) {
    coverageStatus = anyItems || requiredSections.some(satisfied) ? "partial" : "unknown";
  } else if (hasPartial || truncated || verificationBad) {
    coverageStatus = "partial";
  } else if (requiredSections.length > 0 && requiredSections.every(satisfied)) {
    coverageStatus = "complete-within-scope";
  } else {
    coverageStatus = anyItems ? "partial" : "unknown";
  }
  if (coverageStatus === "complete-within-scope") {
    // No hidden completeness: unresolved/limits anywhere forbid the claim.
    if (unresolved.length > 0 || limits.some((l) => !l.startsWith("verification:"))) coverageStatus = "partial";
    else if (verification.limits.length > 0) coverageStatus = "partial";
  }

  const bundle: ContextBundle = {
    plan,
    sections: sections.map((s) => Object.freeze({ ...s, limits: Object.freeze([...s.limits]), unresolved: Object.freeze([...s.unresolved]) })),
    codeEvidence: Object.freeze([...codeEvidence]),
    knowledge: Object.freeze([...knowledge]),
    projectContext: {
      rules: Object.freeze([...rules]),
      recentCommits: Object.freeze([...recentCommits]),
      changedFiles: Object.freeze([...changedFiles]),
      ...(patch !== undefined ? { patch } : {}),
      ...(coChange !== undefined ? { coChange } : {}),
      ...(blame !== undefined ? { blame } : {}),
    },
    diagnostics: Object.freeze([...diagnostics]),
    diagnosticsByFile: Object.freeze(diagnosticsByFile),
    verification,
    coverage: {
      status: coverageStatus,
      limits: Object.freeze(unique([...limits])),
      unresolved: Object.freeze(unique([...unresolved])),
      truncated,
    },
    limits: Object.freeze(unique([...limits])),
    unresolved: Object.freeze(unique([...unresolved])),
    truncated,
    budget: {
      maxItems: budgets.maxItems,
      maxBytes: budgets.maxBytes,
      maxModelTokens: budgets.maxModelTokens,
      usedItems: finalUsedItems,
      usedBytes: finalUsedBytes,
      estimatedTokens: Math.ceil(finalUsedBytes / 4),
      stopReason: finalStopReason,
    },
    stopReason: finalStopReason,
  };
  return Object.freeze(bundle);
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

export function createContextEngine(deps: ContextEngineDependencies = {}): ContextEngine {
  return {
    buildContext: (request: BuildContextRequest) => buildWithDeps(deps, request),
    planFor: (request: BuildContextRequest) => derivePlan(request),
  };
}

/** Build a context bundle with an explicit dependency set. */
export async function buildContext(request: BuildContextRequest, deps: ContextEngineDependencies = {}): Promise<ContextBundle> {
  return buildWithDeps(deps, request);
}

/* -------------------------------------------------------------------------- */
/* Integration helpers (existing retrieval/explore surfaces, unedited)        */
/* -------------------------------------------------------------------------- */

/** Map a plan onto the shipped explore budgets and evidence options. */
export function exploreOptionsFromContextPlan(plan: ContextPlan): {
  readonly budgets: ReturnType<typeof planToExploreBudgets>;
  readonly evidence: ReturnType<typeof planToEvidenceOptions>;
} {
  return Object.freeze({
    budgets: planToExploreBudgets(plan),
    evidence: planToEvidenceOptions(plan),
  });
}

/** Alias matching the retrieval vocabulary. */
export const retrievalOptionsFromContextPlan = exploreOptionsFromContextPlan;

export interface ContextEngineProviders {
  readonly structural?: StructuralProvider;
  readonly knowledge?: EngramKnowledgeProvider;
  /** Raw Engram client wrapped through the T17 adapter when `knowledge` is absent. */
  readonly knowledgeClient?: EngramKnowledgeClient | null;
  readonly project?: ProjectContextProvider;
  readonly staticDiagnostics?: ContextEngineDependencies["staticDiagnostics"];
  readonly verifySourceRange?: SourceRangeVerifier;
  readonly verifierClient?: VerificationModelClient;
  readonly testOutcomes?: readonly TestOutcomeInput[];
  readonly now?: () => number;
  readonly defaultRequestContext?: RequestContext;
}

/**
 * Convenience composition over the existing provider ports. A structural
 * provider is adapted through its term search (`EvidenceOutcome` is mapped to
 * code evidence, non-valued outcomes become typed unavailable sections); an
 * Engram client is wrapped by the T17 adapter. No production tool is edited
 * and no model-facing surface is added.
 */
export function contextEngineFromProviders(providers: ContextEngineProviders = {}): ContextEngine {
  const codeEvidence: CodeEvidenceProvider | undefined =
    providers.structural === undefined
      ? undefined
      : async (req: CodeEvidenceRequest): Promise<CodeEvidenceResult> => {
          const ctx = req.requestContext ?? providers.defaultRequestContext;
          if (ctx === undefined) {
            return { status: "unavailable", detail: "request-context-missing", limits: ["code-graph:request-context-missing"] };
          }
          const term = (req.term ?? req.query).trim().slice(0, 200);
          if (term.length === 0) {
            return { status: "unavailable", detail: "empty-term", limits: ["code-graph:empty-term"] };
          }
          const outcome: EvidenceOutcome = await providers.structural!.search(ctx, {
            term,
            limit: Math.max(1, Math.min(200, req.limit)),
          });
          if (outcome.status === "ok" || outcome.status === "no-matches" || outcome.status === "partial" || outcome.status === "stale") {
            const staleLimits =
              outcome.status === "stale" ? outcome.stale.map((s) => `code-graph:stale:${s.reason}:${s.relativePath}`) : [];
            return {
              status: outcome.status === "partial" ? "partial" : "ok",
              evidence: outcome.value.items,
              completeness: outcome.value.completeness,
              limits: [...outcome.value.limits, ...staleLimits],
              unresolved: outcome.value.unresolved,
            };
          }
          if (outcome.status === "timeout") return { status: "timeout", detail: "deadline-exceeded", limits: ["code-graph:timeout"] };
          if (outcome.status === "cancelled") return { status: "cancelled", detail: "cancelled", limits: ["code-graph:cancelled"] };
          if (outcome.status === "unsupported") {
            return { status: "unavailable", detail: `${outcome.capability}:${outcome.detail}`, limits: [`code-graph:unsupported:${outcome.capability}`] };
          }
          return { status: "unavailable", detail: `${outcome.status}:${outcome.detail}`, limits: [`code-graph:${outcome.status}`] };
        };

  const knowledge =
    providers.knowledge ??
    (providers.knowledgeClient !== undefined ? createEngramKnowledgeProvider(providers.knowledgeClient) : undefined);

  return createContextEngine({
    codeEvidence,
    knowledge,
    project: providers.project,
    staticDiagnostics: providers.staticDiagnostics,
    verifySourceRange: providers.verifySourceRange,
    verifierClient: providers.verifierClient,
    testOutcomes: providers.testOutcomes,
    now: providers.now,
  });
}

/* -------------------------------------------------------------------------- */
/* Production structural adapter: Context Engine over the CIE provider       */
/* -------------------------------------------------------------------------- */

/** One structural call the Context Engine governed, reported to the composing host. */
export interface ContextEngineCallInfo {
  readonly operation: "search" | "relationships" | "impact" | "inspect";
  readonly query: string;
  readonly taskKind: TaskKind;
  readonly verification?: {
    readonly supported: number;
    readonly contradicted: number;
    readonly partial: number;
    readonly unresolved: number;
  };
}

export interface ContextEngineStructuralOptions {
  /** Current-bytes verifier for this call's context; absent, evidence is delegated unverified. */
  readonly verifySourceRangeFor?: (ctx: RequestContext) => SourceRangeVerifier | undefined;
  /** Observable hook for the composing host (tests, telemetry); never alters the outcome. */
  readonly onContextEngineCall?: (info: ContextEngineCallInfo) => void;
  /** Injected engine whose plan governs each call; defaults to a plan-only engine. */
  readonly engine?: ContextEngine;
  /**
   * Slice 3 (gate `features.staticAnalysis`, default absent = shipped behavior): widen the
   * gate from hash-bearing claims only to every labelled claim (file + range + origin label),
   * feeding captured static diagnostics and executed-test outcomes into `verifyClaims` with
   * caps. Unlabelled claims still abstain, and without a verifier nothing changes.
   */
  readonly widenedClaimGate?: {
    readonly diagnostics?: readonly StaticDiagnosticInput[] | (() => readonly StaticDiagnosticInput[]);
    readonly testOutcomes?: readonly TestOutcomeInput[] | (() => readonly TestOutcomeInput[]);
    readonly maxClaims?: number;
  };
}

/**
 * Wrap a structural provider (in production: CIE) so every evidence-bearing
 * call goes through the Context Engine: the plan is derived from the call's
 * role/profile/deadline, the provider answers unchanged, and — when the
 * composition injects a current-bytes verifier — the returned evidence is
 * run through the verification gate. Supported evidence keeps the provider
 * outcome byte-identical; contradicted or unverifiable evidence is honestly
 * downgraded to `partial` with a named `context-engine:` limit. All other
 * methods delegate untouched, and provider labels pass through so coverage
 * provenance still names CIE.
 */
export function withContextEngineStructuralProvider(
  base: StructuralProvider,
  options: ContextEngineStructuralOptions = {},
): StructuralProvider {
  const engine = options.engine ?? createContextEngine({});

  async function govern<T extends EvidenceOutcome>(
    operation: ContextEngineCallInfo["operation"],
    query: string,
    ctx: RequestContext,
    call: () => Promise<T>,
  ): Promise<T> {
    const plan = engine.planFor({
      query,
      role: ctx.role,
      modelProfile: ctx.modelProfile,
      deadlineMs: ctx.deadlineMs,
      requestContext: ctx,
    });
    const outcome = await call();
    let verification: ContextEngineCallInfo["verification"];
    let result: T = outcome;
    const valued =
      outcome.status === "ok" || outcome.status === "no-matches" || outcome.status === "partial" || outcome.status === "stale";
    const verifier = options.verifySourceRangeFor?.(ctx);
    if (valued && verifier !== undefined) {
      const widened = options.widenedClaimGate;
      // Legacy (default): only hash-bearing claims are gated. Widened: every labelled claim
      // (file + range + an origin label from `claimFromEvidence`) joins the gate; unlabelled
      // claims abstain. Evidence text stays stripped in both modes (range bytes are re-read).
      const claims = outcome.value.items
        .map((item) => claimFromEvidence(item))
        .filter((claim) =>
          widened !== undefined
            ? claim.file !== undefined && claim.range !== undefined && claim.originLabel !== undefined
            : claim.file !== undefined && claim.range !== undefined && claim.expectedHash !== undefined,
        )
        .map((claim) => ({ ...claim, evidenceText: undefined, expectedText: undefined }));
      if (claims.length > 0) {
        const resolveList = <T,>(value: readonly T[] | (() => readonly T[]) | undefined): readonly T[] =>
          typeof value === "function" ? (value as () => readonly T[])() : (value ?? []);
        const maxClaims = widened === undefined
          ? undefined
          : Math.max(1, Math.min(1000, Math.floor(widened.maxClaims ?? 200) || 200));
        const report = await verifyClaims(dedupeClaims(claims), {
          verifySourceRange: verifier,
          signal: ctx.signal,
          ...(widened === undefined
            ? {}
            : {
                diagnostics: resolveList(widened.diagnostics),
                testOutcomes: resolveList(widened.testOutcomes),
                ...(maxClaims === undefined ? {} : { maxClaims }),
              }),
        });
        verification = {
          supported: report.summary.supported,
          contradicted: report.summary.contradicted,
          partial: report.summary.partial,
          unresolved: report.summary.unresolved,
        };
        const bad: string[] = [];
        if (verification.contradicted > 0) bad.push(`context-engine:verification-contradicted:${verification.contradicted}`);
        if (verification.unresolved > 0) bad.push(`context-engine:verification-unresolved:${verification.unresolved}`);
        if (widened !== undefined && verification.partial > 0) bad.push(`context-engine:verification-partial:${verification.partial}`);
        if (bad.length > 0) {
          const limits = unique([...outcome.value.limits, ...bad]);
          const value = { ...outcome.value, limits, completeness: "partial" as const };
          result = (outcome.status === "stale"
            ? { ...outcome, value }
            : outcome.status === "partial"
              ? { ...outcome, value, limits }
              : { status: "partial", value, limits }) as T;
        }
      }
    }
    options.onContextEngineCall?.({
      operation,
      query,
      taskKind: plan.taskKind,
      ...(verification === undefined ? {} : { verification }),
    });
    return result;
  }

  const wrapped: StructuralProvider = {
    ...(base.providerName === undefined ? {} : { providerName: base.providerName }),
    ...(base.fallbackProviderName === undefined ? {} : { fallbackProviderName: base.fallbackProviderName }),
    capabilities: () => base.capabilities(),
    open: (ctx) => base.open(ctx),
    search: (ctx, query: SymbolQuery) => govern("search", query.term, ctx, () => base.search(ctx, query)),
    inspect: (ctx, ref: SourceRef) => govern("inspect", ref.symbol ?? ref.relativePath, ctx, () => base.inspect(ctx, ref)),
    relationships: (ctx, query: RelationQuery) =>
      govern("relationships", query.symbol, ctx, () => base.relationships(ctx, query)),
    impact: (ctx, query: ImpactQuery) => govern("impact", query.symbol, ctx, () => base.impact(ctx, query)),
    status: (ctx) => base.status(ctx),
    synchronize: (ctx) => base.synchronize(ctx),
    snapshot: (ctx) => base.snapshot(ctx),
    close: () => base.close(),
  };
  return wrapped;
}
