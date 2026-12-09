import { readFileSync } from "node:fs";
import type { GatewayConfig } from "./types.ts";

/** Reads the gateway configuration and rejects a value the retry policy cannot use. */
export function loadConfig(path: string): GatewayConfig {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as GatewayConfig;
  if (parsed.retryBudget < 1) {
    throw new Error(`retryBudget must be positive, got ${String(parsed.retryBudget)}`);
  }
  return parsed;
}
