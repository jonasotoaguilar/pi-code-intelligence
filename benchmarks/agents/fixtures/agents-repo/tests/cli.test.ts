import assert from "node:assert/strict";
import { test } from "node:test";

import { main } from "../src/cli.ts";

test("prints the trace line and every emitted event", () => {
  assert.deepEqual(main([" Alpha "]), ["plan cost=2", "event=pipeline.stage.skipped"]);
});
