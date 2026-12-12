import type { Token } from "../session/token.ts";

/**
 * The request and response shapes the gateway route function moves between the router, the
 * handler registry and a handler module.
 */

export interface GatewayRequest {
  readonly name: string;
  readonly token?: Token;
  readonly now?: number;
}

export interface GatewayResponse {
  readonly status: number;
  readonly body: string;
  readonly value?: string;
  readonly expiresAt?: number;
}
