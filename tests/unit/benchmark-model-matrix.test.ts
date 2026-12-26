import assert from "node:assert/strict";
import { test } from "node:test";

import { BASELINE_ARMS, armById } from "../../benchmarks/agents/arms.ts";
import { TASKS } from "../../benchmarks/agents/corpus/tasks.ts";
import {
  OFFICIAL_MODELS,
  expandMatrix,
  extractQuota,
  formatMatrixPlan,
  modelByProviderModel,
  modelSubstitutionRefusal,
  validateThinkingLevel,
  type MatrixCellConfig,
} from "../../benchmarks/agents/plan.ts";
import { buildReport } from "../../benchmarks/agents/report.ts";
import { main, type PilotDependencies } from "../../benchmarks/agents/runner.ts";
import type { CellResult, ObservedRecord } from "../../benchmarks/agents/types.ts";

const HOST = "1.8.0";
const DATE = "2026-12-26";
const SAMPLE_TASKS = TASKS.slice(0, 2);

function cellsFor(name: string): readonly MatrixCellConfig[] {
  return expandMatrix({ name, tasks: SAMPLE_TASKS, hostVersion: HOST, runDate: DATE }).cells;
}

test("the official model table pins the four resolved models and vocabularies", () => {
  assert.deepEqual(
    OFFICIAL_MODELS.map((m) => m.providerModel),
    [
      "opencode-go/deepseek-v4.1-flash",
      "opencode-go/muse-ember-1.1",
      "opencode-go/hy4-flash",
      "opencode-go/mimo-v2.6-flash",
    ],
  );
  const byKey = new Map(OFFICIAL_MODELS.map((m) => [m.key, m]));
  assert.equal(byKey.get("deepseek")?.canonicalId, "deepseek/deepseek-v4.1-flash-1214");
  assert.equal(byKey.get("deepseek")?.checkpoint, "1214");
  assert.deepEqual(byKey.get("deepseek")?.thinkingLevels, ["low", "high", "max"]);
  assert.equal(byKey.get("deepseek")?.historicalControlThinking, "high");
  assert.deepEqual(byKey.get("muse")?.thinkingLevels, ["minimal", "low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(byKey.get("hy4-flash")?.thinkingLevels, ["none", "high"]);
  assert.deepEqual(byKey.get("mimo")?.thinkingLevels, [], "MiMo declares no effort levels");
  assert.equal(byKey.get("hy4-flash")?.contextTokens, 1_048_576);
});

test("hy4 is not hy4-flash and unknown models are refused, never substituted", () => {
  assert.equal(modelByProviderModel("opencode-go/hy4"), undefined);
  assert.equal(modelByProviderModel("opencode-go/hy4-flash")?.key, "hy4-flash");
  assert.equal(modelByProviderModel("opencode/hy4-flash"), undefined, "provider is pinned");
  assert.throws(
    () => expandMatrix({ name: "primary", tasks: SAMPLE_TASKS, specs: [{ model: "opencode-go/hy4" }] }),
    /hy4-flash|not an official|unknown.*model/i,
  );
});

test("matrix expansion covers each model with its own vocabulary", () => {
  const multi = cellsFor("multi-model");
  const byModel = new Map<string, MatrixCellConfig[]>();
  for (const c of multi) byModel.set(c.providerModel, [...(byModel.get(c.providerModel) ?? []), c]);
  assert.deepEqual([...byModel.keys()].sort(), [
    "opencode-go/deepseek-v4.1-flash",
    "opencode-go/hy4-flash",
    "opencode-go/mimo-v2.6-flash",
    "opencode-go/muse-ember-1.1",
  ]);
  assert.ok(byModel.get("opencode-go/deepseek-v4.1-flash")?.every((c) => c.thinkingRequested === "high"));
  assert.ok(byModel.get("opencode-go/muse-ember-1.1")?.every((c) => c.thinkingRequested === "high"));
  assert.ok(byModel.get("opencode-go/hy4-flash")?.every((c) => c.thinkingRequested === "high"));
  assert.ok(
    byModel.get("opencode-go/mimo-v2.6-flash")?.every((c) => c.thinkingRequested === "default"),
    "MiMo records default thinking, never an invented level",
  );

  const thinking = cellsFor("thinking");
  assert.deepEqual(
    [...new Set(thinking.map((c) => `${c.modelKey}:${c.thinkingRequested}`))].sort(),
    ["deepseek:high", "deepseek:low", "muse:high", "muse:low"],
  );
});

test("an unsupported thinking level is rejected instead of silently mapped", () => {
  assert.throws(() => validateThinkingLevel("deepseek", "medium"), /medium.*low, high, max|not declared.*deepseek/i);
  assert.throws(() => validateThinkingLevel("hy4-flash", "low"), /low/);
  assert.throws(() => validateThinkingLevel("mimo", "high"), /no declared|not declared/i);
  assert.equal(validateThinkingLevel("mimo", undefined), "default");
  assert.equal(validateThinkingLevel("deepseek", "low"), "low");
  assert.throws(
    () => expandMatrix({ name: "primary", tasks: SAMPLE_TASKS, specs: [{ modelKey: "deepseek", thinking: "xhigh" }] }),
    /xhigh/,
  );
  assert.throws(() => expandMatrix({ name: "nope", tasks: SAMPLE_TASKS }), /unknown matrix/);
});

test("the six S20 baselines are explicit, alias existing arms, and S0 records its commit", () => {
  assert.deepEqual(BASELINE_ARMS.map((b) => b.baselineId), ["A", "A-CM", "S", "S0", "C", "B"]);
  for (const b of BASELINE_ARMS) assert.equal(armById(b.arm.id), b.arm);
  assert.equal(BASELINE_ARMS.find((b) => b.baselineId === "A")?.arm.id, "A");
  assert.equal(BASELINE_ARMS.find((b) => b.baselineId === "A-CM")?.arm.id, "A-CM");
  assert.ok(armById("A-CM").tools.includes("codemode"), "A-CM keeps the CodeMode surface");
  const s0 = BASELINE_ARMS.find((b) => b.baselineId === "S0");
  assert.equal(s0?.arm.baselinePackage?.commit, "4f48aec221d2df4c568a6f599248420064c87cd918bdeba81a072d2bf333c39b");
  const primary = cellsFor("primary");
  assert.deepEqual([...new Set(primary.map((c) => c.baselineId))], ["A", "A-CM", "S", "S0", "C", "B"]);
  assert.equal(primary.find((c) => c.baselineId === "S0")?.baselineCommit, s0?.arm.baselinePackage?.commit);
});

test("provenance fields are present in every cell and session ids are per conversation", () => {
  const cells = cellsFor("multi-model");
  for (const c of cells) {
    assert.equal(c.provider, "opencode-go");
    assert.ok(c.modelId.length > 0 && c.canonicalId.length > 0);
    assert.equal(c.runDate, DATE);
    assert.equal(c.hostVersion, HOST);
    assert.ok(c.thinkingRequested.length > 0);
    assert.equal(c.effectiveThinking, "unknown", "effective thinking is unknown until the host reports it");
    assert.ok(c.capabilities.contextTokens > 0 && c.capabilities.maxOutputTokens > 0);
    assert.deepEqual(c.capabilities.thinkingLevels, c.thinkingLevels);
    assert.match(c.configHash, /^[0-9a-f]{64}$/);
    assert.ok(c.sessionId.length > 0);
  }
  assert.equal(new Set(cells.map((c) => c.sessionId)).size, cells.length, "no session shared across conversations");
  // Deterministic: re-expanding yields identical ids and hashes.
  assert.deepEqual(cellsFor("multi-model").map((c) => [c.sessionId, c.configHash]), cells.map((c) => [c.sessionId, c.configHash]));
  const text = formatMatrixPlan(expandMatrix({ name: "multi-model", tasks: SAMPLE_TASKS, hostVersion: HOST, runDate: DATE })).join("\n");
  for (const c of cells) assert.ok(text.includes(c.configHash) && text.includes(c.sessionId), "dry-run text carries provenance");
});

function record(record: Record<string, unknown>): ObservedRecord {
  return { record: record as ObservedRecord["record"], atMs: 0 };
}

test("a silently substituted model is rejected; the resolved alias/canonical is accepted", () => {
  const deepseek = OFFICIAL_MODELS[0]!;
  const substituted = [record({ type: "message_end", message: { role: "assistant", provider: "opencode-go", model: "hy4" } })];
  assert.match(modelSubstitutionRefusal(deepseek, substituted) ?? "", /hy4|substitut|resolved/i);
  const wrongProvider = [record({ type: "message_end", message: { role: "assistant", provider: "opencode", model: "deepseek-v4.1-flash" } })];
  assert.match(modelSubstitutionRefusal(deepseek, wrongProvider) ?? "", /provider|opencode(?!-go)/i);
  const alias = [record({ type: "message_end", message: { role: "assistant", provider: "opencode-go", model: "deepseek-v4.1-flash" } })];
  assert.equal(modelSubstitutionRefusal(deepseek, alias), undefined);
  const canonical = [record({ type: "message_end", message: { role: "assistant", provider: "opencode-go", model: "deepseek/deepseek-v4.1-flash-1214" } })];
  assert.equal(modelSubstitutionRefusal(deepseek, canonical), undefined);
  assert.equal(modelSubstitutionRefusal(deepseek, []), undefined, "host reports nothing: unknown, not a refusal");
});

test("quota fields are parsed when present and unknown (never zero) when absent", () => {
  const withQuota = extractQuota({
    records: [record({
      type: "message_end",
      message: { role: "assistant", usage: { input: 10, output: 5, totalTokens: 15, cost: { total: 0.001, totalFromProvider: false }, opencode: { list_cost: 0.04, allowance: 12.5, tokens: 900 } } },
    })],
    sessionStats: undefined,
  });
  assert.equal(withQuota.provenance, "reported");
  assert.equal(withQuota.listCostUsd, 0.04);
  assert.equal(withQuota.quotaUsd, 0.04, "list_cost is the quota-attributed figure");
  assert.equal(withQuota.allowance, 12.5);
  assert.equal(withQuota.totalTokens, 15);

  const fromStats = extractQuota({
    records: [],
    sessionStats: { cost: 0.002, tokens: { total: 42 }, opencode: { list_cost: 0.07, allowance: { remaining: 3 }, tokens: { total: 42 } } },
  });
  assert.equal(fromStats.provenance, "reported");
  assert.equal(fromStats.quotaUsd, 0.07);
  assert.deepEqual(fromStats.allowance, { remaining: 3 });

  const absent = extractQuota({ records: [record({ type: "message_end", message: { role: "assistant", usage: { input: 1 } } })], sessionStats: undefined });
  assert.equal(absent.provenance, "unknown");
  assert.equal(absent.quotaUsd, undefined, "absent quota is never zero");
  assert.equal(absent.listCostUsd, undefined);
});

function cell(overrides: Partial<CellResult>): CellResult {
  return {
    runId: "r", taskId: "t1", taskClass: "literal", armId: "A", repetition: 0,
    armFeatures: { explore: false, recall: false, outputShaping: false },
    model: "deepseek-v4.1-flash", provider: "opencode-go", thinking: "high", hostVersion: HOST,
    fixtureCommit: "x", prompt: "p", limits: { maxTurns: 1, wallTimeMs: 1 },
    startedAt: "2026-12-26T00:00:00Z", finishedAt: "2026-12-26T00:00:00Z", outcome: "verified-pass",
    metrics: { turns: 1, directToolCalls: 0, nestedToolCalls: 0, backendCalls: 0, commandExecutions: 0, timeToFirstEditMs: undefined, timeToFirstToolMs: undefined, wallTimeMs: 1, indexPrepMs: 0, toolCallsByName: {}, toolSequence: [], filesRead: [], argumentCounts: { reads: { calls: 0, ranges: 0 }, files: { calls: 0, files: 0 }, selectors: { section: 0, key: 0, symbol: 0, pattern: 0, glob: 0 }, commandTokens: {}, commandCd: { calls: 0, first: 0 } }, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: undefined, total: 0, costUsd: undefined }, usageSource: "unreported", costSource: "unreported", cacheHitRatio: undefined },
    verifier: { passed: true, probe: "p.test.ts", exitCode: 0, failures: [], output: "" },
    ownership: { read: "unknown", grep: "unknown", edit: "unknown", bash: "unknown" }, resultTools: [], warmCache: false, errors: [],
    ...overrides,
  } as CellResult;
}

test("quota per verified success counts failed attempts in the numerator", () => {
  const reported = (quotaUsd: number) => ({ provenance: "reported" as const, field: "opencode.list_cost" as const, quotaUsd, listCostUsd: quotaUsd, costUsd: undefined, allowance: undefined, opencodeTokens: undefined, totalTokens: undefined });
  const report = buildReport([
    cell({ runId: "a", outcome: "verified-pass", quota: reported(0.03) }),
    cell({ runId: "b", outcome: "verified-fail", quota: reported(0.01) }),
    cell({ runId: "c", outcome: "error", quota: reported(0.02) }),
  ]);
  const arm = report.arms.find((a) => a.armId === "A");
  assert.equal(arm?.verifiedSuccesses, 1);
  assert.equal(arm?.totalQuota, 0.06);
  assert.equal(arm?.quotaPerVerifiedSuccess, 0.06, "failures and errors count in the numerator");
  assert.equal(arm?.quotaProvenance, "reported");

  const unknown = buildReport([cell({ runId: "a" }), cell({ runId: "b", outcome: "verified-fail" })]);
  const armU = unknown.arms.find((a) => a.armId === "A");
  assert.equal(armU?.quotaPerVerifiedSuccess, null, "absent quota is null, never zero");
  assert.equal(armU?.totalQuota, null);
  assert.equal(armU?.quotaProvenance, "unknown");
});

test("--dry-run with --matrix prints the expanded matrix and spends nothing", async () => {
  const lines: string[] = [];
  let launches = 0;
  const deps = {
    now: () => 0,
    hostVersion: () => HOST,
    prepare: async () => { throw new Error("dry run must not prepare"); },
    indexPrep: async () => ({ ms: 0 }),
    launch: () => { launches += 1; throw new Error("dry run must not launch"); },
    verify: async () => { throw new Error("dry run must not verify"); },
  } as unknown as PilotDependencies;
  const code = await main(
    ["--dry-run", "--matrix", "multi-model", "--model", "opencode-go/deepseek-v4.1-flash", "--provider", "opencode-go", "--thinking", "high"],
    { env: {}, deps, write: (l) => lines.push(l), writeError: (l) => lines.push(l) },
  );
  const text = lines.join("\n");
  assert.equal(launches, 0);
  assert.match(text, /multi-model/);
  assert.match(text, /opencode-go\/mimo-v2\.6-flash/);
  assert.match(text, /configHash|config hash/);
  assert.match(text, /session/);
  assert.ok([0, 2].includes(code), `dry-run code ${code}: ${text}`);
});
