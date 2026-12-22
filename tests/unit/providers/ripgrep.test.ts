/**
 * Ripgrep adapter: `rg --json` parsing with the distinct native outcomes
 * (exit 0 matches, exit 1 no match, exit 2 error), scope checks on the results,
 * and a bounded, cancellable child.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { commandResult, contextFor, makeTempTree, record, scriptedRunner, sha256Hex } from "../workspace/support.ts";
import { createRipgrepProvider } from "../../../lib/providers/ripgrep.ts";

const HANDLERS = `export const ROUTING_CONFIG = {\n  "user.created": "onUserCreated",\n} as const;\n`;

interface MatchInit {
  path?: string;
  line?: number;
  text?: string;
  submatch?: string;
  type?: string;
}

function rgEvent(init: MatchInit = {}): string {
  const text = init.text ?? '  "user.created": "onUserCreated",';
  const submatch = init.submatch ?? "user.created";
  return JSON.stringify({
    type: init.type ?? "match",
    data: {
      path: { text: init.path ?? "src/handlers.ts" },
      lines: { text: `${text}\n` },
      line_number: init.line ?? 2,
      absolute_offset: 0,
      submatches: [{ match: { text: submatch }, start: 2, end: 2 + submatch.length }],
    },
  });
}

const BEGIN = JSON.stringify({ type: "begin", data: { path: { text: "src/handlers.ts" } } });
const END = JSON.stringify({ type: "end", data: { path: { text: "src/handlers.ts" }, stats: {} } });
const SUMMARY = JSON.stringify({
  type: "summary",
  data: { elapsed_total: { secs: 0, nanos: 1 }, stats: { matches: 1, matched_lines: 1, searches: 1 } },
});

function stream(events: readonly string[]): string {
  return [...events, ""].join("\n");
}

test("literal search runs rg with an argument array, `--` before the pattern and an explicit cwd", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/handlers.ts", HANDLERS);
    const runner = scriptedRunner(() =>
      commandResult({ stdout: stream([BEGIN, rgEvent(), END, SUMMARY]) }),
    );
    const provider = createRipgrepProvider({ runner });
    const outcome = await provider.search(contextFor(tree.root), {
      pattern: "user.created",
      mode: "literal",
    });

    assert.equal(outcome.status, "ok");
    assert.ok(outcome.status === "ok");
    assert.equal(outcome.value.items.length, 1);
    const item = record(outcome.value.items[0]);
    assert.equal(item["kind"], "text-match");
    assert.equal(item["mode"], "literal");
    assert.equal(item["freshness"], "current");
    assert.equal(item["confidence"], "verified");
    const refs = item["refs"] as Array<Record<string, unknown>>;
    assert.equal(refs[0]?.["relativePath"], "src/handlers.ts");
    assert.equal(refs[0]?.["startLine"], 2);
    assert.equal(refs[0]?.["contentHash"], sha256Hex(HANDLERS));
    assert.match(String(item["preview"]), /user\.created/);

    const call = runner.calls[0];
    assert.ok(call !== undefined);
    assert.deepEqual(call.request.args, ["--json", "--no-config", "--fixed-strings", "--", "user.created", "."]);
    assert.equal(call.request.cwd, tree.root);
    assert.equal(call.command, "rg");
  } finally {
    tree.cleanup();
  }
});

test("regex search drops --fixed-strings and forwards per-file and case options natively", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "const id = 42;\n");
    const runner = scriptedRunner(() => commandResult({ exitCode: 1 }));
    const provider = createRipgrepProvider({ runner });
    await provider.search(contextFor(tree.root), {
      pattern: "id = \\d+",
      mode: "regex",
      caseSensitive: false,
      maxMatchesPerFile: 3,
    });

    assert.deepEqual(runner.calls[0]?.request.args, [
      "--json",
      "--no-config",
      "--ignore-case",
      "--max-count",
      "3",
      "--",
      "id = \\d+",
      ".",
    ]);
  } finally {
    tree.cleanup();
  }
});

test("a read root below the workspace root becomes the searched path", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "const a = 1;\n");
    const runner = scriptedRunner(() => commandResult({ exitCode: 1 }));
    const provider = createRipgrepProvider({ runner });
    await provider.search(contextFor(tree.root, { readRoots: [tree.path("src")] }), {
      pattern: "a",
      mode: "literal",
    });
    assert.deepEqual(runner.calls[0]?.request.args, ["--json", "--no-config", "--fixed-strings", "--", "a", "src"]);
  } finally {
    tree.cleanup();
  }
});

test("exit 1 is no-matches, never an error", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "const a = 1;\n");
    const provider = createRipgrepProvider({ runner: scriptedRunner(() => commandResult({ exitCode: 1 })) });
    const outcome = await provider.search(contextFor(tree.root), { pattern: "absent", mode: "literal" });

    assert.equal(outcome.status, "no-matches");
    assert.ok(outcome.status === "no-matches");
    assert.deepEqual(outcome.value.items, []);
    assert.equal(outcome.value.completeness, "complete-within-scope");
  } finally {
    tree.cleanup();
  }
});

test("exit 2 is a backend failure and keeps rg's diagnostic", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "const a = 1;\n");
    const provider = createRipgrepProvider({
      runner: scriptedRunner(() => commandResult({ exitCode: 2, stderr: "regex parse error:\n  (unclosed" })),
    });
    const outcome = await provider.search(contextFor(tree.root), { pattern: "(unclosed", mode: "regex" });

    assert.equal(outcome.status, "backend-failure");
    assert.ok(outcome.status === "backend-failure");
    assert.equal(outcome.reason, "exit-failure");
    assert.match(outcome.detail, /regex parse error/);
  } finally {
    tree.cleanup();
  }
});

test("an absent rg is a typed missing backend, not an empty result", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "const a = 1;\n");
    const provider = createRipgrepProvider({
      runner: scriptedRunner(() => commandResult({ exitCode: null, spawnErrorCode: "ENOENT" })),
    });
    const outcome = await provider.search(contextFor(tree.root), { pattern: "a", mode: "literal" });

    assert.equal(outcome.status, "backend-failure");
    assert.ok(outcome.status === "backend-failure");
    assert.equal(outcome.reason, "missing-backend");
    assert.match(outcome.detail, /rg/);
  } finally {
    tree.cleanup();
  }
});

test("unparseable or unknown-shaped JSON is a backend failure, never fabricated empty evidence", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/handlers.ts", HANDLERS);

    const invalidJson = createRipgrepProvider({
      runner: scriptedRunner(() => commandResult({ stdout: '{"type":"match","data":{' })),
    });
    const invalid = await invalidJson.search(contextFor(tree.root), { pattern: "user", mode: "literal" });
    assert.ok(invalid.status === "backend-failure");
    assert.equal(invalid.reason, "invalid-response");

    const unknownShape = createRipgrepProvider({
      runner: scriptedRunner(() =>
        commandResult({ stdout: stream([JSON.stringify({ type: "match", data: { lines: { text: "x\n" } } })]) }),
      ),
    });
    const unknown = await unknownShape.search(contextFor(tree.root), { pattern: "user", mode: "literal" });
    assert.ok(unknown.status === "backend-failure");
    assert.equal(unknown.reason, "invalid-response");
  } finally {
    tree.cleanup();
  }
});

test("a cut match list is reported as partial with the limit that cut it", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/handlers.ts", HANDLERS);
    const provider = createRipgrepProvider({
      runner: scriptedRunner(() => commandResult({ stdout: stream([rgEvent(), rgEvent({ line: 2 })]) })),
      maxMatches: 1,
    });
    const outcome = await provider.search(contextFor(tree.root), { pattern: "user.created", mode: "literal" });

    assert.equal(outcome.status, "partial");
    assert.ok(outcome.status === "partial");
    assert.equal(outcome.value.items.length, 1);
    assert.equal(outcome.value.completeness, "partial");
    assert.ok(outcome.limits.some((limit) => limit.startsWith("match-limit:1")));
  } finally {
    tree.cleanup();
  }
});

test("an explicit maxMatches above the configured default is honored and the limit footer names it", async () => {
  const tree = makeTempTree();
  try {
    const lines = Array.from({ length: 501 }, (_, i) => `needle ${String(i + 1)}`);
    tree.write("src/many.txt", `${lines.join("\n")}\n`);
    const events = lines.map((text, i) => rgEvent({ path: "src/many.txt", line: i + 1, text }));
    const provider = createRipgrepProvider({
      runner: scriptedRunner(() => commandResult({ stdout: stream(events) })),
      maxMatches: 200,
    });
    const outcome = await provider.search(contextFor(tree.root), {
      pattern: "needle",
      mode: "literal",
      maxMatches: 500,
    });

    assert.ok(outcome.status === "partial", outcome.status);
    assert.equal(outcome.value.items.length, 500, "explicit 500 beats the configured default 200");
    assert.equal(outcome.value.completeness, "partial");
    assert.ok(outcome.limits.some((limit) => limit === "match-limit:500"), outcome.limits.join("; "));
    assert.ok(!outcome.limits.some((limit) => limit === "match-limit:200"), "no stale default in the footer");
  } finally {
    tree.cleanup();
  }
});

test("a page request above the contract ceiling reports the effective match limit", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/handlers.ts", HANDLERS);
    const match = rgEvent();
    // Replay one verified line to exercise the bound without a large source fixture.
    const provider = createRipgrepProvider({
      runner: scriptedRunner(() => commandResult({ stdout: stream(Array<string>(10_001).fill(match)) })),
    });
    const outcome = await provider.search(contextFor(tree.root), {
      pattern: "user.created",
      mode: "literal",
      maxMatches: 10_500,
    });

    assert.ok(outcome.status === "partial", outcome.status);
    assert.equal(outcome.value.items.length, 10_000);
    assert.equal(outcome.value.completeness, "partial");
    assert.deepEqual(outcome.limits, ["match-limit:10000"]);
    assert.deepEqual(outcome.value.limits, outcome.limits);
  } finally {
    tree.cleanup();
  }
});

test("the configured default still bounds a query that omits maxMatches", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/handlers.ts", HANDLERS);
    const provider = createRipgrepProvider({
      runner: scriptedRunner(() => commandResult({ stdout: stream([rgEvent(), rgEvent({ line: 2 })]) })),
      maxMatches: 1,
    });
    const outcome = await provider.search(contextFor(tree.root), { pattern: "user.created", mode: "literal" });
    assert.ok(outcome.status === "partial");
    assert.equal(outcome.value.items.length, 1);
    assert.ok(outcome.limits.some((limit) => limit.startsWith("match-limit:1")));
  } finally {
    tree.cleanup();
  }
});

test("truncated output keeps the complete events and says the stream was cut", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/handlers.ts", HANDLERS);
    const tail = '{"type":"match","data":{"path":{"text":"src/ha';
    const provider = createRipgrepProvider({
      runner: scriptedRunner(() => commandResult({ stdout: `${rgEvent()}\n${tail}`, truncated: true })),
    });
    const outcome = await provider.search(contextFor(tree.root), { pattern: "user.created", mode: "literal" });

    assert.equal(outcome.status, "partial");
    assert.ok(outcome.status === "partial");
    assert.equal(outcome.value.items.length, 1);
    assert.ok(outcome.limits.some((limit) => limit.startsWith("output-truncated")));
  } finally {
    tree.cleanup();
  }
});

test("a match whose line no longer matches current bytes is dropped and reported", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/handlers.ts", HANDLERS);
    const provider = createRipgrepProvider({
      runner: scriptedRunner(() =>
        commandResult({ stdout: stream([rgEvent({ text: '  "user.created": "onUserCreated",  // stale' })]) }),
      ),
    });
    const outcome = await provider.search(contextFor(tree.root), { pattern: "user.created", mode: "literal" });

    assert.equal(outcome.status, "partial", "a stale hit cannot be served as current evidence");
    assert.ok(outcome.status === "partial");
    assert.deepEqual(outcome.value.items, []);
    assert.equal(outcome.value.completeness, "partial");
    assert.ok(outcome.limits.some((limit) => limit.startsWith("stale:")));
  } finally {
    tree.cleanup();
  }
});

test("a match outside the authorized scope is filtered and named as unresolved", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/handlers.ts", HANDLERS);
    const provider = createRipgrepProvider({
      runner: scriptedRunner(() =>
        commandResult({ stdout: stream([rgEvent({ path: "../../etc/passwd", line: 1, text: "root:x" })]) }),
      ),
    });
    const outcome = await provider.search(contextFor(tree.root), { pattern: "root", mode: "literal" });

    assert.ok(outcome.status === "partial");
    assert.deepEqual(outcome.value.items, []);
    assert.equal(outcome.value.unresolved.length, 1);
    assert.match(outcome.value.unresolved[0] ?? "", /path-escape/);
  } finally {
    tree.cleanup();
  }
});

test("cancellation and timeout are reported without a result", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "const a = 1;\n");
    const cancelled = createRipgrepProvider({
      runner: scriptedRunner(() => commandResult({ exitCode: null, cancelled: true })),
    });
    const cancelledOutcome = await cancelled.search(contextFor(tree.root), { pattern: "a", mode: "literal" });
    assert.equal(cancelledOutcome.status, "cancelled");

    const timedOut = createRipgrepProvider({
      runner: scriptedRunner(() => commandResult({ exitCode: null, timedOut: true })),
    });
    const timeoutOutcome = await timedOut.search(contextFor(tree.root, { deadlineMs: 250 }), {
      pattern: "a",
      mode: "literal",
    });
    assert.equal(timeoutOutcome.status, "timeout");
    assert.ok(timeoutOutcome.status === "timeout");
    assert.equal(timeoutOutcome.deadlineMs, 250);
  } finally {
    tree.cleanup();
  }
});

test("an unknown scope is denied before rg is started", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/a.ts", "const a = 1;\n");
    const runner = scriptedRunner(() => commandResult({ exitCode: 1 }));
    const provider = createRipgrepProvider({ runner });
    const outcome = await provider.search(contextFor(tree.root, { readRoots: [] }), { pattern: "a", mode: "literal" });

    assert.equal(outcome.status, "denied");
    assert.ok(outcome.status === "denied");
    assert.equal(outcome.reason, "unknown-scope");
    assert.equal(runner.calls.length, 0);
  } finally {
    tree.cleanup();
  }
});

test("capabilities describe the observed rg surface", () => {
  const provider = createRipgrepProvider({ runner: scriptedRunner(() => commandResult()) });
  assert.deepEqual(provider.capabilities(), { literal: true, regex: true, cancellation: true });
});
