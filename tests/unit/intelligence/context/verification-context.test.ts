import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createEvidenceRegistry } from "../../../../lib/context/evidence/registry.ts";
import { createVerificationContextStore } from "../../../../lib/context/evidence/verification-context.ts";
import {
  parseTypeScriptDiagnostics,
  parseTestFailureText,
} from "../../../../lib/intelligence/context/static-analysis.ts";
import { produceFromCaptured } from "../../../../lib/intelligence/context/static-wiring.ts";
import {
  adaptCapturedVerificationEvidence,
  evidenceRecordFromCieItem,
  indexVerificationRecordInEvidenceRegistry,
  labelVerificationRecord,
  recordCieEvidenceInRegistry,
  verificationRecordFromCapturedStore,
  verificationRecordFromCieItem,
  verificationRecordFromStaticProducer,
  verificationRecordFromStaticResult,
  verificationRecordFromTestOutcomes,
} from "../../../../lib/intelligence/context/verification-context.ts";

/**
 * Verification Context adapter (T2): captured static/test evidence and CIE
 * items become Verification Context records without executing anything, and
 * Evidence Registry integration never upgrades a locator/dynamic entry into
 * reusable shipped-registry evidence.
 */

const HASH = "a".repeat(64);

const CTX = {
  workspace: "/ws",
  project: "pi",
  sessionId: "s1",
  branchId: "leaf-1",
  worktree: "/wt",
  revision: "rev-1",
  recordedAt: "2026-01-01T00:00:00.000Z",
  codeState: { revision: "rev-1", fingerprint: "fp-1", fileHashes: { "src/a.ts": HASH } },
  inputs: {
    fileHashes: { "src/a.ts": HASH },
    toolVersions: { tsc: "5.0.0" },
    completeness: "complete" as const,
  },
};

describe("verification adapter: static captured diagnostics", () => {
  test("tsc capture maps to a static typecheck record, never executed tests", () => {
    const parsed = parseTypeScriptDiagnostics("src/a.ts(1,1): error TS2322: bad type\n", { workspaceRoot: "/ws" });
    const record = verificationRecordFromStaticResult(parsed, CTX);
    assert.equal(record.kind, "typecheck");
    assert.equal(record.mode, "static");
    assert.equal(record.provenance, "observed");
    assert.deepEqual(record.checkNames, ["typecheck"]);
    assert.equal(record.outcome, "failed", "error diagnostics mean the captured run failed");
    assert.deepEqual(labelVerificationRecord(record as never), labelVerificationRecord(record as never));
    assert.ok(labelVerificationRecord(record as never).includes("static"));
    assert.ok(labelVerificationRecord(record as never).includes("observed"));
    assert.equal(record.diagnostics?.[0]?.file, "src/a.ts");
    assert.equal(record.diagnostics?.[0]?.code, "TS2322");
  });

  test("clean static capture with exit 0 is completed/passed; without exit evidence stays honest", () => {
    const clean = parseTypeScriptDiagnostics("", { workspaceRoot: "/ws", exitCode: 0 });
    const withExit = verificationRecordFromStaticResult(clean, { ...CTX, exitCode: 0 });
    assert.equal(withExit.state, "completed");
    assert.equal(withExit.outcome, "passed");

    const noExit = verificationRecordFromStaticResult(clean, CTX);
    assert.notEqual(noExit.outcome, "passed", "empty capture alone cannot claim a passed run here");
  });

  test("partial/unknown static captures map to partial/unknown states, never completed", () => {
    const parsed = parseTypeScriptDiagnostics("garbage line\n", { workspaceRoot: "/ws" });
    const record = verificationRecordFromStaticResult(parsed, CTX);
    assert.equal(record.state, "unknown");
    assert.ok((record.limits?.length ?? 0) > 0);
  });

  test("static producer result keeps static vs executed-test modes distinct", () => {
    const staticProducer = produceFromCaptured({
      text: "src/a.ts(2,3): error TS1000: broken\n",
      format: "tsc",
      exitCode: 1,
    });
    const staticRecord = verificationRecordFromStaticProducer(staticProducer, CTX);
    assert.equal(staticRecord.mode, "static");
    assert.equal(staticRecord.kind, "typecheck");
    assert.equal(staticRecord.state, "failed");
    assert.ok(labelVerificationRecord(staticRecord as never).includes("static"));
    assert.ok(!labelVerificationRecord(staticRecord as never).includes("executed"));

    const testProducer = produceFromCaptured({
      text: "FAIL src/a.test.ts\n  ● fails\n    at src/a.test.ts:3:5\n",
      format: "test-failures",
      exitCode: 1,
    });
    const testRecord = verificationRecordFromStaticProducer(testProducer, CTX);
    assert.equal(testRecord.mode, "executed");
    assert.equal(testRecord.kind, "test");
    assert.ok(labelVerificationRecord(testRecord as never).includes("executed"));

    const unavailable = verificationRecordFromStaticProducer(
      { ...staticProducer, status: "unavailable" as const, mode: "unknown" as const, recognized: false },
      CTX,
    );
    assert.equal(unavailable.state, "omitted");
    assert.equal(unavailable.availability, "unavailable");
  });
});

describe("verification adapter: executed test outcomes", () => {
  test("failed outcomes produce an executed failed test record; passes are never fabricated", () => {
    const record = verificationRecordFromTestOutcomes(
      [
        { id: "t1", status: "failed", file: "src/a.ts", range: { startLine: 1, endLine: 2 } },
        { id: "t2", status: "passed", file: "src/a.ts", range: { startLine: 3, endLine: 3 } },
      ],
      CTX,
    );
    assert.equal(record.kind, "test");
    assert.equal(record.mode, "executed");
    assert.equal(record.state, "failed");
    assert.equal(record.outcome, "failed");
    assert.equal(record.diagnostics?.length, 1, "only the failure becomes a diagnostic pointer");
    assert.equal(record.diagnostics?.[0]?.ref, "t1");

    const empty = verificationRecordFromTestOutcomes([], CTX);
    assert.equal(empty.state, "unknown");
    assert.equal(empty.outcome, "unknown");
    assert.deepEqual(empty.checkNames, []);

    const skippedOnly = verificationRecordFromTestOutcomes([{ id: "t3", status: "skipped" }], CTX);
    assert.equal(skippedOnly.state, "partial");
    assert.notEqual(skippedOnly.outcome, "passed");
  });

  test("all-passed outcomes are completed/passed and can prove a test check through the store", () => {
    const store = createVerificationContextStore();
    const record = verificationRecordFromTestOutcomes(
      [{ id: "t1", status: "passed", file: "src/a.ts" }],
      { ...CTX, runId: "tests-1", checkNames: ["unit-tests"], command: "npm test", scopePaths: ["src/a.ts"] },
    );
    store.record(record);
    const coverage = store.checkRequiredCoverage({
      checks: [{ name: "unit-tests", kind: "test", command: "npm test", scopePaths: ["src/a.ts"] }],
      current: {
        fileHashes: { "src/a.ts": HASH },
        toolVersions: { tsc: "5.0.0" },
        codeFingerprint: "fp-1",
        revision: "rev-1",
      },
    });
    assert.equal(coverage.proven, true);
  });

  test("captured store adapter aggregates static diagnostics and executed failures separately", () => {
    const records = verificationRecordFromCapturedStore(
      {
        diagnostics: () => parseTypeScriptDiagnostics("src/a.ts(1,1): error TS1: x\n").diagnostics,
        testOutcomes: () => [{ id: "t1", status: "failed" as const, file: "src/a.ts" }],
      },
      CTX,
    );
    assert.equal(records.length, 2);
    assert.equal(records[0]?.mode, "static");
    assert.equal(records[1]?.mode, "executed");
  });
});

describe("verification adapter: CIE evidence items", () => {
  test("CIE item maps to a registry evidence record only with complete keys", () => {
    const item = {
      workspace: "/ws",
      path: "src/a.ts",
      startLine: 1,
      endLine: 2,
      contentHash: HASH,
      sourceTool: "read",
      complete: true,
      freshnessClass: "verified-range",
      sessionId: "s1",
      branchId: "leaf-1",
      revision: "rev-1",
      observedInTranscript: true,
    };
    const evidence = evidenceRecordFromCieItem(item);
    assert.ok(evidence);
    assert.equal(evidence.path, "src/a.ts");
    assert.equal(recordCieEvidenceInRegistry(createEvidenceRegistry(), item), true);
    assert.equal(evidenceRecordFromCieItem({ workspace: "/ws", path: "src/a.ts" }), undefined, "incomplete keys are never fabricated");
    assert.equal(recordCieEvidenceInRegistry(createEvidenceRegistry(), { workspace: "/ws" }), false);
  });

  test("CIE item as verification evidence is inferred/static/unknown — never a completed run", () => {
    const record = verificationRecordFromCieItem(
      {
        workspace: "/ws",
        path: "src/a.ts",
        startLine: 1,
        endLine: 2,
        contentHash: HASH,
        kind: "test",
        label: "covers",
      },
      CTX,
    );
    assert.equal(record.provenance, "inferred");
    assert.equal(record.mode, "static");
    assert.equal(record.state, "unknown");
    assert.equal(record.outcome, "unknown");
    assert.deepEqual(record.checkNames, [], "a CIE relation never proves a required check");
    assert.ok(labelVerificationRecord(record as never).includes("inferred"));
  });
});

describe("verification adapter: EvidenceRegistry integration without semantic changes", () => {
  test("indexing a static record registers locator candidates only; shipped query still refuses reuse", () => {
    const parsed = parseTypeScriptDiagnostics("src/a.ts(1,1): error TS2322: bad\n", { workspaceRoot: "/ws" });
    const record = verificationRecordFromStaticResult(parsed, { ...CTX, runId: "tc-1" });
    const store = createVerificationContextStore();
    const stored = store.record(record);
    assert.ok(stored);
    const registry = createEvidenceRegistry();
    const indexed = indexVerificationRecordInEvidenceRegistry(registry, stored, { workspace: "/ws", currentHashByPath: { "src/a.ts": HASH } });
    assert.equal(indexed, 1);
    const candidates = registry.candidates({ workspace: "/ws", path: "src/a.ts", sessionId: "s1", branchId: "leaf-1", revision: "rev-1" });
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]?.freshnessClass, "textual-locator", "static pointers are locators in the shipped registry");
    assert.deepEqual(
      registry.query({ workspace: "/ws", path: "src/a.ts", sessionId: "s1", branchId: "leaf-1", revision: "rev-1", currentHash: HASH }),
      [],
      "registry semantics unchanged: a locator is never reusable fact",
    );
  });

  test("indexing an executed record registers shell-dynamic candidates only", () => {
    const store = createVerificationContextStore();
    const stored = store.record(
      verificationRecordFromTestOutcomes(
        [{ id: "t1", status: "failed", file: "src/a.ts", range: { startLine: 1, endLine: 2 } }],
        { ...CTX, runId: "tests-9" },
      ),
    );
    assert.ok(stored);
    const registry = createEvidenceRegistry();
    assert.equal(indexVerificationRecordInEvidenceRegistry(registry, stored, { workspace: "/ws" }), 1);
    const candidates = registry.candidates({ workspace: "/ws", path: "src/a.ts", sessionId: "s1", branchId: "leaf-1", revision: "rev-1" });
    assert.equal(candidates[0]?.freshnessClass, "shell-dynamic");
    assert.deepEqual(
      registry.query({ workspace: "/ws", path: "src/a.ts", sessionId: "s1", branchId: "leaf-1", revision: "rev-1", currentHash: HASH }),
      [],
      "dynamic/executed evidence is never durable reusable evidence",
    );
  });

  test("adaptCapturedVerificationEvidence combines inputs deterministically without mutating them", () => {
    const parsed = parseTypeScriptDiagnostics("src/a.ts(1,1): error TS1: x\n");
    const before = JSON.stringify(parsed);
    const adapted = adaptCapturedVerificationEvidence(
      {
        staticResult: parsed,
        testOutcomes: [{ id: "t1", status: "failed", file: "src/a.ts" }],
      },
      CTX,
    );
    assert.equal(JSON.stringify(parsed), before);
    assert.ok(adapted.verificationRecords.length >= 2);
    assert.ok(adapted.labels.includes("static"));
    assert.ok(adapted.labels.includes("executed"));
    const again = adaptCapturedVerificationEvidence(
      { staticResult: parsed, testOutcomes: [{ id: "t1", status: "failed", file: "src/a.ts" }] },
      CTX,
    );
    assert.deepEqual(
      adapted.verificationRecords.map((r) => r.runId),
      again.verificationRecords.map((r) => r.runId),
      "deterministic refs",
    );
    // And the parsed test-failure summary path stays honest through the same adapter:
    const failures = parseTestFailureText("FAIL src/a.test.ts\n  ● x\n");
    assert.equal(Array.isArray(failures.diagnostics), true);
  });
});
