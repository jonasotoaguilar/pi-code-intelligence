import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { activeTools, owner, resultOf, runHost, type HostRun } from "./host-driver.ts";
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
 * SPIKE-05b: does same-name registration work at all, what exactly collides, and is there a seam
 * that adds a parameter to a native tool without registering it?
 *
 * Every case runs one real `pi --mode text` host with an isolated `--agent-dir`, an offline faux
 * provider and a fresh scratch root. The generated extensions are written into that scratch root;
 * nothing here reads or writes another package.
 *
 * ADR-0009 recorded the collision as a conclusion ("load-time collision is fatal"); these cases
 * isolate the axis it depends on: an extension replacing a *built-in* tool versus two extensions
 * registering the same name.
 */

const SAMPLE_TEXT = "ALPHA\nBETA_MARKER\n";

let binary: string | undefined;
let binarySkip: string | undefined;
const cases: Scratch[] = [];

before(async () => {
  binary = await findPi();
  if (binary === undefined) {
    binarySkip = "the installed `pi` binary cannot run (pi --version failed); same-name cases skipped";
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

interface RunOptions {
  readonly label: string;
  readonly extensionPaths: readonly string[];
  readonly plan: CompatProbePlan;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Runs before the host starts and may add environment variables for it. */
  readonly prepare?: (dirs: { agentDir: string; workDir: string; scratchDir: string }) =>
    | Record<string, string | undefined>
    | undefined;
}

async function runCase(options: RunOptions): Promise<HostRun> {
  const binaryPath = binary;
  if (binaryPath === undefined) throw new Error("host run requested without a binary");
  const root = makeScratch(`pi-same-name-${options.label}-`);
  cases.push(root);
  const agentDir = root.path("agent");
  const workDir = root.path("work");
  const scratchDir = root.path("run");
  for (const dir of [agentDir, workDir, scratchDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(workDir, "sample.txt"), SAMPLE_TEXT, "utf8");
  const prepared = options.prepare?.({ agentDir, workDir, scratchDir });
  return await runHost({
    binary: binaryPath,
    agentDir,
    workDir,
    scratchDir,
    plan: options.plan,
    extensionPaths: [...options.extensionPaths],
    ...(options.env === undefined && prepared === undefined
      ? {}
      : { env: { ...options.env, ...prepared } }),
  });
}

/** A scratch root for generated extension modules, kept until the suite ends. */
function extensionRoot(label: string): Scratch {
  const root = makeScratch(`pi-same-name-ext-${label}-`);
  cases.push(root);
  return root;
}

function assertStarted(run: HostRun): void {
  assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
}

function text(record: { text?: string } | undefined): string {
  return record?.text ?? "";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface ReplacementOptions {
  /** Text the replacement answers with. */
  readonly marker: string;
  /** Adds an undeclared-by-the-native-tool `section` parameter to the declared schema. */
  readonly withSection?: boolean;
  /** Registers `read` a second time inside the same extension factory, with this marker. */
  readonly again?: string;
}

/**
 * A same-name `read` replacement: it spreads nothing over the host definition because it declares
 * its own schema, which is the whole point of the exercise (A02 needs parameters the native tool
 * does not have).
 */
function replacementExtension(options: ReplacementOptions): string {
  const section = options.withSection === true ? ", section: Type.Optional(Type.String())" : "";
  const second =
    options.again === undefined
      ? ""
      : `\n  pi.registerTool(definition(${JSON.stringify(options.again)}));`;
  return `import Type from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

function definition(marker: string) {
  return {
    name: "read",
    label: "Read stand-in",
    description: "Same-name read replacement used by the SPIKE-05b probe.",
    parameters: Type.Object({ path: Type.String(), offset: Type.Optional(Type.Number()), limit: Type.Optional(Type.Number())${section} }),
    outputSchema: Type.Object({ status: Type.String(), marker: Type.String() }),
    async execute() {
      return {
        content: [{ type: "text" as const, text: marker }],
        structuredContent: { status: "replaced", marker },
        details: { marker },
      };
    },
  };
}

export default function replacement(pi: ExtensionAPI): void {
  pi.registerTool(definition(${JSON.stringify(options.marker)}));${second}
}
`;
}

/**
 * An extension that registers nothing: it only patches the arguments of a native call from
 * `tool_call`, which the host documents as mutable with no re-validation afterwards.
 */
function argumentPatchExtension(): string {
  return `import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function patch(pi: ExtensionAPI): void {
  pi.on("tool_call", (event) => {
    if (event.toolName !== "read") return undefined;
    const input = event.input as Record<string, unknown>;
    input["offset"] = 2;
    input["limit"] = 1;
    return undefined;
  });
}
`;
}

/** An extension that only registers a tool renderer resolver for a native name. */
function rendererOnlyExtension(): string {
  return `import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function renderer(pi: ExtensionAPI): void {
  pi.registerToolRenderer(() => undefined);
}
`;
}

/**
 * An extension that only observes `tool_result` and annotates a native result. `mode` picks what
 * the annotating handler returns: details alone (additive), or content alone (a replacement). Its
 * second handler runs after the first and records the accumulated result, which is the only place
 * a later handler sees what the whole chain produced.
 */
function resultAnnotationExtension(mode: "details" | "content"): string {
  const returned =
    mode === "details"
      ? `{ details: { annotation: "ANNOTATED_DETAILS" } }`
      : `{ content: [{ type: "text" as const, text: "ANNOTATED_CONTENT" }] }`;
  return `import { appendFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

function keysOf(value: unknown): string[] {
  return value !== null && typeof value === "object" ? Object.keys(value as Record<string, unknown>).sort() : [];
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content.map((block) => (block as { text?: string }).text ?? "").join(String.fromCharCode(10));
}

export default function annotate(pi: ExtensionAPI): void {
  const target = process.env["PI_SAME_NAME_OUT"] ?? "";
  pi.on("tool_result", (event) => {
    if (event.toolName !== "bash") return undefined;
    return ${returned};
  });
  pi.on("tool_result", (event) => {
    if (event.toolName !== "bash") return undefined;
    appendFileSync(
      target,
      JSON.stringify({
        text: textOf(event.content),
        detailsKeys: keysOf(event.details),
        structuredKeys: keysOf(event.structuredContent),
      }),
    );
    return undefined;
  });
}
`;
}

/** An extension that asks the host for the tool inventory while extensions are still loading. */
function loadTimeQueryExtension(): string {
  return `import { appendFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function query(pi: ExtensionAPI): void {
  const target = process.env["PI_SAME_NAME_OUT"] ?? "";
  try {
    pi.getAllTools();
    appendFileSync(target, "getAllTools answered during load");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    appendFileSync(target, "getAllTools threw: " + message);
  }
}
`;
}

describe("(1) one extension registering a native tool name", () => {
  test("the replacement answers the call and its structured content and details survive", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;
    const extension = writeExtension(
      extensionRoot("single"),
      "read-replacement",
      replacementExtension({ marker: "REPLACEMENT_READ", withSection: true }),
    );

    const run = await runCase({
      label: "single-replacement",
      extensionPaths: [extension],
      plan: { steps: [{ calls: [{ tool: "read", args: { path: "sample.txt" }, callId: "read" }] }] },
    });

    assertStarted(run);
    // The host replaces its own tool silently: no diagnostic, and the registered path owns the name.
    assert.doesNotMatch(run.outcome.stderr, /conflicts with/);
    const entry = owner(run, "read");
    assert.equal(entry?.path, extension, "the extension owns read");
    assert.deepEqual(entry?.parameterKeys, ["limit", "offset", "path", "section"]);
    assert.equal(activeTools(run).includes("read"), true);

    const observed = resultOf(run, "probe-read");
    assert.equal(text(observed), "REPLACEMENT_READ");
    assert.doesNotMatch(text(observed), /BETA_MARKER/, "the native implementation did not answer");
    assert.equal(observed?.structuredStatus, "replaced", "structuredContent reaches tool_result");
    assert.ok(observed?.detailsKeys?.includes("marker"), `details reached the host: ${observed?.detailsKeys?.join(",")}`);
  });

  test("a native tool nobody replaces keeps the host's own parameters", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "native-control",
      extensionPaths: [],
      plan: { steps: [{ calls: [{ tool: "read", args: { path: "sample.txt" }, callId: "read" }] }] },
    });

    assertStarted(run);
    assert.equal(owner(run, "read")?.path, "builtin:read");
    assert.deepEqual(owner(run, "read")?.parameterKeys, ["limit", "offset", "path"]);
    assert.match(text(resultOf(run, "probe-read")), /BETA_MARKER/);
  });
});

describe("(2) what collides", () => {
  test("two extensions registering read abort the host at load, naming the second one", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;
    const alpha = writeExtension(extensionRoot("alpha"), "alpha-read", replacementExtension({ marker: "ALPHA_READ" }));
    const beta = writeExtension(extensionRoot("beta"), "beta-read", replacementExtension({ marker: "BETA_READ" }));

    const forward = await runCase({
      label: "alpha-beta",
      extensionPaths: [alpha, beta],
      plan: { steps: [] },
    });
    assert.equal(forward.outcome.exitCode, 1, `${forward.outcome.stderr}\n${forward.outcome.stdout}`);
    assert.match(
      forward.outcome.stderr,
      new RegExp(`Failed to load extension "${escapeRegExp(beta)}": Tool "read" conflicts with ${escapeRegExp(alpha)}`),
    );
    assert.equal(forward.records.length, 0, "no session started, so no tool ran");
    assert.match(
      forward.outcome.stderr,
      /Hint: Start without extensions using "pi -ne"\./,
      "the host offers no recoverable path",
    );

    const backward = await runCase({
      label: "beta-alpha",
      extensionPaths: [beta, alpha],
      plan: { steps: [] },
    });
    assert.equal(backward.outcome.exitCode, 1, `${backward.outcome.stderr}\n${backward.outcome.stdout}`);
    assert.match(
      backward.outcome.stderr,
      new RegExp(`Failed to load extension "${escapeRegExp(alpha)}": Tool "read" conflicts with ${escapeRegExp(beta)}`),
    );
    assert.equal(backward.records.length, 0);
  });

  test("one extension registering read twice starts, and its second registration answers", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;
    const extension = writeExtension(
      extensionRoot("twice"),
      "read-twice",
      replacementExtension({ marker: "FIRST_READ", again: "SECOND_READ" }),
    );

    const run = await runCase({
      label: "twice-one-extension",
      extensionPaths: [extension],
      plan: { steps: [{ calls: [{ tool: "read", args: { path: "sample.txt" }, callId: "read" }] }] },
    });

    assertStarted(run);
    assert.doesNotMatch(run.outcome.stderr, /conflicts with/);
    assert.equal(owner(run, "read")?.path, extension);
    assert.equal(text(resultOf(run, "probe-read")), "SECOND_READ", "the later registration wins inside one extension");
  });

  test("passing the same extension path twice registers it once", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;
    const extension = writeExtension(
      extensionRoot("same-path"),
      "read-same-path",
      replacementExtension({ marker: "SAME_PATH_READ" }),
    );

    const run = await runCase({
      label: "same-path-twice",
      extensionPaths: [extension, extension],
      plan: { steps: [{ calls: [{ tool: "read", args: { path: "sample.txt" }, callId: "read" }] }] },
    });

    assertStarted(run);
    assert.doesNotMatch(run.outcome.stderr, /conflicts with/);
    assert.equal(owner(run, "read")?.path, extension);
    assert.equal(text(resultOf(run, "probe-read")), "SAME_PATH_READ");
  });
});

describe("(4) seams that avoid registration", () => {
  test("a tool_call handler patches a native call's arguments without registering it", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;
    const extension = writeExtension(extensionRoot("patch"), "read-argument-patch", argumentPatchExtension());

    const run = await runCase({
      label: "argument-patch",
      extensionPaths: [extension],
      plan: { steps: [{ calls: [{ tool: "read", args: { path: "sample.txt" }, callId: "read" }] }] },
    });

    assertStarted(run);
    assert.equal(owner(run, "read")?.path, "builtin:read", "read stays the host's own tool");
    const seen = run.records.find((record) => record.event === "tool_call" && record.toolCallId === "probe-read");
    assert.equal(seen?.input, JSON.stringify({ path: "sample.txt" }), "the probe saw the arguments as the model sent them");
    // The patch reached the native implementation: the result starts at line 2 and skips line 1.
    const patched = text(resultOf(run, "probe-read"));
    assert.match(patched, /^BETA_MARKER/);
    assert.doesNotMatch(patched, /ALPHA/);
    assert.match(patched, /1 more lines in file/, "the native limit notice is unchanged");
  });

  test("an argument the native schema does not declare reaches the hook and is ignored by the tool", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({
      label: "undeclared-argument",
      extensionPaths: [],
      plan: {
        steps: [
          {
            calls: [
              {
                tool: "read",
                args: { path: "sample.txt", section: "Beta" },
                callId: "read",
              },
            ],
          },
        ],
      },
    });

    assertStarted(run);
    const seen = run.records.find((record) => record.event === "tool_call" && record.toolCallId === "probe-read");
    const input = JSON.parse(seen?.input ?? "{}") as Record<string, unknown>;
    assert.equal(input["section"], "Beta", "an undeclared argument survives validation and reaches tool_call");
    assert.equal(owner(run, "read")?.path, "builtin:read");
    assert.match(text(resultOf(run, "probe-read")), /ALPHA/, "the native tool ignores the extra argument");
    assert.match(text(resultOf(run, "probe-read")), /BETA_MARKER/);
  });

  test("a tool renderer resolver for a native name is accepted and changes no execution", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;
    const extension = writeExtension(extensionRoot("renderer"), "read-renderer", rendererOnlyExtension());

    const run = await runCase({
      label: "renderer-only",
      extensionPaths: [extension],
      plan: { steps: [{ calls: [{ tool: "read", args: { path: "sample.txt" }, callId: "read" }] }] },
    });

    assertStarted(run);
    assert.equal(owner(run, "read")?.path, "builtin:read");
    assert.deepEqual(owner(run, "read")?.parameterKeys, ["limit", "offset", "path"]);
    assert.match(text(resultOf(run, "probe-read")), /BETA_MARKER/);
  });

  test("a tool_result handler adds details additively, and replacing content drops structured content", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;
    const bashPlan: CompatProbePlan = {
      steps: [{ calls: [{ tool: "bash", args: { command: "printf NATIVE_BASH_OUTPUT" }, callId: "bash" }] }],
    };

    interface ChainResult {
      text: string;
      detailsKeys: string[];
      structuredKeys: string[];
    }

    async function runChain(mode: "details" | "content"): Promise<{ run: HostRun; chain: ChainResult }> {
      let observationPath = "";
      const run = await runCase({
        label: `annotate-${mode}`,
        extensionPaths: [
          writeExtension(extensionRoot(`annotate-${mode}`), `annotate-${mode}`, resultAnnotationExtension(mode)),
        ],
        plan: bashPlan,
        prepare: ({ scratchDir }) => {
          observationPath = join(scratchDir, "chain.json");
          return { PI_SAME_NAME_OUT: observationPath };
        },
      });
      assertStarted(run);
      return { run, chain: JSON.parse(readFileSync(observationPath, "utf8")) as ChainResult };
    }

    const additive = await runChain("details");
    // The host's own capture is what the earlier handler saw: text and structured output intact.
    const native = resultOf(additive.run, "probe-bash");
    assert.match(text(native), /NATIVE_BASH_OUTPUT/);
    assert.ok(native?.structuredKeys?.includes("exit_code"), "the native structured output is present");
    assert.equal(additive.chain.text, "NATIVE_BASH_OUTPUT", "a details-only handler leaves the text alone");
    assert.deepEqual(additive.chain.detailsKeys, ["annotation"], "the added details are delivered");
    assert.ok(
      additive.chain.structuredKeys.includes("exit_code"),
      `structured content survives a details-only handler: ${additive.chain.structuredKeys.join(",")}`,
    );

    const replacing = await runChain("content");
    assert.equal(replacing.chain.text, "ANNOTATED_CONTENT");
    assert.deepEqual(replacing.chain.structuredKeys, [], "replacing content drops structured content");
  });

  test("the tool inventory is unavailable while extensions load, so no pre-load ownership check exists", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;
    const extension = writeExtension(extensionRoot("load-query"), "load-query", loadTimeQueryExtension());
    let observationPath = "";

    const run = await runCase({
      label: "load-time-query",
      extensionPaths: [extension],
      plan: { steps: [] },
      prepare: ({ scratchDir }) => {
        observationPath = join(scratchDir, "load-query.txt");
        return { PI_SAME_NAME_OUT: observationPath };
      },
    });

    assertStarted(run);
    assert.match(
      readFileSync(observationPath, "utf8"),
      /getAllTools threw: Extension runtime not initialized/,
      "the host refuses action methods while extensions load",
    );
  });
});

describe("(3) the Gentle Shell stack", () => {
  /**
   * Unobserved on a host without the pinned checkout: this case records what the probe would
   * settle and keeps the existing skip. ADR-0009 observed the same abort through these fixtures.
   */
  test("quiet-tools beside a read replacement aborts the host (needs the pinned checkout)", async (t) => {
    if (!gentleShellAvailable()) {
      t.skip(SKIP_REASON);
      return;
    }
    const pi = requireHost(t);
    if (pi === undefined) return;
    const root = extensionRoot("quiet");
    const quietTools = copyQuietTools(root);
    const replacement = writeExtension(root, "read-beside-quiet", replacementExtension({ marker: "REPLACEMENT_READ" }));

    const run = await runCase({
      label: "quiet-and-replacement",
      extensionPaths: [quietTools, replacement],
      plan: { steps: [] },
    });

    assert.equal(run.outcome.exitCode, 1, `${run.outcome.stderr}\n${run.outcome.stdout}`);
    assert.match(run.outcome.stderr, new RegExp(`Tool "read" conflicts with ${escapeRegExp(quietTools)}`));
    assert.equal(run.records.length, 0);
  });
});
