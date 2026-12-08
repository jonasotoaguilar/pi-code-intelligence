import { refreshSession } from "../session/refresh.ts";
import { parseSessionHeader } from "./headers.ts";
import type { SessionState } from "../../contracts/session.ts";

export interface Request {
  headers: Record<string, string>;
}

/** Requires a session: parses the header, then refreshes it before the handler runs. */
export function requireSession(request: Request): SessionState {
  const state = parseSessionHeader(request.headers);
  if (state === undefined) {
    throw new Error("missing session header");
  }
  return refreshSession(state);
}
