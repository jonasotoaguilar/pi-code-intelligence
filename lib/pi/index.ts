import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

import { DEFAULT_CONFIG, type Config } from "../../contracts/config.ts";
import { registerDoctorCommand, type DoctorStorageState } from "./commands/doctor.ts";
import { loadConfig } from "./config/load.ts";
import { registerBashResultHook } from "./hooks/bash-result.ts";
import { openRecallRuntime, type RecallRuntime } from "./recall/runtime.ts";
import { registerRecallTool } from "./tools/recall.ts";

/**
 * Composition point for the Pi adapter layer. Registers handlers only: no processes, no
 * watchers and no I/O at import or registration time. The store opens once per session start,
 * so the feature flags read from configuration decide what exists for that session.
 */

/** Gate arms reported by `doctor`; each one is switched on explicitly. */
export const REPORTED_FEATURES = ["explore", "recall", "outputShaping"] as const;

export interface RegisterOptions {
  /** The Pi agent home; defaults to the host's `getAgentDir()`. Injected by tests. */
  agentDir?: () => string;
}

interface SessionState {
  config: Config;
  features: Record<string, boolean>;
  storage: DoctorStorageState;
  recall?: RecallRuntime;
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

function idleState(): SessionState {
  return { config: DEFAULT_CONFIG, features: gateFlags(DEFAULT_CONFIG), storage: { status: "not-opened" } };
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
 * Opens the session: reads configuration and, when `features.recall` is on, opens the store.
 * Registers the `recall` tool only when both hold; a store that cannot open is reported, not
 * retried, and leaves every tool result untouched.
 */
function openSession(ctx: SessionContextLike, agentDir: string): SessionState {
  const loaded = loadConfig({ agentDir, cwd: ctx.cwd, projectTrusted: projectTrusted(ctx) });
  const state: SessionState = {
    config: loaded.config,
    features: gateFlags(loaded.config),
    storage: { status: "not-opened" },
  };
  if (!loaded.config.features.recall) {
    return state;
  }

  const opened = openRecallRuntime({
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

  state.recall = opened.runtime;
  state.storage = { status: "opened" };
  return state;
}

export function registerCodeIntelligence(pi: ExtensionAPI, options: RegisterOptions = {}): void {
  const agentDir = options.agentDir ?? getAgentDir;
  const box: SessionBox = { state: idleState() };
  let recallToolRegistered = false;

  registerDoctorCommand(pi, {
    features: () => box.state.features,
    storage: () => box.state.storage,
  });

  pi.on("session_start", (_event, ctx) => {
    try {
      box.state = openSession(ctx as unknown as SessionContextLike, agentDir());
    } catch {
      // A session that cannot be prepared keeps native behavior: nothing is registered.
      box.state = idleState();
    }
    if (box.state.recall !== undefined && !recallToolRegistered) {
      // Read through the live box, so a store closed at shutdown answers `unavailable`.
      recallToolRegistered = registerRecallTool(pi, {
        recallService: () => box.state.recall?.service,
      }).registered;
    }
  });

  pi.on("session_shutdown", () => {
    try {
      box.state.recall?.close();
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
    recallService: () => box.state.recall?.service,
    scope: () => ({
      workspaceId: box.state.recall?.scope.workspaceId ?? "",
      sessionId: box.state.recall?.scope.sessionId ?? "",
      branchId: box.state.recall?.scope.branchId ?? "main",
    }),
  });
}
