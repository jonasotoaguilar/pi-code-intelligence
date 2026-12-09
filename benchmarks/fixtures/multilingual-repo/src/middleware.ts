import { refreshSession, type SessionState } from "./session.ts";

export function requireSession(state: SessionState): SessionState {
  return refreshSession(state);
}
