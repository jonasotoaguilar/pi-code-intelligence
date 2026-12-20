import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEFAULT_EXPLORE_BUDGETS, asksForTests, widenForEnumeration } from "../../../../lib/intelligence/retrieval/budgets.ts";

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

describe("test-demand questions are recognized for evidence precedence", () => {
  it("recognizes direct and paraphrase requests for tests", () => {
    for (const query of [
      "which tests cover refreshSession?",
      "What tests exercise refreshSession?",
      "find tests for refreshSession",
      "Test coverage for refreshSession",
      "tests that verify refreshSession",
      "regression tests for token-budget enforcement",
    ]) {
      assert.equal(asksForTests(query), true, query);
    }
  });

  it("does not treat a bare symbol or an unrelated question as a tests request", () => {
    for (const query of [
      "tests",
      "refreshSession",
      "who calls refreshSession?",
      "where is createServer defined",
      "where is test defined?",
      "where is spec defined?",
      "where is test defined in src/session.ts",
      "find spec",
      "which files contain tests?",
    ]) {
      assert.equal(asksForTests(query), false, query);
    }
  });
});

// `explore` owns what a pattern cannot express: callers, impact, flow and complete sets (S4). The
// canonical structural question is "who calls X", and it asks for a set of callers even though it
// contains no word from the enumeration list, so it was answered with the lookup caps and truncated.
describe("relation questions ask for a set and widen the same caps", () => {
  it("widens the caps for a who-calls question", () => {
    const budgets = widenForEnumeration("who calls refreshSession", DEFAULT_EXPLORE_BUDGETS);
    assert.ok(budgets.initialCandidates > DEFAULT_EXPLORE_BUDGETS.initialCandidates, "candidates");
    assert.ok(budgets.perGroupLimit > DEFAULT_EXPLORE_BUDGETS.perGroupLimit, "perGroup");
    assert.ok(budgets.maxItems > DEFAULT_EXPLORE_BUDGETS.maxItems, "maxItems");
  });

  it("widens for each relation shape a caller can ask for", () => {
    for (const query of [
      "who calls refreshSession",
      "who uses the Context type",
      "callers of createServer",
      "what breaks if I change resolveIntent",
      "what depends on the session store",
      "what references DEFAULT_EXPLORE_BUDGETS",
    ]) {
      const budgets = widenForEnumeration(query, DEFAULT_EXPLORE_BUDGETS);
      assert.ok(budgets.initialCandidates > DEFAULT_EXPLORE_BUDGETS.initialCandidates, `candidates: ${query}`);
      assert.ok(budgets.perGroupLimit > DEFAULT_EXPLORE_BUDGETS.perGroupLimit, `perGroup: ${query}`);
      assert.ok(budgets.maxItems > DEFAULT_EXPLORE_BUDGETS.maxItems, `maxItems: ${query}`);
    }
  });

  it("leaves a single-symbol lookup narrow", () => {
    for (const query of ["parseConfig", "refreshSession", "createServer", "lib/config.ts:42"]) {
      assert.equal(widenForEnumeration(query, DEFAULT_EXPLORE_BUDGETS), DEFAULT_EXPLORE_BUDGETS, query);
    }
  });

  it("widens every enumeration case exactly as before", () => {
    for (const query of [
      "which middleware files import the Context type",
      "list every module that requires ./helpers",
      "all callers of refreshSession",
      "each module that re-exports Context",
      "how many places call parseConfig",
    ]) {
      const budgets = widenForEnumeration(query, DEFAULT_EXPLORE_BUDGETS);
      assert.equal(budgets.initialCandidates, 400, query);
      assert.equal(budgets.perGroupLimit, 60, query);
      assert.equal(budgets.maxItems, 120, query);
    }
  });
});
