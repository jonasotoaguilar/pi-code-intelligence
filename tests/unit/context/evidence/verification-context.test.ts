import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createVerificationContextStore,
  evaluateRequiredCoverage,
  evaluateVerificationFreshness,
  inferVerificationKind,
  normalizeVerificationRecordInput,
  verificationRecordFromBashResult,
  VERIFICATION_KINDS,
  VERIFICATION_STATES,
  type RequiredVerificationCheck,
  type VerificationRecordInput,
} from "../../../../lib/context/evidence/verification-context.ts";

/**
 * Verification Context (T2): pure in-memory bounded evidence for verification
 * runs that were captured elsewhere. Nothing here executes anything; exit 0
 * alone never proves a named required check, and unknown/insufficient inputs
 * are never fresh.
 */

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

function completeInputs(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    fileHashes: { "src/a.ts": HASH_A },
    dependencyHashes: { "src/dep.ts": HASH_A },
    configHashes: { "tsconfig.json": HASH_A },
    fixtureHashes: { "fixtures/data.json": HASH_A },
    lockfileHashes: { "package-lock.json": HASH_A },
    toolVersions: { tsc: "5.0.0" },
    env: { NODE_ENV: "test" },
    completeness: "complete",
    ...overrides,
  };
}

function baseRecord(overrides: Partial<VerificationRecordInput> = {}): VerificationRecordInput {
  return {
    runId: "run-1",
    kind: "test",
    command: "npm test",
    provider: "vitest",
    checkNames: ["unit-tests"],
    workspace: "/ws",
    project: "pi",
    sessionId: "s1",
    agentId: "agent-1",
    worktree: "/wt",
    branchId: "leaf-1",
    recordedAt: "2026-01-01T00:00:00.000Z",
    durationMs: 1200,
    exitCode: 0,
    scopePaths: ["src/a.ts"],
    codeState: { revision: "rev-1", fingerprint: "fp-1", fileHashes: { "src/a.ts": HASH_A } },
    inputs: completeInputs() as never,
    diagnostics: [{ file: "src/a.ts", startLine: 1, endLine: 2, severity: "info", code: "I1", message: "note" }],
    ...overrides,
  };
}

function currentInputs(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    fileHashes: { "src/a.ts": HASH_A },
    dependencyHashes: { "src/dep.ts": HASH_A },
    configHashes: { "tsconfig.json": HASH_A },
    fixtureHashes: { "fixtures/data.json": HASH_A },
    lockfileHashes: { "package-lock.json": HASH_A },
    toolVersions: { tsc: "5.0.0" },
    env: { NODE_ENV: "test" },
    codeFingerprint: "fp-1",
    revision: "rev-1",
    ...overrides,
  };
}

const UNIT_TEST_CHECK: RequiredVerificationCheck = {
  name: "unit-tests",
  kind: "test",
  command: "npm test",
  scopePaths: ["src/a.ts"],
};

describe("verification context: shape, normalization, lookup, dedupe, caps", () => {
  test("normalizes a completed observed run and derives ref/dedupe key deterministically", () => {
    const store = createVerificationContextStore();
    const record = store.record(baseRecord());
    assert.ok(record);
    assert.equal(record.runId, "run-1");
    assert.equal(record.ref, "run-1");
    assert.equal(record.state, "completed");
    assert.equal(record.provenance, "observed");
    assert.equal(record.mode, "executed");
    assert.equal(record.outcome, "passed");
    assert.equal(record.exitCode, 0);
    assert.ok(record.dedupeKey.length > 0);
    assert.equal(store.get("run-1")?.command, "npm test");
    assert.equal(store.list().length, 1);
    // Deterministic: a second store normalizes the same input identically.
    const again = createVerificationContextStore().record(baseRecord());
    assert.equal(again?.dedupeKey, record.dedupeKey);
  });

  test("accepts aliased loose input (toolResult/bash shapes) without storing output", () => {
    const record = normalizeVerificationRecordInput({
      tool: "bash",
      command: "npx tsc --noEmit",
      exitCode: 0,
      durationMs: 10,
      timestamp: "2026-01-01T00:00:00.000Z",
    } as never);
    assert.ok(record);
    assert.equal(record.kind, "typecheck");
    assert.equal(record.state, "completed");
    const bash = verificationRecordFromBashResult({ command: "npm run build", exitCode: 0, stdout: "built\n" });
    assert.ok(bash);
    assert.equal(bash.kind, "build");
    assert.equal(bash.mode, "executed");
    assert.equal(bash.availability, "available");
    assert.equal(JSON.stringify(bash).includes("built"), false, "raw output is never retained");
  });

  test("identical re-record dedupes; same runId replaces; caps are FIFO bounded", () => {
    const store = createVerificationContextStore({ maxRecords: 2 });
    store.record(baseRecord());
    store.record(baseRecord());
    assert.equal(store.size(), 1, "identical record deduped");
    assert.equal(store.metrics().deduped, 1);
    store.record(baseRecord({ exitCode: 1, resultSummary: "1 failed" }));
    assert.equal(store.size(), 1, "same runId replaces rather than duplicates");
    assert.equal(store.get("run-1")?.exitCode, 1);
    store.record(baseRecord({ runId: "run-2", command: "npm run lint" }));
    store.record(baseRecord({ runId: "run-3", command: "npm run build" }));
    assert.equal(store.size(), 2);
    assert.equal(store.get("run-1"), undefined, "oldest evicted FIFO");
    assert.ok(store.get("run-3"));
    assert.ok(store.metrics().evicted >= 1);
  });

  test("per-kind cap evicts only that kind; returned records are copies (inputs immutable)", () => {
    const store = createVerificationContextStore({ maxPerKind: 1 });
    const input = baseRecord();
    const first = store.record(input);
    assert.ok(first);
    (input.diagnostics as unknown[]).push({ message: "mutated-after-record" });
    assert.equal(store.get("run-1")?.diagnostics.length, 1, "stored copy is detached from caller input");
    const fetched = store.get("run-1");
    assert.ok(fetched);
    (fetched.diagnostics as unknown[]).push({ message: "mutated-copy" });
    assert.equal(store.get("run-1")?.diagnostics.length, 1, "returned copies cannot mutate the store");
    store.record(baseRecord({ runId: "run-2" }));
    assert.equal(store.get("run-1"), undefined, "same-kind oldest evicted by per-kind cap");
    assert.equal(store.size(), 1);
  });

  test("malformed records are rejected honestly, never stored; list/get are bounded", () => {
    const store = createVerificationContextStore();
    assert.equal(store.record(null as never), undefined);
    assert.equal(store.record({} as never), undefined);
    assert.equal(store.record(baseRecord({ runId: "" }))?.runId !== "", true, "empty runId gets a generated ref");
    assert.equal(store.size(), 1);
    assert.ok(store.metrics().rejected >= 2);
    store.record(baseRecord({ runId: "r2", kind: "lint", command: "npm run lint" }));
    assert.equal(store.list({ limit: 1 }).length, 1);
    assert.equal(store.list({ kind: "lint" }).length, 1);
    assert.equal(store.list({ kind: "coverage" }).length, 0);
  });

  test("all documented kinds and states are exported", () => {
    assert.deepEqual([...VERIFICATION_KINDS].sort(), [
      "bash", "build", "ci", "coverage", "lint", "semantic-analyzer", "subagent", "test", "typecheck", "unknown",
    ].sort());
    for (const state of ["completed", "failed", "pending", "omitted", "partial", "timeout", "cancelled", "stale", "unknown"] as const) {
      assert.ok((VERIFICATION_STATES as readonly string[]).includes(state), state);
    }
  });

  test("kind inference from captured commands is conservative", () => {
    assert.equal(inferVerificationKind("npx tsc --noEmit"), "typecheck");
    assert.equal(inferVerificationKind("npm run typecheck"), "typecheck");
    assert.equal(inferVerificationKind("npx eslint src"), "lint");
    assert.equal(inferVerificationKind("npm test"), "test");
    assert.equal(inferVerificationKind("npx vitest run"), "test");
    assert.equal(inferVerificationKind("npm run build"), "build");
    assert.equal(inferVerificationKind("npx c8 --reporter=text npm test"), "coverage");
    assert.equal(inferVerificationKind("echo hello"), "bash");
    assert.equal(inferVerificationKind(undefined), "unknown");
    assert.equal(inferVerificationKind(""), "unknown");
  });
});

describe("verification context: states, provenance and exit-code honesty", () => {
  test("every run state normalizes and only completed+failed can ever be fresh", () => {
    const cases: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ["completed", { exitCode: 0 }],
      ["failed", { exitCode: 1 }],
      ["pending", { state: "pending", exitCode: undefined }],
      ["omitted", { state: "omitted", exitCode: undefined }],
      ["partial", { state: "partial", exitCode: 0 }],
      ["timeout", { timedOut: true, exitCode: undefined }],
      ["cancelled", { aborted: true, exitCode: undefined }],
      ["stale", { state: "stale", exitCode: 0 }],
      ["unknown", { exitCode: undefined }],
    ];
    for (const [state, extra] of cases) {
      const record = normalizeVerificationRecordInput({ ...baseRecord(), ...extra } as never);
      assert.ok(record, state);
      assert.equal(record.state, state, state);
      const verdict = evaluateVerificationFreshness(record, currentInputs() as never);
      if (state === "completed" || state === "failed") {
        assert.equal(verdict.verdict, "fresh", `${state} with matching complete inputs is current evidence`);
      } else if (state === "stale") {
        assert.equal(verdict.verdict, "stale", state);
      } else {
        assert.notEqual(verdict.verdict, "fresh", `${state} is never fresh`);
      }
    }
  });

  test("bash result normalization maps timeout/cancelled/truncated/omitted honestly", () => {
    assert.equal(verificationRecordFromBashResult({ command: "npm test", timedOut: true })?.state, "timeout");
    assert.equal(verificationRecordFromBashResult({ command: "npm test", cancelled: true })?.state, "cancelled");
    assert.equal(verificationRecordFromBashResult({ command: "npm test", exitCode: 0, truncated: true })?.state, "partial");
    const omitted = verificationRecordFromBashResult({ command: "npm test", exitCode: 0, outputOmitted: true });
    assert.equal(omitted?.state, "completed");
    assert.equal(omitted?.availability, "omitted");
    assert.ok(omitted?.limits?.some((l) => l.includes("omitted")));
  });

  test("provenance: inferred/unknown are preserved, never upgraded to observed", () => {
    const inferred = normalizeVerificationRecordInput(baseRecord({ provenance: "inferred" }));
    assert.equal(inferred?.provenance, "inferred");
    const unknown = normalizeVerificationRecordInput({ command: "npm test" } as never);
    assert.equal(unknown?.state, "unknown");
    assert.equal(unknown?.provenance, "inferred", "no exit/provider evidence cannot claim observed");
  });

  test("exit 0 alone never proves required coverage", () => {
    const store = createVerificationContextStore();
    // Generic bash exit-0, no named check, no matching kind/command/scope:
    store.record(verificationRecordFromBashResult({ command: "echo ok", exitCode: 0, stdout: "ok" })!);
    const coverage = store.checkRequiredCoverage({ checks: [UNIT_TEST_CHECK], current: currentInputs() as never });
    assert.equal(coverage.proven, false);
    assert.equal(coverage.checks[0]?.proven, false);
    assert.match(coverage.checks[0]?.reason ?? "", /no-matching|exit|named|kind|scope/i);

    store.record(baseRecord());
    const proven = store.checkRequiredCoverage({ checks: [UNIT_TEST_CHECK], current: currentInputs() as never });
    assert.equal(proven.proven, true);
    assert.equal(proven.checks[0]?.recordRef, "run-1");
    assert.equal(proven.checks[0]?.freshness, "fresh");
  });
});

describe("verification context: required-check coverage and explicit rerun", () => {
  test("omitted/timeout/partial/stale/failed/inferred matches never prove coverage", () => {
    const variants: Array<readonly [string, Record<string, unknown>, RegExp]> = [
      ["omitted", { state: "omitted", exitCode: undefined }, /omitted|state|not-completed/i],
      ["timeout", { state: "timeout", exitCode: undefined }, /timeout|state|not-completed/i],
      ["partial", { state: "partial" }, /partial|state|not-completed/i],
      ["failed", { exitCode: 1 }, /failed|exit/i],
      ["inferred", { provenance: "inferred" }, /inferred|observed/i],
    ];
    for (const [label, extra, reasonRe] of variants) {
      const store = createVerificationContextStore();
      store.record(baseRecord(extra as never));
      const coverage = store.checkRequiredCoverage({ checks: [UNIT_TEST_CHECK], current: currentInputs() as never });
      assert.equal(coverage.proven, false, label);
      assert.match(coverage.checks[0]?.reason ?? "", reasonRe, label);
    }
    // Stale via changed current inputs:
    const store = createVerificationContextStore();
    store.record(baseRecord());
    const stale = store.checkRequiredCoverage({
      checks: [UNIT_TEST_CHECK],
      current: currentInputs({ fileHashes: { "src/a.ts": HASH_B } }) as never,
    });
    assert.equal(stale.proven, false);
    assert.equal(stale.checks[0]?.freshness, "stale");
  });

  test("no record at all is not-proven (not invented); omitted record is unknown", () => {
    const empty = createVerificationContextStore().checkRequiredCoverage({ checks: [UNIT_TEST_CHECK] });
    assert.equal(empty.proven, false);
    assert.equal(empty.checks[0]?.status, "not-proven");
    const store = createVerificationContextStore();
    store.record(baseRecord({ state: "omitted", exitCode: undefined }));
    const omitted = store.checkRequiredCoverage({ checks: [UNIT_TEST_CHECK], current: currentInputs() as never });
    assert.equal(omitted.checks[0]?.status, "unknown");
  });

  test("scope or command mismatch never proves coverage", () => {
    const wrongScope = createVerificationContextStore();
    wrongScope.record(baseRecord({ scopePaths: ["src/other.ts"] }));
    assert.equal(
      wrongScope.checkRequiredCoverage({ checks: [UNIT_TEST_CHECK], current: currentInputs() as never }).proven,
      false,
    );
    const wrongCommand = createVerificationContextStore();
    wrongCommand.record(baseRecord({ command: "npm run test:other", checkNames: ["unit-tests"] }));
    const res = wrongCommand.checkRequiredCoverage({ checks: [UNIT_TEST_CHECK], current: currentInputs() as never });
    assert.equal(res.proven, false, "named check with a different invocation does not match");
  });

  test("explicit/force rerun is never satisfied by a prior dynamic result", () => {
    const store = createVerificationContextStore();
    store.record(baseRecord());
    const forced = store.checkRequiredCoverage({
      checks: [UNIT_TEST_CHECK],
      current: currentInputs() as never,
      force: true,
    });
    assert.equal(forced.proven, false);
    assert.match(forced.checks[0]?.reason ?? "", /force|rerun|explicit/i);

    const explicit = store.checkRequiredCoverage({
      checks: [UNIT_TEST_CHECK],
      current: currentInputs() as never,
      explicit: true,
    });
    assert.equal(explicit.proven, true, "exact invocation+scope+observed still satisfies an explicit request");

    const mismatched = createVerificationContextStore();
    mismatched.record(baseRecord({ command: "npm run test:fast" }));
    const explicitMiss = mismatched.checkRequiredCoverage({
      checks: [UNIT_TEST_CHECK],
      current: currentInputs() as never,
      explicit: true,
    });
    assert.equal(explicitMiss.proven, false);
    assert.match(explicitMiss.checks[0]?.reason ?? "", /mismatch|invocation|command|scope/i);

    // markForceRerun on the stored record blocks ordinary coverage until superseded.
    assert.equal(store.markForceRerun("run-1", "user requested rerun"), 1);
    assert.equal(store.get("run-1")?.forceRerun, true);
    assert.equal(
      store.checkRequiredCoverage({ checks: [UNIT_TEST_CHECK], current: currentInputs() as never }).proven,
      false,
    );
    store.record(baseRecord({ runId: "run-2" }));
    assert.equal(
      store.checkRequiredCoverage({ checks: [UNIT_TEST_CHECK], current: currentInputs() as never }).proven,
      true,
      "a fresh rerun record supersedes the force mark",
    );
  });

  test("standalone evaluateRequiredCoverage works over any record list", () => {
    const record = normalizeVerificationRecordInput(baseRecord());
    assert.ok(record);
    assert.equal(evaluateRequiredCoverage([record], { checks: [UNIT_TEST_CHECK], current: currentInputs() as never }).proven, true);
    assert.equal(evaluateRequiredCoverage([], { checks: [UNIT_TEST_CHECK] }).proven, false);
  });

  test("multi-check coverage requires every named check proven", () => {
    const store = createVerificationContextStore();
    store.record(baseRecord());
    const res = store.checkRequiredCoverage({
      checks: [UNIT_TEST_CHECK, { name: "typecheck", kind: "typecheck" }],
      current: currentInputs() as never,
    });
    assert.equal(res.proven, false);
    assert.equal(res.checks[0]?.proven, true);
    assert.equal(res.checks[1]?.proven, false);
  });
});

describe("verification context: conservative freshness / invalidation matrix", () => {
  const staleCases: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ["file hash", { fileHashes: { "src/a.ts": HASH_B } }],
    ["config", { configHashes: { "tsconfig.json": HASH_B } }],
    ["fixture/data", { fixtureHashes: { "fixtures/data.json": HASH_B } }],
    ["lockfile", { lockfileHashes: { "package-lock.json": HASH_B } }],
    ["tool version", { toolVersions: { tsc: "6.0.0" } }],
    ["env", { env: { NODE_ENV: "production" } }],
    ["dependency", { dependencyHashes: { "src/dep.ts": HASH_B } }],
    ["code fingerprint", { codeFingerprint: "fp-2" }],
    ["revision", { revision: "rev-2" }],
  ];

  test("any recorded input category differing makes evidence stale, never fresh", () => {
    const record = normalizeVerificationRecordInput(baseRecord());
    assert.ok(record);
    for (const [label, diff] of staleCases) {
      const verdict = evaluateVerificationFreshness(record, currentInputs(diff) as never);
      assert.equal(verdict.verdict, "stale", label);
      assert.equal(verdict.fresh, false, label);
      assert.ok(verdict.reasons.length > 0, label);
    }
  });

  test("missing current info for a recorded category is unknown, never fresh", () => {
    const record = normalizeVerificationRecordInput(baseRecord());
    assert.ok(record);
    const missingTool = currentInputs();
    delete missingTool.toolVersions;
    assert.equal(evaluateVerificationFreshness(record, missingTool as never).verdict, "unknown");
    const missingFile = currentInputs({ fileHashes: {} });
    assert.equal(evaluateVerificationFreshness(record, missingFile as never).verdict, "unknown");
    assert.equal(evaluateVerificationFreshness(record, undefined).verdict, "unknown", "no current snapshot at all");
    assert.equal(evaluateVerificationFreshness(record, {} as never).verdict, "unknown");
    const extraKey = currentInputs({ fileHashes: { "src/a.ts": HASH_A, "src/new.ts": HASH_A } });
    assert.notEqual(evaluateVerificationFreshness(record, extraKey as never).verdict, "fresh", "unrecorded extra input is not proven equal");
  });

  test("unknown/partial completeness, tainted and aborted results are never fresh", () => {
    const unknownInputs = normalizeVerificationRecordInput(baseRecord({ inputs: { completeness: "unknown" } as never }));
    assert.equal(evaluateVerificationFreshness(unknownInputs!, currentInputs() as never).verdict, "unknown");
    const partialInputs = normalizeVerificationRecordInput(baseRecord({ inputs: completeInputs({ completeness: "partial" }) as never }));
    assert.notEqual(evaluateVerificationFreshness(partialInputs!, currentInputs() as never).verdict, "fresh");
    const tainted = normalizeVerificationRecordInput(baseRecord({ tainted: true }));
    assert.notEqual(evaluateVerificationFreshness(tainted!, currentInputs() as never).verdict, "fresh");
    const aborted = normalizeVerificationRecordInput(baseRecord({ aborted: true }));
    assert.notEqual(evaluateVerificationFreshness(aborted!, currentInputs() as never).verdict, "fresh");
    assert.equal(aborted?.state, "cancelled");
  });

  test("dynamic/external and other-agent changes: recorded fingerprint compares, absent stays unknown", () => {
    const record = normalizeVerificationRecordInput(baseRecord({
      inputs: completeInputs({ externalFingerprint: "ext-1", otherAgentState: "agent-rev-1", dynamic: true }) as never,
    }));
    assert.ok(record);
    const same = currentInputs({ externalFingerprint: "ext-1", otherAgentState: "agent-rev-1" });
    assert.equal(evaluateVerificationFreshness(record, same as never).verdict, "fresh");
    assert.equal(
      evaluateVerificationFreshness(record, currentInputs({ externalFingerprint: "ext-2", otherAgentState: "agent-rev-1" }) as never).verdict,
      "stale",
    );
    assert.equal(
      evaluateVerificationFreshness(record, currentInputs({ externalFingerprint: "ext-1", otherAgentState: "agent-rev-2" }) as never).verdict,
      "stale",
    );
    // Recorded external state but current omits it -> unknown, never fresh.
    assert.equal(evaluateVerificationFreshness(record, currentInputs() as never).verdict, "unknown");
    // Dynamic with no fingerprint at all -> unknown even when hashes match.
    const dynamicNoFp = normalizeVerificationRecordInput(baseRecord({ inputs: completeInputs({ dynamic: true }) as never }));
    assert.notEqual(evaluateVerificationFreshness(dynamicNoFp!, currentInputs() as never).verdict, "fresh");
  });

  test("age limit: expired is stale, missing clock evidence is unknown", () => {
    const record = normalizeVerificationRecordInput(baseRecord());
    assert.ok(record);
    const fresh = evaluateVerificationFreshness(record, currentInputs() as never, {
      maxAgeMs: 60_000,
      now: "2026-01-01T00:00:30.000Z",
    });
    assert.equal(fresh.verdict, "fresh");
    const expired = evaluateVerificationFreshness(record, currentInputs() as never, {
      maxAgeMs: 60_000,
      now: "2026-01-01T00:02:00.000Z",
    });
    assert.equal(expired.verdict, "stale");
    const noClock = evaluateVerificationFreshness(record, currentInputs() as never, { maxAgeMs: 60_000 });
    assert.equal(noClock.verdict, "unknown");
  });

  test("invalidate/applyChange mark matching records stale and report counts", () => {
    const store = createVerificationContextStore();
    store.record(baseRecord());
    store.record(baseRecord({
      runId: "run-lint",
      kind: "lint",
      command: "npx eslint src",
      checkNames: ["lint"],
      scopePaths: ["src/b.ts"],
      codeState: { revision: "rev-1", fingerprint: "fp-1", fileHashes: { "src/b.ts": HASH_A } },
      inputs: completeInputs({ fileHashes: { "src/b.ts": HASH_A } }) as never,
    }));
    assert.equal(store.applyChange({ category: "file", paths: ["src/a.ts"], reason: "edited a.ts" }), 1);
    assert.equal(store.get("run-1")?.state, "stale");
    assert.ok(store.get("run-1")?.invalidatedReasons.some((r) => r.includes("edited a.ts")));
    assert.notEqual(store.get("run-lint")?.state, "stale", "unrelated file change leaves other record");

    assert.equal(store.applyChange({ category: "tool", tool: "tsc", reason: "tsc upgraded" }), 1, "tool match via recorded toolVersions");
    assert.equal(store.get("run-lint")?.state, "stale");

    assert.equal(store.invalidate({ ref: "run-lint" }, "manual"), 0, "already stale is not double-counted");
    store.record(baseRecord({ runId: "run-9", command: "npm run build", checkNames: ["build"] }));
    assert.equal(store.invalidate({ kind: "test" }, "invalidated tests"), 1);
    assert.equal(store.get("run-9")?.state, "stale");
  });

  test("unknown/external/other-agent changes conservatively invalidate unprovable records", () => {
    const store = createVerificationContextStore();
    store.record(baseRecord()); // complete snapshot, no external fingerprint recorded
    store.record(baseRecord({
      runId: "run-ext",
      inputs: completeInputs({ externalFingerprint: "ext-1" }) as never,
    }));
    const count = store.applyChange({ category: "external", reason: "external service changed" });
    assert.equal(count, 2, "records without a recorded external fingerprint cannot prove they are unaffected");
    assert.equal(store.get("run-1")?.state, "stale");
    assert.equal(store.get("run-ext")?.state, "stale");

    const store2 = createVerificationContextStore();
    store2.record(baseRecord({ inputs: { completeness: "unknown" } as never }));
    assert.equal(store2.applyChange({ category: "unknown", reason: "something changed" }), 1);
    assert.equal(store2.get("run-1")?.state, "stale");
    const store3 = createVerificationContextStore();
    store3.record(baseRecord());
    assert.equal(store3.applyChange({ category: "other-agent", reason: "peer agent edited" }), 1);
  });

  test("clear is scoped and metrics count recorded/deduped/rejected/invalidated", () => {
    const store = createVerificationContextStore();
    store.record(baseRecord());
    store.record(baseRecord({ runId: "r2", sessionId: "s2", command: "npm run lint" }));
    assert.equal(store.clear({ sessionId: "s2" }), 1);
    assert.equal(store.size(), 1);
    store.invalidate({ ref: "run-1" }, "done");
    const metrics = store.metrics();
    assert.ok(metrics.recorded >= 2);
    assert.ok(metrics.invalidated >= 1);
    store.clearAll();
    assert.equal(store.size(), 0);
  });

  test("purity: evaluation never mutates the record or current inputs, and is deterministic", () => {
    const record = normalizeVerificationRecordInput(baseRecord());
    assert.ok(record);
    const current = currentInputs();
    const beforeRecord = JSON.stringify(record);
    const beforeCurrent = JSON.stringify(current);
    const one = evaluateVerificationFreshness(record, current as never);
    const two = evaluateVerificationFreshness(record, current as never);
    assert.deepEqual(one, two);
    assert.equal(JSON.stringify(record), beforeRecord);
    assert.equal(JSON.stringify(current), beforeCurrent);
    const frozen = Object.freeze(baseRecord());
    assert.ok(normalizeVerificationRecordInput(frozen));
  });
});
