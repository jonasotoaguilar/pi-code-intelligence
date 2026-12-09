import type { TokenStore } from "../../contracts/session.ts";

/** In-memory token store; the gateway's persistence layer lives outside this fixture. */
export function createTokenStore(): TokenStore {
  const entries = new Map<string, string>();
  return {
    put(token: string): void {
      entries.set(token, token);
    },
    get(id: string): string | undefined {
      return entries.get(id);
    },
  };
}
