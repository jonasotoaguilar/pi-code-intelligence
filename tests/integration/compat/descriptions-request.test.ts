/**
 * T4/S10/S12 on the real host: the description lines reach the **first request**.
 *
 * Every earlier case for this seam called the hook itself, so none of them could answer whether the
 * host collects the hook at all, and the recorded defect was exactly that: with
 * `features.augmentation: true` the first request carried `find`'s own words and no line. This case
 * reads the request the provider received — the same instrument as
 * `benchmarks/interface/capture.ts`, here through the context-visibility probe, which records the
 * tool declarations of every model request from the transcript the transport is handed.
 *
 * Three properties, each its own run of one real host with an isolated agent directory, an offline
 * scripted provider and the pinned bundle:
 *
 * 1. **Admitted and on** — the first request's `bash`, `find` and `ls` declarations are the host's
 *    own text plus the shipped line, each appended exactly once, and `read`/`grep`/`edit` are
 *    byte-identical to the host's. The carrier is not in the request.
 * 2. **Admitted and off** — the first request's declarations are byte-identical to a control run
 *    that never had a carrier, and the carrier is absent. This is the arm-off guarantee: registering
 *    the carrier for every configuration must cost the model no byte.
 * 3. **Not admitted** — an explicit `--tools` allowlist that does not name the carrier yields the
 *    host's own words, because the host filters a registered tool out of its definition registry
 *    before any loadout is computed. That is the host's rule, pinned here so a claim about this
 *    seam is never stated without it.
 */

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import {
  BASH_DESCRIPTION_LINE,
  CODEMODE_MUTATION_DESCRIPTION_LINE,
  FIND_DESCRIPTION_LINE,
  LS_DESCRIPTION_LINE,
} from "../../../contracts/tools.ts";
import { DEFAULT_CONFIG } from "../../../contracts/config.ts";
import { TOOL_DESCRIPTION_CARRIER } from "../../../lib/pi/prompts/descriptions.ts";
import { BASH_PROMPT_SNIPPET } from "../../../lib/pi/tools/bash.ts";

/** The host's own `<tools>` line for `bash`, the one owning the name replaces. */
const HOST_BASH_SNIPPET = "Execute bash commands (ls, grep, find, etc.)";
import {
  findHost,
  makeScratch,
  startHost,
  type HostBinary,
  type HostSession,
  type Scratch,
} from "../support/host-harness.ts";
import type { DeclaredTool, ProbeRecord } from "../visibility/probe-extension.ts";

const PACKAGE_EXTENSION = fileURLToPath(new URL("../../../extensions/index.ts", import.meta.url));
const VISIBILITY_PROBE = fileURLToPath(new URL("../visibility/probe-extension.ts", import.meta.url));

/** The native tools this seam addresses, plus every tool the three lines name. */
const SURFACE = ["read", "grep", "edit", "bash", "find", "ls", "search"] as const;

/** The same surface with the loadout carrier admitted, which is what lets the hook run at all. */
const SURFACE_WITH_CARRIER = [...SURFACE, TOOL_DESCRIPTION_CARRIER].join(", ");

/** The surface plus native `write` and the built-in `codemode`, declared (not merely registered). */
const SURFACE_WITH_CODEMODE = [...SURFACE, "write", "codemode"] as const;
const CODEMODE_TOOLS = SURFACE_WITH_CODEMODE.join(", ");
const CODEMODE_TOOLS_HIDDEN = SURFACE_WITH_CODEMODE.filter((name) => name !== "codemode").join(", ");

const SKIP_HOST =
  "the pinned Pi host cannot run (`PI_SPIKE_PI_BIN` or the CLI bundle failed): the description-seam request cases skipped";

let host: HostBinary | undefined;
const scratches: Scratch[] = [];

before(() => {
  // `PI_SPIKE_PI_BIN` is authoritative here: the client that runs this suite may be a different
  // build from the runtime that loads the package, and the request is what is being asserted.
  host = findHost({ overrideEnv: "PI_SPIKE_PI_BIN" });
});

after(() => {
  for (const scratch of scratches) scratch.dispose();
});

interface Run {
  readonly session: HostSession<ProbeRecord>;
}

/** One isolated host with this package wired, one configuration and one tool selection. */
async function open(input: {
  readonly config: unknown;
  readonly tools: string;
  readonly env?: Record<string, string | undefined>;
}): Promise<Run> {
  if (host === undefined) throw new Error("host case started without a host");
  const scratch = makeScratch("pi-descriptions-request-");
  scratches.push(scratch);
  const configDirectory = scratch.path("agent", "code-intelligence");
  mkdirSync(configDirectory, { recursive: true });
  writeFileSync(join(configDirectory, "config.json"), JSON.stringify(input.config), "utf8");
  const session = await startHost<ProbeRecord>({
    host,
    scratch,
    probe: VISIBILITY_PROBE,
    neighbors: [PACKAGE_EXTENSION],
    plan: { responses: [{ text: "done" }], finalText: "done" },
    planEnv: "PI_VIS_PLAN",
    outEnv: "PI_VIS_OUT",
    provider: { provider: "visibility-probe", model: "visibility-probe-1" },
    tools: input.tools,
    ...(input.env === undefined ? {} : { env: input.env }),
    files: { "seed.txt": "ALPHA_MARKER\n" },
  });
  return { session };
}

/**
 * The arm this seam ships behind: `features.augmentation`, nothing else. Pinned to the historical
 * `augmented` surface (native read/grep/edit/bash, no replacements) while keeping `search` on, so
 * the bash loadout line's declared neighbors (`read`, `search`, `edit`) are present; an owned
 * `bash` would itself carry this seam, changing what the control measures.
 */
function augmentation(enabled: boolean): unknown {
  return {
    integration: { mode: "augmented", replaceTools: [] },
    features: { augmentation: enabled, search: true },
  };
}

/** The first model request of the run, which is the one the seam has to reach. */
function firstRequest(session: HostSession<ProbeRecord>): ProbeRecord {
  const request = session
    .observations()
    .find((record) => record.event === "provider_request" && record.requestIndex === 1);
  assert.ok(request, "the transport received a first request");
  return request;
}

/** Every declaration the request carried, name and description, in the host's own order. */
function declarations(request: ProbeRecord): DeclaredTool[] {
  return [...(request.declaredTools ?? [])];
}

function named(request: ProbeRecord, name: string): DeclaredTool | undefined {
  return declarations(request).find((tool) => tool.name === name);
}

/** The control: the host's own words, with this package loaded and no carrier admitted. */
async function control(): Promise<DeclaredTool[]> {
  const run = await open({ config: augmentation(false), tools: SURFACE.join(", ") });
  try {
    await run.session.prompt("say done");
    return declarations(firstRequest(run.session));
  } finally {
    await run.session.close();
  }
}

test("with the arm on and the carrier admitted, the first request's bash, find and ls carry the line", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  const native = await control();
  const run = await open({ config: augmentation(true), tools: SURFACE_WITH_CARRIER });
  try {
    await run.session.prompt("say done");
    const request = firstRequest(run.session);

    // The host's own bytes stay an exact prefix: the seam replaces a description, so what it sends
    // is the text the host declared plus one space and one line.
    for (const [name, line] of [
      ["bash", BASH_DESCRIPTION_LINE],
      ["find", FIND_DESCRIPTION_LINE],
      ["ls", LS_DESCRIPTION_LINE],
    ] as const) {
      const host_ = native.find((tool) => tool.name === name);
      const shipped = named(request, name);
      assert.ok(host_ !== undefined, `the control declares ${name}`);
      assert.ok(shipped !== undefined, `${name} is declared`);
      assert.equal(
        shipped.description,
        `${host_.description} ${line}`,
        `${name} carries the host's own words plus the line`,
      );
      assert.equal(
        shipped.description.split(line).length - 1,
        1,
        `${name} states the line once: ${shipped.description}`,
      );
    }

    // The tools this seam does not address keep the host's own words, byte for byte.
    for (const name of ["read", "grep", "edit", "search"]) {
      assert.equal(named(request, name)?.description, native.find((tool) => tool.name === name)?.description);
    }

    // The carrier is active so the hook runs, and absent from the request it serves.
    assert.equal(named(request, TOOL_DESCRIPTION_CARRIER), undefined, "the carrier is not declared to the model");
    assert.equal(
      declarations(request).some((tool) => !SURFACE.includes(tool.name as (typeof SURFACE)[number])),
      false,
      `the request declares nothing but the surface: ${declarations(request).map((tool) => tool.name).join(",")}`,
    );
  } finally {
    await run.session.close();
  }
});

test("with the arm off and the carrier admitted, the first request is byte-identical to the host's: no owned tool here", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  const native = await control();
  const run = await open({ config: augmentation(false), tools: SURFACE_WITH_CARRIER });
  try {
    await run.session.prompt("say done");
    const request = firstRequest(run.session);
    assert.equal(
      JSON.stringify(declarations(request)),
      JSON.stringify(native),
      "every declaration, in order, is the host's own word for word",
    );
    assert.equal(named(request, TOOL_DESCRIPTION_CARRIER), undefined, "the hidden carrier reaches no request");
  } finally {
    await run.session.close();
  }
});

test("an allowlist that does not admit the carrier yields the host's own words: the host's rule, pinned", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // The host filters a registered tool that its `--tools` allowlist does not name out of the
  // definition registry (`_isAllowedTool`), and `prepareLoadout` hooks are collected from the
  // declared set only, so no carrier means no hook and no line. This is why the seam needs the
  // carrier admitted; see `contracts/TOOL_CONTRACTS.md` §"the loadout seam's three lines".
  const native = await control();
  const run = await open({ config: augmentation(true), tools: SURFACE.join(", ") });
  try {
    await run.session.prompt("say done");
    assert.equal(
      JSON.stringify(declarations(firstRequest(run.session))),
      JSON.stringify(native),
      "no carrier admitted, no line: the declarations stay the host's",
    );
  } finally {
    await run.session.close();
  }
});

test("in replacement mode an owned tool carries the seam: the lines arrive with no extra name", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // The configuration most installs run once replacement mode is on: `read`, `grep`, `edit` and
  // `bash` are declared because this package owns them, so one of them carries the hook and the
  // host's tool selection needs no name of ours at all. `--tools` is exactly the six native names.
  const owned = { integration: { mode: "replacement", replaceTools: ["read", "grep", "edit", "bash"] } };
  const settled = { GENTLE_PI_QUIET_TOOLS: "0" };

  const off = await open({
    config: { ...owned, features: { augmentation: false } },
    tools: SURFACE.join(", "),
    env: settled,
  });
  let offDeclarations: DeclaredTool[];
  try {
    await off.session.prompt("say done");
    offDeclarations = declarations(firstRequest(off.session));
  } finally {
    await off.session.close();
  }

  const on = await open({
    config: { ...owned, features: { augmentation: true } },
    tools: SURFACE.join(", "),
    env: settled,
  });
  try {
    await on.session.prompt("say done");
    const request = firstRequest(on.session);

    // No name of this package's own: the owned tools are the carriers.
    assert.equal(named(request, TOOL_DESCRIPTION_CARRIER), undefined, "no dedicated carrier is declared");
    assert.deepEqual(
      declarations(request).map((tool) => tool.name),
      [...SURFACE],
      "the request declares exactly the six native names",
    );

    // The two declarations only this seam can still change gained their line.
    assert.equal(
      named(request, "find")?.description,
      `${offDeclarations.find((tool) => tool.name === "find")?.description ?? ""} ${FIND_DESCRIPTION_LINE}`,
    );
    assert.equal(
      named(request, "ls")?.description,
      `${offDeclarations.find((tool) => tool.name === "ls")?.description ?? ""} ${LS_DESCRIPTION_LINE}`,
    );

    // The owned `bash` gains the seam's sentence once, on top of its arm-off declaration: the
    // sentence is the seam's line, and every tool it names is declared in this session.
    const bash = named(request, "bash")?.description ?? "";
    assert.equal(
      bash,
      `${offDeclarations.find((tool) => tool.name === "bash")?.description ?? ""} ${BASH_DESCRIPTION_LINE}`,
      "one occurrence with the arm on",
    );

    // Everything else is the arm-off request, byte for byte: the seam adds lines, not words.
    for (const name of ["read", "grep", "edit", "search"]) {
      assert.equal(
        named(request, name)?.description,
        offDeclarations.find((tool) => tool.name === name)?.description,
        `${name} is untouched`,
      );
    }
  } finally {
    await on.session.close();
  }
});

test("with the arm off, the owned tools keep their own metadata: byte-identity is not theirs to claim", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // The contract used to say that turning `features.augmentation` off makes every declaration
  // byte-identical to the host's. That is true of the declarations this package does not own, and it
  // is false of the ones it does: `read`, `grep` and `edit` are replacements carrying their own
  // words, and `bash` declares our `<tools>` line in either arm (the description *sentence* is the
  // loadout seam's, so it follows the arm and is correctly absent here). This case is the
  // qualification, measured on the request: the tools this package owns differ from the host's own
  // words with the arm off, and the two it does not own (`find`, `ls`) do not.
  const native = await control();
  const owned = { integration: { mode: "replacement", replaceTools: ["read", "grep", "edit", "bash"] } };
  const run = await open({
    config: { ...owned, features: { augmentation: false } },
    tools: SURFACE.join(", "),
    env: { GENTLE_PI_QUIET_TOOLS: "0" },
  });
  try {
    await run.session.prompt("say done");
    const request = firstRequest(run.session);

    for (const name of ["read", "grep", "search"]) {
      // The description is the host's own words; ownership shows in the parameters and the snippet.
      assert.equal(
        named(request, name)?.description,
        native.find((tool) => tool.name === name)?.description,
        `${name} keeps the host's own description`,
      );
    }
    // `edit` now carries one appended sentence advertising `replace_all` (T5, product baseline).
    const nativeEdit = native.find((tool) => tool.name === "edit")?.description ?? "";
    const editDescription = named(request, "edit")?.description ?? "";
    assert.ok(editDescription.startsWith(nativeEdit), "edit keeps the host's own description as prefix");
    assert.match(editDescription, /replace_all/, "the appended sentence advertises replace_all");
    // `bash` is owned in a different way: its declaration follows the seam (the sentence is the
    // seam's line, so with the arm off the description is the host's own), and its own metadata is
    // the `<tools>` line, which no arm controls.
    const prompt = request.systemPrompt ?? "";
    assert.equal(prompt.includes(`- bash: ${BASH_PROMPT_SNIPPET}`), true, "the owned <tools> line survives the arm");
    assert.equal(
      prompt.includes(HOST_BASH_SNIPPET),
      false,
      "and the host's own line does not come back with the arm off",
    );
    assert.equal(
      named(request, "bash")?.description.includes(BASH_DESCRIPTION_LINE),
      false,
      "the sentence is the seam's: with the arm off it is absent, as on any tool",
    );

    for (const name of ["find", "ls"]) {
      assert.equal(
        named(request, name)?.description,
        native.find((tool) => tool.name === name)?.description,
        `${name} is not owned, so with the arm off its declaration is the host's, byte for byte`,
      );
    }
  } finally {
    await run.session.close();
  }
});

/* -------------------------------------------------------------------------- */
/* the codemode line on edit/write (S2): shipped defaults, declared vs hidden */
/* -------------------------------------------------------------------------- */

test("under shipped defaults the first request carries the codemode line on edit and write only when codemode is declared", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // Shipped defaults verbatim: replacement read/edit/bash (owned carriers present, no fallback
  // carrier admitted or needed) and features.augmentation false. `--tools` names codemode, so it
  // is declared to the model, not merely registered in the host.
  const settled = { GENTLE_PI_QUIET_TOOLS: "0" };
  const declared = await open({ config: DEFAULT_CONFIG, tools: CODEMODE_TOOLS, env: settled });
  let declaredRequest: ProbeRecord;
  try {
    await declared.session.prompt("say done");
    declaredRequest = firstRequest(declared.session);
  } finally {
    await declared.session.close();
  }
  // Same defaults, codemode not named by the selection: hidden/absent from the declared set.
  const hidden = await open({ config: DEFAULT_CONFIG, tools: CODEMODE_TOOLS_HIDDEN, env: settled });
  let hiddenRequest: ProbeRecord;
  try {
    await hidden.session.prompt("say done");
    hiddenRequest = firstRequest(hidden.session);
  } finally {
    await hidden.session.close();
  }

  assert.deepEqual(
    [...declarations(declaredRequest).map((tool) => tool.name)].sort(),
    [...SURFACE_WITH_CODEMODE].sort(),
    "the defaults request declares exactly the selected surface, codemode included",
  );
  assert.equal(named(declaredRequest, TOOL_DESCRIPTION_CARRIER), undefined, "no fallback carrier is declared under defaults");
  assert.equal(named(hiddenRequest, "codemode"), undefined, "codemode is absent from the hidden request");

  for (const name of ["edit", "write"] as const) {
    const hiddenDescription = named(hiddenRequest, name)?.description ?? "";
    const declaredDescription = named(declaredRequest, name)?.description ?? "";
    assert.ok(declaredDescription.startsWith(hiddenDescription), `${name}: the host/owned words stay an exact prefix`);
    assert.equal(
      declaredDescription,
      `${hiddenDescription} ${CODEMODE_MUTATION_DESCRIPTION_LINE}`,
      `${name} gains exactly the codemode line when codemode is declared`,
    );
    assert.equal(
      hiddenDescription.includes(CODEMODE_MUTATION_DESCRIPTION_LINE),
      false,
      `${name} carries no codemode line while codemode is hidden`,
    );
    assert.deepEqual(
      named(declaredRequest, name)?.parameterKeys,
      named(hiddenRequest, name)?.parameterKeys,
      `${name} parameter schema is unchanged by the line`,
    );
  }

  // Old augmentation-only behavior is preserved under defaults: no bash/find/ls line in either run.
  // `bash` is the one declaration the host itself changes when codemode is declared: the built-in
  // codemode extension's own prepareLoadout appends its script-call sentence to bash's pre-seam
  // words (measured on 1.10.0), so the declared words grow by that host sentence — by nothing of
  // this seam's, in either arm. `find` and `ls` are byte-identical across the two runs.
  const bashDeclared = named(declaredRequest, "bash")?.description ?? "";
  const bashHiddenWords = named(hiddenRequest, "bash")?.description ?? "";
  assert.ok(bashDeclared.startsWith(bashHiddenWords), "bash keeps its arm-off words as a prefix");
  assert.match(
    bashDeclared.slice(bashHiddenWords.length),
    /^\n\nCodemode: `tools\.bash\(args\)` resolves to /,
    "the only growth is the host codemode extension's own script-call sentence",
  );
  for (const name of ["find", "ls"] as const) {
    assert.equal(named(declaredRequest, name)?.description, named(hiddenRequest, name)?.description, `${name} untouched by codemode's presence`);
  }
  assert.equal(
    (named(declaredRequest, "bash")?.description ?? "").includes(BASH_DESCRIPTION_LINE),
    false,
    "bash line stays behind the augmentation arm",
  );
  // Same host mechanism,tools that resolve to a structured value (`read`, and `bash` above):
  // codemode declared grows their words by the host's script-call sentence and by nothing of
  // this seam's. Text-resolving declarations (`grep`, `search`) stay byte-identical.
  for (const name of ["read", "grep", "search"] as const) {
    const declaredWords = named(declaredRequest, name)?.description ?? "";
    const hiddenWords = named(hiddenRequest, name)?.description ?? "";
    assert.ok(declaredWords.startsWith(hiddenWords), `${name}: arm-off words stay an exact prefix`);
    const growth = declaredWords.slice(hiddenWords.length);
    assert.ok(
      growth === "" || /^\n\nCodemode: `tools\.[A-Za-z]+\(args\)` resolves to /.test(growth),
      `${name} grows only by the host codemode sentence, never by a seam line: ${JSON.stringify(growth)}`,
    );
    assert.equal(declaredWords.includes(CODEMODE_MUTATION_DESCRIPTION_LINE), false, `${name} never carries the codemode line`);
  }
  assert.equal(
    (declaredRequest.systemPrompt ?? "").includes(CODEMODE_MUTATION_DESCRIPTION_LINE),
    false,
    "the guidance lives in the declarations, never as a global prompt",
  );
});

test("with the arm on and codemode declared, edit/write and find/ls carry their lines, codemode's own declaration is unchanged, and the host's codemode rewrite takes bash's description", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  const settled = { GENTLE_PI_QUIET_TOOLS: "0" };
  const armOnConfig = { ...DEFAULT_CONFIG, features: { ...DEFAULT_CONFIG.features, augmentation: true } };
  const armOn = await open({ config: armOnConfig, tools: CODEMODE_TOOLS, env: settled });
  let armOnRequest: ProbeRecord;
  try {
    await armOn.session.prompt("say done");
    armOnRequest = firstRequest(armOn.session);
  } finally {
    await armOn.session.close();
  }
  const defaults = await open({ config: DEFAULT_CONFIG, tools: CODEMODE_TOOLS, env: settled });
  let defaultsRequest: ProbeRecord;
  try {
    await defaults.session.prompt("say done");
    defaultsRequest = firstRequest(defaults.session);
  } finally {
    await defaults.session.close();
  }

  // Codemode's own declaration — description and parameter schema — is the host's in both arms:
  // this seam rewrites edit/write about codemode, never codemode itself.
  assert.equal(named(armOnRequest, "codemode")?.description, named(defaultsRequest, "codemode")?.description, "codemode description unchanged");
  assert.deepEqual(named(armOnRequest, "codemode")?.parameterKeys, named(defaultsRequest, "codemode")?.parameterKeys, "codemode schema unchanged");
  assert.equal((named(armOnRequest, "codemode")?.description ?? "").includes(CODEMODE_MUTATION_DESCRIPTION_LINE), false, "codemode never carries the line");

  for (const name of ["edit", "write"] as const) {
    assert.equal(
      named(armOnRequest, name)?.description,
      named(defaultsRequest, name)?.description,
      `${name} carries the same codemode line in either arm`,
    );
  }
  // `bash` is the measured exception: with codemode declared, the built-in codemode extension's
  // own prepareLoadout rewrites bash's description from its pre-seam words plus its script-call
  // sentence, and that map entry wins over this seam's — so the augmentation line does not
  // survive alongside codemode, in either arm (both requests above carry the host's sentence and
  // neither carries the line). `find` and `ls` resolve to text, so no codemode entry replaces
  // theirs and they gain their lines as before.
  assert.equal(
    named(armOnRequest, "bash")?.description,
    named(defaultsRequest, "bash")?.description,
    "bash carries the host codemode sentence in either arm, never the seam's line beside it",
  );
  assert.equal((named(armOnRequest, "bash")?.description ?? "").includes(BASH_DESCRIPTION_LINE), false);
  for (const [name, line] of [
    ["find", FIND_DESCRIPTION_LINE],
    ["ls", LS_DESCRIPTION_LINE],
  ] as const) {
    assert.equal(
      named(armOnRequest, name)?.description,
      `${named(defaultsRequest, name)?.description ?? ""} ${line}`,
      `${name} gains its augmentation line on top of the defaults words`,
    );
  }
});
