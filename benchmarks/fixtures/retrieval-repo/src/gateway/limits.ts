/** Retry policy derived from the configuration value retryBudget. */
export function attemptsFor(retryBudget: number): number {
  return Math.max(1, Math.min(retryBudget, 5));
}
