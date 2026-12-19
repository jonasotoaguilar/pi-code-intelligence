import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { activeTools, owner, PROBE_EXTENSION, resultOf, runHost, type HostRun } from "./host-driver.ts";
import { findPi, makeScratch, writeExtension, type Scratch } from "./support.ts";
import { findHost, startHost, type HostBinary } from "../support/host-harness.ts";
import {
  OUT_ENV,
  PLAN_ENV,
  PROBE_MODEL,
  PROBE_PROVIDER,
  WIRING_ENV,
  type CompatProbePlan,
  type ProbeRecord,
} from "./probe-extension.ts";

/**
 * The `rewrite` registration and admission boundary on the real host (T2, S1-S2/S4):
 * `features.rewrite` is on by default, so with no configuration at all the pinned host
 * registers and activates the tool. Every case runs offline against the faux provider in a
 * scratch agent dir and workspace — no model call, no user settings, credentials or files.
 *
 * Proven here, at the public host interface:
 *
 * - Default availability and the typed round-trip: one codemode script previews
 *   `{scope:"src", oldText, newText}`, applies `{planRef}` alone, and reusing the consumed
 *   ref is denied. Exactly the previewed files change; a late in-scope match written after
 *   the preview, a no-match sibling and an out-of-scope match keep their exact bytes.
 * - Explicit feature-off hide: `features.rewrite: false` leaves no inventory entry, no
 *   active name and no codemode member.
 * - Host exclusion: with `rewrite` left out of the `--tools` selection the host does not
 *   declare it and codemode cannot call it, whatever the flag says.
 * - Session clear on the real host: over the RPC seam, a diagnostic neighbor tool (the
 *   harness's existing `neighbors` seam) really navigates the session tree through the
 *   public `ctx.navigateTree` after the turn settles, then applies the pre-navigation
 *   `planRef` through the host's nested `executeTool` pipeline: denied, file unchanged.
 *   (The faux queue cannot settle a turn between a preview step and an apply step, and the
 *   RPC command set has no tree command, hence the neighbor; the composition's tree,
 *   shutdown, active-membership and stale-session clears are also pinned by the fake-host
 *   suite in `tests/unit/pi/index.test.ts`.)
 *
 * Hosts: the text cases use the repo's pinned bundle through `runHost` (the codemode-parity
 * pattern); the RPC case uses `findHost`, which prefers the same pinned bundle. When the
 * pinned host cannot run, the cases skip with that stated reason rather than silently
 * testing a different host.
 */

const ABSENCE_SCRIPT = `
try {
  text("TYPEOF>>>" + typeof tools.rewrite);
} catch {
  text("TYPEOF>>>missing");
}
`;

const ROUND_TRIP_SCRIPT = `
const previewRaw = await tools.rewrite({ scope: "src", oldText: "OLD", newText: "NEW" });
text("PREVIEW>>>" + JSON.stringify(previewRaw));
const typed = previewRaw?.structuredContent ?? previewRaw?.details ?? previewRaw;
const planRef = typed?.planRef;
text("PLANREF>>>" + String(planRef));
await tools.write({ path: "src/late.txt", content: "OLD late\\n" });
const appliedRaw = await tools.rewrite({ planRef });
text("APPLIED>>>" + JSON.stringify(appliedRaw));
const settled = await Promise.allSettled([tools.rewrite({ planRef })]);
const entry = settled[0];
text("AGAIN>>>" + entry.status + ">>>" + JSON.stringify(entry.status === "fulfilled" ? entry.value : String(entry.reason)).slice(0, 800));
`;

const PREVIEW_ONLY_SCRIPT = `
const previewRaw = await tools.rewrite({ scope: ".", oldText: "OLD", newText: "NEW" });
const typed = previewRaw?.structuredContent ?? previewRaw?.details ?? previewRaw;
await tools.write({ path: "planref.txt", content: String(typed?.planRef) + "\\n" });
text("PREVIEWED>>>" + String(typed?.outcome));
`;

/**
 * Diagnostic neighbor (existing harness `neighbors` seam): registers one command which,
 * invoked at prompt preflight while idle, really navigates the session tree to the first
 * user entry — the public command-context `ctx.navigateTree`, which emits `session_tree`
 * — then applies the pre-navigation planRef through the registered `rewrite` definition
 * and records the outcome in the workspace. The faux queue cannot settle a turn between a
 * preview step and an apply step, and `navigateTree` is unavailable on tool context, so
 * the switch is driven by this command instead of a second prompt.
 */
const TREE_NEIGHBOR_SOURCE = `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export default function (pi) {
  pi.registerCommand("tree-switch", {
    description: "Navigate to the first user entry and record that the tree moved.",
    handler: async (_args, ctx) => {
      const target = ctx.sessionManager.getEntries().find((e) => e.type === "message" && e.message?.role === "user");
      await ctx.navigateTree(target.id, { summarize: false });
      writeFileSync(join(ctx.cwd, "navigated.txt"), "ok", "utf8");
    },
  });
  pi.registerTool({
    name: "tree_switch_and_apply",
    label: "Schedule stale apply (diagnostic)",
    description: "Once the tree navigation marker exists and the session is idle, applies the planRef in planref.txt via executeTool and records the outcome.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute(_id, _params, _signal, _onUpdate, ctx) {
      const run = async () => {
        const marker = join(ctx.cwd, "tree-apply-result.json");
        const navigatedPath = join(ctx.cwd, "navigated.txt");
        const deadline = Date.now() + 15000;
        let navigated = false;
        while (Date.now() < deadline) {
          try {
            readFileSync(navigatedPath, "utf8");
            navigated = true;
          } catch { /* not yet */ }
          if (navigated && ctx.isIdle()) break;
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        let outcome = navigated ? "not-run" : "timeout-waiting-for-navigation";
        if (navigated) {
          try {
            const planRef = readFileSync(join(ctx.cwd, "planref.txt"), "utf8").trim();
            const result = await ctx.executeTool("rewrite", { planRef });
            outcome = JSON.stringify(result).slice(0, 800);
          } catch (error) {
            outcome = "threw:" + String(error).slice(0, 400);
          }
        }
        writeFileSync(marker, JSON.stringify({ navigated, outcome }), "utf8");
      };
      void run();
      return { content: [{ type: "text", text: "scheduled" }] };
    },
  });
}
`;

function readMarker(path: string): { navigated: boolean; outcome: string } | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as { navigated: boolean; outcome: string };
  } catch {
    return undefined;
  }
}

const A_SOURCE = "OLD a OLD\n";
const B_SOURCE = "OLD b\n";
const C_SOURCE = "KEEP c\n";
const OUTSIDE_SOURCE = "OLD outside\n";
const LATE_SOURCE = "OLD late\n";
const A_FINAL = "NEW a NEW\n";
const B_FINAL = "NEW b\n";

const SETTLED_ENV: Record<string, string | undefined> = {
  PI_PROGRAM_STATUS_APP: undefined,
  GENTLE_PI_QUIET_TOOLS: "0",
};

const WITH_REWRITE = "read,edit,write,bash,codemode,rewrite,search";
const WITHOUT_REWRITE = "read,edit,write,bash,codemode,search";

let binary: string | undefined;
let binarySkip: string | undefined;
let host: HostBinary | undefined;
const cases: Scratch[] = [];

before(async () => {
  const pinnedBundle = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));
  binary = existsSync(pinnedBundle) ? await findPi(pinnedBundle) : undefined;
  host = findHost({ overrideEnv: "PI_SPIKE_PI_BIN" });
  if (binary === undefined) {
    binarySkip = "the pinned Pi bundle cannot run; rewrite-baseline text cases skipped";
  }
});

after(() => {
  for (const entry of cases) entry.dispose();
});

function requireHost(t: { skip: (message: string) => void }): string | undefined {
  if (binary === undefined) {
    t.skip(binarySkip ?? "pinned pi is unavailable");
    return undefined;
  }
  return binary;
}

function text(record: { text?: string } | undefined): string {
  return record?.text ?? "";
}

/** The marker's own line; codemode annotates following `text()` lines with footers. */
function sectionOf(result: string, marker: string): string {
  const start = result.indexOf(`${marker}>>>`);
  if (start === -1) return "";
  const body = result.slice(start + marker.length + 3);
  const next = /\n[A-Z]+>>>/u.exec(body);
  return next === null ? body : body.slice(0, next.index);
}

function firstLine(section: string): string {
  return section.trim().split("\n")[0] ?? "";
}

/** The typed tool output inside whatever envelope the codemode route delivered it in. */
function typedOf(raw: unknown): Record<string, unknown> {
  const record = (raw ?? {}) as Record<string, unknown>;
  return (record["structuredContent"] ?? record["details"] ?? record) as Record<string, unknown>;
}

interface CaseOptions {
  readonly label: string;
  readonly config?: unknown;
  readonly tools: string;
  readonly script: string;
  readonly files: Readonly<Record<string, string>>;
}

async function runCase(options: CaseOptions): Promise<{ run: HostRun; workDir: string }> {
  const binaryPath = binary;
  if (binaryPath === undefined) throw new Error("host run requested without a binary");
  const root = makeScratch(`pi-rewrite-baseline-${options.label}-`);
  cases.push(root);
  const agentDir = root.path("agent");
  const workDir = root.path("work");
  const scratchDir = root.path("run");
  for (const dir of [agentDir, workDir, scratchDir]) mkdirSync(dir, { recursive: true });
  for (const [relative, content] of Object.entries(options.files)) {
    const target = join(workDir, relative);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content, "utf8");
  }

  const run = await runHost({
    binary: binaryPath,
    agentDir,
    workDir,
    scratchDir,
    wiring: true,
    plan: {
      steps: [{ calls: [{ tool: "codemode", args: { code: options.script }, callId: "probe" }] }],
      finalText: "rewrite baseline complete",
    },
    ...(options.config === undefined ? {} : { config: options.config }),
    tools: options.tools,
    env: SETTLED_ENV,
  });
  return { run, workDir };
}

function assertStarted(run: HostRun): void {
  assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
}

function assertRewriteAbsent(run: HostRun, stage: string): void {
  assertStarted(run);
  assert.equal(owner(run, "rewrite"), undefined, `${stage}: rewrite is in the host inventory`);
  assert.equal(activeTools(run).includes("rewrite"), false, `${stage}: rewrite is active`);
  assert.equal(owner(run, "search")?.path, PROBE_EXTENSION, `${stage}: the wiring itself is live (search registered)`);
  const scripted = text(resultOf(run, "probe-probe"));
  assert.match(scripted, /^Script completed/u, `${stage}: the codemode script did not complete: ${scripted}`);
  assert.match(scripted, /TYPEOF>>>missing/u, `${stage}: codemode exposes a rewrite callable: ${scripted}`);
}

describe("the rewrite registration and admission boundary on the pinned host", () => {
  test("explicitly off: rewrite is absent from the inventory, the active set and codemode", async (t) => {
    if (requireHost(t) === undefined) return;
    const { run } = await runCase({
      label: "explicit-off",
      config: { features: { rewrite: false } },
      tools: WITH_REWRITE,
      script: ABSENCE_SCRIPT,
      files: { "src/a.txt": A_SOURCE },
    });
    assertRewriteAbsent(run, "explicitly off");
  });

  test("excluded from the host selection: rewrite is not callable", async (t) => {
    if (requireHost(t) === undefined) return;
    const { run } = await runCase({
      label: "host-excluded",
      tools: WITHOUT_REWRITE,
      script: ABSENCE_SCRIPT,
      files: { "src/a.txt": A_SOURCE },
    });
    assertRewriteAbsent(run, "excluded by the host selection");
  });

  test("without listing rewrite explicitly, the default host selection activates it", async (t) => {
    if (requireHost(t) === undefined) return;
    const { run } = await runCase({
      label: "default-selection",
      tools: "+codemode",
      script: PREVIEW_ONLY_SCRIPT,
      files: { "a.txt": A_SOURCE },
    });
    assertStarted(run);
    assert.equal(owner(run, "rewrite")?.path, PROBE_EXTENSION, "rewrite is not owned by default");
    assert.equal(activeTools(run).includes("rewrite"), true, "rewrite is not active by default");
    assert.match(text(resultOf(run, "probe-probe")), /PREVIEWED>>>preview/u);
  });

  test("by default: codemode previews typed, applies by planRef only, consumed ref denies", async (t) => {
    if (requireHost(t) === undefined) return;
    const { run, workDir } = await runCase({
      label: "default-round-trip",
      tools: WITH_REWRITE,
      script: ROUND_TRIP_SCRIPT,
      files: {
        "src/a.txt": A_SOURCE,
        "src/b.txt": B_SOURCE,
        "src/c.txt": C_SOURCE,
        "outside.txt": OUTSIDE_SOURCE,
      },
    });
    assertStarted(run);
    assert.equal(owner(run, "rewrite")?.path, PROBE_EXTENSION, "this package owns rewrite by default");
    assert.equal(activeTools(run).includes("rewrite"), true, "rewrite is active by default");

    const scripted = text(resultOf(run, "probe-probe"));
    assert.match(scripted, /^Script completed/u, `the codemode script did not complete: ${scripted}`);

    // Typed preview: exactly the two planned files with their occurrence counts and a planRef.
    const preview = typedOf(JSON.parse(firstLine(sectionOf(scripted, "PREVIEW"))) as unknown);
    assert.equal(preview["outcome"], "preview", `preview was not typed as a preview: ${JSON.stringify(preview)}`);
    assert.equal(preview["complete"], true);
    const targets = preview["targets"] as Array<{ path: string; occurrences: number }>;
    assert.deepEqual(
      targets.map((target) => [target.path, target.occurrences]),
      [
        ["src/a.txt", 2],
        ["src/b.txt", 1],
      ],
      `preview targets differ from the planned set: ${JSON.stringify(targets)}`,
    );
    const planRef = preview["planRef"];
    assert.equal(typeof planRef, "string");
    assert.ok((planRef as string).length > 0);
    assert.equal(firstLine(sectionOf(scripted, "PLANREF")), planRef, "the script applied a ref other than the preview's");

    // Apply by planRef alone: exactly the planned set is edited.
    const applied = typedOf(JSON.parse(firstLine(sectionOf(scripted, "APPLIED"))) as unknown);
    assert.equal(applied["outcome"], "applied", `apply was not typed as applied: ${JSON.stringify(applied)}`);
    assert.equal(applied["edited"], 2);
    assert.equal(applied["failed"], 0);
    assert.equal(applied["notAttempted"], 0);

    // The consumed ref is denied on reuse (a rejection carrying the denial, or a denied outcome).
    const again = sectionOf(scripted, "AGAIN");
    assert.ok(
      /rejected>>>.*denied/u.test(again) || again.includes('"denied"'),
      `reusing the consumed planRef was not denied: ${again}`,
    );

    // Exact bytes after the run: planned files changed, everything else byte-identical —
    // including the late in-scope match written after the preview, which the frozen plan
    // never contained and therefore never touched.
    assert.equal(readFileSync(join(workDir, "src/a.txt"), "utf8"), A_FINAL);
    assert.equal(readFileSync(join(workDir, "src/b.txt"), "utf8"), B_FINAL);
    assert.equal(readFileSync(join(workDir, "src/c.txt"), "utf8"), C_SOURCE, "the no-match sibling changed");
    assert.equal(readFileSync(join(workDir, "outside.txt"), "utf8"), OUTSIDE_SOURCE, "the out-of-scope match changed");
    assert.equal(readFileSync(join(workDir, "src/late.txt"), "utf8"), LATE_SOURCE, "the late match was rewritten");
  });

  test("a real session-tree navigation between preview and apply clears the pending plan", async (t) => {
    if (host === undefined) {
      t.skip("the pinned Pi host cannot run (PI_SPIKE_PI_BIN or the CLI bundle failed): rewrite RPC case skipped");
      return;
    }
    const scratch = makeScratch("pi-rewrite-rpc-");
    cases.push(scratch);
    const neighbor = writeExtension(scratch, "tree-neighbor", TREE_NEIGHBOR_SOURCE);
    const plan: CompatProbePlan = {
      steps: [
        { calls: [{ tool: "codemode", args: { code: PREVIEW_ONLY_SCRIPT }, callId: "preview" }] },
        { calls: [{ tool: "tree_switch_and_apply", args: {}, callId: "switch" }] },
      ],
      finalText: "rewrite rpc complete",
    };
    const session = await startHost<ProbeRecord>({
      host,
      scratch,
      probe: PROBE_EXTENSION,
      neighbors: [neighbor],
      plan,
      planEnv: PLAN_ENV,
      outEnv: OUT_ENV,
      provider: { provider: PROBE_PROVIDER, model: PROBE_MODEL },
      tools: `${WITH_REWRITE},tree_switch_and_apply`,
      env: { [WIRING_ENV]: "1", ...SETTLED_ENV },
      // Root-level fixture: startHost writes fixture files without creating parent directories.
      files: { "a.txt": A_SOURCE },
    });
    let marker: ReturnType<typeof readMarker>;
    try {
      await session.prompt("preview");
      const switched = await session.command({ type: "prompt", message: "/tree-switch" });
      assert.equal(switched["success"], true, `the tree-switch command was not accepted: ${JSON.stringify(switched)}`);
      // The command records its marker before returning; poll briefly in case of scheduling slack.
      const markerPath = join(session.workDir, "tree-apply-result.json");
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        marker = readMarker(markerPath);
        if (marker !== undefined) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    } finally {
      await session.close();
    }

    const observations = session.observations();
    const previewed = observations.find(
      (record) => record.event === "tool_result" && record.toolCallId === "probe-preview",
    );
    assert.match(text(previewed), /PREVIEWED>>>preview/u, `the preview round did not complete: ${text(previewed)}`);
    assert.ok(marker !== undefined, "the neighbor never recorded its tree-switch outcome");
    assert.equal(marker.navigated, true, "the real tree navigation did not happen before the apply attempt");
    assert.ok(
      marker.outcome.includes("denied") || marker.outcome.includes('"isError":true'),
      `applying the pre-navigation planRef was not denied: ${marker.outcome}`,
    );
    assert.equal(
      readFileSync(join(session.workDir, "a.txt"), "utf8"),
      A_SOURCE,
      "the file changed after tree navigation cleared the plan",
    );
  });
});
