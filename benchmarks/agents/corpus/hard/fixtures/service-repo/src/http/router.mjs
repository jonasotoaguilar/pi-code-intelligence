import { handleHealth } from "./handlers/health.mjs";
import { handleStatus } from "./handlers/status.mjs";
import { handleReport } from "./handlers/reports.mjs";
import { handleSummary } from "./handlers/summary.mjs";
import { handleProfile } from "./handlers/profile.mjs";
import { handleAvatar } from "./handlers/avatar.mjs";
import { handleSearch } from "./handlers/search.mjs";
import { requireAuth } from "./middleware/auth.mjs";
import { auditRequest } from "./middleware/audit.mjs";

const ROUTES = new Map([
  ["GET /health", handleHealth],
  ["GET /status", handleStatus],
  ["GET /reports", handleReport],
  ["GET /reports/summary", handleSummary],
  ["POST /profile", handleProfile],
  ["GET /avatar", handleAvatar],
  ["GET /search", handleSearch],
]);

export function routeRequest(request) {
  if (!requireAuth(request)) {
    return { status: 401, body: "unauthorized" };
  }
  auditRequest(request);
  const handler = ROUTES.get(`${request.method} ${request.path}`);
  if (handler === undefined) {
    return { status: 404, body: "not found" };
  }
  return handler(request);
}
