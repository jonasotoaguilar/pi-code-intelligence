import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_CONFIG, type Config } from "../../../../contracts/config.ts";
import { PROMPT_SECTION_ID } from "../../../../lib/policy/compose.ts";
import {
  CONTEXT_REUSE_PROMPT_CLAUSE,
  registerPromptHook,
  type PromptHookOptions,
} from "../../../../lib/pi/prompts/index.ts";
import { createFakeHost, emit } from "../support.ts";

/**
 * ADR-0016 A: the context-reuse/sufficiency clause is constant, cache-stable text that
 * ships only while `features.contextReuse` is on. Gate off, the composed section is
 * byte-identical to the shipped guidance composition; a failure anywhere in the arm
 * leaves the host event untouched (fail-open).
 */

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
      selectedTools: ["read", "search", "bash"],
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

function harness(overrides: Partial<PromptHookOptions> = {}) {
  const host = createFakeHost();
  const config = configWith({ prompts: { enabled: true, globalGuidelines: true, roleGuidelines: true } });
  registerPromptHook(host.pi as never, {
    enabled: () => true,
    config: () => config,
    features: () => ({ contextReuse: false }),
    activeTools: () => ["read", "search", "bash"],
    readAsset: (section, name) => ({ status: "loaded", text: `${section} guidance (${name})` }),
    ...overrides,
  });
  const ctx = { model: { provider: "example", id: "model-default" } };
  return {
    host,
    emitEvent: (event: Record<string, unknown>) => emit(host, "before_agent_start", event, ctx),
  };
}

function sectionOf(event: Record<string, unknown>): string {
  const options = event.systemPromptOptions as { sections: Record<string, string> };
  return options.sections[PROMPT_SECTION_ID] ?? "";
}

test("gate off: the composed section is byte-identical to the shipped guidance and carries no reuse clause", async () => {
  const { emitEvent } = harness();
  const event = promptEvent();
  await emitEvent(event);
  assert.equal(sectionOf(event), ["global guidance (global)", "role guidance (default)"].join("\n\n"));
  assert.doesNotMatch(sectionOf(event), /answer from evidence already visible/);
});

test("gate on: the constant clause rides in the same stable section, exactly once across turns", async () => {
  const { emitEvent } = harness({ features: () => ({ contextReuse: true }) });
  const first = promptEvent();
  await emitEvent(first);
  assert.ok(sectionOf(first).includes(CONTEXT_REUSE_PROMPT_CLAUSE), "stable clause present verbatim");
  assert.equal(sectionOf(first).split(CONTEXT_REUSE_PROMPT_CLAUSE).length - 1, 1, "no repeated bloat");
  assert.match(sectionOf(first), /answer from evidence already visible in this conversation when it is current and sufficient/);
  assert.match(sectionOf(first), /scoped `search` over shell discovery/);
  assert.match(sectionOf(first), /use `bash` to execute/);

  // A second turn re-composes the identical bytes: the clause is constant, never per-turn text.
  const second = promptEvent();
  await emitEvent(second);
  assert.equal(sectionOf(second), sectionOf(first));
});

test("the clause names selective retrieval, not suppression of necessary calls", () => {
  assert.match(CONTEXT_REUSE_PROMPT_CLAUSE, /only for a specific missing, stale, or unverified fact/);
  assert.match(CONTEXT_REUSE_PROMPT_CLAUSE, /reuse it instead of re-reading or re-searching/);
  assert.doesNotMatch(CONTEXT_REUSE_PROMPT_CLAUSE, /\{[^}]*\}/, "no interpolation holes: the text is constant");
});

test("fail-open: a throwing features reader leaves the host event byte-identical", async () => {
  const { emitEvent } = harness({
    features: () => {
      throw new Error("config unavailable");
    },
  });
  const event = promptEvent();
  const before = JSON.stringify(event);
  assert.equal(await emitEvent(event), undefined);
  assert.equal(JSON.stringify(event), before);
});
