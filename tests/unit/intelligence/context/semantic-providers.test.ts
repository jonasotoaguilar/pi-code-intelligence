import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  applyLspEvent,
  createLspPolicy,
  createLspSessionState,
  createSemanticProviderRegistry,
  internalSemanticProvider,
  capturedEvidenceProvider,
  lspProviderDescriptor,
  cliProviderDescriptor,
  lspMayStart,
  lspShouldExpire,
  queryProviders,
  routeSemanticProvider,
  LSP_START_ON_FILE_READ,
  type SemanticProviderDescriptor,
} from "../../../../lib/intelligence/context/semantic-providers.ts";

/** T3: registry + deterministic reuse-first routing + optional LSP policy. Module launches nothing. */

const lsp = lspProviderDescriptor({ languages: ["typescript"], capabilities: ["type-check", "definition"] });
const cli = cliProviderDescriptor({ id: "tsc-cli", languages: ["typescript"], capabilities: ["type-check"] });
const internal = internalSemanticProvider();

describe("registry and descriptors", () => {
  test("normalizes, dedupes, queries by language+capability, rejects invalid", () => {
    const reg = createSemanticProviderRegistry([lsp, cli, internal, { id: "", kind: "lsp" } as unknown as SemanticProviderDescriptor]);
    assert.ok(reg.rejected.length >= 1);
    assert.ok(queryProviders(reg, { language: "typescript", capability: "type-check" }).some((p) => p.id === lsp.id));
    assert.equal(queryProviders(reg, { language: "python", capability: "type-check" }).length, 0);
    assert.equal(lsp.executionMode, "on-demand-opt-in");
    assert.equal(internal.kind, "internal");
    assert.equal(capturedEvidenceProvider().kind, "captured-evidence");
  });
});

describe("routing", () => {
  test("reuse-first when existing evidence sufficient: no provider selected", () => {
    const reg = createSemanticProviderRegistry([internal, lsp, cli]);
    const r = routeSemanticProvider(reg, { language: "typescript", capability: "type-check", existingEvidence: "sufficient" });
    assert.equal(r.decision, "reuse-existing-evidence");
    assert.equal(r.providerId, null);
    assert.match(r.justification, /sufficient|reuse/i);
  });

  test("insufficient evidence: cheapest capable available within budget; CLI beats LSP single-shot, LSP wins incremental", () => {
    const reg = createSemanticProviderRegistry([lsp, cli]);
    const single = routeSemanticProvider(reg, { language: "typescript", capability: "type-check", existingEvidence: "insufficient", budget: { maxLatencyMs: 5000 } });
    assert.equal(single.decision, "select-provider");
    assert.equal(single.providerId, cli.id);
    assert.ok(single.justification.length > 0);
    const inc = routeSemanticProvider(reg, { language: "typescript", capability: "definition", existingEvidence: "insufficient", incremental: true });
    assert.equal(inc.providerId, lsp.id);
  });

  test("budget/availability/language rejections lead to abstain with reasons, never a start", () => {
    const expensive = cliProviderDescriptor({ id: "slow", languages: ["typescript"], capabilities: ["type-check"], observed: { latencyMs: 99999 } });
    const unavailable = { ...lsp, availability: { available: false, configured: true } };
    const reg = createSemanticProviderRegistry([expensive, unavailable]);
    const r = routeSemanticProvider(reg, { language: "typescript", capability: "type-check", existingEvidence: "insufficient", budget: { maxLatencyMs: 1000 } });
    assert.equal(r.decision, "abstain");
    assert.ok(r.considered.length >= 2);
    assert.ok(r.considered.every((c) => c.reason.length > 0));
    const wrongLang = routeSemanticProvider(reg, { language: "rust", capability: "type-check" });
    assert.equal(wrongLang.decision, "abstain");
  });

  test("captured-evidence provider is routeable without any process", () => {
    const reg = createSemanticProviderRegistry([capturedEvidenceProvider()]);
    const r = routeSemanticProvider(reg, { language: "typescript", capability: "diagnostics", existingEvidence: "partial" });
    assert.equal(r.providerKind, "captured-evidence");
  });

  test("deterministic and does not mutate registry inputs", () => {
    const providers = [lsp, cli];
    const before = JSON.stringify(providers);
    const reg = createSemanticProviderRegistry(providers);
    const a = routeSemanticProvider(reg, { language: "typescript", capability: "type-check" });
    const b = routeSemanticProvider(reg, { language: "typescript", capability: "type-check" });
    assert.deepEqual(a, b);
    assert.equal(JSON.stringify(providers), before);
  });
});

describe("LSP optional policy (pure state machine, no auto-start)", () => {
  test("never starts on file read; lazy opt-in only", () => {
    assert.equal(LSP_START_ON_FILE_READ, false);
    const policy = createLspPolicy();
    const state = createLspSessionState("ws-a");
    assert.equal(lspMayStart(policy, state, 0, {}).allowed, false);
    assert.equal(lspMayStart(policy, state, 0, { optIn: true }).allowed, true);
  });

  test("idle expiry and circuit breaker open/half-open/close", () => {
    const policy = createLspPolicy({ idleExpiryMs: 1000, circuitBreaker: { failureThreshold: 2, cooldownMs: 5000 } });
    let s = createLspSessionState("ws-a");
    s = applyLspEvent(policy, s, { type: "start-requested", optIn: true }, 100);
    assert.equal(s.status, "starting");
    s = applyLspEvent(policy, s, { type: "started" }, 200);
    s = applyLspEvent(policy, s, { type: "activity" }, 300);
    assert.equal(lspShouldExpire(policy, s, 300 + 1000), true);
    s = applyLspEvent(policy, s, { type: "failure" }, 400);
    s = applyLspEvent(policy, s, { type: "failure" }, 500);
    assert.equal(s.circuit, "open");
    assert.equal(lspMayStart(policy, s, 600, { optIn: true }).allowed, false);
    assert.equal(lspMayStart(policy, s, 6000, { optIn: true }).allowed, true); // half-open after cooldown
    const ok = applyLspEvent(policy, s, { type: "success" }, 6001);
    assert.equal(ok.circuit, "closed");
    assert.equal(ok.failures, 0);
  });

  test("per-workspace isolation and global process/memory budgets", () => {
    const policy = createLspPolicy({ maxProcesses: 1, maxMemoryMb: 100 });
    const a = applyLspEvent(policy, createLspSessionState("ws-a"), { type: "start-requested", optIn: true }, 0);
    assert.equal(a.workspace, "ws-a");
    const b = createLspSessionState("ws-b");
    assert.equal(lspMayStart(policy, b, 0, { optIn: true, activeProcesses: 1 }).allowed, false);
    assert.equal(lspMayStart(policy, b, 0, { optIn: true, activeProcesses: 0, estimatedMemoryMb: 500 }).allowed, false);
    const cancelled = applyLspEvent(policy, a, { type: "cancelled" }, 10);
    assert.equal(cancelled.status, "stopped");
  });

  test("timeout budget present in policy defaults", () => {
    const p = createLspPolicy();
    assert.ok(p.requestTimeoutMs > 0 && p.maxWallMs > 0 && p.idleExpiryMs > 0);
  });
});
