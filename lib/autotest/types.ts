/**
 * Shared domain types of the auto-test module. Production code here never imports
 * `lib/pi` and never executes repository scripts; adapters read manifests/text only.
 */

export const TEST_OUTCOMES = ["pass", "fail", "error", "skip", "flaky"] as const;
export type TestOutcome = (typeof TEST_OUTCOMES)[number];

export const TEST_KINDS = ["unit", "component", "integration", "e2e", "unknown"] as const;
export type TestKind = (typeof TEST_KINDS)[number];

export const TEST_GRANULARITIES = ["symbol", "file", "suite", "package"] as const;
export type TestGranularity = (typeof TEST_GRANULARITIES)[number];

export const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX_PATTERN.test(value);
}

export function isTestOutcome(value: unknown): value is TestOutcome {
  return typeof value === "string" && (TEST_OUTCOMES as readonly string[]).includes(value);
}

export function isTestKind(value: unknown): value is TestKind {
  return typeof value === "string" && (TEST_KINDS as readonly string[]).includes(value);
}

export function isTestGranularity(value: unknown): value is TestGranularity {
  return typeof value === "string" && (TEST_GRANULARITIES as readonly string[]).includes(value);
}
