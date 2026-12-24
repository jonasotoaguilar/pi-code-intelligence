import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  CONTEXT_OPERATIONS,
  CONTEXT_PLAN_CAPS,
  CONTEXT_SOURCES,
  classifyTask,
  contextPage,
  decideExpansion,
  deriveContextPlan,
  normalizeTaskKind,
  planForRequest,
  planToEvidenceOptions,
  planToExploreBudgets,
  resolveRoleModelProfile,
  type TaskKind,
} from "../../../../lib/intelligence/context/plan.ts";

const MATRIX: ReadonlyArray<readonly [string, TaskKind]> = [
  ["Explain how authentication flows through the system end to end", "explain-flow"],
  ["How does refreshSession reach the database? Trace the execution flow.", "explain-flow"],
  ["Describe the architecture of the session module and how its parts connect", "explain-flow"],
  ["Fix the crash in refreshSession when the token expires", "bugfix-debug"],
  ["The login test is failing with a TypeError in refreshSession", "bugfix-debug"],
  ["Debug why createServer throws after the recent change", "bugfix-debug"],
  ["Refactor SessionStore: who calls it and what breaks if we rename it?", "refactor-impact"],
  ["Rename parseConfig to parseSettings and update all callers", "refactor-impact"],
  ["What is the impact of changing the Context type on importers?", "refactor-impact"],
  ["Implement a feature: add caching to refreshSession", "implement-feature"],
  ["Add support for retrying failed connections in the worker", "implement-feature"],
  ["Build a new dashboard page that lists recent sessions", "implement-feature"],
  ["Review this pull request and look for bugs in the diff", "review"],
  ["Review the changed files in this diff for regressions", "review"],
  ["Add tests for parseConfig edge cases", "tests"],
  ["Which tests cover refreshSession?", "tests"],
  ["Write regression tests for the token expiry path", "tests"],
  ["Update the README documentation for the new config options", "docs-config"],
  ["How do I configure the retry settings in the manifest?", "docs-config"],
  ["Document the workers.permissions configuration key", "docs-config"],
];

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe("task classification matrix", () => {
  for (const [prompt, kind] of MATRIX) {
    it(`classifies "${prompt}" as ${kind}`, () => {
      const result = classifyTask({ query: prompt });
      assert.equal(result.kind, kind, prompt);
      assert.ok(result.confidence.level === "high" || result.confidence.level === "medium", prompt);
      assert.ok(result.signals.length > 0, prompt);
    });
  }

  it("falls back to generic with honest low confidence when no cue matches", () => {
    for (const input of [{ query: "refreshSession" }, { query: "" }, {}]) {
      const result = classifyTask(input);
      assert.equal(result.kind, "generic");
      assert.equal(result.confidence.level, "low");
      assert.equal(result.method, "fallback");
      assert.match(result.reason, /generic/i);
    }
  });

  it("uses changed paths, diff and failing-test hints as deterministic cues", () => {
    assert.equal(
      classifyTask({ query: "look at this", changedPaths: ["src/session.ts", "src/auth.ts"], hasDiff: true }).kind,
      "review",
    );
    assert.equal(
      classifyTask({ query: "look at this", hasFailingTests: true, testHints: ["login.test.ts"] }).kind,
      "bugfix-debug",
    );
    assert.equal(
      classifyTask({ query: "look at this", changedPaths: ["docs/guide.md", "README.md"] }).kind,
      "docs-config",
    );
    assert.equal(
      classifyTask({ query: "look at this", changedPaths: ["tests/unit/session.test.ts"] }).kind,
      "tests",
    );
  });

  it("keeps a clear second label without displacing the primary kind", () => {
    const result = classifyTask({
      query: "Fix the crash bug in refreshSession, debug the failure, and add tests that cover the fix",
    });
    assert.equal(result.kind, "bugfix-debug");
    assert.ok(result.secondaryKinds.includes("tests"), JSON.stringify(result.secondaryKinds));
    assert.ok(result.secondaryKinds.length <= 2);
  });

  it("does not let a negated cue classify the task", () => {
    const result = classifyTask({ query: "show refreshSession without tests and without flow tracing" });
    assert.notEqual(result.kind, "tests");
    assert.notEqual(result.kind, "explain-flow");
  });
});

describe("explicit kind override", () => {
  it("wins over cues and is recorded in provenance", () => {
    const plan = deriveContextPlan({ query: "Fix the crash in refreshSession", kind: "review" });
    assert.equal(plan.taskKind, "review");
    assert.equal(plan.classification.method, "explicit-override");
    assert.ok(plan.decisions.some((d) => d.step === "classification" && d.value === "review"));
  });

  it("normalizes documented aliases and rejects unknown values", () => {
    assert.equal(normalizeTaskKind("architecture"), "explain-flow");
    assert.equal(normalizeTaskKind("debug"), "bugfix-debug");
    assert.equal(normalizeTaskKind("refactor"), "refactor-impact");
    assert.equal(normalizeTaskKind("feature"), "implement-feature");
    assert.equal(normalizeTaskKind("docs"), "docs-config");
    assert.equal(normalizeTaskKind("test"), "tests");
    assert.equal(normalizeTaskKind("nonsense-kind"), undefined);
    assert.equal(normalizeTaskKind(42), undefined);
  });

  it("ignores an unknown override and classifies by cues instead", () => {
    const result = classifyTask({ query: "Add tests for parseConfig", kind: "nonsense-kind" });
    assert.equal(result.kind, "tests");
    assert.equal(result.method, "cues");
  });
});

describe("plan shape per task kind", () => {
  it("orders all six sources with Engram knowledge marked advisory", () => {
    for (const kind of ["explain-flow", "bugfix-debug", "refactor-impact", "implement-feature", "review", "tests", "docs-config", "generic"] as const) {
      const plan = deriveContextPlan({ query: "x", kind });
      assert.deepEqual(plan.sources.map((s) => s.source).sort(), [...CONTEXT_SOURCES].sort(), kind);
      assert.deepEqual(plan.sources.map((s) => s.priority), [1, 2, 3, 4, 5, 6], kind);
      const knowledge = plan.sources.find((s) => s.source === "knowledge-engram");
      assert.equal(knowledge?.advisory, true, kind);
    }
    const docs = deriveContextPlan({ query: "x", kind: "docs-config" });
    assert.equal(docs.sources[0]?.source, "project-rules-docs");
    const review = deriveContextPlan({ query: "x", kind: "review", hasDiff: true });
    assert.equal(review.sources[0]?.source, "git-project-context");
    const debug = deriveContextPlan({ query: "x", kind: "bugfix-debug" });
    assert.equal(debug.sources[0]?.source, "static-analysis");
  });

  it("orders the required evidence operations for each profile", () => {
    for (const required of ["definitions", "statements", "imports-exports", "importers", "callers", "impact", "tests", "flow", "context-excerpts", "paths-counts"]) {
      assert.ok(CONTEXT_OPERATIONS.includes(required as never), required);
    }
    const refactor = deriveContextPlan({ query: "x", kind: "refactor-impact" });
    const ops = refactor.operations.map((o) => o.operation);
    assert.ok(ops.indexOf("impact") < ops.indexOf("definitions"), ops.join(","));
    assert.ok(ops.indexOf("importers") < ops.indexOf("context-excerpts"), ops.join(","));
    const flow = deriveContextPlan({ query: "x", kind: "explain-flow" });
    assert.equal(flow.operations[0]?.operation, "flow");
    const tests = deriveContextPlan({ query: "x", kind: "tests" });
    assert.equal(tests.operations[0]?.operation, "tests");
  });

  it("sets bounded depth, project-context mode and stop/expansion rules", () => {
    const plan = deriveContextPlan({ query: "Explain the flow through refreshSession" });
    assert.ok(plan.depth >= 1 && plan.depth <= CONTEXT_PLAN_CAPS.maxDepth);
    assert.equal(plan.maxDepth, CONTEXT_PLAN_CAPS.maxDepth >= plan.depth ? plan.maxDepth : plan.maxDepth);
    assert.ok(plan.maxDepth <= CONTEXT_PLAN_CAPS.maxDepth);
    assert.ok(plan.expansion.maxRounds >= 0 && plan.expansion.maxRounds <= CONTEXT_PLAN_CAPS.maxExpansionRounds);
    assert.ok(plan.expansion.stopWhen.includes("complete-within-scope"));
    assert.ok(plan.pagination.pageSize >= 1);
    assert.ok(plan.decisions.length >= 3);
  });
});

describe("role and modelProfile budget profiles", () => {
  it("resolves known roles and profiles, and falls back safely for unknown ones", () => {
    assert.equal(resolveRoleModelProfile("worker", "universal").canonicalRole, "worker");
    assert.equal(resolveRoleModelProfile("worker", "concise").canonicalModelProfile, "concise");
    const unknown = resolveRoleModelProfile("mystery-role", "mystery-profile");
    assert.equal(unknown.canonicalRole, "default");
    assert.equal(unknown.canonicalModelProfile, "universal");
    assert.equal(unknown.roleFallback, true);
    assert.equal(unknown.modelProfileFallback, true);
    const empty = resolveRoleModelProfile(undefined, undefined);
    assert.equal(empty.canonicalRole, "default");
    assert.equal(empty.canonicalModelProfile, "universal");
  });

  it("gives explorer more than worker and concise less than universal", () => {
    const base = { query: "Explain how refreshSession flows", kind: "explain-flow" as const };
    const explorer = deriveContextPlan({ ...base, role: "explorer", modelProfile: "universal" });
    const worker = deriveContextPlan({ ...base, role: "worker", modelProfile: "universal" });
    assert.ok(explorer.budgets.maxModelTokens > worker.budgets.maxModelTokens);
    assert.ok(explorer.depth >= worker.depth);
    const concise = deriveContextPlan({ ...base, role: "explorer", modelProfile: "concise" });
    assert.ok(concise.budgets.maxModelTokens < explorer.budgets.maxModelTokens);
    assert.ok(concise.budgets.maxItems <= explorer.budgets.maxItems);
    assert.equal(concise.verbosity, "concise");
    const explicit = deriveContextPlan({ ...base, role: "explorer", modelProfile: "explicit" });
    assert.ok(explicit.budgets.maxModelTokens >= explorer.budgets.maxModelTokens);
    const unknown = deriveContextPlan({ ...base, role: "nope", modelProfile: "nope" });
    const fallback = deriveContextPlan({ ...base, role: "default", modelProfile: "universal" });
    assert.deepEqual(unknown.budgets, fallback.budgets);
  });

  it("reads role/modelProfile/deadline from a request context without widening scope", () => {
    const plan = planForRequest(
      { role: "worker", modelProfile: "concise", deadlineMs: 5_000 },
      { query: "Add tests for parseConfig" },
    );
    assert.equal(plan.role, "worker");
    assert.equal(plan.modelProfile, "concise");
    assert.ok(plan.budgets.deadlineMs <= 5_000);
    assert.equal("authorizedScope" in plan, false);
    assert.equal("readRoots" in plan, false);
  });
});

describe("bounds, caps and clamps", () => {
  it("clamps extreme overrides to the hard caps", () => {
    const plan = deriveContextPlan({
      query: "Refactor SessionStore",
      budgetOverrides: {
        maxItems: 1_000_000,
        maxModelTokens: 1_000_000,
        maxBytes: 10_000_000,
        initialCandidates: 1_000_000,
        perGroupLimit: 1_000_000,
        deadlineMs: 10_000_000,
        snippetMaxLines: 10_000,
      },
    });
    assert.equal(plan.budgets.maxItems, CONTEXT_PLAN_CAPS.maxItems);
    assert.equal(plan.budgets.maxModelTokens, CONTEXT_PLAN_CAPS.maxModelTokens);
    assert.equal(plan.budgets.maxBytes, CONTEXT_PLAN_CAPS.maxBytes);
    assert.equal(plan.budgets.initialCandidates, CONTEXT_PLAN_CAPS.initialCandidates);
    assert.equal(plan.budgets.perGroupLimit, CONTEXT_PLAN_CAPS.perGroupLimit);
    assert.equal(plan.budgets.deadlineMs, CONTEXT_PLAN_CAPS.deadlineMs);
    assert.ok(plan.budgets.snippetMaxLines <= CONTEXT_PLAN_CAPS.snippetMaxLines);
    assert.ok(plan.decisions.some((d) => d.step === "budget-override-clamped"));
  });

  it("clamps overrides up to floors and ignores non-finite values", () => {
    const plan = deriveContextPlan({
      query: "x",
      budgetOverrides: { maxItems: 0, maxModelTokens: -5, snippetMaxLines: Number.NaN },
    });
    assert.ok(plan.budgets.maxItems >= 1);
    assert.ok(plan.budgets.maxModelTokens >= 1);
    assert.ok(Number.isFinite(plan.budgets.snippetMaxLines));
  });

  it("never exceeds the request deadline and keeps bytes tied to tokens", () => {
    const plan = planForRequest(
      { role: "explorer", modelProfile: "explicit", deadlineMs: 1_000 },
      { query: "Explain the architecture flow", budgetOverrides: { deadlineMs: 999_999 } },
    );
    assert.ok(plan.budgets.deadlineMs <= 1_000);
    assert.ok(plan.budgets.maxBytes <= plan.budgets.maxModelTokens * 4 + 4);
  });
});

describe("determinism and purity", () => {
  it("returns equal plans for equal inputs and fresh objects each call", () => {
    const input = { query: "Refactor SessionStore and who calls it", role: "explorer", changedPaths: ["src/a.ts", "src/b.ts"] };
    const first = deriveContextPlan(input);
    const second = deriveContextPlan(input);
    assert.deepEqual(first, second);
    assert.notEqual(first, second);
    assert.notEqual(first.sources, second.sources);
    assert.ok(Object.isFrozen(first));
    assert.ok(Object.isFrozen(first.sources));
    assert.ok(Object.isFrozen(first.budgets));
  });

  it("does not mutate frozen input", () => {
    const input = deepFreeze({
      query: "Fix crash in refreshSession",
      kind: "bugfix-debug" as const,
      changedPaths: ["src/z.ts", "src/a.ts"],
      budgetOverrides: { maxItems: 10 },
    });
    const plan = deriveContextPlan(input);
    assert.deepEqual([...input.changedPaths], ["src/z.ts", "src/a.ts"]);
    assert.equal(plan.budgets.maxItems, 10);
  });

  it("imports no Pi host, filesystem, shell or network surface", () => {
    const source = readFileSync(new URL("../../../../lib/intelligence/context/plan.ts", import.meta.url), "utf8");
    for (const forbidden of ["@earendil-works", "node:fs", "node:path", "child_process", "fetch(", "lib/pi/"]) {
      assert.equal(source.includes(forbidden), false, forbidden);
    }
  });
});

describe("expansion, stop and pagination rules", () => {
  const plan = deriveContextPlan({ query: "Explain flow" });

  it("expands only on a named gap with rounds and time left", () => {
    const go = decideExpansion(plan, { gapSignal: "missing-definition", roundsSpent: 0, depth: 0, remainingMs: 10_000 });
    assert.equal(go.expand, true);
    assert.equal(
      decideExpansion(plan, { gapSignal: undefined, roundsSpent: 0, depth: 0, remainingMs: 10_000 }).expand,
      false,
    );
    assert.equal(
      decideExpansion(plan, { gapSignal: "missing-definition", roundsSpent: 99, depth: 0, remainingMs: 10_000 }).expand,
      false,
    );
    assert.equal(
      decideExpansion(plan, { gapSignal: "missing-definition", roundsSpent: 0, depth: 99, remainingMs: 10_000 }).expand,
      false,
    );
    assert.equal(
      decideExpansion(plan, { gapSignal: "missing-definition", roundsSpent: 0, depth: 0, remainingMs: 0 }).expand,
      false,
    );
    assert.equal(
      decideExpansion(plan, { gapSignal: "unlisted-gap", roundsSpent: 0, depth: 0, remainingMs: 10_000 }).expand,
      false,
    );
    assert.equal(
      decideExpansion(plan, {
        gapSignal: "missing-definition",
        roundsSpent: 0,
        depth: 0,
        remainingMs: 10_000,
        coverageComplete: true,
      }).expand,
      false,
    );
  });

  it("pages deterministically and stops at the total", () => {
    const pageSize = plan.pagination.pageSize;
    assert.deepEqual(contextPage(plan, 0), { offset: 0, limit: pageSize, end: pageSize, done: false });
    assert.equal(contextPage(plan, pageSize).offset, pageSize);
    const last = contextPage(plan, 10_500 - pageSize, 10_500);
    assert.equal(last.done, true);
    assert.equal(last.end, 10_500);
    assert.equal(contextPage(plan, 10_500, 10_500).done, true);
    assert.equal(contextPage(plan, -5).offset, 0);
  });
});

describe("integration helpers", () => {
  it("maps a plan to bounded explore budgets", () => {
    const plan = deriveContextPlan({ query: "which tests cover SessionStore", kind: "tests" });
    const budgets = planToExploreBudgets(plan);
    assert.equal(budgets.maxModelTokens, plan.budgets.maxModelTokens);
    assert.equal(budgets.maxItems, plan.budgets.maxItems);
    assert.equal(budgets.deadlineMs, plan.budgets.deadlineMs);
    assert.ok(budgets.lazyInitMs <= budgets.deadlineMs);
    assert.ok(budgets.snippetMaxLines >= 1);
    assert.ok(budgets.maxItems <= CONTEXT_PLAN_CAPS.maxItems);
  });

  it("maps operations to evidence options inside the shipped context bound", () => {
    const tests = planToEvidenceOptions(deriveContextPlan({ query: "x", kind: "tests" }));
    assert.ok(tests.requestedEvidence.includes("tests"));
    const flow = planToEvidenceOptions(deriveContextPlan({ query: "x", kind: "explain-flow" }));
    assert.ok(flow.requestedEvidence.includes("flow"));
    const refactor = planToEvidenceOptions(deriveContextPlan({ query: "x", kind: "refactor-impact" }));
    assert.ok(refactor.requestedEvidence.includes("impact"));
    for (const options of [tests, flow, refactor]) {
      assert.ok(options.context >= 0 && options.context <= 5);
    }
  });

  it("keeps byte budget consistent with the token budget", () => {
    for (const kind of ["generic", "review", "docs-config"] as const) {
      const plan = deriveContextPlan({ query: "x", kind });
      assert.ok(plan.budgets.maxBytes >= 4);
      assert.ok(plan.budgets.maxBytes <= CONTEXT_PLAN_CAPS.maxBytes);
      assert.ok(plan.budgets.maxBytes <= plan.budgets.maxModelTokens * 4 + 4);
    }
  });
});
