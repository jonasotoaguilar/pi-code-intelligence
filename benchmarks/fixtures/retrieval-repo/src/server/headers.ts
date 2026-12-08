import type { SessionState } from "../../contracts/session.ts";

/** The session header name is fixed by the edge proxy that fronts the gateway. */
export const SESSION_HEADER = "x-gw-session";

export function parseSessionHeader(headers: Record<string, string>): SessionState | undefined {
  const raw = headers[SESSION_HEADER];
  if (raw === undefined) {
    return undefined;
  }
  const [id, token] = raw.split(":");
  if (id === undefined || token === undefined) {
    return undefined;
  }
  return { id, token, expiresAt: 0 };
}
