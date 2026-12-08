import { now } from "../clock.ts";
import type { SessionState } from "../../contracts/session.ts";

/** Production session factory. A test helper of the same name lives in tests/support/harness.ts. */
export function createSession(id: string): SessionState {
  return { id, token: `${id}.seed`, expiresAt: now() + 900_000 };
}
