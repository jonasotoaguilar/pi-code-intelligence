import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizeStageName } from "../../src/text/normalize.ts";

test("normalizes a padded name", () => {
  assert.equal(normalizeStageName("  Alpha "), "alpha");
});

test("reports the default when the input is empty", () => {
  assert.equal(normalizeStageName("   "), "");
});
