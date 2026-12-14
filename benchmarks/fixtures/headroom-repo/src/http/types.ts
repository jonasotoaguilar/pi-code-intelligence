import type { Request, Response } from "../contracts/http.ts";

/** What a handler module exports: one function, and the router calls exactly that name. */
export interface HandlerModule {
  handle(request: Request): Promise<Response>;
}
