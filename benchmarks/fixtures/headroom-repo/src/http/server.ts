import type { Request, Response } from "../contracts/http.ts";
import { routeRequest } from "./router.ts";

/** The process entry point: one request in, one response out. */
export async function handleRequest(request: Request): Promise<Response> {
  if (request.method.length === 0) {
    return { status: 400, body: "method required" };
  }
  return await routeRequest(request);
}
