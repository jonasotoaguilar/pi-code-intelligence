import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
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
const REPLACEMENT_BASH_PARAMETERS = ["command", "timeout", "workdir"];
const REPLACEMENT_READ_PARAMETERS = ["path", "reads"];
const REPLACEMENT_EDIT_PARAMETERS = ["edits", "path"];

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

/** Every tool the first provider request declared, with the root keys of its parameter schema. */
function firstDeclarations(run: HostRun): NonNullable<ProbeRecord["declaredTools"]> {
  const request = run.records.find((record) => record.event === "provider_request" && record.requestIndex === 1);
  assert.ok(request !== undefined, "the probe recorded no first provider request");
  return [...(request.declaredTools ?? [])];
}

/** Every provider request the probe recorded, in the order the transport served them. */
function requestIndexes(run: HostRun): Array<number | undefined> {
  return run.records.filter((record) => record.event === "provider_request").map((record) => record.requestIndex);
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

  test("grep is requested and both native names are replaced", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "both-replaced",
      config: replacementConfig(["read", "grep"]),
      env: SETTLED_ENV,
      tools: "read, grep",
      plan: {
        steps: [{ calls: [{ tool: "grep", args: { pattern: "BETA_MARKER" }, callId: "grep" }] }],
        finalText: "both replaced",
      },
    });
    assertStarted(run);

    assert.equal(owner(run, "grep")?.path, PROBE_EXTENSION, "this package owns grep");
    assert.equal(readOwner(run)?.path, PROBE_EXTENSION, "read is still replaced");
    // The host's own matches lead the result; the structural block is added after them, never instead.
    assert.match(text(resultOf(run, "probe-grep")), /BETA_MARKER/);
    const report = compat(run);
    assert.deepEqual(report.mode.replaced, ["read", "grep"]);
    assert.equal(report.mode.preserved.includes("grep"), false, "grep is no longer left to the host");
  });

  test("edit is requested and exposes only path+edits; files is refused and single edits land", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "edit-replaced",
      config: replacementConfig(["edit"]),
      env: SETTLED_ENV,
      tools: "read, edit",
      prepare: ({ workDir }) => {
        writeFileSync(join(workDir, "one.txt"), "ALPHA\n", "utf8");
        writeFileSync(join(workDir, "two.txt"), "BETA\n", "utf8");
      },
      plan: {
        steps: [
          {
            calls: [
              {
                tool: "edit",
                args: {
                  files: [
                    { path: "one.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] },
                    { path: "two.txt", edits: [{ oldText: "BETA", newText: "beta" }] },
                  ],
                },
                callId: "batch",
              },
            ],
          },
          { calls: [{ tool: "read", args: { path: "one.txt" }, callId: "after-batch-refusal" }] },
          {
            calls: [
              { tool: "edit", args: { path: "one.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] }, callId: "one" },
              { tool: "edit", args: { path: "two.txt", edits: [{ oldText: "BETA", newText: "beta" }] }, callId: "two" },
            ],
          },
          { calls: [{ tool: "read", args: { path: "one.txt" }, callId: "after-batch" }] },
          {
            calls: [
              { tool: "edit", args: { path: "one.txt", edits: [{ oldText: "alpha", newText: "ALPHA_AGAIN" }] }, callId: "again" },
              { tool: "edit", args: { path: "missing.txt", edits: [{ oldText: "X", newText: "y" }] }, callId: "missing" },
            ],
          },
          { calls: [{ tool: "read", args: { path: "one.txt" }, callId: "after-partial" }] },
        ],
        finalText: "edit replacement complete",
      },
    });
    assertStarted(run);
    assert.doesNotMatch(run.outcome.stderr, /conflicts with/);
    assert.equal(owner(run, "edit")?.path, PROBE_EXTENSION, "this package owns edit");
    assert.deepEqual(owner(run, "edit")?.parameterKeys, REPLACEMENT_EDIT_PARAMETERS);

    // The retired files[] form is not in the exposed schema: the host refuses it at the
    // declaration boundary before dispatch (no probe record), and nothing is written. The
    // handler-level refusal for a direct call is pinned by the unit tests.
    const batch = resultOf(run, "probe-batch");
    assert.ok(batch === undefined || batch.isError === true, text(batch));
    assert.equal(text(resultOf(run, "probe-after-batch-refusal")), "ALPHA\n");

    // One call per file lands each known-file edit.
    assert.equal(resultOf(run, "probe-one")?.isError, false, text(resultOf(run, "probe-one")));
    assert.equal(resultOf(run, "probe-two")?.isError, false, text(resultOf(run, "probe-two")));
    assert.equal(text(resultOf(run, "probe-after-batch")), "alpha\n");

    // A later single edit lands; a missing file refuses without touching it.
    assert.equal(text(resultOf(run, "probe-after-partial")), "ALPHA_AGAIN\n");
    assert.equal(resultOf(run, "probe-missing")?.isError, true, text(resultOf(run, "probe-missing")));

    const report = compat(run);
    assert.deepEqual(report.mode.replaced, ["edit"]);
  });

  test("edit range: a legacy oldText beside range is refused by name at the host boundary; without range the legacy mapping still edits", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "edit-range-oldtext",
      config: replacementConfig(["edit"]),
      env: SETTLED_ENV,
      tools: "read, edit",
      prepare: ({ workDir }) => {
        writeFileSync(join(workDir, "seed.txt"), "ALPHA\nBETA\n", "utf8");
      },
      plan: {
        steps: [
          {
            calls: [
              {
                tool: "edit",
                args: { path: "seed.txt", edits: [{ range: { startLine: 1, endLine: 1 }, content: "must not write", oldText: "ALPHA" }] },
                callId: "range-with-oldtext",
              },
            ],
          },
          { calls: [{ tool: "read", args: { path: "seed.txt" }, callId: "after-refusal" }] },
          {
            calls: [
              {
                tool: "edit",
                args: {
                  path: "seed.txt",
                  edits: [{ range: { startLine: 1, endLine: 1 }, content: "must not write", oldText: "ALPHA", newText: "alpha" }],
                },
                callId: "range-with-edits",
              },
            ],
          },
          {
            calls: [
              {
                tool: "edit",
                args: { path: "seed.txt", oldText: "ALPHA", newText: "alpha" },
                callId: "legacy-oldtext",
              },
            ],
          },
          { calls: [{ tool: "read", args: { path: "seed.txt" }, callId: "after-legacy" }] },
        ],
        finalText: "edit range oldText regression complete",
      },
    });
    assertStarted(run);
    assert.equal(owner(run, "edit")?.path, PROBE_EXTENSION, "this package owns edit");

    // The inherited host prepareArguments must not rewrite oldText into edits for a range call:
    // the refusal names the raw unknown field, exactly, and nothing was written.
    const refused = resultOf(run, "probe-range-with-oldtext");
    assert.equal(refused?.isError, true, text(refused));
    assert.equal(
      text(refused),
      'edit: edits[0] mixes fields of different edit kinds; pass exactly one of a text {oldText,newText}, lines {range,content} or symbol {symbol,part,content} edit; nothing was changed.',
      text(refused),
    );
    assert.equal(text(resultOf(run, "probe-after-refusal")), "ALPHA\nBETA\n");

    // A genuinely mixed range+edits call still gets its mutual-exclusion refusal at the boundary.
    const mixed = resultOf(run, "probe-range-with-edits");
    assert.equal(mixed?.isError, true, text(mixed));
    assert.equal(
      text(mixed),
      'edit: edits[0] mixes fields of different edit kinds; pass exactly one of a text {oldText,newText}, lines {range,content} or symbol {symbol,part,content} edit; nothing was changed.',
      text(mixed),
    );

    // The same legacy pair without `range` keeps the host's baseline mapping and edits.
    const legacy = resultOf(run, "probe-legacy-oldtext");
    assert.equal(legacy?.isError, false, text(legacy));
    assert.equal(text(resultOf(run, "probe-after-legacy")), "alpha\nBETA\n");
  });

  test("edit symbol: a legacy oldText beside symbol is refused by name at the host boundary, and without a usable graph the symbol form refuses instead of guessing", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "edit-symbol",
      config: replacementConfig(["edit"]),
      env: SETTLED_ENV,
      tools: "read, edit",
      prepare: ({ workDir }) => {
        writeFileSync(join(workDir, "seed.txt"), "ALPHA\nBETA\n", "utf8");
      },
      plan: {
        steps: [
          {
            calls: [
              {
                tool: "edit",
                args: { path: "seed.txt", edits: [{ symbol: "target", part: "definition", content: "must not write", oldText: "ALPHA" }] },
                callId: "symbol-with-oldtext",
              },
            ],
          },
          { calls: [{ tool: "read", args: { path: "seed.txt" }, callId: "after-refusal" }] },
          {
            calls: [
              {
                tool: "edit",
                args: { path: "seed.txt", edits: [{ symbol: "target", part: "definition", content: "must not write" }] },
                callId: "symbol-no-graph",
              },
            ],
          },
          { calls: [{ tool: "read", args: { path: "seed.txt" }, callId: "after-symbol" }] },
        ],
        finalText: "edit symbol boundary regression complete",
      },
    });
    assertStarted(run);
    assert.equal(owner(run, "edit")?.path, PROBE_EXTENSION, "this package owns edit");
    assert.deepEqual(owner(run, "edit")?.parameterKeys, REPLACEMENT_EDIT_PARAMETERS);

    const refused = resultOf(run, "probe-symbol-with-oldtext");
    assert.equal(refused?.isError, true, text(refused));
    assert.equal(
      text(refused),
      'edit: edits[0] mixes fields of different edit kinds; pass exactly one of a text {oldText,newText}, lines {range,content} or symbol {symbol,part,content} edit; nothing was changed.',
      text(refused),
    );
    assert.equal(text(resultOf(run, "probe-after-refusal")), "ALPHA\nBETA\n");

    // The scratch workspace has no usable structural index, so the symbol form must refuse by
    // name (never guess a range, never fall back to text search) and write nothing.
    const noGraph = resultOf(run, "probe-symbol-no-graph");
    assert.equal(noGraph?.isError, true, text(noGraph));
    assert.match(text(noGraph), /^edit: symbol "target" (cannot be resolved from seed\.txt|was not found in seed\.txt)/, text(noGraph));
    assert.equal(text(resultOf(run, "probe-after-symbol")), "ALPHA\nBETA\n");
  });

  test("bash is requested: our prompt metadata is declared and the host's own execution answers", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "bash-replaced",
      config: replacementConfig(["bash"]),
      env: SETTLED_ENV,
      tools: "bash",
      plan: {
        steps: [
          { calls: [{ tool: "bash", args: { command: "printf 'ALPHA\\n'" }, callId: "host-runs" }] },
          { calls: [{ tool: "bash", args: { command: "printf 'E1\\n' >&2; exit 3" }, callId: "host-fails" }] },
        ],
        finalText: "bash replacement complete",
      },
    });
    assertStarted(run);

    // One same-name registration, no conflict, and the host's own schema on the name.
    assert.doesNotMatch(run.outcome.stderr, /conflicts with/);
    assert.equal(owner(run, "bash")?.path, PROBE_EXTENSION, "this package owns bash");
    assert.deepEqual(owner(run, "bash")?.parameterKeys, REPLACEMENT_BASH_PARAMETERS, "the owned schema: the host's two plus `workdir`");
    assert.equal(activeTools(run).includes("bash"), true);

    // A command runs and the host's result object comes back: text, error state, structured keys.
    const ok = resultOf(run, "probe-host-runs");
    assert.equal(ok?.isError, false);
    assert.equal(text(ok), "ALPHA\n");
    assert.deepEqual(ok?.structuredKeys, ["exit_code", "output", "truncated", "wall_time_seconds"]);
    const call = run.records.find((record) => record.event === "tool_call" && record.toolCallId === "probe-host-runs");
    assert.equal(JSON.parse(call?.input ?? "{}").command, "printf 'ALPHA\\n'", "the command the model asked for");

    // A non-zero exit is the host's error result, with its own status line.
    const failed = resultOf(run, "probe-host-fails");
    assert.equal(failed?.isError, true);
    assert.match(text(failed), /E1\n/);
    assert.match(text(failed), /Command exited with code 3$/);

    const report = compat(run);
    assert.equal(report.mode.mode, "replacement");
    assert.deepEqual(report.mode.replaced, ["bash"]);
    assert.equal(report.mode.preserved.includes("bash"), false, "bash is no longer left to the host");
  });

  test("the gate allows a Gentle Shell launcher once quiet tools are disabled", async (t) => {    const pi = requireHost(t);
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

/**
 * T34/L46 on the real host: no schema this package registers composes anything at its root.
 *
 * Anthropic rejects a top-level `oneOf`/`allOf`/`anyOf` in a tool `input_schema`, the OpenAI
 * Responses API also rejects a top-level `enum`/`not`, and Gemini rejects `oneOf` — and one rejected
 * schema fails every request that carries it, so the whole session, not one tool. Both `read` and
 * `edit` are therefore a plain object at the root and their handler enforces exactly one form.
 *
 * Two observations, and they check each other. The first is the declaration itself, read out of the
 * request the host really sent: the probe records every declared tool's parameter root keys, so a
 * composed root is visible on the wire. The second is the consequence: the host validates each call
 * against the declaration before it runs the handler, so a call the old root union refused never
 * reaches our `execute` and leaves no `tool_call` observation — each refusal below is ours.
 */
describe("the flattened form rules reach the host as runtime refusals", () => {
  test("the first request declares no composed root for read, edit, grep or bash", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "schema-root-keys",
      config: replacementConfig(["read", "edit", "grep", "bash"]),
      env: SETTLED_ENV,
      tools: "read, edit, grep, bash",
      plan: { steps: [{ calls: [{ tool: "read", args: { path: "seed.txt" }, callId: "plain" }] }] },
    });
    assertStarted(run);

    const declarations = firstDeclarations(run);
    // The negative control: the probe recorded a schema shape for every tool it saw, so the
    // keyword assertion below cannot pass because the field is empty or missing.
    assert.ok(declarations.length > 0, "the first request declared tools");
    for (const declared of declarations) {
      assert.ok(
        declared.parameterRootKeys.length > 0,
        `${declared.name}: the probe recorded no root key, so the observation is blind`,
      );
      assert.ok(declared.parameterRootKeys.includes("type"), `${declared.name}: root type must be declared`);
      assert.ok(
        declared.parameterRootKeys.includes("properties"),
        `${declared.name}: root properties must be declared`,
      );
    }

    for (const name of ["read", "edit", "grep", "bash"] as const) {
      const declared = declarations.find((entry) => entry.name === name);
      assert.ok(declared !== undefined, `${name} is declared in the first request: ${declarations.map((d) => d.name).join(",")}`);
      for (const keyword of ["oneOf", "anyOf", "allOf", "not", "enum"] as const) {
        assert.equal(
          declared.parameterRootKeys.includes(keyword),
          false,
          `${name}: root ${keyword} is refused by Anthropic, OpenAI and Gemini and fails the whole session`,
        );
      }
      // The exact shape, so a keyword added under another spelling still fails here.
      assert.deepEqual(declared.parameterRootKeys, ["properties", "required", "type"], `${name}: root keys`);
    }
  });

  test("a call the old root union refused is admitted and refused by name instead", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "schema-forms",
      config: replacementConfig(["read", "edit"]),
      env: SETTLED_ENV,
      tools: "read, edit",
      prepare: ({ workDir }) => writeFileSync(join(workDir, "one.txt"), "ALPHA\n", "utf8"),
      plan: {
        steps: [
          // The single-file form without its path, with and without a paging field.
          { calls: [{ tool: "read", args: {}, callId: "read-empty" }] },
          { calls: [{ tool: "read", args: { offset: 2 }, callId: "read-no-path" }] },
          // A retired cross-file item (per-item path) inside the one file's reads.
          {
            calls: [
              { tool: "read", args: { path: "one.txt", reads: [{ path: "one.txt" }] }, callId: "read-both" },
            ],
          },
          // The native `edit` form without its path, and both forms in one call.
          { calls: [{ tool: "edit", args: { edits: [{ oldText: "ALPHA", newText: "alpha" }] }, callId: "edit-no-path" }] },
          {
            calls: [
              {
                tool: "edit",
                args: {
                  path: "one.txt",
                  edits: [{ oldText: "ALPHA", newText: "alpha" }],
                  files: [{ path: "one.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] }],
                },
                callId: "edit-both",
              },
            ],
          },
          // Nothing above may have read or written anything.
          { calls: [{ tool: "read", args: { path: "one.txt" }, callId: "after" }] },
        ],
        finalText: "schema forms complete",
      },
    });
    assertStarted(run);

    // L57 (5): the probe must see every request this run makes, not just the first — six tool-use
    // turns, then the final answer. A probe that silently stops recording would pass every
    // assertion below it.
    assert.deepEqual(requestIndexes(run), [1, 2, 3, 4, 5, 6, 7]);

    // Both names are ours, with our parameter sets, so the declarations validated below are the ones
    // this package built.
    assert.equal(readOwner(run)?.path, PROBE_EXTENSION);
    assert.deepEqual(readOwner(run)?.parameterKeys, REPLACEMENT_READ_PARAMETERS);
    assert.equal(owner(run, "edit")?.path, PROBE_EXTENSION);
    assert.deepEqual(owner(run, "edit")?.parameterKeys, REPLACEMENT_EDIT_PARAMETERS);

    const refused: ReadonlyArray<readonly [string, string]> = [
      ["read-empty", 'Validation failed for tool "read":\n  - path: missing\n\nReceived arguments:\n{}'],
      [
        "read-no-path",
        'Validation failed for tool "read":\n  - path: missing\n\nReceived arguments:\n{\n  "reads": [\n    {\n      "offset": 2\n    }\n  ]\n}',
      ],
      [
        "read-both",
        'read: "reads" item 1: "path" is not allowed inside "reads"; one call reads one file — ' +
          "make a separate read call (or Code Mode call) per file.",
      ],
      [
        "edit-no-path",
        'Validation failed for tool "edit":\n  - path: missing\n\nReceived arguments:\n{\n  "edits": [\n    {\n      "oldText": "ALPHA",\n      "newText": "alpha"\n    }\n  ]\n}',
      ],
      [
        "edit-both",
        'edit: "files" is not supported by "edit"; use "rewrite" for multi-file changes or one "edit" call per file; nothing was changed.',
      ],
    ];
    for (const [callId, message] of refused) {
      const dispatched = run.records.some(
        (record) => record.event === "tool_call" && record.toolCallId === `probe-${callId}`,
      );
      const result = resultOf(run, `probe-${callId}`);
      if (callId.startsWith("edit-") || result === undefined) {
        // `edit` now declares required path/edits and no `files` property, so the host refuses
        // these at the declaration boundary before dispatch; either way nothing is written
        // (proven by the after-read below).
        assert.ok(!dispatched || result?.isError === true, `${callId} refused before any write`);
        if (result !== undefined) assert.equal(text(result), message, callId);
        continue;
      }
      // Either the declaration refused it (missing required path) or the handler refused it by
      // name (the cross-file item passes the compact item schema): both refuse before any read,
      // which the after-read below proves. A dispatched refusal must carry the named message.
      assert.ok(!dispatched || result?.isError === true, `${callId} refused before any read`);
      assert.equal(result?.isError, true, `${callId} is reported as an error`);
      assert.equal(text(result), message, callId);
    }

    // No refused call read or wrote anything: the file is exactly as it was seeded.
    assert.equal(text(resultOf(run, "probe-after")), "ALPHA\n");
  });

  /**
   * T38/S13: a legacy top-level field beside an explicit `reads` list is refused by name, and the
   * refusal happens before anything opens the target. The sentinel's access time is set to 2000, so
   * a read of it would move it; its content is compared too, and a valid same-file reads call in
   * the same run proves the form still works.
   */
  test("reads refuses every legacy top-level field beside it without accessing its target", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const frozen = new Date("2000-01-01T00:00:00Z");
    let sentinelPath = "";
    let sentinelAtime = 0;
    const reads = [{ offset: 1, limit: 1 }];
    const fields: ReadonlyArray<readonly [string, unknown]> = [
      ["offset", 0],
      ["limit", 1],
      ["section", "Setup"],
      ["key", "/x"],
      ["symbol", "found"],
      ["outline", true],
    ];

    const run = await runCase({
      label: "read-batch-fields",
      config: replacementConfig(["read"]),
      env: SETTLED_ENV,
      prepare: ({ workDir }) => {
        sentinelPath = join(workDir, "sentinel.txt");
        writeFileSync(sentinelPath, SAMPLE_TEXT, "utf8");
        utimesSync(sentinelPath, frozen, frozen);
        sentinelAtime = statSync(sentinelPath).atimeMs;
      },
      plan: {
        steps: [
          ...fields.map(([field, value]) => ({
            calls: [
              { tool: "read", args: { path: "sentinel.txt", reads, [field]: value }, callId: `field-${field}` },
            ],
          })),
          {
            calls: [
              {
                tool: "read",
                args: { path: "seed.txt", reads: [{ offset: 1, limit: 1 }, { offset: 2, limit: 1 }] },
                callId: "valid-batch",
              },
            ],
          },
        ],
        finalText: "read batch field refusals complete",
      },
    });
    assertStarted(run);

    for (const [field] of fields) {
      const refused = resultOf(run, `probe-field-${field}`);
      assert.equal(refused?.isError, true, `${field} is refused`);
      assert.equal(
        text(refused),
        field === "outline"
          ? 'read: top-level "outline" cannot be combined with "reads"; put "outline": true inside a "reads" item ' +
              '(legacy top-level forms are normalized only when "reads" is absent).'
          : `read: top-level "${field}" cannot be combined with "reads"; put "${field}" inside a "reads" item ` +
              '(legacy top-level forms are normalized only when "reads" is absent).',
        field,
      );
    }

    // The target was never opened: a read of it would have moved the access time set above.
    assert.equal(statSync(sentinelPath).atimeMs, sentinelAtime, "a refused reads call never accessed the sentinel");
    assert.equal(readFileSync(sentinelPath, "utf8"), SAMPLE_TEXT);

    // A valid same-file reads call in the same run is framed and returned, so the refusals did
    // not break the form.
    const valid = resultOf(run, "probe-valid-batch");
    assert.equal(valid?.isError, false, text(valid));
    assert.match(text(valid), /^\[read 1\/2: seed\.txt\]/);
    assert.match(text(valid), /\[read 2\/2: seed\.txt\]/);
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
      // Pinned augmented: the shipped baseline requests `bash` replacement by default.
      config: {
        integration: { mode: "augmented", replaceTools: [] },
        features: { explore: true, recall: true, outputShaping: true, search: false },
      },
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
