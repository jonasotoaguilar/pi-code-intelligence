/**
 * Self-test for the shared real-host harness (`./host-harness.ts`).
 *
 * Four cases, one real host each: a scripted prompt produces a protocol response, a protocol event
 * and one provider request; the abort path kills the child; a wait that times out kills the child
 * instead of leaving it running; and the scratch root the harness ran in is a `mkdtemp` root the
 * caller removes afterwards.
 *
 * Every case is offline and scripted: the probe extension in this directory serves the model.
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  findHost,
  makeScratch,
  runProcess,
  startHost,
  type HostBinary,
  type HostSession,
  type Scratch,
} from "./host-harness.ts";
import {
  OUT_ENV,
  PLAN_ENV,
  PROBE_MODEL,
  PROBE_PROVIDER,
  type HarnessProbeRecord,
} from "./probe-extension.ts";

const PROBE_EXTENSION = fileURLToPath(new URL("./probe-extension.ts", import.meta.url));

const SKIP =
  "the pinned Pi host cannot run (its CLI bundle or `pi --version` failed): host-harness cases skipped";

let host: HostBinary | undefined;
const scratches: Scratch[] = [];

before(() => {
  host = findHost();
});

after(() => {
  for (const scratch of scratches) scratch.dispose();
});

interface OpenOptions {
  readonly signal?: AbortSignal;
  readonly waitTimeoutMs?: number;
  readonly scratch?: Scratch;
}

async function open(options: OpenOptions = {}): Promise<HostSession<HarnessProbeRecord>> {
  if (host === undefined) throw new Error("harness case started without a host");
  const scratch = options.scratch ?? makeScratch("pi-harness-");
  if (options.scratch === undefined) scratches.push(scratch);
  return await startHost<HarnessProbeRecord>({
    host,
    scratch,
    probe: PROBE_EXTENSION,
    plan: { responses: ["HARNESS_ANSWER"] },
    planEnv: PLAN_ENV,
    outEnv: OUT_ENV,
    provider: { provider: PROBE_PROVIDER, model: PROBE_MODEL },
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.waitTimeoutMs === undefined ? {} : { waitTimeoutMs: options.waitTimeoutMs }),
  });
}

describe("shared host harness", () => {
  test("a scripted prompt produces a protocol response, a protocol event and one provider request", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const session = await open();
    try {
      await session.prompt("harness self-test");
    } finally {
      await session.close();
    }

    const response = session.records.find((record) => record.type === "response" && record["command"] === "prompt");
    assert.ok(response !== undefined, "the host answered the scripted prompt command");
    assert.equal(response["success"], true, "the scripted prompt was accepted");
    assert.ok(
      session.records.some((record) => record.type === "agent_settled"),
      "the host emitted the agent_settled event",
    );

    const observations = session.observations();
    assert.ok(
      observations.some((record) => record.event === "session_start"),
      "the probe recorded the host's session_start event",
    );
    const requests = observations.filter((record) => record.event === "model_request");
    assert.equal(requests.length, 1, "the scripted provider served exactly one model request");
    assert.equal(requests[0]?.text, "HARNESS_ANSWER", "the served request is the scripted response");
  });

  test("aborting the run kills the host instead of leaving the child behind", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const controller = new AbortController();
    const session = await open({ signal: controller.signal });
    const state = await session.command({ type: "get_state" });
    assert.equal(state["success"], true, "the host is running before the abort");
    assert.equal(session.exitCode, undefined, "the host has not exited yet");

    controller.abort();
    await session.waitForExit();
    assert.equal(session.exitCode, null, "the aborted child was killed by a signal");
  });

  test("a wait that times out kills the host and reports the diagnostic", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const session = await open();
    await session.command({ type: "get_state" });
    await assert.rejects(
      session.waitFor((record) => record.type === "harness_never_emits_this", "an impossible record", 1_000),
      /timed out after 1000ms waiting for an impossible record/,
    );
    await session.waitForExit();
    assert.equal(session.exitCode, null, "the host of a timed-out wait was killed, not left running");
  });

  test("aborting the shared runner kills the child it started", async () => {
    const controller = new AbortController();
    const started = Date.now();
    const pending = runProcess("/bin/sleep", ["30"], {
      cwd: tmpdir(),
      env: process.env,
      timeoutMs: 60_000,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 200);
    const outcome = await pending;
    assert.equal(outcome.aborted, true, "the run reports that the caller aborted it");
    assert.equal(outcome.timedOut, false, "an abort is not reported as a timeout");
    assert.ok(Date.now() - started < 30_000, "the aborted run did not wait for the child's own end");
  });

  test("the run lives in a fresh mkdtemp root the caller removes afterwards", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const scratch = makeScratch("pi-harness-scratch-");
    scratches.push(scratch);
    assert.ok(scratch.root.startsWith(tmpdir()), "the scratch root is inside the OS temp directory");

    const session = await open({ scratch });
    await session.command({ type: "get_state" });
    await session.close();

    assert.ok(session.workDir.startsWith(scratch.root), "the host ran inside the scratch root");
    assert.ok(session.outPath.startsWith(scratch.root), "the probe wrote its observations in the scratch root");
    assert.equal(existsSync(session.outPath), true, "the observation file exists while the root does");

    scratch.dispose();
    scratches.splice(scratches.indexOf(scratch), 1);
    assert.equal(existsSync(scratch.root), false, "disposing the scratch root removes it");
  });
});
