import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import type { Evidence } from "../../../../contracts/evidence.ts";
import type { StructuralProvider } from "../../../../contracts/ports.ts";
import {
  BASH_ANNOTATION_MAX_BYTES,
  BASH_ANNOTATION_MAX_LINES,
  BASH_ANNOTATION_DEADLINE_MS,
} from "../../../../contracts/tools.ts";
import {
  AUGMENTATION_ANNOTATION_CLOSE,
  AUGMENTATION_ANNOTATION_OPEN,
  MAX_ANNOTATION_LINE_CHARS,
} from "../../../../lib/intelligence/augmentation/index.ts";
import {
  boundedAnnotationBlock,
  literalCaptureOf,
  registerBashResultHook,
} from "../../../../lib/pi/hooks/bash-result.ts";
import type { ExplorePlan } from "../../../../lib/pi/tools/explore.ts";
import { classifyScript, type ScriptClassification } from "../../../../lib/shell/classification.ts";
import {
  createFixture,
  evidenceResult,
  fakeStructural,
  refTo,
  type Fixture,
} from "../../intelligence/support.ts";
import { createFakeHost, emit } from "../support.ts";

/**
 * T10: a literal search or read run through `bash` gains one bounded, delimited annotation that
 * names the tool which does that job with structure (S2, S10), and the host's own bytes stay an
 * exact prefix (A-02). Everything else — a pipeline, a list, a redirection, a background job, an
 * unknown command, an unreadable graph — keeps the host's result untouched or states only the
 * alternative, never a guessed range (S9).
 *
 * The graph half is asserted through the published text and the provider double's own record: the
 * one query a `bash` call may make is bounded, and it never creates an index.
 */

const WORKSPACE_ID = "ws-bash-annotation";
const SESSION_PATH = "src/session.ts";
const DEFINITION_START = 10;
const DEFINITION_END = 12;

let fixture: Fixture;
let sessionHash: string;

before(async () => {
  fixture = await createFixture();
  sessionHash = await fixture.hash(SESSION_PATH);
});

after(async () => {
  await fixture.cleanup();
});

/** The one definition the graph answers, verified against the fixture's real bytes. */
function definitionEvidence(): Evidence {
  return {
    id: "cg:symbol:refreshSession",
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: sessionHash },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(WORKSPACE_ID, sessionHash, SESSION_PATH, DEFINITION_START, DEFINITION_END, "refreshSession")],
    name: "refreshSession",
    symbolKind: "function",
    signature: "function refreshSession(state: SessionState): SessionState",
  };
}

type GraphAnswer = "answered" | "missing" | "absent";

interface Run {
  /** The model-facing text the hook delivered, or the host's own text when it delivered none. */
  readonly text: string;
  readonly result: Record<string, unknown> | undefined;
  /** How many times the augmentation arm asked for a classification. */
  readonly parses: number;
  readonly opens: number;
  readonly synchronizes: number;
  readonly searches: number;
}

interface Options {
  readonly command: string;
  readonly capture: string;
  readonly graph?: GraphAnswer;
  readonly augmentation?: boolean;
}

function planWith(structural: StructuralProvider | undefined): ExplorePlan {
  return {
    status: "authorized",
    tools: ["read", "grep", "find", "ls", "explore"],
    providers: {
      ...(structural === undefined ? {} : { structural }),
      lazyIndex: false,
    },
    defaults: { role: "default", modelProfile: "universal" },
  };
}

async function run(options: Options): Promise<Run> {
  const host = createFakeHost();
  let parses = 0;
  let synchronizes = 0;
  const structural =
    options.graph === "absent" || options.graph === undefined
      ? undefined
      : options.graph === "answered"
        ? fakeStructural({ search: () => evidenceResult([definitionEvidence()]) })
        : fakeStructural({ open: { status: "missing", detail: "no index for this workspace" } });
  if (structural !== undefined) {
    const native = structural.synchronize.bind(structural);
    structural.synchronize = async (ctx) => {
      synchronizes += 1;
      return await native(ctx);
    };
  }
  const augmentation = options.augmentation ?? true;
  registerBashResultHook(host.pi as never, {
    features: () => ({ outputShaping: false, recall: false, augmentation }),
    recallService: () => undefined,
    scope: () => ({ workspaceId: WORKSPACE_ID, sessionId: "session-b", branchId: "branch-1" }),
    workspace: () => ({ root: fixture.root, cwd: fixture.root }),
    authorization: () => planWith(structural),
    classify: (command: string): ScriptClassification => {
      parses += 1;
      return classifyScript(command);
    },
  });
  const result = (await emit(host, "tool_result", eventOf(options))) as Record<string, unknown> | undefined;
  const content = result?.["content"] as Array<{ text?: string }> | undefined;
  return {
    // No result means the hook left the host's own content in place, byte for byte.
    text: content?.map((block) => block.text ?? "").join("\n") ?? options.capture,
    result,
    parses,
    opens: structural?.opens.length ?? 0,
    synchronizes,
    searches: structural?.searches.length ?? 0,
  };
}

function eventOf(options: Options): Record<string, unknown> {
  return {
    type: "tool_result",
    toolName: "bash",
    toolCallId: "call-1",
    input: { command: options.command },
    content: [{ type: "text", text: options.capture }],
    isError: false,
    details: { note: "the host's own details" },
    structuredContent: {
      output: options.capture,
      truncated: false,
      exit_code: 0,
      wall_time_seconds: 0.1,
    },
  };
}

/** The annotation block of a delivered text, or `undefined` when there is none. */
function annotationOf(text: string): string | undefined {
  const start = text.indexOf(AUGMENTATION_ANNOTATION_OPEN);
  return start === -1 ? undefined : text.slice(start);
}

/** The lines inside the one block, delimiters excluded. */
function blockLines(text: string): string[] {
  const block = annotationOf(text);
  assert.ok(block !== undefined, `the capture was annotated: ${text}`);
  const lines = block.trimEnd().split("\n");
  assert.equal(lines[0], AUGMENTATION_ANNOTATION_OPEN);
  assert.equal(lines[lines.length - 1], AUGMENTATION_ANNOTATION_CLOSE);
  return lines.slice(1, -1);
}

describe("a literal search or read gains one block that names the tool with structure", () => {
  test("a plain grep capture carries the graph's verified definition and names grep, never an optional tool", async () => {
    const capture = "src/session.ts:10:export function refreshSession(state: SessionState) {\n";
    const outcome = await run({ command: "grep -rn refreshSession src", capture, graph: "answered" });
    assert.equal(outcome.text.startsWith(capture), true, "the host's bytes are an exact prefix");
    const lines = blockLines(outcome.text);
    assert.ok(lines.length <= BASH_ANNOTATION_MAX_LINES, `at most ${String(BASH_ANNOTATION_MAX_LINES)} lines`);
    const block = lines.join("\n");
    assert.match(block, /`grep` tool/, "the block names the tool that answers the pattern");
    assert.doesNotMatch(block, /`explore`/, "optional explore is never advertised");
    assert.match(
      block,
      new RegExp(`Definition \\(structural graph\\): ${SESSION_PATH}:${String(DEFINITION_START)}-${String(DEFINITION_END)}`),
      "the verified range is printed, not guessed",
    );
    assert.equal(outcome.searches, 1, "one graph query for the one identifier the command names");
    assert.equal(outcome.parses, 1, "one classification per capture, from the existing classifier");
  });

  test("a plain cat capture names read and prints no range at all", async () => {
    const capture = "export function refreshSession(state: SessionState): SessionState {\n";
    const outcome = await run({ command: "cat src/session.ts", capture, graph: "answered" });
    assert.equal(outcome.text.startsWith(capture), true);
    const lines = blockLines(outcome.text);
    assert.equal(lines.length, 1, "one line: the tool is named, nothing is claimed about the graph");
    assert.match(lines.join("\n"), /`read` tool/);
    assert.match(lines.join("\n"), /`symbol`, `section` and `key`/);
    assert.doesNotMatch(lines.join("\n"), /Definition/, "a whole-file read has no verified range to name");
    assert.doesNotMatch(lines.join("\n"), /structural provider/, "nothing is said about a query never made");
    assert.equal(outcome.searches, 0, "no graph query for a read: the graph lists no per-file symbols");
  });

  test("a search whose pattern is not one identifier earns the naming line and no query", async () => {
    const capture = "src/session.ts:10:export function refreshSession(state: SessionState) {\n";
    // `-A 3` puts a count where the pattern would be, so no identifier is provable: nothing is asked.
    const outcome = await run({ command: "grep -rn -A 3 timeout lib", capture, graph: "answered" });
    const lines = blockLines(outcome.text);
    assert.equal(lines.length, 1);
    assert.match(lines.join("\n"), /`grep` tool/);
    assert.doesNotMatch(lines.join("\n"), /structural provider/);
    assert.equal(outcome.searches, 0, "no graph query for a pattern that names no symbol");
  });

  test("find and sed -n are recognised as a path search and a ranged read", async () => {
    const found = await run({ command: "find src -name session.ts", capture: "./src/session.ts\n" });
    assert.match(blockLines(found.text).join("\n"), /`find` and `ls`/);

    const ranged = await run({ command: "sed -n 1,40p src/session.ts", capture: "export interface SessionState {\n" });
    assert.match(blockLines(ranged.text).join("\n"), /`offset`\/`limit`/);
  });
});

describe("the rewrite keeps everything the host returned", () => {
  test("details and structuredContent survive the appended annotation", async () => {
    const outcome = await run({ command: "cat src/session.ts", capture: "line\n", graph: "answered" });
    assert.ok(outcome.result !== undefined, "the hook rewrote the result");
    assert.deepEqual(outcome.result?.["details"], { note: "the host's own details" });
    assert.deepEqual(outcome.result?.["structuredContent"], {
      output: "line\n",
      truncated: false,
      exit_code: 0,
      wall_time_seconds: 0.1,
    });
  });

  test("with the arm off the result is the host's, byte for byte, and nothing is classified", async () => {
    const capture = "src/session.ts:10:export function refreshSession(state: SessionState) {\n";
    const outcome = await run({
      command: "grep -rn refreshSession src",
      capture,
      graph: "answered",
      augmentation: false,
    });
    assert.equal(outcome.result, undefined, "the hook delivered no replacement");
    assert.equal(outcome.text, capture);
    assert.equal(outcome.parses, 0);
    assert.equal(outcome.opens, 0, "the arm never reaches the graph");
  });
});

describe("the bounds and the refusals", () => {
  test("a compound command, a pipe, a redirection and an unknown command get nothing", async () => {
    const capture = "src/session.ts:10:export function refreshSession(state: SessionState) {\n";
    const commands = [
      "grep -rn refreshSession src && echo done",
      "grep -rn refreshSession src | head -3",
      "grep -rn refreshSession src > /tmp/out.txt",
      "echo refreshSession",
      "xargs grep refreshSession",
      "cat src/session.ts -n",
      "sed 's/a/b/' src/session.ts",
    ];
    for (const command of commands) {
      const outcome = await run({ command, capture, graph: "answered" });
      assert.equal(annotationOf(outcome.text), undefined, `"${command}" is not a literal search or read`);
      assert.equal(outcome.result, undefined, `"${command}" keeps the host's own result`);
      assert.equal(outcome.searches, 0);
    }
  });

  test("a graph that cannot answer leaves one skipped line naming no optional tool, never a range", async () => {
    const capture = "src/session.ts:10:export function refreshSession(state: SessionState) {\n";
    const outcome = await run({ command: "grep -rn refreshSession src", capture, graph: "missing" });
    const block = blockLines(outcome.text).join("\n");
    assert.doesNotMatch(block, /`explore`/, "optional explore is never advertised");
    assert.match(block, /no range was guessed/);
    assert.doesNotMatch(block, /Definition/, "nothing is invented when the index is missing");
  });

  test("a session with no authorization still names the tool and never queries the graph", async () => {
    const capture = "line\n";
    const outcome = await run({ command: "cat src/session.ts", capture, graph: "absent" });
    const block = blockLines(outcome.text).join("\n");
    assert.match(block, /`read` tool/);
    assert.equal(outcome.searches, 0);
  });

  test("a missing index is reported and never created", async () => {
    const capture = "src/session.ts:10:export function refreshSession(state: SessionState) {\n";
    const outcome = await run({ command: "grep -rn refreshSession src", capture, graph: "missing" });
    assert.doesNotMatch(blockLines(outcome.text).join("\n"), /Definition/);
    assert.equal(outcome.opens, 1, "the index state is read once");
    assert.equal(outcome.synchronizes, 0, "a bash call never pays a hidden index build");
  });

  test("the size cap holds and a block over it drops a whole line, never half a claim", () => {
    const long = "x".repeat(MAX_ANNOTATION_LINE_CHARS);
    const block = boundedAnnotationBlock([long, long, long, long]);
    assert.ok(block !== undefined);
    assert.ok(Buffer.byteLength(block, "utf8") <= BASH_ANNOTATION_MAX_BYTES);
    assert.ok(block.split("\n").length - 2 <= BASH_ANNOTATION_MAX_LINES);
    // A line the per-line bound already cut is never cut again mid-claim: it is dropped whole.
    const multibyte = "é".repeat(MAX_ANNOTATION_LINE_CHARS);
    const dropped = boundedAnnotationBlock([multibyte, multibyte, multibyte]);
    assert.ok(dropped !== undefined);
    assert.ok(Buffer.byteLength(dropped, "utf8") <= BASH_ANNOTATION_MAX_BYTES);
    assert.equal(dropped.includes("é".repeat(MAX_ANNOTATION_LINE_CHARS - 3)), true, "the first line is intact");
  });

  test("a delivered block never exceeds the published cap", async () => {
    const capture = "line\n";
    const outcome = await run({ command: "grep -rn refreshSession src", capture, graph: "answered" });
    const block = annotationOf(outcome.text);
    assert.ok(block !== undefined);
    assert.ok(Buffer.byteLength(block, "utf8") <= BASH_ANNOTATION_MAX_BYTES);
    assert.ok(block.split("\n").length - 2 <= BASH_ANNOTATION_MAX_LINES);
  });
});

describe("recognition comes from the classifier's own verdict", () => {
  test("only one plain command whose word is a known literal command is described", () => {
    const capture = (command: string): ReturnType<typeof literalCaptureOf> => literalCaptureOf(classifyScript(command));
    assert.equal(capture("grep -rn timeout lib")?.kind, "search");
    assert.equal(capture("/usr/bin/rg timeout lib")?.commandWord, "rg");
    assert.equal(capture("grep -rn 'timeout.*' lib")?.symbol, undefined, "a regex names no one symbol");
    assert.equal(capture("grep -rn timeout lib")?.symbol, "timeout");
    assert.equal(capture("find . -name '*.ts'")?.kind, "path-search");
    assert.equal(capture("fd session")?.kind, "path-search");
    assert.equal(capture("cat a.ts b.ts")?.kind, "read");
    assert.equal(capture("sed -n 1,20p a.ts")?.kind, "ranged-read");
    for (const refusal of [
      "grep -rn timeout lib && echo done",
      "grep -rn timeout lib | head",
      "cat a.ts > b.ts",
      "sort a.ts",
      "sed -n 's/a/b/p' a.ts",
      "cat -n a.ts",
      "cat",
      "xargs grep timeout",
    ]) {
      assert.equal(capture(refusal), undefined, `"${refusal}" is not a literal search or read`);
    }
  });
});

describe("the published budget is bounded", () => {
  test("the graph query a bash call may make keeps a short deadline", () => {
    assert.ok(BASH_ANNOTATION_DEADLINE_MS > 0);
    assert.ok(BASH_ANNOTATION_DEADLINE_MS <= 5_000, "a result annotation is cheap or it is not made");
  });
});
