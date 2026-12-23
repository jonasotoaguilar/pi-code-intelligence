import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  auditStablePrefixOrder,
  deliveredSectionOrder,
  STABLE_PREFIX_ORDER,
} from "../../../../lib/intelligence/context/stable-prefix.ts";

describe("stable-prefix ordering audit (slice 5)", () => {
  it("documented order is project-rules, global, role, model, then volatile tail", () => {
    assert.deepEqual([...STABLE_PREFIX_ORDER], ["project-rules", "global", "role", "model"]);
    const ok = auditStablePrefixOrder(["project-rules", "global", "role", "model", "prefetch", "memory", "handoff"]);
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.violations, []);
  });

  it("accepts subsequences (omitted sections) and the empty delivery", () => {
    assert.equal(auditStablePrefixOrder(["global", "model"]).ok, true);
    assert.equal(auditStablePrefixOrder([]).ok, true);
    assert.equal(auditStablePrefixOrder(["memory"]).ok, true);
  });

  it("flags a stable section appearing after a volatile one", () => {
    const bad = auditStablePrefixOrder(["global", "memory", "role"]);
    assert.equal(bad.ok, false);
    assert.ok(bad.violations.some((v) => v.includes("role")), bad.violations.join(";"));
  });

  it("flags reordered stable sections and duplicates", () => {
    assert.equal(auditStablePrefixOrder(["role", "global"]).ok, false);
    const dup = auditStablePrefixOrder(["global", "global"]);
    assert.equal(dup.ok, false);
    assert.ok(dup.violations.some((v) => v.includes("duplicate")));
  });

  it("flags unknown section names instead of guessing their rank", () => {
    const bad = auditStablePrefixOrder(["global", "mystery"]);
    assert.equal(bad.ok, false);
    assert.ok(bad.violations.some((v) => v.includes("unknown-section:mystery")));
  });

  it("deliveredSectionOrder lists applied sections in delivery order, project rules first", () => {
    const order = deliveredSectionOrder({
      projectRules: true,
      sections: [
        { name: "global", status: "applied" },
        { name: "role", status: "omitted" },
        { name: "model", status: "applied" },
        { name: "prefetch", status: "applied" },
      ],
      memory: true,
      handoff: false,
    });
    assert.deepEqual(order, ["project-rules", "global", "model", "prefetch", "memory"]);
    assert.equal(auditStablePrefixOrder(order).ok, true);
  });
});
