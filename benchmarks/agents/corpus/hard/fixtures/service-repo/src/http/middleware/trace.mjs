import { logInfo } from "../../util/logger.mjs";

export function traceRequest(request) {
  return logInfo(`${request.method} ${request.path}`);
}
