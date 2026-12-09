/**
 * Ripgrep provider integration: the real `rg --json` stream, native exit
 * semantics, scope filtering, two checkouts with the same relative path, an
 * absent backend and a bounded, killed child.
 */

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";

import type { RequestContext } from "../../../contracts/workspace.ts";
import type { EvidenceOutcome } from "../../../contracts/evidence.ts";
import { createCommandRunner } from "../../../lib/providers/exec.ts";
import { createRipgrepProvider } from "../../../lib/providers/ripgrep.ts";
import {
  addWorktree,
  commandAvailable,
  createGitRepo,
  makeEmptyPathDir,
  makeTempDir,
  noProcessesWithin,
  removePath,
  SKIP_RG,
  sha256Text,
  workspaceFor,
  type GitFixture,
  type TempDir,
} from "./support.ts";

const available = await commandAvailable("rg");
const skip = available ? false : SKIP_RG;

const HANDLERS = `import { report as renderReport } from "./format";

export const ROUTING_CONFIG = {
  "user.created": "onUserCreated",
  "user.deleted": "onUserDeleted",
} as const;

export function dispatch(event: string, id: string): string {
  const handler = (ROUTING_CONFIG as Record<string, string>)[event];
  return handler === undefined ? "no-handler" : renderReport(1) + id;
}
`;

const NOTES = `# Deploy notes\n\nSet PIPELINE_TOKEN_SCOPE=read-only before the first run.\n`;

let fixture: TempDir | undefined;
let repo: GitFixture | undefined;
let otherWorktree: string | undefined;

function contextFor(root: string, readRoots?: readonly string[], signal?: AbortSignal): RequestContext {
  return {
    workspace: workspaceFor(root),
    sessionId: "session-it",
    branchId: "branch-it",
    callId: "call-it",
    role: "worker",
    modelProfile: "universal",
    authorizedScope: { readRoots: [...(readRoots ?? [root])], allowedTools: ["read", "grep"], policyVersion: "it-1" },
    deadlineMs: 10_000,
    signal: signal ?? new AbortController().signal,
  };
}

before(async () => {
  if (!available) {
    return;
  }
  fixture = makeTempDir("pi-ci-rg-");
  fixture.write("src/handlers.ts", HANDLERS);
  fixture.write("docs/notes.md", NOTES);
});

after(() => {
  fixture?.cleanup();
  repo?.cleanup();
  if (otherWorktree !== undefined) {
    removePath(otherWorktree);
  }
});

test("a literal config string is evidence even though it is not a symbol", { skip }, async () => {
  assert.ok(fixture !== undefined);
  const provider = createRipgrepProvider();
  const outcome = await provider.search(contextFor(fixture.root), { pattern: "user.created", mode: "literal" });

  assert.equal(outcome.status, "ok", JSON.stringify(outcome));
  assert.ok(outcome.status === "ok");
  assert.equal(outcome.value.items.length, 1);
  const item = outcome.value.items[0];
  assert.ok(item !== undefined);
  assert.equal(item.kind, "text-match");
  assert.equal(item.freshness, "current");
  assert.equal(item.refs[0]?.relativePath, "src/handlers.ts");
  assert.equal(item.refs[0]?.contentHash, sha256Text(HANDLERS));
  assert.match(item.kind === "text-match" ? item.preview : "", /user\.created/);
});

test("no match and an invalid pattern are different outcomes", { skip }, async () => {
  assert.ok(fixture !== undefined);
  const provider = createRipgrepProvider();

  const absent = await provider.search(contextFor(fixture.root), { pattern: "definitelyAbsentInFixture", mode: "literal" });
  assert.equal(absent.status, "no-matches");

  const invalid = await provider.search(contextFor(fixture.root), { pattern: "(unclosed", mode: "regex" });
  assert.equal(invalid.status, "backend-failure");
  assert.ok(invalid.status === "backend-failure");
  assert.equal(invalid.reason, "exit-failure");
});

test("a narrower read root bounds the search and reports paths it refuses", { skip }, async () => {
  assert.ok(fixture !== undefined);
  const provider = createRipgrepProvider();
  const scoped = await provider.search(contextFor(fixture.root, [fixture.path("docs")]), {
    pattern: "PIPELINE_TOKEN_SCOPE",
    mode: "literal",
  });
  assert.equal(scoped.status, "ok");
  assert.ok(scoped.status === "ok");
  assert.equal(scoped.value.items[0]?.refs[0]?.relativePath, "docs/notes.md");

  const hidden = await provider.search(contextFor(fixture.root, [fixture.path("docs")]), {
    pattern: "ROUTING_CONFIG",
    mode: "literal",
    paths: ["src/handlers.ts"],
  });
  assert.equal(hidden.status, "denied", "an explicit path outside the read roots cannot be searched");
});

test("two checkouts with the same relative path return only their own content", { skip }, async () => {
  assert.ok(fixture !== undefined);
  repo = await createGitRepo("pi-ci-rg-repo-");
  otherWorktree = await addWorktree(repo, "rg-alpha");

  const primaryRoot = repo.root;
  const secondaryRoot = otherWorktree;
  mkdirSync(dirname(join(primaryRoot, "src/config.ts")), { recursive: true });
  writeFileSync(join(primaryRoot, "src/config.ts"), `export const CONFIG = { token: "primary-token" };\n`);
  mkdirSync(dirname(join(secondaryRoot, "src/config.ts")), { recursive: true });
  writeFileSync(join(secondaryRoot, "src/config.ts"), `export const CONFIG = { token: "secondary-token" };\n`);

  const provider = createRipgrepProvider();
  const [primary, secondary]: [EvidenceOutcome, EvidenceOutcome] = await Promise.all([
    provider.search(contextFor(primaryRoot), { pattern: "token", mode: "literal" }),
    provider.search(contextFor(secondaryRoot), { pattern: "token", mode: "literal" }),
  ]);

  const previewOf = (outcome: EvidenceOutcome): string => {
    assert.ok(outcome.status === "ok", JSON.stringify(outcome));
    const item = outcome.value.items[0];
    assert.ok(item !== undefined && item.kind === "text-match");
    return item.preview;
  };
  assert.match(previewOf(primary), /primary-token/);
  assert.match(previewOf(secondary), /secondary-token/);
  assert.notEqual(
    (primary.status === "ok" ? primary.value.items[0]?.refs[0]?.contentHash : undefined),
    (secondary.status === "ok" ? secondary.value.items[0]?.refs[0]?.contentHash : undefined),
  );
});

test("two concurrent queries against one checkout both answer", { skip }, async () => {
  assert.ok(fixture !== undefined);
  const provider = createRipgrepProvider();
  const [first, second] = await Promise.all([
    provider.search(contextFor(fixture.root), { pattern: "ROUTING_CONFIG", mode: "literal" }),
    provider.search(contextFor(fixture.root), { pattern: "PIPELINE_TOKEN_SCOPE", mode: "literal" }),
  ]);
  assert.equal(first.status, "ok");
  assert.equal(second.status, "ok");
});

test("an absent rg is a missing backend, not an empty result", { skip }, async () => {
  assert.ok(fixture !== undefined);
  const emptyPath = makeEmptyPathDir();
  try {
    const provider = createRipgrepProvider({
      runner: createCommandRunner({ baseEnv: { PATH: emptyPath.root } }),
    });
    const outcome = await provider.search(contextFor(fixture.root), { pattern: "user.created", mode: "literal" });
    assert.equal(outcome.status, "backend-failure");
    assert.ok(outcome.status === "backend-failure");
    assert.equal(outcome.reason, "missing-backend");
  } finally {
    emptyPath.cleanup();
  }
});

test("a deadline kills the child and leaves no process", { skip }, async () => {
  assert.ok(fixture !== undefined);
  const provider = createRipgrepProvider({ timeoutMs: 1 });
  const ctx = contextFor(fixture.root);
  const outcome = await provider.search({ ...ctx, deadlineMs: 1 }, { pattern: "user", mode: "literal" });

  assert.equal(outcome.status, "timeout");
  const leftovers = await noProcessesWithin(fixture.root, 2_000);
  assert.deepEqual(leftovers, [], `timeout left processes behind: ${leftovers.join(" | ")}`);
});

test("an aborted call cancels and leaves no process", { skip }, async () => {
  assert.ok(fixture !== undefined);
  const controller = new AbortController();
  controller.abort();
  const provider = createRipgrepProvider();
  const outcome = await provider.search(contextFor(fixture.root, undefined, controller.signal), {
    pattern: "user",
    mode: "literal",
  });
  assert.equal(outcome.status, "cancelled");
  const leftovers = await noProcessesWithin(fixture.root, 2_000);
  assert.deepEqual(leftovers, [], `cancellation left processes behind: ${leftovers.join(" | ")}`);
});
