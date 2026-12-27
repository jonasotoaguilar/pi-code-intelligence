import { shouldRetry } from "./policy.ts";

export function runAttempts(attempt: number): boolean { return shouldRetry(attempt); }
