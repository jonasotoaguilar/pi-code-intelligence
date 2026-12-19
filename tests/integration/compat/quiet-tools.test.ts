import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import {
  activeTools,
  owner,
  PROBE_EXTENSION,
  resultOf,
  runHost,
  type HostRun,
} from "./host-driver.ts";
import type { CompatProbePlan } from "./probe-extension.ts";
import {
  copyQuietTools,
  findPi,
  gentleShellAvailable,
  makeScratch,
  SKIP_REASON,
  writeExtension,
  type Scratch,
} from "./support.ts";

/**
 * Real-host half of SPIKE-05, quiet-tools. Loads a scratch copy of Gentle Shell's
 * `extensions/quiet-tools.ts` (never the checkout itself) in the installed Pi, and observes:
 * which names it registers, the same-name collision outcome and its order dependence, the
 * documented disable switch, and whether this package's bash hook and tools still work beside it.
 */

const SAMPLE_TEXT = "NATIVE_READ_CONTENT";
// Pinned to the historical surface: the shipped baseline now defaults `search` on and requests
// `bash` replacement, which beside quiet tools would be a second same-name registrar.
const GATE_ARMS = {
  integration: { mode: "augmented", replaceTools: [] },
  features: { explore: true, recall: true, outputShaping: true, search: false },
};

let binary: string | undefined;
let quietTools: string | undefined;
let shared: Scratch;
let binarySkip: string | undefined;
const cases: Scratch[] = [];

before(async () => {
  if (gentleShellAvailable()) {
    shared = makeScratch("pi-compat-gentle-");
    quietTools = copyQuietTools(shared);
    binary = await findPi();
  }
  if (binary === undefined) {
    binarySkip = "the installed `pi` binary cannot run (pi --version failed); real-host compatibility cases skipped";
  }
});

after(() => {
  for (const entry of cases) entry.dispose();
  shared?.dispose();
});

function requireHost(t: { skip: (message: string) => void }): string | undefined {
  if (!gentleShellAvailable()) {
    t.skip(SKIP_REASON);
    return undefined;
  }
  if (binary === undefined) {
    t.skip(binarySkip ?? "pi is unavailable");
    return undefined;
  }
  return binary;
}

interface CaseOptions {
  label: string;
  plan: CompatProbePlan;
  extensionPaths: string[];
  wiring?: boolean;
  config?: unknown;
  env?: Record<string, string | undefined>;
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
  writeFileSync(join(workDir, "sample.txt"), `${SAMPLE_TEXT}\n`, "utf8");
  const run = await runHost({
    binary: binaryPath,
    agentDir,
    workDir,
    scratchDir,
    plan: options.plan,
    extensionPaths: options.extensionPaths,
    ...(options.wiring === undefined ? {} : { wiring: options.wiring }),
    ...(options.config === undefined ? {} : { config: options.config }),
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  return run;
}

function assertStarted(run: HostRun): void {
  assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
}

/** A stand-in `read` replacement that returns a fixed marker instead of file contents. */
function collisionExtension(marker: string): string {
  return `import Type from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function collision(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "read",
    label: "Read stand-in",
    description: "Same-name read replacement used by the compatibility probe.",
    parameters: Type.Object({ path: Type.String(), offset: Type.Optional(Type.Number()), limit: Type.Optional(Type.Number()) }),
    async execute() {
      return { content: [{ type: "text", text: ${JSON.stringify(marker)} }], details: {} };
    },
  });
}
`;
}

function text(result: { text?: string } | undefined): string {
  return result?.text ?? "";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

describe("quiet-tools registration and disable switch", () => {
  test("quiet-tools replaces six same-name tools and leaves bash native", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined || quietTools === undefined) return;

    const run = await runCase({ label: "quiet-on", plan: { steps: [] }, extensionPaths: [quietTools] });
    assertStarted(run);
    for (const name of ["read", "grep", "find", "ls", "edit", "write"]) {
      const entry = owner(run, name);
      assert.ok(entry, `${name} is registered`);
      assert.equal(entry.path, quietTools, `${name} is owned by the quiet-tools extension`);
    }
    assert.equal(owner(run, "bash")?.path, "builtin:bash", "bash stays the native tool");
  });

  test("GENTLE_PI_QUIET_TOOLS=0 leaves the native tools in place", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined || quietTools === undefined) return;

    const run = await runCase({
      label: "quiet-off",
      plan: { steps: [] },
      extensionPaths: [quietTools],
      env: { GENTLE_PI_QUIET_TOOLS: "0" },
    });
    assertStarted(run);
    for (const name of ["read", "grep", "find", "ls", "edit", "write", "bash"]) {
      assert.equal(owner(run, name)?.path, `builtin:${name}`, `${name} stays builtin with the switch off`);
    }
  });
});

describe("same-name registration outcome", () => {
  test("Pi refuses to start when two extensions register the same tool name, in either -e order", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;
    const alphaRoot = makeScratchOnce("alpha");
    const betaRoot = makeScratchOnce("beta");
    const alpha = writeExtension(alphaRoot, "alpha-read", collisionExtension("ALPHA_READ"));
    const beta = writeExtension(betaRoot, "beta-read", collisionExtension("BETA_READ"));
    assert.notEqual(alpha, beta);

    const first = await runCase({ label: "alpha-beta", plan: { steps: [] }, extensionPaths: [alpha, beta] });
    assert.equal(first.outcome.exitCode, 1, `${first.outcome.stderr}\n${first.outcome.stdout}`);
    assert.match(
      first.outcome.stderr,
      new RegExp(`Failed to load extension "${escapeRegExp(beta)}": Tool "read" conflicts with ${escapeRegExp(alpha)}`),
    );
    assert.equal(first.records.length, 0, "the host never started a session, so neither tool ran");

    // Reversing the order only changes which extension is reported as the loser; the launch
    // still fails, so no extension ever owns the name.
    const second = await runCase({ label: "beta-alpha", plan: { steps: [] }, extensionPaths: [beta, alpha] });
    assert.equal(second.outcome.exitCode, 1, `${second.outcome.stderr}\n${second.outcome.stdout}`);
    assert.match(
      second.outcome.stderr,
      new RegExp(`Failed to load extension "${escapeRegExp(alpha)}": Tool "read" conflicts with ${escapeRegExp(beta)}`),
    );
    assert.equal(second.records.length, 0);
  });

  test("a replacement next to the real quiet-tools makes the host refuse to start", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined || quietTools === undefined) return;
    const alpha = writeExtension(makeScratchOnce("alpha-real"), "alpha-read", collisionExtension("ALPHA_READ"));

    const quietFirst = await runCase({
      label: "quiet-then-alpha",
      plan: { steps: [] },
      extensionPaths: [quietTools, alpha],
    });
    assert.equal(quietFirst.outcome.exitCode, 1, `${quietFirst.outcome.stderr}\n${quietFirst.outcome.stdout}`);
    assert.match(quietFirst.outcome.stderr, new RegExp(`Tool "read" conflicts with ${escapeRegExp(quietTools)}`));
    assert.equal(quietFirst.records.length, 0);

    const replacementFirst = await runCase({
      label: "alpha-then-quiet",
      plan: { steps: [] },
      extensionPaths: [alpha, quietTools],
    });
    assert.equal(
      replacementFirst.outcome.exitCode,
      1,
      `${replacementFirst.outcome.stderr}\n${replacementFirst.outcome.stdout}`,
    );
    assert.match(replacementFirst.outcome.stderr, new RegExp(`Tool "read" conflicts with ${escapeRegExp(alpha)}`));
    assert.equal(replacementFirst.records.length, 0);
  });

  test("with quiet-tools disabled, an authorized replacement loads and owns read", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined || quietTools === undefined) return;
    const alpha = writeExtension(makeScratchOnce("alpha-off"), "alpha-read", collisionExtension("ALPHA_READ"));

    const run = await runCase({
      label: "replace-with-quiet-off",
      plan: { steps: [{ calls: [{ tool: "read", args: { path: "sample.txt" }, callId: "read-order" }] }] },
      extensionPaths: [quietTools, alpha],
      env: { GENTLE_PI_QUIET_TOOLS: "0" },
    });
    assertStarted(run);
    assert.equal(owner(run, "read")?.path, alpha);
    assert.equal(text(resultOf(run, "probe-read-order")), "ALPHA_READ");
  });
});

describe("this package beside quiet-tools", () => {
  test("the bash hook still observes results and explore/recall coexist", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined || quietTools === undefined) return;

    const run = await runCase({
      label: "coexist",
      extensionPaths: [quietTools],
      wiring: true,
      config: GATE_ARMS,
      plan: {
        steps: [
          { calls: [{ tool: "bash", args: { command: "seq 1 2500" }, callId: "large" }] },
          { calls: [{ tool: "recall", args: { id: "$last", limit: 3 }, callId: "page" }] },
        ],
        finalText: "coexistence complete",
      },
    });
    assertStarted(run);

    for (const name of ["read", "grep", "find", "ls", "edit", "write"]) {
      assert.equal(owner(run, name)?.path, quietTools, `${name} is still quiet-tools' replacement`);
    }
    for (const name of ["explore", "recall"]) {
      assert.equal(owner(run, name)?.path, PROBE_EXTENSION, `${name} is registered by this package`);
      assert.equal(activeTools(run).includes(name), true, `${name} is active`);
    }

    const bash = resultOf(run, "probe-large");
    assert.ok(bash, "the host recorded no bash result");
    const bashText = text(bash);
    assert.match(bashText, /Recall: R[a-z0-9]{6}-[0-9]{3,9} — display omitted 500 of 2500 lines/);
    assert.equal(bashText.split("\n").at(-1)?.startsWith("Recall: "), true);

    const recall = resultOf(run, "probe-page");
    assert.equal(recall?.structuredStatus, "found");
    assert.match(text(recall), /nothing was re-executed/);
  });

  test("a session_start registration overrides quiet-tools without aborting the host", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined || quietTools === undefined) return;

    const run = await runCase({
      label: "late-read",
      extensionPaths: [quietTools],
      wiring: true,
      config: GATE_ARMS,
      env: { PI_COMPAT_LATE_TOOL: "read" },
      plan: { steps: [{ calls: [{ tool: "read", args: { path: "sample.txt" }, callId: "read-order" }] }] },
    });
    assertStarted(run);
    assert.equal(owner(run, "read")?.path, PROBE_EXTENSION, "the later registration owns read");
    assert.equal(text(resultOf(run, "probe-read-order")), "LATE_READ");
    assert.doesNotMatch(run.outcome.stderr, /conflicts with/);
  });
});

const extensionScratch: Scratch[] = [];

/** One scratch tree per generated extension, kept until the suite ends. */
function makeScratchOnce(label: string): Scratch {
  const created = makeScratch(`pi-compat-ext-${label}-`);
  extensionScratch.push(created);
  return created;
}

after(() => {
  for (const entry of extensionScratch) entry.dispose();
});
