import test from "node:test";
import assert from "node:assert/strict";

import { widgetValue } from "../../src/widget.mjs";

test("widget component renders value", () => {
  assert.equal(widgetValue(), 7);
});
