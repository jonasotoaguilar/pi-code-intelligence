import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { AUGMENTATION_ANNOTATION_CLOSE, AUGMENTATION_ANNOTATION_OPEN } from "../../../lib/intelligence/augmentation/index.ts";
import { owner, resultOf, runHost, type HostRun } from "./host-driver.ts";
import type { CompatProbePlan } from "./probe-extension.ts";
import { findPi, makeScratch, type Scratch } from "./support.ts";

/**
 * T27 on the real host: what an appended annotation does at the host's own result cap.
 *
 * The `read` replacement appends one annotation block to the text the host's `read` returned. That
 * text may already be capped by the host itself (2000 lines or 51 200 bytes), so two things are
 * observed here against a control run of the same fixture with the annotation arm off:
 *
 * 1. the capped bytes are the caller's, unchanged, and the block follows them — the cap is the
 *    host's decision and appending must not rewrite it;
 * 2. a file the arm has no unit claim for is silent whether the host caps it or not, which is a
 *    property of the provider's own limit and not an effect of the cap.
 *
 * The cap is proved without depending on the host's notice wording: each fixture is longer than the
 * cap, so the control text must not carry the fixture's own last line while it does carry the first.
 */

/** The host's own result cap, restated so the fixtures are built past it on purpose. */
const HOST_CAP_LINES = 2000;
const HOST_CAP_BYTES = 51_200;

/** A Markdown file that starts at a heading and passes the byte cap with few lines. */
const WIDE = "cap/wide.md";
/** The same shape past the line cap, in few bytes. */
const TALL = "cap/tall.md";
/** The same shape and the same heading, well under both caps: proof the arm is not silent here. */
const SHORT = "cap/short.md";

const WIDE_LAST = "row-60";
const TALL_LAST = "line-2100";

function wideFile(): string {
  const lines = ["# Wide"];
  for (let index = 1; index <= 60; index += 1) lines.push(`row-${String(index)} ${"x".repeat(1300)}`);
  return `${lines.join("\n")}\n`;
}

function tallFile(): string {
  const lines = ["# Tall"];
  for (let index = 1; index <= HOST_CAP_LINES + 100; index += 1) lines.push(`line-${String(index)}`);
  return `${lines.join("\n")}\n`;
}

function shortFile(): string {
  const lines = ["# Short"];
  for (let index = 1; index <= 30; index += 1) lines.push(`line-${String(index)}`);
  return `${lines.join("\n")}\n`;
}

const PLAN: CompatProbePlan = {
  steps: [
    {
      calls: [
        { tool: "read", args: { path: WIDE }, callId: "wide" },
        { tool: "read", args: { path: TALL }, callId: "tall" },
        { tool: "read", args: { path: SHORT }, callId: "short" },
        // The same two files read under both caps: if the arm speaks here and not above, the cap is
        // the only difference and the silence would be the cap's doing rather than the provider's.
        { tool: "read", args: { path: WIDE, limit: 20 }, callId: "wide-under" },
        { tool: "read", args: { path: TALL, limit: 1500 }, callId: "tall-under" },
      ],
    },
  ],
  finalText: "past-cap complete",
};

/** A host with no Gentle Shell marker: the gate's settled environment. */
const SETTLED_ENV: Record<string, string | undefined> = {
  PI_PROGRAM_STATUS_APP: undefined,
  GENTLE_PI_QUIET_TOOLS: "0",
};

const REPLACEMENT_READ = { integration: { mode: "replacement", replaceTools: ["read"] } } as const;
const AUGMENTED_READ = { ...REPLACEMENT_READ, features: { augmentation: true } } as const;

let binary: string | undefined;
let binarySkip: string | undefined;
const cases: Scratch[] = [];

before(async () => {
  binary = await findPi();
  if (binary === undefined) {
    binarySkip = "the installed `pi` binary cannot run (pi --version failed); real-host cap cases skipped";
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

async function runCase(options: { readonly label: string; readonly config: unknown }): Promise<HostRun> {
  const binaryPath = binary;
  if (binaryPath === undefined) throw new Error("host run requested without a binary");
  const root = makeScratch(`pi-cap-${options.label}-`);
  cases.push(root);
  const agentDir = root.path("agent");
  const workDir = root.path("work");
  const scratchDir = root.path("run");
  for (const dir of [agentDir, workDir, scratchDir]) mkdirSync(dir, { recursive: true });
  mkdirSync(join(workDir, "cap"), { recursive: true });
  writeFileSync(join(workDir, WIDE), wideFile(), "utf8");
  writeFileSync(join(workDir, TALL), tallFile(), "utf8");
  writeFileSync(join(workDir, SHORT), shortFile(), "utf8");

  return await runHost({
    binary: binaryPath,
    agentDir,
    workDir,
    scratchDir,
    plan: PLAN,
    wiring: true,
    config: options.config,
    env: SETTLED_ENV,
  });
}

function assertStarted(run: HostRun): void {
  assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
}

/** The block one call added on top of the control's text, or `""` when it added nothing. */
function appendedBy(control: HostRun, augmented: HostRun, callId: string): string {
  const before = text(resultOf(control, `probe-${callId}`));
  const after = text(resultOf(augmented, `probe-${callId}`));
  assert.equal(after.startsWith(before), true, `${callId}: appending changed the bytes the host returned`);
  return after.slice(before.length);
}

describe("in replacement mode an appended annotation meets the host's result cap", () => {
  test("the capped bytes are unchanged and the block follows them", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const control = await runCase({ label: "control", config: REPLACEMENT_READ });
    assertStarted(control);
    const augmented = await runCase({ label: "augmented", config: AUGMENTED_READ });
    assertStarted(augmented);

    // Both runs loaded this package's `read`, so the control is the same code path with one arm
    // switched off rather than the host's own tool.
    assert.equal(owner(control, "read")?.path, owner(augmented, "read")?.path);
    assert.doesNotMatch(augmented.outcome.stderr, /conflicts with/);

    // The arm is live on this fixture shape, so the capped case below is not vacuous.
    assert.ok(appendedBy(control, augmented, "short").includes(AUGMENTATION_ANNOTATION_OPEN));

    const cappedBefore = text(resultOf(control, "probe-wide"));
    const cappedAfter = text(resultOf(augmented, "probe-wide"));

    // The byte cap was reached: the fixture's last row is missing and the cap's byte budget holds.
    assert.equal(cappedBefore.includes(WIDE_LAST), false, "the byte cap was not reached, so nothing is observed");
    assert.equal(cappedBefore.includes("row-1 "), true);
    assert.ok(
      Buffer.byteLength(cappedBefore, "utf8") <= HOST_CAP_BYTES,
      `the host returned more than its own byte cap: ${String(Buffer.byteLength(cappedBefore, "utf8"))}`,
    );

    const block = appendedBy(control, augmented, "wide");
    assert.ok(block.length > 0, "the block was dropped by the cap");
    assert.equal(block.includes(AUGMENTATION_ANNOTATION_OPEN), true);
    assert.equal(block.trimEnd().endsWith(AUGMENTATION_ANNOTATION_CLOSE), true, "the block is not at the tail");
    assert.ok(block.includes(WIDE), "the block does not name the file it describes");
    assert.match(block, /sha256:[0-9a-f]{12}/u, "the block states no verified hash");

    // The consequence, stated rather than left implicit: the delivered text is the capped text plus
    // the block, so the host's cap is no longer the ceiling of what the model receives.
    assert.equal(
      Buffer.byteLength(cappedAfter, "utf8"),
      Buffer.byteLength(cappedBefore, "utf8") + Buffer.byteLength(block, "utf8"),
    );
    assert.ok(Buffer.byteLength(cappedAfter, "utf8") > HOST_CAP_BYTES);
  });

  test("a file the arm has no unit claim for is silent with or without the cap", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const control = await runCase({ label: "tall-control", config: REPLACEMENT_READ });
    assertStarted(control);
    const augmented = await runCase({ label: "tall-augmented", config: AUGMENTED_READ });
    assertStarted(augmented);

    // The line cap was reached, so this call did return a prefix rather than the file.
    const cappedBefore = text(resultOf(control, "probe-tall"));
    assert.equal(cappedBefore.includes(TALL_LAST), false, "the line cap was not reached");

    // Silent past the cap …
    assert.equal(appendedBy(control, augmented, "tall"), "", "the arm spoke about a capped read");
    // … and silent under it, for the same file: the provider marks this unit truncated, so the
    // silence is the provider's own limit and not the host's cap.
    assert.equal(appendedBy(control, augmented, "tall-under"), "");
  });
});
