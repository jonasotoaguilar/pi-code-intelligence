/**
 * Arm B's index preparation inside the runner (T15, S1/S8).
 *
 * An arm B cell runs in a fresh worktree copy with no `.codegraph`, and nothing in arm B's tool
 * extension indexes anything, so without preparation every arm B answer would be "not initialized"
 * and would measure nothing. The runner therefore builds the index in that cell's own copy with the
 * installed `codegraph init -y` before it starts the host, records the duration as `indexPrepMs` and
 * adds it to the reported wall time (S1: "wall time including index preparation").
 *
 * These cases drive the production cell path against the real Pi 1.8.0 host, the scripted provider
 * and the installed CLI. Only cell worktrees are indexed: they are `mkdtemp` copies behind
 * `assertTempPath`, and the child's `HOME` points into the scratch root, so the user's real home and
 * every other `.codegraph` directory stay untouched.
 */

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { CONVENTIONAL_CODEGRAPH_TOOLS, armById } from "../../../benchmarks/agents/arms.ts";
import { buildPlan } from "../../../benchmarks/agents/plan.ts";
import type { CellResult } from "../../../benchmarks/agents/types.ts";
import { CODEGRAPH_EXTENSION, SKIP_CODEGRAPH, codegraphVersion } from "./support/codegraph-extension.ts";
import { FAUX_MODEL, FAUX_PROVIDER, type FauxObservation } from "./support/faux-extension.ts";
import {
  findHost,
  makeScratch,
  pilotTask,
  runHostPilot,
  singleCellPlan,
  SKIP_HOST,
  type HostPilotResult,
  type HostRuntime,
  type Scratch,
} from "./support/host.ts";

const scratch: Scratch[] = [];
let host: HostRuntime | undefined;
let cli: string | undefined;

before(() => {
  host = findHost();
  cli = codegraphVersion();
});

after(() => {
  for (const entry of scratch) entry.dispose();
});

function requireRuntime(t: { skip: (message: string) => void }): HostRuntime {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return { command: "pi", prefix: [], version: "unknown" };
  }
  if (cli === undefined) {
    t.skip(SKIP_CODEGRAPH);
  }
  return host;
}

function newScratch(prefix: string): Scratch {
  const root = makeScratch(prefix);
  scratch.push(root);
  return root;
}

const ANSWER = '{"found": false}\n';

/**
 * A `codegraph` that records the fact that it ran and then fails. Arms A, C and D must never reach
 * it, and an arm B cell must turn its failure into an error cell.
 */
function installFailingBinary(root: Scratch): { readonly bin: string; readonly marker: string } {
  const bin = root.path("failing-bin");
  mkdirSync(bin, { recursive: true });
  const marker = root.path("failing-bin-ran.txt");
  const script = join(bin, "codegraph");
  writeFileSync(
    script,
    [
      "#!/bin/sh",
      `printf '%s\\n' "$*" >> '${marker}'`,
      "echo 'the index cannot be built here' >&2",
      "exit 1",
      "",
    ].join("\n"),
  );
  chmodSync(script, 0o755);
  return { bin, marker };
}

/** A stub earlier on `PATH` than the installed CLI. */
function pathWith(bin: string): string {
  return `${bin}:${process.env["PATH"] ?? "/usr/local/bin:/usr/bin:/bin"}`;
}

/**
 * Puts the stub first on the runner's own `PATH` too: the runner prepares the index in this process,
 * so the cell's environment alone cannot redirect which `codegraph` it finds.
 */
async function withRunnerPath<T>(bin: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env["PATH"];
  process.env["PATH"] = pathWith(bin);
  try {
    return await run();
  } finally {
    if (previous === undefined) {
      delete process.env["PATH"];
    } else {
      process.env["PATH"] = previous;
    }
  }
}

function toolResults(observations: readonly FauxObservation[], toolName: string): FauxObservation[] {
  return observations.filter((entry) => entry.event === "tool_result" && entry.toolName === toolName);
}

function only(results: readonly FauxObservation[]): FauxObservation {
  assert.equal(results.length, 1, `one result, got ${String(results.length)}`);
  const [result] = results;
  assert.ok(result !== undefined);
  return result;
}

function cellOf(result: HostPilotResult): CellResult {
  const cell = result.summary.cells[0];
  assert.ok(cell !== undefined, `one cell, got ${String(result.summary.cells.length)}`);
  return cell;
}

test("the runner indexes an arm B cell worktree and counts the preparation in the wall time", async (t) => {
  const runtime = requireRuntime(t);
  const root = newScratch("pi-bench-arm-b-index-prep-");

  const result = await runHostPilot(
    {
      scratch: root,
      plan: singleCellPlan(pilotTask("no-result"), armById("B")),
      maxAttempts: 1,
      budgetUsd: 1,
      extraEnv: { PI_PILOT_CODEGRAPH_EXTENSION: CODEGRAPH_EXTENSION },
      fauxPlan: {
        steps: [
          { calls: [{ tool: "codegraph_query", args: { query: "estimateCost" } }] },
          { calls: [{ tool: "write", args: { path: "answer.json", content: ANSWER } }] },
        ],
      },
    },
    runtime,
  );

  const cell = cellOf(result);
  assert.equal(cell.outcome, "verified-pass", cell.errors.join("\n"));
  assert.deepEqual(cell.errors, []);
  assert.ok(cell.metrics.indexPrepMs > 0, `preparation was measured: ${String(cell.metrics.indexPrepMs)} ms`);
  assert.ok(
    cell.metrics.wallTimeMs >= cell.metrics.indexPrepMs,
    `wall time ${String(cell.metrics.wallTimeMs)} ms includes ${String(cell.metrics.indexPrepMs)} ms of preparation`,
  );

  const declared = result.launches[0]?.records ?? [];
  assert.ok(declared.length > 0, "the host ran");
  const query = only(toolResults(result.observations, "codegraph_query"));
  assert.equal(query.isError, false, query.text ?? "");
  assert.doesNotMatch(query.text ?? "", /not initialized/i, "the cell worktree was indexed before the host ran");
  assert.match(query.text ?? "", /Search Results for "estimateCost"/);
  assert.match(query.text ?? "", /src\/pipeline\/plan\.ts:\d+/, "CLI-derived text with a real path:line hit");
  for (const name of CONVENTIONAL_CODEGRAPH_TOOLS) {
    assert.ok(
      (result.observations.find((entry) => entry.event === "before_agent_start")?.activeTools ?? []).includes(name),
      `${name} is active`,
    );
  }
});

test("a failed index preparation is an error cell and the host never starts", async (t) => {
  const runtime = requireRuntime(t);
  const root = newScratch("pi-bench-arm-b-index-fail-");
  const failing = installFailingBinary(root);

  const result = await withRunnerPath(failing.bin, () =>
    runHostPilot(
      {
        scratch: root,
        plan: singleCellPlan(pilotTask("no-result"), armById("B")),
        maxAttempts: 1,
        budgetUsd: 1,
        extraEnv: {
          PI_PILOT_CODEGRAPH_EXTENSION: CODEGRAPH_EXTENSION,
          PATH: pathWith(failing.bin),
        },
        fauxPlan: {
          steps: [{ calls: [{ tool: "write", args: { path: "answer.json", content: ANSWER } }] }],
        },
      },
      runtime,
    ),
  );

  const cell = cellOf(result);
  assert.equal(existsSync(failing.marker), true, "the preparation did call the CLI");
  assert.equal(result.launches.length, 0, "an unindexed arm B cell would measure nothing, so it is not run");
  assert.equal(cell.outcome, "error");
  assert.match(cell.errors[0] ?? "", /index preparation failed/);
  assert.match(cell.errors[0] ?? "", /exited with 1/);
  assert.match(cell.errors[0] ?? "", /the index cannot be built here/);
  assert.equal(cell.verifier.passed, false);
  assert.ok(cell.metrics.indexPrepMs >= 0);
  // The cell reports no usage, so the existing dollar-cap rule stops the run after it instead of
  // pretending the cap could be enforced; the failure itself is a recorded cell, not a crash.
  assert.equal(result.summary.stopped, "budget");
  assert.equal(result.summary.exitCode, 3);
});

test("arms A, C and D never prepare an index", async (t) => {
  const runtime = requireRuntime(t);
  const root = newScratch("pi-bench-arm-b-index-none-");
  const failing = installFailingBinary(root);
  const arms = [armById("A"), armById("C"), armById("D")];

  const result = await withRunnerPath(failing.bin, () =>
    runHostPilot(
      {
        scratch: root,
        plan: buildPlan({
          tasks: [pilotTask("no-result")],
          arms,
          model: FAUX_MODEL,
          provider: FAUX_PROVIDER,
          thinking: "high",
        }),
        maxAttempts: arms.length,
        budgetUsd: 1,
        extraEnv: { PATH: pathWith(failing.bin) },
        fauxPlan: {
          steps: [{ calls: [{ tool: "write", args: { path: "answer.json", content: ANSWER } }] }],
        },
      },
      runtime,
    ),
  );

  assert.equal(result.summary.cells.length, arms.length);
  for (const cell of result.summary.cells) {
    assert.equal(cell.outcome, "verified-pass", `${cell.armId}: ${cell.errors.join("; ")}`);
    assert.equal(cell.metrics.indexPrepMs, 0, `${cell.armId} reports no preparation`);
    assert.ok(cell.metrics.wallTimeMs >= 0);
  }
  assert.equal(existsSync(failing.marker), false, "no arm but B reaches the CodeGraph CLI");
});
