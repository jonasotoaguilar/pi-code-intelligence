import { dispatch, type Handler } from "../gateway/router.ts";
import { requireSession, type Request } from "./middleware.ts";

/** Entry point: authenticate, then dispatch the wire name to its handler. */
export function handleRequest(
  request: Request & { body: { name: string } },
  handlers: Record<string, Handler>,
): unknown {
  requireSession(request);
  return dispatch(handlers, request.body.name, request.body);
}
