import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEFAULT_CONFIG, type Config } from "../../../../contracts/config.ts";
import { PROMPT_SECTION_ID } from "../../../../lib/policy/compose.ts";
import { registerPromptHook, type PromptHookOptions } from "../../../../lib/pi/prompts/index.ts";
import { createFakeHost, emit } from "../support.ts";

function promptEvent(): Record<string, unknown> {
  return {
    type: "before_agent_start",
    messageType: "user",
    prompt: "implement the task",
    systemPromptOptions: { sections: {}, cwd: "/repo" },
  };
}

function harness(options: Partial<PromptHookOptions>) {
  const host = createFakeHost();
  const diagnostics: unknown[] = [];
  const config = structuredClone(DEFAULT_CONFIG) as Config;
  config.prompts = { enabled: false, globalGuidelines: true, roleGuidelines: true };
  registerPromptHook(host.pi as never, {
    enabled: () => config.prompts.enabled,
    config: () => config,
    features: () => ({}),
    activeTools: () => ["read"],
    readAsset: () => ({ status: "loaded", text: "guidance" }),
    onDiagnostics: (value) => diagnostics.push(value),
    ...options,
  } as PromptHookOptions);
  return { diagnostics, ctx: { model: { provider: "example", id: "m" } } };
}

describe("prompt hook project-context arm (slice 2)", () => {
  it("gate off (no dep / disabled): gather never runs and the event is untouched byte-for-byte", async () => {
    let gathers = 0;
    const { ctx } = harness({
      projectContext: {
        enabled: () => false,
        gather: async () => { gathers += 1; return "rules"; },
      },
    });
    const hostEmit = async (event: Record<string, unknown>) => {
      // re-register through harness host is internal; use fresh host below instead
      return event;
    };
    void hostEmit;
    void ctx;
    // Drive via a dedicated host:
    const host = createFakeHost();
    const config = structuredClone(DEFAULT_CONFIG) as Config;
    registerPromptHook(host.pi as never, {
      enabled: () => false,
      config: () => config,
      features: () => ({}),
      activeTools: () => ["read"],
      projectContext: { enabled: () => false, gather: async () => { gathers += 1; return "rules"; } },
    } as PromptHookOptions);
    const event = promptEvent();
    const before = JSON.stringify(event);
    await emit(host, "before_agent_start", event, { model: { provider: "example", id: "m" } });
    assert.equal(JSON.stringify(event), before);
    assert.equal(gathers, 0);
  });

  it("gate on with prompts disabled delivers only the stable-prefix rules, in order, without reading guidance assets", async () => {
    const host = createFakeHost();
    const config = structuredClone(DEFAULT_CONFIG) as Config;
    let assetReads = 0;
    registerPromptHook(host.pi as never, {
      enabled: () => false,
      config: () => config,
      features: () => ({ projectContext: true }),
      activeTools: () => ["read"],
      readAsset: () => { assetReads += 1; return { status: "loaded", text: "guidance" }; },
      projectContext: {
        enabled: () => true,
        gather: async () => "Project rules (stable prefix)\n## AGENTS.md\nbe kind",
      },
    } as PromptHookOptions);
    const event = promptEvent();
    await emit(host, "before_agent_start", event, { model: { provider: "example", id: "m" } });
    const sections = (event.systemPromptOptions as { sections: Record<string, string> }).sections;
    assert.match(sections[PROMPT_SECTION_ID] ?? "", /AGENTS\.md/);
    assert.equal(assetReads, 0, "prompts off: no guidance assets are read");
  });

  it("gate on with prompts enabled prepends rules ahead of guidance (stable prefix first)", async () => {
    const host = createFakeHost();
    const config = structuredClone(DEFAULT_CONFIG) as Config;
    config.prompts = { enabled: true, globalGuidelines: true, roleGuidelines: false };
    registerPromptHook(host.pi as never, {
      enabled: () => true,
      config: () => config,
      features: () => ({ projectContext: true }),
      activeTools: () => ["read"],
      readAsset: () => ({ status: "loaded", text: "global guidance" }),
      projectContext: {
        enabled: () => true,
        gather: async () => "Project rules (stable prefix)\n## AGENTS.md\nbe kind",
      },
    } as PromptHookOptions);
    const event = promptEvent();
    await emit(host, "before_agent_start", event, { model: { provider: "example", id: "m" } });
    const text = (event.systemPromptOptions as { sections: Record<string, string> }).sections[PROMPT_SECTION_ID] ?? "";
    assert.ok(text.indexOf("AGENTS.md") < text.indexOf("global guidance"), text);
  });

  it("prompts-off registration never runs the prefetch arm", async () => {
    const host = createFakeHost();
    const config = structuredClone(DEFAULT_CONFIG) as Config;
    let prefetches = 0;
    registerPromptHook(host.pi as never, {
      enabled: () => false,
      config: () => config,
      features: () => ({ projectContext: true, prefetch: true }),
      activeTools: () => ["read"],
      projectContext: { enabled: () => true, gather: async () => "Project rules (stable prefix)\n## AGENTS.md\nbe kind" },
      prefetch: {
        gather: async () => { prefetches += 1; throw new Error("unused"); },
      } as never,
    } as PromptHookOptions);
    const event = promptEvent();
    await emit(host, "before_agent_start", event, { model: { provider: "example", id: "m" } });
    assert.equal(prefetches, 0);
    const text = (event.systemPromptOptions as { sections: Record<string, string> }).sections[PROMPT_SECTION_ID] ?? "";
    assert.match(text, /AGENTS\.md/);
  });

  it("a failing gather leaves guidance untouched (never fails the turn)", async () => {
    const host = createFakeHost();
    const config = structuredClone(DEFAULT_CONFIG) as Config;
    config.prompts = { enabled: true, globalGuidelines: true, roleGuidelines: false };
    registerPromptHook(host.pi as never, {
      enabled: () => true,
      config: () => config,
      features: () => ({ projectContext: true }),
      activeTools: () => ["read"],
      readAsset: () => ({ status: "loaded", text: "global guidance" }),
      projectContext: {
        enabled: () => true,
        gather: async () => { throw new Error("boom"); },
      },
    } as PromptHookOptions);
    const event = promptEvent();
    await emit(host, "before_agent_start", event, { model: { provider: "example", id: "m" } });
    const text = (event.systemPromptOptions as { sections: Record<string, string> }).sections[PROMPT_SECTION_ID] ?? "";
    assert.equal(text, "global guidance");
  });
});
