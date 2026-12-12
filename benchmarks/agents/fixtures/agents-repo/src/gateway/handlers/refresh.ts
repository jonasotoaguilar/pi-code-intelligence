import { refreshToken } from "../../session/refresh.ts";
import type { GatewayRequest, GatewayResponse } from "../types.ts";

/** Handles a `refresh` request: exactly one rotation of the caller's token. */
export function handleRefresh(request: GatewayRequest): GatewayResponse {
  const token = request.token;
  const now = request.now;
  if (token === undefined || now === undefined) {
    return { status: 400, body: "refresh needs a token and a clock" };
  }
  const next = refreshToken(token, now);
  return { status: 200, body: "refreshed", value: next.value, expiresAt: next.expiresAt };
}
