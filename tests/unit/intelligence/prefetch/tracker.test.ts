import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createPrefetchTracker,
  taskKeyOf,
} from "../../../../lib/intelligence/prefetch/tracker.ts";
import { skippedPrefetch } from "../../../../lib/intelligence/prefetch/outcome.ts";

const injected = {
  decision: { status: "injected" as const, items: 2, bytes: 100, text: "evidence" },
  gathers: 1,
  queries: 1,
  reused: false,
};

test("the same task in the same session reuses its decision instead of gathering again", () => {
  const tracker = createPrefetchTracker();
  assert.equal(tracker.reuse("session-a", "fix the runner"), undefined);
  tracker.record("session-a", "fix the runner", injected);

  const reused = tracker.reuse("session-a", "fix the runner");
  assert.ok(reused);
  assert.equal(reused.reused, true);
  assert.equal(reused.gathers, 1);
  assert.deepEqual(reused.decision, injected.decision);
});

test("whitespace alone does not make a new task", () => {
  const tracker = createPrefetchTracker();
  tracker.record("session-a", "fix  the\nrunner", injected);
  assert.ok(tracker.reuse("session-a", " fix the runner "));
  assert.equal(taskKeyOf(" fix  the\nrunner "), "fix the runner");
});

test("a different prompt is a genuinely new task", () => {
  const tracker = createPrefetchTracker();
  tracker.record("session-a", "fix the runner", injected);
  assert.equal(tracker.reuse("session-a", "add a lease"), undefined);
});

test("a different session never reuses another session's decision", () => {
  const tracker = createPrefetchTracker();
  tracker.record("session-a", "fix the runner", injected);
  assert.equal(tracker.reuse("session-b", "fix the runner"), undefined);
});

test("a skip is remembered too: a task that had nothing to prefetch is not retried", () => {
  const tracker = createPrefetchTracker();
  const skipped = skippedPrefetch("nothing-named");
  tracker.record("session-a", "fix the runner", skipped);
  const reused = tracker.reuse("session-a", "fix the runner");
  assert.ok(reused);
  assert.equal(reused.decision.status, "skipped");
  assert.equal(reused.gathers, 0);
});

test("only the newest task is held, so the entry cannot grow with the session", () => {
  const tracker = createPrefetchTracker();
  tracker.record("session-a", "first task", injected);
  tracker.record("session-a", "second task", skippedPrefetch("path-only"));
  assert.equal(tracker.reuse("session-a", "first task"), undefined);
  assert.ok(tracker.reuse("session-a", "second task"));
});

test("a reset drops the task, as a session boundary does", () => {
  const tracker = createPrefetchTracker();
  tracker.record("session-a", "fix the runner", injected);
  tracker.reset();
  assert.equal(tracker.reuse("session-a", "fix the runner"), undefined);
});
