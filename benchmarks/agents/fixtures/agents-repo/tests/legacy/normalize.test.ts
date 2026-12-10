import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizeStageName } from "../../src/legacy/normalize.ts";

test("normalizes a padded name", () => {
  assert.equal(normalizeStageName("  Alpha "), "Alpha");
});

test("keeps the case of a legacy stage name", () => {
  assert.equal(normalizeStageName("Report"), "Report");
});
