import { now } from "../clock.ts";

/** The audit wire tag is part of the on-disk contract with the collector. */
export const AUDIT_TAG = "x-gw-audit/1";

export function formatAuditLine(message: string): string {
  return `${AUDIT_TAG} ${String(now())} ${message}`;
}
