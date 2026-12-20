/**
 * CodeGraph freshness keeper (T1 S1–S4): the touched-root registry and its
 * safety gate. Each Pi session/process owns one registry; one registry holds
 * at most one official `serve --mcp` proxy child per canonical root, so two
 * sessions on one root attach two proxies to the one official daemon and
 * closing one never touches the other (or the daemon pid).
 */

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import type { WorkspaceIdentity } from "../../../contracts/workspace.ts";
import type { CodegraphProxyTransport } from "../../../lib/providers/codegraph-mcp-client.ts";
import {
  CodegraphKeeperRegistry,
  evaluateCodegraphKeeperGate,
} from "../../../lib/providers/codegraph-keeper.ts";

let fakePid = 40_000;

class FakeTransport implements CodegraphProxyTransport {
  readonly pid = fakePid++;
  readonly lines: string[] = [];
  closeCalls = 0;
  exited = false;
  failHandshake = false;
  failPing = false;
  serverVersion = "1.6.7";
  private lineCallbacks: Array<(line: string) => void> = [];
  private exitCallbacks: Array<(code: number | null) => void> = [];

  write(line: string): void {
    this.lines.push(line);
    const message = JSON.parse(line) as { id?: number; method?: string };
    if (message.method === "ping" && !this.failPing) {
      queueMicrotask(() => this.emit({ jsonrpc: "2.0", id: message.id, result: {} }));
    }
    if (message.method === "initialize" && !this.failHandshake) {
      queueMicrotask(() => {
        this.emit({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "codegraph", version: this.serverVersion },
          },
        });
      });
    }
  }

  onLine(callback: (line: string) => void): void {
    this.lineCallbacks.push(callback);
  }

  onExit(callback: (code: number | null) => void): void {
    this.exitCallbacks.push(callback);
  }

  crash(): void {
    this.exited = true;
    for (const callback of this.exitCallbacks) callback(1);
  }

  async close(_graceMs: number): Promise<void> {
    this.closeCalls += 1;
    this.exited = true;
    for (const callback of this.exitCallbacks) callback(0);
  }

  private emit(message: unknown): void {
    for (const callback of this.lineCallbacks) callback(JSON.stringify(message));
  }
}

interface FakeSpawner {
  transports: FakeTransport[];
  failNext: boolean;
  spawner: (request: { root: string; binary: string }) => CodegraphProxyTransport;
}

function fakeSpawner(serverVersion?: string): FakeSpawner {
  const fake: FakeSpawner = {
    transports: [],
    failNext: false,
    spawner: () => {
      const transport = new FakeTransport();
      if (serverVersion !== undefined) transport.serverVersion = serverVersion;
      transport.failHandshake = fake.failNext;
      fake.failNext = false;
      fake.transports.push(transport);
      return transport;
    },
  };
  return fake;
}

function workspace(root: string, gitCommonDir?: string): WorkspaceIdentity {
  return { id: `id:${root}:${gitCommonDir ?? ""}`, root, ...(gitCommonDir === undefined ? {} : { gitCommonDir }) };
}

const MAIN = workspace("/work/main", "/work/main/.git");
const WORKTREE = workspace("/work/linked", "/work/main/.git");
const UNRELATED = workspace("/elsewhere/project", "/elsewhere/project/.git");

test("the gate allows the session root and a same-repo worktree, each with its own index", () => {
  const session = evaluateCodegraphKeeperGate({ workspace: MAIN, sessionWorkspace: MAIN, initialized: false });
  assert.equal(session.allowed, true);
  assert.equal(session.relation, "session");
  assert.equal(session.action, "init-and-keep");

  const linked = evaluateCodegraphKeeperGate({ workspace: WORKTREE, sessionWorkspace: MAIN, initialized: false });
  assert.equal(linked.allowed, true);
  assert.equal(linked.relation, "same-repo");
  // Never the main checkout's index: the worktree root is its own keeper root.
  assert.equal(linked.root, "/work/linked");
});

test("an unrelated untrusted root with no index is refused: no init, no keeper", () => {
  const gate = evaluateCodegraphKeeperGate({ workspace: UNRELATED, sessionWorkspace: MAIN, initialized: false });
  assert.equal(gate.allowed, false);
  assert.equal(gate.relation, "unrelated");
  assert.equal(gate.action, "refuse");
});

test("an unrelated root may keep (never init) an existing index, and init only when trusted", () => {
  const keepOnly = evaluateCodegraphKeeperGate({ workspace: UNRELATED, sessionWorkspace: MAIN, initialized: true });
  assert.equal(keepOnly.allowed, true);
  assert.equal(keepOnly.action, "keep-only");

  const trusted = evaluateCodegraphKeeperGate({
    workspace: UNRELATED,
    sessionWorkspace: MAIN,
    initialized: false,
    trusted: true,
  });
  assert.equal(trusted.allowed, true);
  assert.equal(trusted.action, "init-and-keep");
});

test("sensitive, system, filesystem-root and home roots are always refused", () => {
  for (const root of ["/", "/etc", "/home/someone", "/work/main/.env.d", "/work/repo/.git/hooks"]) {
    const gate = evaluateCodegraphKeeperGate({
      workspace: workspace(root),
      sessionWorkspace: workspace(root),
      initialized: true,
      homeDir: "/home/someone",
    });
    assert.equal(gate.allowed, false, `${root} must be refused`);
    assert.equal(gate.action, "refuse");
  }
});

test("touch dedupes per canonical root inside one registry and spawns one proxy per root", async () => {
  const fake = fakeSpawner();
  const registry = new CodegraphKeeperRegistry({ spawner: fake.spawner });
  try {
    const first = await registry.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true });
    const second = await registry.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true });
    const linked = await registry.touch({ workspace: WORKTREE, sessionWorkspace: MAIN, initialized: true });
    assert.equal(first.status, "attached");
    assert.equal(second.status, "attached");
    assert.equal(linked.status, "attached");
    assert.equal(fake.transports.length, 2, "one proxy for main, one for the linked worktree");
    // The handshake is the minimal MCP initialize exchange.
    const written = fake.transports[0]?.lines.map((line) => JSON.parse(line) as { method?: string }) ?? [];
    assert.deepEqual(written.slice(0, 2).map((m) => m.method), ["initialize", "notifications/initialized"]);
    assert.ok(written.slice(2).every((m) => m.method === "ping"), "repeat touches verify daemon liveness by ping");
    assert.ok((fake.transports[0]?.lines[1] ?? "").includes("notifications/initialized"));
  } finally {
    await registry.closeAll();
  }
});

test("two registries on one root attach two proxies; closing one leaves the other alive", async () => {
  const fakeA = fakeSpawner();
  const fakeB = fakeSpawner();
  const parent = new CodegraphKeeperRegistry({ spawner: fakeA.spawner });
  const child = new CodegraphKeeperRegistry({ spawner: fakeB.spawner });
  try {
    await parent.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true });
    await child.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true });
    assert.equal(fakeA.transports.length, 1);
    assert.equal(fakeB.transports.length, 1);
    await child.closeAll();
    assert.equal(fakeB.transports[0]?.closeCalls, 1, "child closes only its own proxy child");
    assert.equal(fakeA.transports[0]?.closeCalls, 0, "parent proxy is untouched by the child shutdown");
    assert.equal(parent.isAttached(MAIN.root), true, "the parent session stays attached to the shared daemon");
  } finally {
    await parent.closeAll();
    await child.closeAll();
  }
});

test("parent and child on different roots each hold their own proxy and index", async () => {
  const fake = fakeSpawner();
  const parent = new CodegraphKeeperRegistry({ spawner: fake.spawner });
  const child = new CodegraphKeeperRegistry({ spawner: fake.spawner });
  try {
    await parent.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true });
    await child.touch({ workspace: WORKTREE, sessionWorkspace: WORKTREE, initialized: true });
    assert.equal(fake.transports.length, 2);
    assert.equal(parent.isAttached(WORKTREE.root), false);
    assert.equal(child.isAttached(MAIN.root), false);
    await child.closeAll();
    assert.equal(fake.transports[0]?.closeCalls, 0);
    assert.equal(parent.snapshot().length, 1, "the dropped child root leaves the parent registry untouched");
  } finally {
    await parent.closeAll();
    await child.closeAll();
  }
});

test("a crashed proxy is detached without disk cleanup and the next touch respawns our child", async () => {
  const fake = fakeSpawner();
  const registry = new CodegraphKeeperRegistry({ spawner: fake.spawner });
  try {
    await registry.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true });
    fake.transports[0]?.crash();
    assert.equal(registry.isAttached(MAIN.root), false);
    const again = await registry.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true });
    assert.equal(again.status, "attached");
    assert.equal(fake.transports.length, 2, "a fresh proxy child replaces the crashed one");
    assert.equal(fake.transports[1]?.pid !== fake.transports[0]?.pid, true);
  } finally {
    await registry.closeAll();
  }
});

test("a refused root spawns nothing and is recorded for diagnostics", async () => {
  const fake = fakeSpawner();
  const registry = new CodegraphKeeperRegistry({ spawner: fake.spawner });
  try {
    const refused = await registry.touch({ workspace: UNRELATED, sessionWorkspace: MAIN, initialized: false });
    assert.equal(refused.status, "refused");
    assert.equal(fake.transports.length, 0);
    assert.equal(registry.snapshot()[0]?.status, "refused");
  } finally {
    await registry.closeAll();
  }
});

test("a spawn failure degrades without throwing and retries on a later touch", async () => {
  const fake = fakeSpawner();
  fake.failNext = true;
  const registry = new CodegraphKeeperRegistry({ spawner: fake.spawner, handshakeTimeoutMs: 50, retryAfterMs: 0 });
  try {
    const degraded = await registry.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true });
    assert.equal(degraded.status, "degraded");
    assert.match(degraded.error ?? "", /timed out|exit/);
    const recovered = await registry.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true });
    assert.equal(recovered.status, "attached");
    assert.equal(fake.transports.length, 2);
    assert.equal(fake.transports[0]?.closeCalls, 1, "the failed handshake closes only our own child");
  } finally {
    await registry.closeAll();
  }
});

test("reset closes only this root's proxy so a reindex can respawn it (daemon fallback)", async () => {
  const fake = fakeSpawner();
  const registry = new CodegraphKeeperRegistry({ spawner: fake.spawner });
  try {
    await registry.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true });
    await registry.touch({ workspace: WORKTREE, sessionWorkspace: MAIN, initialized: true });
    await registry.reset(MAIN.root);
    assert.equal(fake.transports[0]?.closeCalls, 1, "the reindexed root's proxy is closed");
    assert.equal(fake.transports[1]?.closeCalls, 0, "the other root's proxy survives");
    const respawned = await registry.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true });
    assert.equal(respawned.status, "attached");
    assert.equal(fake.transports.length, 3);
  } finally {
    await registry.closeAll();
  }
});

test("the registry is bounded: the least-recent root is evicted (its proxy closed) at maxRoots", async () => {
  const fake = fakeSpawner();
  const registry = new CodegraphKeeperRegistry({ spawner: fake.spawner, maxRoots: 2 });
  try {
    const third = workspace("/work/third", "/work/main/.git");
    await registry.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true });
    await registry.touch({ workspace: WORKTREE, sessionWorkspace: MAIN, initialized: true });
    await registry.touch({ workspace: third, sessionWorkspace: MAIN, initialized: true });
    assert.equal(registry.snapshot().length, 2);
    assert.equal(fake.transports[0]?.closeCalls, 1, "the evicted root's proxy is closed");
    assert.equal(registry.isAttached(MAIN.root), false);
    assert.equal(registry.isAttached(join("/work", "third")), true);
  } finally {
    await registry.closeAll();
  }
});

test("concurrent touches of one root coalesce into a single spawn", async () => {
  const fake = fakeSpawner();
  const registry = new CodegraphKeeperRegistry({ spawner: fake.spawner, handshakeTimeoutMs: 500 });
  try {
    const results = await Promise.all([
      registry.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true }),
      registry.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true }),
      registry.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true }),
    ]);
    assert.ok(results.every((r) => r.status === "attached"));
    assert.equal(fake.transports.length, 1);
  } finally {
    await registry.closeAll();
  }
});

test("a proxy reporting a too-old daemon version is closed and degraded, never kept attached", async () => {
  const fake = fakeSpawner("1.0.0");
  const registry = new CodegraphKeeperRegistry({ spawner: fake.spawner });
  try {
    const snapshot = await registry.touch({ workspace: MAIN, sessionWorkspace: MAIN, initialized: true });
    assert.equal(snapshot.status, "degraded");
    assert.match(snapshot.error ?? "", /1\.6\.5|upgrade|version/i);
    assert.equal(fake.transports[0]?.closeCalls, 1, "only our own rejected proxy child is closed");
    assert.equal(registry.isAttached(MAIN.root), false);
  } finally {
    await registry.closeAll();
  }
});

test("unknown session workspace fails closed: no spawn for any root until the session workspace is learned", async () => {
  const fake = fakeSpawner();
  const registry = new CodegraphKeeperRegistry({ spawner: fake.spawner });
  try {
    const sessionRoot = await registry.touch({ workspace: MAIN, initialized: true });
    assert.equal(sessionRoot.status, "refused");
    const unrelated = await registry.touch({ workspace: UNRELATED, initialized: false });
    assert.equal(unrelated.status, "refused");
    assert.equal(fake.transports.length, 0, "nothing spawns while the session workspace is unknown");

    // Once learned, same-repo behavior is preserved and unrelated stays refused.
    registry.setSessionWorkspace(MAIN);
    const linked = await registry.touch({ workspace: WORKTREE, initialized: true });
    assert.equal(linked.status, "attached");
    assert.equal(linked.relation, "same-repo");
    const stillRefused = await registry.touch({ workspace: UNRELATED, initialized: false });
    assert.equal(stillRefused.status, "refused");
    assert.equal(fake.transports.length, 1);
  } finally {
    await registry.closeAll();
  }
});

test("the pure gate refuses when no session workspace is supplied", () => {
  const gate = evaluateCodegraphKeeperGate({ workspace: MAIN, initialized: true });
  assert.equal(gate.allowed, false);
  assert.equal(gate.action, "refuse");
  assert.match(gate.reason ?? "", /not resolved/);
});

test("closeAll seals the registry: later touches spawn nothing and report detached", async () => {
  const fake = fakeSpawner();
  const registry = new CodegraphKeeperRegistry({ spawner: fake.spawner });
  registry.setSessionWorkspace(MAIN);
  try {
    const attached = await registry.touch({ workspace: MAIN, initialized: true });
    assert.equal(attached.status, "attached");
    await registry.closeAll();
    assert.equal(registry.sealed, true);
    assert.deepEqual(registry.snapshot(), []);
    const after = await registry.touch({ workspace: MAIN, initialized: true });
    assert.equal(after.status, "detached");
    assert.match(after.error ?? "", /closed/);
    assert.equal(fake.transports.length, 1, "no new proxy spawns after seal");
    assert.equal(registry.isAttached(MAIN.root), false);
  } finally {
    await registry.closeAll();
  }
});

test("closeAll during an in-flight attach closes that child and never reports attached", async () => {
  const fake = fakeSpawner();
  const registry = new CodegraphKeeperRegistry({ spawner: fake.spawner });
  registry.setSessionWorkspace(MAIN);
  const pending = registry.touch({ workspace: MAIN, initialized: true });
  await registry.closeAll();
  const snapshot = await pending;
  assert.notEqual(snapshot.status, "attached");
  assert.equal(fake.transports.length, 1);
  assert.equal(fake.transports[0]?.closeCalls, 1, "the in-flight proxy is closed exactly once");
  assert.deepEqual(registry.snapshot(), []);
});

test("a proxy that stops answering ping (daemon stopped externally) is closed and respawned on next touch", async () => {
  const fake = fakeSpawner();
  const registry = new CodegraphKeeperRegistry({ spawner: fake.spawner, pingTimeoutMs: 50 });
  registry.setSessionWorkspace(MAIN);
  try {
    const first = await registry.touch({ workspace: MAIN, initialized: true });
    assert.equal(first.status, "attached");
    fake.transports[0]!.failPing = true; // daemon gone, proxy process lingering
    const second = await registry.touch({ workspace: MAIN, initialized: true });
    assert.equal(second.status, "attached");
    assert.equal(fake.transports.length, 2, "a fresh proxy replaces the dead-daemon one");
    assert.equal(fake.transports[0]?.closeCalls, 1, "only the stale own proxy is closed");
    assert.equal(fake.transports[1]?.closeCalls, 0);
    assert.notEqual(second.pid, first.pid);
  } finally {
    await registry.closeAll();
  }
});
