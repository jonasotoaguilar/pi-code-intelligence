import assert from "node:assert/strict";
import { test } from "node:test";

import { deepseekControlsExtension } from "../../../../benchmarks/agents/extensions/deepseek-controls.ts";

/**
 * Arm DS (deepseek-controls): arm U's tools and feature flags plus tool-local `systemPromptOptions`
 * metadata set in `before_agent_start`: `search` listed first, bash redirect guidance and the
 * unified search snippet/guidelines. No prompt file, no `systemPrompt` replacement, no custom
 * section, and the same bytes on every turn.
 */

const BASH_GUIDANCE =
  "Use bash for builds, tests, git and running programs; never bash grep/find/ls/cat/sed/awk for discovery — use search.";
const HOST_BASH_GUIDELINE = "You can inspect PI_* environment variables for current model and session details.";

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

function event(overrides: { readonly selectedTools?: string[] } = {}): EventLike {
  const selectedTools = overrides.selectedTools ?? ["read", "write", "edit", "bash", "codemode", "search"];
  const searchSnippet =
    "Search with search: callers, impact, flow and related for relational questions, symbol for definitions, plus text/path in one tool";
  return {
    type: "before_agent_start",
    systemPrompt: "base system prompt",
    systemPromptOptions: {
      sections: { other_extension: "keep this exactly" },
      selectedTools: [...selectedTools],
      hiddenTools: [],
      toolSnippets: {
        bash: "Execute bash commands (ls, grep, find, etc.)",
        read: "Read files",
        search: searchSnippet,
      },
      toolGuidelines: {
        bash: [HOST_BASH_GUIDELINE],
        search: [
          "Use search once with mode callers, impact, flow or related for who-calls, impact, flow and context questions before reading files; omit mode to default to auto.",
          "Use search mode symbol for definitions, mode text only for literal or regex patterns, and mode path for files or directories.",
          "Prefer search over bash grep/find/ls/cat; trust its result and do not re-verify it with bash.",
        ],
      },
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

test("DS lists search first, sets bash and search tool-local guidance, and never changes the system prompt", () => {
  const fake = host();
  deepseekControlsExtension(fake.pi as never);

  const payload = event();
  const sectionsBefore = JSON.stringify(payload.systemPromptOptions.sections);
  const result = emit(fake, payload);
  assert.equal(result, undefined, "no forced systemPrompt or message is returned");
  assert.equal(payload.systemPrompt, "base system prompt", "systemPrompt is never replaced");
  assert.equal(JSON.stringify(payload.systemPromptOptions.sections), sectionsBefore, "no section is added");

  assert.deepEqual(
    payload.systemPromptOptions.selectedTools,
    ["search", "read", "write", "edit", "bash", "codemode"],
    "search is first and the same tool set is kept",
  );

  assert.equal(payload.systemPromptOptions.toolSnippets.bash, BASH_GUIDANCE, "bash snippet is exact");
  assert.equal(payload.systemPromptOptions.toolGuidelines.bash?.[0], BASH_GUIDANCE, "bash guideline is exact");
  assert.ok(
    payload.systemPromptOptions.toolGuidelines.bash?.includes(HOST_BASH_GUIDELINE),
    "existing host bash text is kept",
  );
  assert.equal(payload.systemPromptOptions.toolSnippets.read, "Read files", "unrelated tool metadata is kept");

  const searchSnippet = payload.systemPromptOptions.toolSnippets.search ?? "";
  assert.match(searchSnippet, /search/i, "search snippet names search");
  assert.match(searchSnippet, /callers|impact|flow/i, "search snippet points at its modes");
  assert.match(searchSnippet, /related/i, "search snippet points at related context");
  const searchGuidelines = payload.systemPromptOptions.toolGuidelines.search ?? [];
  assert.ok(searchGuidelines.length > 0, "search has guideline bullets");
  for (const guideline of searchGuidelines) {
    assert.match(guideline, /search/i, `search guideline names search: ${guideline}`);
  }
  assert.ok(searchGuidelines.some((guideline) => /related/i.test(guideline)), "search guideline names related");
});

test("DS ensures search metadata even when the host event carries stale text", () => {
  const fake = host();
  deepseekControlsExtension(fake.pi as never);
  const payload = event();
  payload.systemPromptOptions.toolSnippets.search = "stale";
  payload.systemPromptOptions.toolGuidelines.search = ["stale"];

  emit(fake, payload);
  assert.notEqual(payload.systemPromptOptions.toolSnippets.search, "stale");
  assert.match(payload.systemPromptOptions.toolSnippets.search ?? "", /search/i);
  assert.match(payload.systemPromptOptions.toolSnippets.search ?? "", /related/i);
  assert.equal((payload.systemPromptOptions.toolGuidelines.search ?? []).includes("stale"), false);
  assert.ok((payload.systemPromptOptions.toolGuidelines.search ?? []).length > 0);
});

test("DS is idempotent on repeated calls and produces byte-identical metadata on every turn", () => {
  const fake = host();
  deepseekControlsExtension(fake.pi as never);

  const first = event();
  emit(fake, first);
  const afterFirst = JSON.stringify(first);
  emit(fake, first);
  assert.equal(JSON.stringify(first), afterFirst, "a second call on the same event changes no byte");
  assert.equal(
    first.systemPromptOptions.toolGuidelines.bash?.filter((line) => line === BASH_GUIDANCE).length,
    1,
    "the bash guidance is never duplicated",
  );

  const second = event();
  emit(fake, second);
  assert.equal(JSON.stringify(second), afterFirst, "a later turn starts from the same bytes");
});

test("DS leaves an event without search untouched, so unrelated arms are unaffected", () => {
  const fake = host();
  deepseekControlsExtension(fake.pi as never);
  const payload = event({
    selectedTools: ["read", "write", "edit", "bash", "find", "grep", "ls", "codemode"],
  });
  const before = JSON.stringify(payload);
  const result = emit(fake, payload);
  assert.equal(result, undefined);
  assert.equal(JSON.stringify(payload), before, "arm A's event is byte-identical");
});
