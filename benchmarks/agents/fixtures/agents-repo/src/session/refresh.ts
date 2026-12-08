import { rotateToken, type Token } from "./token.ts";

/** One refresh step for an active session. */
export function refreshToken(token: Token, now: number): Token {
  return rotateToken(token, now);
}
