import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";

import { activeTools, owner, PROBE_EXTENSION, resultOf, runHost, type HostRun, type ToolInventoryEntryList } from "./host-driver.ts";
import type { CompatProbePlan, ProbeRecord } from "./probe-extension.ts";
import { findPi, makeScratch, type Scratch } from "./support.ts";

/**
 * A02 on the real host: the same-name `read` replacement behind `integration.mode: replacement`.
 *
 * Every case runs one real `pi --mode text` host with an isolated `--agent-dir`, a scripted
 * credential-free provider and a fresh scratch root, in the SPIKE-05b style. What is asserted is
 * what the host actually did: which path owns `read`, which parameters the request declared, the
 * exact text and error state the model received, and the compatibility report the probe recorded.
 *
 * The environment cases are the ADR-0012 gate: a Gentle Shell launcher marker with quiet tools not
 * disabled must leave `read` native and keep the host starting, because the failure mode the gate
 * exists to avoid is a startup abort with no session.
 */

const SAMPLE_TEXT = "ALPHA\nBETA_MARKER\nGAMMA\n";

const HANDBOOK = [
  "# Project handbook",
  "",
  "Intro paragraph.",
  "",
  "## Configuration",
  "",
  "Outer retries.",
  "",
  "## Usage",
  "",
  "### Configuration",
  "",
  "Inner usage retries.",
  "",
  "## Setup",
  "",
  "Setup body.",
  "",
].join("\n");

const SETTINGS_JSON = ['{', '  "service": {', '    "name": "widget-service"', "  }", "}", ""].join("\n");

const NATIVE_READ_PARAMETERS = ["limit", "offset", "path"];
const REPLACEMENT_READ_PARAMETERS = ["key", "limit", "offset", "path", "section"];

let binary: string | undefined;
let binarySkip: string | undefined;
const cases: Scratch[] = [];

before(async () => {
  binary = await findPi();
  if (binary === undefined) {
    binarySkip = "the installed `pi` binary cannot run (pi --version failed); replacement-mode cases skipped";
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

function readOwner(run: HostRun): ToolInventoryEntryList[number] | undefined {
  return owner(run, "read");
}

interface CaseOptions {
  readonly label: string;
  readonly plan: CompatProbePlan;
  readonly config?: unknown;
  readonly env?: Record<string, string | undefined>;
  /** `--tools` value; omitted keeps Pi's default selection, which leaves grep off. */
  readonly tools?: string;
  readonly prepare?: (dirs: { workDir: string }) => void;
}

async function runCase(options: CaseOptions): Promise<HostRun> {
  const binaryPath = binary;
  if (binaryPath === undefined) throw new Error("host run requested without a binary");
  const root = makeScratch(`pi-replacement-${options.label}-`);
  cases.push(root);
  const agentDir = root.path("agent");
  const workDir = root.path("work");
  const scratchDir = root.path("run");
  for (const dir of [agentDir, workDir, scratchDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(workDir, "seed.txt"), SAMPLE_TEXT, "utf8");
  options.prepare?.({ workDir });

  return await runHost({
    binary: binaryPath,
    agentDir,
    workDir,
    scratchDir,
    plan: options.plan,
    wiring: true,
    ...(options.config === undefined ? {} : { config: options.config }),
    ...(options.tools === undefined ? {} : { tools: options.tools }),
    ...(options.env === undefined ? {} : { env: options.env }),
  });
}

function assertStarted(run: HostRun): void {
  assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
}

/** A host with no Gentle Shell marker: the gate's settled environment. */
const SETTLED_ENV: Record<string, string | undefined> = {
  PI_PROGRAM_STATUS_APP: undefined,
  GENTLE_PI_QUIET_TOOLS: "0",
};

/** A host beside Gentle Shell's quiet-tools: the gate's refusal environment, inherited by default. */
const QUIET_TOOLS_ENV: Record<string, string | undefined> = {
  PI_PROGRAM_STATUS_APP: "gentle-shell",
  GENTLE_PI_QUIET_TOOLS: undefined,
};

function replacementConfig(names: readonly string[]): unknown {
  return { integration: { mode: "replacement", replaceTools: [...names] } };
}

function writeDocs(workDir: string): void {
  const handbook = join(workDir, "docs", "handbook.md");
  mkdirSync(dirname(handbook), { recursive: true });
  writeFileSync(handbook, HANDBOOK, "utf8");
  writeFileSync(join(workDir, "settings.json"), SETTINGS_JSON, "utf8");
}

describe("in replacement mode this package answers with its own read payload", () => {
  test("the replacement owns read, exposes the selectors and keeps the native fields", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "read-replacement",
      config: replacementConfig(["read"]),
      env: SETTLED_ENV,
      prepare: ({ workDir }) => writeDocs(workDir),
      plan: {
        steps: [
          { calls: [{ tool: "read", args: { path: "seed.txt" }, callId: "plain" }] },
          { calls: [{ tool: "read", args: { path: "seed.txt", offset: 2, limit: 1 }, callId: "paged" }] },
          {
            calls: [
              {
                tool: "read",
                args: { path: "docs/handbook.md", section: "Project handbook > Usage > Configuration" },
                callId: "section",
              },
            ],
          },
          { calls: [{ tool: "read", args: { path: "settings.json", key: "/service/name" }, callId: "key" }] },
          {
            calls: [
              { tool: "read", args: { path: "docs/handbook.md", section: "Intro", key: "/a" }, callId: "conflict" },
            ],
          },
          {
            calls: [
              { tool: "read", args: { path: "settings.json", section: "Configuration" }, callId: "wrong-format" },
            ],
          },
        ],
        finalText: "read replacement complete",
      },
    });
    assertStarted(run);

    // One same-name registration replaces the host's own definition silently, with our parameters.
    assert.doesNotMatch(run.outcome.stderr, /conflicts with/);
    assert.equal(readOwner(run)?.path, PROBE_EXTENSION, "this package owns read");
    assert.deepEqual(readOwner(run)?.parameterKeys, REPLACEMENT_READ_PARAMETERS);
    assert.equal(activeTools(run).includes("read"), true);

    // The native half is untouched: same bytes, same paging notice, same error shapes.
    assert.equal(text(resultOf(run, "probe-plain")), SAMPLE_TEXT);
    const paged = text(resultOf(run, "probe-paged"));
    assert.match(paged, /^BETA_MARKER/);
    assert.match(paged, /2 more lines in file\. Use offset=3 to continue\./);
    assert.equal(resultOf(run, "probe-paged")?.isError, false);

    // The selector half returns the file's own bytes, cut exactly at the section boundary.
    const section = text(resultOf(run, "probe-section"));
    assert.equal(section, "### Configuration\n\nInner usage retries.\n\n");
    assert.doesNotMatch(section, /Setup body/);
    assert.equal(resultOf(run, "probe-section")?.isError, false);
    // The replacement's `details` reach the host unchanged: the span and the hash it verified.
    const sectionDetails = resultOf(run, "probe-section")?.detailsKeys ?? [];
    for (const key of ["selector", "value", "relativePath", "startLine", "endLine", "contentHash", "parser"]) {
      assert.ok(sectionDetails.includes(key), `details carry ${key}: ${sectionDetails.join(",")}`);
    }
    // Its structured content stays the native read's shape: the text itself, not a second object.
    assert.equal(resultOf(run, "probe-section")?.structuredKeys, undefined);

    assert.equal(text(resultOf(run, "probe-key")), '"widget-service"');

    // A contradictory selector is an error in the host loop, with the conflict named.
    const conflict = resultOf(run, "probe-conflict");
    assert.equal(conflict?.isError, true);
    assert.equal(text(conflict), 'read: "section" and "key" are mutually exclusive; pass exactly one of them.');

    const wrongFormat = resultOf(run, "probe-wrong-format");
    assert.equal(wrongFormat?.isError, true);
    assert.equal(
      text(wrongFormat),
      'read: section "Configuration" cannot be resolved from settings.json: sections are ' +
        "addressable only in Markdown; settings.json is classified as json",
    );

    // The adapter reports the mode the host shows, from observed ownership, not from configuration.
    const report = compat(run);
    assert.equal(report.mode.mode, "replacement");
    assert.equal(report.mode.configured, "replacement");
    assert.deepEqual(report.mode.replaced, ["read"]);
    assert.ok(report.mode.preserved.includes("grep"), `grep stays native: ${report.mode.preserved.join(",")}`);
  });

  test("grep is requested but stays the host's own tool", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "grep-stays-native",
      config: replacementConfig(["read", "grep"]),
      env: SETTLED_ENV,
      tools: "read, grep",
      plan: {
        steps: [{ calls: [{ tool: "grep", args: { pattern: "BETA_MARKER" }, callId: "grep" }] }],
        finalText: "grep native",
      },
    });
    assertStarted(run);

    assert.equal(owner(run, "grep")?.path, "builtin:grep", "grep is not replaced in this slice");
    assert.equal(readOwner(run)?.path, PROBE_EXTENSION, "read is still replaced");
    assert.match(text(resultOf(run, "probe-grep")), /BETA_MARKER/);
    const report = compat(run);
    assert.deepEqual(report.mode.replaced, ["read"]);
    assert.ok(report.mode.preserved.includes("grep"));
  });

  test("the gate allows a Gentle Shell launcher once quiet tools are disabled", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "quiet-tools-disabled",
      config: replacementConfig(["read"]),
      env: { PI_PROGRAM_STATUS_APP: "gentle-shell", GENTLE_PI_QUIET_TOOLS: "0" },
      plan: { steps: [{ calls: [{ tool: "read", args: { path: "seed.txt" }, callId: "plain" }] }] },
    });
    assertStarted(run);

    assert.equal(readOwner(run)?.path, PROBE_EXTENSION);
    assert.deepEqual(readOwner(run)?.parameterKeys, REPLACEMENT_READ_PARAMETERS);
    assert.doesNotMatch(run.outcome.stderr, /pre-registration gate declined/);
    assert.equal(text(resultOf(run, "probe-plain")), SAMPLE_TEXT);
  });
});

describe("the pre-registration gate fails closed beside a same-name registrar", () => {
  test("quiet tools beside Gentle Shell leave read native, keep the host starting and report why", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "gate-declined",
      config: replacementConfig(["read"]),
      env: QUIET_TOOLS_ENV,
      plan: { steps: [{ calls: [{ tool: "read", args: { path: "seed.txt" }, callId: "plain" }] }] },
    });
    // The whole point of the gate: no load-time conflict, no aborted session, no lost `pi`.
    assertStarted(run);
    assert.doesNotMatch(run.outcome.stderr, /conflicts with/);

    assert.equal(readOwner(run)?.path, "builtin:read", "no same-name tool was registered");
    assert.deepEqual(readOwner(run)?.parameterKeys, NATIVE_READ_PARAMETERS);
    assert.equal(text(resultOf(run, "probe-plain")), SAMPLE_TEXT, "the host's own read answered");

    // One diagnostic naming the reason and the two ways to proceed (ADR-0012, decision 2).
    assert.match(
      run.outcome.stderr,
      /code-intelligence: same-name replacement was requested for read; the pre-registration gate declined: Gentle Shell markers are set \(PI_PROGRAM_STATUS_APP\) and GENTLE_PI_QUIET_TOOLS is not 0, so Gentle Shell quiet tools are expected to register the same names\. No same-name tool was registered\. Set GENTLE_PI_QUIET_TOOLS=0 to disable Gentle Shell quiet tools, or keep integration\.mode "augmented"\./,
    );

    // The adapter never claims a replacement it did not register.
    const report = compat(run);
    assert.equal(report.mode.configured, "replacement");
    assert.equal(report.mode.mode, "augmented");
    assert.deepEqual(report.mode.replaced, []);
    assert.match(report.mode.reason, /replacement was requested for read but this package registered no same-name tool/);
  });
});

describe("augmented mode is untouched", () => {
  test("nothing is registered and the native tool ignores a selector argument", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "augmented",
      config: { features: { explore: true, recall: true, outputShaping: true } },
      env: SETTLED_ENV,
      prepare: ({ workDir }) => writeDocs(workDir),
      plan: {
        steps: [
          {
            calls: [{ tool: "read", args: { path: "docs/handbook.md", section: "Project handbook" }, callId: "read" }],
          },
        ],
        finalText: "augmented mode complete",
      },
    });
    assertStarted(run);

    assert.equal(readOwner(run)?.path, "builtin:read", "augmented mode registers no native name");
    assert.deepEqual(readOwner(run)?.parameterKeys, NATIVE_READ_PARAMETERS);
    // The host's own tool returns the whole file and ignores the argument it does not declare.
    const native = text(resultOf(run, "probe-read"));
    assert.match(native, /# Project handbook/);
    assert.match(native, /Inner usage retries/);
    assert.match(native, /Setup body/);

    const report = compat(run);
    assert.equal(report.mode.mode, "augmented");
    assert.deepEqual(report.mode.replaced, []);
  });
});

/**
 * E02 on the real host: the annotation is a separate block after the bytes the host's tool would
 * have returned, it is absent while `features.augmentation` ships off, and it never changes the
 * programmatic surface. Both cases use the same fixture and the same calls, so the only difference
 * between them is the flag.
 */
describe("the augmentation arm annotates the owned read on the real host", () => {
  const ANNOTATION = /\[pi-code-intelligence annotation\]\n[\s\S]*?\n\[\/pi-code-intelligence annotation\]\n$/;

  function augmentationConfig(enabled: boolean): unknown {
    return {
      integration: { mode: "replacement", replaceTools: ["read"] },
      features: { augmentation: enabled },
    };
  }

  function reads(): CompatProbePlan {
    return {
      steps: [
        { calls: [{ tool: "read", args: { path: "docs/handbook.md" }, callId: "document" }] },
        { calls: [{ tool: "read", args: { path: "settings.json", key: "/service/name" }, callId: "value" }] },
      ],
      finalText: "read augmentation complete",
    };
  }

  test("with the arm on, a Markdown read and a configuration read each carry one delimited block", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "augmentation-on",
      config: augmentationConfig(true),
      env: SETTLED_ENV,
      prepare: ({ workDir }) => writeDocs(workDir),
      plan: reads(),
    });
    assertStarted(run);
    assert.equal(readOwner(run)?.path, PROBE_EXTENSION, "the annotation lives in the owned read");

    // The native bytes stay an exact prefix; the block is appended after them.
    const document = text(resultOf(run, "probe-document"));
    assert.equal(document.startsWith(HANDBOOK), true, document);
    assert.match(document, ANNOTATION);
    assert.match(document, /Document docs\/handbook\.md: section "Project handbook" — verified lines 1-\d+ \(markdown\/1, sha256:[0-9a-f]{12}\)/);
    assert.match(document, /Setup body\./, "every native line stays visible");

    const value = text(resultOf(run, "probe-value"));
    assert.equal(value.startsWith('"widget-service"'), true, value);
    assert.match(value, /Configuration settings\.json: key path "\/service\/name" — verified lines \d+-\d+/);
    assert.equal(resultOf(run, "probe-value")?.structuredKeys, undefined);
  });

  test("with the arm off, the same two reads carry no annotation at all", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "augmentation-off",
      config: augmentationConfig(false),
      env: SETTLED_ENV,
      prepare: ({ workDir }) => writeDocs(workDir),
      plan: reads(),
    });
    assertStarted(run);

    const document = text(resultOf(run, "probe-document"));
    assert.equal(document, HANDBOOK, "a plain read is the host's own bytes, byte for byte");
    assert.doesNotMatch(document, /pi-code-intelligence annotation/);

    const value = text(resultOf(run, "probe-value"));
    assert.equal(value, '"widget-service"');
    assert.doesNotMatch(value, /pi-code-intelligence annotation/);
  });
});
