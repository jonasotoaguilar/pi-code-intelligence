import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  READ_OUTLINE_MAX_CAPTURE_BYTES,
  buildExplicitReadOutline,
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
  bashGraphSkippedLine,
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

  test("an explicit outline from an early-returned capture is incomplete, never a partial listing", async () => {
    const capture = createReadCapture();
    for await (const _chunk of teeReadChunks(capture, chunks([Buffer.from("export function alpha() {}\n")])) ) {
      break;
    }
    const refused = await buildExplicitReadOutline({ path: "x.ts", bytes: capturedBytes(capture), complete: capture.complete });
    assert.deepEqual(refused, { status: "incomplete" });

    const whole = createReadCapture();
    for await (const _chunk of teeReadChunks(whole, chunks([Buffer.from("export function alpha() {}\n")])) ) {
      // Consume to the end so the capture completes.
    }
    const listed = await buildExplicitReadOutline({ path: "x.ts", bytes: capturedBytes(whole), complete: whole.complete });
    assert.equal(listed.status, "ok");
    if (listed.status === "ok") {
      assert.deepEqual(listed.symbols.map((symbol) => symbol.name), ["alpha"]);
      assert.equal(listed.text.includes("export function"), false, "signatures only, no body bytes");
    }
  });

  test("annotation publishes the unconditional wording for every lane under the single base-surface design", () => {
    const pairs = [
      ["search", BASH_SEARCH_ALTERNATIVE],
      ["path-search", BASH_PATH_SEARCH_ALTERNATIVE],
      ["read", BASH_READ_ALTERNATIVE],
      ["ranged-read", BASH_RANGED_READ_ALTERNATIVE],
    ] as const;
    for (const [kind, expected] of pairs) {
      const annotation = bashLiteralAnnotation({ kind });
      assert.ok(annotation !== undefined);
      assert.ok(annotation.includes(expected), annotation);
      for (const optional of ["explore", "recall", "codemode"]) {
        assert.equal(annotation.includes("`" + optional + "`"), false, `${kind}: optional ${optional} never advertised: ${annotation}`);
      }
    }
    const skipped = bashLiteralAnnotation({ kind: "search", definition: { status: "skipped", detail: "is not-initialized" } });
    assert.ok(skipped !== undefined && skipped.includes(bashGraphSkippedLine("is not-initialized")), String(skipped));
    assert.equal(skipped.includes("`explore`"), false, `skipped line names no optional tool: ${skipped}`);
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
