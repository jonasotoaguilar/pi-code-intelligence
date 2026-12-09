import { validateSession } from "../../src/session/validate.ts";
import { createSession } from "../support/harness.ts";

it("accepts a fresh session", () => {
  expect(validateSession(createSession("c"))).toBe(true);
});

it("rejects expired sessions", () => {
  const expired = { ...createSession("d"), expiresAt: 0 };
  expect(validateSession(expired)).toBe(false);
});
