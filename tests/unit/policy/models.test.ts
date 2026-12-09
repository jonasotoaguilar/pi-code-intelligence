import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveModelProfile } from "../../../lib/policy/models.ts";

const config = {
  default: "universal",
  routing: {
    "example/model-a": "explicit",
    "model-b": "concise",
  },
};

test("with no model id the configured default profile applies and is unresolved", () => {
  assert.deepEqual(resolveModelProfile({}, config), {
    profile: "universal",
    source: "default",
    resolved: false,
    reason: "no model id; using the configured default profile",
  });
});

test("an exact provider/model routing entry selects the explicit profile", () => {
  assert.deepEqual(resolveModelProfile({ provider: "example", modelId: "model-a" }, config), {
    profile: "explicit",
    source: "routing",
    resolved: true,
    reason: 'routing entry for model "example/model-a"',
  });
});

test("a bare model-id routing entry selects the concise profile", () => {
  assert.deepEqual(resolveModelProfile({ modelId: "model-b" }, config), {
    profile: "concise",
    source: "routing",
    resolved: true,
    reason: 'routing entry for model "model-b"',
  });
});

test("the provider/model key wins over a bare model-id key", () => {
  const both = {
    default: "universal",
    routing: {
      "example/model-b": "explicit",
      "model-b": "concise",
    },
  };
  assert.equal(resolveModelProfile({ provider: "example", modelId: "model-b" }, both).profile, "explicit");
});

test("an unmapped model id is unresolved and uses the configured default", () => {
  assert.deepEqual(resolveModelProfile({ provider: "example", modelId: "unknown" }, config), {
    profile: "universal",
    source: "default",
    resolved: false,
    reason: 'no routing entry for model "example/unknown"; using the configured default profile',
  });
});

test("a mapping to a custom profile is accepted", () => {
  const custom = { default: "universal", routing: { "example/model-a": "house-style" } };
  const resolution = resolveModelProfile({ provider: "example", modelId: "model-a" }, custom);
  assert.equal(resolution.profile, "house-style");
  assert.equal(resolution.resolved, true);
});
