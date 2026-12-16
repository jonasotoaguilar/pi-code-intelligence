import test from "node:test";
import assert from "node:assert/strict";
import { loadLegacy } from "../src/legacy.mjs";

test("legacy loader is callable", () => {
  assert.equal(typeof loadLegacy, "function");
});
