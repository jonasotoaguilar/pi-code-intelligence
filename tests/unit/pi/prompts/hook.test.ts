import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_CONFIG, type Config } from "../../../../contracts/config.ts";
import { formatPromptDiagnostics, PROMPT_SECTION_ID, type PromptDiagnostics } from "../../../../lib/policy/compose.ts";
import { registerPromptHook, type PromptHookOptions } from "../../../../lib/pi/prompts/index.ts";
import { createFakeHost, emit } from "../support.ts";

interface Harness {
  host: ReturnType<typeof createFakeHost>;
  diagnostics: PromptDiagnostics[];
  ctx: { model: { provider: string; id: string } };
  emitEvent(event: Record<string, unknown>, ctx?: unknown): Promise<unknown>;
}

function configWith(overrides: Partial<Config> = {}): Config {
  const config = structuredClone(DEFAULT_CONFIG) as Config;
  return Object.assign(config, overrides);
}

function promptEvent(sections: Record<string, string> = {}): Record<string, unknown> {
  return {
    type: "before_agent_start",
    messageType: "user",
    prompt: "implement the task",
    systemPromptOptions: {
      selectedTools: ["read", "explore"],
      hiddenTools: [],
      toolSnippets: {},
      toolGuidelines: {},
      promptGuidelines: [],
      appendSystemPrompt: "",
      sections,
      contextFiles: [],
      skills: [],
      cwd: "/repo",
    },
  };
}

function baseOptions(overrides: Partial<PromptHookOptions> = {}): PromptHookOptions {
  const config = configWith({
    prompts: { enabled: true, globalGuidelines: true, roleGuidelines: true },
  });
  return {
    enabled: () => true,
    config: () => config,
    features: () => ({ explore: true, recall: true, prefetch: true, outputShaping: true }),
    activeTools: () => ["read", "grep", "bash", "edit", "write", "explore", "recall"],
    readAsset: (section, name) => ({ status: "loaded", text: `${section} guidance (${name})` }),
    ...overrides,
  };
}

function harness(overrides: Partial<PromptHookOptions> = {}): Harness {
  const host = createFakeHost();
  const diagnostics: PromptDiagnostics[] = [];
  const ctx = { model: { provider: "example", id: "model-default" } };
  registerPromptHook(host.pi as never, {
    ...baseOptions(overrides),
    onDiagnostics: (value) => diagnostics.push(value),
  });
  return {
    host,
    diagnostics,
    ctx,
    emitEvent: (event, handlerCtx = ctx) => emit(host, "before_agent_start", event, handlerCtx),
  };
}

test("disabled prompts read no asset and leave the host event untouched", async () => {
  let reads = 0;
  const { emitEvent } = harness({
    enabled: () => false,
    readAsset: () => {
      reads += 1;
      return { status: "loaded", text: "should never be read" };
    },
  });
  const event = promptEvent();
  const before = JSON.stringify(event);

  assert.equal(await emitEvent(event), undefined);
  assert.equal(JSON.stringify(event), before);
  assert.equal(reads, 0);
});

test("enabled prompts append one namespaced section in fixed order", async () => {
  const { diagnostics, emitEvent } = harness();
  const event = promptEvent();
  await emitEvent(event);

  const options = event.systemPromptOptions as { sections: Record<string, string> };
  assert.equal(
    options.sections[PROMPT_SECTION_ID],
    ["global guidance (global)", "role guidance (default)"].join("\n\n"),
  );
  const last = diagnostics.at(-1);
  assert.equal(last?.changed, true);
  assert.equal(last?.applied, true);
  assert.equal(last?.role.role, "default");
  assert.equal(last?.role.resolved, false);
  assert.equal(last?.modelProfile.profile, "universal");
  assert.equal(last?.modelProfile.resolved, false);
});

test("the universal profile contributes no model section", async () => {
  const reads: string[] = [];
  const { emitEvent } = harness({
    readAsset: (section, name) => {
      reads.push(`${section}:${name}`);
      return { status: "loaded", text: `${section} guidance (${name})` };
    },
  });
  await emitEvent(promptEvent());
  assert.deepEqual(reads, ["global:global", "role:default"]);
});

test("each guideline flag combination gates only its own section", async () => {
  const combinations = [
    { global: true, role: true, expected: ["global guidance", "role guidance"] },
    { global: true, role: false, expected: ["global guidance"] },
    { global: false, role: true, expected: ["role guidance"] },
    { global: false, role: false, expected: [] },
  ];
  for (const combination of combinations) {
    const config = configWith({
      prompts: {
        enabled: true,
        globalGuidelines: combination.global,
        roleGuidelines: combination.role,
      },
    });
    const { emitEvent } = harness({ config: () => config });
    const event = promptEvent();
    await emitEvent(event);
    const options = event.systemPromptOptions as { sections: Record<string, string> };
    const text = options.sections[PROMPT_SECTION_ID] ?? "";
    for (const fragment of combination.expected) {
      assert.equal(text.includes(fragment), true, `${combination.global}/${combination.role}: ${text}`);
    }
    assert.equal(text.includes("model guidance"), false);
    if (combination.expected.length === 0) {
      assert.equal(options.sections[PROMPT_SECTION_ID], undefined);
    }
  }
});

test("both guideline flags off still append a mapped model profile section", async () => {
  const config = configWith({
    prompts: { enabled: true, globalGuidelines: false, roleGuidelines: false },
    modelProfiles: { default: "explicit", routing: {} },
  });
  const { diagnostics, emitEvent } = harness({ config: () => config });
  const event = promptEvent();
  await emitEvent(event);

  const options = event.systemPromptOptions as { sections: Record<string, string> };
  assert.equal(options.sections[PROMPT_SECTION_ID], "model guidance (explicit)");
  assert.equal(diagnostics.at(-1)?.applied, true);
});

test("role routing and model routing select the matching assets", async () => {
  const config = configWith({
    prompts: { enabled: true, globalGuidelines: false, roleGuidelines: true },
    roles: { default: "default", routing: { "gentle-ai-worker": "worker" } },
    modelProfiles: { default: "universal", routing: { "example/model-a": "explicit" } },
  });
  const reads: string[] = [];
  const { diagnostics, emitEvent, ctx } = harness({
    config: () => config,
    agentName: () => "gentle-ai-worker",
    readAsset: (section, name) => {
      reads.push(`${section}:${name}`);
      return { status: "loaded", text: `${section} guidance (${name})` };
    },
  });
  ctx.model.id = "model-a";
  const event = promptEvent();
  await emitEvent(event);

  assert.deepEqual(reads, ["role:worker", "model:explicit"]);
  const options = event.systemPromptOptions as { sections: Record<string, string> };
  assert.equal(
    options.sections[PROMPT_SECTION_ID],
    ["role guidance (worker)", "model guidance (explicit)"].join("\n\n"),
  );
  const last = diagnostics.at(-1);
  assert.equal(last?.role.source, "routing");
  assert.equal(last?.modelProfile.source, "routing");
});

test("composition preserves other sections and is idempotent against altered options", async () => {
  const { diagnostics, emitEvent } = harness();
  const event = promptEvent({ other_extension: "keep this exactly" });
  const options = event.systemPromptOptions as { sections: Record<string, string>; appendSystemPrompt: string };
  options.appendSystemPrompt = "user appendix";

  await emitEvent(event);
  const first = JSON.stringify(options.sections);
  assert.equal(options.sections["other_extension"], "keep this exactly");
  assert.equal(options.appendSystemPrompt, "user appendix");

  await emitEvent(event);
  assert.equal(JSON.stringify(options.sections), first);
  assert.equal(diagnostics.at(-1)?.changed, false);

  const next = promptEvent();
  await emitEvent(next);
  assert.equal(
    (next.systemPromptOptions as { sections: Record<string, string> }).sections[PROMPT_SECTION_ID],
    options.sections[PROMPT_SECTION_ID],
  );
});

test("an opaque forced prompt from another extension is left alone and reported", async () => {
  const { diagnostics, emitEvent } = harness();
  const event = promptEvent({ other: "keep" });
  const options = event.systemPromptOptions as { sections: Record<string, string>; forceSystemPrompt?: string };
  options.forceSystemPrompt = "another extension forced this";

  await emitEvent(event);
  assert.deepEqual(options.sections, { other: "keep" });
  assert.equal(options.forceSystemPrompt, "another extension forced this");
  assert.equal(diagnostics.at(-1)?.skipped, "forced-prompt");
});

test("a missing or unreadable asset omits one section without failing the turn", async () => {
  const config = configWith({
    prompts: { enabled: true, globalGuidelines: true, roleGuidelines: true },
    modelProfiles: { default: "explicit", routing: {} },
  });
  const { diagnostics, emitEvent } = harness({
    config: () => config,
    readAsset: (section) => {
      if (section === "global") {
        return { status: "missing", reason: 'no asset for role "custom"' };
      }
      if (section === "role") {
        throw new Error("unreadable asset");
      }
      return { status: "loaded", text: "model guidance (explicit)" };
    },
  });
  const event = promptEvent();
  await emitEvent(event);

  const options = event.systemPromptOptions as { sections: Record<string, string> };
  assert.equal(options.sections[PROMPT_SECTION_ID], "model guidance (explicit)");
  const reports = diagnostics.at(-1)?.sections ?? [];
  assert.equal(reports[0]?.reason, 'no asset for role "custom"');
  assert.equal(reports[1]?.status, "omitted");
  assert.match(reports[1]?.reason ?? "", /asset read failed: unreadable asset/);
});

test("diagnostics report byte sizes and never include prompt text", async () => {
  const { diagnostics, emitEvent } = harness();
  await emitEvent(promptEvent());
  const last = diagnostics.at(-1);
  assert.ok(last);
  const formatted = formatPromptDiagnostics(last);
  assert.match(formatted, /section: pi_code_intelligence/);
  assert.match(formatted, /model profile: universal \(default\)/);
  assert.doesNotMatch(formatted, /global guidance \(/);
  assert.doesNotMatch(formatted, /role guidance \(/);
});
