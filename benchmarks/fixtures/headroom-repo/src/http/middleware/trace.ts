import type { Request } from "../../contracts/http.ts";
import { logEvent } from "../../observability/log.ts";

/**
 * Writes the trace line for a request. A trace line identifies a request and nothing else: the
 * headers stay in the request and are never copied here.
 */
export function traceRequest(request: Request): void {
  logEvent({
    event: "trace",
    correlation: request.headers["x-correlation-id"] ?? "none",
    path: request.path,
  });
}
