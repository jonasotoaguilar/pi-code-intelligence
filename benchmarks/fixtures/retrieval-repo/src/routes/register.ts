import type { Handler } from "../gateway/router.ts";
import { refreshHandler, rotateHandler, auditHandler } from "../gateway/handlers.ts";

/** Route table for the gateway; the string keys are the protocol names clients send. */
export const ROUTES: Readonly<Record<string, string>> = {
  refresh: "/v2/session/refresh",
  rotate: "/v2/session/rotate",
  audit: "/v2/audit",
};

/** Registers every handler under the wire name it answers. */
export function registerHandlers(handlers: Record<string, Handler>): void {
  handlers["session.refresh"] = refreshHandler;
  handlers["session.rotate"] = rotateHandler;
  handlers["audit.write"] = auditHandler;
}
