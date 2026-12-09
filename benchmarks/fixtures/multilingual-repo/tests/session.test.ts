import { refreshSession } from "../src/session.ts";

export function testRefresh(): void {
  refreshSession({ id: "a", expiresAt: 0 });
}
