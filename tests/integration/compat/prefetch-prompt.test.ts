import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import type { ProbeRecord } from "../visibility/probe-extension.ts";
import {
  assertTempPath,
  findHost,
  makeScratch,
  startHost,
  type HostBinary,
  type HostSession,
  type Scratch,
} from "../support/host-harness.ts";

/**
 * E03 on the pinned host: the *first* provider request of a task that names a symbol carries the
 * evidence the arm gathered.
 *
 * The visibility probe (`tests/integration/visibility/probe-extension.ts`) registers an in-process
 * scripted transport that records, per model request, the transcript it is handed, including the
 * rendered leading prompt. That record is the outgoing request, so the assertion is about the
 * request the model would receive, not about this package's intent.
 *
 * One isolated host, one fixture checkout under the OS temp directory, no network and no
 * credential: `PI_OFFLINE=1` is set by the shared harness, and the only model the child can
 * resolve is the scripted one.
 */

const PACKAGE_EXTENSION = fileURLToPath(new URL("../../../extensions/index.ts", import.meta.url));
const VISIBILITY_PROBE = fileURLToPath(new URL("../visibility/probe-extension.ts", import.meta.url));

const SKIP_HOST =
  "the pinned Pi 1.8.0 host cannot run (its CLI bundle or `pi --version` failed): the prefetch request case skipped";

const SESSION_SOURCE = [
  "export interface SessionState {",
  "  expiresAt: number;",
  "}",
  "",
  "export function refreshSession(state: SessionState): SessionState {",
  "  return { expiresAt: Date.now() + 60_000 };",
  "}",
  "",
].join("\n");

let host: HostBinary | undefined;
const scratches: Scratch[] = [];

before(() => {
  host = findHost();
});

after(() => {
  for (const scratch of scratches) scratch.dispose();
});

test("the first provider request of a prefetch task contains the gathered evidence", async (t) => {
  const pinned = host;
  if (pinned === undefined) {
    t.skip(SKIP_HOST);
    return;
  }

  const scratch = makeScratch("pi-prefetch-host-");
  scratches.push(scratch);
  // The global configuration layer the session reads: `prompts.enabled` registers the hook and
  // `features.prefetch` asks the arm for evidence.
  const configDirectory = scratch.path("agent", "code-intelligence");
  assertTempPath(configDirectory);
  mkdirSync(configDirectory, { recursive: true });
  writeFileSync(
    join(configDirectory, "config.json"),
    JSON.stringify({ prompts: { enabled: true }, features: { prefetch: true } }),
    "utf8",
  );

  let session: HostSession<ProbeRecord> | undefined;
  try {
    session = await startHost<ProbeRecord>({
      host: pinned,
      scratch,
      probe: VISIBILITY_PROBE,
      neighbors: [PACKAGE_EXTENSION],
      plan: { responses: [{ text: "done" }], finalText: "done" },
      planEnv: "PI_VIS_PLAN",
      outEnv: "PI_VIS_OUT",
      provider: { provider: "visibility-probe", model: "visibility-probe-1" },
      tools: "read",
      files: {
        "session.ts": SESSION_SOURCE,
        "package.json": JSON.stringify({ name: "prefetch-fixture" }),
      },
    });
    // A real checkout: the arm resolves its workspace through git and searches the current bytes.
    assertTempPath(session.workDir);
    execFileSync("git", ["init", "--quiet"], { cwd: session.workDir, stdio: "ignore" });

    await session.prompt("Fix `refreshSession` in session.ts so the expiry is honoured");

    const records = session.observations();
    const requests = records.filter((record) => record.event === "provider_request");
    assert.ok(requests.length > 0, `the transport received no request: ${JSON.stringify(records.slice(-4))}`);

    const first = requests[0];
    assert.equal(first?.requestIndex, 1, "the recorded request is the first one of the run");
    const head = first?.systemPrompt ?? "";
    assert.equal(head.includes("pi_code_intelligence"), true, "the package prompt section was rendered");
    assert.equal(head.includes("Prefetched evidence"), true, "the prefetch block reached the request head");
    assert.match(head, /session\.ts:5-5/, "the location of the named symbol is in the request");
  } finally {
    await session?.close();
  }
});
