import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CODEMODE_GUIDANCE_SECTION_KEY,
  CODEMODE_GUIDANCE_TEXT,
  codemodeGuidanceExtension,
} from "../../../../benchmarks/agents/extensions/codemode-guidance.ts";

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
  const selectedTools = overrides.selectedTools ?? ["read", "search", "codemode"];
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
  for (const handler of fake.handlers.get("before_agent_start") ?? []) last = handler(payload);
  return last;
}

test("codemode absent: emits no section, removes stale own section, keeps others", () => {
  const fake = host();
  codemodeGuidanceExtension(fake.pi as never);
  const payload = event({
    selectedTools: ["read", "search"],
    sections: { [CODEMODE_GUIDANCE_SECTION_KEY]: "stale", other_extension: "keep this exactly" },
  });
  assert.equal(emit(fake, payload), undefined, "never returns a forced systemPrompt");
  assert.equal(payload.systemPromptOptions.sections[CODEMODE_GUIDANCE_SECTION_KEY], undefined);
  assert.equal(payload.systemPromptOptions.sections.other_extension, "keep this exactly");
  assert.equal(payload.systemPrompt, "base system prompt");
  // absent with no stale section: byte-identical event
  const clean = event({ selectedTools: ["read"] });
  const before = JSON.stringify(clean);
  emit(fake, clean);
  assert.equal(JSON.stringify(clean), before);
});

test("codemode present: emits one exact compact byte-stable section", () => {
  const fake = host();
  codemodeGuidanceExtension(fake.pi as never);
  const payload = event({ sections: { other_extension: "keep this exactly" } });
  assert.equal(emit(fake, payload), undefined);
  assert.equal(payload.systemPrompt, "base system prompt", "prompt never replaced");
  assert.equal(payload.systemPromptOptions.sections.other_extension, "keep this exactly");
  assert.equal(payload.systemPromptOptions.sections[CODEMODE_GUIDANCE_SECTION_KEY], CODEMODE_GUIDANCE_TEXT);
  const bytes = Buffer.byteLength(CODEMODE_GUIDANCE_TEXT, "utf8");
  assert.ok(bytes <= 900, `fits 900-byte budget (got ${bytes})`);
  const first = JSON.stringify(payload);
  emit(fake, payload);
  assert.equal(JSON.stringify(payload), first, "second turn byte-identical");
});

test("section covers parallel/filter/chain/direct rules, forces nothing, names no external surface", () => {
  const text = CODEMODE_GUIDANCE_TEXT;
  assert.match(text, /Promise\.allSettled/);
  assert.match(text, /tools\.read/);
  assert.match(text, /tools\.search/);
  assert.match(text, /only (the|needed)/i);
  assert.match(text, /search.*read.*edit/is);
  assert.match(text, /one simple|single direct/i);
  assert.doesNotMatch(text, /must (use|call) codemode|always use codemode/i);
  assert.doesNotMatch(text, /Gentle|gentle-shell|Engram|Maestro|Context7/i);
  assert.doesNotMatch(text, /\btrust\b/i);
});
