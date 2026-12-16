/**
 * T18 on the real host: the owned `bash` runs the shell the host would run.
 *
 * The replacement hands `createBashToolDefinition` its own `shellPath`, and the host never gives that
 * factory the raw setting: `SettingsManager.getShellPath()` normalizes it first
 * (`settings-manager.js:784-786`) and only the normalized value reaches the host's own definition
 * (`agent-session.js:3126-3135`). Passing the raw snapshot through — which this tool did — therefore
 * diverged for any path the normalization changes: with `shellPath: "~/custom-bash"` the native tool
 * ran the script and the replacement answered `Custom shell path not found: ~/custom-bash`.
 *
 * This is the matrix that defect needs, on one real host, in both configurations: three path shapes
 * (a tilde, an absolute path, an unset value) × the replaced `bash` and the native one. The script
 * announces itself (`SHELL`) and then execs the shell that runs the command, so the text proves which
 * shell ran, and the command prefix the host applies proves the rest of the settings still arrive.
 * Nothing here reaches a paid model: `PI_OFFLINE=1`, a scripted provider and an isolated agent
 * directory only.
 */

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import {
  assertTempPath,
  findHost,
  makeScratch,
  startHost,
  type HostBinary,
  type HostSession,
  type Scratch,
} from "../support/host-harness.ts";
import type { ProbeRecord } from "../visibility/probe-extension.ts";

const PACKAGE_EXTENSION = fileURLToPath(new URL("../../../extensions/index.ts", import.meta.url));
const VISIBILITY_PROBE = fileURLToPath(new URL("../visibility/probe-extension.ts", import.meta.url));

/** Announces the shell, then runs the command in `/bin/bash` exactly as the host would. */
const CUSTOM_SHELL = "#!/bin/sh\nprintf 'SHELL\\n'\nexec /bin/bash \"$@\"\n";

const SKIP_HOST =
  "the pinned Pi host cannot run (`PI_SPIKE_PI_BIN` or the CLI bundle failed): the shell-settings cases skipped";

let host: HostBinary | undefined;
const scratches: Scratch[] = [];

before(() => {
  host = findHost({ overrideEnv: "PI_SPIKE_PI_BIN" });
});

after(() => {
  for (const scratch of scratches) scratch.dispose();
});

/** The two configurations the matrix compares: this package's `bash`, and the host's own. */
type Configuration = "replaced" | "native";

/** The path shape, named against the run's own home directory so `~` and an absolute path agree. */
type ShellPathShape = (home: string) => string | undefined;

const TILDE: ShellPathShape = () => "~/custom-bash";
const ABSOLUTE: ShellPathShape = (home) => join(home, "custom-bash");
const UNSET: ShellPathShape = () => undefined;

function configOf(configuration: Configuration): unknown {
  return configuration === "replaced"
    ? { integration: { mode: "replacement", replaceTools: ["bash"] } }
    : {};
}

interface Run {
  readonly session: HostSession<ProbeRecord>;
}

/**
 * One isolated host with one shape, one command prefix and one configuration. The script is written
 * into the run's own home, so `~` expands inside the run and nothing touches the real home.
 */
async function run(input: { readonly configuration: Configuration; readonly shape: ShellPathShape }): Promise<Run> {
  if (host === undefined) throw new Error("host case started without a host");
  const scratch = makeScratch("pi-bash-shell-");
  scratches.push(scratch);
  const home = scratch.path("home");
  const configDirectory = scratch.path("agent", "code-intelligence");
  for (const directory of [home, configDirectory]) {
    assertTempPath(directory);
    mkdirSync(directory, { recursive: true });
  }
  const script = join(home, "custom-bash");
  writeFileSync(script, CUSTOM_SHELL, "utf8");
  chmodSync(script, 0o755);
  writeFileSync(join(configDirectory, "config.json"), JSON.stringify(configOf(input.configuration)), "utf8");
  const shellPath = input.shape(home);

  const session = await startHost<ProbeRecord>({
    host,
    scratch,
    probe: VISIBILITY_PROBE,
    neighbors: [PACKAGE_EXTENSION],
    plan: {
      responses: [
        { calls: [{ tool: "bash", args: { command: "printf 'HOSTBYTES\\n'" }, callId: "call-bash" }] },
        { text: "done" },
      ],
      finalText: "done",
    },
    planEnv: "PI_VIS_PLAN",
    outEnv: "PI_VIS_OUT",
    provider: { provider: "visibility-probe", model: "visibility-probe-1" },
    tools: "bash",
    settings: {
      ...(shellPath === undefined ? {} : { shellPath }),
      shellCommandPrefix: "printf 'PREFIX\\n'",
    },
    env: { GENTLE_PI_QUIET_TOOLS: "0" },
    files: { "seed.txt": "ALPHA_MARKER\n" },
  });
  return { session };
}

/** The result the model received for the one command the plan asked for. */
function resultOf(session: HostSession<ProbeRecord>): { text: string; isError: boolean | undefined } {
  const record = session
    .observations()
    .find((entry) => entry.event === "tool_result" && entry.toolCallId === "call-bash");
  assert.ok(record, "the command's result was delivered");
  return { text: record.text ?? "", isError: record.isError };
}

/** One shape in one configuration: what the model received. */
async function outcomeOf(
  configuration: Configuration,
  shape: ShellPathShape,
): Promise<{ text: string; isError: boolean | undefined }> {
  const started = await run({ configuration, shape });
  try {
    await started.session.prompt("run the seed command");
    return resultOf(started.session);
  } finally {
    await started.session.close();
  }
}

/** The matrix: one path shape, both configurations, one expected text. */
async function agree(shape: ShellPathShape, expected: string, label: string): Promise<void> {
  const replaced = await outcomeOf("replaced", shape);
  const native = await outcomeOf("native", shape);
  assert.equal(replaced.text, native.text, `${label}: the owned bash and the native one agree on the text`);
  assert.equal(replaced.isError, native.isError, `${label}: the two agree on the error state`);
  assert.equal(replaced.text, expected, `${label}: the shell that ran is the one the setting names`);
  assert.equal(replaced.isError, false, `${label}: the host reports a successful command as no error`);
}

test("a tilde shell path runs the script the native host runs", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // The defect this case pins: the raw `~/custom-bash` reached the factory, so the replacement threw
  // `Custom shell path not found: ~/custom-bash` while the native tool ran the script.
  await agree(TILDE, "SHELL\nPREFIX\nHOSTBYTES\n", "tilde");
});

test("an absolute shell path runs the script the native host runs", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // The same script as the tilde case, named without the normalization the host applies: this shape
  // already worked, and it is the control that the fix did not change what did work.
  await agree(ABSOLUTE, "SHELL\nPREFIX\nHOSTBYTES\n", "absolute path");
});

test("an unset shell path runs the host's default shell in both configurations", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // Nothing is configured, so the host's own default shell answers and the only setting that must
  // still arrive is the command prefix. A normalization that broke `undefined` would show here.
  await agree(UNSET, "PREFIX\nHOSTBYTES\n", "unset");
});
