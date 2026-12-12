import type { Token } from "../session/token.ts";

/** Lifetime the vendored helper uses; it does not match the session module any more. */
const TOKEN_LIFETIME_MS = 30_000;

/**
 * Vendored copy of the session refresh helper, kept while the legacy gateway migration is open.
 * It used to call `rotateToken`; the call was replaced by the inline rotation below, which keeps
 * the `:legacy` marker so legacy tokens stay recognisable.
 */
export function refreshToken(token: Token, now: number): Token {
  return { value: `${token.value}::legacy`, expiresAt: now + TOKEN_LIFETIME_MS };
}
