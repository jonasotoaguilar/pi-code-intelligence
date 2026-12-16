import { redactHeaders } from "../../util/redact.mjs";

export function auditRequest(request) {
  return { path: request.path, headers: redactHeaders(request.headers) };
}
