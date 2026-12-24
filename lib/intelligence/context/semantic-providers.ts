/**
 * Semantic Provider Registry + deterministic adaptive routing + optional LSP
 * policy (T3, S3-S5; Context Engine).
 *
 * Pure models only: this module launches no process, spawns no LSP/CLI, loads
 * no model, and reads no config/filesystem. It describes providers (internal,
 * compiler-api, native-analyzer, lsp, cli, captured-evidence), answers
 * capability queries, and routes a semantic request reuse-first: existing
 * evidence that is already sufficient is reused with no provider selected;
 * otherwise only capable, available, configured, in-budget providers are
 * considered, and when none qualify the route abstains with per-provider
 * reasons. Selecting an on-demand provider is a *decision record* for the
 * parent/host to act on later — routing itself starts nothing, and LSP is
 * never started by default or on file read (`LSP_START_ON_FILE_READ`).
 *
 * Provider configuration always respects host-configured tools/versions:
 * descriptors carry the version/availability the host injected; nothing here
 * auto-installs, substitutes, or downloads a tool.
 */

export type SemanticProviderKind = "internal" | "compiler-api" | "native-analyzer" | "lsp" | "cli" | "captured-evidence";
export type SemanticCapability =
  | "type-check" | "signature" | "contract" | "symbol-resolution" | "definition"
  | "references" | "diagnostics" | "impact" | "control-flow" | "data-flow" | "hover" | "semantic-summary";
export type ProviderExecutionMode = "local-injected" | "on-demand-opt-in";
export type CostClass = "low" | "medium" | "high";

export const COST_CLASS_RANK: Readonly<Record<CostClass, number>> = Object.freeze({ low: 0, medium: 1, high: 2 });

export interface ProviderObservedCost {
  readonly cpuMs?: number;
  readonly memoryMb?: number;
  readonly latencyMs?: number;
}

export interface ProviderCost {
  readonly cpu: CostClass;
  readonly memory: CostClass;
  readonly latency: CostClass;
  /** Observed numbers, only when the host actually measured them. */
  readonly observed?: ProviderObservedCost;
}

export interface ProviderRequirement {
  readonly id: string;
  readonly kind: "tool" | "env" | "version" | "config";
  readonly detail?: string;
}

export interface ProviderAvailability {
  readonly available: boolean;
  /** Host configured this provider/tool version; never auto-installed here. */
  readonly configured: boolean;
  readonly version?: string;
  readonly source?: "host-configured" | "injected" | "detected" | "unknown";
  readonly reason?: string;
}

export interface ProviderStartup {
  /** `none` for internal/captured; process providers are on-demand only. */
  readonly mode: "none" | "on-demand";
  readonly timeoutMs?: number;
}

export interface ProviderBudget {
  readonly maxCpuMs?: number;
  readonly maxMemoryMb?: number;
  readonly maxLatencyMs?: number;
  readonly maxWallMs?: number;
}

export interface SemanticProviderDescriptor {
  readonly id: string;
  readonly kind: SemanticProviderKind;
  readonly languages: readonly string[];
  readonly capabilities: readonly SemanticCapability[];
  readonly requirements: readonly ProviderRequirement[];
  readonly scope?: string;
  readonly incremental: boolean;
  readonly cost: ProviderCost;
  readonly availability: ProviderAvailability;
  readonly limitations: readonly string[];
  readonly guarantees: readonly string[];
  readonly executionMode: ProviderExecutionMode;
  readonly startup: ProviderStartup;
  readonly budget: ProviderBudget;
  /** Host-configured tool/command identity; descriptive only, never executed here. */
  readonly tool?: string;
  readonly toolVersion?: string;
}

export interface ProviderDescriptorInput {
  readonly id: string;
  readonly kind: SemanticProviderKind;
  readonly languages?: readonly string[];
  readonly capabilities?: readonly SemanticCapability[];
  readonly requirements?: readonly ProviderRequirement[];
  readonly scope?: string;
  readonly incremental?: boolean;
  readonly cost?: Partial<ProviderCost>;
  readonly observed?: ProviderObservedCost;
  readonly availability?: Partial<ProviderAvailability>;
  readonly limitations?: readonly string[];
  readonly guarantees?: readonly string[];
  readonly executionMode?: ProviderExecutionMode;
  readonly startupTimeoutMs?: number;
  readonly budget?: ProviderBudget;
  readonly tool?: string;
  readonly toolVersion?: string;
}

const KINDS: ReadonlySet<string> = new Set(["internal", "compiler-api", "native-analyzer", "lsp", "cli", "captured-evidence"]);

function dedupeSortedStrings(values: readonly string[] | undefined): readonly string[] {
  return [...new Set((values ?? []).filter((v) => typeof v === "string" && v !== ""))].sort();
}
function costClass(v: CostClass | undefined, fallback: CostClass): CostClass {
  return v === "low" || v === "medium" || v === "high" ? v : fallback;
}

/** Normalize a descriptor input into a deterministic descriptor, or report why it is invalid. */
export function describeSemanticProvider(input: ProviderDescriptorInput): { readonly descriptor?: SemanticProviderDescriptor; readonly error?: string } {
  if (!input || typeof input.id !== "string" || input.id.trim() === "") return { error: "provider id is required" };
  if (!KINDS.has(input.kind)) return { error: `unknown provider kind "${String(input.kind)}"` };
  const isProcess = input.kind === "lsp" || input.kind === "cli";
  const observed = input.cost?.observed ?? input.observed;
  const descriptor: SemanticProviderDescriptor = {
    id: input.id.trim(),
    kind: input.kind,
    languages: dedupeSortedStrings(input.languages),
    capabilities: dedupeSortedStrings(input.capabilities as readonly string[] | undefined) as SemanticCapability[],
    requirements: [...(input.requirements ?? [])].sort((a, b) => (a.id < b.id ? -1 : 1)),
    ...(input.scope ? { scope: input.scope } : {}),
    incremental: input.incremental ?? false,
    cost: {
      cpu: costClass(input.cost?.cpu, input.kind === "internal" ? "low" : "medium"),
      memory: costClass(input.cost?.memory, isProcess ? "high" : "low"),
      latency: costClass(input.cost?.latency, "medium"),
      ...(observed ? { observed } : {}),
    },
    availability: {
      available: input.availability?.available ?? true,
      configured: input.availability?.configured ?? true,
      ...(input.availability?.version ? { version: input.availability.version } : {}),
      source: input.availability?.source ?? "injected",
      ...(input.availability?.reason ? { reason: input.availability.reason } : {}),
    },
    limitations: [...(input.limitations ?? [])],
    guarantees: [...(input.guarantees ?? [])],
    executionMode: input.executionMode ?? (isProcess ? "on-demand-opt-in" : "local-injected"),
    startup: { mode: isProcess ? "on-demand" : "none", ...(input.startupTimeoutMs !== undefined ? { timeoutMs: input.startupTimeoutMs } : {}) },
    budget: { ...(input.budget ?? {}) },
    ...(input.tool ? { tool: input.tool } : {}),
    ...(input.toolVersion ? { toolVersion: input.toolVersion } : {}),
  };
  return { descriptor };
}

/** Built-in low-cost internal provider (this repo's syntactic semantics). */
export function internalSemanticProvider(overrides: Partial<ProviderDescriptorInput> = {}): SemanticProviderDescriptor {
  const { descriptor } = describeSemanticProvider({
    id: "internal-syntactic", kind: "internal",
    languages: ["typescript", "javascript", "tsx", "jsx", "python", "rust", "go"],
    capabilities: ["signature", "contract", "symbol-resolution", "impact", "control-flow", "data-flow", "semantic-summary"],
    incremental: true,
    cost: { cpu: "low", memory: "low", latency: "low" },
    limitations: ["syntactic hints only; no verified types without an injected verified provider fact", "no complete CFG/data-flow"],
    guarantees: ["deterministic", "no process started"],
    ...overrides,
  });
  return descriptor as SemanticProviderDescriptor;
}

/** Captured-evidence provider: reuses already-observed tool output; launches nothing. */
export function capturedEvidenceProvider(overrides: Partial<ProviderDescriptorInput> = {}): SemanticProviderDescriptor {
  const { descriptor } = describeSemanticProvider({
    id: "captured-evidence", kind: "captured-evidence",
    languages: ["typescript", "javascript", "python", "rust", "go"],
    capabilities: ["diagnostics", "type-check"],
    incremental: false,
    cost: { cpu: "low", memory: "low", latency: "low" },
    limitations: ["only as fresh as the captured run that produced it"],
    guarantees: ["no process started", "observed evidence only"],
    ...overrides,
  });
  return descriptor as SemanticProviderDescriptor;
}

/** Optional LSP descriptor. Execution is on-demand opt-in; routing never starts it. */
export function lspProviderDescriptor(overrides: Partial<ProviderDescriptorInput> & { readonly kind?: "lsp" } = {}): SemanticProviderDescriptor {
  const { descriptor, error } = describeSemanticProvider({
    id: "lsp", kind: "lsp", incremental: true,
    cost: { cpu: "medium", memory: "high", latency: "medium" },
    limitations: ["resident process cost; lazy-on-demand only, idle-expired, circuit-broken"],
    guarantees: ["never started by default or on file read"],
    startupTimeoutMs: 30_000,
    ...overrides,
  });
  if (!descriptor) throw new Error(`invalid LSP provider descriptor: ${error ?? "unknown"}`);
  return descriptor;
}

/** Short-lived CLI analyzer descriptor (one-shot process when the host later chooses it). */
export function cliProviderDescriptor(overrides: Partial<ProviderDescriptorInput> & { readonly kind?: "cli" } = {}): SemanticProviderDescriptor {
  const { descriptor, error } = describeSemanticProvider({
    id: "cli-analyzer", kind: "cli", incremental: false,
    cost: { cpu: "medium", memory: "medium", latency: "medium" },
    limitations: ["cold start per invocation; no incremental session"],
    guarantees: ["short-lived; never started by routing"],
    startupTimeoutMs: 10_000,
    ...overrides,
  });
  if (!descriptor) throw new Error(`invalid CLI provider descriptor: ${error ?? "unknown"}`);
  return descriptor;
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export interface SemanticProviderRegistry {
  readonly providers: readonly SemanticProviderDescriptor[];
  readonly rejected: readonly { readonly id: string; readonly reason: string }[];
}

export function createSemanticProviderRegistry(
  providers: readonly (ProviderDescriptorInput | SemanticProviderDescriptor)[],
): SemanticProviderRegistry {
  const rejected: { id: string; reason: string }[] = [];
  const byId = new Map<string, SemanticProviderDescriptor>();
  // A descriptor already normalized by describe* is re-normalized through the
  // same path so registry invariants (sorting, dedupe, defaults) always hold.
  for (const p of providers ?? []) {
    const { descriptor, error } = describeSemanticProvider(p as ProviderDescriptorInput);
    if (!descriptor) { rejected.push({ id: typeof p?.id === "string" ? p.id : "<unknown>", reason: error ?? "invalid descriptor" }); continue; }
    if (byId.has(descriptor.id)) { rejected.push({ id: descriptor.id, reason: "duplicate provider id" }); continue; }
    byId.set(descriptor.id, descriptor);
  }
  const sorted = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  rejected.sort((a, b) => (a.id < b.id ? -1 : 1));
  return { providers: sorted, rejected };
}

export function getSemanticProvider(registry: SemanticProviderRegistry, id: string): SemanticProviderDescriptor | undefined {
  return registry.providers.find((p) => p.id === id);
}

export interface ProviderQuery {
  readonly language?: string;
  readonly capability?: SemanticCapability;
  readonly kind?: SemanticProviderKind;
}

export function queryProviders(registry: SemanticProviderRegistry, query: ProviderQuery = {}): readonly SemanticProviderDescriptor[] {
  return registry.providers.filter((p) =>
    (query.language === undefined || p.languages.includes(query.language) || p.languages.includes("*")) &&
    (query.capability === undefined || p.capabilities.includes(query.capability) || p.capabilities.includes("*" as SemanticCapability)) &&
    (query.kind === undefined || p.kind === query.kind),
  );
}

// ---------------------------------------------------------------------------
// Routing (reuse-first; deterministic; starts nothing)
// ---------------------------------------------------------------------------

export type EvidenceSufficiency = "sufficient" | "insufficient" | "partial" | "unknown";
export type RouteDecision = "reuse-existing-evidence" | "select-provider" | "abstain";

export interface RouteBudget {
  readonly maxCostClass?: CostClass;
  readonly maxCpuMs?: number;
  readonly maxMemoryMb?: number;
  readonly maxLatencyMs?: number;
  readonly maxWallMs?: number;
}

export interface SemanticRouteRequest {
  readonly language: string;
  readonly capability: SemanticCapability;
  readonly existingEvidence?: EvidenceSufficiency;
  readonly evidenceSummary?: string;
  readonly budget?: RouteBudget;
  /** Single-shot request (default) favours short-lived CLI; incremental favours LSP. */
  readonly incremental?: boolean;
  /** Host opt-in gate for process providers; routing never starts them either way. */
  readonly allowProcessProviders?: boolean;
  /** Provider ids the host has configured/allowed (host-configured tools only). */
  readonly allowedProviderIds?: readonly string[];
  /** LSP circuit states by provider id; an open circuit makes that provider ineligible. */
  readonly circuitByProvider?: Readonly<Record<string, LspCircuitState>>;
}

export interface RouteConsideration {
  readonly providerId: string;
  readonly eligible: boolean;
  readonly reason: string;
}

export interface SemanticRoute {
  readonly decision: RouteDecision;
  readonly providerId: string | null;
  readonly providerKind: SemanticProviderKind | null;
  readonly capability: SemanticCapability;
  readonly language: string;
  readonly justification: string;
  readonly considered: readonly RouteConsideration[];
}

/** Internal/captured cost is preferred, then one-shot CLI, then resident LSP (unless incremental). */
function providerScore(p: SemanticProviderDescriptor, incremental: boolean): number {
  let score = COST_CLASS_RANK[p.cost.cpu] * 10 + COST_CLASS_RANK[p.cost.memory] * 10 + COST_CLASS_RANK[p.cost.latency] * 10;
  if (p.cost.observed?.latencyMs !== undefined) score += Math.min(9, Math.floor(p.cost.observed.latencyMs / 1000));
  if (p.kind === "internal" || p.kind === "captured-evidence") score -= 100;
  else if (p.kind === "cli") score -= incremental ? 0 : 40;
  else if (p.kind === "lsp") score -= incremental ? 40 : 0;
  else if (p.kind === "compiler-api" || p.kind === "native-analyzer") score -= 20;
  if (incremental && p.incremental) score -= 10;
  return score;
}

function rejectionReason(p: SemanticProviderDescriptor, req: SemanticRouteRequest): string | null {
  if (!(p.languages.includes(req.language) || p.languages.includes("*"))) return `language "${req.language}" not supported`;
  if (!(p.capabilities.includes(req.capability) || p.capabilities.includes("*" as SemanticCapability))) return `capability "${req.capability}" not offered`;
  if (req.allowedProviderIds !== undefined && !req.allowedProviderIds.includes(p.id)) return "provider not in host-allowed set";
  if (!p.availability.available) return `provider unavailable${p.availability.reason ? `: ${p.availability.reason}` : ""}`;
  if (!p.availability.configured) return "provider not configured by host";
  const isProcess = p.kind === "lsp" || p.kind === "cli";
  if (isProcess && req.allowProcessProviders === false) return "process providers not allowed for this route";
  if (p.kind === "lsp" && req.circuitByProvider?.[p.id] === "open") return "LSP circuit breaker is open";
  const b = req.budget;
  if (b) {
    if (b.maxCostClass !== undefined) {
      const worst = Math.max(COST_CLASS_RANK[p.cost.cpu], COST_CLASS_RANK[p.cost.memory], COST_CLASS_RANK[p.cost.latency]);
      if (worst > COST_CLASS_RANK[b.maxCostClass]) return `cost class exceeds budget max ${b.maxCostClass}`;
    }
    const obs = p.cost.observed;
    if (obs?.latencyMs !== undefined && b.maxLatencyMs !== undefined && obs.latencyMs > b.maxLatencyMs) return `observed latency ${obs.latencyMs}ms exceeds budget ${b.maxLatencyMs}ms`;
    if (obs?.cpuMs !== undefined && b.maxCpuMs !== undefined && obs.cpuMs > b.maxCpuMs) return `observed cpu ${obs.cpuMs}ms exceeds budget ${b.maxCpuMs}ms`;
    if (obs?.memoryMb !== undefined && b.maxMemoryMb !== undefined && obs.memoryMb > b.maxMemoryMb) return `observed memory ${obs.memoryMb}MB exceeds budget ${b.maxMemoryMb}MB`;
    if (b.maxWallMs !== undefined && p.startup.timeoutMs !== undefined && p.startup.timeoutMs > b.maxWallMs) return `startup timeout ${p.startup.timeoutMs}ms exceeds wall budget ${b.maxWallMs}ms`;
  }
  return null;
}

export function routeSemanticProvider(registry: SemanticProviderRegistry, request: SemanticRouteRequest): SemanticRoute {
  const base = { capability: request.capability, language: request.language };
  if (request.existingEvidence === "sufficient") {
    return {
      ...base, decision: "reuse-existing-evidence", providerId: null, providerKind: null,
      justification: `existing evidence is sufficient${request.evidenceSummary ? ` (${request.evidenceSummary})` : ""}; reuse it, no provider selected and nothing started`,
      considered: [],
    };
  }
  const considered: RouteConsideration[] = [];
  const eligible: { provider: SemanticProviderDescriptor; score: number }[] = [];
  for (const p of registry.providers) {
    const reason = rejectionReason(p, request);
    if (reason) considered.push({ providerId: p.id, eligible: false, reason });
    else {
      const score = providerScore(p, request.incremental ?? false);
      eligible.push({ provider: p, score });
      considered.push({ providerId: p.id, eligible: true, reason: `capable, available, configured, within budget (score ${score})` });
    }
  }
  considered.sort((a, b) => (a.providerId < b.providerId ? -1 : 1));
  if (eligible.length === 0) {
    return {
      ...base, decision: "abstain", providerId: null, providerKind: null,
      justification: "no eligible semantic provider for this language/capability within budget/availability; abstaining (unknown) rather than guessing or starting a process",
      considered,
    };
  }
  eligible.sort((a, b) => a.score - b.score || (a.provider.id < b.provider.id ? -1 : 1));
  const winner = eligible[0] as { provider: SemanticProviderDescriptor; score: number };
  const p = winner.provider;
  return {
    ...base, decision: "select-provider", providerId: p.id, providerKind: p.kind,
    justification: [
      `selected "${p.id}" (${p.kind}) for ${request.capability} in ${request.language}: capable, host-configured and within budget; lowest deterministic cost score ${winner.score}`,
      p.kind === "lsp" ? "LSP selection is on-demand opt-in only; routing starts nothing" : "",
      p.kind === "cli" ? "short-lived CLI selection; routing starts nothing" : "",
    ].filter(Boolean).join("; "),
    considered,
  };
}

// ---------------------------------------------------------------------------
// Optional LSP policy: lazy, idle-expired, circuit-broken, budget-bound,
// per-workspace isolated. Pure state machine — it models decisions only and
// launches nothing. The host (parent wiring) may later call a real starter.
// ---------------------------------------------------------------------------

/** LSP must never start on a mere file read. */
export const LSP_START_ON_FILE_READ = false;

export interface LspCircuitBreakerPolicy {
  readonly failureThreshold: number;
  readonly cooldownMs: number;
}

export interface LspPolicy {
  readonly idleExpiryMs: number;
  readonly maxProcesses: number;
  readonly maxMemoryMb: number;
  readonly maxWallMs: number;
  readonly requestTimeoutMs: number;
  readonly circuitBreaker: LspCircuitBreakerPolicy;
}

export const DEFAULT_LSP_POLICY: LspPolicy = Object.freeze({
  idleExpiryMs: 120_000,
  maxProcesses: 1,
  maxMemoryMb: 512,
  maxWallMs: 60_000,
  requestTimeoutMs: 30_000,
  circuitBreaker: Object.freeze({ failureThreshold: 3, cooldownMs: 30_000 }),
});

function positiveInt(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
}

export function createLspPolicy(overrides: Partial<LspPolicy> = {}): LspPolicy {
  return Object.freeze({
    idleExpiryMs: positiveInt(overrides.idleExpiryMs, DEFAULT_LSP_POLICY.idleExpiryMs),
    maxProcesses: positiveInt(overrides.maxProcesses, DEFAULT_LSP_POLICY.maxProcesses),
    maxMemoryMb: positiveInt(overrides.maxMemoryMb, DEFAULT_LSP_POLICY.maxMemoryMb),
    maxWallMs: positiveInt(overrides.maxWallMs, DEFAULT_LSP_POLICY.maxWallMs),
    requestTimeoutMs: positiveInt(overrides.requestTimeoutMs, DEFAULT_LSP_POLICY.requestTimeoutMs),
    circuitBreaker: Object.freeze({
      failureThreshold: positiveInt(overrides.circuitBreaker?.failureThreshold, DEFAULT_LSP_POLICY.circuitBreaker.failureThreshold),
      cooldownMs: positiveInt(overrides.circuitBreaker?.cooldownMs, DEFAULT_LSP_POLICY.circuitBreaker.cooldownMs),
    }),
  });
}

export type LspSessionStatus = "stopped" | "starting" | "running" | "idle" | "stopping";
export type LspCircuitState = "closed" | "open" | "half-open";

export interface LspSessionState {
  readonly workspace: string;
  readonly status: LspSessionStatus;
  readonly circuit: LspCircuitState;
  readonly failures: number;
  readonly lastActivityMs: number;
  readonly circuitOpenedAtMs: number | null;
  readonly simulatedProcessId: string | null;
}

export function createLspSessionState(workspace: string): LspSessionState {
  return { workspace, status: "stopped", circuit: "closed", failures: 0, lastActivityMs: 0, circuitOpenedAtMs: null, simulatedProcessId: null };
}

export function lspCircuitState(policy: LspPolicy, state: LspSessionState, nowMs: number): LspCircuitState {
  if (state.circuit !== "open") return "closed";
  if (state.circuitOpenedAtMs !== null && nowMs - state.circuitOpenedAtMs >= policy.circuitBreaker.cooldownMs) return "half-open";
  return "open";
}

export interface LspStartCheckOptions {
  readonly optIn?: boolean;
  readonly activeProcesses?: number;
  readonly estimatedMemoryMb?: number;
}

export function lspMayStart(policy: LspPolicy, state: LspSessionState, nowMs: number, options: LspStartCheckOptions = {}): { readonly allowed: boolean; readonly reason: string } {
  if (options.optIn !== true) return { allowed: false, reason: "LSP start requires explicit opt-in (lazy on-demand); never on file read" };
  const circuit = lspCircuitState(policy, state, nowMs);
  if (circuit === "open") return { allowed: false, reason: "circuit breaker open until cooldown elapses" };
  if (state.status === "starting" || state.status === "running") return { allowed: false, reason: `session already ${state.status} for workspace "${state.workspace}"` };
  if ((options.activeProcesses ?? 0) >= policy.maxProcesses) return { allowed: false, reason: `global process budget reached (max ${policy.maxProcesses})` };
  if (options.estimatedMemoryMb !== undefined && options.estimatedMemoryMb > policy.maxMemoryMb) return { allowed: false, reason: `estimated memory ${options.estimatedMemoryMb}MB exceeds budget ${policy.maxMemoryMb}MB` };
  return { allowed: true, reason: circuit === "half-open" ? "half-open trial after cooldown" : "opt-in granted, within budgets; host may start (this module starts nothing)" };
}

export function lspShouldExpire(policy: LspPolicy, state: LspSessionState, nowMs: number): boolean {
  return (state.status === "running" || state.status === "idle") && state.lastActivityMs > 0 && nowMs - state.lastActivityMs >= policy.idleExpiryMs;
}

/** Pure event transition. `"start-requested"` moves to `starting` only with opt-in; it launches nothing. */
export type LspEvent =
  | { readonly type: "start-requested"; readonly optIn?: boolean }
  | { readonly type: "started"; readonly processId?: string }
  | { readonly type: "activity" }
  | { readonly type: "success" }
  | { readonly type: "failure" }
  | { readonly type: "expire" }
  | { readonly type: "cancelled" }
  | { readonly type: "stopped" };

export function applyLspEvent(policy: LspPolicy, state: LspSessionState, event: LspEvent, nowMs: number): LspSessionState {
  switch (event.type) {
    case "start-requested": {
      if (event.optIn !== true) return state;
      if (!lspMayStart(policy, state, nowMs, { optIn: true }).allowed) return state;
      return { ...state, status: "starting", lastActivityMs: nowMs, circuit: lspCircuitState(policy, state, nowMs) === "half-open" ? "half-open" : state.circuit };
    }
    case "started":
      return { ...state, status: "running", lastActivityMs: nowMs, simulatedProcessId: event.processId ?? `simulated:${state.workspace}` };
    case "activity":
      return { ...state, status: state.status === "running" || state.status === "starting" ? "running" : state.status, lastActivityMs: nowMs };
    case "success":
      return { ...state, failures: 0, circuit: "closed", circuitOpenedAtMs: null, lastActivityMs: nowMs };
    case "failure": {
      const failures = state.failures + 1;
      if (failures >= policy.circuitBreaker.failureThreshold) {
        return { ...state, failures, circuit: "open", circuitOpenedAtMs: nowMs, status: "stopped", simulatedProcessId: null };
      }
      return { ...state, failures, lastActivityMs: nowMs };
    }
    case "expire":
      return lspShouldExpire(policy, state, nowMs) ? { ...state, status: "stopped", simulatedProcessId: null } : state;
    case "cancelled":
    case "stopped":
      return { ...state, status: "stopped", simulatedProcessId: null };
  }
}
