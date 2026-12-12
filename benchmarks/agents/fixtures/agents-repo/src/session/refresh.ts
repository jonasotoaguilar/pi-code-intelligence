import { rotateToken as rotate, type Token } from "./token.ts";

/** One refresh step for an active session; the rotation itself lives in `./token.ts`. */
export function refreshToken(token: Token, now: number): Token {
  return rotate(token, now);
}
