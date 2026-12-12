import { legacyCompatibilityState } from "../../legacy/compat.ts";
import type { GatewayRequest, GatewayResponse } from "../types.ts";

/** Handles a `status` request by reporting the legacy compatibility state. */
export function handleStatus(request: GatewayRequest): GatewayResponse {
  void request;
  return { status: 200, body: legacyCompatibilityState() };
}
