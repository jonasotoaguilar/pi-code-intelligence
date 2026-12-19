import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  READ_OUTLINE_MAX_CAPTURE_BYTES,
  capturedBytes,
  createReadCapture,
  teeReadChunks,
} from "../../../lib/pi/tools/read-outline.ts";
import {
  bashLiteralAnnotation,
  registerBashResultHook,
  type BashResultDeps,
} from "../../../lib/pi/hooks/bash-result.ts";
import {
  BASH_PATH_SEARCH_ALTERNATIVE,
  BASH_RANGED_READ_ALTERNATIVE,
  BASH_READ_ALTERNATIVE,
  BASH_SEARCH_ALTERNATIVE,
} from "../../../contracts/tools.ts";
import { createGuidanceLatch, rearmLatchForResultEvent } from "../../../lib/pi/hooks/guidance-latch.ts";

async function* chunks(parts: Uint8Array[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) yield part;
}

describe("independent guidance/read boundaries", () => {
  test("read tee preserves exact bytes, marks early return and over-cap capture incomplete", async () => {
    const capture = createReadCapture();
    const seen: Buffer[] = [];
    const raw = [Buffer.from("ab"), Buffer.from([0xe2, 0x82]), Buffer.from([0xac]), Buffer.from("cd")];
    for await (const chunk of teeReadChunks(capture, chunks(raw))) seen.push(Buffer.from(chunk));
    assert.equal(capture.complete, true);
    assert.equal(capture.overCap, false);
    assert.equal(Buffer.concat(seen).toString("utf8"), "ab€cd");
    assert.equal(capturedBytes(capture).equals(Buffer.from("ab€cd")), true);

    const early = createReadCapture();
    for await (const _chunk of teeReadChunks(early, chunks([Buffer.from("a"), Buffer.from("b")]))) break;
    assert.equal(early.complete, false);

    const over = createReadCapture();
    for await (const _chunk of teeReadChunks(over, chunks([Buffer.alloc(READ_OUTLINE_MAX_CAPTURE_BYTES + 1)]))) {
      // Consume to the end so the over-cap branch runs.
    }
    assert.equal(over.overCap, true);
    assert.equal(over.complete, false);
    assert.equal(capturedBytes(over).byteLength, 0);
  });

  test("annotation availability preserves published wording when all named tools exist or state is unknown", () => {
    const all = new Set(["read", "grep", "search", "find", "ls", "explore"]);
    const pairs = [
      ["search", BASH_SEARCH_ALTERNATIVE],
      ["path-search", BASH_PATH_SEARCH_ALTERNATIVE],
      ["read", BASH_READ_ALTERNATIVE],
      ["ranged-read", BASH_RANGED_READ_ALTERNATIVE],
    ] as const;
    for (const [kind, expected] of pairs) {
      for (const annotation of [
        bashLiteralAnnotation({ kind, availableTools: all }),
        bashLiteralAnnotation({ kind }),
      ]) {
        assert.ok(annotation !== undefined);
        assert.ok(annotation.includes(expected), annotation);
      }
    }
  });

  test("annotation availability drops absent tool clauses with a tool-agnostic fallback", () => {
    for (const [kind, absent] of [
      ["search", ["grep", "search", "explore"]],
      ["path-search", ["find", "ls", "explore"]],
      ["read", ["read"]],
      ["ranged-read", ["read"]],
    ] as const) {
      const text = bashLiteralAnnotation({ kind, availableTools: new Set(["edit", "bash"]) });
      assert.ok(text !== undefined);
      for (const word of absent) assert.equal(text.includes(`\`${word}\``), false, text);
      assert.match(text, /structured/);
    }
  });

  test("rearm only accepts successful direct results of the lane's own tool", () => {
    const latch = createGuidanceLatch();
    assert.deepEqual(
      rearmLatchForResultEvent(latch, { toolName: "read", toolCallId: "r1", isError: false }),
      ["read", "ranged-read"],
    );
    assert.deepEqual(
      rearmLatchForResultEvent(latch, { toolName: "read", toolCallId: "r2", isError: true }),
      [],
    );
    assert.deepEqual(
      rearmLatchForResultEvent(latch, {
        toolName: "read",
        toolCallId: "r3",
        parentToolCallId: "p",
        isError: false,
      }),
      [],
    );
    assert.deepEqual(
      rearmLatchForResultEvent(latch, { toolName: "bash", toolCallId: "r4", isError: false }),
      [],
    );
    assert.deepEqual(
      rearmLatchForResultEvent(latch, { toolName: "grep", toolCallId: "r5", isError: false }),
      ["search"],
    );
  });

  test("hook registers only tool_result at load and lazily registers one turn reset", () => {
    const events: string[] = [];
    const pi = {
      on: (name: string, _handler: unknown) => {
        events.push(name);
      },
    };
    const deps: BashResultDeps = {
      features: () => ({ outputShaping: false, recall: false, augmentation: true }),
      recallService: () => undefined,
      scope: () => ({ workspaceId: "w", sessionId: "s", branchId: "b" }),
    };
    const registration = registerBashResultHook(pi as never, deps);
    assert.deepEqual(events, ["tool_result"]);
    assert.deepEqual(registration.enableTurnReset(), { registered: true });
    assert.deepEqual(registration.enableTurnReset(), { registered: false });
    assert.deepEqual(events, ["tool_result", "before_agent_start"]);
    registration.resetGuidance();
  });
});
