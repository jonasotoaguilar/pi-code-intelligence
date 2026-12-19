import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { activeTools, owner, PROBE_EXTENSION, resultOf, runHost } from "./host-driver.ts";
import { findPi, makeScratch, type Scratch } from "./support.ts";

/**
 * The shipped product baseline on the real host (unified-search-baseline S4-S5): with no
 * configuration at all, `search` is registered and — where the pre-registration gate permits —
 * `bash` is the package's same-name replacement carrying `workdir`, while `read` and `edit`
 * stay the host's own. No `--tools` list is passed in the default case: registration and the
 * host's normal load are what put the tools there, not an explicit selection.
 *
 * Two fallbacks are proven beside it: beside Gentle Shell quiet tools the gate declines, the
 * host starts, `bash` stays native (no `workdir`) and `search` still registers; and an explicit
 * configuration pinning the historical surface (`augmented`, `features.search: false`) is
 * honoured unchanged.
 */

const SAMPLE_TEXT = "ALPHA\nBETA_MARKER\nGAMMA\n";

let binary: string | undefined;
let binarySkip: string | undefined;
const cases: Scratch[] = [];

before(async () => {
  binary = await findPi();
  if (binary === undefined) {
    binarySkip = "the installed `pi` binary cannot run (pi --version failed); search-baseline cases skipped";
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

interface CaseOptions {
  readonly label: string;
  readonly config?: unknown;
  readonly env?: Record<string, string | undefined>;
  /** `--tools` value; omitted keeps Pi's default selection. */
  readonly tools?: string;
  readonly steps: Array<{ calls: Array<{ tool: string; args: Record<string, unknown>; callId: string }> }>;
}

async function runCase(options: CaseOptions) {
  const binaryPath = binary;
  if (binaryPath === undefined) throw new Error("host run requested without a binary");
  const root = makeScratch(`pi-search-baseline-${options.label}-`);
  cases.push(root);
  const agentDir = root.path("agent");
  const workDir = root.path("work");
  const scratchDir = root.path("run");
  for (const dir of [agentDir, workDir, scratchDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(workDir, "seed.txt"), SAMPLE_TEXT, "utf8");
  mkdirSync(join(workDir, "sub"), { recursive: true });
  writeFileSync(join(workDir, "sub", "nested.txt"), "NESTED_MARKER\n", "utf8");
  const siblingDir = root.path("other");
  mkdirSync(siblingDir, { recursive: true });
  writeFileSync(join(siblingDir, "other.txt"), "OTHER_MARKER\n", "utf8");

  const run = await runHost({
    binary: binaryPath,
    agentDir,
    workDir,
    scratchDir,
    wiring: true,
    plan: { steps: options.steps, finalText: "search baseline complete" },
    ...(options.config === undefined ? {} : { config: options.config }),
    ...(options.tools === undefined ? {} : { tools: options.tools }),
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  return { run, workDir };
}

function assertStarted(run: { outcome: { exitCode: number | null; stderr: string; stdout: string } }): void {
  assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
}

/** No Gentle Shell marker, quiet tools explicitly disabled: the gate allows replacement. */
const SETTLED_ENV: Record<string, string | undefined> = {
  PI_PROGRAM_STATUS_APP: undefined,
  GENTLE_PI_QUIET_TOOLS: "0",
};

/** Beside Gentle Shell quiet tools: the gate must decline and the host must still start. */
const QUIET_TOOLS_ENV: Record<string, string | undefined> = {
  PI_PROGRAM_STATUS_APP: "gentle-shell",
  GENTLE_PI_QUIET_TOOLS: undefined,
};

describe("the shipped search and bash baseline on the real host", () => {
  test("with no configuration, search registers and read/edit/bash are the package's compatible tools", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const { run, workDir } = await runCase({
      label: "default",
      env: SETTLED_ENV,
      steps: [
        { calls: [{ tool: "bash", args: { command: "pwd", workdir: "sub" }, callId: "in-sub" }] },
        { calls: [{ tool: "bash", args: { command: "pwd" }, callId: "in-root" }] },
        { calls: [{ tool: "read", args: { path: "seed.txt" }, callId: "read" }] },
        { calls: [{ tool: "search", args: { query: "BETA_MARKER", mode: "text" }, callId: "search" }] },
        { calls: [{ tool: "search", args: { query: "NESTED_MARKER", mode: "text", workdir: "sub" }, callId: "search-sub" }] },
        { calls: [{ tool: "search", args: { query: "OTHER_MARKER", mode: "text", workdir: "../other" }, callId: "search-sibling" }] },
      ],
    });
    assertStarted(run);

    assert.equal(owner(run, "search")?.path, PROBE_EXTENSION, "this package owns search by default");
    assert.equal(owner(run, "bash")?.path, PROBE_EXTENSION, "this package owns bash by default");
    assert.deepEqual(owner(run, "bash")?.parameterKeys, ["command", "timeout", "workdir"]);
    assert.equal(owner(run, "read")?.path, PROBE_EXTENSION, "this package owns the compatible read");
    assert.equal(owner(run, "edit")?.path, PROBE_EXTENSION, "this package owns the compatible edit");
    assert.ok(owner(run, "read")?.parameterKeys?.includes("reads"), "read publishes its batch form");
    assert.ok(owner(run, "edit")?.parameterKeys?.includes("replace_all"), "edit publishes replace_all");

    // `workdir` applies to its own call only: the next call starts from the session cwd again.
    assert.match(text(resultOf(run, "probe-in-sub")), new RegExp(`${workDir}/sub\\s*$`, "m"));
    const rootText = text(resultOf(run, "probe-in-root"));
    assert.match(rootText, new RegExp(`${workDir}\\s*$`, "m"));
    assert.doesNotMatch(rootText, /\/sub\s*$/m);

    assert.equal(resultOf(run, "probe-read")?.isError, false);
    assert.match(text(resultOf(run, "probe-read")), /BETA_MARKER/);
    assert.equal(resultOf(run, "probe-search")?.isError, false);
    assert.match(text(resultOf(run, "probe-search")), /seed\.txt:2: BETA_MARKER/);
    assert.equal(resultOf(run, "probe-search-sub")?.isError, false, "a relative workdir targets a subdirectory");
    assert.match(text(resultOf(run, "probe-search-sub")), /nested\.txt:1: NESTED_MARKER/);
    assert.equal(resultOf(run, "probe-search-sibling")?.isError, false, "a workdir outside the call cwd resolves its own workspace");
    assert.match(text(resultOf(run, "probe-search-sibling")), /other\.txt:1: OTHER_MARKER/);
  });

  test("a removed workdir alias does not search its cached target", async (t) => {
    if (requireHost(t) === undefined) return;
    const args = { query: "NESTED_MARKER", mode: "text", workdir: "alias" };
    const { run } = await runCase({
      label: "removed-workdir",
      env: SETTLED_ENV,
      steps: [
        { calls: [{ tool: "bash", args: { command: "ln -s sub alias" }, callId: "link" }] },
        { calls: [{ tool: "search", args, callId: "prime" }] },
        { calls: [{ tool: "bash", args: { command: "unlink alias" }, callId: "unlink" }] },
        { calls: [{ tool: "search", args, callId: "after" }] },
      ],
    });
    assertStarted(run);
    assert.equal(resultOf(run, "probe-link")?.isError, false);
    assert.match(text(resultOf(run, "probe-prime")), /nested\.txt:1: NESTED_MARKER/);
    assert.equal(resultOf(run, "probe-unlink")?.isError, false);
    const after = resultOf(run, "probe-after");
    assert.equal(after?.isError, true);
    assert.match(text(after), /^Error: .*alias/m);
    assert.doesNotMatch(text(after), /nested\.txt:1: NESTED_MARKER/);
  });

  test("beside quiet tools the gate declines bash, the host still starts, and search still registers", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const { run } = await runCase({
      label: "gate-declined",
      env: QUIET_TOOLS_ENV,
      steps: [{ calls: [{ tool: "bash", args: { command: "printf 'ALPHA\\n'" }, callId: "native-bash" }] }],
    });
    assertStarted(run);

    assert.equal(owner(run, "bash")?.path, "builtin:bash", "the host keeps its own bash");
    assert.deepEqual(owner(run, "bash")?.parameterKeys, ["command", "timeout"], "no workdir on the native schema");
    assert.equal(owner(run, "search")?.path, PROBE_EXTENSION, "search is not a same-name tool and still registers");
    assert.equal(text(resultOf(run, "probe-native-bash")), "ALPHA\n");
  });

  test("an explicit historical pin (augmented, search off) is honoured unchanged", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const { run } = await runCase({
      label: "pinned",
      env: SETTLED_ENV,
      config: {
        integration: { mode: "augmented", replaceTools: [] },
        features: { search: false },
      },
      steps: [{ calls: [{ tool: "bash", args: { command: "printf 'ALPHA\\n'" }, callId: "native-bash" }] }],
    });
    assertStarted(run);

    assert.equal(owner(run, "bash")?.path, "builtin:bash");
    assert.deepEqual(owner(run, "bash")?.parameterKeys, ["command", "timeout"]);
    assert.equal(owner(run, "search"), undefined, "search is not registered when pinned off");
    assert.equal(activeTools(run).includes("search"), false);
    assert.equal(text(resultOf(run, "probe-native-bash")), "ALPHA\n");
  });
});
