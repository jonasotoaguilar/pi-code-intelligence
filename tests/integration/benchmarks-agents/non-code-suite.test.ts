/**
 * The non-code suite through the runner's production cell path (T1/T3/T4).
 *
 * A real `pi --mode rpc` host, a scripted in-process provider and a fresh copy of
 * `benchmarks/fixtures/non-code-repo`: the cell writes an `answer.json` with the evidence schema,
 * the non-code probe accepts it, and the cell result records the documents and settings the answer
 * named. The second case proves that an arm whose content policy no cell can apply never starts a
 * host, so a K2 or K3 run cannot be recorded as if it had measured `auto` or `all`.
 *
 * No network, no credential, no paid model: the only provider the child can resolve is the local
 * faux provider added by the launcher.
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, before, test } from "node:test";

import { K_ARMS } from "../../../benchmarks/agents/arms.ts";
import { NON_CODE_TASKS } from "../../../benchmarks/agents/corpus/non-code/tasks.ts";
import { fixtureDigest } from "../../../benchmarks/agents/corpus/non-code/workspace.ts";
import {
  findHost,
  makeScratch,
  runHostPilot,
  singleCellPlan,
  SKIP_HOST,
  type HostRuntime,
  type Scratch,
} from "./support/host.ts";

const scratch: Scratch[] = [];
let host: HostRuntime | undefined;

before(() => {
  host = findHost();
});

after(() => {
  for (const entry of scratch) entry.dispose();
});

function requireHost(t: { skip: (message: string) => void }): HostRuntime {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return { command: "pi", prefix: [], version: "unknown" };
  }
  return host;
}

function newScratch(prefix: string): Scratch {
  const entry = makeScratch(prefix);
  scratch.push(entry);
  return entry;
}

function nonCodeTask(id: string) {
  const task = NON_CODE_TASKS.find((candidate) => candidate.id === id);
  assert.ok(task, `task ${id} exists`);
  return task;
}

/** The committed reference answer for the grace-window task, as the scripted model would write it. */
const ANSWER = `${JSON.stringify(
  {
    documents: ["docs/quickstart.md"],
    settings: [],
    constraints: { graceWindowSeconds: 45 },
  },
  null,
  2,
)}\n`;

test("a non-code cell verifies on the non-code fixture and records its named evidence", async (t) => {
  const runtime = requireHost(t);
  const root = newScratch("pi-bench-non-code-cell-");
  const arm = K_ARMS[0];
  assert.ok(arm !== undefined);
  const task = nonCodeTask("nc-docs-grace-window");

  const result = await runHostPilot(
    {
      scratch: root,
      plan: singleCellPlan(task, arm),
      maxAttempts: 1,
      budgetUsd: 1,
      fauxPlan: { steps: [{ calls: [{ tool: "write", args: { path: "answer.json", content: ANSWER } }] }] },
    },
    runtime,
  );

  const cell = result.summary.cells[0];
  const capture = result.launches[0];
  assert.ok(cell !== undefined && capture !== undefined);
  assert.equal(result.summary.exitCode, 0);
  assert.equal(cell.outcome, "verified-pass", `${cell.verifier.failures.join(" | ")}\n${cell.verifier.output}`);
  assert.deepEqual(cell.errors, []);
  assert.equal(cell.armId, "K0");
  assert.equal(cell.taskClass, "docs-question");
  // The cell ran on the non-code fixture, not on the Stage B one: the recorded identity is the
  // content digest of `benchmarks/fixtures/non-code-repo`.
  assert.equal(cell.fixtureCommit, fixtureDigest());
  // §10.2 recall is scored from this record, not from the answer's prose.
  assert.deepEqual(cell.evidence, { documents: ["docs/quickstart.md"], settings: [] });
  assert.equal(existsSync(capture.launch.cwd), false, "the cell worktree was removed again");
});

test("a K arm whose policy is the configured default now starts a host", async (t) => {
  requireHost(t);
  // This test used to assert the opposite: with the default compiled into routing, K2 and K3 were
  // refused before a worktree was prepared. `explore.defaultContent` removed that refusal, so the
  // regression it guards is now "the refusal came back".
  for (const id of ["K2", "K3"] as const) {
    const arm = K_ARMS.find((candidate) => candidate.id === id);
    assert.ok(arm);
    const root = newScratch(`pi-bench-non-code-${id}-`);
    const result = await runHostPilot(
      {
        scratch: root,
        plan: singleCellPlan(nonCodeTask("nc-docs-grace-window"), arm),
        maxAttempts: 1,
        budgetUsd: 1,
        fauxPlan: { steps: [{ calls: [] }] },
      },
      host as HostRuntime,
    );

    const [cell] = result.summary.cells;
    assert.ok(cell !== undefined);
    assert.equal(cell.armId, id);
    assert.equal(
      cell.errors.some((error) => error.includes("content selector")),
      false,
      `${id} is no longer refused: ${cell.errors.join(" | ")}`,
    );
    assert.equal(result.launches.length, 1, `${id} starts a host`);
  }
});
