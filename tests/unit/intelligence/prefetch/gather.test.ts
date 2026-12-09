import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import type { Evidence, EvidenceOutcome } from "../../../../contracts/evidence.ts";
import { DEFAULT_PREFETCH_CAPS } from "../../../../lib/intelligence/prefetch/caps.ts";
import { gatherPrefetch } from "../../../../lib/intelligence/prefetch/gather.ts";
import { composePrefetchEvidence } from "../../../../lib/intelligence/prefetch/evidence.ts";
import { extractPrefetchNames } from "../../../../lib/intelligence/prefetch/extract.ts";
import { contextFor, createFixture, fakeTextual, refTo, sha256, type Fixture } from "../support.ts";

/**
 * The gather behind the prefetch arm: a real fixture workspace (so every location verifies against
 * current bytes), a scripted textual provider that records the queries, and the documented caps.
 */

let fixture: Fixture;
let workspaceId: string;

before(async () => {
  fixture = await createFixture();
  workspaceId = sha256(`workspace:${fixture.root}`);
});

after(async () => {
  await fixture.cleanup();
});

function ctx(overrides: Parameters<typeof contextFor>[1] = {}) {
  return contextFor(fixture.root, overrides);
}

/** One text match whose hash is the file's current bytes, so the pipeline can verify it. */
async function match(relativePath: string, line: number): Promise<Evidence> {
  const contentHash = await fixture.hash(relativePath);
  return {
    id: `match:${relativePath}:${String(line)}`,
    kind: "text-match",
    mode: "literal",
    line,
    preview: "…",
    confidence: "verified",
    freshness: "current",
    provenance: { provider: "ripgrep", operation: "rg --json", revision: contentHash },
    refs: [refTo(workspaceId, contentHash, relativePath, line, line)],
  };
}

/** A textual provider that answers one fixed set of matches, whatever it is asked. */
function textualAnswering(matches: readonly Evidence[], onSearch?: () => void) {
  return fakeTextual((query) => {
    onSearch?.();
    assert.equal(query.mode, "literal");
    const outcome: EvidenceOutcome = {
      status: "ok",
      value: { items: [...matches], completeness: "complete-within-scope", unresolved: [], limits: [] },
    };
    return outcome;
  });
}

test("a named symbol publishes the verified source locations of its search", async () => {
  const provider = textualAnswering([await match("src/session.ts", 9), await match("src/middleware.ts", 4)]);
  const result = await gatherPrefetch(
    { taskText: "Fix `refreshSession` in src/session.ts so the middleware test passes", ctx: ctx() },
    { textual: provider },
  );

  assert.equal(result.status, "found");
  assert.equal(result.queries, 1);
  assert.equal(provider.searches[0]?.pattern, "refreshSession");
  // The location the task named comes first; the rest follow by path and line.
  assert.deepEqual(result.items.map((item) => `${item.relativePath}:${String(item.startLine)}`), [
    "src/session.ts:9",
    "src/middleware.ts:4",
  ]);
  assert.ok(result.text !== undefined);
  assert.match(result.text, /^Prefetched evidence for the names this task uses:$/m);
  assert.match(result.text, / {2}src\/session\.ts:9-9$/m);
  assert.equal(result.bytes, Buffer.byteLength(result.text, "utf8"));
  assert.ok(result.bytes <= DEFAULT_PREFETCH_CAPS.maxBytes);
});

test("only source, contract and test locations are published", async () => {
  const provider = textualAnswering([await match("config/gateway.json", 2)]);
  const result = await gatherPrefetch(
    { taskText: "check `retryBudget` in config/gateway.json", ctx: ctx() },
    { textual: provider },
  );

  assert.equal(result.status, "weak");
  assert.equal(result.items.length, 0);
  assert.equal(result.text, undefined);
  assert.match(result.reason ?? "", /configuration or documentation/);
});

test("a documentation mention alone is weak as well", async () => {
  await fixture.write("docs/notes.md", "# Notes\n\nrefreshSession is documented here.\n");
  const provider = textualAnswering([await match("docs/notes.md", 3)]);
  const result = await gatherPrefetch({ taskText: "look at `refreshSession`", ctx: ctx() }, { textual: provider });
  assert.equal(result.status, "weak");
});

test("an answer with no location is empty, not a failure", async () => {
  const result = await gatherPrefetch(
    { taskText: "look at `refreshSession`", ctx: ctx() },
    { textual: fakeTextual() },
  );
  assert.equal(result.status, "empty");
  assert.match(result.reason ?? "", /no provider returned a location/);
});

test("a task that names nothing reaches no provider", async () => {
  let searched = 0;
  const provider = textualAnswering([await match("src/session.ts", 9)], () => {
    searched += 1;
  });
  const result = await gatherPrefetch(
    { taskText: "please make the failing test pass", ctx: ctx() },
    { textual: provider },
  );
  assert.equal(result.status, "nothing-named");
  assert.equal(result.queries, 0);
  assert.equal(searched, 0);
});

test("a task that names only paths reaches no provider either", async () => {
  let searched = 0;
  const provider = textualAnswering([await match("src/session.ts", 9)], () => {
    searched += 1;
  });
  const result = await gatherPrefetch(
    { taskText: "edit src/session.ts and src/middleware.ts", ctx: ctx() },
    { textual: provider },
  );
  assert.equal(result.status, "path-only");
  assert.equal(result.queries, 0);
  assert.equal(searched, 0);
});

test("the number of provider queries is bounded, whatever the task names", async () => {
  const provider = textualAnswering([await match("src/session.ts", 9)]);
  const result = await gatherPrefetch(
    { taskText: "check first_one second_two third_three fourth_four fifth_five", ctx: ctx() },
    { textual: provider, caps: { maxQueries: 2 } },
  );
  assert.equal(result.queries, 2);
  assert.equal(provider.searches.length, 2);
  assert.deepEqual(provider.searches.map((query) => query.pattern), ["first_one", "second_two"]);
});

test("a provider that cannot answer is a failure, not an empty result", async () => {
  const provider = fakeTextual(() => ({
    status: "backend-failure",
    reason: "missing-backend",
    detail: "rg is not installed",
  }));
  const result = await gatherPrefetch({ taskText: "look at `refreshSession`", ctx: ctx() }, { textual: provider });
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /ripgrep is unavailable: backend failure \(missing-backend\)/);
});

test("an arm with no provider is a failure, and says which one is missing", async () => {
  const result = await gatherPrefetch({ taskText: "look at `refreshSession`", ctx: ctx() }, {});
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /no textual provider is composed/);
});

test("the wall clock bounds the gather", async () => {
  let clock = 0;
  const provider = textualAnswering([await match("src/session.ts", 9)]);
  const result = await gatherPrefetch(
    { taskText: "first_one second_two", ctx: ctx({ deadlineMs: 50 }) },
    { textual: provider, now: () => (clock += 60) },
  );
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /did not finish inside 50 ms/);
  assert.equal(provider.searches.length, 0);
});

test("an aborted request gathers nothing", async () => {
  const controller = new AbortController();
  controller.abort();
  const provider = textualAnswering([await match("src/session.ts", 9)]);
  const result = await gatherPrefetch(
    { taskText: "look at `refreshSession`", ctx: ctx({ signal: controller.signal }) },
    { textual: provider },
  );
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /cancelled/);
});

test("the item bound drops the overflow and states it instead of showing more", async () => {
  const matches = [
    await match("src/session.ts", 1),
    await match("src/session.ts", 6),
    await match("src/session.ts", 9),
    await match("src/middleware.ts", 4),
  ];
  const result = await gatherPrefetch(
    { taskText: "look at `refreshSession`", ctx: ctx() },
    { textual: textualAnswering(matches), caps: { maxItems: 2 } },
  );
  assert.equal(result.status, "found");
  assert.equal(result.items.length, 2);
  assert.match(result.text ?? "", /… 2 more locations omitted by the prefetch bound/);
});

test("the byte bound drops whole locations and never emits a partial one", async () => {
  const matches = [
    await match("src/session.ts", 1),
    await match("src/session.ts", 6),
    await match("src/session.ts", 9),
  ];
  const result = await gatherPrefetch(
    { taskText: "look at `refreshSession`", ctx: ctx() },
    { textual: textualAnswering(matches), caps: { maxBytes: 120 } },
  );
  assert.equal(result.status, "found");
  assert.ok(result.bytes <= 120);
  for (const line of (result.text ?? "").split("\n").slice(1)) {
    if (line.includes("omitted")) {
      continue;
    }
    assert.match(line, /^ {2}src\/.+:\d+-\d+$/);
  }
});

test("with a byte bound that fits no location, nothing is published", async () => {
  const result = await gatherPrefetch(
    { taskText: "look at `refreshSession`", ctx: ctx() },
    { textual: textualAnswering([await match("src/session.ts", 9)]), caps: { maxBytes: 10 } },
  );
  assert.equal(result.status, "empty");
  assert.match(result.reason ?? "", /did not fit the 10-byte prefetch bound/);
});

test("the same evidence renders the same bytes every time", async () => {
  const matches = [await match("src/session.ts", 9), await match("src/middleware.ts", 4)];
  const results = await Promise.all(
    [0, 1].map(() =>
      gatherPrefetch(
        { taskText: "look at `refreshSession`", ctx: ctx() },
        { textual: textualAnswering(matches) },
      ),
    ),
  );
  assert.equal(results[0]?.text, results[1]?.text);
});

test("an unresolved symbol name publishes nothing, and the names are still reported", () => {
  const names = extractPrefetchNames("check `not_a_real_symbol_here`", {});
  const evidence = composePrefetchEvidence([], names, {});
  assert.equal(evidence.status, "empty");
  assert.deepEqual(names.symbols, ["not_a_real_symbol_here"]);
});
