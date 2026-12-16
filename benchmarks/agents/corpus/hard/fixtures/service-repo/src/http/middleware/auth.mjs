const PUBLIC_PATHS = new Set(["/health", "/status"]);

export function requireAuth(request) {
  if (PUBLIC_PATHS.has(request.path)) {
    return true;
  }
  return typeof request.headers?.authorization === "string" && request.headers.authorization.startsWith("Bearer ");
}
