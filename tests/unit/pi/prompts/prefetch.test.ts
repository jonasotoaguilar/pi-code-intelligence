import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_CONFIG, type Config } from "../../../../contracts/config.ts";
import type { PrefetchGatherResult } from "../../../../lib/intelligence/prefetch/index.ts";
import { PROMPT_SECTION_ID } from "../../../../lib/policy/compose.ts";
import {
  registerPromptHook,
  type PromptHookDiagnostics,
  type PromptHookOptions,
} from "../../../../lib/pi/prompts/index.ts";
import type { PrefetchTaskRequest } from "../../../../lib/pi/prompts/prefetch.ts";
import { createFakeHost, emit } from "../support.ts";

/**
 * The prefetch arm as the host sees it: what it appends, what it leaves untouched, when it refuses
 * to gather, and what the first outgoing request actually carries.
 */

const EVIDENCE = [
  "Prefetched evidence for the names this task uses:",
  "  src/session.ts:9-9",
  "  src/middleware.ts:4-4",
].join("\n");

const EVIDENCE_BYTES = Buffer.byteLength(EVIDENCE, "utf8");

const FOUND: PrefetchGatherResult = {
  status: "found",
  items: [
    { relativePath: "src/session.ts", startLine: 9, endLine: 9, group: "reference" },
    { relativePath: "src/middleware.ts", startLine: 4, endLine: 4, group: "reference" },
  ],
  queries: 1,
  bytes: EVIDENCE_BYTES,
  text: EVIDENCE,
};

const NOTHING_NAMED: PrefetchGatherResult = {
  status: "nothing-named",
  items: [],
  queries: 0,
  bytes: 0,
  reason: "the task names no path or symbol",
};

interface HarnessOptions {
  /** `false` registers the hook without the arm, which is the byte-identical baseline. */
  arm?: boolean;
  gather?: (request: PrefetchTaskRequest) => Promise<PrefetchGatherResult>;
  caps?: { deadlineMs?: number; maxItems?: number };
  config?: Config;
  features?: Readonly<Record<string, boolean>>;
  agentName?: string;
}

interface Harness {
  host: ReturnType<typeof createFakeHost>;
  diagnostics: PromptHookDiagnostics[];
  gathers: PrefetchTaskRequest[];
  ctx: Record<string, unknown>;
  event(prompt?: string, overrides?: { messageType?: "user" | "custom" }): Record<string, unknown>;
  emitStart(event: Record<string, unknown>): Promise<unknown>;
  sections(event: Record<string, unknown>): Record<string, string>;
}

/** The reason one outcome skipped, without asserting an injection shape in every test. */
function skipReason(outcome: PromptHookDiagnostics["prefetch"]): string | undefined {
  return outcome?.decision.status === "skipped" ? outcome.decision.reason : undefined;
}

/** The detail one skipped outcome carries, or the empty string. */
function skipDetail(outcome: PromptHookDiagnostics["prefetch"]): string {
  const decision = outcome?.decision;
  return decision?.status === "skipped" ? (decision.detail ?? "") : "";
}

function configWith(overrides: Partial<Config> = {}): Config {
  return Object.assign(structuredClone(DEFAULT_CONFIG) as Config, overrides);
}

function promptEvent(prompt: string, options: { messageType?: "user" | "custom" } = {}): Record<string, unknown> {
  return {
    type: "before_agent_start",
    messageType: options.messageType ?? "user",
    ...(options.messageType === "custom" ? { message: { content: prompt } } : { prompt }),
    systemPromptOptions: {
      selectedTools: ["read", "explore"],
      hiddenTools: [],
      toolSnippets: {},
      toolGuidelines: {},
      promptGuidelines: [],
      appendSystemPrompt: "",
      sections: {},
      contextFiles: [],
      skills: [],
      cwd: "/repo",
    },
  };
}

function harness(options: HarnessOptions = {}): Harness {
  const host = createFakeHost();
  const diagnostics: PromptHookDiagnostics[] = [];
  const gathers: PrefetchTaskRequest[] = [];
  const config =
    options.config ??
    configWith({ prompts: { enabled: true, globalGuidelines: true, roleGuidelines: true } });
  const gather = options.gather ?? (async () => FOUND);
  const hookOptions: PromptHookOptions = {
    enabled: () => true,
    config: () => config,
    features: () => ({
      explore: true,
      recall: true,
      prefetch: true,
      outputShaping: true,
      ...options.features,
    }),
    activeTools: () => ["read", "grep", "bash", "edit", "write", "explore", "recall"],
    readAsset: (section, name) => ({ status: "loaded", text: `${section} guidance (${name})` }),
    ...(options.agentName === undefined ? {} : { agentName: () => options.agentName }),
    ...(options.arm === false
      ? {}
      : {
          prefetch: {
            gather: async (request: PrefetchTaskRequest) => {
              gathers.push(request);
              return await gather(request);
            },
            ...(options.caps === undefined ? {} : { caps: options.caps }),
          },
        }),
    onDiagnostics: (value) => diagnostics.push(value),
  };
  registerPromptHook(host.pi as never, hookOptions);
  const ctx = {
    model: { provider: "example", id: "model-default" },
    cwd: "/repo",
    sessionManager: { getSessionId: () => "session-1", getLeafId: () => "leaf-1" },
  };
  return {
    host,
    diagnostics,
    gathers,
    ctx,
    event: (prompt = "Fix `refreshSession` in src/session.ts") => promptEvent(prompt),
    emitStart: (event) => emit(host, "before_agent_start", event, ctx),
    sections: (event) => (event.systemPromptOptions as { sections: Record<string, string> }).sections,
  };
}

/** The block Pi renders for one named section, in declaration order (ADR-0010 (b)). */
function renderSection(name: string, text: string): string {
  return `<${name}>\n${text}\n</${name}>`;
}

test("with the flag off the prompt is byte-identical and nothing is gathered", async () => {
  const off = harness({
    features: { prefetch: false },
    config: configWith({
      prompts: { enabled: true, globalGuidelines: true, roleGuidelines: true },
      features: { ...DEFAULT_CONFIG.features, prefetch: false },
    }),
  });
  const withoutArm = harness({
    arm: false,
    config: configWith({
      prompts: { enabled: true, globalGuidelines: true, roleGuidelines: true },
      features: { ...DEFAULT_CONFIG.features, prefetch: false },
    }),
  });
  const event = off.event();
  const baseline = withoutArm.event();
  await off.emitStart(event);
  await withoutArm.emitStart(baseline);

  assert.equal(JSON.stringify(event), JSON.stringify(baseline), "the prompt is byte-identical");
  assert.equal(off.gathers.length, 0);
  assert.equal(off.diagnostics.at(-1)?.prefetch?.decision.status, "skipped");
  assert.equal(skipReason(off.diagnostics.at(-1)?.prefetch), "feature-off");
});

test("an empty prefetch leaves the prompt byte-identical to a hook without the arm", async () => {
  const withArm = harness({ gather: async () => NOTHING_NAMED });
  const withoutArm = harness({ arm: false });
  const withEvent = withArm.event();
  const withoutEvent = withoutArm.event();

  await withArm.emitStart(withEvent);
  await withoutArm.emitStart(withoutEvent);

  assert.deepEqual(withArm.sections(withEvent), withoutArm.sections(withoutEvent));
  assert.equal(withArm.gathers.length, 1, "the arm was asked and refused");
  assert.equal(skipReason(withArm.diagnostics.at(-1)?.prefetch), "nothing-named");
  assert.equal(skipDetail(withArm.diagnostics.at(-1)?.prefetch), "the task names no path or symbol");
});

test("the evidence is appended after the guidance sections, which keep their bytes", async () => {
  const arm = harness();
  const event = arm.event();
  (event.systemPromptOptions as { sections: Record<string, string> }).sections["other_extension"] = "keep exactly";

  await arm.emitStart(event);

  const text = arm.sections(event)[PROMPT_SECTION_ID] ?? "";
  assert.equal(
    text,
    ["global guidance (global)", "role guidance (default)", EVIDENCE].join("\n\n"),
    "guidance first, in its own order, then the evidence block",
  );
  assert.equal(arm.sections(event)["other_extension"], "keep exactly");
  assert.equal(arm.diagnostics.at(-1)?.prefetch?.decision.status, "injected");
  assert.equal(arm.diagnostics.at(-1)?.changed, true);
});

test("a later turn of the same task neither gathers nor changes a byte", async () => {
  const arm = harness();
  const first = arm.event("Fix `refreshSession` in src/session.ts");
  await arm.emitStart(first);
  const firstText = arm.sections(first)[PROMPT_SECTION_ID];

  const second = arm.event("Fix `refreshSession` in src/session.ts");
  await arm.emitStart(second);

  assert.equal(arm.gathers.length, 1, "the task gathered exactly once");
  assert.equal(arm.sections(second)[PROMPT_SECTION_ID], firstText);
  assert.equal(arm.diagnostics.at(-1)?.prefetch?.reused, true);
  assert.equal(arm.diagnostics.at(-1)?.prefetch?.gathers, 1);
});

test("a genuinely new task gathers and injects again", async () => {
  const arm = harness();
  await arm.emitStart(arm.event("Fix `refreshSession` in src/session.ts"));
  await arm.emitStart(arm.event("Now add a lease to `acquireWorkspace`"));
  assert.equal(arm.gathers.length, 2);
  assert.equal(arm.diagnostics.at(-1)?.prefetch?.reused, false);
});

test("a run that a custom message started is not a task and gathers nothing", async () => {
  const arm = harness();
  const event = promptEvent("scheduled reminder", { messageType: "custom" });
  await arm.emitStart(event);
  assert.equal(arm.gathers.length, 0);
  assert.equal(skipReason(arm.diagnostics.at(-1)?.prefetch), "not-a-user-task");
});

test("a role that does not focus prefetch is never asked, and gets no section", async () => {
  const arm = harness({
    agentName: "gentle-ai-verify",
    config: configWith({
      prompts: { enabled: true, globalGuidelines: true, roleGuidelines: true },
      roles: { default: "default", routing: { "gentle-ai-verify": "verify" } },
    }),
  });
  const event = arm.event();
  await arm.emitStart(event);

  assert.equal(arm.gathers.length, 0);
  assert.equal(arm.diagnostics.at(-1)?.role.role, "verify");
  assert.match(skipDetail(arm.diagnostics.at(-1)?.prefetch), /role "verify" does not focus prefetch/);
  assert.equal(
    arm.sections(event)[PROMPT_SECTION_ID],
    ["global guidance (global)", "role guidance (verify)"].join("\n\n"),
  );
});

test("the gather is handed the role's own tools, never the host's full set", async () => {
  const arm = harness({
    agentName: "gentle-ai-worker",
    config: configWith({
      prompts: { enabled: true, globalGuidelines: true, roleGuidelines: true },
      roles: { default: "default", routing: { "gentle-ai-worker": "worker" } },
    }),
  });
  await arm.emitStart(arm.event());

  const request = arm.gathers[0];
  assert.ok(request);
  assert.equal(request.role, "worker");
  assert.equal(request.modelProfile, "universal");
  assert.deepEqual(request.tools, ["read", "grep", "edit", "write", "bash", "explore", "recall"]);
  assert.equal(request.cwd, "/repo");
  assert.equal(request.sessionId, "session-1");
  assert.equal(request.branchId, "leaf-1");
  assert.equal(request.signal.aborted, false);
});

test("a gather that throws or fails injects nothing and still composes the guidance", async () => {
  const throws = harness({
    gather: async () => {
      throw new Error("provider exploded");
    },
  });
  const throwEvent = throws.event();
  await throws.emitStart(throwEvent);
  assert.equal(skipReason(throws.diagnostics.at(-1)?.prefetch), "failed");
  assert.match(skipDetail(throws.diagnostics.at(-1)?.prefetch), /provider exploded/);
  assert.equal(
    throws.sections(throwEvent)[PROMPT_SECTION_ID],
    ["global guidance (global)", "role guidance (default)"].join("\n\n"),
  );

  const failed = harness({
    gather: async () => ({ ...NOTHING_NAMED, status: "failed", reason: "ripgrep is unavailable" }),
  });
  const failedEvent = failed.event();
  await failed.emitStart(failedEvent);
  assert.equal(skipReason(failed.diagnostics.at(-1)?.prefetch), "failed");
  assert.match(skipDetail(failed.diagnostics.at(-1)?.prefetch), /ripgrep is unavailable/);
});

test("the arm's wall clock bounds a gather that never answers", async () => {
  const arm = harness({
    caps: { deadlineMs: 20 },
    gather: () => new Promise<PrefetchGatherResult>(() => undefined),
  });
  const event = arm.event();
  await arm.emitStart(event);

  const outcome = arm.diagnostics.at(-1)?.prefetch;
  assert.equal(skipReason(outcome), "failed");
  assert.match(skipDetail(outcome), /did not finish inside 20 ms/);
  assert.equal(
    arm.sections(event)[PROMPT_SECTION_ID],
    ["global guidance (global)", "role guidance (default)"].join("\n\n"),
  );
});

test("the first outgoing request carries the prefetched evidence", async () => {
  const arm = harness();
  // The transport's payload, captured by the fake host exactly as a transport receives it.
  const payloads: Array<{ context: { messages: Array<{ role: string; content: string }> } }> = [];
  arm.host.pi.on("before_provider_request", (requestEvent: never) => {
    const payload = (requestEvent as unknown as { payload: unknown }).payload;
    payloads.push(payload as { context: { messages: Array<{ role: string; content: string }> } });
    return undefined;
  });

  const event = arm.event();
  await arm.emitStart(event);

  // What the host hands the transport for request 1: the rendered section map as the prompt head.
  const sections = arm.sections(event);
  const head = Object.entries(sections)
    .map(([name, text]) => renderSection(name, text))
    .join("\n\n");
  await emit(
    arm.host,
    "before_provider_request",
    {
      type: "before_provider_request",
      payload: { model: "model-default", context: { messages: [{ role: "system", content: head }] } },
    },
    arm.ctx,
  );

  assert.equal(payloads.length, 1, "the first provider request was observed");
  const sent = payloads[0]?.context.messages[0]?.content ?? "";
  assert.equal(sent.includes(renderSection(PROMPT_SECTION_ID, [
    "global guidance (global)",
    "role guidance (default)",
    EVIDENCE,
  ].join("\n\n"))), true, "the request head carries the evidence block");
  assert.equal(sent.includes("src/session.ts:9-9"), true, "the location itself reaches the request");
});

test("an evidence block the composer omits is reported as omitted, never as injected", async () => {
  const oversized = `${EVIDENCE}\n${"x".repeat(3_000)}`;
  const arm = harness({
    gather: async () => ({ ...FOUND, text: oversized, bytes: Buffer.byteLength(oversized, "utf8") }),
  });
  const event = arm.event();
  await arm.emitStart(event);

  assert.equal(skipReason(arm.diagnostics.at(-1)?.prefetch), "over-bound");
  assert.equal(arm.sections(event)[PROMPT_SECTION_ID]?.includes("xxxx"), false);
  const evidence = arm.diagnostics.at(-1)?.sections.find((section) => section.name === "prefetch");
  assert.equal(evidence?.status, "omitted");
  assert.match(evidence?.reason ?? "", /exceeds the 2048-byte section bound/);
});
