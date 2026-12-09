import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveRolePolicy } from "../../../lib/policy/policies.ts";

const allTools = ["read", "grep", "bash", "edit", "write", "find", "ls", "explore", "recall"];
const allFeatures = {
  explore: true,
  recall: true,
  prefetch: true,
  outputShaping: true,
  knowledgeRetrieval: true,
};

test("each built-in role resolves its documented retrieval policy", () => {
  const retrievals: Array<[string, string]> = [
    ["default", "selective"],
    ["orchestrator", "architecture"],
    ["explorer", "structural"],
    ["worker", "scoped"],
    ["verify", "actual-changes"],
  ];
  for (const [role, retrieval] of retrievals) {
    const policy = resolveRolePolicy({ role, features: allFeatures, tools: allTools });
    assert.equal(policy.retrieval, retrieval, role);
    assert.equal(policy.fallback, false, role);
    assert.equal(policy.role, role);
  }
});

test("a role policy only reports features that are enabled", () => {
  const policy = resolveRolePolicy({
    role: "worker",
    features: { explore: true, recall: false, prefetch: true, outputShaping: false },
    tools: allTools,
  });
  assert.deepEqual(policy.features, ["explore", "prefetch"]);
});

test("a role policy only reports tools the host makes active", () => {
  const policy = resolveRolePolicy({
    role: "worker",
    features: allFeatures,
    tools: ["read", "grep", "edit", "explore"],
  });
  assert.deepEqual(policy.tools, ["read", "grep", "edit", "explore"]);
});

test("an unrecognized role falls back to the safe default policy", () => {
  const policy = resolveRolePolicy({ role: "house-style", features: allFeatures, tools: allTools });
  assert.equal(policy.role, "house-style");
  assert.equal(policy.retrieval, "selective");
  assert.equal(policy.fallback, true);
  assert.deepEqual(
    policy.features,
    ["explore", "recall", "prefetch", "outputShaping", "knowledgeRetrieval"],
  );
});

test("the policy resolver does not consult prompt text or assets", () => {
  // The input has no prompt field at all: policy is fully determined by role, features and tools.
  const first = resolveRolePolicy({ role: "explorer", features: allFeatures, tools: allTools });
  const second = resolveRolePolicy({ role: "explorer", features: allFeatures, tools: allTools });
  assert.deepEqual(first, second);
  assert.deepEqual(Object.keys(first).sort(), ["fallback", "features", "purpose", "retrieval", "role", "tools"]);
});
