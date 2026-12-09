/**
 * Session provenance and role mapping for the compatibility adapter.
 *
 * Provenance is read, not assumed: the host launcher markers Gentle Shell sets on the parent and
 * on delegated children (ADR-0009), and the role tool overlay sources it merges for an agent. A
 * signal that cannot be read stays `unknown`, and marker values are never recorded — only names.
 *
 * The resolved role and model profile come from `lib/policy/roles.ts` and `lib/policy/models.ts`.
 * This module is the one entry point `doctor` and the host probe share, so neither can drift from
 * the policy resolvers.
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import type { Config } from "../../../contracts/config.ts";
import {
  resolveModelProfile,
  type ModelProfileResolution,
  type ModelSignal,
} from "../../policy/models.ts";
import { resolveRole, type RoleResolution, type RoleSignal } from "../../policy/roles.ts";
import { reportIntegrationMode, type IntegrationModeReport, type ReplacementGateReport } from "./mode.ts";

/** Gentle Shell's app marker; its value names the launcher that started this host. */
export const APP_MARKER_ENV = "PI_PROGRAM_STATUS_APP";
/** The agent home Gentle Shell sets for the host it launches, and the root of its overlays. */
export const HOME_MARKER_ENV = "GENTLE_PI_AGENT_HOME";
/** Set on every delegated child by Gentle Shell's agent runner. */
export const CHILD_MARKER_ENV = "GENTLE_PI_AGENTS_CHILD";
/** Set by the launcher when it forwards its `-e` set to a child. */
export const CHILD_INJECTION_ENV = "GENTLE_SHELL_CHILD_PACKAGE_INJECTION";

const APP_MARKER_VALUE = "gentle-shell";

/** Overlay sources Gentle Shell merges, in its documented precedence (lowest first). */
export const OVERLAY_SOURCE_NAMES = ["agent-overlays.d", "tools.json", "project tools.json"] as const;

export type HostLauncher = "gentle-shell" | "pi";
export type OverlayPresence = "present" | "absent" | "unknown";

export interface SessionProvenance {
  /** The launcher this process runs under, from its own markers; a plain Pi host is `pi`. */
  readonly host: HostLauncher;
  /** A delegated-child marker was observed in this process. */
  readonly child: boolean;
  /** Gentle Shell role tool overlay sources observed for this home and project. */
  readonly overlay: OverlayPresence;
  /** The overlay sources that were found, in precedence order. */
  readonly overlaySources: readonly string[];
  /** Names of the launcher markers that identified this session; never their values. */
  readonly markers: readonly string[];
  /** Why an overlay could not be decided; absent when it was. */
  readonly overlayDetail?: string;
}

/** Reads the overlay sources; injected so a unit test never touches the disk. */
export interface OverlayProbe {
  exists(path: string): boolean;
  list(path: string): readonly string[];
}

const DEFAULT_PROBE: OverlayProbe = {
  exists: (path) => existsSync(path),
  list: (path) => readdirSync(path),
};

export interface ProvenanceInput {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The session working directory the host reported; the project overlay lives under it. */
  readonly cwd: string;
  /** The agent home the host resolved, and the root Gentle Shell reads its overlays from. */
  readonly home?: string;
  readonly probe?: OverlayProbe;
}

function marker(env: ProvenanceInput["env"], name: string): string | undefined {
  const value = env[name];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

interface OverlayRead {
  presence: OverlayPresence;
  sources: readonly string[];
  detail?: string;
}

/**
 * Reads the three overlay sources Gentle Shell merges for an agent's tool list. Finding none is
 * `absent`; a source that cannot be read is `unknown`, because "no overlay" would be a claim the
 * probe did not verify.
 */
function readOverlay(input: ProvenanceInput, home: string | undefined): OverlayRead {
  if (home === undefined) {
    return {
      presence: "unknown",
      sources: [],
      detail: "the agent home was not resolved, so the overlay sources cannot be located",
    };
  }
  const probe = input.probe ?? DEFAULT_PROBE;
  const dropIns = join(home, "agent-overlays.d");
  const sources: string[] = [];
  try {
    if (probe.exists(dropIns) && probe.list(dropIns).some((entry) => entry.endsWith(".json"))) {
      sources.push(OVERLAY_SOURCE_NAMES[0]);
    }
    if (probe.exists(join(home, "tools.json"))) {
      sources.push(OVERLAY_SOURCE_NAMES[1]);
    }
    if (probe.exists(join(input.cwd, ".pi", "gentle-ai", "tools.json"))) {
      sources.push(OVERLAY_SOURCE_NAMES[2]);
    }
  } catch (error) {
    return {
      presence: "unknown",
      sources,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  return { presence: sources.length === 0 ? "absent" : "present", sources };
}

/**
 * Reads what this process can observe about its session. Gentle Shell's role tool overlays belong
 * to its launcher, so a vanilla Pi host has none: that is `absent`, not unverified.
 */
export function readSessionProvenance(input: ProvenanceInput): SessionProvenance {
  const env = input.env;
  const app = marker(env, APP_MARKER_ENV);
  const home = marker(env, HOME_MARKER_ENV);
  const childValue = marker(env, CHILD_MARKER_ENV);
  const injection = marker(env, CHILD_INJECTION_ENV);

  const markers: string[] = [];
  if (app === APP_MARKER_VALUE) {
    markers.push(APP_MARKER_ENV);
  }
  if (home !== undefined) {
    markers.push(HOME_MARKER_ENV);
  }
  if (childValue !== undefined) {
    markers.push(CHILD_MARKER_ENV);
  }
  if (injection !== undefined) {
    markers.push(CHILD_INJECTION_ENV);
  }

  const host: HostLauncher = app === APP_MARKER_VALUE || home !== undefined ? "gentle-shell" : "pi";
  const child = childValue !== undefined || injection !== undefined;
  if (host === "pi") {
    return { host, child, overlay: "absent", overlaySources: [], markers };
  }

  const overlay = readOverlay(input, input.home);
  return {
    host,
    child,
    overlay: overlay.presence,
    overlaySources: overlay.sources,
    markers,
    ...(overlay.detail === undefined ? {} : { overlayDetail: overlay.detail }),
  };
}

/** The role and model profile this session resolved, from the policy resolvers themselves. */
export interface SessionIdentity {
  readonly role: RoleResolution;
  readonly modelProfile: ModelProfileResolution;
}

export interface IdentitySignal {
  readonly role?: RoleSignal;
  readonly model?: ModelSignal;
}

export function resolveSessionIdentity(
  config: Pick<Config, "roles" | "modelProfiles">,
  signal: IdentitySignal = {},
): SessionIdentity {
  return {
    role: resolveRole(signal.role ?? {}, config.roles),
    modelProfile: resolveModelProfile(signal.model ?? {}, config.modelProfiles),
  };
}

/** What `doctor` reports about this session's compatibility, in one read. */
export interface CompatibilityReport {
  readonly mode: IntegrationModeReport;
  readonly provenance: SessionProvenance;
  readonly identity: SessionIdentity;
}

export interface CompatibilityInput {
  /** The running host; its tool inventory decides the mode. */
  readonly host: unknown;
  readonly config: Pick<Config, "integration" | "roles" | "modelProfiles">;
  /**
   * What the pre-registration environment gate decided for this process, when the configuration
   * asked for replacement. A configured replacement is never assumed harmless: the adapter has to
   * report whether the gate declined and why (ADR-0012, decision 6).
   */
  readonly replacement?: ReplacementGateReport;
  /** The session working directory the host reported. */
  readonly cwd: string;
  /** The agent home the host resolved; the overlay sources live under it. */
  readonly home?: string;
  /** Role and model signals the host reported; absent means it reported none. */
  readonly signal?: IdentitySignal;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly probe?: OverlayProbe;
}

export function readCompatibilityReport(input: CompatibilityInput): CompatibilityReport {
  return {
    mode: reportIntegrationMode(input.host, input.config.integration, input.replacement),
    provenance: readSessionProvenance({
      env: input.env ?? process.env,
      cwd: input.cwd,
      ...(input.home === undefined ? {} : { home: input.home }),
      ...(input.probe === undefined ? {} : { probe: input.probe }),
    }),
    identity: resolveSessionIdentity(input.config, input.signal ?? {}),
  };
}
