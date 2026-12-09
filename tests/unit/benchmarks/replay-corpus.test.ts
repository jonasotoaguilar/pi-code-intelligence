import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { shapeBashResult } from "../../../lib/output/pipeline.ts";
import { checkReplay } from "../../../benchmarks/replay/checks.ts";
import { REPLAY_CASES, effectiveExpectation, resolveCase } from "../../../benchmarks/replay/corpus.ts";

/**
 * The committed replay corpus must pass every invariant through the pure entry point, so the
 * corpus cannot rot into expectations the pipeline no longer meets.
 *
 * Cases that need the session recall store (a display cut and its recovery) are exercised by
 * `node benchmarks/replay/run.ts`, which owns a temp store; here they are only checked for shape.
 */

const CASES = REPLAY_CASES.map(resolveCase);
const DIRECT_CASES = CASES.filter(
  (resolved) => resolved.case.expect.recallReference !== true && resolved.truncation === undefined,
);

describe("replay corpus shape", () => {
  it("holds 30 to 50 cases with distinct ids", () => {
    assert.ok(REPLAY_CASES.length >= 30 && REPLAY_CASES.length <= 50, `found ${String(REPLAY_CASES.length)} cases`);
    assert.equal(new Set(REPLAY_CASES.map((replayCase) => replayCase.id)).size, REPLAY_CASES.length);
  });

  it("covers the shapes the gate names", () => {
    const commands = REPLAY_CASES.map((replayCase) => replayCase.command);
    assert.ok(commands.some((command) => command.includes(";")), "a list/semicolon script is missing");
    assert.ok(commands.some((command) => command.includes("|")), "a pipeline is missing");
    assert.ok(commands.some((command) => command.includes(">")), "a redirect is missing");
    assert.ok(commands.some((command) => command.includes("&&")), "a conditional list is missing");
    assert.ok(commands.some((command) => command.includes("&")), "a background script is missing");
    assert.ok(REPLAY_CASES.some((replayCase) => replayCase.id.includes("ansi")), "an ANSI capture is missing");
    assert.ok(REPLAY_CASES.some((replayCase) => replayCase.id.includes("partial")), "a partial capture is missing");
    assert.ok(
      REPLAY_CASES.some((replayCase) => replayCase.origin === "captured"),
      "at least one real capture is required",
    );
    assert.ok(
      REPLAY_CASES.some((replayCase) => replayCase.expect.recallReference === true),
      "a display-truncated recovery case is required",
    );
  });

  it("keeps a rationale for every case", () => {
    for (const replayCase of REPLAY_CASES) {
      assert.ok(replayCase.note.trim().length >= 20, `${replayCase.id} needs a real note`);
    }
  });
});

describe("replay corpus through the pure entry point", () => {
  it("passes every invariant for every case that needs no recall store", () => {
    const failures: string[] = [];
    for (const resolved of DIRECT_CASES) {
      const replayCase = resolved.case;
      const shaped = shapeBashResult({
        command: replayCase.command,
        outputText: resolved.text,
        ...(replayCase.exitCode === undefined ? {} : { exitCode: replayCase.exitCode }),
        captureLevel: replayCase.captureLevel,
        completeness: replayCase.completeness,
        isError: replayCase.isError,
      });
      const violations = checkReplay(
        { ...replayCase, expect: effectiveExpectation(resolved) },
        {
          strategy: shaped.strategy,
          text: shaped.text,
          original: resolved.text,
          ...(replayCase.exitCode === undefined ? {} : { exitCode: replayCase.exitCode }),
          completeness: replayCase.completeness,
          shownRecallIds: [],
          storedOutput: {},
        },
      );
      if (violations.length > 0) {
        failures.push(`${replayCase.id}: ${violations.join(", ")}`);
      }
    }
    assert.deepEqual(failures, []);
  });

  it("keeps an opaque command byte-identical for every composition shape", () => {
    const opaque = REPLAY_CASES.filter((replayCase) => replayCase.expect.unchangedOutput === true);
    assert.ok(opaque.length >= 10, "the corpus should assert byte preservation widely");
    for (const replayCase of opaque) {
      const resolved = resolveCase(replayCase);
      const shaped = shapeBashResult({
        command: replayCase.command,
        outputText: resolved.text,
        ...(replayCase.exitCode === undefined ? {} : { exitCode: replayCase.exitCode }),
        captureLevel: replayCase.captureLevel,
        completeness: replayCase.completeness,
        isError: replayCase.isError,
      });
      assert.equal(shaped.text, resolved.text, `${replayCase.id} changed an output it must keep`);
    }
  });

  it("renders only when the result is smaller, and says so otherwise", () => {
    for (const resolved of DIRECT_CASES) {
      const replayCase = resolved.case;
      const shaped = shapeBashResult({
        command: replayCase.command,
        outputText: resolved.text,
        ...(replayCase.exitCode === undefined ? {} : { exitCode: replayCase.exitCode }),
        captureLevel: replayCase.captureLevel,
        completeness: replayCase.completeness,
        isError: replayCase.isError,
      });
      if (shaped.strategy === "original") {
        assert.ok(shaped.reason.length > 0, `${replayCase.id} must state why it fell back`);
        assert.equal(shaped.text, resolved.text);
      }
    }
  });
});
