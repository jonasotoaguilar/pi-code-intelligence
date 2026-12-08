import { createRouter, dispatch } from "../../src/gateway/router.ts";
import { registerHandlers } from "../../src/routes/register.ts";
import { createSession } from "../support/harness.ts";

it("dispatches the session.refresh wire name", () => {
  const router = createRouter();
  registerHandlers(router.handlers);
  const payload = createSession("f");
  const result = dispatch(router.handlers, "session.refresh", payload) as { token: string };
  expect(result.token).toBeTruthy();
});

it("dispatches the audit.write wire name", () => {
  const router = createRouter();
  registerHandlers(router.handlers);
  expect(dispatch(router.handlers, "audit.write", "entry")).toEqual({ written: true });
});
