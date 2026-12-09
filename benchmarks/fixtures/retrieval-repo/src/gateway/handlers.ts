import { refreshSession } from "../session/refresh.ts";
import { rotateToken } from "../session/token.ts";
import { writeAudit } from "../audit/write.ts";
import type { SessionState } from "../../contracts/session.ts";

/** Handler for the `session.refresh` wire name. */
export function refreshHandler(payload: unknown): unknown {
  const state = payload as SessionState;
  return refreshSession(state);
}

/** Handler for the `session.rotate` wire name. */
export function rotateHandler(payload: unknown): unknown {
  const state = payload as SessionState;
  return { ...state, token: rotateToken(state.token) };
}

/** Handler for the `audit.write` wire name. */
export function auditHandler(payload: unknown): unknown {
  writeAudit(String(payload));
  return { written: true };
}
