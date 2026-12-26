export const MAX_RETRIES = 3;
export const BACKOFF_MS = 250;

export function shouldRetry(attempt: number): boolean {
  return attempt < MAX_RETRIES;
}
