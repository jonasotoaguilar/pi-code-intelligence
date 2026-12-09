import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";

import type { ExecutionOutcome } from "../../../contracts/results.ts";
import { compareCaptureDetail, type ComparableSnapshot } from "../../../lib/output/comparison.ts";
import type { OutputRecord } from "../../../lib/output/adapters/records.ts";
import { parseVitestReport } from "../../../lib/output/adapters/vitest.ts";
import { retrieveFailures } from "../../../lib/intelligence/failures/index.ts";
import { contextFor, createFixture, type Fixture } from "../../unit/intelligence/support.ts";

/**
 * E04 over a real captured Vitest report: the failure identities, the locations the capture itself
 * printed, and the exact current source at those locations.
 *
 * The capture is the committed fixture `tests/fixtures/outputs/vitest/nested-describes.txt`, taken
 * from a real `vitest run` (its README records the invocation). Nothing here runs a test, a
 * compiler or a command: the report bytes are parsed by the existing adapter, the comparison is
 * the existing O04 call, and the only reads are the verified current-byte reads of this package.
 */

const FIXTURES = new URL("../../fixtures/outputs/vitest/", import.meta.url);

function capture(name: string): string {
  return readFileSync(new URL(name, FIXTURES), "utf8");
}

const EXECUTION: ExecutionOutcome = { executed: true, status: "failure", exitCode: 1 };

function parsed(text: string): OutputRecord {
  const outcome = parseVitestReport({ outputText: text, hint: { words: ["npx", "vitest", "run"] } });
  assert.equal(outcome.kind, "parsed", `expected a parsed capture, got ${outcome.kind}`);
  if (outcome.kind !== "parsed") {
    throw new Error("unreachable");
  }
  return outcome.record;
}

function snapshot(record: OutputRecord): ComparableSnapshot {
  return { fingerprint: "operation-vitest-run", record, execution: EXECUTION, completeness: "complete", exhaustive: true };
}

/**
 * The source lines the capture printed in its own code frame, placed at the line numbers it printed.
 * A line the frame did not show is a comment: nothing here invents source text.
 */
function sourceFromCodeFrame(captureText: string): string {
  const lines = new Map<number, string>();
  let highest = 0;
  for (const line of captureText.split("\n")) {
    const frame = /^ *(\d+)\| (.*)$/u.exec(line);
    if (frame === null) {
      continue;
    }
    const number = Number(frame[1]);
    if (!Number.isSafeInteger(number) || number < 1) {
      continue;
    }
    lines.set(number, frame[2] as string);
    highest = Math.max(highest, number);
  }
  const source: string[] = [];
  for (let number = 1; number <= highest; number += 1) {
    source.push(lines.get(number) ?? `// line ${String(number)} was not printed by the capture`);
  }
  return `${source.join("\n")}\n`;
}

let fixture: Fixture;

before(async () => {
  fixture = await createFixture();
});

after(async () => {
  await fixture.cleanup();
});

describe("failure retrieval over a committed Vitest capture", () => {
  test("the new failures of a real capture derive exactly what the capture printed and read it back", async () => {
    // Two committed captures of the same adapter family: the derivation sees five failures leave
    // and the nested project's two failures arrive. The identities are the capture's own.
    const baseline = parsed(capture("failing-5-of-100.txt"));
    const currentText = capture("nested-describes.txt");
    const current = parsed(currentText);

    await fixture.write("src/session.test.ts", sourceFromCodeFrame(currentText));

    const result = await retrieveFailures(
      {
        comparison: compareCaptureDetail(snapshot(baseline), snapshot(current)),
        record: current,
        ctx: contextFor(fixture.root),
      },
      { enabled: () => true },
    );

    assert.equal(result.status, "found");
    assert.deepEqual(result.counts, { new: 2, fixed: 5, modified: 0, unchanged: 0 });
    assert.deepEqual(result.comparison, { state: "changed" });

    assert.deepEqual(
      result.anchors.map((anchor) => ({
        identity: anchor.identity,
        change: anchor.change,
        kind: anchor.kind,
        path: anchor.capturedPath,
        line: anchor.line,
        column: anchor.column,
      })),
      [
        {
          identity: "src/session.test.ts > session store > expiry > rejects expired sessions",
          change: "new",
          kind: "test",
          path: "src/session.test.ts",
          line: 6,
          column: 19,
        },
        {
          identity: "src/session.test.ts > session store > rejects unknown sessions",
          change: "new",
          kind: "test",
          path: "src/session.test.ts",
          line: 13,
          column: 22,
        },
      ],
    );

    // The exact bytes at those locations, as the capture's own code frame printed them.
    assert.deepEqual(
      result.spans.map((span) => [span.startLine, span.text]),
      [
        [6, "      expect(401).toBe(400);\n"],
        [13, '    expect("denied").toBe("allowed");\n'],
      ],
    );
    assert.deepEqual(result.stale, []);
    assert.deepEqual(result.unresolved, []);
    assert.deepEqual(result.limits, []);

    // The committed fixture is untouched by the read: nothing writes into the capture.
    assert.equal(capture("nested-describes.txt"), currentText);
  });

  test("with the flag off the same capture derives nothing and reads nothing", async () => {
    const baseline = parsed(capture("failing-5-of-100.txt"));
    const current = parsed(capture("nested-describes.txt"));

    const result = await retrieveFailures(
      {
        comparison: compareCaptureDetail(snapshot(baseline), snapshot(current)),
        // A workspace whose scope grants nothing: a read would appear as an unresolved location.
        ctx: contextFor("/nonexistent-failure-retrieval-integration-root", {
          authorizedScope: { readRoots: [], allowedTools: ["read"], policyVersion: "integration-off" },
        }),
        record: current,
      },
      { enabled: () => false },
    );

    assert.equal(result.status, "disabled");
    assert.deepEqual(result.anchors, []);
    assert.deepEqual(result.spans, []);
    assert.deepEqual(result.unresolved, []);
    assert.deepEqual(result.stale, []);
  });
});
