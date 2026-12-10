import assert from "node:assert/strict";
import { test } from "node:test";

import { PipelineError, describeError } from "../../src/pipeline/errors.ts";

test("names the stage of a pipeline error", () => {
  assert.equal(describeError(new PipelineError("dispatch", "stage list is empty")), "dispatch: stage list is empty");
});

test("falls back to the message of any other error", () => {
  assert.equal(describeError(new Error("plain")), "plain");
  assert.equal(describeError("text"), "text");
});
