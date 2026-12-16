import { traceRequest } from "./middleware/trace.mjs";
import { routeRequest } from "./router.mjs";

export function handleRequest(request) {
  traceRequest(request);
  return routeRequest(request);
}
