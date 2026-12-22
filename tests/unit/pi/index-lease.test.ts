/**
 * Composition-root wiring of the workspace lease (W02).
 *
 * A session with an open store is the only session that can coordinate: `explore`'s structural
 * provider receives that store's `leases` repository plus a stable owner (session id and process
 * id), so a lazy warm-up runs under the lease and a second live owner is refused instead of
 * running a concurrent mutation. Without a store the provider stays unleased, exactly as before.
 *
 * The backend is a fake `codegraph` on PATH, so the mutating step is a real provider call: its
 * `init` records the leases table as it was while the mutation ran.
 */

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, test } from "node:test";

import { registerCodeIntelligence } from "../../../lib/pi/index.ts";
import { CODEGRAPH_STORE_ENV } from "../../../lib/workspace/codegraph-store.ts";
import { createFakeHost, emit, type FakeHost } from "./support.ts";

const roots: string[] = [];
const originalPath = process.env.PATH;
const originalCodegraphStore = process.env[CODEGRAPH_STORE_ENV];
const isolatedCodegraphStore = mkdtempSync(join(tmpdir(), "pi-ci-lease-store-"));
roots.push(isolatedCodegraphStore);
process.env[CODEGRAPH_STORE_ENV] = isolatedCodegraphStore;

interface LeaseHarness {
  agentDir: string;
  cwd: string;
  host: FakeHost;
  ctx: Record<string, unknown>;
  notifications: string[];
  databasePath: string;
  markerPath: string;
  duringPath: string;
}

function storeRoot(agentDir: string): string {
  return join(agentDir, "code-intelligence", "recall");
}

function databasePathOf(agentDir: string): string {
  return join(storeRoot(agentDir), "recall.db");
}

/** Writes one configuration layer, the way the host would find it under its agent home. */
function configure(agentDir: string, layer: unknown): void {
  const directory = join(agentDir, "code-intelligence");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "config.json"), JSON.stringify(layer), "utf8");
}

/**
 * The fake structural backend. `status` reports what the marker file says, `init` records the
 * leases table *while the mutation runs* and then creates the marker, and every read verb answers
 * with an empty JSON array.
 */
function writeFakeBackend(binDir: string, root: string, files: LeaseHarness): void {
  const snapshotPath = writeSnapshotScript(root);
  const script = `#!/bin/sh
verb="$1"
case "$verb" in
  status)
    if [ -f '${files.markerPath}' ]; then initialized=true; else initialized=false; fi
    printf '{"initialized":%s,"version":"1.6.5","projectPath":"${files.cwd}","lastIndexed":"2026-01-01T00:00:00.000Z","fileCount":1,"nodeCount":1,"edgeCount":0,"languages":["typescript"],"pendingChanges":{"added":0,"modified":0,"removed":0},"rebuildInProgress":false,"index":{"builtWithVersion":"1.6.5","state":"complete","reindexRecommended":false,"filesWithParseErrors":0,"filesNeedingReindex":0}}\\n' "$initialized"
    ;;
  init)
    node --no-warnings '${snapshotPath}' '${files.databasePath}' '${files.duringPath}'
    : > '${files.markerPath}'
    ;;
  *)
    printf '[]'
    ;;
esac
exit 0
`;
  const path = join(binDir, "codegraph");
  writeFileSync(path, script, "utf8");
  chmodSync(path, 0o755);
}

/** Reads the leases table of an opened store; `no-store` is a valid answer here. */
function writeSnapshotScript(root: string): string {
  const path = join(root, "lease-snapshot.mjs");
  writeFileSync(
    path,
    `import { existsSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const [databasePath, outputPath] = process.argv.slice(2);
if (databasePath === undefined || outputPath === undefined) {
  process.exit(2);
}
if (!existsSync(databasePath)) {
  writeFileSync(outputPath, "no-store");
  process.exit(0);
}
const db = new DatabaseSync(databasePath, { readOnly: true });
try {
  const rows = db.prepare("SELECT workspace_id, session_id, process_id, acquired_at, expires_at FROM leases").all();
  writeFileSync(outputPath, JSON.stringify(rows.map((row) => ({ ...row }))));
} finally {
  db.close();
}
`,
    "utf8",
  );
  return path;
}

/**
 * A registered extension, a session context and a fake `codegraph` that is first on PATH.
 * `configure` decides whether a session store opens; nothing here opens one.
 */
function harness(): LeaseHarness {
  const root = mkdtempSync(join(tmpdir(), "pi-ci-lease-"));
  roots.push(root);
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  const binDir = join(root, "bin");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(binDir, { recursive: true });

  const files: LeaseHarness = {
    agentDir,
    cwd,
    host: createFakeHost(),
    notifications: [],
    databasePath: databasePathOf(agentDir),
    markerPath: join(root, "index-initialized"),
    duringPath: join(root, "leases-during-init.json"),
    ctx: {},
  };
  (files.host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => ["read", "explore"];
  files.ctx = {
    cwd,
    model: { provider: "example", id: "model-default" },
    sessionManager: { getSessionId: () => "session-wiring", getLeafId: () => "leaf-1" },
    isProjectTrusted: () => false,
    ui: { notify: (message: string) => files.notifications.push(message) },
  };

  writeFakeBackend(binDir, root, files);
  process.env.PATH = `${binDir}:${originalPath ?? ""}`;
  registerCodeIntelligence(files.host.pi as never, { agentDir: () => agentDir });
  return files;
}

interface RegisteredTool {
  name: string;
  execute: (id: string, params: unknown, signal: unknown, onUpdate: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
}

function exploreTool(host: FakeHost): RegisteredTool {
  const tool = (host.tools as unknown as RegisteredTool[]).find((candidate) => candidate.name === "explore");
  assert.ok(tool, "the explore tool was not registered");
  return tool;
}

/** Runs one explore call and returns its structured outcome and coverage. */
async function runExplore(
  files: LeaseHarness,
): Promise<{ outcome: string; limits: string[]; providers: Array<{ role?: string; status: string; detail?: string }> }> {
  const result = await exploreTool(files.host).execute(
    "call-1",
    { query: "refreshSession" },
    undefined,
    undefined,
    files.ctx,
  );
  const structured = result["structuredContent"] as {
    outcome: string;
    coverage: { limits: string[]; providers: Array<{ role?: string; status: string; detail?: string }> };
  };
  return { outcome: structured.outcome, limits: structured.coverage.limits, providers: structured.coverage.providers };
}

interface LeaseRow {
  workspace_id: string;
  session_id: string;
  process_id: string;
  acquired_at: string;
  expires_at: string;
}

/** The leases table as stored, read through a second connection to the same store. */
function leaseRows(databasePath: string): LeaseRow[] {
  if (!existsSync(databasePath)) {
    return [];
  }
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return db
      .prepare("SELECT workspace_id, session_id, process_id, acquired_at, expires_at FROM leases")
      .all()
      .map((row) => ({ ...row }) as unknown as LeaseRow);
  } finally {
    db.close();
  }
}

/** Takes the workspace lease for another live owner, as a concurrent process would. */
function takeForeignLease(databasePath: string, workspaceId: string): void {
  const db = new DatabaseSync(databasePath);
  try {
    const now = Date.now();
    db.prepare(
      "INSERT INTO leases (workspace_id, session_id, process_id, acquired_at, expires_at) VALUES (?, ?, ?, ?, ?)",
    ).run(
      workspaceId,
      "session-other",
      "pid-other",
      new Date(now).toISOString(),
      new Date(now + 60_000).toISOString(),
    );
  } finally {
    db.close();
  }
}

function duringInit(files: LeaseHarness): "no-store" | LeaseRow[] {
  const raw = existsSync(files.duringPath) ? readFileSync(files.duringPath, "utf8") : "";
  return raw === "no-store" ? "no-store" : (JSON.parse(raw) as LeaseRow[]);
}

after(() => {
  process.env.PATH = originalPath;
  if (originalCodegraphStore === undefined) {
    delete process.env[CODEGRAPH_STORE_ENV];
  } else {
    process.env[CODEGRAPH_STORE_ENV] = originalCodegraphStore;
  }
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("workspace lease wiring", () => {
  test("a session with an open store leases the lazy warm-up and releases it afterwards", async () => {
    const files = harness();
    configure(files.agentDir, { features: { explore: true, recall: true }, providers: { structural: "codegraph", textual: "none" } });
    await emit(files.host, "session_start", { type: "session_start", reason: "startup" }, files.ctx);
    assert.equal(existsSync(files.databasePath), true, "the session store is open for this session");

    const result = await runExplore(files);
    assert.notEqual(result.outcome, "denied");

    assert.equal(existsSync(files.markerPath), true, "the warm-up created the index");
    const held = duringInit(files);
    assert.ok(Array.isArray(held), "the store existed while the warm-up ran");
    const rows = held as LeaseRow[];
    assert.equal(rows.length, 1, "exactly one lease row exists while init runs");
    assert.equal(rows[0]?.session_id, "session-wiring", "the owner is this session");
    assert.equal(rows[0]?.process_id, String(process.pid), "the owner is this process");
    assert.match(rows[0]?.workspace_id ?? "", /^[0-9a-f]{64}$/, "the lease names the resolved workspace");
    assert.deepEqual(leaseRows(files.databasePath), [], "the lease is released after the call");
  });

  test("a second live owner is refused and no concurrent mutation is attempted", async () => {
    const files = harness();
    configure(files.agentDir, { features: { explore: true, recall: true }, providers: { structural: "codegraph", textual: "none" } });
    await emit(files.host, "session_start", { type: "session_start", reason: "startup" }, files.ctx);

    const db = new DatabaseSync(files.databasePath, { readOnly: true });
    let workspaceId: string;
    try {
      const row = db.prepare("SELECT workspace_id FROM sessions WHERE session_id = ?").get("session-wiring") as
        | { workspace_id: string }
        | undefined;
      assert.ok(row, "the session row exists");
      workspaceId = row.workspace_id;
    } finally {
      db.close();
    }
    takeForeignLease(files.databasePath, workspaceId);

    const result = await runExplore(files);
    assert.equal(existsSync(files.markerPath), false, "the refused warm-up never initialized the index");
    assert.equal(
      result.limits.some((limit) => limit.includes("lease-held")),
      true,
      `the refusal reports the documented reason: ${result.limits.join(", ")}`,
    );
    const structural = result.providers.find((provider) => provider.role === "structural");
    assert.ok(structural);
    assert.equal(structural.status, "failed");

    const remaining = leaseRows(files.databasePath);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]?.session_id, "session-other", "the foreign lease is untouched");
  });

  test("a session without a store keeps the previous unleased behavior", async () => {
    const files = harness();
    // Telemetry is on by default, and an emitting arm is enough to open the store: turn it off
    // explicitly so this session really has no store to lease from.
    configure(files.agentDir, {
      features: { explore: true },
      providers: { structural: "codegraph", textual: "none" },
      telemetry: { enabled: false },
    });
    await emit(files.host, "session_start", { type: "session_start", reason: "startup" }, files.ctx);
    assert.equal(existsSync(files.databasePath), false, "no store is opened without recall or telemetry");

    const result = await runExplore(files);
    assert.notEqual(result.outcome, "denied");
    assert.equal(existsSync(files.markerPath), true, "the warm-up still runs, as it did before");
    assert.equal(duringInit(files), "no-store", "no lease store existed, so no lease was taken");
  });

  test("the doctor probe stays read-only and leaves no lease behind", async () => {
    const files = harness();
    configure(files.agentDir, { features: { explore: true, recall: true }, providers: { structural: "codegraph", textual: "none" } });
    await emit(files.host, "session_start", { type: "session_start", reason: "startup" }, files.ctx);
    // A ready index: the doctor probe only reads status, so it must never take the lease.
    writeFileSync(files.markerPath, "");

    const handler = files.host.commandHandlers.get("code-intelligence");
    assert.ok(handler, "the doctor command was not registered");
    await handler("doctor", files.ctx as never);

    assert.match(files.notifications.at(-1) ?? "", /explore: on \(codegraph: ready/);
    assert.match(
      files.notifications.at(-1) ?? "",
      /^explore: on \(codegraph: ready; index: ready; cli: 1\.6\.5 \(min 1\.6\.5, tested 1\.6\.7\); built with: 1\.6\.5; reindex recommended: no\)$/m,
    );
    assert.deepEqual(leaseRows(files.databasePath), [], "a read-only probe takes no lease");
  });
});
