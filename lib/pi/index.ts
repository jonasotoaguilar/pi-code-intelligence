import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

import { DEFAULT_CONFIG, type Config } from "../../contracts/config.ts";
import type { StructuralProvider, TextSearchProvider } from "../../contracts/ports.ts";
import type { WorkspaceResolution } from "../workspace/identity.ts";
import { createCodegraphProvider } from "../providers/codegraph.ts";
import { createRipgrepProvider } from "../providers/ripgrep.ts";
import { resolveWorkspaceIdentity } from "../workspace/identity.ts";
import { createCommandRunner } from "../providers/exec.ts";
import { DEFAULT_EXPLORE_BUDGETS } from "../intelligence/retrieval/budgets.ts";
import type { RecallService } from "../context/recall/service.ts";
import {
  registerDoctorCommand,
  type DoctorExploreState,
  type DoctorStorageState,
} from "./commands/doctor.ts";
import { loadConfig } from "./config/load.ts";
import { registerBashResultHook } from "./hooks/bash-result.ts";
import { registerPromptHook } from "./prompts/index.ts";
import type { PromptDiagnostics } from "../policy/compose.ts";
import { openRecallRuntime, type RecallRuntime } from "./recall/runtime.ts";
import { registerExploreTool } from "./tools/explore.ts";
import { registerRecallTool } from "./tools/recall.ts";
import { createTelemetryRecorder, type TelemetryRecorder } from "../telemetry/recorder.ts";
import { createRepositoryTelemetrySink } from "../telemetry/sinks.ts";

/**
 * Composition point for the Pi adapter layer. Registers handlers only: no processes, no
 * watchers and no I/O at import or registration time. The store opens once per session start,
 * so the feature flags read from configuration decide what exists for that session.
 */

/** Gate arms reported by `doctor`; each one is switched on explicitly. */
export const REPORTED_FEATURES = ["explore", "recall", "outputShaping"] as const;

/** The one automatic write `explore` may perform: creating its own index, bounded. */
export const EXPLORE_LAZY_INDEX_MS = DEFAULT_EXPLORE_BUDGETS.lazyInitMs;

/** Bound of the read-only status probe `doctor` performs; it never initializes an index. */
export const DOCTOR_STATUS_TIMEOUT_MS = 5_000;

export interface RegisterOptions {
  /** The Pi agent home; defaults to the host's `getAgentDir()`. Injected by tests. */
  agentDir?: () => string;
  /** Receives effective prompt composition diagnostics; never prompt text. */
  onPromptDiagnostics?: (diagnostics: PromptDiagnostics) => void;
}

interface SessionState {
  config: Config;
  features: Record<string, boolean>;
  storage: DoctorStorageState;
  /** The opened session store; it carries recall results and telemetry events alike. */
  store?: RecallRuntime;
  /** Local-only measurement of this session; absent when telemetry is off or the store failed. */
  telemetry?: TelemetryRecorder;
  cwd: string;
}

/** The session the handlers and the registered tool read; one box per registration. */
interface SessionBox {
  state: SessionState;
}

/** Minimal shape of the session context this adapter reads; the host supplies the real one. */
interface SessionContextLike {
  cwd: string;
  sessionManager?: {
    getSessionId?: () => string;
    getLeafId?: () => string | null;
  };
  isProjectTrusted?: () => boolean;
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
  try {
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

/**
 * The structural provider is configured for the only automatic write `explore` may perform:
 * one lazy index creation inside its own bound. `syncMs` bounds that creation and later syncs.
 */
function structuralProviders(config: Config): StructuralProvider | undefined {
  if (config.providers.structural !== "codegraph") {
    return undefined;
  }
  return createCodegraphProvider({
    allowLazyIndex: true,
    syncTimeoutMs: EXPLORE_LAZY_INDEX_MS,
    statusTimeoutMs: 5_000,
    queryTimeoutMs: 10_000,
  });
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
async function openSession(ctx: SessionContextLike, agentDir: string): Promise<SessionState> {
  const loaded = loadConfig({ agentDir, cwd: ctx.cwd, projectTrusted: projectTrusted(ctx) });
  const state: SessionState = {
    config: loaded.config,
    features: gateFlags(loaded.config),
    storage: { status: "not-opened" },
    cwd: ctx.cwd,
  };
  const telemetryRequested = loaded.config.telemetry.enabled && emitsEvents(loaded.config);
  if (!loaded.config.features.recall && !telemetryRequested) {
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
    state.telemetry = openTelemetry(loaded.config, opened.runtime, sessionIdOf(ctx), ctx.cwd);
  }
  return state;
}

/**
 * The session's recorder writes to the existing `telemetry_events` table: one sink, no second
 * metrics path. The Pi session is the run this adapter can observe; a benchmark runner injects its
 * own recorder instead of calling this composition.
 */
function openTelemetry(
  config: Config,
  runtime: RecallRuntime,
  sessionId: string,
  cwd: string,
): TelemetryRecorder {
  return createTelemetryRecorder({
    sink: createRepositoryTelemetrySink(runtime.storage.telemetry, {
      scope: { workspaceId: runtime.scope.workspaceId, sessionId: runtime.scope.sessionId },
    }),
    enabled: config.telemetry.enabled,
    includeSource: config.telemetry.includeSource,
    includePrompts: config.telemetry.includePrompts,
    runId: sessionId,
    sessionId,
    workspaceRoot: cwd,
  });
}

/** Read-only explore diagnostics: the flag, a bounded provider probe and the last index state. */
async function exploreState(box: SessionBox): Promise<DoctorExploreState> {
  const state = box.state;
  const enabled = state.features.explore === true;
  if (!enabled || state.config.providers.structural !== "codegraph") {
    return { enabled };
  }
  const resolution = await resolveWorkspaceIdentity({ cwd: state.cwd, runner: createCommandRunner() });
  if (resolution.status !== "resolved") {
    return { enabled, provider: { status: "failed", detail: resolution.detail } };
  }
  const provider = createCodegraphProvider({
    allowLazyIndex: false,
    statusTimeoutMs: DOCTOR_STATUS_TIMEOUT_MS,
    syncBeforeQuery: false,
  });
  const controller = new AbortController();
  try {
    const opened = await provider.open({
      workspace: resolution.workspace,
      sessionId: sessionIdOf({ cwd: state.cwd }),
      branchId: "doctor",
      callId: "doctor",
      role: "default",
      modelProfile: "universal",
      authorizedScope: { readRoots: [resolution.workspace.root], allowedTools: [], policyVersion: "doctor" },
      deadlineMs: DOCTOR_STATUS_TIMEOUT_MS,
      signal: controller.signal,
    });
    switch (opened.status) {
      case "ready":
        return { enabled, provider: { status: "ready", indexState: opened.index.state } };
      case "dirty":
        return { enabled, provider: { status: "dirty", indexState: opened.index.state } };
      case "degraded":
        return { enabled, provider: { status: "degraded", detail: opened.detail, indexState: opened.index.state } };
      case "missing":
        return { enabled, provider: { status: "missing", indexState: "missing" } };
      case "unavailable":
        return { enabled, provider: { status: "unavailable", detail: opened.detail } };
      case "failed":
        return { enabled, provider: { status: "failed", detail: opened.detail } };
    }
  } finally {
    await provider.close();
  }
}

export function registerCodeIntelligence(pi: ExtensionAPI, options: RegisterOptions = {}): void {
  const agentDir = options.agentDir ?? getAgentDir;
  const box: SessionBox = { state: idleState() };
  let recallToolRegistered = false;
  let exploreToolRegistered = false;
  let promptHookRegistered = false;

  registerDoctorCommand(pi, {
    features: () => box.state.features,
    storage: () => box.state.storage,
    explore: () => exploreState(box),
  });

  pi.on("session_start", async (_event, ctx) => {
    try {
      box.state = await openSession(ctx as unknown as SessionContextLike, agentDir());
    } catch {
      // A session that cannot be prepared keeps native behavior: nothing is registered.
      box.state = idleState((ctx as unknown as SessionContextLike).cwd);
    }
    if (box.state.features.recall === true && box.state.store !== undefined && !recallToolRegistered) {
      // Read through the live box, so a store closed at shutdown answers `unavailable`.
      recallToolRegistered = registerRecallTool(pi, {
        recallService: () => recallServiceOf(box.state),
        telemetry: () => box.state.telemetry,
      }).registered;
    }
    if (box.state.features.explore === true && !exploreToolRegistered) {
      const workspaceCache = new Map<string, Promise<WorkspaceResolution>>();
      exploreToolRegistered = registerExploreTool(pi, {
        providers: () => ({
          structural: structuralProviders(box.state.config),
          textual: textualProviders(box.state.config),
          lazyIndex: true,
          lazyIndexMs: EXPLORE_LAZY_INDEX_MS,
        }),
        resolveWorkspace: (cwd) => {
          const cached = workspaceCache.get(cwd);
          if (cached !== undefined) {
            return cached;
          }
          const pending = resolveWorkspaceIdentity({ cwd, runner: createCommandRunner() });
          workspaceCache.set(cwd, pending);
          return pending;
        },
        allowedTools: () => pi.getActiveTools(),
        defaults: () => ({
          role: box.state.config.roles.default,
          modelProfile: box.state.config.modelProfiles.default,
        }),
        telemetry: () => box.state.telemetry,
      }).registered;
    }
    if (box.state.config.prompts.enabled && !promptHookRegistered) {
      promptHookRegistered = registerPromptHook(pi, {
        enabled: () => box.state.config.prompts.enabled,
        config: () => box.state.config,
        features: () => box.state.config.features,
        activeTools: () => pi.getActiveTools(),
        ...(options.onPromptDiagnostics === undefined
          ? {}
          : { onDiagnostics: options.onPromptDiagnostics }),
      }).registered;
    }
  });

  pi.on("session_shutdown", () => {
    try {
      // Everything the recorder still holds is written before the store closes.
      box.state.telemetry?.flush();
    } catch {
      // A measurement that cannot be written is lost, never a shutdown failure.
    }
    try {
      box.state.store?.close();
    } catch {
      // The session is ending; a store that already failed to close needs no second attempt.
    }
    box.state = idleState();
  });

  registerBashResultHook(pi, {
    features: () => ({
      outputShaping: box.state.config.features.outputShaping,
      recall: box.state.config.features.recall,
    }),
    recallService: () => recallServiceOf(box.state),
    scope: () => ({
      workspaceId: box.state.store?.scope.workspaceId ?? "",
      sessionId: box.state.store?.scope.sessionId ?? "",
      branchId: box.state.store?.scope.branchId ?? "main",
    }),
    telemetry: () => box.state.telemetry,
  });
}
