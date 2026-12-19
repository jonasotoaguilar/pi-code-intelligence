import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { buildChangeSample, buildSpansChangeSample } from "../../../../lib/pi/tools/rewrite-sample.ts";

/**
 * Direct parity tests for the pure bounded change-sample builder isolated from the
 * rewrite preview factory. The execute-level equivalents (deep match, CRLF-spanning
 * match, lone-CR file) stay in `rewrite.test.ts`; these use short copies with exact
 * arithmetic so the sample's anchoring and omitted counts are pinned without a scan.
 * Match offsets are in LF-normalized coordinates, as `scanFile` supplies them:
 * - deep: normalized == original, match at 500.
 * - CRLF: each `x\r\n` is one normalized `\n` after `x`, so 300 repeats put the match at 600.
 * - lone CR: each `x\r` is two normalized characters (`x` + LF), so 400 repeats put
 *   the match at normalized offset 800 (original offset also 800).
 */

describe("rewrite change sample: bounded before/after around the first change", () => {
  test("a deep match anchors both snippets at the change with exact omitted counts", () => {
    const content = `${"x".repeat(500)}foo${"y".repeat(1_000)}\n`;
    const sample = buildChangeSample(content, "", [500], 3, "BARBAZ");

    // Window starts 384 chars before the match and fills the 1024-char bound.
    assert.equal(sample.omittedBeforeChars, 500 - 384);
    assert.equal(sample.beforePreview.length, 1_024);
    assert.equal(sample.afterPreview.length, 1_024);
    assert.ok(sample.beforePreview.includes("foo"), sample.beforePreview.slice(0, 80));
    assert.ok(sample.afterPreview.includes("BARBAZ"), sample.afterPreview.slice(0, 80));
    // Full transform: 1504 - 3 + 6 = 1507 chars.
    assert.equal(sample.transformedLengthChars, 1_507);
    assert.equal(sample.omittedBeforeChars + sample.afterPreview.length + sample.omittedAfterChars, 1_507);
    assert.equal(sample.outputExceedsBound, false);
  });

  test("a match spanning CRLF pairs measures the removed span and replacement in original characters", () => {
    const content = `${"x\r\n".repeat(300)}one\r\ntwo\r\n${"y\r\n".repeat(300)}`;
    const sample = buildChangeSample(content, "", [600], "one\ntwo".length, "1\n2");

    assert.ok(sample.beforePreview.includes("one\r\ntwo"), sample.beforePreview.slice(0, 80));
    assert.ok(sample.afterPreview.includes("1\r\n2"), sample.afterPreview.slice(0, 80));
    // Original span of the match is 8 chars (`one\r\ntwo`); the CRLF replacement is 4
    // (`1\r\n2`): 1810 - 8 + 4 = 1806.
    assert.equal(sample.transformedLengthChars, 1_806);
    // The match starts at original offset 900, so the window opens 384 chars earlier.
    assert.equal(sample.omittedBeforeChars, 900 - 384);
    assert.equal(sample.omittedBeforeChars + sample.afterPreview.length + sample.omittedAfterChars, 1_806);
  });

  test("a lone-CR file keeps replacement length equal: LF becomes CR at equal length", () => {
    const content = `${"x\r".repeat(400)}foo${"y\r".repeat(400)}`;
    const sample = buildChangeSample(content, "", [800], 3, "a\nb");

    assert.ok(sample.beforePreview.includes("foo"), sample.beforePreview.slice(0, 80));
    assert.ok(sample.afterPreview.includes("a\rb"), sample.afterPreview.slice(0, 80));
    // `a\nb` lands on a lone-CR line as `a\rb`: same length as `foo`, transform is 1603.
    assert.equal(sample.transformedLengthChars, 1_603);
    assert.equal(sample.omittedBeforeChars, 800 - 384);
    assert.equal(sample.omittedBeforeChars + sample.afterPreview.length + sample.omittedAfterChars, 1_603);
  });

  test("generic AST spans anchor at the first span with the same arithmetic as the literal deep match", () => {
    const content = `${"x".repeat(500)}log(1)${"y".repeat(1_000)}\n`;
    const start = 500;
    const sample = buildSpansChangeSample(content, "", [
      { start, end: start + "log(1)".length, replacement: "warn(1)" },
    ]);

    assert.equal(sample.omittedBeforeChars, 500 - 384);
    assert.ok(sample.beforePreview.includes("log(1)"), sample.beforePreview.slice(0, 80));
    assert.ok(sample.afterPreview.includes("warn(1)"), sample.afterPreview.slice(0, 80));
    assert.equal(sample.afterPreview.indexOf("warn(1)"), 384);
    // Full transform: 1507 - 6 + 7 = 1508 chars.
    assert.equal(sample.transformedLengthChars, 1_508);
    assert.equal(sample.omittedBeforeChars + sample.afterPreview.length + sample.omittedAfterChars, 1_508);
    assert.equal(sample.outputExceedsBound, false);
  });

  test("generic spans measure CRLF originals in original characters", () => {
    const content = `${"x\r\n".repeat(300)}log(1)\r\n${"y\r\n".repeat(300)}`;
    const start = 600; // 300 repeats of `x` + LF in normalized coordinates
    const sample = buildSpansChangeSample(content, "", [
      { start, end: start + "log(1)".length, replacement: "warn(1)" },
    ]);
    assert.ok(sample.afterPreview.includes("warn(1)"), sample.afterPreview.slice(0, 80));
    // Original span of the match is 6 chars and the replacement is 7: 1808 - 6 + 7.
    assert.equal(sample.transformedLengthChars, 1_809);
    assert.equal(sample.omittedBeforeChars + sample.afterPreview.length + sample.omittedAfterChars, 1_809);
  });
});
