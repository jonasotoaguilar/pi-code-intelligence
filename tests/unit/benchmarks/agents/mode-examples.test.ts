import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MODE_EXAMPLES_SECTION_KEY,
  MODE_EXAMPLES_TEXT,
  modeExamplesExtension,
} from "../../../../benchmarks/agents/extensions/mode-examples.ts";

/**
 * Arm EX (mode-examples): arm U's tool surface plus one conditional worked-example section wired
 * through the host's mutable `systemPromptOptions.sections` in `before_agent_start`. The section is
 * present only while `search` is active, byte-identical on every turn, short and free of unverified
 * "trust" wording, and carries one concrete call/result example per mode.
 */

const EXPECTED_SECTION = `- callers: search({mode:"callers",query:"refreshSession"}) => Caller: src/a.ts:3-5 — f → refreshSession
- impact: search({mode:"impact",query:"refreshSession"}) => Caller: src/a.ts:3-5 — f → refreshSession
- flow: search({mode:"flow",query:"a"}) => Dependency: src/b.ts:8-9 — h → g
- related: search({mode:"related",query:"refreshSession"}) => Primary implementation: src/session.ts:4-8 — refreshSession + Caller/Test lines
- symbol: search({mode:"symbol",query:"refreshSession"}) => Primary implementation: src/session.ts:4-8 — refreshSession
- text: search({mode:"text",pattern:"maxRetries = 5"}) => src/config.ts:12:maxRetries = 5
Rules:
- Call search once for who-calls/impact/flow/context; do not split callers/impact/flow into shell greps.
- Use search mode text only for literal or regex patterns; verify the answer matches the requested output (complete set, sorted paths).`;

interface EventLike {
  type: string;
  systemPrompt: string;
  systemPromptOptions: {
    sections: Record<string, string>;
    selectedTools: string[];
    hiddenTools: string[];
    toolSnippets: Record<string, string>;
    toolGuidelines: Record<string, string[]>;
    promptGuidelines: string[];
    appendSystemPrompt: string;
    cwd: string;
    contextFiles: unknown[];
    skills: unknown[];
  };
}

function event(overrides: { readonly selectedTools?: string[]; readonly sections?: Record<string, string> } = {}): EventLike {
  const selectedTools = overrides.selectedTools ?? ["read", "write", "edit", "bash", "codemode", "search"];
  return {
    type: "before_agent_start",
    systemPrompt: "base system prompt",
    systemPromptOptions: {
      sections: { ...(overrides.sections ?? {}) },
      selectedTools: [...selectedTools],
      hiddenTools: [],
      toolSnippets: {},
      toolGuidelines: {},
      promptGuidelines: [],
      appendSystemPrompt: "",
      cwd: "/repo",
      contextFiles: [],
      skills: [],
    },
  };
}

function host(): {
  readonly pi: { on(name: string, handler: (event: EventLike) => unknown): () => void };
  readonly handlers: Map<string, Array<(event: EventLike) => unknown>>;
} {
  const handlers = new Map<string, Array<(event: EventLike) => unknown>>();
  return {
    handlers,
    pi: {
      on(name: string, handler: (event: EventLike) => unknown): () => void {
        const list = handlers.get(name) ?? [];
        list.push(handler);
        handlers.set(name, list);
        return () => undefined;
      },
    },
  };
}

function emit(fake: ReturnType<typeof host>, payload: EventLike): unknown {
  let last: unknown;
  for (const handler of fake.handlers.get("before_agent_start") ?? []) {
    last = handler(payload);
  }
  return last;
}

test("search inactive: emits no section and leaves the host event unchanged", () => {
  const fake = host();
  modeExamplesExtension(fake.pi as never);

  const payload = event({ selectedTools: ["read", "write", "edit", "bash", "find", "grep", "ls", "codemode"] });
  const before = JSON.stringify(payload);
  const result = emit(fake, payload);
  assert.equal(result, undefined, "never returns a forced systemPrompt");
  assert.equal(JSON.stringify(payload), before, "the inactive event is byte-identical");
  assert.equal(payload.systemPromptOptions.sections[MODE_EXAMPLES_SECTION_KEY], undefined);
  assert.equal(payload.systemPrompt, "base system prompt");
});

test("search inactive: removes a stale section for its own key", () => {
  const fake = host();
  modeExamplesExtension(fake.pi as never);

  const payload = event({
    selectedTools: ["read", "bash"],
    sections: { [MODE_EXAMPLES_SECTION_KEY]: "stale section", other_extension: "keep this exactly" },
  });
  assert.equal(emit(fake, payload), undefined);
  assert.equal(payload.systemPromptOptions.sections[MODE_EXAMPLES_SECTION_KEY], undefined);
  assert.equal(payload.systemPromptOptions.sections.other_extension, "keep this exactly");
});

test("search active: emits one exact compact section, keeps other sections, and never replaces the prompt", () => {
  const fake = host();
  modeExamplesExtension(fake.pi as never);

  const payload = event({ sections: { other_extension: "keep this exactly" } });
  const result = emit(fake, payload);
  assert.equal(result, undefined, "never returns a forced systemPrompt");
  assert.equal(payload.systemPrompt, "base system prompt", "the prompt is never replaced");
  assert.equal(payload.systemPromptOptions.sections.other_extension, "keep this exactly");
  assert.deepEqual(
    Object.keys(payload.systemPromptOptions.sections).sort(),
    [MODE_EXAMPLES_SECTION_KEY, "other_extension"].sort(),
  );
  assert.equal(payload.systemPromptOptions.sections[MODE_EXAMPLES_SECTION_KEY], EXPECTED_SECTION);
  assert.equal(MODE_EXAMPLES_TEXT, EXPECTED_SECTION, "the exported constant is the pinned bytes");
  const bytes = Buffer.byteLength(EXPECTED_SECTION, "utf8");
  assert.ok(bytes <= 900, `the section fits the 900-byte budget (got ${bytes})`);
  assert.equal(/trust/i.test(EXPECTED_SECTION), false, "no unverified trust wording");
});

test("the section carries one call/result example for callers, impact, flow, related, symbol and text", () => {
  const lines = EXPECTED_SECTION.split("\n");
  for (const mode of ["callers", "impact", "flow", "related", "symbol", "text"]) {
    const matches = lines.filter((line) => line.startsWith(`- ${mode}: `));
    assert.equal(matches.length, 1, `exactly one example line for ${mode}`);
    assert.match(
      matches[0] ?? "",
      new RegExp(`^- ${mode}: search\\(\\{mode:"${mode}"[^}]*\\}\\) => .+`),
      `${mode} has an exact call shape and a one-line non-empty result`,
    );
  }
  const rules = lines.filter((line) => line.startsWith("- ") && !line.includes("search({"));
  assert.ok(rules.length === 2, `two negative/verification rules (got ${rules.length})`);
  for (const rule of rules) {
    assert.match(rule, /\bsearch\b/, `every rule names the search tool: ${rule}`);
  }
  assert.match(rules.join("\n"), /do not split/i, "forbids splitting a relational question into shell greps");
  assert.match(rules.join("\n"), /mode text only for literal/i, "limits text mode to literal patterns");
  assert.match(rules.join("\n"), /verify the answer matches the requested output/i, "requires verification");
});

test("the section is stable and idempotent across repeated turns with no mid-session drift", () => {
  const fake = host();
  modeExamplesExtension(fake.pi as never);

  const first = event();
  emit(fake, first);
  const afterFirst = JSON.stringify(first);
  emit(fake, first);
  assert.equal(JSON.stringify(first), afterFirst, "a second call on the same event changes no byte");

  const laterTurns = [event(), event(), event()];
  for (const payload of laterTurns) {
    assert.equal(emit(fake, payload), undefined);
    assert.equal(payload.systemPromptOptions.sections[MODE_EXAMPLES_SECTION_KEY], EXPECTED_SECTION);
    assert.equal(Object.keys(payload.systemPromptOptions.sections).length, 1, "one stable section");
  }
  for (const payload of laterTurns) {
    assert.equal(JSON.stringify(payload), afterFirst, "each turn receives byte-identical state");
  }
});
