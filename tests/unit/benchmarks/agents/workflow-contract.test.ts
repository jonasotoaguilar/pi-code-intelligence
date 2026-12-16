import assert from "node:assert/strict";
import { test } from "node:test";

import {
  WORKFLOW_BASH_GUIDELINE,
  WORKFLOW_EDIT_GUIDELINE,
  WORKFLOW_READ_GUIDELINE,
  workflowContractExtension,
} from "../../../../benchmarks/agents/extensions/workflow-contract.ts";

/**
 * Arm V (workflow contract): `before_agent_start` writes only tool-local `toolGuidelines` for the
 * active relevant tools (`edit`, `bash`, `read`/`search`). No systemPrompt, section, message or
 * schema change; fixed bytes per turn, at most 500 UTF-8 bytes total, appended without duplicating
 * or dropping the host's own guidelines.
 */

const HOST_BASH_GUIDELINE = "Use bash for file operations like ls, rg, find";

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

function event(
  overrides: {
    readonly selectedTools?: string[];
    readonly toolGuidelines?: Record<string, string[]>;
    readonly sections?: Record<string, string>;
  } = {},
): EventLike {
  const selectedTools = overrides.selectedTools ?? ["read", "write", "edit", "bash", "codemode", "search"];
  return {
    type: "before_agent_start",
    systemPrompt: "base system prompt",
    systemPromptOptions: {
      sections: { ...(overrides.sections ?? {}) },
      selectedTools: [...selectedTools],
      hiddenTools: [],
      toolSnippets: { bash: "Execute bash commands", read: "Read files" },
      toolGuidelines: {
        ...(overrides.toolGuidelines ?? { bash: [HOST_BASH_GUIDELINE] }),
      },
      promptGuidelines: ["existing custom rule"],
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

test("exact guidelines are compact and total added text stays within 500 UTF-8 bytes", () => {
  assert.equal(
    WORKFLOW_EDIT_GUIDELINE,
    "Make the minimal exact change; when behaviour changed, run the focused test or command that checks it.",
  );
  assert.equal(
    WORKFLOW_BASH_GUIDELINE,
    "While iterating, run focused tests; run the full suite once at the end.",
  );
  assert.equal(
    WORKFLOW_READ_GUIDELINE,
    "Do not re-read content already covered by a verified snippet or read.",
  );
  const total = Buffer.byteLength(WORKFLOW_EDIT_GUIDELINE, "utf8") +
    Buffer.byteLength(WORKFLOW_BASH_GUIDELINE, "utf8") +
    Buffer.byteLength(WORKFLOW_READ_GUIDELINE, "utf8");
  assert.ok(total <= 500, `all V guidance fits the 500-byte budget (got ${total})`);
});

test("active edit/bash/read tools receive their exact guidelines and host rules are preserved", () => {
  const fake = host();
  workflowContractExtension(fake.pi as never);
  const payload = event({
    toolGuidelines: {
      bash: [HOST_BASH_GUIDELINE],
      edit: ["existing edit rule"],
      read: ["existing read rule"],
    },
  });
  const sectionsBefore = JSON.stringify(payload.systemPromptOptions.sections);
  const promptBefore = payload.systemPrompt;
  const result = emit(fake, payload);
  assert.equal(result, undefined, "never returns a systemPrompt or message");
  assert.equal(payload.systemPrompt, promptBefore, "systemPrompt is never replaced");
  assert.equal(JSON.stringify(payload.systemPromptOptions.sections), sectionsBefore, "no section is added");
  assert.deepEqual(payload.systemPromptOptions.promptGuidelines, ["existing custom rule"]);
  assert.deepEqual(payload.systemPromptOptions.selectedTools, ["read", "write", "edit", "bash", "codemode", "search"]);
  assert.equal(payload.systemPromptOptions.toolSnippets.bash, "Execute bash commands");
  assert.equal(payload.systemPromptOptions.toolSnippets.read, "Read files");

  assert.deepEqual(payload.systemPromptOptions.toolGuidelines.edit, [
    "existing edit rule",
    WORKFLOW_EDIT_GUIDELINE,
  ]);
  assert.deepEqual(payload.systemPromptOptions.toolGuidelines.bash, [
    HOST_BASH_GUIDELINE,
    WORKFLOW_BASH_GUIDELINE,
  ]);
  assert.deepEqual(payload.systemPromptOptions.toolGuidelines.read, [
    "existing read rule",
    WORKFLOW_READ_GUIDELINE,
  ]);
  assert.equal(payload.systemPromptOptions.toolGuidelines.search, undefined, "search stays untouched when read is active");
  assert.equal(
    /never|file operations/i.test(WORKFLOW_BASH_GUIDELINE),
    false,
    "the bash guideline does not contradict the host's file-operations rule",
  );
});

test("only active relevant tools get guidance; no relevant tool leaves the event byte-identical", () => {
  const fake = host();
  workflowContractExtension(fake.pi as never);

  const none = event({ selectedTools: ["write", "codemode"] });
  const before = JSON.stringify(none);
  assert.equal(emit(fake, none), undefined);
  assert.equal(JSON.stringify(none), before, "no relevant active tool leaves the event untouched");

  const editOnly = event({ selectedTools: ["edit"], toolGuidelines: {} });
  assert.equal(emit(fake, editOnly), undefined);
  assert.deepEqual(editOnly.systemPromptOptions.toolGuidelines.edit, [WORKFLOW_EDIT_GUIDELINE]);
  assert.deepEqual(Object.keys(editOnly.systemPromptOptions.toolGuidelines), ["edit"]);

  const bashOnly = event({ selectedTools: ["bash"], toolGuidelines: {} });
  assert.equal(emit(fake, bashOnly), undefined);
  assert.deepEqual(bashOnly.systemPromptOptions.toolGuidelines.bash, [WORKFLOW_BASH_GUIDELINE]);
  assert.deepEqual(Object.keys(bashOnly.systemPromptOptions.toolGuidelines), ["bash"]);
});

test("the no-reread guideline attaches to search when read is absent, and to read when present", () => {
  const fake = host();
  workflowContractExtension(fake.pi as never);

  const searchOnly = event({
    selectedTools: ["read", "write", "edit", "bash", "codemode", "search"].filter((tool) => tool !== "read"),
    toolGuidelines: {},
  });
  assert.equal(emit(fake, searchOnly), undefined);
  assert.deepEqual(searchOnly.systemPromptOptions.toolGuidelines.search, [WORKFLOW_READ_GUIDELINE]);
  assert.equal(searchOnly.systemPromptOptions.toolGuidelines.read, undefined);

  const readOnly = event({ selectedTools: ["read"], toolGuidelines: {} });
  assert.equal(emit(fake, readOnly), undefined);
  assert.deepEqual(readOnly.systemPromptOptions.toolGuidelines.read, [WORKFLOW_READ_GUIDELINE]);
  assert.equal(readOnly.systemPromptOptions.toolGuidelines.search, undefined);
});

test("guidance is idempotent and byte-identical across repeated turns without duplicating host text", () => {
  const fake = host();
  workflowContractExtension(fake.pi as never);

  const first = event();
  emit(fake, first);
  const afterFirst = JSON.stringify(first);
  emit(fake, first);
  assert.equal(JSON.stringify(first), afterFirst, "a second call on the same event changes no byte");
  assert.equal(
    first.systemPromptOptions.toolGuidelines.bash?.filter((line) => line === WORKFLOW_BASH_GUIDELINE).length,
    1,
    "the bash guideline is never duplicated",
  );
  assert.equal(
    first.systemPromptOptions.toolGuidelines.bash?.filter((line) => line === HOST_BASH_GUIDELINE).length,
    1,
    "the host bash guideline is preserved once",
  );

  const second = event();
  emit(fake, second);
  assert.equal(JSON.stringify(second), afterFirst, "a later turn starts from the same bytes");

  const stale = event({
    toolGuidelines: {
      edit: ["old", WORKFLOW_EDIT_GUIDELINE],
      bash: [HOST_BASH_GUIDELINE, WORKFLOW_BASH_GUIDELINE],
      read: [WORKFLOW_READ_GUIDELINE],
    },
  });
  emit(fake, stale);
  assert.deepEqual(stale.systemPromptOptions.toolGuidelines.edit, ["old", WORKFLOW_EDIT_GUIDELINE]);
  assert.deepEqual(stale.systemPromptOptions.toolGuidelines.bash, [HOST_BASH_GUIDELINE, WORKFLOW_BASH_GUIDELINE]);
  assert.deepEqual(stale.systemPromptOptions.toolGuidelines.read, [WORKFLOW_READ_GUIDELINE]);
});
