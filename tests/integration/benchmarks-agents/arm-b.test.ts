/**
 * Arm B against a real host (T12, question 5).
 *
 * Pi treats `--tools` as an allowlist over registered tools: a name that no extension registers
 * is dropped without an error or a warning, and the model can still ask for it, which yields an
 * error tool result that the runner would otherwise count as a backend call. The runner therefore
 * checks the tool set the host declared in its leading system message and errors the cell at once
 * when the arm's tools are not all there.
 */

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { CONVENTIONAL_CODEGRAPH_TOOLS, armById } from "../../../benchmarks/agents/arms.ts";
import {
  activeTools,
  declaredTools,
  findHost,
  makeScratch,
  pilotTask,
  runHostPilot,
  singleCellPlan,
  SKIP_HOST,
  type HostRuntime,
  type Scratch,
} from "./support/host.ts";
import { SKIP_CODEGRAPH, codegraphVersion } from "./support/codegraph-extension.ts";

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

function requireHost(t: { skip: (message: string) => void }): HostRuntime {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return { command: "pi", prefix: [], version: "unknown" };
  }
  return host;
}

/** Arm B cells always run the real index preparation, so these cases need the CLI. */
function cliAvailable(t: { skip: (message: string) => void }): boolean {
  if (cli === undefined) {
    t.skip(SKIP_CODEGRAPH);
    return false;
  }
  return true;
}

const ANSWER = '{"found": false}\n';
const STAND_IN_EXTENSION = fileURLToPath(new URL("./support/codegraph-extension.ts", import.meta.url));

test("an extension that registers nothing makes the cell an error", async (t) => {
  const runtime = requireHost(t);
  if (!cliAvailable(t)) return;
  const root = makeScratch("pi-bench-arm-b-missing-");
  scratch.push(root);
  const empty = root.path("empty-extension.ts");
  writeFileSync(
    empty,
    'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";\n\nexport default function empty(_pi: ExtensionAPI): void {}\n',
  );

  const result = await runHostPilot(
    {
      scratch: root,
      plan: singleCellPlan(pilotTask("no-result"), armById("B")),
      maxAttempts: 1,
      budgetUsd: 1,
      extraEnv: { PI_PILOT_CODEGRAPH_EXTENSION: empty },
      fauxPlan: {
        steps: [
          { calls: [{ tool: "codegraph_query", args: { query: "scheduleBackfill" } }] },
          { calls: [{ tool: "write", args: { path: "answer.json", content: ANSWER } }] },
        ],
      },
    },
    runtime,
  );

  const cell = result.summary.cells[0];
  const capture = result.launches[0];
  assert.ok(cell !== undefined && capture !== undefined);
  assert.equal(cell.outcome, "error");
  for (const missing of CONVENTIONAL_CODEGRAPH_TOOLS) {
    assert.ok(cell.errors[0]?.includes(missing), cell.errors.join("\n"));
  }
  // Aborted as soon as the host declared the tool set, and never reported as a measured arm.
  assert.match(cell.errors[0] ?? "", /cannot measure the arm/);
  assert.ok(
    capture.sends.some(
      (command) =>
        (command as { type?: string }).type === "abort" && (command as { id?: string }).id === "abort-tools",
    ),
  );
  // The host declares only the native tools; the silent drop is exactly what the guard catches.
  const declared = declaredTools(capture.records) ?? [];
  for (const missing of CONVENTIONAL_CODEGRAPH_TOOLS) {
    assert.equal(declared.includes(missing), false);
  }
  // Whatever happened before the abort arrived is not a valid arm B measurement: the phantom
  // call would otherwise be counted as a backend call.
  assert.equal(result.summary.exitCode, 0, "an invalid cell is recorded, not a runner crash");
});

test("an extension that registers the tools keeps arm B a valid, measured cell", async (t) => {
  const runtime = requireHost(t);
  if (!cliAvailable(t)) return;
  const root = makeScratch("pi-bench-arm-b-standin-");
  scratch.push(root);

  const result = await runHostPilot(
    {
      scratch: root,
      plan: singleCellPlan(pilotTask("no-result"), armById("B")),
      maxAttempts: 1,
      budgetUsd: 1,
      extraEnv: { PI_PILOT_CODEGRAPH_EXTENSION: STAND_IN_EXTENSION },
      fauxPlan: {
        steps: [
          { calls: [{ tool: "codegraph_query", args: { query: "scheduleBackfill" } }] },
          { calls: [{ tool: "write", args: { path: "answer.json", content: ANSWER } }] },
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
  assert.equal(cell.metrics.directToolCalls, 2);

  const declared = declaredTools(capture.records) ?? [];
  const active = activeTools(result.observations);
  for (const tool of CONVENTIONAL_CODEGRAPH_TOOLS) {
    assert.ok(declared.includes(tool), `${tool} declared: ${declared.join(",")}`);
    assert.ok(active.includes(tool), `${tool} active: ${active.join(",")}`);
  }
  const resultText = result.observations.find(
    (entry) => entry.event === "tool_result" && entry.toolName === "codegraph_query",
  );
  assert.equal(resultText?.isError, false);
  assert.equal(resultText?.text, "stand-in:codegraph_query");
});
