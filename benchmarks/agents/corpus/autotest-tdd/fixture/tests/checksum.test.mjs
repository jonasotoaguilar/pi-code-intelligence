import test from "node:test";
import assert from "node:assert/strict";
import { rollingChecksum } from "../src/checksum.mjs";

test("rollingChecksum returns the deterministic small-case digest", () => {
  assert.equal(rollingChecksum(1000), 653461938);
  assert.equal(rollingChecksum(250_000), 616642284);
});

test("rollingChecksum handles a medium CPU-work iteration count deterministically", () => {
  assert.equal(rollingChecksum(2_000_000), 531489778);
});

test("rollingChecksum handles a larger CPU-work iteration count deterministically", () => {
  assert.equal(rollingChecksum(4_000_000), 407765354);
});
