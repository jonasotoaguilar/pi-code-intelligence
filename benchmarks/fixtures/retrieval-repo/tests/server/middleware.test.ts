import { requireSession } from "../../src/server/middleware.ts";
import { createSession } from "../support/harness.ts";

it("requires a session for a request", () => {
  const state = createSession("e");
  const session = requireSession({ headers: { "x-gw-session": `${state.id}:${state.token}` } });
  expect(session.id).toBe("e");
});
