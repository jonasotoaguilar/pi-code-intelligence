/**
 * Upstream retry for the edge gateway fixture.
 *
 * The documented policy says three attempts; this implementation uses five. The disagreement is
 * deliberate: the contradictory fixture needs code and documentation that disagree, so that the
 * benchmark can report whether both locations are surfaced without resolving them.
 */
export const MAX_ATTEMPTS = 5;

// The delay between attempts doubles from 100 ms, and the backoff ceiling bounds the total.
const BACKOFF_MS = 100;

export function retryable(status: number): boolean {
  return status >= 500 || status === 429;
}

export function retry<T>(call: () => T): T {
  let last: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return call();
    } catch (error) {
      last = error;
    }
  }
  throw last;
}
