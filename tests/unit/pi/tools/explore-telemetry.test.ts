import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { ExploreResult } from "../../../../contracts/tools.ts";
import { createExploreTool, type ExploreToolDeps } from "../../../../lib/pi/tools/explore.ts";
import { createTelemetryRecorder, type TelemetryRecorder } from "../../../../lib/telemetry/recorder.ts";
import type { BrowseFixture } from "./explore-telemetry-support.ts";
import { browseFixture, toolContext } from "./explore-telemetry-support.ts";
import { createRecordingSink, steppedClock } from "../../telemetry/support.ts";

interface Registered {
  execute: (
    id: string,
    params: { query: string; scope?: string },
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}

function deps(browse: BrowseFixture, telemetry?: () => TelemetryRecorder | undefined): ExploreToolDeps {
  return {
    providers: () => ({ structural: browse.structural, textual: browse.textual }),
    resolveWorkspace: async (cwd: string) => ({
      status: "resolved" as const,
      workspace: { id: "ws-explore-telemetry", root: cwd },
    }),
    allowedTools: () => ["read", "grep", "explore"],
    defaults: () => ({ role: "worker", modelProfile: "universal" }),
    now: () => 0,
    ...(telemetry === undefined ? {} : { telemetry }),
  };
}

function recorderWith(sink = createRecordingSink()): { telemetry: TelemetryRecorder; sink: ReturnType<typeof createRecordingSink> } {
  return {
    telemetry: createTelemetryRecorder({
      sink,
      runId: "run-explore",
      sessionId: "session-explore",
      workspaceRoot: "/work/project",
      now: steppedClock(),
    }),
    sink,
  };
}

describe("explore telemetry", () => {
  test("records one parent call plus provider children under its call id", async () => {
    const { telemetry, sink } = recorderWith();
    const tool = createExploreTool(deps(browseFixture(), () => telemetry)) as unknown as Registered;

    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext());
    assert.equal(typeof outcome["structuredContent"], "object");

    const parent = sink.events.find((event) => event.callId === "call-1");
    assert.ok(parent);
    assert.equal(parent.operation, "explore");
    assert.equal(parent.nested, false);
    assert.equal(parent.outcome, "ok");
    assert.equal(parent.outputBytes, Buffer.byteLength((outcome["content"] as Array<{ text: string }>)[0]?.text ?? "", "utf8"));

    const children = sink.events.filter((event) => event.parentCallId === "call-1");
    assert.equal(children.length >= 2, true, JSON.stringify(sink.events));
    assert.equal(
      children.some((event) => event.operation === "codegraph"),
      true,
      "the structural provider calls are counted",
    );
    assert.equal(
      children.some((event) => event.operation === "ripgrep"),
      true,
      "the textual provider calls are counted",
    );
    assert.equal(sink.events.length, children.length + 1, "no event is counted twice");
  });

  test("tool output is byte-identical with telemetry on and off", async () => {
    const plain = createExploreTool(deps(browseFixture())) as unknown as Registered;
    const { telemetry } = recorderWith();
    const measured = createExploreTool(deps(browseFixture(), () => telemetry)) as unknown as Registered;

    const withoutTelemetry = await plain.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext());
    const withTelemetry = await measured.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext());

    assert.deepEqual(withTelemetry, withoutTelemetry);
  });

  test("a failing sink changes no tool output", async () => {
    const sink = createRecordingSink({ failFrom: 0 });
    const { telemetry } = recorderWith(sink);
    const plain = createExploreTool(deps(browseFixture())) as unknown as Registered;
    const failing = createExploreTool(deps(browseFixture(), () => telemetry)) as unknown as Registered;

    const expected = await plain.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext());
    const observed = await failing.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext());

    assert.deepEqual(observed, expected);
    assert.equal(sink.rejected > 0, true);
  });

  test("the query is not stored unless prompts are opted in", async () => {
    const { telemetry, sink } = recorderWith();
    const tool = createExploreTool(deps(browseFixture(), () => telemetry)) as unknown as Registered;
    await tool.execute("call-1", { query: "refreshSecretSession" }, undefined, undefined, toolContext());

    assert.equal(JSON.stringify(sink.events).includes("refreshSecretSession"), false);
    assert.equal(sink.events.some((event) => event.prompt !== undefined), false);
  });

  test("provider limitations are recorded as bounded reason codes", async () => {
    const { telemetry, sink } = recorderWith();
    const tool = createExploreTool(
      deps(browseFixture({ limits: ["structural-timeout:5000"] }), () => telemetry),
    ) as unknown as Registered;

    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext());
    const structured = outcome["structuredContent"] as ExploreResult;
    const parent = sink.events.find((event) => event.callId === "call-1");
    assert.ok(parent);
    assert.equal(
      structured.coverage.limits.some((limit) => limit.startsWith("structural")),
      true,
      "the pipeline still reports its own limits",
    );
    assert.equal(
      sink.events.some((event) => event.limitations.includes("structural-timeout")),
      true,
      JSON.stringify(sink.events.map((event) => event.limitations)),
    );
  });
});
