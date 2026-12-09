import type { SessionState } from "../../contracts/session.ts";

/** Test-only factory with the same name as the production one in src/session/create.ts. */
export function createSession(id: string): SessionState {
  return { id, token: `${id}.fixture`, expiresAt: 1_000 };
}

/** Test-only header reader; the production header name lives in src/server/headers.ts. */
export function readHeader(headers: Record<string, string>): string | undefined {
  return headers["x-gw-session"];
}
