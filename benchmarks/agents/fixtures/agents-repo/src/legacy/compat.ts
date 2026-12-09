/**
 * Legacy refresh path. It used to call `rotateToken` directly; the call was removed when the
 * session middleware took over, so this module only reports the compatibility state.
 */
export function legacyCompatibilityState(): string {
  return "legacy refresh path disabled";
}
