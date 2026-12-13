import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import type { ExecutionOutcome } from "../../../../contracts/results.ts";
import type { OutputRecord } from "../../../../lib/output/adapters/records.ts";
import { compareCaptureDetail, type ComparableSnapshot } from "../../../../lib/output/comparison.ts";
import {
  DEFAULT_MAX_FAILURE_SPANS,
  retrieveFailures,
  type FailureRetrievalResult,
  type FailureRetrievalSettings,
} from "../../../../lib/intelligence/failures/index.ts";
import { contextFor, createFixture, type Fixture } from "../support.ts";

/**
 * E04 requirements 2-4: bounded, authorized retrieval of the exact current source of the failures
 * the comparison called new or modified.
 *
 * Every span goes through the same scope guard and current-byte verification `explore` uses, a
 * span that does not verify is reported stale instead of returned, and nothing here executes a
 * command, a test or a compiler.
 */

const FAILURE_EXECUTION: ExecutionOutcome = { executed: true, status: "failure", exitCode: 1 };

/** The captured source lines of `src/suite-1.test.ts`, as the Vitest capture printed them. */
const SUITE_SOURCE = [
  'import { expect, test } from "vitest";', // 1
  "", // 2
  "interface Response {", // 3
  "  status: number;", // 4
  "}", // 5
  "", // 6
  "function parse(token: string): Response {", // 7
  '  return { status: token === "" ? 200 : 401 };', // 8
  "}", // 9
  "", // 10
  'test("case 1-07 rejects expired sessions", () => {', // 11
  '  const response = { status: 200, body: { user: "guest" } };', // 12
  "  expect(response.status).toBe(401);", // 13
  "});", // 14
  'test("case 1-08 passes", () => { expect(parse("x").status).toBe(401); });', // 15
  "",
].join("\n");

function counts(total: number, passed: number, failed: number) {
  return { total, passed, failed, skipped: 0, todo: 0 };
}

function failure(file: string, name: string, diagnostic: string) {
  return { file, name, diagnostic };
}

type VitestRecord = Extract<OutputRecord, { kind: "vitest" }>;

function vitestRecord(failures: ReturnType<typeof failure>[]): VitestRecord {
  return {
    kind: "vitest",
    tests: counts(failures.length + 1, 1, failures.length),
    files: counts(1, 0, 1),
    failures,
    suiteFailures: [],
    reportedStatus: "fail",
  };
}

function snapshot(record: OutputRecord, overrides: Partial<ComparableSnapshot> = {}): ComparableSnapshot {
  return {
    fingerprint: "operation-1",
    record,
    execution: FAILURE_EXECUTION,
    completeness: "complete",
    exhaustive: true,
    ...overrides,
  };
}

function diagnostic(file: string, line: number, column: number, asserted: string): string {
  return [
    "AssertionError: expected 200 to be 401 // Object.is equality",
    "",
    ` \u276f ${file}:${line}:${column}`,
    `      ${line}|   ${asserted}`,
  ].join("\n");
}

const SUITE_FAILURE = failure(
  "src/suite-1.test.ts",
  "case 1-07 rejects expired sessions",
  diagnostic("src/suite-1.test.ts", 13, 27, "expect(response.status).toBe(401);"),
);

function settings(overrides: Partial<FailureRetrievalSettings> = {}): FailureRetrievalSettings {
  return { enabled: () => true, ...overrides };
}

let fixture: Fixture;

before(async () => {
  fixture = await createFixture();
  await fixture.write("src/suite-1.test.ts", SUITE_SOURCE);
});

after(async () => {
  await fixture.cleanup();
});

async function retrieve(
  current: OutputRecord,
  baseline: OutputRecord,
  overrides: Partial<FailureRetrievalSettings> = {},
  contextOverrides: Parameters<typeof contextFor>[1] = {},
): Promise<FailureRetrievalResult> {
  return await retrieveFailures(
    {
      comparison: compareCaptureDetail(snapshot(baseline), snapshot(current)),
      record: current,
      ctx: contextFor(fixture.root, contextOverrides),
    },
    settings(overrides),
  );
}

describe("failure retrieval: the flag", () => {
  test("with the flag off nothing is derived and nothing is read", async () => {
    const result = await retrieveFailures(
      {
        comparison: compareCaptureDetail(snapshot(vitestRecord([])), snapshot(vitestRecord([SUITE_FAILURE]))),
        record: vitestRecord([SUITE_FAILURE]),
        // A scope that grants no read at all: any read attempt would surface as unresolved.
        ctx: contextFor("/nonexistent-failure-retrieval-root", {
          authorizedScope: { readRoots: [], allowedTools: ["read"], policyVersion: "unit-off" },
        }),
      },
      settings({ enabled: () => false }),
    );

    assert.equal(result.status, "disabled");
    assert.deepEqual(result.anchors, []);
    assert.deepEqual(result.spans, []);
    assert.deepEqual(result.stale, []);
    assert.deepEqual(result.unresolved, []);
    assert.deepEqual(result.limits, []);
    // The comparison was never consulted either.
    assert.equal(result.comparison, undefined);
    assert.equal(result.counts, undefined);
  });
});

describe("failure retrieval: authorized exact source", () => {
  test("a new failure returns the exact current line and the hash it was verified against", async () => {
    const result = await retrieve(vitestRecord([SUITE_FAILURE]), vitestRecord([]));

    assert.equal(result.status, "found");
    assert.equal(result.spans.length, 1);
    const span = result.spans[0];
    assert.equal(span?.identity, "src/suite-1.test.ts > case 1-07 rejects expired sessions");
    assert.equal(span?.change, "new");
    assert.equal(span?.relativePath, "src/suite-1.test.ts");
    assert.equal(span?.startLine, 13);
    assert.equal(span?.endLine, 13);
    assert.equal(span?.column, 27);
    assert.equal(span?.text, "  expect(response.status).toBe(401);\n");
    assert.equal(span?.contentHash, await fixture.hash("src/suite-1.test.ts"));
    assert.deepEqual(result.stale, []);
    assert.deepEqual(result.unresolved, []);
  });

  test("a span the current bytes cannot verify is reported stale, not returned", async () => {
    const shorter = failure(
      "src/short.test.ts",
      "case 9-01 is gone",
      diagnostic("src/short.test.ts", 40, 3, "expect(1).toBe(2);"),
    );
    await fixture.write("src/short.test.ts", "const one = 1;\n");

    const result = await retrieve(vitestRecord([shorter]), vitestRecord([]));

    assert.deepEqual(result.spans, []);
    assert.equal(result.stale.length, 1);
    assert.equal(result.stale[0]?.reason, "range-out-of-bounds");
    assert.equal(result.stale[0]?.relativePath, "src/short.test.ts");
    assert.equal(result.status, "stale");
  });

  test("a failure whose file no longer exists is reported stale", async () => {
    const missing = failure(
      "src/removed.test.ts",
      "case 9-02 is gone",
      diagnostic("src/removed.test.ts", 3, 3, "expect(1).toBe(2);"),
    );

    const result = await retrieve(vitestRecord([missing]), vitestRecord([]));

    assert.deepEqual(result.spans, []);
    assert.equal(result.stale[0]?.reason, "path-missing");
    assert.equal(result.status, "stale");
  });

  test("a location the authorized scope does not grant is reported, never read", async () => {
    const result = await retrieve(vitestRecord([SUITE_FAILURE]), vitestRecord([]), {}, {
      authorizedScope: { readRoots: [], allowedTools: ["read"], policyVersion: "unit-denied" },
    });

    assert.deepEqual(result.spans, []);
    assert.equal(result.status, "empty");
    assert.equal(result.unresolved.length, 1);
    assert.match(result.unresolved[0] ?? "", /src\/suite-1\.test\.ts > case 1-07 rejects expired sessions/u);
  });

  test("a capture whose path lies outside this workspace is reported instead of guessed", async () => {
    const foreign = failure(
      "/workspace/tap3/a.test.mjs",
      "fails",
      ["location: '/workspace/tap3/a.test.mjs:4:1'", "stack: |-", "  TestContext.<anonymous> (file:///workspace/tap3/a.test.mjs:4:30)"].join("\n"),
    );
    const record: OutputRecord = {
      kind: "js-test",
      format: "node-test",
      tests: counts(1, 0, 1),
      failures: [foreign],
      suiteFailures: [],
      reportedStatus: "fail",
    };
    const baseline: OutputRecord = { ...record, failures: [] };

    const result = await retrieve(record, baseline);

    assert.deepEqual(result.spans, []);
    assert.equal(result.unresolved.length, 1);
    assert.match(result.unresolved[0] ?? "", /outside the workspace/u);
  });
});

describe("failure retrieval: the caps, the deadline and cancellation", () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      failure(
        "src/suite-1.test.ts",
        `case 1-${String(index)} fails`,
        diagnostic("src/suite-1.test.ts", 13, 27, "expect(response.status).toBe(401);"),
      ),
    );

  test("the span cap bounds the reads and is reported as a coverage limit", async () => {
    const result = await retrieve(vitestRecord(many(3)), vitestRecord([]), { maxSpans: 1 });

    assert.equal(result.spans.length, 1);
    assert.ok(result.limits.includes("failure-spans-limit:1"));
  });

  test("the default span cap and the anchor cap are documented constants", async () => {
    const result = await retrieve(vitestRecord(many(DEFAULT_MAX_FAILURE_SPANS + 2)), vitestRecord([]));

    assert.equal(result.spans.length, DEFAULT_MAX_FAILURE_SPANS);
    // The anchor cap is the derivation's own bound and reports itself when it bites.
    assert.ok(result.limits.every((limit) => limit.startsWith("failure-")), result.limits.join(","));
  });

  test("the call deadline stops the reads and is reported", async () => {
    let clock = 0;
    const result = await retrieve(vitestRecord([SUITE_FAILURE]), vitestRecord([]), {
      now: () => {
        const value = clock;
        clock += 5_000;
        return value;
      },
    }, { deadlineMs: 1_000 });

    assert.equal(result.status, "timeout");
    assert.deepEqual(result.spans, []);
    assert.ok(result.limits.includes("failure-time-budget:exhausted:1000ms"), result.limits.join(","));
  });

  test("an aborted call retrieves nothing and says it was cancelled", async () => {
    const controller = new AbortController();
    controller.abort();

    const result = await retrieve(vitestRecord([SUITE_FAILURE]), vitestRecord([]), {}, {
      signal: controller.signal,
    });

    assert.equal(result.status, "cancelled");
    assert.deepEqual(result.spans, []);
    assert.deepEqual(result.stale, []);
  });
});

/**
 * What this arm may never quote, whatever the capture printed.
 *
 * The annotation prints the exact current line of a failure, so a path the sensitive-name policy
 * names — and content that does not decode as text — is refused with the same refusal state an
 * unreadable span already uses, instead of being turned into model-visible bytes.
 */

/** A dotenv file name, built by concatenation so no command or path literal names one. */
const DOTENV_NAME = "." + "env";

/** Every name the sensitive-file policy has to refuse, at least one per rule family. */
const SENSITIVE_NAMES = [
  DOTENV_NAME,
  "credentials.json",
  "secrets.yaml",
  "id_rsa",
  "server.pem",
  "deploy.key",
  ".npmrc",
] as const;

/** The line that only exists on disk: the capture never printed it, so it is proof of a leak. */
const SECRET_LINE = "API_TOKEN=marker-value-not-a-real-secret";

function sensitiveFailure(name: string) {
  return failure(name, "config loads", diagnostic(name, 3, 1, "loadConfig();"));
}

/** Bytes no UTF-8 decoder can read as text, at the line the capture names. */
const RAW_BYTES: ReadonlyArray<{ readonly name: string; readonly bytes: readonly number[] }> = [
  { name: "nul", bytes: [0x61, 0x0a, 0x62, 0x0a, 0x63, 0x00, 0x64, 0x0a] },
  { name: "undecodable", bytes: [0x61, 0x0a, 0x62, 0x0a, 0xff, 0xfe, 0x0a] },
];

describe("failure retrieval: what is never quoted", () => {
  test("a failure at any path the sensitive-name policy names is refused, and no byte of it is returned", async () => {
    for (const name of SENSITIVE_NAMES) {
      await fixture.write(name, ["# configuration", "", SECRET_LINE, ""].join("\n"));
      const result = await retrieve(vitestRecord([sensitiveFailure(name)]), vitestRecord([]));
      const serialized = JSON.stringify(result);

      assert.deepEqual(result.spans, [], `${name} produced no source line`);
      assert.equal(result.unresolved.length, 1, `${name}: ${result.unresolved.join(",")}`);
      assert.match(result.unresolved[0] ?? "", /sensitive-path/u, name);
      assert.equal(serialized.includes(SECRET_LINE), false, `${name} quoted the line it withheld`);
      assert.equal(serialized.includes(await fixture.hash(name)), false, `${name} carried a hash of it`);
    }
  });

  test("a sensitive path is refused before it is opened, so it is never reported as missing", async () => {
    // This file does not exist: a read attempt would answer `path-missing`, not this refusal.
    const absent = "config/secrets.yaml";
    const result = await retrieve(vitestRecord([sensitiveFailure(absent)]), vitestRecord([]));

    assert.deepEqual(result.spans, []);
    assert.deepEqual(result.stale, [], "no read was attempted, so nothing can be stale or missing");
    assert.match(result.unresolved[0] ?? "", /sensitive-path/u);
  });

  test("a non-sensitive failure in the same capture is still read exactly as before", async () => {
    const result = await retrieve(
      vitestRecord([sensitiveFailure("secrets.yaml"), SUITE_FAILURE]),
      vitestRecord([]),
    );

    assert.equal(result.spans.length, 1, "the refusal never costs the other span its read");
    const span = result.spans[0];
    assert.equal(span?.identity, "src/suite-1.test.ts > case 1-07 rejects expired sessions");
    assert.equal(span?.relativePath, "src/suite-1.test.ts");
    assert.equal(span?.startLine, 13);
    assert.equal(span?.endLine, 13);
    assert.equal(span?.text, "  expect(response.status).toBe(401);\n");
    assert.equal(span?.contentHash, await fixture.hash("src/suite-1.test.ts"));
    assert.equal(result.unresolved.length, 1);
    assert.match(result.unresolved[0] ?? "", /sensitive-path/u);
  });

  test("a span whose bytes are not UTF-8 text is refused instead of being returned", async () => {
    for (const raw of RAW_BYTES) {
      const relativePath = `src/${raw.name}.test.ts`;
      await writeFile(join(fixture.root, relativePath), Buffer.from(raw.bytes));
      const result = await retrieve(
        vitestRecord([failure(relativePath, "decodes", diagnostic(relativePath, 3, 1, "decode();"))]),
        vitestRecord([]),
      );

      assert.deepEqual(result.spans, [], `${raw.name}: no undecodable text is emitted`);
      assert.equal(result.unresolved.length, 1, `${raw.name}: ${result.unresolved.join(",")}`);
      assert.match(result.unresolved[0] ?? "", /undecodable-source/u, raw.name);
      assert.equal(JSON.stringify(result).includes(await fixture.hash(relativePath)), false, raw.name);
    }
  });

  test("a file whose own bytes are the replacement character is refused too, never risked", async () => {
    // A lenient decode cannot tell this apart from undecodable bytes, so the guard fails closed.
    const relativePath = "src/replacement.test.ts";
    await fixture.write(relativePath, ["one", "two", `three${String.fromCharCode(0xfffd)}four`, ""].join("\n"));
    const result = await retrieve(
      vitestRecord([failure(relativePath, "decodes", diagnostic(relativePath, 3, 1, "decode();"))]),
      vitestRecord([]),
    );

    assert.deepEqual(result.spans, []);
    assert.match(result.unresolved[0] ?? "", /undecodable-source/u);
  });
});

describe("failure retrieval: no execution", () => {
  test("the modules of this slice import no process-spawning or command-running API", async () => {
    const root = new URL("../../../../lib/intelligence/failures/", import.meta.url);
    const modules = ["derive.ts", "paths.ts", "retrieve.ts", "index.ts"];

    for (const module of modules) {
      const source = await readFile(new URL(module, root), "utf8");
      for (const forbidden of ["node:child_process", "child_process", "spawn(", "execFile", "execSync"]) {
        assert.equal(source.includes(forbidden), false, `${module} must not contain ${forbidden}`);
      }
    }
  });
});
