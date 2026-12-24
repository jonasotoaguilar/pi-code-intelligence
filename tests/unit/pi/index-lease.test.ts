/**
 * Doctor explore state after the structural-provider removal: doctor reports the explore
 * flag only. It probes no provider, takes no workspace lease and creates no external index,
 * whether or not a session store is open.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, test } from "node:test";

import { registerCodeIntelligence } from "../../../lib/pi/index.ts";
import { createFakeHost, emit, type FakeHost } from "./support.ts";

const roots: string[] = [];

interface Harness {
  agentDir: string;
  cwd: string;
  host: FakeHost;
  ctx: Record<string, unknown>;
  notifications: string[];
  databasePath: string;
}

function configure(agentDir: string, layer: unknown): void {
  const directory = join(agentDir, "code-intelligence");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "config.json"), JSON.stringify(layer), "utf8");
}

function harness(layer: unknown): Harness {
  const root = mkdtempSync(join(tmpdir(), "pi-ci-doctor-state-"));
  roots.push(root);
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "seed.ts"), "export const seedValue = 1;\n", "utf8");
  const host = createFakeHost();
  (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => ["read", "explore", "search"];
  const files: Harness = {
    agentDir,
    cwd,
    host,
    notifications: [],
    databasePath: join(agentDir, "code-intelligence", "recall", "recall.db"),
    ctx: {
      cwd,
      model: { provider: "example", id: "model-default" },
      sessionManager: { getSessionId: () => "session-wiring", getLeafId: () => "leaf-1" },
      isProjectTrusted: () => false,
      ui: {
        notify: (message: string) => {
          files.notifications.push(message);
        },
      },
    },
  };
  configure(agentDir, layer);
  registerCodeIntelligence(host.pi as never, { agentDir: () => agentDir });
  return files;
}

function leaseRows(databasePath: string): unknown[] {
  if (!existsSync(databasePath)) return [];
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return db.prepare("SELECT workspace_id FROM leases").all();
  } finally {
    db.close();
  }
}

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("doctor explore state", () => {
  test("with explore on and a store open, doctor reports the flag only and takes no lease", async () => {
    const files = harness({ features: { explore: true, recall: true }, providers: { textual: "none" } });
    await emit(files.host, "session_start", { type: "session_start", reason: "startup" }, files.ctx);
    assert.equal(existsSync(files.databasePath), true, "the session store is open for this session");

    const handler = files.host.commandHandlers.get("code-intelligence");
    assert.ok(handler, "the doctor command was not registered");
    await handler("doctor", files.ctx as never);

    const report = files.notifications.at(-1) ?? "";
    assert.match(report, /^explore: on \(structural provider not probed\)$/m);
    assert.doesNotMatch(report, /codegraph/i);
    assert.deepEqual(leaseRows(files.databasePath), [], "doctor takes no lease");
    assert.equal(existsSync(join(files.cwd, ".codegraph")), false, "doctor creates no external index");
  });

  test("with explore off, doctor reports the flag only", async () => {
    const files = harness({ features: { explore: false }, telemetry: { enabled: false } });
    await emit(files.host, "session_start", { type: "session_start", reason: "startup" }, files.ctx);

    const handler = files.host.commandHandlers.get("code-intelligence");
    assert.ok(handler, "the doctor command was not registered");
    await handler("doctor", files.ctx as never);

    assert.match(files.notifications.at(-1) ?? "", /^explore: off \(flag off; provider not probed\)$/m);
    assert.doesNotMatch(files.notifications.at(-1) ?? "", /codegraph/i);
  });
});
