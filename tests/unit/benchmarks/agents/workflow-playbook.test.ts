import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  WORKFLOW_ENV,
  WORKFLOW_SECTION_KEY,
  workflowPlaybookExtension,
} from "../../../../benchmarks/agents/extensions/workflow-playbook.ts";

/**
 * Arm W/UW's workflow playbook: one compact system-prompt section read from a prompt file selected
 * by env. When the env is unset nothing on the host event changes; when selected, the section is
 * byte-identical to the prompt file on every turn and no forced prompt is returned.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const PROMPT_DIR = resolve(ROOT, "benchmarks", "agents", "prompts");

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

function event(sections: Record<string, string> = {}): EventLike {
  return {
    type: "before_agent_start",
    systemPrompt: "base system prompt",
    systemPromptOptions: {
      sections: { ...sections },
      selectedTools: ["read", "bash", "search"],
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
  readonly tools: unknown[];
} {
  const handlers = new Map<string, Array<(event: EventLike) => unknown>>();
  const tools: unknown[] = [];
  return {
    handlers,
    tools,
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

function withWorkflow<T>(value: string | undefined, run: () => T): T {
  const previous = process.env[WORKFLOW_ENV];
  if (value === undefined) {
    delete process.env[WORKFLOW_ENV];
  } else {
    process.env[WORKFLOW_ENV] = value;
  }
  try {
    return run();
  } finally {
    if (previous === undefined) {
      delete process.env[WORKFLOW_ENV];
    } else {
      process.env[WORKFLOW_ENV] = previous;
    }
  }
}

test("unset or unknown selection leaves the system prompt event byte-identical", () => {
  const explore = readFileSync(resolve(PROMPT_DIR, "explore.md"), "utf8");
  const unified = readFileSync(resolve(PROMPT_DIR, "unified.md"), "utf8");
  assert.ok(explore.length > 100);
  assert.ok(unified.length > 100);
  assert.match(explore, /explore/i);
  assert.match(explore, /grep/i);
  assert.match(explore, /bash/i);
  assert.match(unified, /search/i);
  assert.match(unified, /mode/i);
  assert.match(unified, /grep/i);
  assert.match(unified, /bash/i);
  assert.notEqual(explore, unified);

  const fake = host();
  const { pi } = fake;
  workflowPlaybookExtension(pi as never);
  for (const selected of [undefined, "unknown-mode"]) {
    withWorkflow(selected, () => {
      const payload = event({ keep_me: "exactly this" });
      const before = JSON.stringify(payload);
      const result = emit(fake, payload);
      assert.equal(result, undefined, "the playbook never returns a forced prompt");
      assert.equal(JSON.stringify(payload), before, `selection ${String(selected)} changes nothing`);
      assert.equal(payload.systemPromptOptions.sections[WORKFLOW_SECTION_KEY], undefined);
    });
  }
});

test("a selected playbook injects exactly one section equal to its prompt file", () => {
  const fake = host();
  workflowPlaybookExtension(fake.pi as never);

  const expected = readFileSync(resolve(PROMPT_DIR, "explore.md"), "utf8");
  withWorkflow("explore", () => {
    const payload = event({ other_extension: "keep this exactly" });
    const result = emit(fake, payload);
    assert.equal(result, undefined);
    assert.equal(payload.systemPrompt, "base system prompt", "the prompt is never replaced");
    assert.equal(payload.systemPromptOptions.sections["other_extension"], "keep this exactly");
    assert.deepEqual(
      Object.keys(payload.systemPromptOptions.sections).sort(),
      [WORKFLOW_SECTION_KEY, "other_extension"].sort(),
    );
    assert.equal(payload.systemPromptOptions.sections[WORKFLOW_SECTION_KEY], expected);
  });
});

test("both playbooks stay compact with a negative rule, routing rules and a final-answer verification rule", () => {
  const explore = readFileSync(resolve(PROMPT_DIR, "explore.md"), "utf8");
  const unified = readFileSync(resolve(PROMPT_DIR, "unified.md"), "utf8");
  for (const [name, text] of [["explore", explore], ["unified", unified]] as const) {
    const bullets = text.split("\n").filter((line) => line.trimStart().startsWith("- "));
    assert.ok(bullets.length > 0 && bullets.length <= 8, `${name} has 1..8 bullets (got ${bullets.length})`);
    assert.ok(text.length < 1_500, `${name} stays compact (${text.length} bytes)`);
    assert.match(text, /do not re-verify/i, `${name} keeps the trust/no-re-verify rule`);
    assert.match(text, /before answering[^\n]*verify/i, `${name} verifies before answering`);
    assert.match(text, /sorted/i, `${name} checks sorted paths`);
    assert.match(text, /typo/i, `${name} checks typos`);
  }
  assert.match(unified, /search`? for all discovery/i);
  assert.match(unified, /mode:\s*"text"[^\n]*literal/i);
  assert.match(unified, /definitions[^\n]*symbol/i);
  for (const mode of ["callers", "impact", "flow", "related"]) {
    assert.match(unified, new RegExp(mode, "i"), `unified names ${mode}`);
  }
  assert.match(unified, /once/i);
});

test("the injected section is identical on every turn and never accumulates", () => {
  const fake = host();
  workflowPlaybookExtension(fake.pi as never);
  const expected = readFileSync(resolve(PROMPT_DIR, "unified.md"), "utf8");

  withWorkflow("unified", () => {
    const first = event();
    const second = event();
    const third = event();
    for (const payload of [first, second, third]) {
      assert.equal(emit(fake, payload), undefined);
    }
    assert.equal(first.systemPromptOptions.sections[WORKFLOW_SECTION_KEY], expected);
    assert.equal(second.systemPromptOptions.sections[WORKFLOW_SECTION_KEY], expected);
    assert.equal(third.systemPromptOptions.sections[WORKFLOW_SECTION_KEY], expected);
    assert.equal(
      Object.keys(third.systemPromptOptions.sections).length,
      1,
      "one stable section, not one per turn",
    );
  });
});
