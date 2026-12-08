/**
 * Pi 1.8.0 RPC behaviour the pilot runner depends on, observed on a real host with a scripted
 * provider (T12, question 5).
 *
 * These cases do not use the runner: they drive the raw protocol so the host's own answer is
 * recorded rather than the runner's interpretation of it. No network, no credential, no model:
 * the only provider the child can resolve is the local faux provider added by the launcher.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { CONVENTIONAL_CODEGRAPH_TOOLS } from "../../../benchmarks/agents/arms.ts";
import { extractMetrics } from "../../../benchmarks/agents/metrics.ts";
import type { RpcRecord } from "../../../benchmarks/agents/rpc.ts";
import type { ObservedRecord } from "../../../benchmarks/agents/types.ts";
import {
  activeTools,
  declaredTools,
  findHost,
  makeScratch,
  recordsOfType,
  runDirectHost,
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

function observe(records: readonly RpcRecord[], startedAtMs = 0): ObservedRecord[] {
  return records.map((record) => ({ record, atMs: startedAtMs }));
}

/** The tool results the host delivered in the transcript, keyed by tool name. */
function toolResults(records: readonly RpcRecord[]): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = [];
  for (const record of records) {
    if (record.type !== "message_end") continue;
    const message = record["message"];
    if (typeof message !== "object" || message === null) continue;
    const candidate = message as Record<string, unknown>;
    if (candidate["role"] === "toolResult") {
      results.push(candidate);
    }
  }
  return results;
}

test("`--tools` silently drops a name that no extension registers", async (t) => {
  const runtime = requireHost(t);
  const root = makeScratch("pi-bench-host-tools-");
  scratch.push(root);

  const result = await runDirectHost(
    {
      scratch: root,
      args: [
        "--mode", "rpc", "--no-session",
        "--agent-dir", root.path("agent"),
        "--model", "faux-1", "--provider", "faux", "--thinking", "high",
        "--tools", "read,write,codegraph_query",
      ],
      fauxPlan: {
        steps: [{ calls: [{ tool: "codegraph_query", args: { query: "rotateToken" } }] }],
        finalText: "observed",
      },
    },
    runtime,
  );

  assert.equal(result.timedOut, false);
  assert.equal(result.exitCode, 0, result.stderr);
  // No startup error and no warning: the unknown allowlist entry is dropped without a word.
  assert.equal(result.stderr.includes("codegraph_query"), false, result.stderr);
  assert.deepEqual(declaredTools(result.records), ["read", "write"]);
  assert.deepEqual(activeTools(result.observations), ["read", "write"]);

  // The model can still ask for the tool. Pi reports a failed tool result and treats the call
  // as an executed tool call, so the arm's metric would count a backend call that never happened.
  const failed = toolResults(result.records).find((message) => message["toolName"] === "codegraph_query");
  assert.equal(failed?.["isError"], true);
  const content = failed?.["content"];
  assert.ok(Array.isArray(content));
  assert.equal(
    (content[0] as { text?: unknown } | undefined)?.text,
    "Tool codegraph_query not found",
  );
  const starts = recordsOfType(result.records, "tool_execution_start");
  assert.deepEqual(
    starts.map((record) => record["toolName"]),
    ["codegraph_query"],
  );
  assert.equal("parentToolCallId" in (starts[0] ?? {}), false);

  const metrics = extractMetrics({
    records: observe(result.records),
    startedAtMs: 0,
    finishedAtMs: 1,
    backendTools: CONVENTIONAL_CODEGRAPH_TOOLS,
  });
  assert.equal(metrics.toolCallsByName["codegraph_query"], 1);
  assert.equal(metrics.backendCalls, 1, "the phantom call is counted as a backend call");
});
