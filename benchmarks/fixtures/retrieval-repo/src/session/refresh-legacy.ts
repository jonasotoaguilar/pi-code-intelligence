import type { SessionState } from "../../contracts/session.ts";

/**
 * @deprecated Superseded by refreshSession; kept only for gateways pinned before the rotation change.
 */
export function refreshSessionLegacy(state: SessionState): SessionState {
  return { ...state, expiresAt: state.expiresAt + 30_000 };
}
