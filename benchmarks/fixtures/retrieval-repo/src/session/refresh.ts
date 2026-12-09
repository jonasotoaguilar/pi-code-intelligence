import { rotateToken } from "./token.ts";
import { validateSession } from "./validate.ts";
import type { SessionState } from "../../contracts/session.ts";

/** Renews a session: validation first, then a one-time token rotation. */
export function refreshSession(state: SessionState): SessionState {
  if (!validateSession(state)) {
    throw new Error("session expired before refresh");
  }
  const token = rotateToken(state.token);
  return { ...state, token, expiresAt: state.expiresAt + 60_000 };
}
