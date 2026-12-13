import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEFAULT_EXPLORE_BUDGETS, widenForEnumeration } from "../../../../lib/intelligence/retrieval/budgets.ts";

// The measured defect (odd/tasks/explore-capability.md, L6): a 28-file enumeration came back as 8
// files because `initialCandidates: 50` and `perGroupLimit: 8` cut the answer before ranking mattered.
describe("enumeration questions widen the caps that cut a set answer", () => {
  it("widens candidates and per-group slots for a question that asks for a set", () => {
    for (const query of [
      "which middleware files import the Context type",
      "list every module that requires ./helpers",
      "all callers of refreshSession",
    ]) {
      const budgets = widenForEnumeration(query, DEFAULT_EXPLORE_BUDGETS);
      assert.ok(budgets.initialCandidates > DEFAULT_EXPLORE_BUDGETS.initialCandidates, `candidates: ${query}`);
      assert.ok(budgets.perGroupLimit > DEFAULT_EXPLORE_BUDGETS.perGroupLimit, `perGroup: ${query}`);
      assert.ok(budgets.maxItems > DEFAULT_EXPLORE_BUDGETS.maxItems, `maxItems: ${query}`);
    }
  });

  it("leaves a lookup that asks for one thing exactly as it shipped", () => {
    for (const query of ["refreshSession", "where is createServer defined", "session.ts:42"]) {
      assert.equal(widenForEnumeration(query, DEFAULT_EXPLORE_BUDGETS), DEFAULT_EXPLORE_BUDGETS, query);
    }
  });

  it("keeps the token and deadline budgets, which bound cost rather than coverage", () => {
    const budgets = widenForEnumeration("which files import the Context type", DEFAULT_EXPLORE_BUDGETS);
    assert.equal(budgets.maxModelTokens, DEFAULT_EXPLORE_BUDGETS.maxModelTokens);
    assert.equal(budgets.deadlineMs, DEFAULT_EXPLORE_BUDGETS.deadlineMs);
  });

  it("never narrows a caller's own wider budget", () => {
    const wider = { ...DEFAULT_EXPLORE_BUDGETS, initialCandidates: 900, perGroupLimit: 90, maxItems: 300 };
    assert.equal(widenForEnumeration("which files import the Context type", wider), wider);
  });
});
