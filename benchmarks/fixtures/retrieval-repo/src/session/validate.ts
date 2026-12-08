import type { SessionState } from "../../contracts/session.ts";

/** An expired session is rejected before any token rotation happens. */
export function isExpired(state: SessionState, now: number): boolean {
  return state.expiresAt <= now;
}

export function validateSession(state: SessionState): boolean {
  return state.id.length > 0 && !isExpired(state, Date.now());
}
