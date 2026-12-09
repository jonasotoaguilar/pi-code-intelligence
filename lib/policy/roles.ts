/**
 * Role identity resolution for the prompt and policy layers.
 *
 * The host event does not expose an agent identity on the pinned Pi version (ADR-0009), so the
 * resolver accepts only explicit inputs: an explicit role signal, an exact agent-name routing
 * entry from configuration, or the configured default. It never reads the environment and never
 * infers a role from prompt text; with no signal the result is explicitly unresolved.
 */

/** Same shape the configuration schema accepts for role and profile names. */
export const ROLE_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

export type RoleSource = "explicit" | "routing" | "default";

export interface RoleConfig {
  default: string;
  routing: Readonly<Record<string, string>>;
}

export interface RoleSignal {
  /** Explicit launcher/adapter signal. Never derived from prompt text. */
  explicitRole?: string | undefined;
  /** Exact agent name the host or an adapter supplies; mapped through `roles.routing`. */
  agentName?: string | undefined;
}

export interface RoleResolution {
  /** The selected role name; custom profiles are allowed when configuration or a signal names one. */
  role: string;
  source: RoleSource;
  /** False when no signal selected the role and the configured default had to apply. */
  resolved: boolean;
  reason: string;
}

const FALLBACK_ROLE = "default";

export function isRoleName(value: string): boolean {
  return ROLE_NAME_PATTERN.test(value);
}

function configuredDefault(config: RoleConfig): string {
  return isRoleName(config.default) ? config.default : FALLBACK_ROLE;
}

function defaultResolution(config: RoleConfig, reason: string): RoleResolution {
  return { role: configuredDefault(config), source: "default", resolved: false, reason };
}

export function resolveRole(signal: RoleSignal, config: RoleConfig): RoleResolution {
  const explicit = signal.explicitRole?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    if (isRoleName(explicit)) {
      return { role: explicit, source: "explicit", resolved: true, reason: "explicit role signal" };
    }
    return defaultResolution(config, "explicit role is not a valid role name; using the configured default");
  }

  const agentName = signal.agentName?.trim();
  if (agentName !== undefined && agentName.length > 0) {
    const routed = config.routing[agentName];
    if (routed === undefined) {
      return defaultResolution(config, `no routing entry for agent "${agentName}"; using the configured default`);
    }
    if (!isRoleName(routed)) {
      return defaultResolution(
        config,
        `routing entry for agent "${agentName}" is not a valid role name; using the configured default`,
      );
    }
    return { role: routed, source: "routing", resolved: true, reason: `routing entry for agent "${agentName}"` };
  }

  return defaultResolution(config, "no explicit role or agent-name signal; using the configured default");
}
