import { realpathSync } from "node:fs";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

import { DEFAULT_CONFIG, type Config, type ConfigDiagnostic, type ConfigLayerName } from "../../contracts/config.ts";
import type { CommandRunner, StructuralProvider, TextSearchProvider } from "../../contracts/ports.ts";
import type { RequestContext } from "../../contracts/workspace.ts";
import { EditStructuredResultSchema, ReadStructuredResultSchema } from "../../contracts/tools.ts";
import { createCodeIntelligenceProvider, type CodeIntelligenceProvider } from "../providers/code-intelligence.ts";
import { createCieIndexManager, type CieIndexManager } from "../code-intelligence/indexer.ts";
import { createKnowledgeProvider } from "../providers/knowledge/index.ts";
import { createRipgrepProvider } from "../providers/ripgrep.ts";
import { resolveWorkspaceIdentity } from "../workspace/identity.ts";
import { verifySourceRange } from "../workspace/source.ts";
import {
  withContextEngineStructuralProvider,
  type ContextEngineCallInfo,
} from "../intelligence/context/engine.ts";
import { createProjectContextProvider } from "../intelligence/context/project.ts";
import {
  buildProjectDocIndex,
  changedSymbolDiff,
  compareStructuralChanges,
  createProjectContextCache,
  createProjectDocIndexCache,
  detectedCommand,
  discoverEcosystems,
  discoverNestedManifestPaths,
  discoverProjectDocFiles,
  gitFingerprint,
  gitFingerprintDetailed,
  renderEcosystemAndChangedFiles,
  renderProjectAndChangeAdditions,
  renderStablePrefixRules,
  resolveProjectRulesFromDocs,
  searchProjectDocIndex,
  withProjectContextCache,
} from "../intelligence/context/project-wiring.ts";
import type { ChangedFile } from "../intelligence/context/project.ts";
import {
  createActivityService,
  type ActivityCutoff,
  type ActivityService,
  type StructuredActivityProvider,
} from "../intelligence/activity/index.ts";
import {
  createCapturedDiagnosticsStore,
  produceFromConfiguredCommand,
  renderStaticEvidenceLines,
  type CapturedDiagnosticsStore,
} from "../intelligence/context/static-wiring.ts";
import { createMemoryBoundary, type MemoryBoundaryClient } from "../intelligence/context/memory-boundary.ts";
import {
  createBuiltInRereadRetriever,
  renderHandoffBundle,
  verifyHandoffBundle,
  type HandoffBundle,
  type HandoffRetriever,
} from "../intelligence/context/handoff.ts";
import { sha256Hex } from "../storage/hash.ts";
import { createCommandRunner } from "../providers/exec.ts";
import { openAutotestStore, type AutotestStore } from "../autotest/store.ts";
import { DEFAULT_EXPLORE_BUDGETS } from "../intelligence/retrieval/budgets.ts";
import {
  gatherPrefetch,
  prefetchFailure,
  type PrefetchGatherResult,
  type PrefetchOutcome,
} from "../intelligence/prefetch/index.ts";
import type { RecallService } from "../context/recall/service.ts";
import { createDeliveredFunctions } from "../context/delivered-functions.ts";
import { createReadSnapshots } from "../context/read-snapshots.ts";
import { createEvidenceRegistry } from "../context/evidence/registry.ts";
import { createVisibilityRegistry } from "../context/visibility/registry.ts";
import {
  registerDoctorCommand,
  type DoctorConfigState,
  type DoctorExploreState,
  type DoctorHandoffState,
  type DoctorStorageState,
  type DoctorTelemetryState,
} from "./commands/doctor.ts";
import { cleanupRecallStore } from "./commands/cleanup.ts";
import { readStoreSchema } from "./commands/store.ts";
import { readToolInventory, type ReplacementGateReport } from "./compat/mode.ts";
import {
  planReplacementRegistration,
  replacementGateDiagnostic,
  replacementGateReport,
  type ReplacementRegistrationPlan,
} from "./compat/replacement-gate.ts";
import { readCompatibilityReport, type CompatibilityReport } from "./compat/session.ts";
import { loadConfig, type LoadedConfig } from "./config/load.ts";
import { readActiveTools } from "./host/capabilities.ts";
import { registerBashResultHook, type BashFacts, type BashResultRegistration } from "./hooks/bash-result.ts";
import {
  createVerificationContextStore,
  verificationRecordFromBashResult,
  type VerificationContextStore,
  type VerificationRecord,
} from "../context/evidence/verification-context.ts";
import {
  createAutoTestController,
  registerAutoTestGuidanceHook,
  registerWriteAutoTestHook,
} from "./hooks/auto-test.ts";
import {
  createMutationTracker,
  noteCiePathChanged,
  noteCieWorkspaceChanged,
  registerMutationResultHook,
} from "./hooks/mutation-result.ts";
import { createRetryNudgeState, registerRetryNudgeHook } from "./hooks/retry-nudge.ts";
import { createVerificationNudgeState, registerVerificationNudgeHook } from "./hooks/verification-nudge.ts";
import { registerVisibilityHook } from "./hooks/visibility.ts";
import { registerPromptHook, type PromptHookDiagnostics } from "./prompts/index.ts";
import { registerToolDescriptionLoadout, TOOL_DESCRIPTION_CARRIER, withDescriptionLoadout } from "./prompts/descriptions.ts";
import type { PrefetchTaskRequest } from "./prompts/prefetch.ts";
import type { ModelSignal } from "../policy/models.ts";
import { openRecallRuntime, type RecallRuntime } from "./recall/runtime.ts";
import { registerExploreTool } from "./tools/explore.ts";
import { registerSearchTool } from "./tools/search.ts";
import { BASH_REPLACEMENT_TOOL_NAME, createBashReplacementTool } from "./tools/bash.ts";
import { EDIT_REPLACEMENT_TOOL_NAME, createEditReplacementTool } from "./tools/edit.ts";
import { GREP_REPLACEMENT_TOOL_NAME, createGrepReplacementTool } from "./tools/grep.ts";
import { FIND_HIDDEN_TOOL_NAME, createHiddenFindTool } from "./tools/find.ts";
import { LS_HIDDEN_TOOL_NAME, createHiddenLsTool } from "./tools/ls.ts";
import { READ_REPLACEMENT_TOOL_NAME, createReadReplacementTool } from "./tools/read.ts";
import type { ExplorePlan } from "./tools/explore.ts";
import { registerRecallTool } from "./tools/recall.ts";
import { createRewriteTool } from "./tools/rewrite-tool.ts";
import { REWRITE_TOOL_NAME } from "./tools/rewrite.ts";
import { registerTestEvidenceTool } from "./tools/test-evidence.ts";
import { registerActivityTools } from "./tools/activity.ts";
import {
  createTelemetryRecorder,
  type TelemetryRecorder,
  type TelemetrySpan,
} from "../telemetry/recorder.ts";
import { sanitizeProviderUsage } from "../telemetry/redaction.ts";
import {
  createMemoryTelemetrySink,
  createRepositoryTelemetrySink,
  type MemoryTelemetrySink,
} from "../telemetry/sinks.ts";
import { createWorkspaceResolutionCache } from "./workspace-cache.ts";

/**
 * Composition point for the Pi adapter layer. Registers handlers only: no processes, no watchers
 * and no I/O at import or registration time, with one exception the same-name replacement forces —
 * the integration mode and its pre-registration gate must be decided before anything registers, so
 * one bounded configuration read happens at load (`replacementPlanAtLoad`). Nothing else reads or
 * writes there. The store opens once per session start, so the feature flags read from configuration
 * decide what exists for that session.
 */

/** Gate arms reported by `doctor`; each one is switched on explicitly. */
export const REPORTED_FEATURES = ["search", "explore", "recall", "outputShaping"] as const;

/** The one automatic write `explore` may perform: creating its own index, bounded. */
export const EXPLORE_LAZY_INDEX_MS = DEFAULT_EXPLORE_BUDGETS.lazyInitMs;

/** Bound of the read-only status probe `doctor` performs; it never initializes an index. */
export const DOCTOR_STATUS_TIMEOUT_MS = 5_000;

/** Bound of this session's retained measurements; `doctor` summarizes exactly these. */
export const DOCTOR_METRICS_MAX_EVENTS = 256;

export interface RegisterOptions {
  /** The Pi agent home; defaults to the host's `getAgentDir()`. Injected by tests. */
  agentDir?: () => string;
  /** Receives effective prompt composition diagnostics; never prompt text. */
  onPromptDiagnostics?: (diagnostics: PromptHookDiagnostics) => void;
  /** Test seam: clock for the session recorder and response timing; defaults to `Date.now`. */
  now?: () => number;
  /** Observes each structural call the Context Engine governs over CIE; never alters outcomes. */
  onContextEngineCall?: (info: ContextEngineCallInfo) => void;
  /**
   * Slice 6 memory client, injected by the host only. This package ships none and loads none;
   * absent means advisory memory is unavailable (gate on) and never fabricated. Writes stay off.
   */
  memoryClient?: MemoryBoundaryClient | null;
  /**
   * Slice 7 handoff bundle source supplied by the host (it owns delegation/routing). The bundle
   * is re-verified against this session's worktree identity + revision before any span delivers.
   */
  handoffBundle?: () => HandoffBundle | undefined;
  /**
   * Slice 7 re-retrieval callback: fresh spans for a same-worktree bundle whose
   * revision/content no longer verifies. Absent, the production default
   * re-reads the referenced files in this worktree (sender spans are never
   * reused; cross-worktree bundles are rejected without consulting either).
   */
  handoffRetriever?: HandoffRetriever;
  /**
   * Command runner for the gated production paths (project/static/handoff).
   * Absent, the shipped bounded runner is used. Hosts/tests may inject one;
   * it is only ever called with explicit argv (no shell) through the ports.
   */
  commandRunner?: CommandRunner;
  /**
   * Repository-activity structured seam (ADR-0019), injected by the host only. Absent means
   * local commits only and structured kinds answer `unavailable`; the shipped default never
   * constructs a `gh`/network adapter on its own. Consulted only while
   * `features.repositoryActivity` is on.
   */
  activityStructuredProvider?: StructuredActivityProvider;
  /**
   * Repository-activity pre-task cutoff (ADR-0019), injected by the host only. Absent means
   * no temporal restriction; anything created/updated after it is filtered/refused by the
   * service. Consulted only while `features.repositoryActivity` is on.
   */
  activityCutoff?: ActivityCutoff;
}

interface SessionState {
  config: Config;
  features: Record<string, boolean>;
  storage: DoctorStorageState;
  /** Where the effective configuration came from and whether the project layer was allowed. */
  loaded?: Pick<LoadedConfig, "sources" | "diagnostics"> & { projectTrusted: boolean };
  /**
   * The compatibility adapter's read of this session: the observed integration mode, the overlay
   * and child provenance, and the resolved role and model profile `doctor` reports.
   */
  compat?: CompatibilityReport;
  /** The opened session store; it carries recall results and telemetry events alike. */
  store?: RecallRuntime;
  /** The durable auto-test store; present only while features.autoTest is on and open. */
  autotest?: AutotestStore;
  /** Local-only measurement of this session; absent when telemetry is off or the store failed. */
  telemetry?: TelemetryRecorder;
  /** The measurements `doctor` summarizes: this session's events, bounded. */
  measurements?: MemoryTelemetrySink;
  /**
   * The newest prefetch decision of this session (E03). It is replaced on every turn the prompt hook
   * observes and cleared with the session, so `doctor` never reports another session's task.
   */
  prefetch?: PrefetchOutcome;
  cwd: string;
  /**
   * Set by `releaseSession` once this session is released: a call that outlives its session must not
   * write a measurement into the store that was just closed.
   */
  released?: boolean;
  /**
   * This session's CIE index manager (`providers.structural: "cie"` only), created lazily on
   * the first CIE composition of the session and shared by every per-call provider the session
   * composes. Construction opens nothing (no store, timers or watchers — the manager's own
   * defaults resolve the isolated store path from `PI_CIE_INDEX_STORE`, else the cache
   * convention); the first search/synchronize opens the store. `releaseSession` closes it;
   * see `cieIndexManagerFor` for the provider-close/recreate rule.
   */
  cieIndexManager?: CieIndexManager;
  /**
   * This session's inner CIE provider (F01/T16), cached beside its manager:
   * the provider owns the workspace entry cache, manager handles and comment
   * cache, so recreating it per composition forced a full rescan per call and
   * made the manager-held snapshot unreachable. The Context Engine wrapper is
   * still composed fresh per call around this one inner instance. Rebuilt
   * whenever the bound manager is replaced (an explicit provider `close()`
   * with `closeIndexManager: true` closed it); `releaseSession` drops both.
   */
  cieProvider?: CodeIntelligenceProvider;
  /** Manager `cieProvider` was built over; a mismatch forces a rebuild. */
  cieProviderManager?: CieIndexManager;
  /** Slice 3 captured static/test evidence for the widened claim gate; created lazily, gate-on only. */
  capturedDiagnostics?: CapturedDiagnosticsStore;
  /**
   * Repository-activity service for this session (`features.repositoryActivity` only),
   * created lazily on first gate-on registration and dropped with the state at release
   * (its commit-index cache lives in its closure; nothing opens at construction).
   */
  activityService?: ActivityService;
  /** Slice 7 newest handoff verification decision of this session, for doctor. */
  handoff?: DoctorHandoffState;
  /**
   * Verification Context store (ADR-0021, `features.verificationContext` only), created
   * lazily on the first gate-on capture. Session-scoped and in-memory; cleared on
   * compaction, tree navigation, session start and shutdown. Absent while the gate is
   * off, so gate-off sessions record and retain nothing.
   */
  verificationContext?: VerificationContextStore;
}

/** This session's captured-evidence store, created on first gate-on use. */
function capturedStoreFor(state: SessionState): CapturedDiagnosticsStore {
  state.capturedDiagnostics ??= createCapturedDiagnosticsStore();
  return state.capturedDiagnostics;
}

/**
 * Repository-activity scope guard (fail-closed): a workdir is allowed only when the session
 * is live, has a cwd, and the target resolves inside that session cwd. Lexical containment
 * is checked first; when both paths exist, real-path containment is checked too, so a
 * symlink inside the workspace cannot smuggle git outside the authorized root. A target
 * that does not exist yet cannot be real-path checked — lexical containment already passed
 * and git answers honestly unavailable for it. Relative workdirs resolve against the
 * session cwd, never `process.cwd()`; the activity service resolves once canonically
 * and passes this guard (and the git runner) that same absolute path.
 */
function activityWorkdirAllowed(state: SessionState, workdir: string): boolean {
  if (state.released === true || state.cwd === "") return false;
  const root = resolve(state.cwd);
  const target = isAbsolute(workdir) ? resolve(workdir) : resolve(root, workdir);
  const rel = relative(root, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    return false;
  }
  try {
    const realTarget = realpathSync(target);
    const relReal = relative(realRoot, realTarget);
    return !(relReal === ".." || relReal.startsWith(`..${sep}`) || isAbsolute(relReal));
  } catch {
    return true;
  }
}

/** The session the handlers and the registered tool read; one box per registration. */
interface SessionBox {
  state: SessionState;
}

/** Minimal shape of the session context this adapter reads; the host supplies the real one. */
interface SessionContextLike {
  cwd: string;
  /** The model this session runs, as the host reports it; absent when it reports none. */
  model?: { provider?: string; id?: string };
  sessionManager?: {
    getSessionId?: () => string;
    getLeafId?: () => string | null;
    /** Pi: root→leaf path; its first entry id is the stable branch identity (F02). */
    getBranch?: () => readonly { readonly id?: unknown }[];
  };
  isProjectTrusted?: () => boolean;
}

/**
 * Re-applies the live gate-on `outputSchema` after the description-loadout spread, which
 * would otherwise freeze the factory's accessor at registration (the idle default). Gate
 * off, the property is the shipped host value the spread captured.
 */
function withLiveStructuredOutputSchema<T extends object>(tool: T, gateOn: () => boolean, gateSchema: unknown): T {
  const shipped = (tool as unknown as Record<string, unknown>)["outputSchema"];
  Object.defineProperty(tool, "outputSchema", {
    enumerable: true,
    configurable: true,
    get: () => (gateOn() ? gateSchema : shipped),
  });
  return tool;
}

function gateFlags(config: Config): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const name of REPORTED_FEATURES) {
    flags[name] = config.features[name];
  }
  return flags;
}

function idleState(cwd = ""): SessionState {
  return { config: DEFAULT_CONFIG, features: gateFlags(DEFAULT_CONFIG), storage: { status: "not-opened" }, cwd };
}

/** Layer files that supplied at least one effective setting, in precedence order. */
function configLayers(sources: LoadedConfig["sources"]): ConfigLayerName[] {
  const present = new Set<ConfigLayerName>(Object.values(sources));
  return (["global", "project", "session"] as const).filter((layer) => present.has(layer));
}

/**
 * One startup warning for invalid configuration, or undefined when every layer was valid.
 * An invalid layer is discarded whole by resolution; name the rejected field and the next
 * action here, so the fallback never reads as the configured choice. The untrusted-project
 * notice is excluded: an ignored project file is expected, not an invalid value.
 */
function configWarning(diagnostics: readonly ConfigDiagnostic[]): string | undefined {
  const shown = diagnostics.filter((d) => d.code !== "untrusted");
  if (shown.length === 0) return undefined;
  const parts = shown.map((d) => `${d.layer} config${d.path === "" ? "" : ` ${d.path}`}: ${d.message}`);
  return `Invalid configuration; layer discarded. ${parts.join("; ")}. Fix the value and restart; the config file was not changed and defaults stay in effect.`;
}

/** The effective configuration this session resolved; absent until a session start read it. */
function configStateOf(state: SessionState): DoctorConfigState | undefined {
  if (state.loaded === undefined) {
    return undefined;
  }
  // Discarded layers name only layer, field path and code: never the supplied value or the
  // diagnostic message, so an invalid selection cannot echo what was removed.
  const discardedConfig = state.loaded.diagnostics
    .filter((d) => d.code !== "untrusted")
    .map((d) => `${d.layer} config${d.path === "" ? "" : ` ${d.path}`} (${d.code})`);
  return {
    config: state.config,
    layers: configLayers(state.loaded.sources),
    projectTrusted: state.loaded.projectTrusted,
    ...(discardedConfig.length === 0 ? {} : { discardedConfig }),
  };
}

/** This session's retained measurements; absent when telemetry never started a recorder. */
function telemetryStateOf(state: SessionState): DoctorTelemetryState | undefined {
  const measurements = state.measurements;
  if (measurements === undefined) {
    return undefined;
  }
  return {
    events: measurements.events,
    ...(measurements.omitted === 0 ? {} : { omitted: measurements.omitted }),
  };
}

/**
 * Store state plus the schema version and warnings of the database that actually exists. The
 * schema is read only when this session opened the store, so a store that is off or unavailable is
 * never opened by a diagnostic.
 */
function storageStateOf(state: SessionState): DoctorStorageState {
  const store = state.store;
  if (state.storage.status !== "opened" || store === undefined) {
    return state.storage;
  }
  const schema = readStoreSchema(store.paths.database);
  if (schema === undefined) {
    return state.storage;
  }
  return { ...state.storage, schemaVersion: schema.schemaVersion, warnings: schema.warnings };
}

/** Any gate arm that emits telemetry; with none on there is nothing to measure. */
function emitsEvents(config: Config): boolean {
  return config.features.explore || config.features.recall || config.features.outputShaping;
}

/** The recall service exists for the adapter only when the recall arm is on. */
function recallServiceOf(state: SessionState): RecallService | undefined {
  return state.features.recall === true ? state.store?.service : undefined;
}

function sessionIdOf(ctx: SessionContextLike): string {
  try {
    const id = ctx.sessionManager?.getSessionId?.();
    return typeof id === "string" && id.length > 0 ? id : "session-unknown";
  } catch {
    return "session-unknown";
  }
}

function branchIdOf(ctx: SessionContextLike): string {
  // F02/S42: Pi exposes no stable branch id and `getLeafId()` moves on every append;
  // the root entry of `getBranch()` is stable for this conversation branch. The leaf is
  // only a fallback for managers without `getBranch`. Clearing on compact/tree/session
  // start (below) plus registry generations (F15) keep evidence off abandoned branches.
  try {
    const rootId = ctx.sessionManager?.getBranch?.()?.[0]?.id;
    if (typeof rootId === "string" && rootId.length > 0) return rootId;
    return ctx.sessionManager?.getLeafId?.() ?? "main";
  } catch {
    return "main";
  }
}

/** Project configuration is only read when the host trusts the project; unknown means no. */
function projectTrusted(ctx: SessionContextLike): boolean {
  try {
    return ctx.isProjectTrusted?.() === true;
  } catch {
    return false;
  }
}

/** The model the host reports for this session, in the shape the profile resolver accepts. */
function modelSignalOf(ctx: SessionContextLike): ModelSignal | undefined {
  const model = ctx.model;
  if (typeof model !== "object" || model === null) {
    return undefined;
  }
  const provider = typeof model.provider === "string" && model.provider.length > 0 ? model.provider : undefined;
  const modelId = typeof model.id === "string" && model.id.length > 0 ? model.id : undefined;
  if (provider === undefined && modelId === undefined) {
    return undefined;
  }
  return { ...(provider === undefined ? {} : { provider }), ...(modelId === undefined ? {} : { modelId }) };
}

/**
 * Reads what the running host says about this session: the integration mode it actually shows, the
 * overlay and child provenance, and the role and model profile the policy resolvers select. A host
 * that cannot answer is reported as unknown by the adapter itself; a read that throws leaves the
 * session with no compatibility lines rather than failing the start.
 *
 * The pre-registration gate's decision travels with it, so a configured `replacement` that the gate
 * declined is explained instead of looking like a session that simply did nothing (ADR-0012).
 */
function compatibilityOf(
  pi: Pick<ExtensionAPI, "getAllTools">,
  ctx: SessionContextLike,
  config: Config,
  home: string,
  replacement: ReplacementGateReport | undefined,
): CompatibilityReport | undefined {
  try {
    const model = modelSignalOf(ctx);
    return readCompatibilityReport({
      host: pi,
      config,
      cwd: ctx.cwd,
      home,
      ...(replacement === undefined ? {} : { replacement }),
      ...(model === undefined ? {} : { signal: { model } }),
    });
  } catch {
    return undefined;
  }
}

/**
 * The replacement plan for this process, decided once while extensions load — the only moment a
 * same-name registration can be made, and the only moment the environment gate can prevent the
 * load-time abort it exists for (ADR-0012, decision 2).
 *
 * `integration.mode` and `integration.replaceTools` are startup-only settings, and a project file
 * may never change who owns a tool (`contracts/config.ts`), so reading them without the project
 * layer here cannot disagree with the configuration the session later resolves.
 */
function replacementPlanAtLoad(agentDir: () => string): ReplacementRegistrationPlan {
  try {
    const loaded = loadConfig({ agentDir: agentDir(), cwd: process.cwd(), projectTrusted: false });
    return planReplacementRegistration(loaded.config.integration, process.env);
  } catch {
    // A configuration that cannot be read proves no mode, so nothing is registered.
    return { mode: "augmented", requested: [], registered: [], skipped: [], hiddenRequested: [], hidden: [], hiddenSkipped: [] };
  }
}

/**
 * The structural provider this session composes, by `providers.structural`:
 * - `cie` (the shipped default): the first-party CIE provider serves through this
 *   session's CIE index manager (`cieIndexManagerFor`: lazy, shared across the per-call
 *   providers a session composes, content-addressed store at the indexer's env/cache default;
 *   `synchronize` is a manifest refresh reusing stored facts, no process spawn). No fallback
 *   structural provider is injected; a terminal CIE outcome stays the honest typed outcome,
 *   and retrieval's textual fallback answers from there.
 * - `none`: no structural provider.
 *
 * Exported for composition tests; the session state is the only input. The lazy-index and
 * sync-before-query options are accepted for call-site compatibility; CIE indexing is
 * governed by its own manager, so they do not change this composition.
 */
export function structuralProviders(
  state: SessionState,
  _allowLazyIndex = true,
  _syncBeforeQuery?: boolean,
  onContextEngineCall?: (info: ContextEngineCallInfo) => void,
): StructuralProvider | undefined {
  if (state.config.providers.structural === "none") {
    return undefined;
  }
  // Production search/explore reach CIE only through the Context Engine adapter: it derives
  // the plan for each structural call from the call's role/profile/deadline and runs the
  // returned CIE evidence through the verification gate against current bytes. Supported
  // evidence is delegated byte-identical; contradicted evidence is downgraded honestly.
  // F01: reuse one inner CIE provider (and its caches) per session manager
  // instead of recreating it per composition; only the lightweight Context
  // Engine wrapper below is per-call, so per-call callbacks still apply. A
  // closed manager is replaced by `cieIndexManagerFor`, and the mismatch
  // rebuilds the inner provider over the fresh manager.
  const cieManager = cieIndexManagerFor(state);
  if (state.cieProvider === undefined || state.cieProviderManager !== cieManager) {
    state.cieProvider = createCodeIntelligenceProvider({
      // ADR-0018: the fielded lexical/comment prototype rides the same gate-off byte
      // parity as the provider default; only an explicit `true` reaches explanatory queries.
      fieldedLexical: state.config.features.fieldedLexical === true,
      indexManager: cieManager,
      // The composition seam's providers are normally discarded per call without `close()`,
      // so the session release below is the authoritative cleanup. An explicit provider
      // `close()` (the seam's only cleanup) closes the shared manager, and the next
      // composition lazily recreates one over the persisted store (`cieIndexManagerFor`)
      // plus a fresh inner provider (manager mismatch above).
      closeIndexManager: true,
    });
    state.cieProviderManager = cieManager;
  }
  const composed = withContextEngineStructuralProvider(
    state.cieProvider,
    {
      verifySourceRangeFor: (ctx) => (req) =>
        verifySourceRange(ctx, {
          workspaceId: ctx.workspace.id,
          relativePath: req.relativePath,
          contentHash: req.expectedContentHash ?? "",
          startLine: req.startLine,
          endLine: req.endLine,
          ...(req.symbol === undefined ? {} : { symbol: req.symbol }),
        }),
      ...(onContextEngineCall === undefined ? {} : { onContextEngineCall }),
      // Slice 3: with `features.staticAnalysis` on, the gate widens to labelled claims fed
      // by captured diagnostics/test outcomes. Gate off: the option is absent and the
      // shipped structural wrapper (hash-bearing claims only) is byte-identical.
      ...(state.config.features.staticAnalysis === true
        ? {
            widenedClaimGate: {
              diagnostics: () =>
                capturedStoreFor(state).diagnostics().map((d) => ({
                  ...(d.file === undefined ? {} : { file: d.file }),
                  ...(d.range === undefined ? {} : { range: { startLine: d.range.startLine, endLine: d.range.endLine } }),
                  severity: d.severity,
                  code: d.code,
                  message: d.message,
                  source: d.source,
                })),
              testOutcomes: () => capturedStoreFor(state).testOutcomes(),
              maxClaims: 200,
            },
          }
        : {}),
    },
  );
  // ADR-0020/0022 seam: the provider bundle type the tools spread into retrieval
  // (`ExploreProviderBundle`) has no field for these gates yet, so the flags ride
  // the structural provider object itself; retrieval reads them only when the
  // matching `features.testIntelligence` / `features.semanticIntelligence` gate is
  // on. Gate off: no properties are added and the composed provider is untouched.
  if (state.config.features.testIntelligence === true || state.config.features.semanticIntelligence === true) {
    Object.assign(composed, {
      ...(state.config.features.testIntelligence === true ? { testIntelligence: true } : {}),
      ...(state.config.features.semanticIntelligence === true ? { semanticIntelligence: true } : {}),
    });
  }
  return composed;
}

/**
 * This session's Verification Context store (ADR-0021), created on first gate-on
 * use. Returns `undefined` while `features.verificationContext` is off, so no
 * store is ever constructed for a gate-off session.
 */
export function verificationStoreFor(state: SessionState): VerificationContextStore | undefined {
  if (state.config.features.verificationContext !== true) return undefined;
  state.verificationContext ??= createVerificationContextStore();
  return state.verificationContext;
}

/**
 * Captures one already-produced Bash result into the session Verification Context
 * store (ADR-0021). Gate off (or released session): records nothing and returns
 * `undefined`. This executes nothing, skips nothing and rewrites nothing; raw
 * output is never retained by the store, only its availability and exit summary.
 */
export function recordBashVerification(state: SessionState, facts: BashFacts): VerificationRecord | undefined {
  if (state.config.features.verificationContext !== true || state.released === true) return undefined;
  const store = verificationStoreFor(state);
  if (store === undefined) return undefined;
  const input = verificationRecordFromBashResult(
    {
      command: facts.command,
      ...(facts.exitCode !== undefined ? { exitCode: facts.exitCode } : {}),
      ...(facts.spilled ? { outputOmitted: true } : { output: facts.capturedText }),
      ...(facts.truncated === true ? { truncated: true } : {}),
    },
    { workspace: state.cwd, provider: "bash" },
  );
  return input !== undefined ? store.record(input) : undefined;
}

/**
 * This session's CIE index manager, created once per session state: construction is lazy —
 * the indexer's defaults resolve the store path (`PI_CIE_INDEX_STORE`, else
 * `$XDG_CACHE_HOME`/`~/.cache` + `pi-code-intelligence/cie-index.db`) but nothing opens,
 * no timer or watcher starts until the first search/synchronize. A manager an explicit
 * provider `close()` already closed is replaced here, never reused, so a closed manager can
 * never poison a later call in the same session; the replacement reopens the same persisted
 * store. `releaseSession` owns the definitive close at shutdown/reload.
 */
function cieIndexManagerFor(state: SessionState): CieIndexManager {
  if (state.cieIndexManager === undefined || state.cieIndexManager.status().closed) {
    // `watch: true` starts an `fs.watch` per workspace when the manager first
    // refreshes it (still lazy: nothing at construction); the manager's
    // close (session release / provider close) tears the watchers down.
    state.cieIndexManager = createCieIndexManager({ watch: true });
  }
  return state.cieIndexManager;
}

function textualProviders(config: Config): TextSearchProvider | undefined {
  return config.providers.textual === "ripgrep" ? createRipgrepProvider() : undefined;
}

/**
 * Opens the session: reads configuration and, when `features.recall` or a telemetry-emitting arm
 * is on, opens the one session store. Recall is registered only when its arm is on, so a store
 * opened for measurement never captures output. A store that cannot open is reported, not retried,
 * and leaves every tool result untouched.
 */
async function openSession(
  ctx: SessionContextLike,
  agentDir: string,
  now?: () => number,
): Promise<SessionState> {
  const trusted = projectTrusted(ctx);
  const loaded = loadConfig({ agentDir, cwd: ctx.cwd, projectTrusted: trusted });
  const state: SessionState = {
    config: loaded.config,
    features: gateFlags(loaded.config),
    storage: { status: "not-opened" },
    loaded: { sources: loaded.sources, diagnostics: loaded.diagnostics, projectTrusted: trusted },
    cwd: ctx.cwd,
  };
  if (loaded.config.features.autoTest === true) {
    try {
      const opened = openAutotestStore({ agentDir });
      if (opened.status === "opened") state.autotest = opened.store;
    } catch {
      // An auto-test store that cannot open leaves the feature fail-open for this session.
    }
  }
  const telemetryRequested = loaded.config.telemetry.enabled && emitsEvents(loaded.config);
  if (!loaded.config.features.recall && !telemetryRequested) {
    if (loaded.config.telemetry.enabled) {
      // Response telemetry needs no store: with telemetry on but no emitting tool arm, the
      // session recorder retains events in memory only (bounded), so `doctor` can report this
      // session's provider responses without opening a database nobody asked a tool to use.
      const measurements = createMemoryTelemetrySink({ max: DOCTOR_METRICS_MAX_EVENTS });
      state.measurements = measurements;
      const memorySessionId = sessionIdOf(ctx);
      state.telemetry = createTelemetryRecorder({
        sink: {
          write: (event): void => {
            if (!state.released) {
              measurements.write(event);
            }
          },
        },
        enabled: true,
        includeSource: loaded.config.telemetry.includeSource,
        includePrompts: loaded.config.telemetry.includePrompts,
        runId: memorySessionId,
        sessionId: memorySessionId,
        workspaceRoot: ctx.cwd,
        ...(now === undefined ? {} : { now }),
      });
    }
    return state;
  }

  // One session store serves both readers: recall reads tool results, telemetry appends events.
  const opened = await openRecallRuntime({
    agentDir,
    cwd: ctx.cwd,
    sessionId: sessionIdOf(ctx),
    branchId: branchIdOf(ctx),
    config: loaded.config,
  });
  if (opened.status !== "opened") {
    return {
      ...state,
      storage: { status: "unavailable", reason: opened.reason },
    };
  }

  state.store = opened.runtime;
  state.storage = { status: "opened" };
  if (telemetryRequested) {
    // One recorder, two readers: the store keeps the rows, `doctor` summarizes the retained events.
    state.measurements = createMemoryTelemetrySink({ max: DOCTOR_METRICS_MAX_EVENTS });
    state.telemetry = openTelemetry(
      loaded.config,
      opened.runtime,
      sessionIdOf(ctx),
      ctx.cwd,
      () => state.released === true,
      state.measurements,
      now,
    );
  }
  return state;
}

/**
 * The session's recorder writes to the existing `telemetry_events` table: one sink, no second
 * metrics path. The Pi session is the run this adapter can observe; a benchmark runner injects its
 * own recorder instead of calling this composition.
 *
 * `measurements` is the same event stream, retained in memory up to a bound so `doctor` can
 * summarize this session without a second query path into the store.
 */
function openTelemetry(
  config: Config,
  runtime: RecallRuntime,
  sessionId: string,
  cwd: string,
  released: () => boolean,
  measurements: MemoryTelemetrySink,
  now?: () => number,
): TelemetryRecorder {
  const sink = createRepositoryTelemetrySink(runtime.storage.telemetry, {
    scope: { workspaceId: runtime.scope.workspaceId, sessionId: runtime.scope.sessionId },
  });
  return createTelemetryRecorder({
    // A call can outlive its session: once released, its measurement is dropped here instead of
    // being written into the store that session already closed. The call reports its own result.
    sink: {
      write: (event): void => {
        if (!released()) {
          sink.write(event);
          measurements.write(event);
        }
      },
    },
    enabled: config.telemetry.enabled,
    includeSource: config.telemetry.includeSource,
    includePrompts: config.telemetry.includePrompts,
    runId: sessionId,
    sessionId,
    workspaceRoot: cwd,
    ...(now === undefined ? {} : { now }),
  });
}

/**
 * Read-only explore diagnostics: the flag alone. Doctor never probes the structural
 * provider and never triggers indexing from a read-only diagnostic.
 */
async function exploreState(box: SessionBox): Promise<DoctorExploreState> {
  return { enabled: box.state.features.explore === true };
}

/**
 * Releases what a session start opened. A start that arrives without a preceding shutdown (a
 * reload in the same process) must not abandon the open store: only resources this session opened
 * are closed, and the ephemeral bytes are purged exactly as a shutdown purges them (W-03).
 */
async function releaseSession(box: SessionBox): Promise<void> {
  const cieIndexManager = box.state.cieIndexManager;
  try {
    // Everything the recorder still holds is written before the store closes.
    box.state.telemetry?.flush();
  } catch {
    // A measurement that cannot be written is lost, never a release failure.
  }
  // From here on the store is going away: a call still in flight writes no measurement into it.
  box.state.released = true;
  try {
    // This session's CIE manager only: its own timers/watchers/store connection close here
    // (in-flight refreshes settle as cancelled inside the manager). The store file itself
    // persists, so the next session's manager reuses the committed facts. Another session
    // sharing the same store path keeps its own manager untouched.
    await cieIndexManager?.close();
  } catch {
    // A CIE store that cannot be closed is left to the OS; its facts are already committed.
  }
  box.state.cieIndexManager = undefined;
  box.state.cieProvider = undefined;
  box.state.cieProviderManager = undefined;
  try {
    box.state.store?.close();
  } catch {
    // The session is ending; a store that already failed to close needs no second attempt.
  }
  try {
    box.state.autotest?.close();
  } catch {
    // Same release rule for the durable auto-test store.
  }
  box.state = idleState();
}

/**
 * The plan for one tool call (A-11): the host's tool allowlist, read once and validated, plus the
 * providers this session composes and the role/profile the call is recorded under. Everything the
 * call uses later is captured here from the session that authorized it, so a reload during the call
 * can neither widen nor swap them; unknown means denied. Shared by every tool this package
 * registers, so one call cannot be authorized differently from another.
 *
 * Only direct `explore` calls allow bounded lazy index preparation. Hooks and replacements
 * keep their previous behavior. CIE indexing is governed by its own lazy manager; a terminal
 * CIE outcome is reported honestly and retrieval's textual fallback answers from there.
 */
function authorizationPlan(
  state: SessionState,
  host: Pick<ExtensionAPI, "getActiveTools">,
  options: {
    readonly lazyIndex: boolean;
    readonly syncBeforeQuery?: boolean;
    readonly onContextEngineCall?: (info: ContextEngineCallInfo) => void;
  },
): ExplorePlan {
  const read = readActiveTools(host);
  if (read.status === "unknown") {
    return { status: "denied", denial: { code: "authorization-unknown", reason: read.detail } };
  }
  // Documentation and configuration are composed only while their own flag is on: with it off no
  // provider is constructed, no discovery runs and the published surface stays the shipped one.
  const knowledge = state.config.features.knowledgeRetrieval === true ? createKnowledgeProvider() : undefined;
  return {
    status: "authorized",
    tools: Object.freeze([...read.tools]),
    providers: {
      structural: structuralProviders(state, options.lazyIndex, options.syncBeforeQuery, options.onContextEngineCall),
      textual: textualProviders(state.config),
      ...(knowledge === undefined ? {} : { knowledge }),
      lazyIndex: options.lazyIndex,
      ...(options.lazyIndex ? { lazyIndexMs: EXPLORE_LAZY_INDEX_MS } : {}),
    },
    defaults: { role: state.config.roles.default, modelProfile: state.config.modelProfiles.default },
  };
}

/**
 * The `search` plan: the same single read authorization as `explore`, without lazy-index
 * preparation, gated by search's own flag (`features.search`, on by default). A host that does
 * not report its active tools is denied by `authorizationPlan` exactly as explore is; the flag
 * check only ever denies.
 */
function searchPlan(
  state: SessionState,
  host: Pick<ExtensionAPI, "getActiveTools">,
  onContextEngineCall?: (info: ContextEngineCallInfo) => void,
): ExplorePlan {
  if (state.config.features.search !== true) {
    return {
      status: "denied",
      denial: { code: "feature-off", reason: "the search arm is off in this session; no backend call was made" },
    };
  }
  return authorizationPlan(state, host, { lazyIndex: false, syncBeforeQuery: false, onContextEngineCall });
}

/**
 * The `explore` plan: the same authorization, denied while its own arm is off. The arm is explore's
 * alone, so the other replacements are authorized by `authorizationPlan` directly.
 */
function explorePlan(
  state: SessionState,
  host: Pick<ExtensionAPI, "getActiveTools">,
  onContextEngineCall?: (info: ContextEngineCallInfo) => void,
): ExplorePlan {
  if (state.features.explore !== true) {
    return {
      status: "denied",
      denial: { code: "feature-off", reason: "the explore arm is off in this session; no backend call was made" },
    };
  }
  return authorizationPlan(state, host, { lazyIndex: true, onContextEngineCall });
}

export function registerCodeIntelligence(pi: ExtensionAPI, options: RegisterOptions = {}): void {
  const agentDir = options.agentDir ?? getAgentDir;
  const box: SessionBox = { state: idleState() };
  /**
   * Same-name replacement, decided before anything else registers (ADR-0012). With the default
   * `augmented` mode this asks no question and registers nothing, so the shipped surface is
   * unchanged; a declined gate prints its reason and leaves the host's own tools in place.
   */
  const replacement = replacementPlanAtLoad(agentDir);
  if (replacement.gate?.status === "declined") {
    process.stderr.write(
      `${replacementGateDiagnostic(replacement.gate, [...replacement.requested, ...replacement.hiddenRequested])}\n`,
    );
  }
  const gateReport = replacementGateReport(replacement);

  // Evidence a native mutation invalidates: the resolution cache `explore` reads on every call.
  // Nothing here re-indexes or starts a process; the next `explore` re-checks its provider.
  const mutations = createMutationTracker();
  // Slice 2: in-memory fingerprint-keyed project-context cache for this registration;
  // cleared at session boundaries below. No storage is added.
  const projectContextCache = createProjectContextCache();
  // T4: bounded in-memory project-doc index cache for this registration, keyed by
  // (workspace root, git fingerprint); cleared with the project-context cache above.
  const projectDocIndexCache = createProjectDocIndexCache();
  /** Runner for gated production paths: host-injected when supplied, else the shipped bounded runner. */
  const runnerFor = (): CommandRunner => options.commandRunner ?? createCommandRunner();
  /**
   * This session's repository-activity service, created lazily on first gate-on use.
   * Construction runs no git and opens no store (the commit index builds on first
   * search/get); the runner is the same gated-production runner, the default workdir
   * is the session cwd, and the scope guard fails closed outside it. Structured/cutoff
   * seams exist only when the host injected them — never auto-`gh`, never network.
   * Changed symbols stay omitted: no CIE facts are built for an activity call.
   */
  const activityServiceFor = (state: SessionState): ActivityService => {
    state.activityService ??= createActivityService({
      runner: runnerFor(),
      defaultWorkdir: resolve(state.cwd === "" ? "." : state.cwd),
      isWorkdirAllowed: (workdir) => activityWorkdirAllowed(state, workdir),
      ...(options.activityStructuredProvider === undefined ? {} : { structured: options.activityStructuredProvider }),
      ...(options.activityCutoff === undefined ? {} : { cutoff: options.activityCutoff }),
    });
    return state.activityService;
  };
  // T2: the bounded verification nudge's episode state. Pure data until the augmentation
  // arm enables its handlers at session start; resetting it registers nothing.
  const verificationNudge = createVerificationNudgeState();
  // T1 (adaptive-retry-guidance): the retry-loop episode state, same arm and same lazy moment.
  const retryNudge = createRetryNudgeState();
  const autoTestController = createAutoTestController({
    enabled: () => box.state.config.features.autoTest === true,
    trusted: () => box.state.loaded?.projectTrusted === true,
    store: () => box.state.autotest,
    cwd: () => box.state.cwd,
    policy: () => box.state.config.autotest,
  });
  const deliveredFunctions = createDeliveredFunctions();
  const readSnapshots = createReadSnapshots();
  // ADR-0016 B: the session evidence registry over the delivered/read keys above. Session-
  // scoped and bounded; cleared with them on compaction, session start/shutdown and tree
  // navigation, and consulted by `read` only while `features.contextReuse` is on.
  const evidenceRegistry = createEvidenceRegistry();
  /** Tool call ids a nested call (codemode script) issued, tracked from the host's own events. */
  const nestedToolCallIds = new Set<string>();
  pi.on("tool_execution_start", (event: unknown) => {
    const fields = event as { toolCallId?: unknown; parentToolCallId?: unknown } | undefined;
    if (
      typeof fields?.toolCallId === "string" &&
      typeof fields?.parentToolCallId === "string" &&
      fields.parentToolCallId.length > 0
    ) {
      nestedToolCallIds.add(fields.toolCallId);
    }
    return undefined;
  });
  pi.on("tool_execution_end", (event: unknown) => {
    const fields = event as { toolCallId?: unknown; parentToolCallId?: unknown } | undefined;
    if (typeof fields?.toolCallId === "string" && typeof fields?.parentToolCallId === "string") {
      nestedToolCallIds.delete(fields.toolCallId);
    }
    return undefined;
  });
  /**
   * Provider-response probe (local telemetry): pinned Pi 1.10 streams assistant responses as
   * `turn_start` -> `message_start` -> `message_update`* -> `message_end`, and the final
   * message carries `usage` (tokens, catalog/provider cost) plus its request `timestamp`.
   * The probe reads only those numbers and timestamps: never content, tool arguments or error
   * text, and it makes no provider or network call of its own. One response records exactly
   * once at `message_end`; a response whose start was never observed records nothing, and a
   * session swap, tree navigation or shutdown abandons the unfinished probe silently.
   */
  /**
   * Whether one partial content block already carries actual content — non-empty text or
   * thinking, or a tool call with an id, name or argument keys. Only shapes and lengths are
   * inspected; no argument or text value is ever read into a record.
   */
  const blockHasActualContent = (block: unknown): boolean => {
    if (typeof block !== "object" || block === null || Array.isArray(block)) {
      return false;
    }
    const fields = block as Record<string, unknown>;
    const nonEmpty = (value: unknown): boolean => typeof value === "string" && value.length > 0;
    switch (fields["type"]) {
      case "text":
        return nonEmpty(fields["text"]);
      case "thinking":
        return nonEmpty(fields["thinking"]) || nonEmpty(fields["text"]);
      case "toolCall": {
        if (nonEmpty(fields["id"]) || nonEmpty(fields["name"])) {
          return true;
        }
        const args = fields["arguments"];
        return (
          typeof args === "object" &&
          args !== null &&
          !Array.isArray(args) &&
          Object.keys(args).length > 0
        );
      }
      default:
        return false;
    }
  };
  /**
   * Whether a streamed update carries actual first content. A non-empty delta, a non-empty
   * completed text/thinking block, or a completed tool call marks TTFT — as does a `*_start`
   * whose partial already carries a populated block (some providers deliver the tool call at
   * start). An empty block start (the pinned shape, and the aborted-empty case) never does,
   * and neither do `start`, `done` or `error` updates.
   */
  const hasFirstContent = (
    update:
      | {
          type?: unknown;
          delta?: unknown;
          content?: unknown;
          toolCall?: unknown;
          partial?: unknown;
          contentIndex?: unknown;
        }
      | undefined,
  ): boolean => {
    switch (update?.type) {
      case "text_delta":
      case "thinking_delta":
      case "toolcall_delta":
        return typeof update.delta === "string" && update.delta.length > 0;
      case "text_end":
      case "thinking_end":
        return typeof update.content === "string" && update.content.length > 0;
      case "toolcall_end":
        return typeof update.toolCall === "object" && update.toolCall !== null;
      case "text_start":
      case "thinking_start":
      case "toolcall_start": {
        const partial =
          typeof update.partial === "object" && update.partial !== null
            ? (update.partial as { content?: unknown })
            : undefined;
        const blocks = Array.isArray(partial?.content) ? partial.content : [];
        const index =
          typeof update.contentIndex === "number" &&
          Number.isInteger(update.contentIndex) &&
          update.contentIndex >= 0
            ? update.contentIndex
            : undefined;
        const candidates =
          index !== undefined && blocks[index] !== undefined ? [blocks[index]] : blocks;
        return candidates.some(blockHasActualContent);
      }
      default:
        return false;
    }
  };
  interface ResponseProbe {
    recorder: TelemetryRecorder;
    span: TelemetrySpan;
    startedAtMs: number;
    turnStartedAtMs?: number;
    firstTokenAtMs?: number;
  }
  let responseSequence = 0;
  let pendingTurnStartedAtMs: number | undefined;
  let activeResponse: ResponseProbe | undefined;
  const finiteMs = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
  const responseRecorder = (): TelemetryRecorder | undefined => {
    const state = box.state;
    if (state.config.telemetry.enabled !== true || state.released === true) {
      return undefined;
    }
    return state.telemetry?.enabled === true ? state.telemetry : undefined;
  };
  const resetResponseProbe = (): void => {
    pendingTurnStartedAtMs = undefined;
    activeResponse?.span.discard();
    activeResponse = undefined;
  };
  const responseMessageOf = (event: unknown): { role?: unknown; timestamp?: unknown; usage?: unknown; stopReason?: unknown } | undefined => {
    const message = (event as { message?: unknown } | undefined)?.message;
    return typeof message === "object" && message !== null
      ? (message as { role?: unknown; timestamp?: unknown; usage?: unknown; stopReason?: unknown })
      : undefined;
  };
  pi.on("turn_start", (event: unknown) => {
    try {
      const recorder = responseRecorder();
      if (recorder === undefined) {
        resetResponseProbe();
        return undefined;
      }
      if (activeResponse !== undefined) {
        activeResponse.span.discard();
        activeResponse = undefined;
      }
      pendingTurnStartedAtMs =
        finiteMs((event as { timestamp?: unknown } | undefined)?.timestamp) ?? recorder.now();
    } catch {
      // A probe that cannot read its own event never reaches the host's stream.
    }
    return undefined;
  });
  pi.on("message_start", (event: unknown) => {
    try {
      const message = responseMessageOf(event);
      if (message?.role !== "assistant") {
        return undefined;
      }
      const recorder = responseRecorder();
      if (recorder === undefined) {
        resetResponseProbe();
        return undefined;
      }
      activeResponse?.span.discard();
      const span = recorder.begin({
        operation: "provider-response",
        callId: `response-${String(++responseSequence)}`,
      });
      activeResponse = span.recording
        ? {
            recorder,
            span,
            startedAtMs: finiteMs(message.timestamp) ?? recorder.now(),
            turnStartedAtMs: pendingTurnStartedAtMs,
          }
        : undefined;
    } catch {
      activeResponse = undefined;
    }
    return undefined;
  });
  pi.on("message_update", (event: unknown) => {
    try {
      const probe = activeResponse;
      if (probe === undefined || probe.firstTokenAtMs !== undefined) {
        return undefined;
      }
      if (responseMessageOf(event)?.role !== "assistant") {
        return undefined;
      }
      const update = (event as {
        assistantMessageEvent?: {
          type?: unknown;
          delta?: unknown;
          content?: unknown;
          toolCall?: unknown;
          partial?: unknown;
          contentIndex?: unknown;
        };
      } | undefined)?.assistantMessageEvent;
      if (hasFirstContent(update)) {
        probe.firstTokenAtMs = probe.recorder.now();
      }
    } catch {
      // Timing is best-effort; the stream itself is never ours to disturb.
    }
    return undefined;
  });
  pi.on("message_end", (event: unknown) => {
    try {
      const probe = activeResponse;
      if (probe === undefined) {
        return undefined;
      }
      activeResponse = undefined;
      pendingTurnStartedAtMs = undefined;
      const message = responseMessageOf(event);
      if (message?.role !== "assistant" || box.state.telemetry !== probe.recorder) {
        probe.span.discard();
        return undefined;
      }
      const usage = sanitizeProviderUsage(message.usage);
      const basisMs = probe.turnStartedAtMs ?? probe.startedAtMs;
      const ttftMs =
        probe.firstTokenAtMs === undefined
          ? undefined
          : Math.max(0, Math.floor(probe.firstTokenAtMs - basisMs));
      const turnDurationMs =
        probe.turnStartedAtMs === undefined
          ? undefined
          : Math.max(0, Math.floor(probe.recorder.now() - probe.turnStartedAtMs));
      let outcome: "ok" | "partial" | "error";
      let outcomeLimitations: string[];
      switch (message.stopReason) {
        case "stop":
        case "toolUse":
          outcome = "ok";
          outcomeLimitations = [];
          break;
        case "length":
          outcome = "partial";
          outcomeLimitations = ["response-length-limit"];
          break;
        case "aborted":
          outcome = "partial";
          outcomeLimitations = ["response-aborted"];
          break;
        case "error":
          outcome = "error";
          outcomeLimitations = ["provider-error"];
          break;
        default:
          outcome = "partial";
          outcomeLimitations = ["response-incomplete"];
      }
      probe.span.end({
        outcome,
        limitations: [
          ...outcomeLimitations,
          ...(usage === undefined
            ? ["provider-usage-unreported"]
            : usage.costSource === "unknown"
              ? ["provider-cost-unreported"]
              : []),
          ...(ttftMs === undefined ? ["ttft-unreported"] : []),
        ],
        // The recorder sanitizes once, from the pinned host fields; `usage` above is only
        // the limitation check, and re-recording it would drop `totalFromProvider`.
        providerUsage: message.usage,
        ttftMs,
        turnDurationMs,
      });
    } catch {
      activeResponse = undefined;
    }
    return undefined;
  });
  const resolveWorkspaceFresh = (cwd: string) =>
    resolveWorkspaceIdentity({ cwd, runner: createCommandRunner() });
  /**
   * The `rewrite` tool's one admission dependency (T2): the current active workspace, resolved
   * fresh on every call through the same canonical resolver the other tools use. It fails
   * closed — feature off, no live session, a host active-tool set that is unknown or does not
   * name `rewrite`, or a call cwd that resolves to any workspace other than this session's all
   * deny before a file is touched. Host project trust is not a condition here: Pi trust gates
   * loading project-local settings and extensions, never tool access, and the feature flag
   * (default on, tighten-only in project layers) is this package's own switch. Execute
   * requires the active membership; registration deliberately does not, because a host can
   * only list a tool after it exists. The captured session state is rechecked after the
   * resolver returns (identity, feature, release and active membership), so a session that
   * ends or reloads while resolution is in flight cannot authorize the call it captured. There
   * is no `process.cwd()` fallback: the session cwd comes from the host's session context at
   * `session_start`, and an idle or released session has none.
   */
  const rewriteTool = createRewriteTool({
    activeWorkspace: async (cwd?: string) => {
      const state = box.state;
      const admitted = (): boolean => {
        if (state.config.features.rewrite !== true) return false;
        if (state.released === true) return false;
        const active = readActiveTools(pi);
        return active.status === "known" && active.tools.includes(REWRITE_TOOL_NAME);
      };
      if (!admitted()) return undefined;
      const sessionCwd = state.cwd;
      if (sessionCwd === "") return undefined;
      const requestedCwd = cwd ?? sessionCwd;
      try {
        const [sessionResolution, requestedResolution] =
          requestedCwd === sessionCwd
            ? await Promise.all([resolveWorkspaceFresh(sessionCwd)])
            : await Promise.all([resolveWorkspaceFresh(sessionCwd), resolveWorkspaceFresh(requestedCwd)]);
        // The resolver awaited: a session that ended or reloaded replaced `box.state`, and its
        // captured authority ends with it; re-reading the same state object rechecks the rest.
        if (box.state !== state || !admitted()) return undefined;
        if (sessionResolution.status !== "resolved") return undefined;
        const requested = requestedResolution ?? sessionResolution;
        if (requested.status !== "resolved") return undefined;
        if (requested.workspace.root !== sessionResolution.workspace.root) return undefined;
        if (requested.workspace.id !== sessionResolution.workspace.id) return undefined;
        return requested.workspace;
      } catch {
        return undefined;
      }
    },
    snapshots: readSnapshots,
  });
  const workspaceCache = createWorkspaceResolutionCache({
    resolve: resolveWorkspaceFresh,
    invalidated: () => mutations.take(),
  });

  /**
   * T4 prompt delivery (ADR-0019 P3/P4), called only while `features.projectContext` is on
   * (the gather itself never runs gate-off, so shipped prompt bytes are untouched there):
   * one bounded workspace doc discovery feeds the fingerprint-cached in-memory doc index
   * (lexical search over the user task text when the prompt event carries one — no query is
   * ever fabricated), the deterministic nearest-scope-first rules hierarchy (paths only;
   * full rule text already rides the stable prefix above, so excerpts are delivered only
   * for resolver paths the stable prefix did not already render), and the structural
   * change view over the git changed files this turn already fetched — honest textual
   * fallback, because no CIE facts are built per prompt turn. Rendered through
   * `renderProjectAndChangeAdditions` under a named byte cap.
   */
  async function gatherProjectChangeAdditions(input: {
    readonly ctx: RequestContext;
    readonly fingerprint?: string;
    readonly changedFiles: readonly ChangedFile[];
    readonly stableRulePaths: ReadonlySet<string>;
    readonly taskText?: string;
  }): Promise<string> {
    const change = compareStructuralChanges(input.changedFiles, { maxFiles: 20 });
    const discovered = await discoverProjectDocFiles(input.ctx, {
      includeDotfiles: true,
      maxFiles: 64,
      maxScanEntries: 1000,
      // Same nesting depth the rules provider enforces (max-nested-rule-depth:4):
      // T4 discovery must never deliver a rule the stable prefix deliberately excludes.
      maxDepth: 4,
    });
    if (
      discovered.status === "denied" ||
      discovered.status === "invalid" ||
      discovered.status === "cancelled" ||
      discovered.status === "timeout" ||
      discovered.status === "command-failure" ||
      discovered.status === "not-a-git-repo"
    ) {
      return `Project docs/rules: unavailable (${discovered.status}).\n${renderProjectAndChangeAdditions({ change }, { maxBytes: 1024 })}`;
    }
    const files = discovered.value.files;
    const rootKey = input.ctx.workspace.root;
    let index =
      input.fingerprint === undefined ? undefined : projectDocIndexCache.get(rootKey, input.fingerprint);
    if (index === undefined) {
      index = buildProjectDocIndex(files, {
        maxFiles: 64,
        ...(input.fingerprint === undefined ? {} : { fingerprint: input.fingerprint }),
      });
      if (input.fingerprint !== undefined) projectDocIndexCache.set(rootKey, input.fingerprint, index);
    }
    const resolved = resolveProjectRulesFromDocs(files, { maxRules: 12 });
    const taskText = input.taskText?.trim();
    // Hits on explicit instruction files are dropped: their full text already rides the
    // stable prefix, so a search excerpt of the same file would only duplicate it.
    const resolvedRulePaths = new Set(resolved.rules.map((r) => r.path));
    const docHits = (
      taskText === undefined || taskText === "" ? [] : searchProjectDocIndex(index, taskText, { limit: 3 })
    ).filter((hit) => !resolvedRulePaths.has(hit.path));
    const body = renderProjectAndChangeAdditions(
      { ...(docHits.length > 0 ? { docHits } : {}), change },
      { maxBytes: 640 },
    );
    const hierarchy =
      resolved.rules.length === 0
        ? "Resolved project rules: unknown \u2014 no explicit project instruction files resolved for this scope."
        : `Resolved project rules (nearest-scope-first precedence; full rule text in the stable prefix above; does not override host/system instructions): ${resolved.rules
            .slice(0, 6)
            .map((r) => `${r.path} [${r.authority}; scope:${r.scopeDir === "" ? "." : r.scopeDir}]`)
            .join("; ")}${resolved.rules.length > 6 ? `; +${resolved.rules.length - 6} more (limit max-rules:12)` : ""}`;
    // Resolver paths the stable prefix did not render (e.g. dotfile instruction files)
    // still deliver their first excerpt, bounded — never a second copy of rendered text.
    const novelLines: string[] = [];
    const novelPaths = new Set<string>();
    for (const rule of resolved.rules) {
      if (input.stableRulePaths.has(rule.path) || novelPaths.has(rule.path)) continue;
      novelPaths.add(rule.path);
      novelLines.push(`Resolved rule not in stable prefix: ${rule.path}\n${rule.excerpt.slice(0, 300)}`);
      if (novelLines.length >= 2) break;
    }
    const limits = [
      ...new Set([
        ...(discovered.status === "partial" || discovered.status === "truncated" ? discovered.limits : []),
        ...index.limits,
      ]),
    ].slice(0, 2);
    const limitsLine = limits.length > 0 ? `\nDiscovery limits: ${limits.join("; ")}` : "";
    const noQueryLine =
      taskText === undefined || taskText === ""
        ? "\nProject docs search: skipped \u2014 no user task text was available this turn (no query was fabricated)."
        : "";
    let text = `${body}\n${hierarchy}${novelLines.length > 0 ? `\n${novelLines.join("\n")}` : ""}${limitsLine}${noQueryLine}`;
    if (Buffer.byteLength(text, "utf8") > 2048) {
      text = `${Buffer.from(text, "utf8").subarray(0, 2024).toString("utf8")}\n\u2026[truncated]`;
    }
    return text;
  }

  /**
   * Slice 2 prompt delivery: bounded stable-prefix project rules for this turn, gathered
   * through the existing project provider (injected runner) behind the fingerprint cache.
   * Only called while `features.projectContext` is on; any failure renders one honest
   * unavailable line (or `undefined` when the workspace cannot be resolved).
   */
  async function gatherProjectRulesForPrompt(input: {
    readonly taskText?: string;
    readonly cwd: string;
    readonly role: string;
    readonly modelProfile: string;
    readonly sessionId?: string;
    readonly branchId?: string;
    readonly tools: readonly string[];
    readonly signal: AbortSignal;
    readonly deadlineMs: number;
  }): Promise<string | undefined> {
    try {
      const resolution = await workspaceCache.resolve(input.cwd);
      if (resolution.status !== "resolved") return undefined;
      const workspace = resolution.workspace;
      const runner = runnerFor();
      const ctx: RequestContext = {
        workspace,
        sessionId: input.sessionId ?? "session-unknown",
        branchId: input.branchId ?? "main",
        callId: "project-context",
        role: input.role,
        modelProfile: input.modelProfile,
        authorizedScope: { readRoots: [workspace.root], allowedTools: [...input.tools], policyVersion: "project-context:slice2" },
        deadlineMs: input.deadlineMs,
        signal: input.signal,
      };
      const detailed = await gitFingerprintDetailed(runner, { workspaceRoot: workspace.root, signal: input.signal });
      const fingerprint = detailed.fingerprint;
      const provider = withProjectContextCache(createProjectContextProvider(runner), projectContextCache, async () => fingerprint);
      const outcome = await provider.discoverProjectRules(ctx, { maxFiles: 12 });
      if (outcome.status === "ok" || outcome.status === "partial" || outcome.status === "truncated" || outcome.status === "no-matches") {
        if (box.state.loaded?.projectTrusted !== true) {
          // Repository docs are untrusted content in an unapproved workspace: never inject them as
          // authoritative project rules/instructions.
          return "Project rules: unavailable — workspace is not trusted; repository docs were not injected as instructions.";
        }
        // The stable prefix is for project rules/instructions only; generic README/docs
        // excerpts remain discoverable on demand through the docs search below and never
        // consume the per-turn stable prefix. Project-rule files keep their full excerpt.
        const stableRuleDocs = outcome.value.items.filter((doc) => doc.kind === "project-rules");
        const rulesText = renderStablePrefixRules(stableRuleDocs, fingerprint === undefined ? {} : { fingerprint });
        // Slice 2 production delivery of ecosystem discovery + changed-file
        // diff (honest textual fallback in the prompt path: no CIE facts are
        // built for a prompt turn, so no symbol identity is ever claimed).
        // Slice 3: with `features.staticAnalysis` also on, the detected lint
        // command (only lint; build/test are never auto-run) runs bounded
        // through the same runner and its labelled evidence joins the block.
        let extra = "";
        try {
          const diffOutcome = await provider.diffSummary(ctx, { maxFiles: 20 });
          const changedFiles =
            diffOutcome.status === "ok" || diffOutcome.status === "partial" || diffOutcome.status === "truncated" || diffOutcome.status === "no-matches"
              ? diffOutcome.value.files
              : [];
          const rootEntries = await readdir(workspace.root, { withFileTypes: true }).catch(() => []);
          const pathSet = new Set<string>();
          for (const entry of rootEntries.slice(0, 500)) if (entry.isFile()) pathSet.add(entry.name);
          for (const doc of outcome.value.items) pathSet.add(doc.relativePath);
          for (const file of changedFiles) pathSet.add(file.path);
          // Clean checkouts report no changed files, so committed nested
          // manifests are found by a bounded deterministic walk (never only
          // via the diff); caps are named in the prompt when hit.
          const nestedManifests = await discoverNestedManifestPaths(workspace.root, { signal: input.signal });
          for (const rel of nestedManifests.paths) pathSet.add(rel);
          // JS commands require an actual script: read each present
          // package.json (bounded) and hand discovery its script names.
          // A lockfile alone names only the package manager.
          const packageJsonScripts: Record<string, readonly string[]> = {};
          // Script reads are capped: manifests past the cap stay uninspected
          // and are named as a limit below (never reported as script-absent).
          const MAX_PACKAGE_SCRIPT_MANIFESTS = 8;
          const allPkgManifests = [...pathSet].filter((p) => p === "package.json" || p.endsWith("/package.json")).sort();
          const pkgManifests = allPkgManifests.slice(0, MAX_PACKAGE_SCRIPT_MANIFESTS);
          for (const rel of pkgManifests) {
            try {
              const target = resolve(workspace.root, rel);
              const relCheck = relative(workspace.root, target);
              if (relCheck.startsWith(`..${sep}`) || isAbsolute(relCheck)) continue;
              const info = await lstat(target);
              if (info.isSymbolicLink() || !info.isFile()) continue;
              const buf = await readFile(target);
              if (buf.byteLength > 262_144) continue;
              const parsed: unknown = JSON.parse(buf.toString("utf8"));
              const scripts = (parsed as { scripts?: Record<string, unknown> } | null)?.scripts;
              if (scripts !== null && typeof scripts === "object") {
                packageJsonScripts[rel] = Object.keys(scripts).filter((k) => typeof scripts[k] === "string");
              } else if (parsed !== null && typeof parsed === "object") {
                // Readable manifest with no `scripts` object: inspected, empty.
                packageJsonScripts[rel] = [];
              }
            } catch {
              // Unreadable/unparseable manifest: no scripts are claimed for it.
            }
          }
          const discovery = discoverEcosystems([...pathSet], { packageJsonScripts, manifestDiscoveryLimits: nestedManifests.limits });
          const diff = changedSymbolDiff(changedFiles, { tierForPath: () => "unknown" });
          extra = renderEcosystemAndChangedFiles(discovery, diff);
          if (nestedManifests.limits.length > 0) {
            extra += `\nProject manifest discovery: incomplete (${nestedManifests.limits.join("; ")}); nested manifest limits applied.`;
          }
          if (allPkgManifests.length > pkgManifests.length) {
            extra += `\nPackage manifest script discovery: incomplete (limit max-package-script-manifests:${MAX_PACKAGE_SCRIPT_MANIFESTS}; ${allPkgManifests.length - pkgManifests.length} package.json manifest(s) uninspected); a script in an uninspected package manifest cannot be ruled out.`;
          }
          if (rootEntries.length > 500) {
            extra += `\nProject root scan: incomplete (limit max-root-entries:500; ${rootEntries.length - 500} root entr${rootEntries.length - 500 === 1 ? "y" : "ies"} omitted from the root listing); nested manifest discovery limits above still apply.`;
          }
          // Executing a project-configured/detected command is gated on host
          // workspace trust (captured at session start via `projectTrusted`):
          // no project-config command runs in an untrusted workspace.
          if (box.state.config.features.staticAnalysis === true && box.state.loaded?.projectTrusted === true) {
            const lint = detectedCommand(discovery, "lint");
            if (lint.status === "detected" && lint.argv !== null && lint.argv.length > 0) {
              // A nested package's script runs in its own package directory; a bare
              // root invocation would run a script that does not exist there.
              const lintCwd =
                lint.cwd !== undefined && lint.cwd !== "" && !lint.cwd.split("/").includes("..")
                  ? join(workspace.root, lint.cwd)
                  : workspace.root;
              const produced = await produceFromConfiguredCommand({
                argv: lint.argv,
                cwd: lintCwd,
                runner,
                format: "auto",
                timeoutMs: Math.min(30_000, Math.max(100, Math.floor(input.deadlineMs) || 100)),
                signal: input.signal,
                workspaceRoot: workspace.root,
              });
              capturedStoreFor(box.state).record(produced);
              extra += `\n${renderStaticEvidenceLines(produced).join("\n")}`;
            }
          }
          // T4: bounded doc-index/rules/change additions over the changed files this
          // turn already fetched; its own failure degrades to one honest line and
          // never costs the ecosystem/rules text above.
          try {
            const additions = await gatherProjectChangeAdditions({
              ctx,
              ...(fingerprint === undefined ? {} : { fingerprint }),
              changedFiles,
              stableRulePaths: new Set(stableRuleDocs.map((d) => d.relativePath)),
              ...(input.taskText === undefined ? {} : { taskText: input.taskText }),
            });
            extra += `\n${additions}`;
          } catch {
            extra += "\nProject/Change context additions (ADR-0019; additional context only)\nProject/Change context: unavailable (documentation/rule/change discovery could not complete this turn).";
          }
        } catch {
          extra = "Project ecosystem: unavailable (discovery/diff could not complete this turn).";
        }
        const fingerprintLine = fingerprint === undefined && detailed.limits.length > 0 ? `\nFingerprint: incomplete (${detailed.limits.join("; ")}); rules gathered uncached this turn.` : "";
        const discoveryLimits = outcome.status === "partial" || outcome.status === "truncated" ? outcome.limits : [];
        const discoveryLimitsLine = discoveryLimits.length > 0 ? `\nProject rules: incomplete (${discoveryLimits.join("; ")}); discovery limits applied.` : "";
        return `${rulesText}\n${extra}${fingerprintLine}${discoveryLimitsLine}`;
      }
      return `Project rules (stable prefix; durable before volatile)\nProject rules: unavailable (${outcome.status}).`;
    } catch {
      return undefined;
    }
  }

  /**
   * Slice 6 prompt delivery: advisory memory reads through the host-injected client only,
   * behind `features.memoryContext`. Gate off ⇒ the boundary never consults a client; no
   * client ⇒ no text (doctor names it unavailable). Writes are off at the boundary itself.
   */
  async function gatherMemoryForPrompt(input: {
    readonly taskText?: string;
    readonly cwd: string;
    readonly signal: AbortSignal;
    readonly deadlineMs: number;
  }): Promise<string | undefined> {
    const boundary = createMemoryBoundary(options.memoryClient ?? null, {
      enabled: box.state.config.features.memoryContext === true,
    });
    if (!boundary.enabled || !boundary.clientInjected) return undefined;
    const outcome = await boundary.gather({
      ...(input.taskText === undefined ? {} : { query: input.taskText }),
      signal: input.signal,
      timeoutMs: input.deadlineMs,
    });
    return outcome.status === "applied" ? outcome.text : undefined;
  }

  /**
   * Slice 7 prompt delivery: consume the host-supplied handoff bundle only after re-verifying
   * worktree identity + revision (HEAD/dirty fingerprint) and per-span content hashes against
   * this session. Mismatch records re-retrieve/rejected for doctor and delivers nothing.
   */
  async function gatherHandoffForPrompt(input: {
    readonly cwd: string;
    readonly signal: AbortSignal;
    readonly deadlineMs: number;
  }): Promise<string | undefined> {
    const bundle = options.handoffBundle?.();
    if (bundle === undefined) {
      box.state.handoff = { status: "omitted" };
      return undefined;
    }
    try {
      const resolution = await workspaceCache.resolve(input.cwd);
      if (resolution.status !== "resolved") {
        box.state.handoff = { status: "unavailable" };
        return undefined;
      }
      const workspace = resolution.workspace;
      const runner = runnerFor();
      const dirty = await gitFingerprint(runner, { workspaceRoot: workspace.root, signal: input.signal });
      let realRoot: string | undefined;
      const readInside = async (relativePath: string): Promise<Buffer | undefined> => {
        const target = resolve(workspace.root, relativePath);
        const rel = relative(workspace.root, target);
        if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) return undefined;
        try {
          // Real-path containment: a workspace-relative symlink whose target
          // resolves outside the root is never read (lexical checks alone
          // would follow it out of the worktree).
          realRoot ??= await realpath(workspace.root);
          const realTarget = await realpath(target);
          const relReal = relative(realRoot, realTarget);
          if (relReal === ".." || relReal.startsWith(`..${sep}`) || isAbsolute(relReal)) return undefined;
          return await readFile(realTarget);
        } catch {
          return undefined;
        }
      };
      // Production re-retrieval: a host-injected retriever wins; otherwise the
      // built-in reread re-reads the referenced files in THIS worktree and
      // verifies each span against current bytes (range in bounds, recorded
      // symbol still present in range) before emitting a fresh span with the
      // current content hash. Deleted/moved symbols are withheld, never
      // re-emitted as verified; producer labels are preserved verbatim
      // (never upgraded) and sender spans are never reused on mismatch.
      // Cross-worktree bundles never reach the retriever (rejected outright).
      const retrieve: HandoffRetriever = options.handoffRetriever ?? createBuiltInRereadRetriever(readInside, workspace.root);
      const outcome = await verifyHandoffBundle(bundle, {
        identity: { id: workspace.id, root: workspace.root, ...(workspace.head === undefined ? {} : { head: workspace.head }) },
        revision: { dirtyFingerprint: dirty ?? "unknown" },
      }, {
        readContentHash: async (relativePath) => {
          const bytes = await readInside(relativePath);
          return bytes === undefined ? undefined : sha256Hex(bytes);
        },
        retrieve,
      });
      if (outcome.status === "re-retrieve") {
        if (outcome.reason === "cross-worktree") {
          box.state.handoff = { status: "rejected", spans: 0 };
          return undefined;
        }
        if (outcome.spans.length > 0) {
          box.state.handoff = { status: "re-retrieved", spans: outcome.spans.length };
          return renderHandoffBundle({ ...bundle, spans: outcome.spans }, 4096, { retrieved: true, reasons: outcome.reasons });
        }
        box.state.handoff = { status: "re-retrieve", spans: 0 };
        return undefined;
      }
      box.state.handoff = { status: "applied", spans: outcome.spans.length };
      if (outcome.spans.length === 0) return undefined;
      return renderHandoffBundle({ ...bundle, spans: outcome.spans });
    } catch {
      box.state.handoff = { status: "unavailable" };
      return undefined;
    }
  }

  /**
   * The prefetch arm's one gather (E03): the session's workspace, the textual provider, and a
   * request context built from what the hook resolved. Nothing here writes, creates an index or
   * reaches the structural provider, so the arm can never spend `explore`'s automatic write. A
   * workspace that cannot be resolved is a reported failure, not an empty result: the operator has
   * to be able to tell "nothing to prefetch" from "prefetch failed".
   */
  async function gatherTaskPrefetch(request: PrefetchTaskRequest): Promise<PrefetchGatherResult> {
    const textual = textualProviders(box.state.config);
    try {
      const resolution = await workspaceCache.resolve(request.cwd);
      if (resolution.status !== "resolved") {
        return prefetchFailure(
          `the workspace of ${request.cwd} cannot be resolved (${resolution.reason}): ${resolution.detail}`,
        );
      }
      const workspace = resolution.workspace;
      const ctx: RequestContext = {
        workspace,
        sessionId: request.sessionId,
        branchId: request.branchId,
        callId: "prefetch",
        role: request.role,
        modelProfile: request.modelProfile,
        authorizedScope: {
          readRoots: [workspace.root],
          allowedTools: [...request.tools],
          policyVersion: "prefetch:E03",
        },
        deadlineMs: request.deadlineMs,
        signal: request.signal,
      };
      return await gatherPrefetch(
        { taskText: request.taskText, ctx },
        { ...(textual === undefined ? {} : { textual }) },
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return prefetchFailure(`the prefetch failed: ${detail}`);
    }
  }

  /**
   * T4's carrier list, in registration order. A tool this package owns declares the seam itself, so
   * the common configuration needs no name of its own and no entry in the host's tool selection;
   * the session that owns nothing falls back to a carrier registered at session start (below).
   *
   * Every registered replacement carries it rather than one chosen in advance: any of them may be
   * left out of the host's tool selection, and the hook is a pure function of the declared set, so
   * whichever one is admitted produces the same bytes. Four identical calls per loadout computation
   * is the price of not guessing which name a selection keeps.
   */
  const loadoutCarriers: string[] = [];
  const descriptionLoadout = { enabled: () => box.state.config.features.augmentation };

  if (replacement.registered.includes(READ_REPLACEMENT_TOOL_NAME)) {
    // One registration, at load: the host's own `read` is superseded silently from here on. The
    // definition is built here rather than through the module's `register*` helper because the
    // description seam has to ride on it, and a hook can only live on the definition.
    loadoutCarriers.push(READ_REPLACEMENT_TOOL_NAME);
    pi.registerTool(
      withLiveStructuredOutputSchema(
        withDescriptionLoadout(
        createReadReplacementTool({
          resolveWorkspace: (cwd) => workspaceCache.resolve(cwd),
          delivered: deliveredFunctions,
          snapshots: readSnapshots,
          evidence: evidenceRegistry,
          contextReuse: () => box.state.config.features.contextReuse === true,
          structuredToolOutputs: () => box.state.config.features.structuredToolOutputs === true,
          defaults: () => ({
            role: box.state.config.roles.default,
            modelProfile: box.state.config.modelProfiles.default,
          }),
          // The `symbol` selector takes the same authorization `explore` and `grep` take, without
          // explore's own arm or its index write: a read never pays a hidden index build.
          authorization: () =>
            authorizationPlan(box.state, pi, { lazyIndex: false }),
          // E02: the annotation arm, read live so a reloaded configuration is obeyed.
          augmentation: () => box.state.config.features.augmentation,
        }),
          descriptionLoadout,
        ),
        () => box.state.config.features.structuredToolOutputs === true,
        ReadStructuredResultSchema,
      ),
    );
  }
  if (replacement.registered.includes(GREP_REPLACEMENT_TOOL_NAME)) {
    // Same gate, same moment: the host's own `grep` is superseded silently from here on, and the
    // matching half is still the host's own tool, so nothing about matching changes.
    loadoutCarriers.push(GREP_REPLACEMENT_TOOL_NAME);
    pi.registerTool(
      withDescriptionLoadout(
        createGrepReplacementTool({
          resolveWorkspace: (cwd) => workspaceCache.resolve(cwd),
          // The same authorization `explore` takes, without explore's own arm or its index write:
          // the structural block of a grep call belongs to grep's registration, and a familiar tool
          // never pays a hidden index build.
          authorization: () =>
            authorizationPlan(box.state, pi, { lazyIndex: false }),
        }),
        descriptionLoadout,
      ),
    );
  }
  // T7 catalog consolidation: same gate, same load moment. Hidden registrations are not
  // loadout carriers (a hidden tool is never declared, so there is no description to amend)
  // and never coexist with the active replacement of the same name (the plan refuses both).
  for (const name of replacement.hidden) {
    if (name === GREP_REPLACEMENT_TOOL_NAME) {
      pi.registerTool(
        createGrepReplacementTool({
          exposure: "hidden",
          resolveWorkspace: (cwd) => workspaceCache.resolve(cwd),
          authorization: () =>
            authorizationPlan(box.state, pi, { lazyIndex: false }),
        }),
      );
    } else if (name === FIND_HIDDEN_TOOL_NAME) {
      pi.registerTool(createHiddenFindTool());
    } else if (name === LS_HIDDEN_TOOL_NAME) {
      pi.registerTool(createHiddenLsTool());
    }
  }
  if (replacement.registered.includes(EDIT_REPLACEMENT_TOOL_NAME)) {
    // Same gate, same moment, and nothing to compose: every file of a batch is applied by the
    // host's own edit execution, so matching, splicing, the diff, the per-file mutation queue and
    // every error string stay the host's. The replacement adds `files` and says it is not atomic.
    loadoutCarriers.push(EDIT_REPLACEMENT_TOOL_NAME);
    pi.registerTool(
      withLiveStructuredOutputSchema(
        withDescriptionLoadout(
          createEditReplacementTool({
          structuredToolOutputs: () => box.state.config.features.structuredToolOutputs === true,
          autoTest: async (request) => (await autoTestController.runMutation(request)).summary,
          snapshots: readSnapshots,
          // The `symbol` form takes the same authorization `read` takes, without explore's own
          // arm or its index write: an edit never pays a hidden index build or guesses a range.
          resolveWorkspace: (cwd) => workspaceCache.resolve(cwd),
          authorization: () =>
            authorizationPlan(box.state, pi, { lazyIndex: false }),
          }),
          descriptionLoadout,
        ),
        () => box.state.config.features.structuredToolOutputs === true,
        EditStructuredResultSchema,
      ),
    );
  }
  if (replacement.registered.includes(BASH_REPLACEMENT_TOOL_NAME)) {
    // T18: the host's `<tools>` line for `bash` is built from its `promptSnippet`, and a loadout
    // reaches `description` only, so replacing that line means owning the name. No feature arm
    // gates this registration: the only things it changes are prompt metadata, and the description
    // line it appends is the one `features.augmentation` also adds to a native `bash` — the loadout
    // withholds a line the declared description already carries, so the two never duplicate it.
    // The host's own shell settings are read per call, so a configured shell or prefix still runs.
    // The tool normalizes the path exactly as the host does before it builds its definition; the raw
    // setting is what the host hands the extension, and `getShellPath()` is not exposed.
    loadoutCarriers.push(BASH_REPLACEMENT_TOOL_NAME);
    pi.registerTool(
      withDescriptionLoadout(
        createBashReplacementTool({
          shellSettings: () => {
            const settings = pi.getSettings();
            return { shellPath: settings.shellPath, commandPrefix: settings.shellCommandPrefix };
          },
        }),
        descriptionLoadout,
      ),
    );
  }
  let recallToolRegistered = false;
  let exploreToolRegistered = false;
  let searchToolRegistered = false;
  let testEvidenceToolRegistered = false;
  let activityToolRegistered = false;
  let rewriteToolRegistered = false;
  let autoTestHookRegistered = false;
  let autoTestGuidanceRegistered = false;
  let verificationNudgeRegistered = false;
  let retryNudgeRegistered = false;
  let promptHookRegistered = false;
  let descriptionLoadoutRegistered = false;
  let bashResult: BashResultRegistration | undefined;
  /** One lifecycle step at a time per box, so two starts can never interleave their stores. */
  let lifecycle: Promise<void> = Promise.resolve();

  /**
   * Runs one session step after the previous one settled. Overlapping starts therefore open, release
   * and close stores in sequence: every store opened is closed exactly once, and a shutdown that
   * arrives during a pending start closes the store that start opens.
   */
  function serialized(step: () => Promise<void>): Promise<void> {
    const next = lifecycle.then(step, step);
    // The queue survives a failing step; the caller still sees the failure, as it did before.
    lifecycle = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * The context-visibility registry (O05) and its observer. It records what this runtime can prove
   * about a delivered result and is read only by `doctor`: no gate arm is involved, because the
   * observer neither emits output nor touches a result, and gating it would hide the very signal
   * that says the claim machinery is live.
   */
  const visibility = createVisibilityRegistry();
  const visibilityHook = registerVisibilityHook(pi, {
    registry: () => visibility,
    scope: () => ({ branchId: box.state.store?.scope.branchId ?? "main" }),
  });

  registerDoctorCommand(pi, {
    features: () => box.state.features,
    storage: () => storageStateOf(box.state),
    explore: () => exploreState(box),
    config: () => configStateOf(box.state),
    compat: () => box.state.compat,
    metrics: () => telemetryStateOf(box.state),
    // What the registry holds and what it can prove about the newest result; a failed recording
    // step is counted beside it, so a silent observer is visible instead of looking live.
    visibility: () => {
      const held = visibility.holdings();
      const failures = visibilityHook.failures();
      return {
        deliveries: held.deliveries,
        observations: held.observations,
        ...(failures === 0 ? {} : { failures }),
        ...(held.latest === undefined ? {} : { latest: held.latest }),
      };
    },
    // Slice 6: reported only when this registration could consult memory (a client was injected
    // or the gate is on), so a plain session's doctor output is unchanged. Writes always off.
    memory: () => {
      const enabled = box.state.config.features.memoryContext === true;
      if (!enabled && options.memoryClient === undefined) return undefined;
      return { enabled, clientInjected: options.memoryClient != null, writesEnabled: false };
    },
    // Slice 7: the newest verified/rejected handoff decision of this session, if one was made.
    handoff: () => box.state.handoff,
    // The newest prefetch decision of this session; the flag and prompt state `doctor` reports
    // come from the effective configuration, so a hook that never ran still explains itself.
    prefetch: () => box.state.prefetch,
    // T4: whether the description seam can reach a request at all. `readToolInventory` is the same
    // read the mode adapter takes, and it answers the first half of the only question that decides
    // reachability: did the host's own tool selection admit a carrier? A registered tool it does not
    // name never enters the definition registry, and a registered one the session does not declare
    // never runs its hook, so admission alone is not enough — the active set is the second half. A
    // carrier the session deactivated stays registered and stops carrying the line, and `doctor` has
    // to say that instead of reading the registry and reporting `on`.
    descriptionLoadout: () => {
      const carriers =
        loadoutCarriers.length > 0 ? [...loadoutCarriers] : [TOOL_DESCRIPTION_CARRIER];
      const inventory = readToolInventory(pi);
      const declaredTools = readActiveTools(pi);
      const admitted =
        inventory.status === "known"
          ? carriers.filter((name) => inventory.owners.some((owner) => owner.name === name))
          : ("unknown" as const);
      const active =
        declaredTools.status === "known"
          ? carriers.filter((name) => declaredTools.tools.includes(name))
          : ("unknown" as const);
      return { enabled: box.state.config.features.augmentation, carriers, admitted, active };
    },
    cleanup: () => {
      const output = box.state.config.output;
      return cleanupRecallStore({
        agentDir: agentDir(),
        retainRaw: output.retainRaw,
        retentionDays: output.retentionDays,
        maxStoreMiB: output.maxStoreMiB,
      });
    },
  });

  pi.on("session_compact", () => {
    deliveredFunctions.clearAll();
    readSnapshots.clearAll();
    evidenceRegistry.clearAll();
    // ADR-0021: a compacted transcript no longer supports the captured claims.
    box.state.verificationContext?.clearAll();
    retryNudge.reset();
    resetResponseProbe();
  });

  // A pending rewrite plan belongs to the transcript position that issued it: navigating the
  // tree abandons it, exactly like a session start or shutdown below.
  pi.on("session_tree", () => {
    // ADR-0016 B precondition: branch navigation voids every delivered-evidence claim,
    // exactly as compaction/restart do — byte hashes alone cannot honour a branch the
    // model is no longer on, and visibility claims must not survive the switch either.
    deliveredFunctions.clearAll();
    readSnapshots.clearAll();
    evidenceRegistry.clearAll();
    // ADR-0021: branch navigation voids captured verification evidence alike.
    box.state.verificationContext?.clearAll();
    rewriteTool.clearPendingPlan();
    resetResponseProbe();
  });

  pi.on("session_start", (_event, ctx) =>
    serialized(async () => {
      resetResponseProbe();
      bashResult?.resetGuidance();
      verificationNudge.reset();
      retryNudge.reset();
      deliveredFunctions.clearAll();
      readSnapshots.clearAll();
      evidenceRegistry.clearAll();
      // ADR-0021: a new session starts from no captured verification evidence.
      box.state.verificationContext?.clearAll();
      projectContextCache.clear();
      projectDocIndexCache.clear();
      rewriteTool.clearPendingPlan();
      await releaseSession(box);
      // A new session starts from no cached evidence, exactly as a fresh cache would.
      workspaceCache.invalidate();
      try {
        box.state = await openSession(ctx as unknown as SessionContextLike, agentDir(), options.now);
      } catch {
        // A session that cannot be prepared keeps native behavior: nothing is registered.
        box.state = idleState((ctx as unknown as SessionContextLike).cwd);
      }
      box.state.compat = compatibilityOf(
        pi,
        ctx as unknown as SessionContextLike,
        box.state.config,
        agentDir(),
        gateReport,
      );
      const warning = configWarning(box.state.loaded?.diagnostics ?? []);
      if (warning !== undefined) {
        try {
          ctx.ui?.notify(warning, "warning");
        } catch {
          // A notification that cannot be shown never blocks the session.
        }
      }
      // No structural work at session start; initialization stays lazy, on first use.
      if (box.state.features.recall === true && box.state.store !== undefined && !recallToolRegistered) {
        // Read through the live box, so a store closed at shutdown answers `unavailable`.
        recallToolRegistered = registerRecallTool(pi, {
          recallService: () => recallServiceOf(box.state),
          telemetry: () => box.state.telemetry,
        }).registered;
      }
      if (
        box.state.config.features.autoTest === true &&
        box.state.autotest !== undefined &&
        !testEvidenceToolRegistered
      ) {
        testEvidenceToolRegistered = registerTestEvidenceTool(pi, {
          enabled: () => box.state.config.features.autoTest === true,
          store: () => box.state.autotest,
          workspaceId: () => autoTestController.workspaceId(),
        }).registered;
      }
      if (box.state.config.features.autoTest === true && !autoTestHookRegistered) {
        autoTestHookRegistered = registerWriteAutoTestHook(pi, autoTestController).registered;
      }
      if (
        box.state.config.features.autoTest === true &&
        box.state.config.autotest.noRerunGuidance === true &&
        !autoTestGuidanceRegistered
      ) {
        autoTestGuidanceRegistered = registerAutoTestGuidanceHook(pi, {
          enabled: () =>
            box.state.config.features.autoTest === true && box.state.config.autotest.noRerunGuidance === true,
        }).registered;
      }
      if (box.state.features.explore === true && !exploreToolRegistered) {
        exploreToolRegistered = registerExploreTool(pi, {
          resolveWorkspace: (cwd) => workspaceCache.resolve(cwd),
          authorization: () => explorePlan(box.state, pi, options.onContextEngineCall),
          telemetry: () => box.state.telemetry,
          // The selector is part of this tool's own registration, so it is decided here.
          knowledgeRetrieval: box.state.config.features.knowledgeRetrieval === true,
          plannerBudgets: box.state.config.features.plannerBudgets === true,
          defaultContent: box.state.config.explore.defaultContent,
        }).registered;
      }
      if (box.state.config.features.search === true && !searchToolRegistered) {
        // The product baseline: `search` registers by default from the same workspace cache and
        // the same one-read authorization as `explore` (its own flag decided here); the explicit
        // `features.explore` opt-in above is unchanged.
        searchToolRegistered = registerSearchTool(pi, {
          resolveWorkspace: (cwd) => workspaceCache.resolve(cwd),
          resolveWorkspaceFresh: resolveWorkspaceFresh,
          delivered: deliveredFunctions,
          evidence: evidenceRegistry,
          contextReuse: () => box.state.config.features.contextReuse === true,
          isNestedCall: (id) => nestedToolCallIds.has(id),
          authorization: () => searchPlan(box.state, pi, options.onContextEngineCall),
          telemetry: () => box.state.telemetry,
          knowledgeRetrieval: box.state.config.features.knowledgeRetrieval === true,
          plannerBudgets: box.state.config.features.plannerBudgets === true,
          searchOperations: box.state.config.features.searchOperations === true,
          defaultContent: box.state.config.explore.defaultContent,
        }).registered;
      }
      if (box.state.config.features.repositoryActivity === true && !activityToolRegistered) {
        // ADR-0019 (T5): experimental activity tools register only while the gate is on,
        // at session start like every other tool here, and never unregister (the host has
        // no unregister); the service accessor below re-reads the gate live, so a reload
        // that turns it off leaves the registered tools answering `unavailable` with no
        // service construction and no runner call. Gate off: this block never runs.
        activityToolRegistered = registerActivityTools(pi, {
          enabled: box.state.config.features.repositoryActivity === true,
          service: () =>
            box.state.config.features.repositoryActivity === true && box.state.released !== true
              ? activityServiceFor(box.state)
              : undefined,
        }).registered;
      }
      if (
        box.state.config.features.rewrite === true &&
        readActiveTools(pi).status === "known" &&
        !rewriteToolRegistered
      ) {
        // T2: registration follows the feature flag (`features.rewrite`, on by default) behind
        // a host that reports its active tools; every execute re-checks the flag, the active
        // membership and the live session through the handle's `activeWorkspace`, so a reload
        // that turns the flag off (or a host that stops reporting, or stops listing `rewrite`)
        // denies the already-registered tool without unregistering it.
        pi.registerTool(rewriteTool.definition as never);
        rewriteToolRegistered = true;
      }
      // T4: `bash`, `find` and `ls` get one line each, carried by a tool of this package because a
      // loadout hook only runs for a declared tool. The arm is `features.augmentation`, read live:
      // with it off nothing registers and every declaration stays the host's own. In replacement
      // mode an owned tool already carries the hook (`withDescriptionLoadout`), so this fallback
      // carrier exists only for the session that owns nothing.
      // The Bash annotation's turn reset belongs to the augmentation arm too: enabled lazily
      // here, once, so factory load and an augmentation-off session register no handler.
      if (box.state.config.features.augmentation === true) {
        bashResult?.enableTurnReset();
      }
      // T1/T2: the retry nudge belongs to the same arm and the same lazy moment: one
      // registration here, after session start, and none at factory load or with the arm off.
      // The handlers read the flag live, so a reload that turns the arm off leaves them inert.
      if (box.state.config.features.augmentation === true && !retryNudgeRegistered) {
        retryNudgeRegistered = registerRetryNudgeHook(pi, retryNudge, () =>
          box.state.config.features.augmentation === true,
        ).registered;
      }
      if (box.state.config.features.augmentation === true && !verificationNudgeRegistered) {
        verificationNudgeRegistered = registerVerificationNudgeHook(pi, verificationNudge, () =>
          box.state.config.features.augmentation === true,
        ).registered;
      }
      if (box.state.config.features.augmentation === true && !descriptionLoadoutRegistered && loadoutCarriers.length === 0) {
        descriptionLoadoutRegistered = registerToolDescriptionLoadout(pi, {
          enabled: () => box.state.config.features.augmentation,
        }).registered;
      }
      if ((box.state.config.prompts.enabled || box.state.config.features.projectContext === true || box.state.config.features.memoryContext === true || box.state.config.features.handoffContext === true || box.state.config.features.contextReuse === true) && !promptHookRegistered) {
        promptHookRegistered = registerPromptHook(pi, {
          // Slice 2: with prompts off, the hook still delivers stable-prefix project rules
          // while `features.projectContext` is on (guidance assets stay unread in that mode).
          enabled: () => box.state.config.prompts.enabled || box.state.config.features.projectContext === true || box.state.config.features.memoryContext === true || box.state.config.features.handoffContext === true || box.state.config.features.contextReuse === true,
          config: () => box.state.config,
          features: () => box.state.config.features,
          activeTools: () => pi.getActiveTools(),
          projectContext: {
            enabled: () => box.state.config.features.projectContext === true,
            gather: gatherProjectRulesForPrompt,
          },
          // Slice 6: advisory memory, gate-read live; the boundary itself refuses writes.
          memory: {
            enabled: () => box.state.config.features.memoryContext === true,
            gather: gatherMemoryForPrompt,
          },
          // Slice 7: host-supplied handoff bundle, re-verified per turn before delivery.
          handoff: {
            enabled: () => box.state.config.features.handoffContext === true,
            gather: gatherHandoffForPrompt,
          },
          // E03: the arm exists for this registration; its flag and role gate decide per turn.
          prefetch: { gather: gatherTaskPrefetch },
          onDiagnostics: (value) => {
            box.state.prefetch = value.prefetch;
            options.onPromptDiagnostics?.(value);
          },
        }).registered;
      }
    }),
  );

  pi.on("session_shutdown", () =>
    serialized(async () => {
      resetResponseProbe();
      deliveredFunctions.clearAll();
      readSnapshots.clearAll();
      evidenceRegistry.clearAll();
      // ADR-0021: shutdown drops the session-scoped verification store contents.
      box.state.verificationContext?.clearAll();
      projectContextCache.clear();
      projectDocIndexCache.clear();
      rewriteTool.clearPendingPlan();
      retryNudge.reset();
      await releaseSession(box);
    }),
  );

  // An observer, not a rewriter: it records the pending invalidation and never changes a result.
  // Proven edit/write/rewrite facts also note the changed path on this session's CIE manager
  // (a safe no-op until a workspace has been refreshed once, so a mutation never forces a
  // build); possible-mutation successful bash results note their resolved target workspace below.
  registerMutationResultHook(pi, mutations, {
    snapshots: readSnapshots,
    evidence: evidenceRegistry,
    delivered: deliveredFunctions,
    contextReuse: () => box.state.config.features.contextReuse === true,
    isNestedCall: (id) => nestedToolCallIds.has(id),
    onMutation: (facts, cwd) => {
      noteCiePathChanged(box.state.cieIndexManager, cwd ?? box.state.cwd, facts.path);
    },
  });
  bashResult = registerBashResultHook(pi, {
    features: () => ({
      outputShaping: box.state.config.features.outputShaping,
      recall: box.state.config.features.recall,
      incrementalResults: box.state.config.features.incrementalResults,
      augmentation: box.state.config.features.augmentation,
      failureRetrieval: box.state.config.features.failureRetrieval,
      staticAnalysis: box.state.config.features.staticAnalysis,
    }),
    // Slice 3: recognized captures feed the claim gate's evidence store; the hook never
    // calls this while `features.staticAnalysis` is off.
    onStaticEvidence: (evidence) => {
      if (box.state.config.features.staticAnalysis === true) capturedStoreFor(box.state).record(evidence);
    },
    // The workspace root and the call's cwd are the fingerprint's path base; the output profile is
    // what decides which increment is allowed. Both are read live, so a reloaded config is obeyed.
    workspace: () => ({ root: box.state.cwd, cwd: box.state.cwd }),
    output: () => box.state.config.output,
    recallService: () => recallServiceOf(box.state),
    // T10: the annotation's one graph query takes the same authorization `grep` and `read` take, and
    // never explore's own index write: a `bash` call reads an index that already exists or reports
    // it missing, so the annotation can never pay a hidden build.
    authorization: () =>
            authorizationPlan(box.state, pi, { lazyIndex: false }),
    scope: () => ({
      workspaceId: box.state.store?.scope.workspaceId ?? "",
      sessionId: box.state.store?.scope.sessionId ?? "",
      branchId: box.state.store?.scope.branchId ?? "main",
    }),
    telemetry: () => box.state.telemetry,
    onSuccessfulBash: (cwd) => {
      noteCieWorkspaceChanged(box.state.cieIndexManager, cwd ?? box.state.cwd);
    },
    // ADR-0021: the Verification Context observer. The hook calls it for every
    // reported bash result; `recordBashVerification` records only while
    // `features.verificationContext` is on, so gate-off sessions retain nothing
    // and every result still passes through the hook untouched.
    onBashResult: (facts) => {
      recordBashVerification(box.state, facts);
    },
  });
}
