import assert from "node:assert/strict";
import { test } from "node:test";

import { SINK_BUFFER_LINES, SINK_NAMES, sinkEnabled } from "../../src/telemetry/sinks.ts";

test("knows the sinks this build writes to", () => {
  assert.deepEqual([...SINK_NAMES], ["stdout", "file"]);
  assert.equal(sinkEnabled("file"), true);
  assert.equal(sinkEnabled("socket"), false);
});

test("buffers a bounded number of lines", () => {
  assert.equal(SINK_BUFFER_LINES, 256);
});
