import test from "node:test";
import assert from "node:assert/strict";
import { cleanValue } from "../src/clean.mjs";

test("clean value is one", () => {
  assert.equal(cleanValue(), 1);
});
