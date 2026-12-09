import { formatAuditLine } from "./format.ts";
import { appendLine } from "./append.ts";

const AUDIT_PATH = "var/audit.log";

/** Records one audit entry; the collector reads the same tag the formatter wrote. */
export function writeAudit(message: string): void {
  appendLine(AUDIT_PATH, formatAuditLine(message));
}
