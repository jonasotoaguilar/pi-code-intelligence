/**
 * Context-engine prompt wiring seams: the project-rules gather receives the
 * user task text from `before_agent_start` (so T4 doc search can query the
 * bounded project index with real task words), and nothing is gathered while
 * the project-context gate is off.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { DEFAULT_CONFIG, type Config } from "../../../contracts/config.ts";
import { PROMPT_SECTION_ID } from "../../../lib/policy/compose.ts";
import { registerPromptHook, type ProjectRulesGatherInput } from "../../../lib/pi/prompts/index.ts";
import { createFakeHost, emit } from "./support.ts";

function promptEvent(prompt: string): Record<string, unknown> {
  return {
    type: "before_agent_start",
    messageType: "user",
    prompt,
    systemPromptOptions: { sections: {}, cwd: "/repo" },
  };
}

describe("context engine wiring: project-rules gather input", () => {
  test("forwards the user task text to the project-rules gather", async () => {
    const host = createFakeHost();
    const config = structuredClone(DEFAULT_CONFIG) as Config;
    config.prompts = { enabled: false, globalGuidelines: true, roleGuidelines: true };
    let captured: ProjectRulesGatherInput | undefined;
    registerPromptHook(host.pi as never, {
      enabled: () => false,
      config: () => config,
      features: () => ({ projectContext: true }),
      activeTools: () => ["read"],
      readAsset: () => ({ status: "loaded", text: "guidance" }),
      projectContext: {
        enabled: () => true,
        gather: async (input: ProjectRulesGatherInput) => {
          captured = input;
          return "Project rules (stable prefix)\n## AGENTS.md\nbe kind";
        },
      },
    });
    const event = promptEvent("rotate refresh tokens before expiry");
    await emit(host, "before_agent_start", event, { model: { provider: "example", id: "m" } });
    assert.equal(captured?.taskText, "rotate refresh tokens before expiry");
    const sections = (event.systemPromptOptions as { sections: Record<string, string> }).sections;
    assert.match(sections[PROMPT_SECTION_ID] ?? "", /AGENTS\.md/);
  });

  test("gate off: gather never runs and the event is untouched", async () => {
    const host = createFakeHost();
    const config = structuredClone(DEFAULT_CONFIG) as Config;
    let gathers = 0;
    registerPromptHook(host.pi as never, {
      enabled: () => false,
      config: () => config,
      features: () => ({}),
      activeTools: () => ["read"],
      projectContext: {
        enabled: () => false,
        gather: async () => {
          gathers += 1;
          return "rules";
        },
      },
    });
    const event = promptEvent("rotate refresh tokens before expiry");
    const before = JSON.stringify(event);
    await emit(host, "before_agent_start", event, { model: { provider: "example", id: "m" } });
    assert.equal(JSON.stringify(event), before);
    assert.equal(gathers, 0);
  });
});
