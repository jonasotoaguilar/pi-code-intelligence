import assert from "node:assert/strict";
import { test } from "node:test";

import { failureAnnotationBlock } from "../../../../lib/intelligence/failures/annotation.ts";
import type { FailureRetrievalResult } from "../../../../lib/intelligence/failures/retrieve.ts";

/**
 * The coverage line, at the bound that decides whether a reader is told what it was not shown.
 *
 * The block renders a line through `bounded()`, which cuts the tail at `MAX_ANNOTATION_LINE_CHARS`,
 * so every claim this file makes is about the state *after* that cut: a line that needs cutting has
 * already lost something. These cases exist because two independent passes found the arithmetic
 * wrong in exactly that way — a 301-character line delivered as `+1 m...`, and a line with no kept
 * entry delivered as `unresolved: ; +2 m...` — so the assertions are about whole entries and intact
 * counts, never about how many characters happened to survive.
 */

const MAX_LINE = 300;

const ENTRY = "the capture printed no source location for this failure (a.test.ts > q)";

interface Options {
  readonly stalePaths?: readonly string[];
  readonly unresolved?: readonly string[];
  readonly limits?: readonly string[];
  readonly droppedSpans?: number;
}

function line(options: Options): string {
  const unresolved = options.unresolved ?? [];
  const stale = (options.stalePaths ?? []).map((relativePath) => ({
    relativePath,
    startLine: 1,
    endLine: 1,
    reason: "path-missing",
    detail: "",
  }));
  const dropped = options.droppedSpans ?? 0;
  const spans = Array.from({ length: dropped }, (_, index) => ({
    identity: `kept.test.ts > ${String(index)}`,
    change: "new" as const,
    relativePath: "kept.test.ts",
    startLine: index + 1,
    endLine: index + 1,
    contentHash: "0".repeat(64),
    text: "expect(1).toBe(1);",
  }));
  const result = {
    status: "empty",
    counts: { new: unresolved.length + spans.length, modified: 0, fixed: 0, unchanged: 0 },
    anchors: [{ identity: "a.test.ts > q", change: "new", kind: "test", diagnostic: "" }],
    spans,
    stale,
    limits: options.limits ?? [],
    unresolved,
  } as unknown as FailureRetrievalResult;
  const block = failureAnnotationBlock(result);
  assert.ok(block, "the block exists for this result");
  const coverage = block.split("\n").find((value) => value.startsWith("Failure coverage:"));
  assert.ok(coverage, `the block carries a coverage line: ${block}`);
  return coverage;
}

/** Every entry of the line, split on the separators the line uses, excluding the section labels. */
function items(coverage: string): string[] {
  return coverage
    .replace(/^Failure coverage: /u, "")
    .replace(/\.$/u, "")
    .split(/; /u)
    .flatMap((part) => part.replace(/^(?:stale|limits|unresolved): /u, "").split(/, /u))
    .filter((part) => part.length > 0);
}

test("a line that fits says everything without an omission note", () => {
  const coverage = line({ stalePaths: ["src/gone.test.ts"], unresolved: [ENTRY], limits: ["failure-spans-limit:2"] });
  assert.ok(coverage.length <= MAX_LINE, coverage);
  assert.match(coverage, /stale: src\/gone\.test\.ts:1 path-missing/u);
  assert.match(coverage, /limits: failure-spans-limit:2/u);
  assert.ok(coverage.includes(ENTRY), coverage);
  assert.doesNotMatch(coverage, /\+\d+ more/u);
  assert.doesNotMatch(coverage, /not shown/u);
});

test("many entries keep a count that can be read", () => {
  const unresolved = Array.from({ length: 6 }, (_, index) => ENTRY.replace("a.test.ts", `t${String(index)}.test.ts`));
  const coverage = line({ unresolved });
  assert.ok(coverage.length <= MAX_LINE, `${String(coverage.length)}: ${coverage}`);
  // Whatever was kept, the omission is a whole number followed by `more`.
  assert.match(coverage, /(?:\+(\d+) more|(\d+) not shown)\.$/u, coverage);
  // And nothing is half-written: every item is one of the entries or the note itself.
  for (const item of items(coverage)) {
    const isNote = /^\+\d+ more$/u.test(item) || /^\d+ not shown$/u.test(item);
    assert.ok(isNote || unresolved.includes(item), `a fragment reached the line: ${JSON.stringify(item)}`);
  }
});

test("an entry that fits in full is not replaced by a count", () => {
  // The case a first attempt got wrong: reserving the count before accepting the only entry.
  const coverage = line({ stalePaths: [`${"x".repeat(155)}/gone.test.ts`], unresolved: [ENTRY] });
  assert.ok(coverage.length <= MAX_LINE, coverage);
  assert.ok(coverage.includes(ENTRY), `the only entry was dropped for a count: ${coverage}`);
  assert.doesNotMatch(coverage, /\+\d+ more/u);
});

test("a long stale component cannot cost the reason its place", () => {
  // The counterexample: a 153- and a 224-character stale path, with one refusal to state.
  for (const length of [153, 155, 224]) {
    const coverage = line({ stalePaths: [`${"x".repeat(length)}/gone.test.ts`], unresolved: [ENTRY] });
    assert.ok(coverage.length <= MAX_LINE, `${String(coverage.length)}: ${coverage}`);
    // Either the reason is there in full, or the line says how many it could not name — never a cut.
    const statesReason = coverage.includes(ENTRY);
    const counts = /(?:unresolved: 1 not shown|\+1 more)/u.test(coverage);
    assert.ok(statesReason || counts, `the reason vanished without a count: ${coverage}`);
    assert.doesNotMatch(coverage, /\d+ m\.\.\./u, coverage);
  }
});

test("the line never exceeds the bound, whatever is thrown at it", () => {
  const long = (label: string): string => `${label} ${"y".repeat(120)}`;
  const coverage = line({
    stalePaths: Array.from({ length: 5 }, (_, index) => `${"z".repeat(90 + index)}/gone-${String(index)}.test.ts`),
    limits: ["failure-spans-limit:2", "failure-time-budget:exhausted:5000ms", "failure-truncated:40"],
    unresolved: Array.from({ length: 4 }, (_, index) => long(`reason-${String(index)}`)),
    droppedSpans: 3,
  });
  assert.ok(coverage.length <= MAX_LINE, `${String(coverage.length)}: ${coverage}`);
  assert.match(coverage, /\.$/u);
  assert.doesNotMatch(coverage, /\.\.\./u, `a cut reached the line: ${coverage}`);
});
