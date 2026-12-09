/**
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
  return { ...state, expiresAt: Date.now() + 60_000 };
}
