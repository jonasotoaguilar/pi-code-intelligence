/**
 * CodeGraph CLI resilience contract (ADR-0005).
 *
 * The provider treats the CLI as an owned child process: it must answer two
 * concurrent queries, resolve the project root from an explicit path or cwd,
 * die on cancellation without leaving anything behind, recover after an
 * interrupted rebuild, fail as a spawn error when the binary is absent, and
 * keep separate checkouts separate even when they share relative paths.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import {
  codegraphAvailable,
  createFixture,
  createLargeFixture,
  parseJson,
  processesMatching,
  requireFirst,
  runCodegraph,
  SKIP_REASON,
  writeFixtureFile,
  type Fixture,
  type QueryHit,
  type StatusPayload,
} from "./support.ts";

const available = await codegraphAvailable();
const skip = available ? false : SKIP_REASON;

const fixtures: Fixture[] = [];
let primary: Fixture | undefined;
let large: Fixture | undefined;
let emptyBin: string | undefined;

function root(): string {
  assert.ok(primary !== undefined, "fixture was not created");
  return primary.root;
}

async function noProcessesWithin(marker: string, timeoutMs: number): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  let found = await processesMatching(marker);
  while (found.length > 0 && Date.now() < deadline) {
    await delay(50);
    found = await processesMatching(marker);
  }
  return found;
}

/**
 * A loaded machine may take a while to reach an observable state, but it must reach it: these are
 * bounded deadlines for a condition, never a delay the case relies on for synchronization.
 */
const OBSERVE_DEADLINE_MS = 60_000;
/** Reaping a killed process tree is prompt; the deadline only absorbs a slow, loaded machine. */
const REAP_DEADLINE_MS = 8_000;

interface InterruptedRun {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  /** True when the CLI reported the phase before it exited. */
  readonly observed: boolean;
  readonly output: string;
}

/**
 * Starts the CLI and sends SIGTERM as soon as it reports it is working, so the interruption lands
 * inside the run. A fixed delay would instead depend on machine load: on a busy machine it can
 * expire before the CLI starts, and the case would then interrupt nothing.
 */
async function interruptWhileWorking(
  args: readonly string[],
  cwd: string,
  phase: RegExp,
): Promise<InterruptedRun> {
  const child = spawn("codegraph", [...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  let signalled = false;
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
    child.on("exit", (code, signal) => resolveExit({ code, signal }));
  });
  const observe = (chunk: Buffer): void => {
    output = `${output}${chunk.toString()}`.slice(-4_000);
    if (!signalled && phase.test(output)) {
      signalled = true;
      child.kill("SIGTERM");
    }
  };
  child.stdout?.on("data", observe);
  child.stderr?.on("data", observe);
  const timer = setTimeout(() => {
    if (!signalled) {
      signalled = true;
      child.kill("SIGKILL");
    }
  }, OBSERVE_DEADLINE_MS);
  const result = await exited;
  clearTimeout(timer);
  return { ...result, observed: phase.test(output), output };
}

before(async () => {
  if (!available) {
    return;
  }
  primary = createFixture("cg-resilience-");
  fixtures.push(primary);
  const init = await runCodegraph(["init", "-y", primary.root], { cwd: primary.root });
  assert.equal(init.code, 0, `codegraph init failed: ${init.stderr}`);

  large = createLargeFixture("cg-large-", 200);
  fixtures.push(large);
  const largeInit = await runCodegraph(["init", "-y", large.root], { cwd: large.root });
  assert.equal(largeInit.code, 0, `codegraph init failed on the large fixture: ${largeInit.stderr}`);

  emptyBin = mkdtempSync(join(tmpdir(), "cg-empty-path-"));
});

after(() => {
  for (const fixture of fixtures) {
    fixture.cleanup();
  }
  if (emptyBin !== undefined) {
    rmSync(emptyBin, { recursive: true, force: true });
  }
});

test("two concurrent queries both answer correctly", { skip }, async () => {
  const [callers, impact] = await Promise.all([
    runCodegraph(["query", "report", "-j", "-p", root()], { cwd: root() }),
    runCodegraph(["query", "dispatch", "-j", "-p", root()], { cwd: root() }),
  ]);

  assert.equal(callers.code, 0, callers.stderr);
  assert.equal(impact.code, 0, impact.stderr);
  const reportHits = parseJson<QueryHit[]>(callers, "concurrent query report");
  const dispatchHits = parseJson<QueryHit[]>(impact, "concurrent query dispatch");
  assert.ok(reportHits.some((entry) => entry.node.name === "report"));
  assert.ok(dispatchHits.some((entry) => entry.node.name === "dispatch"));
});

test("root selection works from cwd, from a subdirectory and from a file path", { skip }, async () => {
  const fromCwd = await runCodegraph(["query", "report", "-j"], { cwd: join(root(), "src") });
  assert.equal(fromCwd.code, 0, fromCwd.stderr);
  assert.ok(parseJson<QueryHit[]>(fromCwd, "query from cwd").some((entry) => entry.node.name === "report"));

  const fromSubdirectory = await runCodegraph(["query", "report", "-j", "-p", join(root(), "src")], { cwd: tmpdir() });
  assert.equal(fromSubdirectory.code, 0, fromSubdirectory.stderr);
  assert.ok(parseJson<QueryHit[]>(fromSubdirectory, "query with a subdirectory path").some((entry) => entry.node.name === "report"));

  const fromFile = await runCodegraph(["query", "report", "-j", "-p", join(root(), "src/format.ts")], { cwd: tmpdir() });
  assert.equal(fromFile.code, 0, fromFile.stderr);
  assert.ok(parseJson<QueryHit[]>(fromFile, "query with a file path").some((entry) => entry.node.name === "report"));

  const positional = await runCodegraph(["query", "report", root()], { cwd: root() });
  assert.equal(positional.code, 1);
  assert.match(positional.stderr, /too many arguments for 'query'/);
});

test("status accepts a positional project path while query-family commands require -p", { skip }, async () => {
  const status = await runCodegraph(["status", "--json", root()], { cwd: tmpdir() });
  assert.equal(status.code, 0, status.stderr);
  assert.equal(parseJson<StatusPayload>(status, "status with positional path").initialized, true);

  const statusFlag = await runCodegraph(["status", "--json", "-p", root()], { cwd: tmpdir() });
  assert.equal(statusFlag.code, 1);
  assert.match(statusFlag.stderr, /unknown option '-p'/);
});

test("an interrupted index leaves no process, and a later index recovers the checkpoint", { skip }, async () => {
  assert.ok(large !== undefined, "large fixture was not created");
  const interrupted = await interruptWhileWorking(["index", large.root], large.root, /Parsing code/);
  assert.ok(
    interrupted.observed,
    `the index never reported that it was working within ${String(OBSERVE_DEADLINE_MS)}ms: ${interrupted.output}`,
  );
  assert.ok(
    interrupted.signal !== null || interrupted.code === 0,
    `interrupted index ended without a signal and with exit ${String(interrupted.code)}`,
  );

  // The assertion is unchanged (no process may survive); the deadline only gives a loaded machine
  // time to reap the killed tree before we call it a leftover.
  const leftovers = await noProcessesWithin(large.root, REAP_DEADLINE_MS);
  assert.deepEqual(leftovers, [], `cancellation left processes behind: ${leftovers.join(" | ")}`);

  const recovery = await runCodegraph(["index", large.root], { cwd: large.root });
  assert.equal(recovery.code, 0, recovery.stderr);

  const status = await runCodegraph(["status", "--json", large.root], { cwd: large.root });
  assert.equal(status.code, 0, status.stderr);
  const payload = parseJson<StatusPayload>(status, "status after recovery");
  assert.equal(payload.rebuildInProgress, false);
  assert.equal(payload.index.state, "complete");
  assert.deepEqual(payload.pendingChanges, { added: 0, modified: 0, removed: 0 });
});

test("an absent backend surfaces as a spawn error, never as empty evidence", { skip }, async () => {
  assert.ok(emptyBin !== undefined, "empty PATH directory was not created");
  const result = await runCodegraph(["status", "--json", root()], { cwd: root(), env: { PATH: emptyBin } });
  assert.equal(result.code, -1);
  assert.equal(result.spawnErrorCode, "ENOENT");
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

test("two checkouts with different contents at the same relative path keep separate indexes", { skip }, async () => {
  const other = createFixture("cg-resilience-other-");
  fixtures.push(other);
  writeFixtureFile(
    other.root,
    "src/format.ts",
    `export class Format {\n  static Currency(cents: number): string {\n    return "USD " + (cents / 100).toFixed(2);\n  }\n}\n\nexport function summarize(cents: number): string {\n  return \`Summary: \${Format.Currency(cents)}\`;\n}\n`,
  );
  const init = await runCodegraph(["init", "-y", other.root], { cwd: other.root });
  assert.equal(init.code, 0, `codegraph init failed on the second checkout: ${init.stderr}`);

  const priceInOther = await runCodegraph(["query", "Price", "-j", "-p", other.root], { cwd: other.root });
  assert.equal(priceInOther.code, 0, priceInOther.stderr);
  assert.deepEqual(parseJson<QueryHit[]>(priceInOther, "query Price in the second checkout"), []);

  const summarizeInPrimary = await runCodegraph(["query", "summarize", "-j", "-p", root()], { cwd: root() });
  assert.equal(summarizeInPrimary.code, 0, summarizeInPrimary.stderr);
  assert.deepEqual(parseJson<QueryHit[]>(summarizeInPrimary, "query summarize in the first checkout"), []);

  const reportInPrimary = await runCodegraph(["query", "report", "-j", "-p", root()], { cwd: root() });
  const hit = requireFirst(
    parseJson<QueryHit[]>(reportInPrimary, "query report in the first checkout").filter((entry) => entry.node.kind === "function"),
    "report is missing from the first checkout",
  );
  assert.equal(hit.node.filePath, "src/format.ts");

  // Each checkout owns its own index directory; no shared database path was written.
  writeFileSync(join(other.root, "src/unchanged.ts"), "export const untouched = 1;\n");
  const status = await runCodegraph(["status", "--json", other.root], { cwd: other.root });
  const payload = parseJson<StatusPayload>(status, "status of the second checkout");
  assert.equal(payload.projectPath, other.root);
  assert.notEqual(payload.indexPath, join(root(), ".codegraph"));
});
