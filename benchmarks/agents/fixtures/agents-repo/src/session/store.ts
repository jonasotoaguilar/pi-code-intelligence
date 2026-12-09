import { rotateToken, type Token } from "./token.ts";

export interface TokenStore {
  current(): Token | undefined;
  rotate(now: number): Token | undefined;
}

/** In-memory token store used by the session middleware. */
export function createTokenStore(initial: Token): TokenStore {
  let token: Token | undefined = initial;
  return {
    current: () => token,
    rotate: (now: number) => {
      const current = token;
      if (current === undefined) {
        return undefined;
      }
      token = rotateToken(current, now);
      return token;
    },
  };
}
