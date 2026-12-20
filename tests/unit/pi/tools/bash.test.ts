import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, describe, test } from "node:test";

import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";

import { BASH_DESCRIPTION_LINE } from "../../../../contracts/tools.ts";
import {
  BASH_PROMPT_GUIDELINES,
  BASH_PROMPT_SNIPPET,
  BASH_PURPOSE_CLAUSE,
  BASH_REPLACEMENT_TOOL_NAME,
  createBashReplacementTool,
  normalizeShellPath,
  registerBashReplacementTool,
  type BashShellSettings,
} from "../../../../lib/pi/tools/bash.ts";

/**
 * The `bash` replacement (T18, S12): the host's own definition, with only its prompt metadata
 * changed.
 *
 * The contract is the host's, so every differential case runs this tool and the host's own
 * definition on the same input in the same directory and compares what came back: the text, the
 * error state, `details` keys and values, `structuredContent` keys and values. The host does not
 * compare a replacement's result with the tool it replaced (ADR-0012, decision 4), so this is the
 * only thing that can catch a divergence. The one value that cannot be equal is the temp file the
 * host saves truncated output to; the two files are compared by content instead.
 */

interface Result {
  content?: Array<{ type: string; text?: string }>;
  details?: Record<string, unknown>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

type BashParams = { command: string; timeout?: number; workdir?: string };

type Executor = (
  id: string,
  params: BashParams,
  signal: AbortSignal | undefined,
  onUpdate: unknown,
  ctx: unknown,
) => Promise<Result>;

type Outcome = { readonly status: "returned"; readonly result: Result } | { readonly status: "threw"; readonly message: string };

let root = "";

before(() => {
  root = mkdtempSync(join(tmpdir(), "pi-bash-replacement-"));
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

function toolContext(): unknown {
  return {
    cwd: root,
    sessionManager: { getSessionId: () => "session-bash", getSessionFile: () => undefined },
    thinkingLevel: undefined,
  };
}

function harness(settings: BashShellSettings = {}): ReturnType<typeof createBashReplacementTool> {
  return createBashReplacementTool({ shellSettings: () => settings });
}

interface CapturedHostCall {
  readonly toolCallId: string;
  readonly params: Record<string, unknown>;
  readonly signal: AbortSignal | undefined;
  readonly onUpdate: unknown;
  readonly ctx: unknown;
}

/** A fake host definition that records exactly what the wrapper hands to the host's own execute. */
function spyHarness(captured: CapturedHostCall[]): ReturnType<typeof createBashReplacementTool> {
  const definition = {
    execute: async (
      toolCallId: string,
      params: Record<string, unknown>,
      signal: AbortSignal | undefined,
      onUpdate: unknown,
      ctx: unknown,
    ): Promise<Result> => {
      captured.push({ toolCallId, params, signal, onUpdate, ctx });
      return { content: [{ type: "text", text: "FROM-HOST" }] };
    },
  };
  return createBashReplacementTool({
    shellSettings: () => ({}),
    bashDefinition: () => definition as unknown as ReturnType<typeof createBashToolDefinition>,
  });
}

/** One definition's own `execute`, which is the only thing a differential case calls. */
function executorOf(definition: { execute: unknown }): Executor {
  return definition.execute as Executor;
}

async function outcome(execute: Executor, params: BashParams): Promise<Outcome> {
  try {
    return { status: "returned", result: await execute("call-1", params, undefined, undefined, toolContext()) };
  } catch (error) {
    return { status: "threw", message: error instanceof Error ? error.message : String(error) };
  }
}

function textOf(result: Result): string {
  return (result.content ?? []).map((block) => block.text ?? "").join("\n");
}

function keysOf(value: Record<string, unknown> | undefined): string[] {
  return Object.keys(value ?? {}).sort();
}

/**
 * The temp file a truncated capture was saved to. It is the one value that cannot be equal between
 * two runs — each call writes its own file — so both sides are compared by file content instead.
 */
function tempPathOf(result: Result): string | undefined {
  const structured = result.structuredContent?.["full_output_path"];
  if (typeof structured === "string") return structured;
  const details = result.details?.["fullOutputPath"];
  return typeof details === "string" ? details : undefined;
}

/** One side's text, with its own temp file path normalized so two runs can be compared. */
function normalizedText(result: Result): string {
  const text = textOf(result);
  const temp = tempPathOf(result);
  return temp === undefined ? text : text.split(temp).join("<temp-file>");
}

/**
 * One differential case: same input, same directory, this tool and the host's own definition.
 * Everything the model receives is compared; the only normalization is each run's own temp file
 * path, whose content is compared file-to-file.
 */
async function compare(params: BashParams): Promise<{
  readonly ours: Result;
  readonly theirs: Result;
}> {
  const ours = await outcome(executorOf(harness()), params);
  const theirs = await outcome(executorOf(createBashToolDefinition(root)), params);
  assert.equal(ours.status, theirs.status, `same outcome for ${params.command}`);
  if (ours.status === "threw" || theirs.status === "threw") {
    assert.equal(
      ours.status === "threw" ? ours.message : "",
      theirs.status === "threw" ? theirs.message : "",
      "the same message, byte for byte",
    );
    return { ours: {}, theirs: {} };
  }
  assert.equal(normalizedText(ours.result), normalizedText(theirs.result), "the same text, byte for byte");
  assert.equal(ours.result.isError, theirs.result.isError, "the same error state");
  assert.deepEqual(keysOf(ours.result.details), keysOf(theirs.result.details), "the same details keys");

  const ourDetails = ours.result.details ?? {};
  const theirDetails = theirs.result.details ?? {};
  for (const key of keysOf(ourDetails)) {
    if (key === "fullOutputPath") continue;
    assert.deepEqual(ourDetails[key], theirDetails[key], `the same details.${key}`);
  }

  const ourStructured = ours.result.structuredContent ?? {};
  const theirStructured = theirs.result.structuredContent ?? {};
  assert.deepEqual(keysOf(ourStructured), keysOf(theirStructured), "the same structuredContent keys");
  for (const key of keysOf(ourStructured)) {
    if (key === "full_output_path") continue;
    if (key === "wall_time_seconds") {
      const a = ourStructured[key];
      const b = theirStructured[key];
      assert.equal(typeof a, "number");
      assert.equal(typeof b, "number");
      assert.ok(Math.abs(Number(a) - Number(b)) <= 1, `wall time within one second: ${String(a)} vs ${String(b)}`);
      continue;
    }
    assert.deepEqual(ourStructured[key], theirStructured[key], `the same structuredContent.${key}`);
  }

  // Both runs save their own temp file; the bytes in it are what has to match.
  const ourTemp = tempPathOf(ours.result);
  const theirTemp = tempPathOf(theirs.result);
  assert.equal(ourTemp === undefined, theirTemp === undefined, "both runs saved the full output, or neither did");
  if (ourTemp !== undefined && theirTemp !== undefined) {
    assert.equal(readFileSync(ourTemp, "utf8"), readFileSync(theirTemp, "utf8"), "the same saved bytes");
  }
  return { ours: ours.result, theirs: theirs.result };
}

describe("the declared surface is the host's own definition", () => {
  test("parameters keeps the host's properties and adds one optional workdir; the rest are the host's objects", () => {
    const tool = harness() as unknown as Record<string, unknown>;
    const native = createBashToolDefinition(root) as unknown as Record<string, unknown>;
    assert.equal(tool["name"], BASH_REPLACEMENT_TOOL_NAME);
    const parameters = tool["parameters"] as Record<string, unknown>;
    const nativeParameters = native["parameters"] as Record<string, unknown>;
    assert.equal(parameters["type"], "object", "the root is a plain object");
    assert.deepEqual(parameters["required"], ["command"], "only the host's command stays required");
    const properties = parameters["properties"] as Record<string, unknown>;
    const nativeProperties = nativeParameters["properties"] as Record<string, unknown>;
    assert.deepEqual(Object.keys(properties).sort(), ["command", "timeout", "workdir"], "one property added");
    assert.equal(properties["command"], nativeProperties["command"], "the host's command property by reference");
    assert.equal(properties["timeout"], nativeProperties["timeout"], "the host's timeout property by reference");
    assert.deepEqual(properties["workdir"], {
      type: "string",
      minLength: 1,
      description:
        "Working directory for this command. Defaults to the session working directory; a relative path is resolved against it.",
    });
    assert.equal(tool["outputSchema"], native["outputSchema"], "the host's output schema, by reference");
    assert.deepEqual(tool["constrainedSampling"], native["constrainedSampling"]);
    assert.equal(tool["label"], native["label"]);
    // The renderers are the host's by construction (the definition is spread), and the factory
    // builds fresh closures per call, so identity is not comparable: what is comparable is that
    // this definition declares exactly the host's own fields and neither adds nor drops one.
    assert.deepEqual(Object.keys(tool).sort(), Object.keys(native).sort(), "the host's own field set");
    assert.equal(typeof tool["renderCall"], "function");
    assert.equal(typeof tool["renderResult"], "function");
    // `execute` is the one field that is a wrapper rather than the host's function object: it builds
    // the host definition per call to carry the session's shell settings, and forwards all five
    // arguments unchanged. The docs say exactly this; a probe comparing identity reports `false`.
    assert.notEqual(tool["execute"], native["execute"], "a delegating wrapper, not the host's function object");
  });

  test("the parameter schema root has no composition keywords and no serialized ~ keys", () => {
    const parameters = (harness() as unknown as { parameters: Record<string, unknown> }).parameters;
    for (const keyword of ["oneOf", "anyOf", "allOf", "not", "enum"]) {
      assert.equal(
        Object.hasOwn(parameters, keyword),
        false,
        `root ${keyword} is refused by the providers and fails the whole session`,
      );
    }
    const serialized = JSON.stringify(parameters);
    assert.equal(serialized.includes('"~'), false, `no serialized ~ key reaches the provider: ${serialized}`);
  });

  test("the description keeps the host's words as prefix plus the owned purpose clause, and the prompt metadata is ours", () => {
    const tool = harness() as unknown as { description: string; promptSnippet?: string; promptGuidelines?: string[] };
    const native = createBashToolDefinition(root);
    // T8: the purpose boundary is in the owned definition itself, not only in the loadout seam's
    // transient line, so a later hook that rewrites a description from the initial definition
    // cannot drop it. The host's own words stay an exact prefix; the seam's sentence stays absent here.
    const expectedClause =
      "Use bash for builds, tests, Git, programs; use `read`, `search` and `edit` for files.";
    assert.equal(BASH_PURPOSE_CLAUSE, expectedClause);
    assert.equal(tool.description, `${native.description} ${expectedClause}`);
    assert.ok(tool.description.startsWith(native.description), "the native description is an exact prefix");
    assert.equal(tool.description.includes(BASH_DESCRIPTION_LINE), false, "the seam's line is not baked into the definition");
    assert.deepEqual(namedFileToolsIn(BASH_PURPOSE_CLAUSE).sort(), [...NAMED_FILE_TOOLS].sort(), "the clause names read, search and edit explicitly");
    assert.equal(tool.promptSnippet, BASH_PROMPT_SNIPPET);
    assert.deepEqual(tool.promptGuidelines, [...BASH_PROMPT_GUIDELINES]);
    // The host's own `<tools>` line is what this rests on being replaced.
    assert.equal(native.promptSnippet, "Execute bash commands (ls, grep, find, etc.)");
    assert.notEqual(tool.promptSnippet, native.promptSnippet, "the host's line is the one being replaced");
  });

  test("registration registers one tool under the host's own name", () => {
    const registered: Array<{ name: string }> = [];
    const result = registerBashReplacementTool(
      { registerTool: (definition: { name: string }) => registered.push(definition) },
      { shellSettings: () => ({}) },
    );
    assert.deepEqual(result, { registered: true });
    assert.deepEqual(registered.map((definition) => definition.name), ["bash"]);
  });
});

describe("execution is byte-identical to the host's own definition", () => {
  test("a successful command returns the host's stdout, details and structured content", async () => {
    const { ours } = await compare({ command: "printf 'ALPHA\\nBETA\\n'" });
    assert.equal(textOf(ours), "ALPHA\nBETA\n");
    assert.equal(ours.isError, undefined, "the host sets no error flag on a successful command");
    assert.equal(ours.details, undefined);
    assert.deepEqual(keysOf(ours.structuredContent), [
      "exit_code",
      "output",
      "truncated",
      "wall_time_seconds",
    ]);
    assert.equal(ours.structuredContent?.["exit_code"], 0);
    assert.equal(ours.structuredContent?.["truncated"], false);
    assert.equal(ours.structuredContent?.["output"], "ALPHA\nBETA\n");
  });

  test("a non-zero exit code is the host's error result, byte for byte", async () => {
    const { ours } = await compare({ command: "printf 'OUT\\n'; exit 3" });
    assert.equal(ours.isError, true);
    assert.equal(textOf(ours), "OUT\n\n\nCommand exited with code 3");
    assert.equal(ours.structuredContent?.["exit_code"], 3);
  });

  test("a command writing to stderr is captured exactly as the host captures it", async () => {
    const { ours } = await compare({ command: "printf 'E1\\nE2\\n' >&2" });
    assert.equal(ours.isError, undefined);
    assert.equal(textOf(ours), "E1\nE2\n");
    assert.equal(ours.structuredContent?.["output"], "E1\nE2\n");
  });

  test("output large enough to truncate keeps the host's notice, details and saved file", async () => {
    const { ours, theirs } = await compare({ command: "seq 1 5500" });
    const details = (ours.details ?? {}) as { fullOutputPath?: string; truncation?: { truncated?: boolean } };
    const nativeDetails = (theirs.details ?? {}) as { fullOutputPath?: string };
    assert.equal(details.truncation?.truncated, true);
    assert.equal(typeof details.fullOutputPath, "string");
    assert.equal(typeof nativeDetails.fullOutputPath, "string");
    const ourFile = readFileSync(String(details.fullOutputPath), "utf8");
    const theirFile = readFileSync(String(nativeDetails.fullOutputPath), "utf8");
    assert.equal(ourFile, theirFile, "the full output the host saved is the same file content");
    // The model-facing text is truncated to the last lines; `structuredContent.output` is the whole
    // capture, because only that field carries the host's own 1 MiB limit.
    assert.match(textOf(ours), /\[Showing lines 3501-5500 of 5500\. Full output: /);
    assert.equal(String(ours.structuredContent?.["output"]).split("\n").length, 5501);
    assert.equal(ours.structuredContent?.["truncated"], false);
    assert.equal(ours.structuredContent?.["full_output_path"], undefined);
  });

  test("a timeout is the host's own error message", async () => {
    const ours = await outcome(executorOf(harness()), { command: "sleep 5", timeout: 0.2 });
    const theirs = await outcome(executorOf(createBashToolDefinition(root)), {
      command: "sleep 5",
      timeout: 0.2,
    });
    assert.equal(ours.status, "threw");
    assert.equal(theirs.status, "threw");
    const message = ours.status === "threw" ? ours.message : "";
    assert.equal(message, theirs.status === "threw" ? theirs.message : "");
    assert.equal(message, "Command timed out after 0.2 seconds");
  });
});

describe("the host's own shell settings reach the command", () => {
  test("a command prefix the host would apply is applied here too", async () => {
    const ours = await outcome(executorOf(harness({ commandPrefix: "printf 'PREFIXED\\n'" })), {
      command: "printf 'BODY\\n'",
    });
    const theirs = await outcome(
      executorOf(createBashToolDefinition(root, { commandPrefix: "printf 'PREFIXED\\n'" })),
      { command: "printf 'BODY\\n'" },
    );
    assert.equal(ours.status, "returned");
    assert.equal(theirs.status, "returned");
    const oursText = ours.status === "returned" ? textOf(ours.result) : "";
    const theirsText = theirs.status === "returned" ? textOf(theirs.result) : "";
    assert.equal(oursText, theirsText, "the prefix runs exactly where the host would run it");
    assert.equal(oursText, "PREFIXED\nBODY\n", "the proof that the setting was not dropped");
  });
});

/* -------------------------------------------------------------------------- */
/* workdir chooses the directory without a leading cd in the command           */
/* -------------------------------------------------------------------------- */

describe("workdir runs the command in the chosen directory", () => {
  test("the real host executes with that cwd", async () => {
    const child = join(root, "workdir-child");
    mkdirSync(child, { recursive: true });
    const ours = await outcome(executorOf(harness()), { command: "pwd -P", workdir: child });
    assert.equal(ours.status, "returned", ours.status === "threw" ? ours.message : "");
    assert.equal(ours.status === "returned" ? textOf(ours.result).trim() : "", realpathSync(child));
  });

  test("a relative workdir resolves against ctx.cwd", async () => {
    const captured: CapturedHostCall[] = [];
    const ours = await outcome(executorOf(spyHarness(captured)), {
      command: "printf 'OK\\n'",
      workdir: "nested/child",
    });
    assert.equal(ours.status, "returned", ours.status === "threw" ? ours.message : "");
    assert.equal(captured.length, 1, "the host's own execute was called once");
    const ctx = captured[0]?.ctx as { cwd?: string };
    assert.equal(ctx.cwd, join(root, "nested/child"));
  });

  test("a relative workdir resolves against process.cwd() when ctx has no cwd", async () => {
    const captured: CapturedHostCall[] = [];
    const execute = executorOf(spyHarness(captured));
    const ctxWithoutCwd = toolContext() as Record<string, unknown>;
    delete ctxWithoutCwd["cwd"];
    const result = await execute(
      "call-1",
      { command: "printf 'OK\\n'", workdir: "nested" },
      undefined,
      undefined,
      ctxWithoutCwd,
    );
    assert.deepEqual(result, { content: [{ type: "text", text: "FROM-HOST" }] });
    assert.equal(captured.length, 1);
    const ctx = captured[0]?.ctx as { cwd?: string };
    assert.equal(ctx.cwd, resolve(process.cwd(), "nested"));
  });

  test("an absolute workdir passes through as given", async () => {
    const captured: CapturedHostCall[] = [];
    const absolute = `${root}/one/../two`;
    await outcome(executorOf(spyHarness(captured)), {
      command: "printf 'OK\\n'",
      workdir: absolute,
    });
    assert.equal(captured.length, 1);
    const ctx = captured[0]?.ctx as { cwd?: string };
    assert.equal(ctx.cwd, absolute);
  });

  test("workdir is stripped from the params the host receives", async () => {
    const captured: CapturedHostCall[] = [];
    await outcome(executorOf(spyHarness(captured)), {
      command: "printf 'OK\\n'",
      timeout: 5,
      workdir: "nested",
    });
    assert.equal(captured.length, 1);
    assert.deepEqual(captured[0]?.params, { command: "printf 'OK\\n'", timeout: 5 });
    assert.equal(Object.hasOwn(captured[0]?.params ?? {}, "workdir"), false);
  });

  test("missing workdir passes today's exact params and ctx through", async () => {
    const captured: CapturedHostCall[] = [];
    const execute = executorOf(spyHarness(captured));
    const params: BashParams = { command: "printf 'OK\\n'" };
    const ctx = toolContext();
    const result = await execute("call-1", params, undefined, undefined, ctx);
    assert.equal(captured.length, 1);
    assert.equal(captured[0]?.params, params, "the same params object, by reference");
    assert.equal(captured[0]?.ctx, ctx, "the same ctx object, by reference");
    assert.deepEqual(result, { content: [{ type: "text", text: "FROM-HOST" }] });
  });
});

/* -------------------------------------------------------------------------- */
/* the shell path is normalized the way the host normalizes it (defect 1)       */
/* -------------------------------------------------------------------------- */

/**
 * The host never hands `createBashToolDefinition` the raw `shellPath`: `SettingsManager.getShellPath()`
 * returns `shellPath ? normalizePath(shellPath) : shellPath` first (`settings-manager.js:784-786`), and
 * only that normalized value reaches the definition the host builds (`agent-session.js:3126-3135`).
 * The normalized value is not on the extension surface — `pi.getSettings()` returns the raw merged
 * settings — so this package replicates the host's own normalization and proves it here.
 */
describe("the shell path reaches the command the way the host's own normalization leaves it", () => {
  test("the normalization is the host's own: tilde expansion, file URL, and nothing else", () => {
    const absolute = join(root, "custom-bash");
    assert.equal(normalizeShellPath("~/custom-bash"), join(homedir(), "custom-bash"), "~/ expands to the home directory");
    assert.equal(normalizeShellPath("~"), homedir(), "a bare ~ is the home directory");
    assert.equal(normalizeShellPath(absolute), absolute, "an absolute path is passed through unchanged");
    assert.equal(
      normalizeShellPath("relative/custom-bash"),
      "relative/custom-bash",
      "the host resolves nothing here, so neither does this",
    );
    assert.equal(
      normalizeShellPath(pathToFileURL(absolute).href),
      absolute,
      "a file URL becomes the path it names, as the host's normalizePath does",
    );
    assert.equal(normalizeShellPath(undefined), undefined, "an unset shellPath stays unset");
    assert.equal(normalizeShellPath(""), "", "an empty shellPath is falsy too, and stays as it is");
  });

  test("a shell path given as an absolute path runs that shell", async () => {
    const script = join(root, "custom-bash");
    writeFileSync(script, "#!/bin/sh\nprintf 'SHELL\\n'\nexec /bin/bash \"$@\"\n", { mode: 0o755 });
    const ours = await outcome(executorOf(harness({ shellPath: script })), { command: "printf 'BODY\\n'" });
    const theirs = await outcome(executorOf(createBashToolDefinition(root, { shellPath: script })), {
      command: "printf 'BODY\\n'",
    });
    assert.equal(ours.status, "returned", ours.status === "threw" ? ours.message : "");
    assert.equal(theirs.status, "returned");
    assert.equal(ours.status === "returned" ? textOf(ours.result) : "", "SHELL\nBODY\n");
    assert.equal(ours.status === "returned" ? textOf(ours.result) : "", theirs.status === "returned" ? textOf(theirs.result) : "");
  });

  test("a shell path written with a tilde runs the shell the host would run", async () => {
    // `~` is expanded against HOME, so the script is written where that expansion points.
    const home = root;
    const script = join(home, "custom-bash");
    writeFileSync(script, "#!/bin/sh\nprintf 'SHELL\\n'\nexec /bin/bash \"$@\"\n", { mode: 0o755 });
    const previousHome = process.env["HOME"];
    process.env["HOME"] = home;
    try {
      const ours = await outcome(executorOf(harness({ shellPath: "~/custom-bash" })), { command: "printf 'BODY\\n'" });
      assert.equal(ours.status, "returned", ours.status === "threw" ? ours.message : "");
      const text = ours.status === "returned" ? textOf(ours.result) : "";
      assert.equal(text, "SHELL\nBODY\n", "the configured shell ran, so the tilde was expanded before it was checked");
      assert.equal(ours.status === "returned" ? ours.result.isError : undefined, undefined);
    } finally {
      if (previousHome === undefined) {
        delete process.env["HOME"];
      } else {
        process.env["HOME"] = previousHome;
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/* the shipped guidance names the file tools to use instead of shell commands */
/* -------------------------------------------------------------------------- */

/**
 * Reverses L53 (`odd/tasks/tool-surface.md`) for measurement: the guidance names `read`, `grep`
 * and `edit` explicitly so the model is told which tools replace `cat`, `sed`, `rg` and python
 * one-liners. The rule is mechanical: those three names may appear in the guidelines, and no other
 * tool name may appear as a whole word, in any letter case, in anything the model reads from this
 * package about `bash`. Plain English verbs are allowed, and so are the shell commands the guidance
 * replaces.
 */
const FORBIDDEN_GUIDANCE_WORDS = ["find", "ls", "write", "explore", "recall", "grep"] as const;

const NAMED_FILE_TOOLS = ["read", "search", "edit"] as const;

function namedFileToolsIn(text: string): string[] {
  return NAMED_FILE_TOOLS.filter((word) => new RegExp(`\\b${word}\\b`, "i").test(text));
}

/** The words that may not appear, plus the two-word phrase that means the same thing. */
function forbiddenIn(text: string): string[] {
  const found: string[] = [];
  for (const word of FORBIDDEN_GUIDANCE_WORDS) {
    if (new RegExp(`\\b${word}\\b`, "i").test(text)) found.push(word);
  }
  if (/\bsearch\s+tool\b/i.test(text)) found.push("search tool");
  return found;
}

describe("the shipped bash guidance names read, search and edit and no other tool", () => {
  const shippedTexts = (): Array<[string, string]> => [
    ["the snippet", BASH_PROMPT_SNIPPET],
    ...[...BASH_PROMPT_GUIDELINES].map(
      (guideline, index) => [`guideline ${String(index + 1)}`, guideline] as [string, string],
    ),
    ["the description sentence", BASH_DESCRIPTION_LINE],
    ["the owned purpose clause", BASH_PURPOSE_CLAUSE],
  ];

  test("no shipped text names a tool outside read, search and edit", () => {
    for (const [label, text] of shippedTexts()) {
      assert.deepEqual(forbiddenIn(text), [], `${label} names no other tool: ${text}`);
    }
  });

  test("the guidelines name read, search and edit exactly, and the snippet names only bash", () => {
    const guidelines = [...BASH_PROMPT_GUIDELINES].join("\n");
    assert.deepEqual(
      namedFileToolsIn(guidelines).sort(),
      [...NAMED_FILE_TOOLS].sort(),
      "the guidance names the three file tools and no fourth tool",
    );
    assert.deepEqual(namedFileToolsIn(BASH_PROMPT_SNIPPET), [], "the snippet names only bash");
    assert.deepEqual(namedFileToolsIn(BASH_DESCRIPTION_LINE).sort(), [...NAMED_FILE_TOOLS].sort(), "the seam's description line names the same three tools");
  });

  test("the snippet still says what bash is for", () => {
    assert.match(BASH_PROMPT_SNIPPET, /\bbash\b/, "the snippet names the tool it belongs to");
    assert.ok(Buffer.byteLength(BASH_PROMPT_SNIPPET, "utf8") < 80, "one short line");
  });

  test("every bullet names bash and the shell commands it replaces are named as commands", () => {
    for (const guideline of BASH_PROMPT_GUIDELINES) {
      assert.match(guideline, /\bbash\b/, `the bullet names the tool it belongs to: ${guideline}`);
    }
    assert.ok(BASH_PROMPT_GUIDELINES.length <= 3, "at most three short bullets");
    assert.ok(
      BASH_PROMPT_GUIDELINES.includes(
        'Each bash call is a fresh shell: never use `cd`; pass `workdir` — `bash({command:"npm test",workdir:"app"})`.',
      ),
      "the workdir guideline carries a concrete call form",
    );
    assert.ok(
      Buffer.byteLength(BASH_PROMPT_GUIDELINES.join("\n"), "utf8") <= 512,
      "guidelines stay inside the 512-byte budget",
    );
    const all = BASH_PROMPT_GUIDELINES.join("\n");
    for (const command of ["cat", "sed", "rg", "python"]) {
      assert.match(all, new RegExp(`\\b${command}\\b`), `the anti-pattern command ${command} is named`);
    }
    // The host's own rule is restated, not dropped.
    assert.ok(
      BASH_PROMPT_GUIDELINES.some((guideline) => guideline.includes("PI_*")),
      "the host's own PI_* guideline survives",
    );
  });
});
