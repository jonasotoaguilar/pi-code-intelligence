/**
 * Workspace leases around the structural provider (W02).
 *
 * The provider takes the workspace lease before the operations that mutate an index
 * (`synchronize` and the lazy warm-up), renews it between bounded steps and always
 * releases it, including on timeout, cancellation and spawn failure. A live lease held
 * by another owner degrades the answer honestly instead of running a second writer.
 */

import assert from "node:assert/strict";
import { lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { StorageScope, WorkspaceLeaseRepository } from "../../../contracts/ports.ts";
import { createCodegraphProvider, type CodegraphProviderOptions } from "../../../lib/providers/codegraph.ts";
import {
  makeTempRoot,
  openTestStores,
  registerTestScope,
  removeTempRoot,
  type TempRoot,
  type TestStores,
} from "../storage/support.ts";
import {
  commandResult,
  contextFor as unitContextFor,
  makeTempTree,
  scriptedRunner,
  type ContextOptions,
  type ScriptedRunner,
} from "../workspace/support.ts";
import { CODEGRAPH_STORE_ENV } from "../../../lib/workspace/codegraph-store.ts";

const leaseStoreRoot = mkdtempSync(join(tmpdir(), "pi-cg-lease-store-"));
const previousLeaseStore = process.env[CODEGRAPH_STORE_ENV];
process.env[CODEGRAPH_STORE_ENV] = leaseStoreRoot;
after(() => {
  if (previousLeaseStore === undefined) {
    delete process.env[CODEGRAPH_STORE_ENV];
  } else {
    process.env[CODEGRAPH_STORE_ENV] = previousLeaseStore;
  }
  rmSync(leaseStoreRoot, { recursive: true, force: true });
});

let statusProjectPath = "/tmp/project";
function contextFor(root: string, options: ContextOptions = {}) {
  statusProjectPath = root;
  const indexPath = join(root, ".codegraph");
  let entry;
  try {
    entry = lstatSync(indexPath);
  } catch {
    entry = undefined;
  }
  if (entry === undefined) {
    mkdirSync(indexPath, { recursive: true });
  }
  return unitContextFor(root, options);
}

const FORMAT = `export function report(cents: number): string {
  return (cents / 100).toFixed(2);
}
`;

const WORKSPACE_ID = "ws-unit";
const SESSION_ID = "session-unit";
const BRANCH_ID = "branch-unit";

interface StatusInit {
  initialized?: boolean;
  pending?: { added: number; modified: number; removed: number };
  state?: string;
  rebuildInProgress?: boolean;
}

function statusPayload(init: StatusInit = {}): string {
  return JSON.stringify({
    initialized: init.initialized ?? true,
    version: "1.6.5",
    projectPath: statusProjectPath,
    lastIndexed: "2026-01-01T00:00:00.000Z",
    fileCount: 1,
    nodeCount: 2,
    edgeCount: 1,
    languages: ["typescript"],
    pendingChanges: init.pending ?? { added: 0, modified: 0, removed: 0 },
    rebuildInProgress: init.rebuildInProgress ?? false,
    index: {
      builtWithVersion: "1.6.5",
      state: init.state ?? "complete",
      reindexRecommended: false,
      filesWithParseErrors: 0,
      filesNeedingReindex: 0,
    },
  });
}

type Verb = "status" | "query" | "sync" | "init";

/** Answers each CLI verb from a mutable table and records the exact calls. */
function cliRunner(answers: Partial<Record<Verb, () => ReturnType<typeof commandResult>>>): ScriptedRunner {
  return scriptedRunner((_command, request) => {
    const [verb] = request.args;
    const answer = verb === undefined ? undefined : answers[verb as Verb];
    if (answer === undefined) {
      throw new Error(`unexpected codegraph call: ${request.args.join(" ")}`);
    }
    return answer();
  });
}

function verbs(runner: ScriptedRunner): readonly unknown[] {
  return runner.calls.map((call) => call.request.args[0]);
}

/** Counts renewals while delegating to the real repository, so renewal is observable. */
interface CountingLeases extends WorkspaceLeaseRepository {
  renewals: number;
}

function countingLeases(repository: WorkspaceLeaseRepository): CountingLeases {
  return {
    renewals: 0,
    acquire: (scope, request) => repository.acquire(scope, request),
    renew(scope, request) {
      this.renewals += 1;
      return repository.renew(scope, request);
    },
    release: (scope, request) => repository.release(scope, request),
    byWorkspace: (scope, workspaceId) => repository.byWorkspace(scope, workspaceId),
    sweep: (now) => repository.sweep(now),
  };
}

interface LeaseFixture {
  readonly root: TempRoot;
  readonly stores: TestStores;
  readonly leases: CountingLeases;
  readonly scope: StorageScope;
  providerOptions(): CodegraphProviderOptions;
}

/** A store with the call's workspace and session, plus a second owner in the same workspace. */
function leaseFixture(t: { after(fn: () => void): void }): LeaseFixture {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());
  const scope = registerTestScope(stores, {
    workspaceId: WORKSPACE_ID,
    sessionId: SESSION_ID,
    branchId: BRANCH_ID,
  });
  registerTestScope(stores, { workspaceId: WORKSPACE_ID, sessionId: "session-other", branchId: BRANCH_ID });
  const leases = countingLeases(stores.leases);
  const scoped: StorageScope = { workspaceId: scope.workspaceId, sessionId: scope.sessionId };
  return {
    root,
    stores,
    leases,
    scope: scoped,
    providerOptions(): CodegraphProviderOptions {
      return { lease: { repository: leases, processId: "pid-test", ttlMs: 60_000 } };
    },
  };
}

/** Takes the workspace lease for another live owner, as a concurrent process would. */
function takeForeignLease(fixture: LeaseFixture, now = new Date().toISOString()): void {
  const acquired = fixture.stores.leases.acquire(
    { workspaceId: WORKSPACE_ID, sessionId: "session-other" },
    {
      workspaceId: WORKSPACE_ID,
      owner: { sessionId: "session-other", processId: "pid-other" },
      ttlMs: 60_000,
      now,
    },
  );
  assert.equal(acquired.status, "found");
}

function storedLease(fixture: LeaseFixture): ReturnType<WorkspaceLeaseRepository["byWorkspace"]> {
  return fixture.stores.leases.byWorkspace(fixture.scope, WORKSPACE_ID);
}

test("synchronize holds the workspace lease for the sync and releases it afterwards", async (t) => {
  const fixture = leaseFixture(t);
  const tree = makeTempTree();
  t.after(() => tree.cleanup());
  tree.write("src/format.ts", FORMAT);

  let ownerDuringSync: string | undefined;
  const runner = cliRunner({
    status: () => commandResult({ stdout: statusPayload({ pending: { added: 0, modified: 3, removed: 0 } }) }),
    sync: () => {
      const live = storedLease(fixture);
      ownerDuringSync = live.status === "found" ? live.value.owner.processId : undefined;
      return commandResult({ stdout: "" });
    },
  });
  const provider = createCodegraphProvider({ runner, ...fixture.providerOptions() });

  const outcome = await provider.synchronize(contextFor(tree.root));
  assert.equal(outcome.status, "ok");
  assert.ok(outcome.status === "ok");
  assert.equal(outcome.value.pendingBefore.modified, 3);
  assert.deepEqual(verbs(runner), ["status", "sync", "status"]);
  assert.equal(ownerDuringSync, "pid-test", "the sync runs while this process holds the lease");
  assert.equal(storedLease(fixture).status, "not-found", "the lease is released in finally");
});

test("a live lease held by another owner turns synchronize into an honest refusal", async (t) => {
  const fixture = leaseFixture(t);
  const tree = makeTempTree();
  t.after(() => tree.cleanup());
  tree.write("src/format.ts", FORMAT);
  takeForeignLease(fixture);

  const runner = cliRunner({
    status: () => commandResult({ stdout: statusPayload({ pending: { added: 0, modified: 2, removed: 0 } }) }),
    sync: () => commandResult({ stdout: "" }),
  });
  const provider = createCodegraphProvider({ runner, ...fixture.providerOptions() });

  const outcome = await provider.synchronize(contextFor(tree.root));
  assert.equal(outcome.status, "backend-failure");
  assert.ok(outcome.status === "backend-failure");
  assert.equal(outcome.reason, "lease-held");
  assert.match(outcome.detail, /lease/);
  assert.match(outcome.detail, /2 pending change/, "the refusal reports the state it observed");
  assert.deepEqual(verbs(runner), ["status"], "no concurrent mutation is attempted");

  const held = storedLease(fixture);
  assert.equal(held.status, "found");
  assert.equal(held.status === "found" ? held.value.owner.sessionId : undefined, "session-other");
});

test("a query degrades to status-only evidence while another owner holds the lease", async (t) => {
  const fixture = leaseFixture(t);
  const tree = makeTempTree();
  t.after(() => tree.cleanup());
  tree.write("src/format.ts", FORMAT);
  takeForeignLease(fixture);

  const runner = cliRunner({
    status: () => commandResult({ stdout: statusPayload({ pending: { added: 0, modified: 1, removed: 0 } }) }),
    sync: () => commandResult({ stdout: "" }),
    query: () => commandResult({ stdout: "[]" }),
  });
  const provider = createCodegraphProvider({ runner, ...fixture.providerOptions() });

  const outcome = await provider.search(contextFor(tree.root), { term: "report" });
  assert.equal(outcome.status, "partial");
  assert.ok(outcome.status === "partial");
  assert.ok(
    outcome.limits.includes("sync-skipped:lease-held"),
    `limits must name the skipped sync: ${outcome.limits.join(", ")}`,
  );
  assert.ok(!verbs(runner).includes("sync"), "a dirty index is not synced under a foreign lease");
});

test("the lazy warm-up takes the lease, renews between steps and releases it", async (t) => {
  const fixture = leaseFixture(t);
  const tree = makeTempTree();
  t.after(() => tree.cleanup());
  tree.write("src/format.ts", FORMAT);

  let initialized = false;
  let statusCalls = 0;
  let ownerDuringSync: string | undefined;
  const runner = cliRunner({
    status: () => {
      statusCalls += 1;
      // Missing, then dirty after init, then clean after the sync.
      return commandResult({
        stdout: statusPayload({
          initialized,
          pending: statusCalls === 1 ? { added: 0, modified: 0, removed: 0 } : statusCalls === 2 ? { added: 0, modified: 2, removed: 0 } : { added: 0, modified: 0, removed: 0 },
        }),
      });
    },
    init: () => {
      initialized = true;
      return commandResult({ stdout: "" });
    },
    sync: () => {
      const live = storedLease(fixture);
      ownerDuringSync = live.status === "found" ? live.value.owner.processId : undefined;
      return commandResult({ stdout: "" });
    },
    query: () => commandResult({ stdout: "[]" }),
  });
  const provider = createCodegraphProvider({ ...fixture.providerOptions(), runner, allowLazyIndex: true });

  const outcome = await provider.search(contextFor(tree.root), { term: "report" });
  assert.ok(verbs(runner).includes("init"), "the warm-up initializes the index");
  assert.ok(verbs(runner).includes("sync"), "the warm-up syncs the dirty index under the same lease");
  assert.equal(fixture.leases.renewals, 1, "renewal happens once, between the bounded steps");
  assert.equal(ownerDuringSync, "pid-test");
  assert.equal(storedLease(fixture).status, "not-found");
  assert.notEqual(outcome.status, "backend-failure");
});

test("open reports a foreign warm-up lease as degraded and never initializes", async (t) => {
  const fixture = leaseFixture(t);
  const tree = makeTempTree();
  t.after(() => tree.cleanup());
  tree.write("src/format.ts", FORMAT);
  takeForeignLease(fixture);

  const runner = cliRunner({
    status: () => commandResult({ stdout: statusPayload({ initialized: false }) }),
    init: () => commandResult({ stdout: "" }),
  });
  const provider = createCodegraphProvider({ ...fixture.providerOptions(), runner, allowLazyIndex: true });

  const opened = await provider.open(contextFor(tree.root));
  assert.equal(opened.status, "degraded");
  assert.ok(opened.status === "degraded");
  assert.match(opened.detail, /lease/);
  assert.deepEqual(verbs(runner), ["status"]);
});

test("timeout, cancellation and spawn failure all release the lease", async (t) => {
  const fixture = leaseFixture(t);
  const tree = makeTempTree();
  t.after(() => tree.cleanup());
  tree.write("src/format.ts", FORMAT);

  const cases: readonly {
    readonly label: string;
    readonly sync: () => ReturnType<typeof commandResult>;
    readonly status: string;
  }[] = [
    { label: "timeout", sync: () => commandResult({ exitCode: null, timedOut: true }), status: "timeout" },
    { label: "cancellation", sync: () => commandResult({ exitCode: null, cancelled: true }), status: "cancelled" },
    {
      label: "spawn failure",
      sync: () => commandResult({ exitCode: null, spawnErrorCode: "ENOENT" }),
      status: "backend-failure",
    },
  ];

  for (const scenario of cases) {
    const runner = cliRunner({
      status: () => commandResult({ stdout: statusPayload() }),
      sync: scenario.sync,
    });
    const provider = createCodegraphProvider({ runner, ...fixture.providerOptions() });
    const outcome = await provider.synchronize(contextFor(tree.root, { deadlineMs: 1_000 }));
    assert.equal(outcome.status, scenario.status, `${scenario.label} keeps its own status`);
    assert.equal(storedLease(fixture).status, "not-found", `${scenario.label} releases the lease`);
  }
});

test("without a lease configured synchronize keeps its previous behavior", async (t) => {
  const fixture = leaseFixture(t);
  const tree = makeTempTree();
  t.after(() => tree.cleanup());
  tree.write("src/format.ts", FORMAT);

  let statusCalls = 0;
  const runner = cliRunner({
    status: () => {
      statusCalls += 1;
      return commandResult({
        stdout: statusPayload({
          pending: statusCalls === 1 ? { added: 1, modified: 0, removed: 0 } : { added: 0, modified: 0, removed: 0 },
        }),
      });
    },
    sync: () => commandResult({ stdout: "" }),
  });
  const provider = createCodegraphProvider({ runner });

  const outcome = await provider.synchronize(contextFor(tree.root));
  assert.equal(outcome.status, "ok");
  assert.ok(outcome.status === "ok");
  assert.deepEqual(outcome.value.pendingBefore, { added: 1, modified: 0, removed: 0 });
  assert.deepEqual(outcome.value.pendingAfter, { added: 0, modified: 0, removed: 0 });
  assert.deepEqual(verbs(runner), ["status", "sync", "status"]);
  assert.equal(fixture.leases.renewals, 0);
  assert.equal(storedLease(fixture).status, "not-found");
});
