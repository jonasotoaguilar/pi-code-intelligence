import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { AUGMENTATION_ANNOTATION_CLOSE, AUGMENTATION_ANNOTATION_OPEN } from "../../../lib/intelligence/augmentation/index.ts";
import { owner, PROBE_EXTENSION, resultOf, runHost, type HostRun } from "./host-driver.ts";
import type { CompatProbePlan, ProbeRecord } from "./probe-extension.ts";
import { findPi, makeScratch, type Scratch } from "./support.ts";

/**
 * A04 fixture on the real host: this package beside the host's native tools in `augmented` mode.
 *
 * The host's own `read`, `grep`, `write`, `edit`, `find` and `ls` must behave exactly as the host
 * defines, no same-name replacement may be registered, and the compatibility adapter's reported
 * mode must be the one the host actually shows. A configured `replacement` then proves the adapter
 * claims it only when this package really registered the name (ADR-0012): the gate allows in one
 * child and declines in another, and each child is given the environment that decides it instead of
 * inheriting this machine's.
 *
 * The native half needs only the installed Pi host; the overlay/child case writes the sources
 * Gentle Shell's launcher would read. The suites that read the Gentle Shell checkout keep their
 * existing skip (`support.ts`), and nothing here reads that checkout.
 */

const NATIVE_TOOLS = ["read", "grep", "write", "edit", "find", "ls"] as const;
/** The host's own `find` message when `fd` is absent and the offline harness cannot download it. */
const FIND_FD_UNAVAILABLE = "fd is not available and could not be downloaded";
// Pinned to the historical surface: the shipped baseline now defaults `search` on and requests
// `bash` replacement, so the augmented-mode cases state the old mode explicitly (search-baseline.test.ts proves the new default).
const GATE_ARMS = {
  integration: { mode: "augmented", replaceTools: [] },
  features: { explore: true, recall: true, outputShaping: true, search: false },
};
const SAMPLE_TEXT = "ALPHA\nBETA_MARKER\n";

let binary: string | undefined;
let binarySkip: string | undefined;
const cases: Scratch[] = [];

before(async () => {
  binary = await findPi();
  if (binary === undefined) {
    binarySkip = "the installed `pi` binary cannot run (pi --version failed); real-host augmented-mode cases skipped";
  }
});

after(() => {
  for (const entry of cases) entry.dispose();
});

function requireHost(t: { skip: (message: string) => void }): string | undefined {
  if (binary === undefined) {
    t.skip(binarySkip ?? "pi is unavailable");
    return undefined;
  }
  return binary;
}

function text(record: { text?: string } | undefined): string {
  return record?.text ?? "";
}

/** The compatibility report the probe recorded at `session_start`. */
function compat(run: HostRun): NonNullable<ProbeRecord["compat"]> {
  const recorded = run.records.find((record) => record.event === "session_start")?.compat;
  assert.ok(recorded, "the probe recorded no compatibility report");
  return recorded;
}

interface CaseOptions {
  label: string;
  plan: CompatProbePlan;
  wiring?: boolean;
  config?: unknown;
  /** `--tools` value; omitted keeps Pi's default selection, which leaves grep, find and ls off. */
  tools?: string;
  env?: Record<string, string | undefined>;
  /** Runs before the host starts, with the isolated directories the run will use. */
  prepare?: (dirs: { agentDir: string; workDir: string }) => void;
}

async function runCase(options: CaseOptions): Promise<HostRun> {
  const binaryPath = binary;
  if (binaryPath === undefined) throw new Error("host run requested without a binary");
  const root = makeScratch(`pi-compat-${options.label}-`);
  cases.push(root);
  const agentDir = root.path("agent");
  const workDir = root.path("work");
  const scratchDir = root.path("run");
  for (const dir of [agentDir, workDir, scratchDir]) mkdirSync(dir, { recursive: true });
  options.prepare?.({ agentDir, workDir });

  return await runHost({
    binary: binaryPath,
    agentDir,
    workDir,
    scratchDir,
    plan: options.plan,
    ...(options.wiring === undefined ? {} : { wiring: options.wiring }),
    ...(options.config === undefined ? {} : { config: options.config }),
    ...(options.tools === undefined ? {} : { tools: options.tools }),
    ...(options.env === undefined ? {} : { env: options.env }),
  });
}

function assertStarted(run: HostRun): void {
  assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
}

describe("this package in augmented mode on the real host", () => {
  test("the host's own read, grep, write, edit, find and ls behave as the host defines", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "native-tools",
      wiring: true,
      config: GATE_ARMS,
      tools: "read, grep, write, edit, find, ls",
      prepare: ({ workDir }) => writeFileSync(join(workDir, "seed.txt"), SAMPLE_TEXT, "utf8"),
      plan: {
        steps: [
          { calls: [{ tool: "write", args: { path: "native-probe.txt", content: SAMPLE_TEXT }, callId: "write" }] },
          { calls: [{ tool: "read", args: { path: "native-probe.txt" }, callId: "read" }] },
          { calls: [{ tool: "grep", args: { pattern: "BETA_MARKER" }, callId: "grep" }] },
          {
            calls: [
              {
                tool: "edit",
                args: { path: "native-probe.txt", edits: [{ oldText: "ALPHA", newText: "ALPHA_EDITED" }] },
                callId: "edit",
              },
            ],
          },
          { calls: [{ tool: "read", args: { path: "native-probe.txt" }, callId: "read-after-edit" }] },
          { calls: [{ tool: "find", args: { pattern: "*.txt" }, callId: "find" }] },
          { calls: [{ tool: "ls", args: { path: "." }, callId: "ls" }] },
        ],
        finalText: "native tools complete",
      },
    });
    assertStarted(run);

    for (const name of NATIVE_TOOLS) {
      const result = resultOf(run, `probe-${name}`);
      assert.ok(result, `${name} produced a result`);
      assert.equal(owner(run, name)?.path, `builtin:${name}`, `${name} is still the host's own tool`);
      // A missing `fd` is the host's own defined outcome for `find`, so both answers are accepted.
      if (name === "find") continue;
      assert.notEqual(result.isError, true, `${name} did not fail: ${text(result)}`);
    }

    // The host's own behaviour, observed through its own tools: exact bytes, real edits, real matches.
    assert.match(text(resultOf(run, "probe-read")), /BETA_MARKER/);
    assert.match(text(resultOf(run, "probe-read-after-edit")), /ALPHA_EDITED/);
    assert.match(text(resultOf(run, "probe-grep")), /BETA_MARKER/);
    assert.match(text(resultOf(run, "probe-ls")), /native-probe\.txt/);
    // The multifile form is a replacement-mode addition only: in this mode `edit` declares the
    // host's own two fields, and a batch argument would be an undeclared property.
    assert.deepEqual(owner(run, "edit")?.parameterKeys, ["edits", "path"]);

    // `find` either answers with results or fails with the host's own `fd` message, unmodified:
    // an error with any other text (or a success without results) is a native result this package
    // changed, so it fails here exactly as it would for the other tools.
    const found = resultOf(run, "probe-find");
    assert.ok(found, "find produced a result");
    if (found.isError === true) {
      assert.equal(text(found), FIND_FD_UNAVAILABLE);
    } else {
      assert.match(text(found), /native-probe\.txt/);
    }
  });

  test("no same-name replacement is registered and the adapter reports what the host shows", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "mode-augmented",
      wiring: true,
      config: GATE_ARMS,
      plan: { steps: [], finalText: "augmented mode complete" },
    });
    assertStarted(run);

    for (const name of NATIVE_TOOLS) {
      assert.equal(owner(run, name)?.path, `builtin:${name}`, `${name} is not replaced`);
    }
    // The only registrations this package makes are its uniquely named tools, from this probe file.
    assert.equal(owner(run, "explore")?.path, PROBE_EXTENSION);
    assert.equal(owner(run, "recall")?.path, PROBE_EXTENSION);

    const report = compat(run);
    assert.equal(report.mode.mode, "augmented");
    assert.equal(report.mode.configured, "augmented");
    assert.deepEqual(report.mode.replaced, []);
    assert.deepEqual(report.mode.preserved, ["read", "grep", "bash", "edit", "write", "find", "ls"]);
    assert.equal(report.identity.role.role, "default");
    assert.equal(report.identity.modelProfile.profile, "universal");
  });

  /**
   * The gate is decided from the child's environment, so each child here gets an explicit one:
   * an inherited `PI_PROGRAM_STATUS_APP` would make the answer depend on the machine that runs the
   * suite (this session runs inside Gentle Shell; a CI runner does not).
   */
  test("a configured replacement is claimed only when this package really registered the name", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const replacementConfig = {
      integration: { mode: "replacement", replaceTools: ["read", "grep"] },
      features: GATE_ARMS.features,
    };
    const readPlan: CompatProbePlan = {
      steps: [{ calls: [{ tool: "read", args: { path: "seed.txt" }, callId: "read" }] }],
      finalText: "replacement decision complete",
    };

    /** No Gentle Shell marker: the gate settles, so the requested replacement really happens. */
    const settled = await runCase({
      label: "replacement-allowed",
      wiring: true,
      config: replacementConfig,
      env: { PI_PROGRAM_STATUS_APP: undefined, GENTLE_PI_QUIET_TOOLS: "0" },
      prepare: ({ workDir }) => writeFileSync(join(workDir, "seed.txt"), SAMPLE_TEXT, "utf8"),
      plan: readPlan,
    });
    assertStarted(settled);

    // The registration is proven by ownership, not by configuration.
    assert.equal(owner(settled, "read")?.path, PROBE_EXTENSION, "this package owns read");
    assert.deepEqual(owner(settled, "read")?.parameterKeys, [
      "key",
      "limit",
      "offset",
      "outline",
      "path",
      "reads",
      "section",
      "symbol",
    ]);
    assert.equal(owner(settled, "grep")?.path, PROBE_EXTENSION, "this package owns grep");
    assert.equal(text(resultOf(settled, "probe-read")), SAMPLE_TEXT, "the replacement's own read answered");

    const allowed = compat(settled);
    assert.equal(allowed.mode.configured, "replacement");
    assert.equal(allowed.mode.mode, "replacement");
    assert.deepEqual(allowed.mode.replaced, ["read", "grep"]);
    assert.equal(allowed.mode.preserved.includes("grep"), false, `grep is no longer left to the host: ${allowed.mode.preserved.join(",")}`);
    assert.equal(allowed.mode.replacement?.status, "allowed");
    assert.deepEqual(allowed.mode.replacement?.registered, ["read", "grep"]);
    assert.deepEqual(allowed.mode.replacement?.skipped.map((entry) => entry.name), []);

    /** A Gentle Shell marker with quiet tools not disabled: the gate declines and nothing registers. */
    const declined = await runCase({
      label: "replacement-declined",
      wiring: true,
      config: replacementConfig,
      env: { PI_PROGRAM_STATUS_APP: "gentle-shell", GENTLE_PI_QUIET_TOOLS: undefined },
      prepare: ({ workDir }) => writeFileSync(join(workDir, "seed.txt"), SAMPLE_TEXT, "utf8"),
      plan: readPlan,
    });
    assertStarted(declined);
    assert.doesNotMatch(declined.outcome.stderr, /conflicts with/);

    // The host started and its own read still ran: nothing took the name over.
    assert.equal(owner(declined, "read")?.path, "builtin:read");
    assert.deepEqual(owner(declined, "read")?.parameterKeys, ["limit", "offset", "path"]);
    assert.equal(owner(declined, "grep")?.path, "builtin:grep");
    assert.match(text(resultOf(declined, "probe-read")), /BETA_MARKER/);

    const report = compat(declined);
    assert.equal(report.mode.configured, "replacement");
    assert.equal(report.mode.mode, "augmented", "replacement is never claimed from configuration alone");
    assert.deepEqual(report.mode.replaced, []);
    assert.equal(report.mode.replacement?.status, "declined");
    assert.deepEqual(report.mode.replacement?.registered, []);
    // One diagnostic naming the reason and both ways to proceed (ADR-0012, decision 2).
    assert.match(
      declined.outcome.stderr,
      /code-intelligence: same-name replacement was requested for read, grep; the pre-registration gate declined: Gentle Shell markers are set \(PI_PROGRAM_STATUS_APP\) and GENTLE_PI_QUIET_TOOLS is not 0, so Gentle Shell quiet tools are expected to register the same names\. No same-name tool was registered\. Set GENTLE_PI_QUIET_TOOLS=0 to disable Gentle Shell quiet tools, or keep integration\.mode "augmented"\./,
    );
    assert.match(report.mode.reason, /replacement was requested for read, grep/);
    assert.match(report.mode.reason, /registered no same-name tool/);
    assert.match(report.mode.reason, /the pre-registration gate declined registration/);
  });

  test("overlay and child provenance is recorded on the session", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "provenance",
      wiring: true,
      config: GATE_ARMS,
      env: {
        PI_PROGRAM_STATUS_APP: "gentle-shell",
        GENTLE_PI_AGENTS_CHILD: "1",
      },
      prepare: ({ agentDir }) => {
        mkdirSync(join(agentDir, "agent-overlays.d"), { recursive: true });
        writeFileSync(join(agentDir, "agent-overlays.d", "10-worker.json"), JSON.stringify({ worker: { add: [] } }), "utf8");
        writeFileSync(join(agentDir, "tools.json"), JSON.stringify({ worker: { remove: [] } }), "utf8");
      },
      plan: { steps: [], finalText: "provenance complete" },
    });
    assertStarted(run);

    const report = compat(run);
    assert.equal(report.provenance.host, "gentle-shell");
    assert.equal(report.provenance.child, true);
    assert.equal(report.provenance.overlay, "present");
    assert.deepEqual(report.provenance.overlaySources, ["agent-overlays.d", "tools.json"]);
    assert.deepEqual(report.provenance.markers, ["PI_PROGRAM_STATUS_APP", "GENTLE_PI_AGENTS_CHILD"]);
  });

  test("a plain host with no overlay source records an absent overlay", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "plain-host",
      wiring: true,
      config: GATE_ARMS,
      // The ambient Gentle Shell marker is inherited from the parent; this case is a plain host.
      env: { PI_PROGRAM_STATUS_APP: undefined },
      plan: { steps: [], finalText: "plain host complete" },
    });
    assertStarted(run);

    const report = compat(run);
    assert.equal(report.provenance.host, "pi");
    assert.equal(report.provenance.child, false);
    assert.equal(report.provenance.overlay, "absent");
    assert.deepEqual(report.provenance.markers, []);
  });
});

/**
 * The host's own head caps for one `read`, quoted from its `dist/core/tools/truncate.js`: whichever
 * is hit first wins, and the notice it appends names which one it was.
 */
const HOST_MAX_LINES = 2_000;
const HOST_MAX_BYTES = 50 * 1024;

/** Filler long enough to pass the byte cap while staying under the line cap. */
const BIG_DOC = [
  "# Project handbook",
  "",
  ...Array.from(
    { length: 1_500 },
    (_, index) => `Filler ${String(index + 1)}: a documented sentence that states no requirement.`,
  ),
  "",
].join("\n");

describe("the annotation of a read past the host's own cap on the real host", () => {
  /**
   * One case, and it is the question L39 left open: the host trims a large read inside its own tool,
   * this package appends its block after that, and nobody had verified whether an outer layer trims
   * the composed text again — an annotation that vanishes silently is a fabricated absence.
   *
   * The document is over the host's byte cap and under its line cap, and its whole body is one
   * addressable section, so the plain-read annotation has a verified unit to state. What is read
   * here is the delivered tool-result text, which is the content the host appends to the transcript
   * the next provider request carries.
   */
  test("the delivered text carries the host's notice and this package's block after it", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    assert.ok(Buffer.byteLength(BIG_DOC, "utf8") > HOST_MAX_BYTES, "the document is over the byte cap");
    assert.ok(BIG_DOC.split("\n").length <= HOST_MAX_LINES, "the document is under the line cap");

    const run = await runCase({
      label: "read-past-cap",
      wiring: true,
      config: { integration: { mode: "replacement", replaceTools: ["read"] }, features: { augmentation: true } },
      env: { PI_PROGRAM_STATUS_APP: undefined, GENTLE_PI_QUIET_TOOLS: "0" },
      prepare: ({ workDir }) => {
        mkdirSync(join(workDir, "docs"), { recursive: true });
        writeFileSync(join(workDir, "docs", "big.md"), BIG_DOC, "utf8");
      },
      plan: {
        steps: [{ calls: [{ tool: "read", args: { path: "docs/big.md" }, callId: "big" }] }],
        finalText: "read past the cap complete",
      },
    });
    assertStarted(run);
    assert.equal(owner(run, "read")?.path, PROBE_EXTENSION, "this package owns read in replacement mode");

    const delivered = text(resultOf(run, "probe-big"));
    assert.equal(resultOf(run, "probe-big")?.isError, false, `the read did not fail: ${delivered.slice(0, 200)}`);

    // The host's own truncation notice, unmodified: this case has to observe the cap being hit.
    // The host counts this document as 1503 lines (it counts the final newline) and keeps 829 of
    // them under the byte cap; the total is pinned so a host that stops cutting here is noticed.
    const notice = /\[Showing lines 1-(\d+) of 1503 \(50\.0KB limit\)\. Use offset=\d+ to continue\.\]/u.exec(
      delivered,
    );
    assert.ok(notice, `the host's own truncation notice is present: ${delivered.slice(0, 200)}`);
    assert.ok(Number(notice[1]) < 1503, "the notice reported a real cut");

    // This package's block, with its verified section, in the same delivered text. The range is the
    // knowledge provider's own count (1502 lines, no empty line after the final newline), which is
    // why it differs from the host's 1503 above.
    assert.ok(
      delivered.includes(AUGMENTATION_ANNOTATION_OPEN),
      `the annotation block survived the cap: ${delivered.slice(-400)}`,
    );
    assert.match(
      delivered,
      /Document docs\/big\.md: section "Project handbook" — verified lines 1-1502 \(markdown\/1, sha256:[0-9a-f]{12}\)/u,
    );

    // Appended after the notice, and never inside the truncated body: the notice ends, the block
    // begins, and the block closes the text.
    const noticeEnd = (notice.index ?? 0) + notice[0].length;
    const blockStart = delivered.indexOf(AUGMENTATION_ANNOTATION_OPEN);
    assert.ok(blockStart > noticeEnd, "the block comes after the notice, not inside the cut body");
    assert.equal(
      delivered.slice(blockStart).trimEnd().endsWith(AUGMENTATION_ANNOTATION_CLOSE),
      true,
      "the block is the last thing in the delivered text",
    );
  });
});
