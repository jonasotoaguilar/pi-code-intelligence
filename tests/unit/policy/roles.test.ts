import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveRole } from "../../../lib/policy/roles.ts";

const config = {
  default: "default",
  routing: {
    "gentle-ai-worker": "worker",
    "gentle-ai-verify": "verify",
  },
};

test("an explicit role wins over routing and the configured default", () => {
  assert.deepEqual(resolveRole({ explicitRole: "explorer", agentName: "gentle-ai-worker" }, config), {
    role: "explorer",
    source: "explicit",
    resolved: true,
    reason: "explicit role signal",
  });
});

test("an exact agent-name routing entry selects its configured role", () => {
  assert.deepEqual(resolveRole({ agentName: "gentle-ai-worker" }, config), {
    role: "worker",
    source: "routing",
    resolved: true,
    reason: 'routing entry for agent "gentle-ai-worker"',
  });
});

test("routing matching is exact, not case-insensitive", () => {
  const resolution = resolveRole({ agentName: "Gentle-AI-Worker" }, config);
  assert.equal(resolution.role, "default");
  assert.equal(resolution.source, "default");
  assert.equal(resolution.resolved, false);
});

test("with no signal the role is unresolved and the configured default applies without guessing", () => {
  assert.deepEqual(resolveRole({}, config), {
    role: "default",
    source: "default",
    resolved: false,
    reason: "no explicit role or agent-name signal; using the configured default",
  });
});

test("an unmapped agent name is unresolved and uses the configured default", () => {
  assert.deepEqual(resolveRole({ agentName: "unknown-agent" }, config), {
    role: "default",
    source: "default",
    resolved: false,
    reason: 'no routing entry for agent "unknown-agent"; using the configured default',
  });
});

test("an invalid explicit role is unresolved and falls back safely", () => {
  const resolution = resolveRole({ explicitRole: "Worker Profile" }, config);
  assert.equal(resolution.role, "default");
  assert.equal(resolution.resolved, false);
  assert.equal(resolution.reason, "explicit role is not a valid role name; using the configured default");
});

test("a valid custom role name from an explicit signal is accepted", () => {
  const resolution = resolveRole({ explicitRole: "custom-profile_2" }, config);
  assert.equal(resolution.role, "custom-profile_2");
  assert.equal(resolution.source, "explicit");
  assert.equal(resolution.resolved, true);
});

test("the configured default may itself be a custom profile", () => {
  const custom = { default: "house-style", routing: {} };
  assert.deepEqual(resolveRole({}, custom), {
    role: "house-style",
    source: "default",
    resolved: false,
    reason: "no explicit role or agent-name signal; using the configured default",
  });
});
