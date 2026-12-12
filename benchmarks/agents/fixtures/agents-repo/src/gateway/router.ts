import { resolveHandler } from "./handlers/index.ts";
import type { GatewayRequest, GatewayResponse } from "./types.ts";

/** The answer for a request name that no handler module claims. */
export const NOT_FOUND_RESPONSE: GatewayResponse = { status: 404, body: "unknown handler" };

/**
 * Routes one gateway request. The handler is chosen and loaded at runtime, so the call that
 * finally runs has no edge in a static import graph.
 */
export async function routeRequest(request: GatewayRequest): Promise<GatewayResponse> {
  const handler = await resolveHandler(request.name);
  if (handler === undefined) {
    return NOT_FOUND_RESPONSE;
  }
  return handler(request);
}
