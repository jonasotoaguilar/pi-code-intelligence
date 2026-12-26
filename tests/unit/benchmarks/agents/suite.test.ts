import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
	ARMS,
	K_ARM_REFUSALS,
	K_ARMS,
	MEASURABLE_K_ARMS,
	armById,
	featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import { NON_CODE_TASKS } from "../../../../benchmarks/agents/corpus/non-code/tasks.ts";
import { REPO_TASKS } from "../../../../benchmarks/agents/corpus/repos/tasks.ts";
import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import { SUITES, buildPlan, formatPlan } from "../../../../benchmarks/agents/plan.ts";
import { main, runPilot, type PilotDependencies, type PilotOptions } from "../../../../benchmarks/agents/runner.ts";
import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";
import type { AgentTask, ArmDefinition } from "../../../../benchmarks/agents/types.ts";
import { createFakeLauncher } from "./support/fake-rpc.ts";

/**
 * The suite selector and the four K policies (BENCHMARKS §10.2).
 *
 * Two suites share one runner: `agents` is the 16 x A-D screen and keeps its numbers, rotation and
 * refusals; `non-code` is the 12 x K0/K1 pilot, because K2 and K3 cannot be applied by a
 * cell. The registry is data, so an unknown suite is
 * refused by name and a suite can never be assembled by a branch chain that drifts.
 */

const MODEL = "example/model";

/** The smallest real event stream the runner needs to settle a cell. */
function settled(): readonly RpcRecord[] {
  return [
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "agent_end", messages: [], willRetry: false },
    { type: "agent_settled", aborted: false },
  ];
}

interface Harness {
  readonly deps: PilotDependencies;
  readonly launches: ReturnType<typeof createFakeLauncher>["launches"];
  /** Worktrees the runner asked for, so a cell that never launched is still visible. */
  readonly prepared: string[];
}

function harness(options: { readonly answer?: string } = {}): Harness {
  const { launch, launches } = createFakeLauncher({
    prompt: () => settled(),
    stats: () => ({ type: "response", command: "get_session_stats", success: true, data: {} }),
  });
  const prepared: string[] = [];
  const deps: PilotDependencies = {
    now: () => 1_000,
    hostVersion: () => "1.8.0-test",
    prepare: async () => {
      const root = mkdtempSync(join(tmpdir(), "pilot-suite-test-"));
      const worktree = join(root, "worktree");
      const agentDir = join(root, "agent");
      mkdirSync(worktree, { recursive: true });
      mkdirSync(agentDir, { recursive: true });
      if (options.answer !== undefined) {
        writeFileSync(join(worktree, "answer.json"), options.answer);
      }
      prepared.push(worktree);
      return {
        worktree,
        agentDir,
        fixtureCommit: "0123456789abcdef0123456789abcdef01234567",
        cleanup: () => {
          rmSync(root, { recursive: true, force: true });
        },
      };
    },
    indexPrep: async () => ({ ms: 0 }),
    launch,
    verify: async (task) => ({ passed: true, probe: task.verifier.probe, exitCode: 0, failures: [], output: "" }),
  };
  return { deps, launches, prepared };
}

function outDir(): string {
  return mkdtempSync(join(tmpdir(), "pilot-suite-out-"));
}

function pilotOptions(plan: ReturnType<typeof buildPlan>, dir: string): PilotOptions {
  return { plan, maxAttempts: plan.cells.length, budgetUsd: 5, outDir: dir, env: {} };
}

function firstTask(tasks: readonly AgentTask[]): AgentTask {
  const [task] = tasks;
  assert.ok(task !== undefined, "the suite has a task");
  return task;
}

/* -------------------------------------------------------------------------- */
/* T1: one runner, two suites                                                 */
/* -------------------------------------------------------------------------- */

test("the registry is data: each suite keeps its own tasks and arms", () => {
  assert.deepEqual(Object.keys(SUITES).sort(), ["agents", "arch", "autotest", "autotest-tdd", "choice-v1", "hard", "headroom", "large-v1", "non-code", "repos", "scale", "tooling", "workflow"]);
  assert.equal(SUITES.agents.tasks, TASKS);
  assert.equal(SUITES.agents.arms, ARMS);
  assert.equal(SUITES["non-code"].tasks, NON_CODE_TASKS);
  assert.equal(SUITES["non-code"].arms, MEASURABLE_K_ARMS);
  assert.deepEqual(MEASURABLE_K_ARMS.map((arm) => arm.id), ["K0", "K1", "K2", "K3"], "every policy has a knob");
  assert.equal(K_ARMS.length, 4, "the four policies stay declared");
});

test("the agents suite still plans 16 x 4 = 64 cells with its own heading", () => {
  const plan = buildPlan({ tasks: SUITES.agents.tasks, arms: SUITES.agents.arms, model: MODEL, suite: "agents" });
  assert.equal(plan.cells.length, 64);
  const lines = formatPlan(plan, {
    allowed: true,
    refusals: [],
    warnings: [],
    maxAttempts: undefined,
    budgetUsd: undefined,
    budgetTokens: undefined,
  });
  assert.equal(
    lines[0],
    "Stage B pilot plan: 16 tasks x 4 arms = 64 cells, one run per cell",
    "the agents plan heading is unchanged",
  );
});

test("the non-code suite plans every policy, now that each has a knob", () => {
  const plan = buildPlan({
    tasks: SUITES["non-code"].tasks,
    arms: SUITES["non-code"].arms,
    model: MODEL,
    suite: "non-code",
  });
  assert.equal(NON_CODE_TASKS.length, 12);
  assert.equal(plan.cells.length, 48);
  assert.deepEqual(
    [...new Set(plan.cells.map((cell) => cell.armId))].sort(),
    ["K0", "K1", "K2", "K3"],
  );
  const lines = formatPlan(plan, {
    allowed: true,
    refusals: [],
    warnings: [],
    maxAttempts: undefined,
    budgetUsd: undefined,
    budgetTokens: undefined,
  });
  assert.equal(lines[0], "Non-code pilot plan (B03a): 12 tasks x 4 arms = 48 cells, one run per cell");
  assert.ok(lines.includes("estimated attempts: 48"), lines.join("\n"));
  for (const refusal of K_ARM_REFUSALS) {
    assert.ok(lines.includes(refusal), `the plan states what it does not measure: ${refusal}`);
  }
  assert.equal(K_ARM_REFUSALS.length, 0, "nothing is refused now that the default has a key");
  for (const task of NON_CODE_TASKS) {
    assert.ok(lines.some((line) => line.includes(task.id)), `plan lists ${task.id}`);
  }
});

test("the dry run prints the chosen suite's counts and launches nothing", async () => {
  const nonCode = harness();
  const lines: string[] = [];
  const exitCode = await main(["--dry-run", "--suite", "non-code", "--model", MODEL], {
    env: {},
    deps: nonCode.deps,
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  assert.equal(exitCode, 0, lines.join("\n"));
  assert.equal(nonCode.launches.length, 0);
  assert.ok(lines.join("\n").includes("12 tasks x 4 arms = 48 cells"), lines.join("\n"));
  assert.equal(
    lines.join("\n").includes("not measured: arm"),
    false,
    `nothing is skipped: ${lines.join("\n")}`,
  );

  const agents = harness();
  const agentLines: string[] = [];
  const agentExit = await main(["--dry-run", "--model", MODEL], {
    env: {},
    deps: agents.deps,
    write: (line) => agentLines.push(line),
    writeError: (line) => agentLines.push(line),
  });
  assert.equal(agentExit, 0, agentLines.join("\n"));
  assert.equal(agents.launches.length, 0);
  assert.ok(agentLines.join("\n").includes("16 tasks x 4 arms = 64 cells"), agentLines.join("\n"));
});

test("--arms narrows the plan to the arms asked for, and never widens it", async () => {
  const lines: string[] = [];
  const fake = harness();
  const exitCode = await main(["--dry-run", "--suite", "non-code", "--arms", "K2,K3", "--model", MODEL], {
    env: {},
    deps: fake.deps,
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  assert.equal(exitCode, 0, lines.join("\n"));
  assert.ok(lines.join("\n").includes("12 tasks x 2 arms = 24 cells"), lines.join("\n"));
  assert.equal(fake.launches.length, 0, "a dry run launches nothing");

  const refused: string[] = [];
  const unknown = await main(["--dry-run", "--suite", "non-code", "--arms", "K9", "--model", MODEL], {
    env: {},
    deps: harness().deps,
    write: (line) => refused.push(line),
    writeError: (line) => refused.push(line),
  });
  assert.equal(unknown, 2, "an unknown arm is refused instead of skipped");
  assert.match(refused.join("\n"), /unknown arm K9 for suite "non-code"; known: K0, K1, K2, K3/);
});

test("the replacement arm is selected by its own id and planned as itself, never as arm A", async () => {
  const lines: string[] = [];
  const fake = harness();
  const exitCode = await main(["--dry-run", "--suite", "repos", "--arms", "R", "--model", MODEL], {
    env: {},
    deps: fake.deps,
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  const printed = lines.join("\n");
  assert.equal(exitCode, 0, printed);
  assert.ok(
    printed.includes(`Repository pilot plan: ${REPO_TASKS.length} tasks x 1 arms = ${REPO_TASKS.length} cells`),
    printed,
  );
  assert.ok(printed.includes("arm R (replacement-surface)"), printed);
  assert.equal(printed.includes("arm A"), false, "the narrowed plan plans no other arm");
  assert.equal(fake.launches.length, 0, "a dry run launches nothing");
});

test("the new mechanism arms are selectable on arch and repos while default plans keep their counts", async () => {
  const lines: string[] = [];
  const fake = harness();
  const exitCode = await main(
    ["--dry-run", "--suite", "arch", "--arms", "A,R,U,W,UW,F", "--repetitions", "2", "--model", MODEL],
    {
      env: {},
      deps: fake.deps,
      write: (line) => lines.push(line),
      writeError: (line) => lines.push(line),
    },
  );
  const printed = lines.join("\n");
  assert.equal(exitCode, 0, printed);
  assert.ok(printed.includes("8 tasks x 6 arms x 2 repetitions = 96 cells, one run per cell"), printed);
  for (const label of ["arm U", "arm W", "arm UW", "arm F"]) {
    assert.ok(printed.includes(label), `${label} is planned: ${printed}`);
  }
  assert.equal(fake.launches.length, 0, "a dry run launches nothing");

  const defaultArch: string[] = [];
  const archExit = await main(["--dry-run", "--suite", "arch", "--model", MODEL], {
    env: {},
    deps: harness().deps,
    write: (line) => defaultArch.push(line),
    writeError: (line) => defaultArch.push(line),
  });
  assert.equal(archExit, 0, defaultArch.join("\n"));
  assert.ok(
    defaultArch.join("\n").includes("8 tasks x 3 arms = 24 cells"),
    "the default arch plan keeps its twenty-four cells",
  );

  const defaultRepos: string[] = [];
  const reposExit = await main(["--dry-run", "--suite", "repos", "--model", MODEL], {
    env: {},
    deps: harness().deps,
    write: (line) => defaultRepos.push(line),
    writeError: (line) => defaultRepos.push(line),
  });
  assert.equal(reposExit, 0, defaultRepos.join("\n"));
  assert.ok(
    defaultRepos.join("\n").includes(`${REPO_TASKS.length} tasks x 4 arms = ${REPO_TASKS.length * 4} cells`),
    "the default repos plan keeps its fifty-two cells",
  );

  const repoArmLines: string[] = [];
  const repoArmExit = await main(
    ["--dry-run", "--suite", "repos", "--arms", "U,F", "--model", MODEL],
    {
      env: {},
      deps: harness().deps,
      write: (line) => repoArmLines.push(line),
      writeError: (line) => repoArmLines.push(line),
    },
  );
  const repoPrinted = repoArmLines.join("\n");
  assert.equal(repoArmExit, 0, repoPrinted);
  assert.ok(
    repoPrinted.includes(`${REPO_TASKS.length} tasks x 2 arms = ${REPO_TASKS.length * 2} cells`),
    repoPrinted,
  );
  assert.ok(repoPrinted.includes("arm U (unified-search)"), repoPrinted);
  assert.ok(repoPrinted.includes("arm F (replacement-find-alias)"), repoPrinted);

  const nudgeLines: string[] = [];
  const nudgeExit = await main(
    ["--dry-run", "--suite", "arch", "--arms", "A,U,W,UW,N", "--repetitions", "3", "--model", MODEL],
    {
      env: {},
      deps: harness().deps,
      write: (line) => nudgeLines.push(line),
      writeError: (line) => nudgeLines.push(line),
    },
  );
  const nudgePrinted = nudgeLines.join("\n");
  assert.equal(nudgeExit, 0, nudgePrinted);
  assert.ok(
    nudgePrinted.includes("8 tasks x 5 arms x 3 repetitions = 120 cells, one run per cell"),
    nudgePrinted,
  );
  assert.ok(nudgePrinted.includes("arm N (unified-search-drift-nudge)"), nudgePrinted);

  const interceptLines: string[] = [];
  const interceptExit = await main(
    ["--dry-run", "--suite", "arch", "--arms", "A,U,I", "--repetitions", "3", "--model", MODEL],
    {
      env: {},
      deps: harness().deps,
      write: (line) => interceptLines.push(line),
      writeError: (line) => interceptLines.push(line),
    },
  );
  const interceptPrinted = interceptLines.join("\n");
  assert.equal(interceptExit, 0, interceptPrinted);
  assert.ok(
    interceptPrinted.includes("8 tasks x 3 arms x 3 repetitions = 72 cells, one run per cell"),
    interceptPrinted,
  );
  assert.ok(interceptPrinted.includes("arm I (native-interception)"), interceptPrinted);
  assert.ok(interceptPrinted.includes("arm A (native-pi)"), interceptPrinted);
  assert.ok(interceptPrinted.includes("arm U (unified-search)"), interceptPrinted);

  const dsLines: string[] = [];
  const dsExit = await main(
    ["--dry-run", "--suite", "arch", "--arms", "A,U,DS", "--repetitions", "3", "--model", MODEL],
    {
      env: {},
      deps: harness().deps,
      write: (line) => dsLines.push(line),
      writeError: (line) => dsLines.push(line),
    },
  );
  const dsPrinted = dsLines.join("\n");
  assert.equal(dsExit, 0, dsPrinted);
  assert.ok(
    dsPrinted.includes("8 tasks x 3 arms x 3 repetitions = 72 cells, one run per cell"),
    dsPrinted,
  );
  assert.ok(dsPrinted.includes("arm DS (deepseek-controls)"), dsPrinted);
  assert.ok(dsPrinted.includes("arm U (unified-search)"), dsPrinted);
  assert.ok(dsPrinted.includes("arm A (native-pi)"), dsPrinted);

  const exLines: string[] = [];
  const exExit = await main(
    ["--dry-run", "--suite", "arch", "--arms", "A,U,EX", "--repetitions", "3", "--model", MODEL],
    {
      env: {},
      deps: harness().deps,
      write: (line) => exLines.push(line),
      writeError: (line) => exLines.push(line),
    },
  );
  const exPrinted = exLines.join("\n");
  assert.equal(exExit, 0, exPrinted);
  assert.ok(
    exPrinted.includes("8 tasks x 3 arms x 3 repetitions = 72 cells, one run per cell"),
    exPrinted,
  );
  assert.ok(exPrinted.includes("arm EX (mode-examples)"), exPrinted);
  assert.ok(exPrinted.includes("arm U (unified-search)"), exPrinted);
  assert.ok(exPrinted.includes("arm A (native-pi)"), exPrinted);

  const guardLines: string[] = [];
  const guardExit = await main(
    ["--dry-run", "--suite", "arch", "--arms", "A,U,G", "--repetitions", "3", "--model", MODEL],
    {
      env: {},
      deps: harness().deps,
      write: (line) => guardLines.push(line),
      writeError: (line) => guardLines.push(line),
    },
  );
  const guardPrinted = guardLines.join("\n");
  assert.equal(guardExit, 0, guardPrinted);
  assert.ok(
    guardPrinted.includes("8 tasks x 3 arms x 3 repetitions = 72 cells, one run per cell"),
    guardPrinted,
  );
  assert.ok(guardPrinted.includes("arm G (context-guard)"), guardPrinted);
  assert.ok(guardPrinted.includes("arm U (unified-search)"), guardPrinted);
  assert.ok(guardPrinted.includes("arm A (native-pi)"), guardPrinted);

  const routingLines: string[] = [];
  const routingExit = await main(
    ["--dry-run", "--suite", "arch", "--arms", "A,U,AR,V", "--repetitions", "3", "--model", MODEL],
    {
      env: {},
      deps: harness().deps,
      write: (line) => routingLines.push(line),
      writeError: (line) => routingLines.push(line),
    },
  );
  const routingPrinted = routingLines.join("\n");
  assert.equal(routingExit, 0, routingPrinted);
  assert.ok(
    routingPrinted.includes("8 tasks x 4 arms x 3 repetitions = 96 cells, one run per cell"),
    routingPrinted,
  );
  assert.ok(routingPrinted.includes("arm AR (unified-search-routing)"), routingPrinted);
  assert.ok(routingPrinted.includes("arm V (workflow-contract)"), routingPrinted);
  assert.ok(routingPrinted.includes("arm U (unified-search)"), routingPrinted);
  assert.ok(routingPrinted.includes("arm A (native-pi)"), routingPrinted);
});

test("an unknown suite is refused by name with exit 2 and nothing launched", async () => {
  const fake = harness();
  const lines: string[] = [];
  const exitCode = await main(["--dry-run", "--suite", "bogus", "--model", MODEL], {
    env: {},
    deps: fake.deps,
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  assert.equal(exitCode, 2);
  assert.equal(fake.launches.length, 0);
  assert.equal(fake.prepared.length, 0, "no worktree is prepared for an unknown suite");
  const text = lines.join("\n");
  assert.match(text, /unknown suite "bogus"/);
  assert.match(text, /agents, non-code/);
});

test("a live non-code run still needs the approval variable, the cap and the budget", async () => {
  const fake = harness();
  const lines: string[] = [];
  const exitCode = await main(["--suite", "non-code", "--model", MODEL], {
    env: {},
    deps: fake.deps,
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  assert.equal(exitCode, 2);
  assert.equal(fake.launches.length, 0);
  const text = lines.join("\n");
  assert.ok(text.includes("PI_CI_PILOT_APPROVED"), text);
  assert.ok(text.includes("--max-attempts"), text);
});

/* -------------------------------------------------------------------------- */
/* T2: the four K policies                                                    */
/* -------------------------------------------------------------------------- */

test("the K policies are their own list and never appended to ARMS", () => {
  assert.deepEqual(
    ARMS.map((arm) => arm.id),
    ["A", "B", "C", "D"],
    "the agents suite keeps exactly its four arms",
  );
  assert.deepEqual(
    K_ARMS.map((arm) => arm.id),
    ["K0", "K1", "K2", "K3"],
  );
  const armIds = new Set(ARMS.map((arm) => arm.id));
  for (const arm of K_ARMS) {
    assert.equal(armIds.has(arm.id), false, `${arm.id} is not an agent-suite arm`);
  }
});

test("every K arm states in its own data which content selector it sets", () => {
  const selectors = K_ARMS.map((arm) => arm.contentPolicy?.selector);
  assert.deepEqual(selectors, ["code", "code", "auto", "all"]);
  assert.deepEqual(
    K_ARMS.map((arm) => arm.contentPolicy?.appliedBy),
    ["feature-flag", "tool-default", "config-key", "config-key"],
  );
  for (const arm of K_ARMS) {
    assert.ok(arm.tools.includes("explore"), `${arm.id} uses explore`);
    assert.ok(arm.features.explore, `${arm.id} enables explore`);
    assert.equal(
      arm.features.knowledgeRetrieval === true,
      arm.contentPolicy?.appliedBy !== "feature-flag",
      `${arm.id} enables the knowledge flag exactly when its policy needs it`,
    );
    assert.ok(
      arm.contentPolicy?.appliedBy !== "unsettable" || (arm.contentPolicy.requirement ?? "").length > 0,
      `${arm.id} names the knob it cannot set`,
    );
  }
});

test("the arms that set a default write it into their own configuration layer", () => {
  for (const id of ["K2", "K3"] as const) {
    const arm = K_ARMS.find((candidate) => candidate.id === id);
    assert.ok(arm);
    const layer = featureLayerForArm(arm);
    assert.equal(layer.explore?.defaultContent, arm.contentPolicy?.selector, `${id} writes its own selector`);
    assert.equal(layer.features?.knowledgeRetrieval, true, `${id} publishes the selector too`);
  }
  for (const id of ["K0", "K1"] as const) {
    const arm = K_ARMS.find((candidate) => candidate.id === id);
    assert.ok(arm);
    assert.equal(
      featureLayerForArm(arm).explore,
      undefined,
      `${id} keeps the shipped default, so its layer stays byte-identical to the recorded runs`,
    );
  }
});

test("a K arm whose policy a cell can apply runs as a normal cell", async (t) => {
  for (const id of ["K0", "K1", "K2", "K3"] as const) {
    const arm = K_ARMS.find((candidate) => candidate.id === id);
    assert.ok(arm);
    const fake = harness();
    const dir = outDir();
    const plan = buildPlan({ tasks: [firstTask(NON_CODE_TASKS)], arms: [arm], model: MODEL, suite: "non-code" });
    const summary = await runPilot(pilotOptions(plan, dir), fake.deps);
    const [cell] = summary.cells;
    assert.ok(cell !== undefined);
    await t.test(`${id} runs and verifies`, () => {
      assert.equal(cell.outcome, "verified-pass", cell.errors.join(" | "));
      assert.equal(fake.launches.length, 1, `${id} started exactly one host`);
      const config = fake.launches[0]?.agentConfig as
        | { features?: Record<string, unknown>; explore?: { defaultContent?: unknown } }
        | undefined;
      assert.equal(config?.features?.explore, true, `${id} enables explore`);
      assert.equal(
        config?.features?.knowledgeRetrieval,
        id === "K0" ? undefined : true,
        `${id} writes the flag its policy needs`,
      );
      assert.equal(
        config?.explore?.defaultContent,
        arm.contentPolicy?.appliedBy === "config-key" ? arm.contentPolicy.selector : undefined,
        `${id} writes the default exactly when its policy is the default`,
      );
    });
    rmSync(dir, { recursive: true, force: true });
  }
});

/* -------------------------------------------------------------------------- */
/* T4: the answer records which evidence it named                             */
/* -------------------------------------------------------------------------- */

test("a cell result records the documents and settings its answer named", async () => {
  const answer = `${JSON.stringify({ documents: ["docs/quickstart.md"], settings: [], constraints: { graceWindowSeconds: 45 } })}\n`;
  const fake = harness({ answer });
  const dir = outDir();
  const arm = armById("K0");
  const plan = buildPlan({ tasks: [firstTask(NON_CODE_TASKS)], arms: [arm], model: MODEL, suite: "non-code" });
  const summary = await runPilot(pilotOptions(plan, dir), fake.deps);
  const [cell] = summary.cells;
  assert.ok(cell !== undefined);
  assert.equal(cell.outcome, "verified-pass", cell.errors.join(" | "));
  assert.deepEqual(cell.evidence, {
    documents: ["docs/quickstart.md"],
    settings: [],
  });
  rmSync(dir, { recursive: true, force: true });
});

test("an answer without the evidence keys records no evidence instead of inventing one", async () => {
  const fake = harness({ answer: '{"found": false}\n' });
  const dir = outDir();
  const plan = buildPlan({ tasks: [firstTask(TASKS)], arms: [armById("A")], model: MODEL });
  const summary = await runPilot(pilotOptions(plan, dir), fake.deps);
  assert.equal(summary.cells[0]?.evidence, undefined);
  rmSync(dir, { recursive: true, force: true });
});

/** The K arms are the only arms that carry a content policy; the gate arms never do. */
test("no agent-suite arm carries a content policy", () => {
  for (const arm of ARMS as readonly ArmDefinition[]) {
    assert.equal(arm.contentPolicy, undefined, arm.id);
  }
});
