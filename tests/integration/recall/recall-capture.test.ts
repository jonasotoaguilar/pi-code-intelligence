import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import {
  bashResult,
  createRoots,
  disposeHostRun,
  disposeRoot,
  findPi,
  markerLines,
  recallResult,
  runHost,
  runNative,
  type CaseRoots,
  type HostRun,
  type HostRunInput,
} from "./host-driver.ts";
import { LAST_RECALL_ID, recallIdOf, type ProbeRecord, type RecallProbePlan } from "./probe-extension.ts";

/**
 * The five acceptance cases for recall on the installed host. Every host run is isolated
 * (`--agent-dir` in a temp root, no session file, no MCP, offline) and drives the real native
 * `bash` tool; nothing here calls a model or touches a network.
 */

const GATE_ARMS = { features: { recall: true, outputShaping: true } };

/** A list script: the marker proves execution count, `seq` gives a known 2500-line payload. */
const MARKED_LARGE_SCRIPT = "printf 'ran\\n' >> .executions.log\nseq 1 2500";

const scratch: string[] = [];
const runs: HostRun[] = [];

/** One host run whose spill files and scratch root are removed when the suite ends. */
async function hostRun(input: HostRunInput): Promise<HostRun> {
  const run = await runHost(input);
  runs.push(run);
  return run;
}

let binary: string | undefined;
let skipReason: string | undefined;

before(async () => {
  binary = await findPi();
  if (binary === undefined) {
    skipReason = "the installed `pi` binary cannot run (pi --version failed); real-host recall cases skipped";
  }
});

after(async () => {
  for (const run of runs) {
    await disposeHostRun(run);
  }
  for (const root of scratch) {
    await disposeRoot(root);
  }
});

async function roots(label: string): Promise<CaseRoots> {
  const created = await createRoots(label);
  scratch.push(created.root);
  return created;
}

function requireBinary(t: { skip: (message: string) => void }): string | undefined {
  if (binary === undefined) {
    t.skip(skipReason ?? "pi is unavailable");
    return undefined;
  }
  return binary;
}

function structured(record: ProbeRecord | undefined): Record<string, unknown> {
  assert.ok(record, "the host recorded no result for this call");
  const value = record.structuredContent;
  assert.ok(value, "the result carried no structuredContent");
  return value;
}

function contentText(record: ProbeRecord | undefined): string {
  assert.ok(record?.content?.text !== undefined, "the result carried no text content");
  return record.content.text;
}

function linesOf(text: string): string[] {
  return text.split("\n");
}

const seq = (count: number): string => Array.from({ length: count }, (_unused, index) => String(index + 1)).join("\n");

function plan(calls: ProbePlanCall[][]): RecallProbePlan {
  return { steps: calls.map((step) => ({ calls: step })), finalText: "recall probe complete" };
}

type ProbePlanCall = import("./probe-extension.ts").ProbeCall;

describe("recall on the installed host", () => {
  test("a display-truncated result ends with a recall line and the tool returns the exact omitted lines", async (t) => {
    const pi = requireBinary(t);
    if (pi === undefined) return;
    const caseRoots = await roots("large");

    const run = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: caseRoots.workDir,
      scratchDir: join(caseRoots.root, "run"),
      wiring: true,
      config: GATE_ARMS,
      plan: plan([
        [{ tool: "bash", command: MARKED_LARGE_SCRIPT, callId: "large" }],
        [{ tool: "recall", id: LAST_RECALL_ID, offset: 1, limit: 5, callId: "page" }],
      ]),
    });

    assert.equal(run.outcome.exitCode, 0, run.outcome.stderr);
    const bash = bashResult(run);
    const text = contentText(bash);
    const visible = linesOf(text);
    const recallLine = visible.find((line) => line.startsWith("Recall: "));
    assert.ok(recallLine, `no recall line in the visible content:\n${text.slice(-300)}`);
    assert.match(recallLine, /display omitted 500 of 2500 lines/);
    assert.match(recallLine, /recall tool with id "R[a-z0-9]{6}-[0-9]{3,9}"/);
    assert.equal(visible.at(-1), recallLine, "the recall line is the last visible line");

    // The host display kept the last 2000 lines; the first 500 are the omitted ones.
    const shownNumbers = visible.filter((line) => /^\d+$/.test(line)).map(Number);
    assert.equal(shownNumbers.length, 2000);
    assert.equal(Math.min(...shownNumbers), 501);
    assert.equal(visible.includes("1"), false, "line 1 is not visible");

    // The tool call the model made next returned the omitted lines exactly.
    const recall = recallResult(run);
    const payload = structured(recall);
    assert.equal(payload["status"], "found");
    const page = payload["page"] as Record<string, unknown>;
    assert.equal(page["mode"], "lines");
    assert.equal(page["offset"], 1);
    const lines = payload["lines"] as Array<{ number: number; text: string }>;
    assert.deepEqual(lines, [
      { number: 1, text: "1" },
      { number: 2, text: "2" },
      { number: 3, text: "3" },
      { number: 4, text: "4" },
      { number: 5, text: "5" },
    ]);
    assert.match(contentText(recall), /^  1 \| 1$/m);
    assert.match(contentText(recall), /^  5 \| 5$/m);
    assert.match(contentText(recall), /nothing was re-executed/);

    // The command's own bytes are what the recall returned: no re-run, no rewriting.
    const bashStructured = structured(bash);
    const captured = String(bashStructured["output"]);
    assert.equal(captured, `${seq(2500)}\n`);
    assert.equal(bashStructured["truncated"], false);
    assert.equal(bashStructured["exit_code"], 0);
  });

  test("a failing command keeps isError and its exit code, and gains no recall line", async (t) => {
    const pi = requireBinary(t);
    if (pi === undefined) return;
    const caseRoots = await roots("failing");
    const script = "printf 'boom\\n' >&2; exit 7";

    const run = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: caseRoots.workDir,
      scratchDir: join(caseRoots.root, "run"),
      wiring: true,
      config: GATE_ARMS,
      plan: plan([[{ tool: "bash", command: script, callId: "failing" }]]),
    });

    assert.equal(run.outcome.exitCode, 0, run.outcome.stderr);
    const bash = bashResult(run);
    assert.equal(bash?.isError, true);
    const payload = structured(bash);
    assert.equal(payload["exit_code"], 7);
    assert.equal(payload["output"], "boom\n");
    assert.equal(contentText(bash).includes("Recall: "), false);

    const native = await runNative(caseRoots.nativeDir, script);
    assert.equal(native.exitCode, 7);
    assert.equal(native.stdout + native.stderr, "boom\n");
  });

  test("the script runs exactly once, both through the host and through a plain shell", async (t) => {
    const pi = requireBinary(t);
    if (pi === undefined) return;
    const caseRoots = await roots("once");

    const run = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: caseRoots.workDir,
      scratchDir: join(caseRoots.root, "run"),
      wiring: true,
      config: GATE_ARMS,
      plan: plan([
        [{ tool: "bash", command: MARKED_LARGE_SCRIPT, callId: "once" }],
        [{ tool: "recall", id: LAST_RECALL_ID, offset: 1, limit: 3, callId: "read" }],
      ]),
    });
    assert.equal(run.outcome.exitCode, 0, run.outcome.stderr);
    assert.equal(recallIdOf(contentText(bashResult(run))) !== undefined, true);

    assert.deepEqual(await markerLines(join(caseRoots.workDir, ".executions.log")), ["ran"]);

    const native = await runNative(caseRoots.nativeDir, MARKED_LARGE_SCRIPT);
    assert.equal(native.exitCode, 0);
    assert.deepEqual(await markerLines(join(caseRoots.nativeDir, ".executions.log")), ["ran"]);
  });

  test("with every gate arm off the delivered result is byte-identical to the native host run", async (t) => {
    const pi = requireBinary(t);
    if (pi === undefined) return;
    const caseRoots = await roots("disabled");
    const script = "seq 1 50";
    const planOf = plan([[{ tool: "bash", command: script, callId: "native" }]]);

    const nativeRun: HostRun = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: caseRoots.nativeDir,
      scratchDir: join(caseRoots.root, "native-run"),
      wiring: false,
      plan: planOf,
    });
    const wiredRun: HostRun = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: caseRoots.workDir,
      scratchDir: join(caseRoots.root, "wired-run"),
      wiring: true,
      plan: planOf,
    });

    assert.equal(nativeRun.outcome.exitCode, 0, nativeRun.outcome.stderr);
    assert.equal(wiredRun.outcome.exitCode, 0, wiredRun.outcome.stderr);

    const nativeText = contentText(bashResult(nativeRun));
    const wiredText = contentText(bashResult(wiredRun));
    assert.equal(wiredText, nativeText);
    assert.equal(
      createHash("sha256").update(wiredText).digest("hex"),
      createHash("sha256").update(nativeText).digest("hex"),
    );
    assert.equal(wiredText.includes("Recall: "), false);

    const shell = await runNative(caseRoots.nativeDir, script);
    assert.equal(shell.exitCode, 0);
    assert.equal(wiredText, shell.stdout);
  });

  test("a recall id from another session is denied", async (t) => {
    const pi = requireBinary(t);
    if (pi === undefined) return;
    const caseRoots = await roots("cross-session");

    const first = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: caseRoots.workDir,
      scratchDir: join(caseRoots.root, "first"),
      wiring: true,
      config: GATE_ARMS,
      plan: plan([[{ tool: "bash", command: MARKED_LARGE_SCRIPT, callId: "first" }]]),
    });
    assert.equal(first.outcome.exitCode, 0, first.outcome.stderr);
    const id = recallIdOf(contentText(bashResult(first)));
    assert.ok(id, "the first session showed a recall id");

    const second = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: caseRoots.workDir,
      scratchDir: join(caseRoots.root, "second"),
      wiring: true,
      config: GATE_ARMS,
      plan: plan([[{ tool: "recall", id: id as string, callId: "cross" }]]),
    });
    assert.equal(second.outcome.exitCode, 0, second.outcome.stderr);

    const recall = recallResult(second);
    const payload = structured(recall);
    assert.equal(payload["status"], "denied");
    assert.equal(payload["record"], undefined);
    assert.equal(recall?.isError, true);
    assert.match(contentText(recall), /^Denied: /m);
    assert.equal(contentText(recall).includes(" | "), false, "a denied recall returns no captured bytes");
    // The second session ran no command of its own.
    assert.deepEqual(await markerLines(join(caseRoots.workDir, ".executions.log")), ["ran"]);
  });
});
