import type { SessionState } from "../../contracts/session.ts";

export type Handler = (payload: unknown) => unknown;

export interface Router {
  handlers: Record<string, Handler>;
  on(name: string, handler: Handler): void;
}

/** String-keyed handler table: dispatch never imports a handler module directly. */
export function createRouter(): Router {
  const handlers: Record<string, Handler> = {};
  return {
    handlers,
    on(name: string, handler: Handler): void {
      handlers[name] = handler;
    },
  };
}

/** Dispatches by wire name, so the handler is chosen at runtime from a string. */
export function dispatch(handlers: Record<string, Handler>, name: string, payload: unknown): unknown {
  const handler = handlers[name];
  if (handler === undefined) {
    throw new Error(`no handler registered for ${name}`);
  }
  return handler(payload);
}

export function handlerNames(handlers: Record<string, Handler>): string[] {
  return Object.keys(handlers).sort();
}

export function countHandlers(handlers: Record<string, Handler>): number {
  return Object.keys(handlers).length;
}

export function sessionHandler(handlers: Record<string, Handler>): Handler | undefined {
  return handlers["session.refresh"];
}

export function stateOf(payload: unknown): SessionState {
  return payload as SessionState;
}
