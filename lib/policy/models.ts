/**
 * Model-profile resolution: an exact provider/model or model-id mapping from configuration, or the
 * configured default. There is no size-based assignment and no model-specific inference.
 */

import { isRoleName } from "./roles.ts";

export type ModelProfileSource = "routing" | "default";

export interface ModelProfileConfig {
  default: string;
  routing: Readonly<Record<string, string>>;
}

export interface ModelSignal {
  provider?: string | undefined;
  modelId?: string | undefined;
}

export interface ModelProfileResolution {
  /** Built-in profiles are `universal`, `explicit` and `concise`; configuration may name a custom one. */
  profile: string;
  source: ModelProfileSource;
  /** False when no model id selected the profile and the configured default had to apply. */
  resolved: boolean;
  reason: string;
}

const FALLBACK_PROFILE = "universal";

function configuredDefault(config: ModelProfileConfig): string {
  return isRoleName(config.default) ? config.default : FALLBACK_PROFILE;
}

function defaultResolution(config: ModelProfileConfig, reason: string): ModelProfileResolution {
  return { profile: configuredDefault(config), source: "default", resolved: false, reason };
}

export function resolveModelProfile(signal: ModelSignal, config: ModelProfileConfig): ModelProfileResolution {
  const modelId = signal.modelId?.trim();
  if (modelId === undefined || modelId.length === 0) {
    return defaultResolution(config, "no model id; using the configured default profile");
  }

  const provider = signal.provider?.trim();
  const qualified = provider !== undefined && provider.length > 0 ? `${provider}/${modelId}` : undefined;
  const key = qualified !== undefined && config.routing[qualified] !== undefined ? qualified : modelId;
  const routed = config.routing[key];
  if (routed === undefined) {
    const reported = qualified ?? modelId;
    return defaultResolution(config, `no routing entry for model "${reported}"; using the configured default profile`);
  }
  if (!isRoleName(routed)) {
    return defaultResolution(
      config,
      `routing entry for model "${key}" is not a valid profile name; using the configured default profile`,
    );
  }
  return { profile: routed, source: "routing", resolved: true, reason: `routing entry for model "${key}"` };
}
