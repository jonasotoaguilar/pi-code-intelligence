export interface Token {
  readonly value: string;
  readonly expiresAt: number;
}

export const TOKEN_LIFETIME_MS = 60_000;

/** Rotates a token: the new value carries the previous one and a fresh expiry. */
export function rotateToken(current: Token, now: number): Token {
  return { value: `${current.value}:r`, expiresAt: now + TOKEN_LIFETIME_MS };
}
