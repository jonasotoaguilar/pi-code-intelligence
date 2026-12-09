import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { AUGMENTATION_ANNOTATION_OPEN } from "../../../../lib/intelligence/augmentation/index.ts";
import { registerBashResultHook } from "../../../../lib/pi/hooks/bash-result.ts";
import { fixture } from "../../output/support.ts";
import { createFixture, type Fixture } from "../../intelligence/support.ts";
import { createFakeHost, emit, type FakeHost } from "../support.ts";

/**
 * E04 as the host drives it: a captured test report the output pipeline already parsed gets one
 * additive block naming the exact current source of the failures this session's comparison called
 * new or modified. Nothing executes, nothing is re-parsed, and the native text stays an exact
 * prefix.
 *
 * The two captures are committed Vitest fixtures, delivered as the same command in the same
 * workspace, so they belong to the same operation fingerprint: `passing.txt` (no failure) then
 * `nested-describes.txt` (two failures, each with the code frame the runner printed).
 */

const PASSING = fixture("vitest/passing.txt");
const FAILING = fixture("vitest/nested-describes.txt");
const COMMAND = "npx vitest run";

/** The workspace files the capture's own code frame printed, at the lines it printed them. */
const SESSION_TEST_SOURCE = [
  'import { describe, expect, test } from "vitest";', // 1
  "", // 2
  'describe("session store", () => {', // 3
  '  describe("expiry", () => {', // 4
  '    test("rejects expired sessions", () => {', // 5
  "      expect(401).toBe(400);", // 6
  "    });", // 7
  '    test("accepts fresh sessions", () => {', // 8
  "      expect(200).toBe(200);", // 9
  "    });", // 10
  "  });", // 11
  '  test("rejects unknown sessions", () => {', // 12
  '    expect("denied").toBe("allowed");', // 13
  "  });", // 14
  "});", // 15
  "",
].join("\n");

interface Options {
  readonly root?: string;
  /** `undefined` omits the key entirely, as a configuration that never names this arm. */
  readonly failureRetrieval?: boolean;
  readonly augmentation?: boolean;
  readonly incremental?: boolean;
}

interface Harness {
  readonly host: FakeHost;
}

function harness(options: Options): Harness {
  const host = createFakeHost();
  const root = options.root ?? "/nonexistent-failure-hook-root";
  const features: Record<string, boolean> = { outputShaping: true, recall: false };
  if (options.failureRetrieval !== undefined) {
    features["failureRetrieval"] = options.failureRetrieval;
  }
  if (options.augmentation !== undefined) {
    features["augmentation"] = options.augmentation;
  }
  if (options.incremental !== undefined) {
    features["incrementalResults"] = options.incremental;
  }
  registerBashResultHook(host.pi as never, {
    features: () => features as never,
    recallService: () => undefined,
    workspace: () => ({ root, cwd: root }),
    scope: () => ({ workspaceId: "ws-failures", sessionId: "session-a", branchId: "branch-1" }),
  });
  return { host };
}

let counter = 0;

function bashEvent(text: string, exitCode: number): Record<string, unknown> {
  counter += 1;
  return {
    type: "tool_result",
    toolName: "bash",
    toolCallId: `call-${String(counter)}`,
    input: { command: COMMAND },
    content: [{ type: "text", text }],
    isError: exitCode !== 0,
    // A complete capture with a known exit status is what makes the comparison exhaustive.
    structuredContent: { output: text, truncated: false, exit_code: exitCode },
  };
}

/** The text the model receives: the hook's patch, or the host's own capture when it made none. */
async function deliver(host: FakeHost, text: string, exitCode: number): Promise<string> {
  const event = bashEvent(text, exitCode);
  const patch = (await emit(host, "tool_result", event)) as Record<string, unknown> | undefined;
  const content = (patch?.["content"] ?? event["content"]) as Array<{ text?: string }> | undefined;
  return (content ?? []).map((block) => block.text ?? "").join("\n");
}

function annotationOf(text: string): string | undefined {
  const start = text.indexOf(AUGMENTATION_ANNOTATION_OPEN);
  return start === -1 ? undefined : text.slice(start);
}

let fixtureWorkspace: Fixture;

before(async () => {
  fixtureWorkspace = await createFixture();
  await fixtureWorkspace.write("src/session.test.ts", SESSION_TEST_SOURCE);
});

after(async () => {
  await fixtureWorkspace.cleanup();
});

describe("failure retrieval: the flag decides", () => {
  test("with the flag off a failing capture is byte-identical to a capture that never names the arm", async () => {
    const named = await deliverCaptures(harness({ failureRetrieval: false }));
    const omitted = await deliverCaptures(harness({}));

    assert.equal(named.second, omitted.second, "the flag-off text must not change by a byte");
    assert.equal(annotationOf(named.second), undefined, `no block may be appended: ${named.second}`);
  });

  test("with the flag off nothing is read; the same call with it on reads and reports", async () => {
    // A root that does not exist on disk: any read this arm made would have to say so.
    const root = "/nonexistent-failure-hook-root/src";
    const off = await deliverCaptures(harness({ failureRetrieval: false, root }));
    assert.equal(annotationOf(off.second), undefined);

    const on = await deliverCaptures(harness({ failureRetrieval: true, root }));
    const block = annotationOf(on.second);
    assert.ok(block, `the arm reports what it could not read: ${on.second}`);
    assert.match(block, /Failure coverage: stale: src\/session\.test\.ts:6 path-missing/u);
    assert.doesNotMatch(block, /failure source/u, "an unverified span is never returned");
  });
});

describe("failure retrieval: what the block says", () => {
  test("a new failure's exact current line is appended and the native text is an exact prefix", async () => {
    const off = await deliverCaptures(harness({ failureRetrieval: false, root: fixtureWorkspace.root }));
    const on = await deliverCaptures(harness({ failureRetrieval: true, root: fixtureWorkspace.root }));

    assert.equal(on.second.startsWith(off.second), true, "the native bytes stay an exact prefix");
    const block = annotationOf(on.second);
    assert.ok(block, `the failure block was appended: ${on.second}`);

    const lines = block.trimEnd().split("\n");
    assert.deepEqual(lines.slice(0, 1), [AUGMENTATION_ANNOTATION_OPEN]);
    assert.equal(
      lines[1],
      "Failures: 2 new, 0 modified, 0 fixed, 0 unchanged from the stored comparison of this operation; " +
        "exact current source is retrieved for new and modified failures only.",
    );
    // The two failures of the capture, at the lines its own code frame printed.
    assert.match(
      lines[2] ?? "",
      /^New failure source src\/session\.test\.ts:6 \(sha256:[0-9a-f]{12}\): src\/session\.test\.ts > session store > expiry > rejects expired sessions — current line: expect\(401\)\.toBe\(400\);$/u,
    );
    assert.match(
      lines[3] ?? "",
      /^New failure source src\/session\.test\.ts:13 \(sha256:[0-9a-f]{12}\): src\/session\.test\.ts > session store > rejects unknown sessions — current line: expect\("denied"\)\.toBe\("allowed"\);$/u,
    );
    // The block is delimited, bounded and states no coverage gap it does not have.
    assert.equal(lines.at(-1), "[/pi-code-intelligence annotation]");
    assert.ok(lines.length <= 6, `the block is bounded: ${block}`);
    assert.doesNotMatch(block, /Failure coverage/u);
  });

  test("an identical rerun repeats no unchanged failure and appends nothing", async () => {
    const { host } = harness({ failureRetrieval: true, root: fixtureWorkspace.root });
    const first = await deliver(host, PASSING, 0);
    assert.equal(annotationOf(first), undefined, "the first capture has no baseline to compare");

    const second = await deliver(host, FAILING, 1);
    assert.ok(annotationOf(second), "the new failures are reported");

    const third = await deliver(host, FAILING, 1);
    assert.equal(
      annotationOf(third),
      undefined,
      `an unchanged capture appends no failure block: ${third}`,
    );
  });

  test("a fixed failure retrieves no source and appends no block", async () => {
    const { host } = harness({ failureRetrieval: true, root: fixtureWorkspace.root });
    await deliver(host, FAILING, 1);
    const fixed = await deliver(host, PASSING, 0);

    assert.equal(annotationOf(fixed), undefined, `a fixed failure appends nothing: ${fixed}`);
  });

  test("the arm is asked for and appends nothing while the capture is not a failure report", async () => {
    const { host } = harness({ failureRetrieval: true, root: fixtureWorkspace.root });
    const log = fixture("git/log-oneline-8.txt");
    const event = bashEvent(log, 0);
    // The command words are what select the adapter, so a git log is delivered as one.
    (event["input"] as { command: string }).command = "git log --oneline -8";
    const patch = (await emit(host, "tool_result", event)) as Record<string, unknown> | undefined;
    const content = (patch?.["content"] ?? event["content"]) as Array<{ text?: string }>;

    assert.equal(annotationOf(content.map((block) => block.text ?? "").join("\n")), undefined);
  });
});

/** Two captures of one operation, in order: a passing run then a failing one. */
async function deliverCaptures(harness: Harness): Promise<{ first: string; second: string }> {
  const first = await deliver(harness.host, PASSING, 0);
  const second = await deliver(harness.host, FAILING, 1);
  return { first, second };
}
