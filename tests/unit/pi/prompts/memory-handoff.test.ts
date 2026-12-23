import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEFAULT_CONFIG, type Config } from "../../../../contracts/config.ts";
import { PROMPT_SECTION_ID } from "../../../../lib/policy/compose.ts";
import { registerPromptHook, type PromptHookDiagnostics, type PromptHookOptions } from "../../../../lib/pi/prompts/index.ts";
import { createFakeHost, emit } from "../support.ts";

function promptEvent() {
  return {
    type: "before_agent_start",
    messageType: "user",
    prompt: "implement the task",
    systemPromptOptions: { sections: {}, cwd: "/repo" },
  };
}

function setup(options: Partial<PromptHookOptions>, mutate?: (c: Config) => void) {
  const host = createFakeHost();
  const diagnostics: PromptHookDiagnostics[] = [];
  const config = structuredClone(DEFAULT_CONFIG) as Config;
  config.prompts = { enabled: true, globalGuidelines: true, roleGuidelines: false };
  mutate?.(config);
  registerPromptHook(host.pi as never, {
    enabled: () => config.prompts.enabled,
    config: () => config,
    features: () => ({ memoryContext: true, handoffContext: true }),
    activeTools: () => ["read"],
    readAsset: () => ({ status: "loaded", text: "global guidance" }),
    onDiagnostics: (v) => diagnostics.push(v),
    ...options,
  } as PromptHookOptions);
  return { host, diagnostics };
}

const ctx = { model: { provider: "example", id: "m" } };

describe("prompt hook memory + handoff arms (slices 6-7)", () => {
  it("gate off: gathers never run and the prompt is byte-identical guidance", async () => {
    let calls = 0;
    const { host, diagnostics } = setup({
      memory: { enabled: () => false, gather: async () => { calls += 1; return "memory"; } },
      handoff: { enabled: () => false, gather: async () => { calls += 1; return "handoff"; } },
    });
    const event = promptEvent();
    await emit(host, "before_agent_start", event, ctx);
    const text = (event.systemPromptOptions as { sections: Record<string, string> }).sections[PROMPT_SECTION_ID] ?? "";
    assert.equal(text, "global guidance");
    assert.equal(calls, 0);
    assert.equal(diagnostics.at(-1)?.stablePrefix?.ok, true);
  });

  it("gate on: advisory memory and verified handoff append after the stable prefix, in order, stable never reordered", async () => {
    const { host, diagnostics } = setup({
      projectContext: { enabled: () => true, gather: async () => "Project rules (stable prefix)\n## AGENTS.md\nbe kind" },
      memory: { enabled: () => true, gather: async () => "Memory (advisory)\nnote" },
      handoff: { enabled: () => true, gather: async () => "Handoff (verified)\nspan" },
    });
    const event = promptEvent();
    await emit(host, "before_agent_start", event, ctx);
    const text = (event.systemPromptOptions as { sections: Record<string, string> }).sections[PROMPT_SECTION_ID] ?? "";
    const iRules = text.indexOf("AGENTS.md");
    const iGuidance = text.indexOf("global guidance");
    const iMemory = text.indexOf("Memory (advisory)");
    const iHandoff = text.indexOf("Handoff (verified)");
    assert.ok(iRules >= 0 && iRules < iGuidance && iGuidance < iMemory && iMemory < iHandoff, text);
    const d = diagnostics.at(-1);
    assert.equal(d?.memory?.status, "applied");
    assert.equal(d?.handoff?.status, "applied");
    assert.equal(d?.stablePrefix?.ok, true);
    assert.deepEqual(d?.stablePrefix?.order.slice(0, 2), ["project-rules", "global"]);
  });

  it("a second turn delivers the identical section order (no mid-session reorder)", async () => {
    const { host, diagnostics } = setup({
      memory: { enabled: () => true, gather: async () => "Memory (advisory)\nnote" },
    });
    await emit(host, "before_agent_start", promptEvent(), ctx);
    await emit(host, "before_agent_start", promptEvent(), ctx);
    assert.deepEqual(diagnostics.at(-1)?.stablePrefix?.order, diagnostics.at(-2)?.stablePrefix?.order);
  });

  it("failing memory/handoff gathers degrade to diagnostics, guidance untouched", async () => {
    const { host, diagnostics } = setup({
      memory: { enabled: () => true, gather: async () => { throw new Error("boom"); } },
      handoff: { enabled: () => true, gather: async () => undefined },
    });
    const event = promptEvent();
    await emit(host, "before_agent_start", event, ctx);
    const text = (event.systemPromptOptions as { sections: Record<string, string> }).sections[PROMPT_SECTION_ID] ?? "";
    assert.equal(text, "global guidance");
    assert.equal(diagnostics.at(-1)?.memory?.status, "unavailable");
    assert.equal(diagnostics.at(-1)?.handoff?.status, "omitted");
  });
});
