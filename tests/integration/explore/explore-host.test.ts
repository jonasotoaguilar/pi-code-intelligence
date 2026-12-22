/**
 * `explore` on the installed host: the eight acceptance cases for T6.
 *
 * Every run is isolated (`--agent-dir` in a temp root, no session, no MCP, offline) and drives the
 * real `explore` tool against a disposable checkout with its own CodeGraph index. Nothing here
 * calls a model, a network, or a pre-existing `.codegraph` directory.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";

import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { CODEGRAPH_STORE_ENV } from "../../../lib/workspace/codegraph-store.ts";
import {
  addFixtureWorktree,
  addNestedFixtureWorktree,
  commandAvailable,
  createGitFixture,
  noProcessesWithin,
  pathWithout,
  run as runCommand,
  SKIP_CODEGRAPH,
  SKIP_GIT,
  SKIP_PI,
  SKIP_RG,
  type Fixture,
} from "./fixture.ts";
import {
  createCaseRoots,
  disposeCaseRoot,
  exploreResults,
  findPi,
  resultOf,
  runHost,
  sessionTools,
  type HostRun,
  type HostRunInput,
} from "./host-driver.ts";
import type { ExploreProbePlan, ProbeCall } from "./probe-extension.ts";

// Explicit codegraph pin: this suite proves the CodeGraph-backed explore host path
// (provenance, renderer line, missing-CLI degradation). The shipped CIE default has its
// own unit coverage; pinning here keeps every assertion below about CodeGraph true.
const GATE_ARMS = { features: { explore: true }, providers: { structural: "codegraph" } };
const DISABLED = { features: { explore: false } };

// keeper-daemon-exemption:start
/** Pids to exempt: the official daemon itself plus its direct children (its watchdog). */
function keeperDaemonExemptPids(daemonPid: number, ppidByPid: ReadonlyMap<number, number>): Set<number> {
  const exempt = new Set<number>([daemonPid]);
  for (const [pid, ppid] of ppidByPid) {
    if (ppid === daemonPid) exempt.add(pid);
  }
  return exempt;
}

/** Drops exempt pids from `ps -eo pid,command` lines; every other line survives verbatim. */
function withoutOfficialDaemon(lines: readonly string[], exempt: ReadonlySet<number>): string[] {
  return lines.filter((line) => {
    const pid = Number(line.trim().split(/\s+/, 1)[0]);
    return !Number.isInteger(pid) || !exempt.has(pid);
  });
}
// keeper-daemon-exemption:end

/**
 * The exempt pid set for one fixture root: the live daemon pid recorded in
 * `<root>/.codegraph/daemon.pid` (through the managed symlink when present)
 * plus its direct children by ppid. Any unreadable/absent pid file exempts
 * nothing, so the leftover assertion keeps its original force.
 */
async function officialDaemonExemptPids(root: string): Promise<Set<number>> {
  let daemonPid: number | undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(root, ".codegraph", "daemon.pid"), "utf8"));
    if (typeof parsed === "object" && parsed !== null && "pid" in parsed && typeof parsed.pid === "number") {
      daemonPid = parsed.pid;
    }
  } catch {
    return new Set();
  }
  if (daemonPid === undefined) return new Set();
  const ppidByPid = new Map<number, number>();
  try {
    const out = execFileSync("ps", ["-eo", "pid,ppid"], { encoding: "utf8" });
    for (const line of out.split("\n")) {
      const parts = line.trim().split(/\s+/);
      if (parts.length === 2) {
        const pid = Number(parts[0]);
        const ppid = Number(parts[1]);
        if (Number.isInteger(pid) && Number.isInteger(ppid)) ppidByPid.set(pid, ppid);
      }
    }
  } catch {
    return new Set();
  }
  return keeperDaemonExemptPids(daemonPid, ppidByPid);
}

const scratch: string[] = [];
const fixtures: Fixture[] = [];
const runs: HostRun[] = [];

let binary: string | undefined;
let skipReason: string | undefined;
let backendsAvailable = true;

before(async () => {
  binary = await findPi();
  if (binary === undefined) {
    skipReason = SKIP_PI;
    backendsAvailable = false;
    return;
  }
  for (const [command, reason] of [
    ["git", SKIP_GIT],
    ["rg", SKIP_RG],
    ["codegraph", SKIP_CODEGRAPH],
  ] as const) {
    if (!(await commandAvailable(command))) {
      skipReason = reason;
      backendsAvailable = false;
      return;
    }
  }
});

after(async () => {
  for (const root of scratch) {
    await disposeCaseRoot(root);
  }
  for (const fixture of fixtures) {
    fixture.cleanup();
  }
});

function requireBackends(t: { skip: (message: string) => void }): string | undefined {
  if (!backendsAvailable) {
    t.skip(skipReason ?? "the explore host case needs pi, git, rg and codegraph");
    return undefined;
  }
  return binary;
}

async function roots(label: string) {
  const created = await createCaseRoots(label);
  scratch.push(created.root);
  return created;
}

async function flowFixture(label: string): Promise<Fixture> {
  const fixture = await createGitFixture(`pi-explore-${label}-`);
  fixtures.push(fixture);
  await fixture.index();
  return fixture;
}

function plan(steps: ProbeCall[][]): ExploreProbePlan {
  return { steps: steps.map((calls) => ({ calls })), finalText: "explore probe complete" };
}

async function hostRun(input: HostRunInput): Promise<HostRun> {
  const run = await runHost(input);
  runs.push(run);
  return run;
}

interface StructuredGroup {
  group: string;
  label: string;
  items: Array<{
    group: string;
    kind: string;
    relativePath: string;
    startLine: number;
    endLine: number;
    symbol?: string;
    snippet?: string;
    provenance: { provider: string; operation: string };
    confidence: string;
    freshness: string;
  }>;
}

interface StructuredResult {
  outcome: string;
  query: string;
  scope?: string;
  intent: { shape: string; mode: string; ambiguous?: boolean };
  groups: StructuredGroup[];
  coverage: {
    completeness: string;
    unresolved: string[];
    limits: string[];
    providers: Array<{ name: string; role: string; status: string; detail?: string }>;
    estimatedTokens: number;
    truncated: boolean;
    deadlineMs: number;
  };
  message?: string;
}

function structured(record: { structuredContent?: Record<string, unknown> } | undefined): StructuredResult {
  assert.ok(record?.structuredContent !== undefined, "the result carried no structuredContent");
  return record.structuredContent as unknown as StructuredResult;
}

function text(record: { content?: { text?: string } } | undefined): string {
  assert.ok(record?.content?.text !== undefined, "the result carried no text content");
  return record.content.text;
}

function items(result: StructuredResult) {
  return result.groups.flatMap((group) => group.items);
}

function provider(result: StructuredResult, role: "structural" | "textual") {
  return result.coverage.providers.find((entry) => entry.role === role);
}

describe("explore on the installed host", () => {
  test("a flow question returns the implementation, a caller call site and the test candidate with verified ranges", async (t) => {
    const pi = requireBackends(t);
    if (pi === undefined) return;
    const caseRoots = await roots("flow");
    const fixture = await flowFixture("flow");

    const run = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: fixture.root,
      scratchDir: caseRoots.scratch,
      wiring: true,
      config: GATE_ARMS,
      plan: plan([[{ tool: "explore", query: "How does session refresh work?", callId: "flow" }]]),
    });
    assert.equal(run.outcome.exitCode, 0, run.outcome.stderr);

    const record = resultOf(run.records, "probe-flow");
    const result = structured(record);
    assert.equal(result.outcome, "found", JSON.stringify(result.coverage));
    assert.equal(result.intent.shape, "question");
    assert.equal(result.intent.mode, "hybrid");

    const primary = result.groups.find((group) => group.group === "primary");
    assert.ok(primary, JSON.stringify(result.groups.map((group) => group.group)));
    const implementation = primary.items.find((item) => item.relativePath === "src/session.ts" && item.startLine === 10);
    assert.ok(implementation, JSON.stringify(primary.items));
    assert.equal(implementation.endLine, 12);
    assert.equal(implementation.symbol, "refreshSession");
    assert.equal(implementation.provenance.provider, "codegraph");
    assert.equal(implementation.confidence, "verified");
    assert.equal(implementation.freshness, "current");
    assert.match(
      implementation.snippet ?? "",
      /return \{ \.\.\.state, expiresAt: Date\.now\(\) \+ 60_000 \};/,
      "the exact body of the implementation is included",
    );

    const testCandidate = result.groups.find((group) => group.group === "test");
    assert.ok(testCandidate, "the test file is a candidate");
    assert.equal(testCandidate.label, "Test candidate");
    assert.ok(testCandidate.items.some((item) => item.relativePath === "tests/session.test.ts"));

    // The caller evidence is the caller's own definition, which contains the exact call site.
    const callerEvidence = items(result).find(
      (item) => item.relativePath === "src/middleware.ts" && item.startLine <= 4 && item.endLine >= 4,
    );
    assert.ok(callerEvidence, `no caller evidence: ${JSON.stringify(items(result))}`);
    const callerGroup = result.groups.find((group) => group.group === "caller");
    assert.ok(callerGroup, `no Caller group: ${result.coverage.limits.join(" | ")}`);
    assert.ok(callerGroup.items.some((item) => item.relativePath === "src/middleware.ts"));
    assert.ok(
      !result.coverage.limits.some((limit) => limit.startsWith("structural-relations:")),
      result.coverage.limits.join(" | "),
    );

    const rendered = text(record);
    assert.match(rendered, /^Primary implementation: src\/session\.ts:10-12 — refreshSession/m);
    assert.match(rendered, /^  11 \| {3}return \{ \.\.\.state, expiresAt: Date\.now\(\) \+ 60_000 \};$/m);
    assert.match(rendered, /^Test candidate: tests\/session\.test\.ts:/m);
    assert.match(rendered, /^providers: codegraph \(structural\) answered; ripgrep \(textual\) answered$/m);
    assert.match(rendered, /^Budget: ~\d+ model-visible tokens \(estimate, bytes\/4\)$/m);
  });

  test("a protocol literal that is not a symbol is found by the text path", async (t) => {
    const pi = requireBackends(t);
    if (pi === undefined) return;
    const caseRoots = await roots("literal");
    const fixture = await flowFixture("literal");

    const run = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: fixture.root,
      scratchDir: caseRoots.scratch,
      wiring: true,
      config: GATE_ARMS,
      plan: plan([[{ tool: "explore", query: '"svc-frame/9.4"', callId: "literal" }]]),
    });
    assert.equal(run.outcome.exitCode, 0, run.outcome.stderr);

    const record = resultOf(run.records, "probe-literal");
    const result = structured(record);
    assert.equal(result.outcome, "found", JSON.stringify(result.coverage));
    const hit = items(result).find((item) => item.relativePath === "config/routing.json" && item.startLine === 2);
    assert.ok(hit, JSON.stringify(items(result)));
    assert.equal(hit.kind, "text-match");
    assert.equal(hit.provenance.provider, "ripgrep", "a literal is text evidence, not a symbol");
    assert.equal(provider(result, "textual")?.status, "answered");
    assert.equal(provider(result, "structural")?.status, "no-matches");
    assert.match(text(record), /^Reference: config\/routing\.json:2-2$/m);
  });

  test("with codegraph removed from PATH the same call still answers from text and says why", async (t) => {
    const pi = requireBackends(t);
    if (pi === undefined) return;
    const filtered = pathWithout("codegraph");
    const nodeDirectory = dirname(process.execPath);
    if (filtered.removed.includes(nodeDirectory)) {
      t.skip(`the only node binary lives in ${nodeDirectory}, which also holds codegraph; cannot isolate PATH`);
      return;
    }
    // Keep the running node reachable for the host's shebang; codegraph stays absent.
    const pathOverride = [nodeDirectory, filtered.path].filter((entry) => entry.length > 0).join(":");
    const caseRoots = await roots("no-codegraph");
    const fixture = await flowFixture("no-codegraph");

    const run = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: fixture.root,
      scratchDir: caseRoots.scratch,
      wiring: true,
      config: GATE_ARMS,
      pathOverride,
      plan: plan([[{ tool: "explore", query: "How does session refresh work?", callId: "fallback" }]]),
    });
    assert.equal(run.outcome.exitCode, 0, run.outcome.stderr);

    const record = resultOf(run.records, "probe-fallback");
    const result = structured(record);
    assert.equal(result.outcome, "found", JSON.stringify(result.coverage));
    assert.ok(items(result).length > 0, "text evidence answered");
    const structural = provider(result, "structural");
    assert.ok(structural, JSON.stringify(result.coverage.providers));
    assert.equal(structural.status, "unavailable");
    assert.match(structural.detail ?? "", /not installed on PATH/);
    const rendered = text(record);
    assert.match(rendered, /^providers: codegraph \(structural\) unavailable/m);
    assert.match(rendered, /^Unresolved: the structural provider is unavailable/m);
    assert.match(rendered, /src\/session\.ts:10/, "the implementation is still located by text");
  });

  test("two dirty worktrees with the same relative path return only their own checkout's content", async (t) => {
    const pi = requireBackends(t);
    if (pi === undefined) return;
    const repository = await createGitFixture("pi-explore-worktree-");
    fixtures.push(repository);
    const second = await addFixtureWorktree(repository, "second");
    fixtures.push(second);

    const variant = (marker: string): string =>
      [
        "export function refreshSession(state: { id: string }): { id: string } {",
        `  return { ...state, id: "${marker}" };`,
        "}",
        "",
      ].join("\n");
    repository.write("src/session.ts", variant("primary-checkout"));
    second.write("src/session.ts", variant("secondary-checkout"));

    // Both checkouts are dirty (the edit above is uncommitted) and indexed separately.
    for (const fixture of [repository, second]) {
      const indexed = await runCommand("codegraph", ["init", "-y", fixture.root], fixture.root);
      assert.equal(indexed.code, 0, indexed.stderr);
    }

    const caseRoots = await roots("worktrees");
    const ask = async (workDir: string, scratchDir: string): Promise<StructuredResult> => {
      const run = await hostRun({
        binary: pi,
        agentDir: caseRoots.agentDir,
        workDir,
        scratchDir,
        wiring: true,
        config: GATE_ARMS,
        plan: plan([[{ tool: "explore", query: "refreshSession", callId: "worktree" }]]),
      });
      assert.equal(run.outcome.exitCode, 0, run.outcome.stderr);
      return structured(resultOf(run.records, "probe-worktree"));
    };

    const primary = await ask(repository.root, `${caseRoots.scratch}-primary`);
    const secondary = await ask(second.root, `${caseRoots.scratch}-secondary`);

    const primaryItem = items(primary).find((item) => item.relativePath === "src/session.ts");
    const secondaryItem = items(secondary).find((item) => item.relativePath === "src/session.ts");
    assert.ok(primaryItem?.snippet !== undefined, JSON.stringify(primary.groups));
    assert.ok(secondaryItem?.snippet !== undefined, JSON.stringify(secondary.groups));
    assert.match(primaryItem.snippet, /primary-checkout/);
    assert.doesNotMatch(primaryItem.snippet, /secondary-checkout/);
    assert.match(secondaryItem.snippet, /secondary-checkout/);
    assert.doesNotMatch(secondaryItem.snippet, /primary-checkout/);
  });

  test("after an external edit or delete the result is current or flagged stale, never removed code as current", async (t) => {
    const pi = requireBackends(t);
    if (pi === undefined) return;
    const caseRoots = await roots("stale");
    const fixture = await flowFixture("stale");

    const editScript = [
      "printf 'export function refreshSession(state: { id: string }): { id: string } {\\n  return { ...state, id: \"edited-checkout\" };\\n}\\n' > src/session.ts",
      "printf 'edited\\n'",
    ].join(" && ");

    const run = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: fixture.root,
      scratchDir: caseRoots.scratch,
      wiring: true,
      config: GATE_ARMS,
      plan: plan([
        [{ tool: "bash", command: editScript, callId: "edit" }],
        [{ tool: "explore", query: "refreshSession", callId: "after-edit" }],
        [{ tool: "bash", command: "rm -f src/session.ts && printf 'deleted\\n'", callId: "delete" }],
        [{ tool: "explore", query: "refreshSession", callId: "after-delete" }],
      ]),
    });
    assert.equal(run.outcome.exitCode, 0, run.outcome.stderr);

    const afterEdit = structured(resultOf(run.records, "probe-after-edit"));
    const edited = afterEdit.groups
      .flatMap((group) => group.items)
      .filter((item) => item.relativePath === "src/session.ts");
    for (const item of edited) {
      assert.doesNotMatch(item.snippet ?? "", /\+ 60_000/, "the previous revision is never served as current");
      if (item.snippet !== undefined) {
        assert.match(item.snippet, /edited-checkout/);
      }
    }
    if (edited.length > 0 && edited.every((item) => item.snippet === undefined)) {
      assert.ok(
        afterEdit.coverage.limits.some((limit) => limit.startsWith("stale:")),
        `unverified locations must be flagged stale: ${afterEdit.coverage.limits.join(" | ")}`,
      );
    }

    const afterDelete = structured(resultOf(run.records, "probe-after-delete"));
    assert.equal(
      afterDelete.groups.flatMap((group) => group.items).some((item) => item.relativePath === "src/session.ts"),
      false,
      `a removed file must not be served: ${JSON.stringify(items(afterDelete))}`,
    );
    const rendered = text(resultOf(run.records, "probe-after-delete"));
    assert.doesNotMatch(rendered, /edited-checkout/);
    assert.doesNotMatch(rendered, /\+ 60_000/);
  });

  test("with the explore arm off no explore tool is registered", async (t) => {
    const pi = requireBackends(t);
    if (pi === undefined) return;
    const caseRoots = await roots("disabled");
    const fixture = await flowFixture("disabled");

    const run = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: fixture.root,
      scratchDir: caseRoots.scratch,
      wiring: true,
      config: DISABLED,
      plan: plan([[{ tool: "explore", query: "refreshSession", callId: "disabled" }]]),
    });

    assert.equal(run.outcome.exitCode, 0, run.outcome.stderr);
    assert.deepEqual(sessionTools(run).filter((name) => name === "explore"), []);
    assert.deepEqual(exploreResults(run), []);
  });

  test("a scope outside the workspace is denied explicitly", async (t) => {
    const pi = requireBackends(t);
    if (pi === undefined) return;
    const caseRoots = await roots("denied");
    const fixture = await flowFixture("denied");

    const run = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: fixture.root,
      scratchDir: caseRoots.scratch,
      wiring: true,
      config: GATE_ARMS,
      plan: plan([
        [{ tool: "explore", query: "refreshSession", scope: "../outside", callId: "escape" }],
        [{ tool: "explore", query: "refreshSession", scope: "/etc", callId: "absolute" }],
      ]),
    });
    assert.equal(run.outcome.exitCode, 0, run.outcome.stderr);

    for (const [callId, scope] of [
      ["probe-escape", "../outside"],
      ["probe-absolute", "/etc"],
    ] as const) {
      const record = resultOf(run.records, callId);
      const result = structured(record);
      assert.equal(result.outcome, "denied", `scope ${scope}`);
      assert.equal(result.scope, scope);
      assert.deepEqual(result.groups, []);
      assert.equal(record?.isError, true);
      assert.match(text(record), /^Denied: /m);
      assert.doesNotMatch(text(record), /Empty means no matching evidence/);
    }
  });

  test("a nested linked worktree explore call initializes and answers at its own root", async (t) => {
    const pi = requireBackends(t);
    if (pi === undefined) return;
    const repository = await createGitFixture("pi-explore-nested-");
    fixtures.push(repository);
    await repository.index();
    const nested = await addNestedFixtureWorktree(repository, "feature");
    nested.write(
      "src/nested.ts",
      [
        "export function nestedWorktreeOnly(): string {",
        '  return "nested-worktree";',
        "}",
        "",
      ].join("\n"),
    );
    const caseRoots = await roots("nested-worktree");
    const storeRoot = await roots("nested-store");

    const run = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: nested.root,
      scratchDir: caseRoots.scratch,
      wiring: true,
      config: GATE_ARMS,
      env: { [CODEGRAPH_STORE_ENV]: storeRoot.root },
      plan: plan([[{ tool: "explore", query: "nestedWorktreeOnly", callId: "nested" }]]),
    });
    assert.equal(run.outcome.exitCode, 0, run.outcome.stderr);

    const result = structured(resultOf(run.records, "probe-nested"));
    const primary = result.groups.find((group) => group.group === "primary");
    assert.ok(primary, JSON.stringify(result.coverage));
    const item = primary.items.find((entry) => entry.relativePath === "src/nested.ts");
    assert.ok(item, JSON.stringify(primary.items));
    assert.equal(item.provenance.provider, "codegraph", "the nested worktree was indexed at its own root");
    assert.match(item.snippet ?? "", /nested-worktree/);
    assert.doesNotMatch(text(resultOf(run.records, "probe-nested")), /refreshSession/);

    assert.equal(lstatSync(nested.path(".codegraph")).isSymbolicLink(), true);
    const target = realpathSync(nested.path(".codegraph"));
    assert.ok(target.startsWith(realpathSync(storeRoot.root)), `unexpected managed target: ${target}`);
    assert.equal(lstatSync(repository.path(".codegraph")).isDirectory(), true, "the main checkout keeps its local index");
  });

  test("no process started by these runs is left behind", async (t) => {
    const pi = requireBackends(t);
    if (pi === undefined) return;
    const caseRoots = await roots("leftovers");
    const fixture = await flowFixture("leftovers");

    const run = await hostRun({
      binary: pi,
      agentDir: caseRoots.agentDir,
      workDir: fixture.root,
      scratchDir: caseRoots.scratch,
      wiring: true,
      config: GATE_ARMS,
      plan: plan([[{ tool: "explore", query: "How does session refresh work?", callId: "leave" }]]),
    });
    assert.equal(run.outcome.exitCode, 0, run.outcome.stderr);
    // The structural evidence proves a codegraph child really ran for this checkout.
    assert.ok(items(structured(resultOf(run.records, "probe-leave"))).some((item) => item.provenance.provider === "codegraph"));

    // The keeper now attaches an official `serve --mcp` proxy on touched roots, which
    // starts the shared per-root daemon. That daemon (and its direct-child watchdog)
    // legitimately outlives the run — it idle-exits after 300s by official design and
    // is never killed by this package — so exactly those pids are exempt here. A
    // leaked plugin proxy/keeper child has a different pid and is no child of the
    // daemon, so it still fails this assertion below.
    const leftovers = await noProcessesWithin(fixture.root, 5_000);
    assert.deepEqual(
      withoutOfficialDaemon(leftovers, await officialDaemonExemptPids(fixture.root)),
      [],
      "a child of this checkout survived",
    );
  });
});
