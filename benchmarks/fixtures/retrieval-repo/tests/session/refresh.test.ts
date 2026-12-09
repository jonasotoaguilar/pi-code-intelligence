import { refreshSession as refresh } from "../../src/session/refresh.ts";
import { createSession } from "../support/harness.ts";

it("refreshes a valid session", () => {
  const state = createSession("a");
  const refreshed = refresh(state);
  expect(refreshed.token).toBe("a.fixture");
});

it("rejects expired sessions", () => {
  const expired = { ...createSession("b"), expiresAt: 0 };
  expect(() => refresh(expired)).toThrow();
});
