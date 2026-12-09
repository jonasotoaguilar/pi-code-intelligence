import { retryable, retry } from "./retry.ts";

export interface GatewayConfig {
  readonly shutdownTimeoutMs: number;
  readonly maxAttempts: number;
}

/**
 * The gateway reads its own configuration object; the values live in config/gateway.json.
 */
export function shutdownBound(config: GatewayConfig): number {
  return Math.min(config.shutdownTimeoutMs, 30_000);
}

export function callUpstream(config: GatewayConfig, call: () => number): number {
  try {
    return retry(call);
  } catch (error) {
    if (!retryable(config.maxAttempts)) {
      throw error;
    }
    return 0;
  }
}
