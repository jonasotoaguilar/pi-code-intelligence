import { createRouter } from "./gateway/router.ts";
import { registerHandlers } from "./routes/register.ts";
import { loadConfig } from "./config/load.ts";
import { attemptsFor } from "./gateway/limits.ts";

/** Starts the gateway: configuration first, then the wire-name handler table. */
export function startGateway(configPath: string): Record<string, unknown> {
  const config = loadConfig(configPath);
  const router = createRouter();
  registerHandlers(router.handlers);
  return { router, config, attempts: attemptsFor(config.retryBudget) };
}
