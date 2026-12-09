/** Attempt cap for the pipeline retry loop. */
export const MAX_ATTEMPTS = 3;

/** Delay before the next attempt: 200 ms, then 400 ms, then 800 ms. */
export function backoffMs(attempt: number): number {
  return 200 * attempt;
}

/** Whether another attempt is allowed after `attempt` failed. */
export function shouldRetry(attempt: number, maxAttempts: number = MAX_ATTEMPTS): boolean {
  return attempt < maxAttempts;
}
