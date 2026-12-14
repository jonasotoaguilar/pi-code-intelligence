import type { Request, Response } from "../contracts/http.ts";
import type { HandlerModule } from "./types.ts";

/** One route in the table: the transport path and the id of the handler module that answers it. */
export interface Route {
  readonly method: string;
  readonly path: string;
  readonly handler: string;
}

/** The route table. A request is answered by the module this table names. */
export const ROUTES: readonly Route[] = [
  { method: "POST", path: "/ledger/entries", handler: "post-entry" },
  { method: "GET", path: "/ledger/search", handler: "search" },
  { method: "GET", path: "/ledger/export", handler: "export" },
  { method: "GET", path: "/assets", handler: "asset" },
  { method: "GET", path: "/avatar", handler: "avatar" },
  { method: "GET", path: "/status", handler: "status" },
];

const LOADED = new Map<string, HandlerModule>();

/**
 * Loads a handler module by the id the route table names.
 *
 * The specifier is built from the id, so the module a request finally runs is chosen when the
 * request arrives and no static import statement names it.
 */
export async function loadHandler(id: string): Promise<HandlerModule | undefined> {
  const cached = LOADED.get(id);
  if (cached !== undefined) {
    return cached;
  }
  const namespace = (await import(`./handlers/${id}.ts`)) as HandlerModule;
  LOADED.set(id, namespace);
  return namespace;
}

/** Routes one request: finds its route, loads the handler and runs it. */
export async function routeRequest(request: Request): Promise<Response> {
  const route = ROUTES.find(
    (candidate) => candidate.method === request.method && candidate.path === request.path,
  );
  if (route === undefined) {
    return { status: 404, body: "no route" };
  }
  const handler = await loadHandler(route.handler);
  if (handler === undefined) {
    return { status: 500, body: "handler unavailable" };
  }
  return await handler.handle(request);
}
