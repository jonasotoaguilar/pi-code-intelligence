/**
 * S57 / F04: recall session-store ownership and lifecycle against the
 * production session blob store (`lib/context/recall/session-store.ts`)
 * and the composed recall runtime (`lib/pi/recall/runtime.ts`).
 *
 * Scenarios:
 *  1. Two store handles on the same workspace+session (two instances):
 *     A writes a blob, B opens and tries to close/purge, A can still
 *     read its blob — one instance's shutdown must never delete a live
 *     peer's data.
 *  2. A session with an old marker but a LIVE lease is not swept; a
 *     session whose lease has expired (crashed owner) IS swept.
 *  3. Resume after a normal close: data survives with `retainRaw` on
 *     and is gone (reported `expired`) with it off.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

import { DEFAULT_CONFIG, type Config } from "../../contracts/config.ts";
import type { StorageScope } from "../../contracts/ports.ts";
import { createSessionBlobStore, sessionDirectory, SESSION_MARKER } from "../../lib/context/recall/session-store.ts";
import { sha256Hex } from "../../lib/storage/hash.ts";
import { openRecallRuntime } from "../../lib/pi/recall/runtime.ts";

const roots: string[] = [];
const MAX = 64 * 1024 * 1024;
const SCOPE: StorageScope = { workspaceId: "ws-recall-concurrency", sessionId: "session-shared" };

after(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function blob(text: string): { contentHash: string; bytes: Uint8Array } {
  const bytes = new TextEncoder().encode(text);
  return { contentHash: sha256Hex(bytes), bytes };
}

function leaseFiles(scopeDir: string): string[] {
  const dir = join(scopeDir, "owners");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => n.endsWith(".lease.json")).map((n) => join(dir, n));
}

function ageMarker(scopeDir: string, ageMs: number): void {
  const when = new Date(Date.now() - ageMs);
  utimesSync(join(scopeDir, SESSION_MARKER), when, when);
}

function expireLeases(scopeDir: string): void {
  const past = new Date(Date.now() - 60_000).toISOString();
  for (const file of leaseFiles(scopeDir)) {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    parsed["expiresAt"] = past;
    writeFileSync(file, JSON.stringify(parsed), "utf8");
  }
}

describe("recall session-store concurrency (S57/F04)", () => {
  test("two handles on one workspace+session: B's purge cannot delete A's blob", () => {
    const root = tempRoot("pi-recall-two-handles-");
    const a = createSessionBlobStore({ root, maxStoreBytes: MAX, leaseTtlMs: 60_000 });
    const b = createSessionBlobStore({ root, maxStoreBytes: MAX, leaseTtlMs: 60_000 });

    assert.equal(a.open(SCOPE).status, "opened");
    assert.equal(a.heartbeat(SCOPE), true, "A must hold a live lease");
    const input = blob("blob written by instance A\n");
    assert.equal(a.put(SCOPE, input).status, "stored");

    // B opens the same scope (a second instance of the same session) and
    // shuts down: its purge/close must not delete A's live data.
    assert.equal(b.open(SCOPE).status, "opened");
    assert.equal(b.heartbeat(SCOPE), true, "B must hold its own live lease");
    const purged = b.purge(SCOPE);
    assert.equal(purged.deletedDirectories, 0,
      "B purged the shared session directory while A's lease is live");

    const stillThere = a.get(SCOPE, input.contentHash);
    assert.equal(stillThere.status, "found", `A lost its blob after B's purge: ${JSON.stringify(stillThere)}`);
    assert.ok(stillThere.status === "found");
    assert.deepEqual([...stillThere.value.bytes], [...input.bytes]);

    // B releasing its own lease also leaves A's data intact.
    b.release(SCOPE);
    assert.equal(a.get(SCOPE, input.contentHash).status, "found");
    a.release(SCOPE);
  });

  test("old marker with a live lease is not swept; expired lease (crashed owner) is swept", () => {
    const root = tempRoot("pi-recall-sweep-");
    const live = createSessionBlobStore({ root, maxStoreBytes: MAX, leaseTtlMs: 60_000, staleSessionMs: 1_000 });
    const dead = createSessionBlobStore({ root, maxStoreBytes: MAX, leaseTtlMs: 60_000, staleSessionMs: 1_000 });
    const sweeper = createSessionBlobStore({ root, maxStoreBytes: MAX, leaseTtlMs: 60_000 });

    const liveScope: StorageScope = { workspaceId: "ws-recall-concurrency", sessionId: "session-live" };
    const deadScope: StorageScope = { workspaceId: "ws-recall-concurrency", sessionId: "session-crashed" };

    // Live session: marker aged far beyond the stale threshold, but the
    // heartbeat lease is fresh — the lease, not the marker, decides.
    assert.equal(live.open(liveScope).status, "opened");
    assert.equal(live.heartbeat(liveScope), true);
    const liveBytes = blob("live session payload\n");
    assert.equal(live.put(liveScope, liveBytes).status, "stored");
    ageMarker(sessionDirectory(root, liveScope), 2 * 3_600_000);

    // Crashed session: marker old AND lease expired.
    assert.equal(dead.open(deadScope).status, "opened");
    assert.equal(dead.heartbeat(deadScope), true);
    const deadBytes = blob("crashed session payload\n");
    assert.equal(dead.put(deadScope, deadBytes).status, "stored");
    const deadDir = sessionDirectory(root, deadScope);
    expireLeases(deadDir);
    ageMarker(deadDir, 2 * 3_600_000);

    const report = sweeper.sweep();
    assert.ok(report.deletedSessions >= 1, `sweep deleted nothing: ${JSON.stringify(report)}`);
    assert.equal(existsSync(sessionDirectory(root, liveScope)), true,
      "sweep deleted a session whose lease is still live (old marker alone does not prove death)");
    assert.equal(live.get(liveScope, liveBytes.contentHash).status, "found",
      "live session lost its blob to another instance's sweep");
    assert.equal(existsSync(deadDir), false,
      "sweep kept a crashed session whose lease and marker are both expired");
    assert.equal(dead.get(deadScope, deadBytes.contentHash).status, "not-found");
  });

  test("resume after a normal close keeps the data with retainRaw on", async () => {
    const agentDir = tempRoot("pi-recall-resume-on-");
    const configFor = (retainRaw: boolean): Config =>
      ({ ...structuredClone(DEFAULT_CONFIG), output: { ...DEFAULT_CONFIG.output, retainRaw } }) as Config;
    const fixedRandom = (seed: number) => () => Uint8Array.of(seed, seed + 1, seed + 2, seed + 3);
    const open = (retainRaw: boolean, randomSeed: number) => openRecallRuntime({
      agentDir,
      cwd: join(agentDir, "project"),
      sessionId: "session-resume",
      branchId: "branch-1",
      config: configFor(retainRaw),
      random: fixedRandom(randomSeed),
    });

    const first = await open(true, 11);
    assert.equal(first.status, "opened");
    assert.ok(first.status === "opened");
    const captured = first.runtime.service.capture({
      branchId: "branch-1",
      callId: "call-resume-on",
      toolName: "bash",
      command: "seq 1 2",
      outputText: "1\n2\n",
      exitCode: 0,
      captureLevel: "host-received",
      completeness: "complete",
    });
    assert.equal(captured.status, "captured");
    first.runtime.close();

    const second = await open(true, 12);
    assert.equal(second.status, "opened");
    assert.ok(second.status === "opened");
    try {
      const recalled = second.runtime.service.recall({ id: captured.id });
      assert.equal(recalled.status, "found",
        `retained bytes were not readable after a normal close + resume: ${JSON.stringify(recalled)}`);
      assert.ok(recalled.status === "found");
      assert.deepEqual(recalled.lines, [
        { number: 1, text: "1" },
        { number: 2, text: "2" },
      ]);
    } finally {
      second.runtime.close();
    }
  });

  test("resume after a normal close drops the data with retainRaw off", async () => {
    const agentDir = tempRoot("pi-recall-resume-off-");
    const configFor = (retainRaw: boolean): Config =>
      ({ ...structuredClone(DEFAULT_CONFIG), output: { ...DEFAULT_CONFIG.output, retainRaw } }) as Config;
    const fixedRandom = (seed: number) => () => Uint8Array.of(seed, seed + 1, seed + 2, seed + 3);
    const open = (retainRaw: boolean, randomSeed: number) => openRecallRuntime({
      agentDir,
      cwd: join(agentDir, "project"),
      sessionId: "session-resume",
      branchId: "branch-1",
      config: configFor(retainRaw),
      random: fixedRandom(randomSeed),
    });

    const first = await open(false, 21);
    assert.equal(first.status, "opened");
    assert.ok(first.status === "opened");
    const captured = first.runtime.service.capture({
      branchId: "branch-1",
      callId: "call-resume-off",
      toolName: "bash",
      command: "seq 1 2",
      outputText: "1\n2\n",
      exitCode: 0,
      captureLevel: "host-received",
      completeness: "complete",
    });
    assert.equal(captured.status, "captured");
    const sessionDir = sessionDirectory(first.runtime.paths.sessions, first.runtime.scope);
    first.runtime.close();
    assert.equal(existsSync(sessionDir), false, "ephemeral session directory survived a normal close");

    const second = await open(false, 22);
    assert.equal(second.status, "opened");
    assert.ok(second.status === "opened");
    try {
      const recalled = second.runtime.service.recall({ id: captured.id });
      assert.equal(recalled.status, "expired",
        `bytes captured with retainRaw off were still served after resume: ${JSON.stringify(recalled)}`);
    } finally {
      second.runtime.close();
    }
  });
});
