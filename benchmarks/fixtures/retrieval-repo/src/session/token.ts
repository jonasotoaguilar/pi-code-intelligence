import { now } from "../clock.ts";
import { createTokenStore } from "./token-store.ts";

const tokens = createTokenStore();

/** Rotates the token exactly once and records the rotation time. */
export function rotateToken(token: string): string {
  const rotated = `${token}.${String(now())}`;
  tokens.put(rotated);
  return rotated;
}
