import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  AUGMENTATION_ANNOTATION_OPEN,
} from "../../../../lib/intelligence/augmentation/index.ts";
import { registerBashResultHook } from "../../../../lib/pi/hooks/bash-result.ts";
import { classifyScript, type ScriptClassification } from "../../../../lib/shell/classification.ts";
import { adapterFixture, fixture } from "../../output/support.ts";
import { createFakeHost, emit, type FakeHost } from "../support.ts";

/**
 * E02 for Bash behind `features.augmentation`: a capture the existing classification and adapter
 * selection already call a search gets one delimited observation appended; everything else is
 * byte-identical to what the hook returned before this arm existed.
 *
 * `classify` is injected only to count parses: the arm must not classify a capture the output
 * pipeline already classified, and it must never classify the capture twice.
 */

const SEARCH_OUTPUT = adapterFixture("exact-search/default.txt");
const NON_SEARCH_OUTPUT = fixture("git/log-oneline-8.txt");

interface Setup {
  readonly host: FakeHost;
  /** How many times the augmentation arm asked for a classification. */
  parses(): number;
}

interface Options {
  readonly augmentation: boolean;
  readonly outputShaping: boolean;
  readonly command: string;
  readonly contentText: string;
  readonly exitCode?: number;
}

async function run(options: Options): Promise<{ text: string; parses: number; changed: boolean }> {
  const setup = setupOf(options);
  const result = (await emit(setup.host, "tool_result", eventOf(options))) as
    | { content?: Array<{ text?: string }> }
    | undefined;
  return {
    // No result means the hook left the host's own content in place, byte for byte.
    text: result?.content?.map((block) => block.text ?? "").join("\n") ?? options.contentText,
    parses: setup.parses(),
    changed: result !== undefined,
  };
}

function setupOf(options: Options): Setup {
  const host = createFakeHost();
  let parses = 0;
  registerBashResultHook(host.pi as never, {
    features: () => ({ outputShaping: options.outputShaping, recall: false, augmentation: options.augmentation }),
    recallService: () => undefined,
    scope: () => ({ workspaceId: "ws-alpha", sessionId: "session-a", branchId: "branch-1" }),
    classify: (command: string): ScriptClassification => {
      parses += 1;
      return classifyScript(command);
    },
  });
  return { host, parses: () => parses };
}

function eventOf(options: Options): Record<string, unknown> {
  return {
    type: "tool_result",
    toolName: "bash",
    toolCallId: "call-1",
    input: { command: options.command },
    content: [{ type: "text", text: options.contentText }],
    isError: false,
    structuredContent: {
      output: options.contentText,
      truncated: false,
      exit_code: options.exitCode ?? 0,
      wall_time_seconds: 0.1,
    },
  };
}

/** The annotation block of a captured text, or `undefined` when there is none. */
function annotationOf(text: string): string | undefined {
  const start = text.indexOf(AUGMENTATION_ANNOTATION_OPEN);
  return start === -1 ? undefined : text.slice(start);
}

describe("a recognised Bash search is annotated from what the pipeline already established", () => {
  test("with shaping on, the pipeline's counts are restated and nothing is classified again", async () => {
    const { text, parses } = await run({
      augmentation: true,
      outputShaping: true,
      command: "rg -n timeout",
      contentText: SEARCH_OUTPUT,
    });
    const annotation = annotationOf(text);
    assert.ok(annotation, `the search capture was annotated: ${text}`);
    assert.match(
      annotation,
      /Search: the existing literal-search adapter recognized 3 matches in 2 files in this capture; every match above is unchanged and no line was parsed a second time\./,
    );
    assert.equal(parses, 0, "the output pipeline already classified this capture");
    // The pipeline's own rendering stands in front of the annotation, byte for byte.
    const withoutArm = await run({
      augmentation: false,
      outputShaping: true,
      command: "rg -n timeout",
      contentText: SEARCH_OUTPUT,
    });
    assert.equal(text.startsWith(withoutArm.text), true, "the shaped result is an exact prefix");
  });

  test("with shaping off, exactly one classification is spent and no capture is re-parsed", async () => {
    const { text, parses } = await run({
      augmentation: true,
      outputShaping: false,
      command: "rg -n timeout",
      contentText: SEARCH_OUTPUT,
    });
    assert.match(
      String(annotationOf(text)),
      /Search: this capture is one plain "rg" search the existing classification recognizes; every match above is unchanged and nothing was re-read or re-executed\./,
    );
    assert.equal(parses, 1, "one classification per capture");
    // The capture itself is delivered exactly as the host produced it.
    assert.equal(text.startsWith(SEARCH_OUTPUT), true);
  });
});

describe("a command that is not a literal search or read is left alone", () => {
  test("an adapted non-search command is not annotated", async () => {
    const { text } = await run({
      augmentation: true,
      outputShaping: true,
      command: "git log --oneline -8",
      contentText: NON_SEARCH_OUTPUT,
    });
    assert.equal(annotationOf(text), undefined);
  });

  test("grep is a literal search, so T10 names the tool that answers it and keeps the bytes", async () => {
    // The adapter selection still does not recognise `grep`; the annotation arm does, because the
    // classifier's own verdict says this is one plain command whose word is a text search.
    const capture = "./a.ts:2:const timeout = 2;\n./b.ts:1:let b = timeout;\n";
    const { text } = await run({
      augmentation: true,
      outputShaping: false,
      command: "grep -rn timeout lib",
      contentText: capture,
      exitCode: 0,
    });
    const annotation = annotationOf(text);
    assert.ok(annotation, `the capture is annotated: ${text}`);
    assert.match(annotation, /`grep` tool/, "the block names the tool that answers the pattern");
    assert.match(annotation, /`explore`/, "the block names the tool that answers the relations");
    assert.equal(text.startsWith(capture), true, "the host's own bytes are an exact prefix");
  });

  test("a search that runs several commands is not annotated", async () => {
    const { text, changed } = await run({
      augmentation: true,
      outputShaping: false,
      command: "rg timeout . && echo done",
      contentText: SEARCH_OUTPUT,
    });
    assert.equal(changed, false);
    assert.equal(annotationOf(text), undefined);
  });
});

describe("with the arm off the hook is exactly what it was", () => {
  test("a search capture is byte-identical to the arm-off result", async () => {
    const off = await run({
      augmentation: false,
      outputShaping: false,
      command: "rg -n timeout",
      contentText: SEARCH_OUTPUT,
    });
    assert.equal(off.text, SEARCH_OUTPUT);
    assert.equal(off.parses, 0, "the arm never even classifies");

    const shapedOff = await run({
      augmentation: false,
      outputShaping: true,
      command: "rg -n timeout",
      contentText: SEARCH_OUTPUT,
    });
    assert.equal(annotationOf(shapedOff.text), undefined);

    // With the arm on the same capture is the same bytes plus one delimited block.
    const shapedOn = await run({
      augmentation: true,
      outputShaping: true,
      command: "rg -n timeout",
      contentText: SEARCH_OUTPUT,
    });
    assert.equal(shapedOn.text.startsWith(shapedOff.text), true);
    assert.notEqual(annotationOf(shapedOn.text), undefined);
  });
});
