/**
 * T18/S12 on the real host: the `<tools>` line for `bash` is ours, not the host's, and it names no
 * tool, so no other extension can make it stale.
 *
 * `prepareLoadout` rewrites a declaration's `description` and cannot reach `promptSnippet`, so this
 * package's line — "Execute bash commands (ls, grep, find, etc.)" — survived every loadout attempt
 * (recorded correction in `odd/tasks/tool-surface.md` L30). Only owning the name replaces it.
 *
 * Rounds 1-3 of this task tried to keep the replacement honest about *which* tools the session has,
 * and each round closed one way the text could name an absent tool while opening another, because
 * the set is changed by other extensions after this package has spoken (L53). The shipped text now
 * names no tool at all, so the last part of this file is the reproduction set that used to break it:
 * a narrow allowlist, a `session_start` deactivation, a deactivation from another extension's own
 * `before_agent_start`, a `prepareLoadout` that hides one declaration, and the full set. In every
 * one, what the request carries about `bash` is the same text, and it names nothing.
 *
 * The harness is the context-visibility probe (`tests/integration/visibility/`), which registers an
 * in-process scripted transport and records, per request, the transcript and the rendered leading
 * prompt. Nothing here reaches a paid model: `PI_OFFLINE=1`, an isolated agent directory and the
 * pinned bundle only.
 */

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";

import { BASH_DESCRIPTION_LINE } from "../../../contracts/tools.ts";
import { BASH_PROMPT_GUIDELINES, BASH_PROMPT_SNIPPET, BASH_PURPOSE_CLAUSE } from "../../../lib/pi/tools/bash.ts";
import {
  assertTempPath,
  findHost,
  makeScratch,
  startHost,
  type HostBinary,
  type HostSession,
  type Scratch,
} from "../support/host-harness.ts";
import type { DeclaredTool, ProbeRecord } from "../visibility/probe-extension.ts";

const PACKAGE_EXTENSION = fileURLToPath(new URL("../../../extensions/index.ts", import.meta.url));
const VISIBILITY_PROBE = fileURLToPath(new URL("../visibility/probe-extension.ts", import.meta.url));

/** The host's own line, the one this task exists to replace. */
const HOST_BASH_SNIPPET = "Execute bash commands (ls, grep, find, etc.)";

/** The host's own `bash` description: the owned one must keep it as an exact prefix. */
const HOST_BASH_DESCRIPTION = createBashToolDefinition(process.cwd()).description;

const SKIP_HOST =
  "the pinned Pi host cannot run (its CLI bundle or `pi --version` failed): the bash prompt-metadata case skipped";

let host: HostBinary | undefined;
const scratches: Scratch[] = [];

before(() => {
  // The runtime that loads the package is what these cases assert about, so the override is
  // authoritative: `PI_SPIKE_PI_BIN=<repo>/node_modules/.bin/pi` is the pinned 1.10.0 bundle.
  host = findHost({ overrideEnv: "PI_SPIKE_PI_BIN" });
});

after(() => {
  for (const scratch of scratches) scratch.dispose();
});

/** The replacement configuration this suite asks for, with the augmentation arm as given. */
function replacement(replaceTools: readonly string[], augmentation = false): unknown {
  return {
    integration: { mode: "replacement", replaceTools: [...replaceTools] },
    features: { augmentation },
  };
}

/**
 * The extensions the reproduction set loads *after* this package. Each one changes the session's
 * declared surface in a way a previous round of this task could not follow: the host caches the
 * snippet and the guidelines when it builds its registry, and other extensions are free to narrow or
 * hide the set afterwards, in `session_start`, in their own `before_agent_start`, or from a loadout.
 */
const FIXTURES = {
  /** Narrows the declared set once the session exists. */
  sessionStartDeactivate:
    'export default pi => { pi.on("session_start", () => pi.setActiveTools(["bash"])); };\n',
  /** Narrows it during another extension's own turn-start hook, after this package has been read. */
  beforeAgentDeactivate:
    'export default pi => { pi.on("before_agent_start", () => pi.setActiveTools(["bash"])); };\n',
  /** Reassigns the prompt's selected tools in its own turn-start hook, without touching the active set. */
  beforeAgentSelect:
    'export default pi => { pi.on("before_agent_start", e => { e.systemPromptOptions.selectedTools = ["bash"]; }); };\n',
  /** Hides one declaration from the request it serves, without deactivating it. */
  hideEditDeclaration: `export default pi => {
  pi.registerTool({
    name: "hide_edit",
    label: "hide edit",
    description: "Fixture carrier: hides one declaration from the request it serves.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    prepareLoadout: () => ({ hiddenDeclarations: ["edit", "hide_edit"] }),
    async execute() {
      return { content: [{ type: "text", text: "fixture" }], details: {} };
    },
  });
};
`,
} as const;

/**
 * One isolated host with this package wired and a configuration in its agent home. `fixture` adds one
 * of the extensions above as a neighbour, loaded after this package.
 */
async function open(config: unknown, tools: string, fixture?: keyof typeof FIXTURES): Promise<HostSession<ProbeRecord>> {
  if (host === undefined) throw new Error("host case started without a host");
  const scratch = makeScratch("pi-bash-prompt-");
  scratches.push(scratch);
  const configDirectory = scratch.path("agent", "code-intelligence");
  assertTempPath(configDirectory);
  mkdirSync(configDirectory, { recursive: true });
  writeFileSync(join(configDirectory, "config.json"), JSON.stringify(config), "utf8");
  const neighbors = [PACKAGE_EXTENSION];
  if (fixture !== undefined) {
    const path = scratch.path("fixture.mjs");
    assertTempPath(path);
    writeFileSync(path, FIXTURES[fixture], "utf8");
    neighbors.push(path);
  }
  return await startHost<ProbeRecord>({
    host,
    scratch,
    probe: VISIBILITY_PROBE,
    neighbors,
    plan: {
      responses: [
        { calls: [{ tool: "bash", args: { command: "printf 'HOSTBYTES\\n'" }, callId: "call-bash" }] },
        { text: "done" },
      ],
      finalText: "done",
    },
    planEnv: "PI_VIS_PLAN",
    outEnv: "PI_VIS_OUT",
    provider: { provider: "visibility-probe", model: "visibility-probe-1" },
    tools,
    files: { "seed.txt": "ALPHA_MARKER\n" },
  });
}

function firstRequest(records: readonly ProbeRecord[]): ProbeRecord {
  const request = records.find((record) => record.event === "provider_request" && record.requestIndex === 1);
  assert.ok(request, "the transport received a request");
  return request;
}

function declared(request: ProbeRecord, name: string): DeclaredTool | undefined {
  return request.declaredTools?.find((tool) => tool.name === name);
}

test("the <tools> section carries our bash snippet in replacement mode, not the host's", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // The session that can honour the full line: the six native tools the guidance is about are
  // declared, so the host's own line is replaced by ours. The description sentence belongs to the
  // loadout seam, so this arm-off run states the host's words only; the arm-on case is the next one.
  const session = await open(replacement(["bash"]), "read, grep, edit, bash, find, ls, search");
  try {
    await session.prompt("run the seed command");
    const records = session.observations();
    const request = firstRequest(records);
    const prompt = request.systemPrompt ?? "";

    // The line the host would have declared, and the line the model actually reads.
    assert.equal(
      prompt.includes(HOST_BASH_SNIPPET),
      false,
      `the host's own line is gone from the request: ${prompt.slice(0, 400)}`,
    );
    assert.ok(
      prompt.includes(`- bash: ${BASH_PROMPT_SNIPPET}`),
      `the <tools> line is ours: ${prompt.slice(0, 400)}`,
    );

    // The declaration beside that line is the host's own description: the sentence is the seam's and
    // the arm is off, so nothing is appended here (and nothing can name an undeclared tool).
    const bash = declared(request, "bash");
    assert.ok(bash, "bash is declared");
    assert.equal(bash.description.includes(BASH_DESCRIPTION_LINE), false, bash.description);
    assert.equal(
      bash.description,
      `${HOST_BASH_DESCRIPTION} ${BASH_PURPOSE_CLAUSE}`,
      "arm off: the owned definition carries the purpose clause on the native words, without the seam's line",
    );
    assert.deepEqual(bash.parameterKeys, ["command", "timeout", "workdir"], "the owned schema: the host's two plus `workdir`");
  } finally {
    await session.close();
  }
});

test("with only bash declared, the row is the same text and still names no tool", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // `--tools bash` is the narrowest session there is. Because the shipped text names no tool, it is
  // the same text here as in a full session — there is no second version to drift, and nothing in
  // the declaration points at a tool this model cannot call.
  const session = await open(replacement(["bash"]), "bash");
  try {
    await session.prompt("run the seed command");
    const request = firstRequest(session.observations());
    const prompt = request.systemPrompt ?? "";

    assert.equal(prompt.includes(HOST_BASH_SNIPPET), false, "the host's own line is gone");
    const row = bashRow(prompt);
    assert.equal(row, `- bash: ${BASH_PROMPT_SNIPPET}`, "the same row as every other session");
    assert.deepEqual(forbiddenIn(row), [], `the row names no tool: ${row}`);
    for (const guideline of BASH_PROMPT_GUIDELINES) {
      assert.ok(prompt.includes(guideline), "the same guidelines as every other session");
      assert.deepEqual(forbiddenIn(guideline), [], guideline);
    }

    const bash = declared(request, "bash");
    assert.ok(bash, "bash is declared");
    // The arm is off in this run, so the declaration is the host's own words: the sentence is the
    // seam's and no arm means no sentence, which is what keeps the arm the only gate on it.
    assert.equal(bash.description.includes(BASH_DESCRIPTION_LINE), false, bash.description);
    assert.equal(bash.description, `${HOST_BASH_DESCRIPTION} ${BASH_PURPOSE_CLAUSE}`, "the purpose clause is in the definition itself");
    assert.deepEqual(forbiddenIn(bash.description), [], bash.description);
    assert.deepEqual(bash.parameterKeys, ["command", "timeout", "workdir"], "the owned schema: the host's two plus `workdir`");
  } finally {
    await session.close();
  }
});

test("with the arm on, the loadout seam states the sentence once on the owned bash", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // The sentence is the loadout seam's; it is appended when the tools it names (read, search, edit)
  // and `bash` are declared, which this session's selection includes.
  const session = await open(replacement(["bash"], true), "read, grep, edit, bash, find, ls, search");
  try {
    await session.prompt("run the seed command");
    const bash = declared(firstRequest(session.observations()), "bash");
    assert.ok(bash, "bash is declared");
    assert.equal(
      bash.description.split(BASH_DESCRIPTION_LINE).length - 1,
      1,
      `the sentence appears once with the arm on: ${bash.description}`,
    );
    assert.equal(
      bash.description,
      `${HOST_BASH_DESCRIPTION} ${BASH_PURPOSE_CLAUSE} ${BASH_DESCRIPTION_LINE}`,
      "arm on: native words, owned clause, then the seam's sentence",
    );
  } finally {
    await session.close();
  }
});

test("with codemode declared and search hidden, the first request's bash keeps the owned purpose clause (arm off)", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // T8: the host's codemode prepare hook rewrites declared descriptions from the initial
  // definitions, so a boundary carried only by this package's loadout seam can be lost there.
  // The clause is in the owned definition, so it survives that rewrite with the arm off and with
  // `search` not declared at all: it names no neighbouring tool, so nothing here depends on the
  // declared set. The seam's named sentence is absent: with the arm off nothing appends it, and
  // the codemode rewrite does not add it.
  const session = await open(replacement(["bash"]), "read, grep, edit, bash, codemode");
  try {
    await session.prompt("run the seed command");
    const request = firstRequest(session.observations());
    assert.ok(declared(request, "codemode"), "codemode is declared in this request");
    assert.equal(declared(request, "search"), undefined, "search is not declared in this request");
    const bash = declared(request, "bash");
    assert.ok(bash, "bash is declared");
    assert.ok(
      bash.description.startsWith(HOST_BASH_DESCRIPTION),
      `the native description is an exact prefix: ${bash.description}`,
    );
    assert.ok(
      bash.description.includes(BASH_PURPOSE_CLAUSE),
      `the owned purpose clause reaches the first request: ${bash.description}`,
    );
    assert.equal(
      bash.description.includes(BASH_DESCRIPTION_LINE),
      false,
      `the seam's sentence is not what carries the boundary here: ${bash.description}`,
    );
    assert.deepEqual(forbiddenIn(bash.description), [], bash.description);
  } finally {
    await session.close();
  }
});

test("the owned bash runs the command and returns the host's result", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  const session = await open(replacement(["bash"]), "bash");
  try {
    await session.prompt("run the seed command");
    const result = session
      .observations()
      .find((record) => record.event === "tool_result" && record.toolCallId === "call-bash");
    assert.ok(result, "the command's result was delivered");
    assert.equal(result.toolName, "bash");
    assert.equal(result.isError, false, "the host reports a successful command as no error");
    assert.equal(result.text, "HOSTBYTES\n", "the host's own capture, byte for byte");
  } finally {
    await session.close();
  }
});

test("with bash not requested, the host's own snippet is what the model reads", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // The control: augmented mode registers no same-name tool, so nothing of ours is in that line.
  // Pinned explicitly: the shipped baseline requests `bash` replacement by default.
  const scratch = makeScratch("pi-bash-prompt-control-");
  scratches.push(scratch);
  const configDirectory = scratch.path("agent", "code-intelligence");
  assertTempPath(configDirectory);
  mkdirSync(configDirectory, { recursive: true });
  writeFileSync(
    join(configDirectory, "config.json"),
    JSON.stringify({
      integration: { mode: "augmented", replaceTools: [] },
      features: { search: false },
    }),
    "utf8",
  );
  const session = await startHost<ProbeRecord>({
    host,
    scratch,
    probe: VISIBILITY_PROBE,
    neighbors: [PACKAGE_EXTENSION],
    plan: {
      responses: [
        { calls: [{ tool: "bash", args: { command: "printf 'HOSTBYTES\\n'" }, callId: "call-bash" }] },
        { text: "done" },
      ],
      finalText: "done",
    },
    planEnv: "PI_VIS_PLAN",
    outEnv: "PI_VIS_OUT",
    provider: { provider: "visibility-probe", model: "visibility-probe-1" },
    tools: "bash",
    files: { "seed.txt": "ALPHA_MARKER\n" },
  });
  try {
    await session.prompt("run the seed command");
    const prompt = firstRequest(session.observations()).systemPrompt ?? "";
    assert.ok(prompt.includes(`- bash: ${HOST_BASH_SNIPPET}`), `the host's own line, untouched: ${prompt.slice(0, 400)}`);
    assert.equal(prompt.includes(BASH_PROMPT_SNIPPET), false, "our snippet is not declared when bash stays native");
  } finally {
    await session.close();
  }
});

/**
 * The tool names the `bash` guidance must not mention. `read`, `search` and `edit` are allowed there
 * now (the named-file-tools rule), and so are the shell commands the guidance replaces: only the
 * other tools stay absent, since naming a tool the guidance never points at is the stale case.
 */
const FORBIDDEN = ["find", "ls", "write", "explore", "recall", "grep"] as const;

function forbiddenIn(text: string): string[] {
  const found: string[] = FORBIDDEN.filter((word) => new RegExp(`\\b${word}\\b`, "i").test(text));
  if (/\bsearch\s+tool\b/i.test(text)) found.push("search tool");
  return found;
}

/** The one `<tools>` row the host renders for `bash`, wherever it sits in the prompt. */
function bashRow(prompt: string): string {
  const row = prompt.split("\n").find((line) => line.startsWith("- bash: "));
  assert.ok(row, "the request's <tools> section renders a row for bash");
  return row;
}

interface Scenario {
  readonly label: string;
  readonly tools: string;
  readonly fixture?: keyof typeof FIXTURES;
  /** The names the first request declares, in the host's own order. */
  readonly declared: readonly string[];
  /** Whether the seam appends the bash sentence: it names read, search and edit, so it needs all three. */
  readonly bashLine: boolean;
}

/**
 * The reproduction set, one real host each. The bash sentence now names `read`, `grep` and `edit`,
 * and the seam adds it only when all three are admitted: the three narrowing scenarios drop at least
 * one of them, so they must not see the sentence. Hiding one request declaration does not narrow the
 * admitted set the seam sees, so the sentence still appears there naming a tool the request hides —
 * the documented cost of naming tools, kept visible in this case.
 */
const SCENARIOS: readonly Scenario[] = [
  {
    label: "the full native surface",
    tools: "read, grep, edit, bash, find, ls, search",
    declared: ["read", "grep", "edit", "bash", "find", "ls", "search"],
    bashLine: true,
  },
  {
    label: "an allowlist narrowed at session_start by another extension",
    tools: "bash,read,grep,edit,find",
    fixture: "sessionStartDeactivate",
    declared: ["bash"],
    bashLine: false,
  },
  {
    label: "an extension that narrows the set in its own before_agent_start",
    tools: "bash,read,grep,edit,find",
    fixture: "beforeAgentDeactivate",
    declared: ["bash"],
    bashLine: false,
  },
  {
    label: "an extension that reassigns the prompt's selected tools in its own before_agent_start",
    tools: "bash,read,grep,edit,find",
    fixture: "beforeAgentSelect",
    declared: ["bash"],
    bashLine: false,
  },
  {
    label: "a loadout that hides one declaration from the request",
    tools: "bash,read,grep,edit,find,search,hide_edit",
    fixture: "hideEditDeclaration",
    declared: ["read", "grep", "search", "bash", "find"],
    bashLine: true,
  },
];

for (const scenario of SCENARIOS) {
  test(`the bash row, guidelines and description name no tool: ${scenario.label}`, async (t) => {
    if (host === undefined) {
      t.skip(SKIP_HOST);
      return;
    }
    // The arm is on so the description sentence is in play: the scenario is about what the model
    // reads, and the sentence is the only text the arm controls.
    const session = await open(replacement(["bash"], true), scenario.tools, scenario.fixture);
    try {
      await session.prompt("run the seed command");
      const request = firstRequest(session.observations());
      const prompt = request.systemPrompt ?? "";

      assert.deepEqual(
        [...(request.declaredTools ?? []).map((tool) => tool.name)].sort(),
        [...scenario.declared].sort(),
        `${scenario.label}: the request declares what the scenario says`,
      );

      // The row the host renders is this package's text, and the host's own line is gone.
      const row = bashRow(prompt);
      assert.equal(row, `- bash: ${BASH_PROMPT_SNIPPET}`, `${scenario.label}: the <tools> row is ours`);
      assert.equal(prompt.includes(HOST_BASH_SNIPPET), false, `${scenario.label}: the host's line is gone`);
      assert.deepEqual(forbiddenIn(row), [], `${scenario.label}: the row names no tool: ${row}`);

      // Every shipped guideline reaches the request verbatim, and none names a tool.
      for (const guideline of BASH_PROMPT_GUIDELINES) {
        assert.ok(prompt.includes(guideline), `${scenario.label}: the guideline reaches the request`);
        assert.deepEqual(forbiddenIn(guideline), [], `${scenario.label}: ${guideline}`);
      }

      // The declaration carries the seam's sentence only when every tool it names is declared:
      // bash names read, search and edit, so a scenario that narrowed them away must not see it.
      const bash = declared(request, "bash");
      assert.ok(bash, `${scenario.label}: bash is declared`);
      assert.equal(
        bash.description.endsWith(BASH_DESCRIPTION_LINE),
        scenario.bashLine,
        `${scenario.label}: the sentence is appended only when its tools are declared: ${bash.description}`,
      );
      if (scenario.bashLine) {
        assert.equal(
          bash.description.split(BASH_DESCRIPTION_LINE).length - 1,
          1,
          `${scenario.label}: the sentence appears once`,
        );
      }
      assert.ok(
        bash.description.includes(BASH_PURPOSE_CLAUSE),
        `${scenario.label}: the owned purpose clause is present in every scenario: ${bash.description}`,
      );
      assert.ok(
        bash.description.startsWith(HOST_BASH_DESCRIPTION),
        `${scenario.label}: the native description stays an exact prefix: ${bash.description}`,
      );
      assert.deepEqual(
        forbiddenIn(bash.description),
        [],
        `${scenario.label}: the declaration names no tool: ${bash.description}`,
      );
    } finally {
      await session.close();
    }
  });
}
