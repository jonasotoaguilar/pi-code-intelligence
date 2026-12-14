import type { Request } from "../../contracts/http.ts";
import { logEvent } from "../../observability/log.ts";

/**
 * Writes the audit line for a request: the path, the correlation id and the headers with the
 * credential removed. The audit line is read by operators, so it carries what identifies the
 * request and nothing that grants access.
 */
export function auditRequest(request: Request): void {
  const headers: Record<string, string> = { ...request.headers };
  delete headers["authorization"];
  logEvent({
    event: "request",
    path: request.path,
    correlation: request.headers["x-correlation-id"] ?? "none",
    headers,
  });
}
