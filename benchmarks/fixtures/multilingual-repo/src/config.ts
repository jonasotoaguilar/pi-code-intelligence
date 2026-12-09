import { readFileSync } from "node:fs";

export const SETTINGS_PATH = "config/settings.json";

export interface GatewaySettings {
  retryBudget: number;
  sessionTtlSeconds: number;
}

export function readSettings(): GatewaySettings {
  return JSON.parse(readFileSync(SETTINGS_PATH, "utf8")) as GatewaySettings;
}
