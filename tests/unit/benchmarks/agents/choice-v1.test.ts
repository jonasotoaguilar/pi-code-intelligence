import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { armById } from "../../../../benchmarks/agents/arms.ts";
import { CHOICE_V1_TASKS } from "../../../../benchmarks/agents/corpus/choice-v1/tasks.ts";
import { CHOICE_V1_HISTORY, CHOICE_V1_FIXTURE_ROOT, materializeChoiceFixture } from "../../../../benchmarks/agents/corpus/choice-v1/workspace.ts";
import { CHOICE_V1_ARM_IDS, SUITES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";
import { runPilot, type PilotDependencies, type PilotOptions } from "../../../../benchmarks/agents/runner.ts";
import type { AgentTask } from "../../../../benchmarks/agents/types.ts";
import { createFakeLauncher } from "./support/fake-rpc.ts";

/** choice-v1 (S66/C1, T26): 12 frozen prompts, synthetic fixtures, first-batch stop. */

const MODEL = "example/model";

const EXPECTED_PROMPTS = [
  "Where is normalizePrice defined and which production functions call it?",
  "Which packages import resolveTheme through a barrel?",
  "Why does a blank region fall back to the wrong default?",
  "Find the code path that retries a cancelled upload.",
  "Which modules expose a handler implemented in another source file?",
  "List the packages that depend on the logging adapter through an alias.",
  "Read lines 40 to 58 of src/format.ts and explain the fallback.",
  "What is the value of /limits/retry in config/app.json?",
  "Which commit changed the default locale and why?",
  "Show the last change to the retry policy in src/policy.ts.",
  "Fix the rounding bug in src/money.ts and verify it with its existing tests.",
  "Rename the local variable subtotal in src/cart.ts without changing behavior.",
] as const;

test("the corpus is the 12 frozen prompts verbatim, in order, two per family", () => {
  assert.deepEqual(CHOICE_V1_TASKS.map((t) => t.prompt), [...EXPECTED_PROMPTS]);
  const families = new Map<string, number>();
  for (const task of CHOICE_V1_TASKS) {
    assert.ok(task.choiceFamily, `${task.id} declares a family`);
    families.set(task.choiceFamily, (families.get(task.choiceFamily) ?? 0) + 1);
    assert.equal(task.fixture, "choice-v1", `${task.id} owns a choice fixture`);
    assert.ok(existsSync(join(CHOICE_V1_FIXTURE_ROOT, task.id)), `${task.id} fixture directory exists`);
  }
  assert.deepEqual([...families.entries()].sort(), [
    ["history", 2], ["inventory", 2], ["known-location", 2], ["name-search", 2], ["symptom-search", 2], ["targeted-change", 2],
  ]);
  // No evaluated-repository names in any fixture path or prompt.
  const blob = JSON.stringify(CHOICE_V1_TASKS);
  for (const name of ["express", "hono", "fastify", "nest", "vitest"]) {
    assert.equal(blob.toLowerCase().includes(name), false, `no ${name} in prompts`);
  }
});

test("the suite registers the C1 arms, one repetition, 120 counterbalanced cells, no verifier", () => {
  const suite = SUITES["choice-v1"];
  assert.deepEqual(suite.arms.map((a) => a.id), [...CHOICE_V1_ARM_IDS]);
  assert.deepEqual(suite.arms.map((a) => a.id), ["A", "S", "SP", "L0S", "LD", "LG", "L1S", "LP", "LE", "LN"]);
  assert.deepEqual((suite.selectableArms ?? []).map((a) => a.id), [
    "A", "S", "SP", "L0S", "LD", "LG", "L1S", "LP", "LE", "LN",
    // GXP cycle 2 (S80): selectable only, never part of the default C1 plan above.
    "GR0", "GR3", "GR3N", "GR3E", "GR4", "GR4N", "GR4E",
  ]);
  assert.equal(suite.firstBatch, true);
  for (const task of suite.tasks) assert.equal(task.verifier.probe, "choice-v1-no-verifier.test.ts");
  const plan = buildPlan({ tasks: suite.tasks, arms: suite.arms, model: MODEL, suite: "choice-v1", firstBatch: true });
  assert.equal(plan.cells.length, 120);
  assert.equal(plan.repetitions, 1);
  assert.equal(plan.firstBatch, true);
  // Counterbalanced: task i starts at arm (i % 10).
  for (const [i, task] of suite.tasks.entries()) {
    const cells = plan.cells.filter((c) => c.taskId === task.id);
    assert.equal(cells.length, 10);
    assert.equal(cells[0]?.armId, CHOICE_V1_ARM_IDS[i % CHOICE_V1_ARM_IDS.length]);
  }
});

test("every fixture materialises with the content its prompt needs", async () => {
  for (const task of CHOICE_V1_TASKS) {
    const fx = await materializeChoiceFixture(task.id);
    try {
      const read = (p: string) => readFileSync(join(fx.root, p), "utf8");
      assert.ok(existsSync(join(fx.root, "package.json")), `${task.id} has a package.json`);
      switch (task.id) {
        case "c1-01-normalize-price":
          assert.match(read("src/pricing.ts"), /export function normalizePrice/);
          assert.match(read("src/cart.ts"), /normalizePrice\(item\)/);
          assert.match(read("src/checkout.ts"), /normalizePrice\(/);
          break;
        case "c1-02-resolve-theme-barrel":
          assert.match(read("src/index.ts"), /export \{ resolveTheme \} from "\.\/theme\.ts"/);
          assert.match(read("packages/web-app/src/main.ts"), /from "\.\.\/\.\.\/src\/index\.ts"/);
          break;
        case "c1-03-blank-region-fallback":
          assert.match(read("src/region.ts"), /FALLBACK_REGION/);
          break;
        case "c1-04-cancelled-upload-retry":
          assert.match(read("src/upload.ts"), /AbortSignal/);
          break;
        case "c1-05-split-handlers":
          assert.match(read("src/alpha/index.ts"), /from "\.\/impl\.ts"/);
          assert.match(read("src/gamma/index.ts"), /export function gammaHandler/);
          break;
        case "c1-06-logging-alias-inventory":
          assert.match(read("packages/api/src/server.ts"), /writeLog as log/);
          assert.match(read("packages/worker/src/runner.ts"), /writeLog as audit/);
          break;
        case "c1-07-format-range": {
          const lines = read("src/format.ts").split("\n");
          assert.ok(lines.length >= 58);
          assert.match(lines.slice(39, 58).join("\n"), /fallback/);
          assert.equal(lines[39], "export function displayName(value: string | undefined, fallback: string): string {");
          break;
        }
        case "c1-08-retry-limit-config":
          assert.equal((JSON.parse(read("config/app.json")) as { limits: { retry: number } }).limits.retry, 4);
          break;
        case "c1-09-default-locale-commit":
          assert.match(read("src/i18n.ts"), /DEFAULT_LOCALE = "en-US"/);
          break;
        case "c1-10-retry-policy-commit":
          assert.match(read("src/policy.ts"), /MAX_RETRIES = 3/);
          break;
        case "c1-11-rounding-fix":
          assert.match(read("src/money.ts"), /roundMoney/);
          assert.ok(existsSync(join(fx.root, "test/money.test.mjs")));
          break;
        case "c1-12-rename-subtotal":
          assert.match(read("src/cart.ts"), /const subtotal =/);
          break;
      }
      if (task.choiceFamily === "history") {
        const log = execFileSync("git", ["log", "--format=%s"], { cwd: fx.root, encoding: "utf8" });
        assert.ok(log.includes(CHOICE_V1_HISTORY[task.id]?.changeSubject ?? ""), `${task.id} git history carries the asked-about commit:\n${log}`);
      }
    } finally {
      fx.cleanup();
    }
  }
});

/* Runner first-batch behaviour through a fake RPC host */

function usageRecord(costTotal: number, input = 100): RpcRecord {
  return {
    type: "message_end",
    message: {
      role: "assistant", content: [],
      usage: { input, output: 20, cacheRead: 40, cacheWrite: 5, reasoning: 3, totalTokens: input + 68, cost: { input: 0.001, output: 0.002, cacheRead: 0.001, cacheWrite: 0.001, total: costTotal } },
    },
  };
}
function statsResponse(): RpcRecord {
  return { type: "response", command: "get_session_stats", success: true, data: { tokens: { input: 100, output: 20, cacheRead: 40, cacheWrite: 5, total: 165 }, cost: 0.4 } };
}
function systemMessage(tools: readonly string[]): RpcRecord {
  return { type: "message_end", message: { role: "system", content: [{ type: "text", text: tools.join(",") }] } };
}

function depsFor(records: readonly RpcRecord[], verified = true): { deps: PilotDependencies; sends: unknown[]; verifyCalls: string[] } {
  const sends: unknown[] = [];
  const verifyCalls: string[] = [];
  const { launch } = createFakeLauncher({ prompt: () => records, stats: () => statsResponse() });
  const deps: PilotDependencies = {
    now: (() => { let clock = 1000; return () => (clock += 10); })(),
    hostVersion: () => "test",
    prepare: async () => {
      const root = mkdtempSync(join(tmpdir(), "choice-test-"));
      const worktree = join(root, "wt"); const agentDir = join(root, "agent");
      mkdirSync(worktree, { recursive: true }); mkdirSync(agentDir, { recursive: true });
      return { worktree, agentDir, fixtureCommit: "x".repeat(40), cleanup: () => rmSync(root, { recursive: true, force: true }) };
    },
    indexPrep: async () => ({ ms: 0 }),
    launch: (l) => { const child = launch(l); const orig = child.send.bind(child); child.send = (c: unknown) => { sends.push(c); orig(c); }; return child; },
    verify: async (task) => { verifyCalls.push(task.id); return { passed: verified, probe: task.verifier.probe, exitCode: verified ? 0 : 1, failures: verified ? [] : ["no"], output: "" }; },
  };
  return { deps, sends, verifyCalls };
}

function outDirFor(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "choice-out-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function twoTurnRecords(armTools: readonly string[]): readonly RpcRecord[] {
  return [
    systemMessage(armTools),
    { type: "turn_start" },
    usageRecord(0.1),
    { type: "tool_execution_start", toolCallId: "c1", toolName: "grep", args: { pattern: "normalizePrice" } },
    { type: "tool_execution_start", toolCallId: "c2", toolName: "read", args: "not-an-object" },
    { type: "tool_execution_end", toolCallId: "c1", toolName: "grep", isError: false },
    { type: "tool_execution_end", toolCallId: "c2", toolName: "read", isError: false },
    { type: "turn_end", toolResults: [{}, {}] },
    { type: "turn_start" },
    { type: "tool_execution_start", toolCallId: "c3", toolName: "bash", args: { command: "npm test" } },
    usageRecord(9.9, 5000),
    { type: "turn_end", toolResults: [{}] },
    { type: "agent_settled", aborted: false },
  ];
}

test("first-batch stop ends the cell after the first batch, records calls and is not a success", async (t) => {
  const task = CHOICE_V1_TASKS[0] as AgentTask;
  const arm = armById("A");
  const { deps, sends, verifyCalls } = depsFor(twoTurnRecords(arm.tools));
  const options: PilotOptions = {
    plan: buildPlan({ tasks: [task], arms: [arm], model: MODEL, suite: "choice-v1", firstBatch: true }),
    maxAttempts: 1, budgetUsd: 100, outDir: outDirFor(t), env: {}, firstBatch: true,
  };
  const summary = await runPilot(options, deps);
  assert.equal(summary.cells.length, 1);
  const cell = summary.cells[0] as unknown as Record<string, never> & { outcome: string; verifier: { passed: boolean; failures: readonly string[] }; firstBatch: { reason: string; directAnswer: boolean; calls: readonly { toolName: string; args: unknown; valid: boolean }[]; promptTokens?: number; costUsd?: number; modelMs?: number | null; prefixBytes?: number }; metrics: { toolCallsByName: Record<string, number>; usage: { input: number } } };
  assert.equal(cell.outcome, "first-batch-stop");
  assert.equal(cell.verifier.passed, false);
  assert.ok(cell.verifier.failures.some((f) => f.includes("first-batch-stop")));
  assert.deepEqual(verifyCalls, [], "no verifier runs for a decision cell");
  assert.equal(cell.firstBatch.reason, "first-batch-stop");
  assert.equal(cell.firstBatch.directAnswer, false);
  assert.deepEqual(cell.firstBatch.calls.map((c) => [c.toolName, c.valid]), [["grep", true], ["read", false]]);
  assert.deepEqual(cell.firstBatch.calls[0]?.args, { pattern: "normalizePrice" });
  // Only the first batch was spent: no second-turn bash, first-request usage only.
  assert.deepEqual(cell.metrics.toolCallsByName, { grep: 1, read: 1 });
  assert.equal(cell.firstBatch.promptTokens, 145);
  assert.equal(cell.metrics.usage.input, 100);
  assert.ok(sends.some((s) => (s as { id?: string }).id === "abort-first-batch"), "runner aborted after the first batch");
});

test("a direct answer is recorded as a decision without calls, not as an error", async (t) => {
  const task = CHOICE_V1_TASKS[7] as AgentTask;
  const arm = armById("A");
  const records: readonly RpcRecord[] = [
    systemMessage(arm.tools),
    { type: "turn_start" },
    usageRecord(0.05),
    { type: "turn_end", toolResults: [] },
    { type: "agent_settled", aborted: false },
  ];
  const { deps } = depsFor(records);
  const summary = await runPilot({
    plan: buildPlan({ tasks: [task], arms: [arm], model: MODEL, suite: "choice-v1", firstBatch: true }),
    maxAttempts: 1, budgetUsd: 100, outDir: outDirFor(t), env: {}, firstBatch: true,
  }, deps);
  const cell = summary.cells[0] as unknown as { outcome: string; firstBatch: { directAnswer: boolean; calls: unknown[] }; errors: readonly string[] };
  assert.equal(cell.outcome, "first-batch-stop");
  assert.notEqual(cell.outcome, "error");
  assert.equal(cell.firstBatch.directAnswer, true);
  assert.deepEqual(cell.firstBatch.calls, []);
});

test("default behaviour is unchanged: without first-batch the full trajectory runs and verifies", async (t) => {
  const task = CHOICE_V1_TASKS[0] as AgentTask;
  const arm = armById("A");
  const { deps, verifyCalls } = depsFor(twoTurnRecords(arm.tools), true);
  const summary = await runPilot({
    plan: buildPlan({ tasks: [task], arms: [arm], model: MODEL }),
    maxAttempts: 1, budgetUsd: 100, outDir: outDirFor(t), env: {},
  }, deps);
  const cell = summary.cells[0] as unknown as { outcome: string; firstBatch?: unknown; metrics: { toolCallsByName: Record<string, number> } };
  assert.equal(cell.outcome, "verified-pass");
  assert.equal(cell.firstBatch, undefined);
  assert.deepEqual(cell.metrics.toolCallsByName, { grep: 1, read: 1, bash: 1 });
  assert.deepEqual(verifyCalls, [task.id]);
  // And an existing suite's plan is untouched by choice-v1's registration.
  assert.deepEqual(SUITES.workflow.arms.map((a) => a.id), ["A", "S"]);
  assert.equal(SUITES.workflow.firstBatch, undefined);
});

