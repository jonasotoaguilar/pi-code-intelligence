/** Session contract shared by the gateway, the handlers and the tests. */
export interface SessionState {
  id: string;
  token: string;
  expiresAt: number;
}

export interface TokenStore {
  put(token: string): void;
  get(id: string): string | undefined;
}
