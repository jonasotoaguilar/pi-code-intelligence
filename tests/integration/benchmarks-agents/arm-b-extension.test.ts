/**
 * Arm B's extension against a real host and the installed `codegraph` CLI (T13).
 *
 * The extension under test is `benchmarks/agents/extensions/codegraph-tools.ts`, the thin CLI
 * pass-through the pilot loads through `PI_PILOT_CODEGRAPH_EXTENSION`. Every case runs on a
 * scratch copy of `benchmarks/agents/fixtures/agents-repo`: the host runs in that copy, the index
 * is built there with `codegraph init`, and the repository fixture (and every other
 * `.codegraph` directory) is never read, indexed, queried or stopped.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { CONVENTIONAL_CODEGRAPH_TOOLS, armById } from "../../../benchmarks/agents/arms.ts";
import { DEFAULT_TIMEOUT_MS, MAX_OUTPUT_CHARS, TRUNCATION_MARKER } from "../../../benchmarks/agents/extensions/codegraph-tools.ts";
import {
  CODEGRAPH_EXTENSION,
  SKIP_CODEGRAPH,
  codegraphVersion,
  copyWorktree,
  indexEntries,
  indexWorktree,
  installSlowBinary,
  writeBulkCallers,
} from "./support/codegraph-extension.ts";
import {
  FAUX_MODEL,
  FAUX_PROVIDER,
  type FauxObservation,
} from "./support/faux-extension.ts";
import {
  activeTools,
  declaredTools,
  findHost,
  makeScratch,
  pilotTask,
  runDirectHost,
  runHostPilot,
  singleCellPlan,
  SKIP_HOST,
  type DirectHostResult,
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

/** Arm B's host arguments, minus the scripted provider the launcher adds. */
function armBArgs(root: Scratch): string[] {
  const agentDir = root.path("agent");
  mkdirSync(agentDir, { recursive: true });
  return [
    "--mode",
    "rpc",
    "--no-session",
    "--agent-dir",
    agentDir,
    "--model",
    FAUX_MODEL,
    "--provider",
    FAUX_PROVIDER,
    "--thinking",
    "high",
    "--tools",
    [...CONVENTIONAL_CODEGRAPH_TOOLS].join(","),
    "-e",
    CODEGRAPH_EXTENSION,
  ];
}

function toolResults(observations: readonly FauxObservation[], toolName: string): FauxObservation[] {
  return observations.filter((entry) => entry.event === "tool_result" && entry.toolName === toolName);
}

function single(observations: readonly FauxObservation[], toolName: string): FauxObservation {
  const matches = toolResults(observations, toolName);
  assert.equal(matches.length, 1, `one ${toolName} result, got ${String(matches.length)}`);
  const [entry] = matches;
  assert.ok(entry !== undefined);
  return entry;
}

test("the three tools are declared and each answers from the indexed temp fixture", async (t) => {
  const runtime = requireRuntime(t);
  const root = newScratch("pi-bench-arm-b-cli-");
  const worktree = copyWorktree(root);
  indexWorktree(worktree, root);

  const result: DirectHostResult = await runDirectHost(
    {
      scratch: root,
      args: armBArgs(root),
      fauxPlan: {
        steps: [
          { calls: [{ tool: "codegraph_query", args: { query: "estimateCost" } }] },
          { calls: [{ tool: "codegraph_callers", args: { symbol: "estimateCost" } }] },
          { calls: [{ tool: "codegraph_impact", args: { symbol: "estimateCost", depth: 2 } }] },
        ],
      },
    },
    runtime,
  );

  assert.equal(result.timedOut, false);
  assert.equal(result.exitCode, 0, result.stderr);

  const declared = declaredTools(result.records) ?? [];
  for (const name of CONVENTIONAL_CODEGRAPH_TOOLS) {
    assert.ok(declared.includes(name), `${name} declared to the model: ${declared.join(",")}`);
  }

  const query = single(result.observations, "codegraph_query");
  assert.equal(query.isError, false);
  assert.match(query.text ?? "", /Search Results for "estimateCost"/);
  assert.match(query.text ?? "", /src\/pipeline\/plan\.ts:7/);

  const callers = single(result.observations, "codegraph_callers");
  assert.equal(callers.isError, false);
  assert.match(callers.text ?? "", /Callers of "estimateCost"/);
  assert.match(callers.text ?? "", /recordPlanCost/);

  const impact = single(result.observations, "codegraph_impact");
  assert.equal(impact.isError, false);
  assert.match(impact.text ?? "", /Impact of changing "estimateCost"/);
  assert.match(impact.text ?? "", /src\/telemetry\/metrics\.ts/);
});

test("an unindexed project is explained and never initialized by the tools", async (t) => {
  const runtime = requireRuntime(t);
  const root = newScratch("pi-bench-arm-b-unindexed-");
  const worktree = copyWorktree(root);

  const result = await runDirectHost(
    {
      scratch: root,
      args: armBArgs(root),
      fauxPlan: { steps: [{ calls: [{ tool: "codegraph_query", args: { query: "estimateCost" } }] }] },
    },
    runtime,
  );

  const query = single(result.observations, "codegraph_query");
  assert.equal(query.isError, false, "an unindexed project is an answer, not a host error");
  assert.match(query.text ?? "", /not initialized/i);
  assert.match(query.text ?? "", /codegraph init/, "the model is told how to index");
  assert.equal(existsSync(join(worktree, ".codegraph")), false, "the tools never create an index");
  assert.deepEqual(indexEntries(worktree), []);
});

test("oversized CLI output is truncated with the explicit marker", async (t) => {
  const runtime = requireRuntime(t);
  const root = newScratch("pi-bench-arm-b-truncate-");
  const worktree = copyWorktree(root);
  writeBulkCallers(worktree, 600);
  indexWorktree(worktree, root);

  const result = await runDirectHost(
    {
      scratch: root,
      args: armBArgs(root),
      fauxPlan: {
        steps: [{ calls: [{ tool: "codegraph_callers", args: { symbol: "hub", limit: 1000 } }] }],
      },
    },
    runtime,
  );

  const callers = single(result.observations, "codegraph_callers");
  const text = callers.text ?? "";
  assert.equal(callers.isError, false);
  assert.ok(text.includes(TRUNCATION_MARKER), "the truncation marker is present");
  assert.ok(
    text.length <= MAX_OUTPUT_CHARS + TRUNCATION_MARKER.length + 2,
    `bounded text, got ${String(text.length)} characters`,
  );
  assert.match(text, /Callers of "hub"/);
});

test("a CLI that never answers is stopped at the hard timeout", async (t) => {
  const runtime = requireRuntime(t);
  const root = newScratch("pi-bench-arm-b-timeout-");
  copyWorktree(root);
  const slowBin = installSlowBinary(root);

  const started = Date.now();
  const result = await runDirectHost(
    {
      scratch: root,
      args: armBArgs(root),
      extraEnv: { PATH: `${slowBin}:${process.env["PATH"] ?? ""}` },
      fauxPlan: { steps: [{ calls: [{ tool: "codegraph_query", args: { query: "estimateCost" } }] }] },
    },
    runtime,
  );
  const elapsed = Date.now() - started;

  const query = single(result.observations, "codegraph_query");
  assert.equal(query.isError, true);
  assert.match(query.text ?? "", new RegExp(`did not finish within ${String(DEFAULT_TIMEOUT_MS)} ms and was stopped`));
  assert.ok(elapsed < 15_000, `the host run is bounded, took ${String(elapsed)} ms`);
});

test("the CLI leaves no daemon or lock behind in the temp index", async (t) => {
  const runtime = requireRuntime(t);
  const root = newScratch("pi-bench-arm-b-residue-");
  const worktree = copyWorktree(root);
  indexWorktree(worktree, root);

  await runDirectHost(
    {
      scratch: root,
      args: armBArgs(root),
      fauxPlan: { steps: [{ calls: [{ tool: "codegraph_callers", args: { symbol: "estimateCost" } }] }] },
    },
    runtime,
  );

  const entries = indexEntries(worktree);
  assert.ok(entries.includes("codegraph.db"), `the temp index exists: ${entries.join(",")}`);
  for (const name of entries) {
    assert.doesNotMatch(name, /daemon|writer|rebuild/i, `no background state in the temp index: ${name}`);
  }
});

test("arm B stays a measured cell with the real extension and passes the declared-tool guard", async (t) => {
  const runtime = requireRuntime(t);
  const root = newScratch("pi-bench-arm-b-cell-");

  const result = await runHostPilot(
    {
      scratch: root,
      plan: singleCellPlan(pilotTask("no-result"), armById("B")),
      maxAttempts: 1,
      budgetUsd: 1,
      extraEnv: { PI_PILOT_CODEGRAPH_EXTENSION: CODEGRAPH_EXTENSION },
      fauxPlan: {
        steps: [
          { calls: [{ tool: "codegraph_query", args: { query: "scheduleBackfill" } }] },
          { calls: [{ tool: "write", args: { path: "answer.json", content: '{"found": false}\n' } }] },
        ],
      },
    },
    runtime,
  );

  const cell = result.summary.cells[0];
  const capture = result.launches[0];
  assert.ok(cell !== undefined && capture !== undefined);
  assert.equal(cell.outcome, "verified-pass", cell.errors.join("\n"));
  assert.deepEqual(cell.errors, []);
  assert.deepEqual(cell.metrics.toolCallsByName, { codegraph_query: 1, write: 1 });
  assert.equal(cell.metrics.backendCalls, 1);

  const declared = declaredTools(capture.records) ?? [];
  const active = activeTools(result.observations);
  for (const name of CONVENTIONAL_CODEGRAPH_TOOLS) {
    assert.ok(declared.includes(name), `${name} declared: ${declared.join(",")}`);
    assert.ok(active.includes(name), `${name} active: ${active.join(",")}`);
  }

  // The runner prepared this cell's worktree before the host started, so the answer comes from
  // a real index instead of the missing-index explanation.
  assert.ok(cell.metrics.indexPrepMs > 0, "the runner measured the index preparation");
  const query = single(result.observations, "codegraph_query");
  assert.equal(query.isError, false);
  assert.doesNotMatch(query.text ?? "", /not initialized/i);
});
