import { refreshSession } from "../session/refresh.ts";
import type { SessionState } from "../../contracts/session.ts";

// Kept for the old refreshSession callers that still pass a pre-rotation state.
export function legacyRefresh(state: SessionState): SessionState {
  return refreshSession(state);
}
