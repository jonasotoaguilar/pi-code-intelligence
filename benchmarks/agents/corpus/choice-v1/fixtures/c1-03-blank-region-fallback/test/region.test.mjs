import test from "node:test";
import assert from "node:assert/strict";
import { effectiveRegion } from "../src/region.ts";
test("blank region uses the default", () => assert.equal(effectiveRegion("  "), "eu-west-1"));
