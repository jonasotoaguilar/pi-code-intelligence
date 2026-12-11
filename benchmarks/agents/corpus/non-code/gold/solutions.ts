import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Reference patches for the two implementation tasks of the non-code suite.
 *
 * Test data only: a solution is never shown to an agent, never applied by the runner and never
 * copied into a cell worktree. `tests/unit/benchmarks/agents/non-code-non-vacuity.test.ts` applies
 * each one to a disposable materialization and requires its probe to pass, then requires the probe
 * to fail on the untouched fixture.
 *
 * The two answer-file tasks with no patch keep their reference under `answers/`, next to this file.
 */

export interface NonCodePatch {
  /** Repository-relative paths and the exact file contents the patch writes. */
  readonly writes: Readonly<Record<string, string>>;
}

export const GATEWAY_WITH_DRAIN_BOUND = `import { retryable, retry } from "./retry.ts";

export interface GatewayConfig {
  readonly shutdownTimeoutMs: number;
  readonly maxAttempts: number;
}

/** The drain timeout the drain path is planned against. */
export interface DrainConfig {
  readonly drainTimeoutMs: number;
}

/**
 * The gateway reads its own configuration object; the values live in config/gateway.json.
 */
export function shutdownBound(config: GatewayConfig): number {
  return Math.min(config.shutdownTimeoutMs, 30_000);
}

/** A drain timeout is capped so a deployment cannot wait on an in-flight request forever. */
export function drainBound(config: DrainConfig): number {
  return Math.min(config.drainTimeoutMs, 10_000);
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
`;

export const REFRESH_WITH_LONGER_EXTENSION = `/**
 * Session state for the edge gateway fixture.
 */
export interface SessionState {
  readonly id: string;
  readonly expiresAt: number;
}

const MAX_ATTEMPTS = 3;

/**
 * Refreshes one session, retrying the token store while it is busy.
 *
 * The attempt bound is a constant here, which is what the mixed query in the benchmark needs: a
 * code path that states the same setting the configuration file states.
 */
export function refreshSession(state: SessionState): SessionState {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (state.expiresAt > Date.now()) {
      return state;
    }
  }
  return { ...state, expiresAt: Date.now() + 120_000 };
}
`;

/** One entry per implementation task; the answer-file tasks have none. */
export const NON_CODE_PATCHES: Readonly<Record<string, NonCodePatch>> = {
  "nc-code-drain-bound": { writes: { "src/gateway.ts": GATEWAY_WITH_DRAIN_BOUND } },
  "nc-code-refresh-extension": { writes: { "src/session/refresh.ts": REFRESH_WITH_LONGER_EXTENSION } },
};

export function applyNonCodePatch(root: string, patch: NonCodePatch): void {
  for (const [path, content] of Object.entries(patch.writes)) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}
