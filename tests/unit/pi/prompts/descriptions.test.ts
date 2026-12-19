import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  BASH_DESCRIPTION_LINE,
  CODEMODE_MUTATION_DESCRIPTION_LINE,
  FIND_DESCRIPTION_LINE,
  LS_DESCRIPTION_LINE,
} from "../../../../contracts/tools.ts";
import { registerCodeIntelligence } from "../../../../lib/pi/index.ts";
import {
  registerToolDescriptionLoadout,
  TOOL_DESCRIPTION_CARRIER,
  withDescriptionLoadout,
} from "../../../../lib/pi/prompts/descriptions.ts";
import { createFakeHost, emit } from "../support.ts";

/**
 * T4: the one line each of `bash`, `find` and `ls` gains, delivered through the `prepareLoadout`
 * seam (ADR-0003: descriptions only, no parameter, no execution change).
 *
 * The suite drives the seam the way the host does — the hook is called with the declarations and
 * its `descriptions` map is spread over them — so what is asserted is the declaration the model
 * reads, not a helper's return value. The arm-off case asserts the only thing that makes shipping
 * unmeasured text acceptable: with the gate off there is no hook and no rewritten byte.
 *
 * The carrier itself is the last resort: in replacement mode a tool this package already owns
 * (`read`, `grep`, `edit`, `bash`) carries the same hook, so the common configuration declares no
 * extra tool name. Both shapes are pinned here, and the owned shape is pinned to hide nothing — an
 * owned tool is a real declaration, not a carrier to remove.
 */

interface Declaration {
  readonly name: string;
  readonly description: string;
}

const HOST_FIND = "Search for files by glob pattern. Returns matching file paths. Output is truncated.";
const HOST_LS = "List directory contents. Returns entries sorted alphabetically. Output is truncated.";
const HOST_BASH = "Execute a bash command in the current working directory. Returns stdout and stderr.";
const HOST_READ = "Read the contents of a file. Supports text files and images.";
const HOST_GREP = "Search file contents for a pattern. Returns matching lines with file paths.";
const HOST_EDIT = "Edit a single file using exact text replacement.";
const HOST_SEARCH = "Search the workspace with one query.";
const HOST_WRITE = "Write a file to disk, overwriting the existing file if any.";
const HOST_CODEMODE = "Run a JavaScript script that can call the other tools.";

/** The surface plus `write` and a declared `codemode`: the shape the codemode line is proved on. */
function hostDeclarationsWithCodemode(): Declaration[] {
  return [
    ...hostDeclarations(),
    { name: "write", description: HOST_WRITE },
    { name: "codemode", description: HOST_CODEMODE },
  ];
}

function hostDeclarations(): Declaration[] {
  return [
    { name: "read", description: HOST_READ },
    { name: "bash", description: HOST_BASH },
    { name: "edit", description: HOST_EDIT },
    { name: "search", description: HOST_SEARCH },
    { name: "grep", description: HOST_GREP },
    { name: "find", description: HOST_FIND },
    { name: "ls", description: HOST_LS },
  ];
}

/** The loadout the host builds for its hooks, reduced to what a description change may consult. */
function loadout(declared: readonly Declaration[]): Record<string, unknown> {
  return {
    declared,
    callable: declared,
    registered: declared,
    getExposure: () => "direct",
    getNamespace: () => undefined,
    getPromptGuidelines: () => [],
  };
}

interface LoadoutChanges {
  readonly descriptions?: Readonly<Record<string, string>>;
  readonly hiddenDeclarations?: readonly string[];
}

/** Registers the seam on a fake host and returns the definition it registered, if any. */
function carrier(flag: { enabled: boolean }): {
  readonly tools: readonly Record<string, unknown>[];
  readonly changes: (declared: readonly Declaration[]) => LoadoutChanges;
} {
  const host = createFakeHost();
  const result = registerToolDescriptionLoadout(host.pi as never, { enabled: () => flag.enabled });
  assert.equal(result.registered, flag.enabled);
  const definition = host.tools[0];
  return {
    tools: host.tools,
    changes: (declared) => {
      assert.ok(definition !== undefined, "the seam is registered");
      const hook = definition["prepareLoadout"] as (value: unknown) => LoadoutChanges;
      return hook(loadout(declared)) ?? {};
    },
  };
}

/** The host's own rule for a `descriptions` change: the tool object, re-described. */
function declaredAfter(declared: readonly Declaration[], changes: LoadoutChanges): Declaration[] {
  return declared.map((tool) => {
    const description = changes.descriptions?.[tool.name];
    return description === undefined ? tool : { ...tool, description };
  });
}

test("(a) the rewritten description reaches the declared tool and names the anti-patterns", () => {
  const seam = carrier({ enabled: true });
  const described = declaredAfter(hostDeclarations(), seam.changes(hostDeclarations()));
  const bash = described.find((tool) => tool.name === "bash");
  assert.ok(bash !== undefined);
  assert.equal(bash.description, `${HOST_BASH} ${BASH_DESCRIPTION_LINE}`);
  for (const pattern of ["cat", "sed", "rg"]) {
    assert.ok(bash.description.includes(pattern), `the shipped text reaches the model: ${pattern}`);
  }
  for (const tool of ["read", "search", "edit"]) {
    assert.equal(
      new RegExp(`\\b${tool}\\b`).test(bash.description),
      true,
      `the line names the replacement tool ${tool}: ${bash.description}`,
    );
  }
  const find = described.find((tool) => tool.name === "find");
  const ls = described.find((tool) => tool.name === "ls");
  assert.equal(find?.description, `${HOST_FIND} ${FIND_DESCRIPTION_LINE}`);
  assert.equal(ls?.description, `${HOST_LS} ${LS_DESCRIPTION_LINE}`);
});

test("(b) read, grep and edit keep the host's own description, byte for byte", () => {
  const declared = hostDeclarations();
  const described = declaredAfter(declared, carrier({ enabled: true }).changes(declared));
  for (const name of ["read", "grep", "edit"]) {
    const before = declared.find((tool) => tool.name === name)?.description;
    const after = described.find((tool) => tool.name === name)?.description;
    assert.equal(after, before, `${name} is not rewritten`);
  }
});

test("(c) the arm off registers no hook, so every declaration is byte-identical to today", () => {
  const seam = carrier({ enabled: false });
  assert.deepEqual(seam.tools, [], "no carrier, no hook, no rewrite");
  const declared = hostDeclarations();
  assert.equal(JSON.stringify(declared), JSON.stringify(hostDeclarations()));
});

test("the carrier owns no native name and is hidden from the request it serves", () => {
  const declared = hostDeclarations();
  const seam = carrier({ enabled: true });
  const changes = seam.changes(declared);
  assert.deepEqual([...(changes.hiddenDeclarations ?? [])], [TOOL_DESCRIPTION_CARRIER]);
  const definition = seam.tools[0];
  assert.ok(definition !== undefined);
  assert.equal(definition["name"], TOOL_DESCRIPTION_CARRIER);
  for (const native of ["read", "grep", "edit", "bash", "find", "ls", "write"]) {
    assert.notEqual(TOOL_DESCRIPTION_CARRIER, native, "never a native tool's name");
  }
  assert.equal(definition["promptSnippet"], undefined, "the carrier contributes no <tools> line");
});

test("a configuration that turns the arm off mid-session stops rewriting", () => {
  const flag = { enabled: true };
  const seam = carrier(flag);
  const declared = hostDeclarations();
  assert.ok(seam.changes(declared).descriptions !== undefined);

  flag.enabled = false;
  const off = seam.changes(declared);
  assert.equal(off.descriptions, undefined, "no description changes while the arm is off");
  assert.deepEqual([...(off.hiddenDeclarations ?? [])], [TOOL_DESCRIPTION_CARRIER], "the carrier stays hidden");
});

/* -------------------------------------------------------------------------- */
/* the codemode line on edit/write: declared codemode only, arm-independent   */
/* -------------------------------------------------------------------------- */

test("(d) with codemode declared, edit and write gain the codemode line exactly once; codemode itself is untouched", () => {
  const declared = hostDeclarationsWithCodemode();
  const seam = carrier({ enabled: true });
  const changes = seam.changes(declared);
  const described = declaredAfter(declared, changes);
  for (const [name, host] of [
    ["edit", HOST_EDIT],
    ["write", HOST_WRITE],
  ] as const) {
    const tool = described.find((entry) => entry.name === name);
    assert.equal(tool?.description, `${host} ${CODEMODE_MUTATION_DESCRIPTION_LINE}`, `${name}: host words plus the line`);
    assert.equal(tool?.description.split(CODEMODE_MUTATION_DESCRIPTION_LINE).length - 1, 1, `${name}: stated once`);
  }
  assert.equal(
    described.find((tool) => tool.name === "codemode")?.description,
    HOST_CODEMODE,
    "codemode's own description is byte-identical",
  );
  for (const name of ["read", "grep", "search"]) {
    assert.equal(
      described.find((tool) => tool.name === name)?.description,
      declared.find((tool) => tool.name === name)?.description,
      `${name} is untouched even with codemode declared`,
    );
  }
  assert.equal(changes.descriptions?.["bash"], `${HOST_BASH} ${BASH_DESCRIPTION_LINE}`);
  assert.equal(changes.descriptions?.["find"], `${HOST_FIND} ${FIND_DESCRIPTION_LINE}`);
  assert.equal(changes.descriptions?.["ls"], `${HOST_LS} ${LS_DESCRIPTION_LINE}`);
});

test("(e) with codemode hidden or absent, edit and write keep the host's words byte for byte", () => {
  const seam = carrier({ enabled: true });
  const withoutCodemode = hostDeclarationsWithCodemode().filter((tool) => tool.name !== "codemode");
  const described = declaredAfter(withoutCodemode, seam.changes(withoutCodemode));
  assert.equal(described.find((tool) => tool.name === "edit")?.description, HOST_EDIT);
  assert.equal(described.find((tool) => tool.name === "write")?.description, HOST_WRITE);
});

test("(f) late hide: a session that declared codemode and then loses it loses the line on the next hook call", () => {
  const seam = carrier({ enabled: true });
  const declared = hostDeclarationsWithCodemode();
  const first = declaredAfter(declared, seam.changes(declared));
  assert.equal(first.find((tool) => tool.name === "edit")?.description, `${HOST_EDIT} ${CODEMODE_MUTATION_DESCRIPTION_LINE}`);
  const lateHidden = declared.filter((tool) => tool.name !== "codemode");
  const second = declaredAfter(lateHidden, seam.changes(lateHidden));
  assert.equal(second.find((tool) => tool.name === "edit")?.description, HOST_EDIT, "edit reverts byte for byte");
  assert.equal(second.find((tool) => tool.name === "write")?.description, HOST_WRITE, "write reverts byte for byte");
});

test("(g) arm off on an owned carrier: the codemode line still ships, the three augmentation lines do not", () => {
  const carried = withDescriptionLoadout(ownedDefinition("read"), { enabled: () => false });
  const hook = carried["prepareLoadout"] as (value: unknown) => LoadoutChanges;
  const declared = hostDeclarationsWithCodemode();
  const changes = hook(loadout(declared)) ?? {};
  assert.deepEqual(Object.keys(changes.descriptions ?? {}).sort(), ["edit", "write"], "only the codemode lines, nothing else moved");
  assert.equal(changes.descriptions?.["bash"], undefined, "bash keeps the augmentation-only gate");
  assert.equal(changes.descriptions?.["find"], undefined);
  assert.equal(changes.descriptions?.["ls"], undefined);
  const described = declaredAfter(declared, changes);
  assert.equal(described.find((tool) => tool.name === "edit")?.description, `${HOST_EDIT} ${CODEMODE_MUTATION_DESCRIPTION_LINE}`);
  assert.equal(described.find((tool) => tool.name === "write")?.description, `${HOST_WRITE} ${CODEMODE_MUTATION_DESCRIPTION_LINE}`);
  const source = ownedDefinition("read");
  const wrapped = withDescriptionLoadout(source, { enabled: () => false });
  assert.equal(wrapped.parameters, source.parameters, "parameters unchanged");
  assert.equal(wrapped.execute, source.execute, "execute unchanged");
});

test("(h) turning the arm off mid-session drops the three lines but keeps the codemode line", () => {
  const flag = { enabled: true };
  const seam = carrier(flag);
  const declared = hostDeclarationsWithCodemode();
  assert.ok(seam.changes(declared).descriptions?.["bash"] !== undefined, "arm on: bash line present");
  flag.enabled = false;
  const off = seam.changes(declared);
  assert.deepEqual(Object.keys(off.descriptions ?? {}).sort(), ["edit", "write"], "arm off: only the codemode lines remain");
  assert.deepEqual([...(off.hiddenDeclarations ?? [])], [TOOL_DESCRIPTION_CARRIER], "the carrier stays hidden");
});

test("a session without the neighbouring tools gets no line that names one, bash included", () => {
  const declared = hostDeclarations().filter((tool) => tool.name !== "grep" && tool.name !== "search");
  const changes = carrier({ enabled: true }).changes(declared);
  assert.equal(changes.descriptions?.["find"], undefined, "find's line names grep, which is absent");
  assert.equal(changes.descriptions?.["ls"], undefined);
  // Every line now names the tools it points at: bash names read, search and edit, so without
  // search it would name a tool the session cannot call. The condition withholds it instead.
  assert.equal(changes.descriptions?.["bash"], undefined, "bash's line names grep, which is absent");
  const withAll = carrier({ enabled: true }).changes(hostDeclarations());
  const bash = hostDeclarations().find((tool) => tool.name === "bash");
  assert.ok(bash !== undefined);
  assert.equal(withAll.descriptions?.["bash"], `${bash.description} ${BASH_DESCRIPTION_LINE}`);
  const described = declaredAfter(declared, changes);
  for (const name of ["read", "edit", "find", "ls", "grep"]) {
    assert.equal(
      described.find((tool) => tool.name === name)?.description,
      declared.find((tool) => tool.name === name)?.description,
      `${name} is untouched`,
    );
  }
});

/* -------------------------------------------------------------------------- */
/* the preferred carrier: a tool this package already declares (replacement)    */
/* -------------------------------------------------------------------------- */

/** A tool definition this package owns, reduced to what a carrier has to be. */
interface OwnedDefinition {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly execute: () => Record<string, never>;
  /** Absent on the definition as the tool module builds it; the seam adds it. */
  readonly prepareLoadout?: (value: unknown) => LoadoutChanges;
}

function ownedDefinition(name: string): OwnedDefinition {
  return {
    name,
    label: name,
    description: `HOST WORDS for ${name}. Output is truncated.`,
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: () => ({}),
  };
}

test("an owned tool carries the hook and hides nothing: it is a real declaration", () => {
  const carried = withDescriptionLoadout(ownedDefinition("read"), { enabled: () => true });
  const hook = carried["prepareLoadout"] as (value: unknown) => LoadoutChanges;
  const declared = hostDeclarations();
  const changes = hook(loadout(declared)) ?? {};

  // The hook rides on the owned tool, so `read` stays declared: the rule is that the *carrier* is
  // hidden, and an owned tool is not a carrier to remove.
  assert.deepEqual([...(changes.hiddenDeclarations ?? [])], [], "an owned carrier hides nothing");
  const described = declaredAfter(declared, changes);
  assert.equal(described.find((tool) => tool.name === "find")?.description, `${HOST_FIND} ${FIND_DESCRIPTION_LINE}`);
  assert.equal(described.find((tool) => tool.name === "ls")?.description, `${HOST_LS} ${LS_DESCRIPTION_LINE}`);
  assert.equal(described.find((tool) => tool.name === "bash")?.description, `${HOST_BASH} ${BASH_DESCRIPTION_LINE}`);

  // Everything the owned definition already was survives the wrap: name, words, schema, execution.
  const source = ownedDefinition("read");
  const wrapped = withDescriptionLoadout(source, { enabled: () => true });
  assert.equal(wrapped.name, source.name);
  assert.equal(wrapped.label, source.label);
  assert.equal(wrapped.description, source.description);
  assert.equal(wrapped.parameters, source.parameters);
  assert.equal(wrapped.execute, source.execute);
});

test("an owned carrier with the arm off returns no change at all while codemode is undeclared", () => {
  const carried = withDescriptionLoadout(ownedDefinition("read"), { enabled: () => false });
  const hook = carried["prepareLoadout"] as (value: unknown) => LoadoutChanges;
  const declared = hostDeclarations();
  const changes = hook(loadout(declared)) ?? {};
  assert.equal(changes.descriptions, undefined, "the arm is off and no codemode is declared");
  assert.deepEqual([...(changes.hiddenDeclarations ?? [])], []);
  assert.equal(JSON.stringify(declaredAfter(declared, changes)), JSON.stringify(declared), "not one byte moved");
});

test("the fallback carrier hides itself and an owned one of the same package does not", () => {
  const carrierName = withDescriptionLoadout(ownedDefinition(TOOL_DESCRIPTION_CARRIER), { enabled: () => true });
  const carrierHook = carrierName["prepareLoadout"] as (value: unknown) => LoadoutChanges;
  assert.deepEqual(
    [...(carrierHook(loadout(hostDeclarations())).hiddenDeclarations ?? [])],
    [TOOL_DESCRIPTION_CARRIER],
    "a name of its own is a carrier to remove from the request",
  );
});

test("in replacement mode the owned tool carries the seam and no extra name is registered", async () => {
  const host = createFakeHost();
  const root = await mkdtemp(join(tmpdir(), "pi-tool-descriptions-owned-"));
  roots.push(root);
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
  await mkdir(cwd, { recursive: true });
  await writeFile(
    join(agentDir, "code-intelligence", "config.json"),
    JSON.stringify({ integration: { mode: "replacement", replaceTools: ["read"] }, features: { augmentation: true } }),
    "utf8",
  );
  (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => ["read", "grep", "bash"];
  // The gate is the only thing that decides whether a same-name tool registers, and it reads the
  // environment: this suite may itself run inside a Gentle Shell child, so it settles the question
  // the way a user does — quiet tools explicitly disabled — and restores the process afterwards.
  const previousQuiet = process.env["GENTLE_PI_QUIET_TOOLS"];
  process.env["GENTLE_PI_QUIET_TOOLS"] = "0";
  try {
    registerCodeIntelligence(host.pi as never, { agentDir: () => agentDir });
  } finally {
    if (previousQuiet === undefined) {
      delete process.env["GENTLE_PI_QUIET_TOOLS"];
    } else {
      process.env["GENTLE_PI_QUIET_TOOLS"] = previousQuiet;
    }
  }
  const ctx = {
    cwd,
    model: { provider: "example", id: "model-default" },
    sessionManager: { getSessionId: () => "session-owned", getLeafId: () => "leaf-1" },
    isProjectTrusted: () => false,
  };
  await emit(host, "session_start", {}, ctx);

  // No dedicated name: the tool this package already owns is the carrier.
  assert.equal(
    host.tools.some((tool) => tool["name"] === TOOL_DESCRIPTION_CARRIER),
    false,
    "replacement mode needs no extra tool name",
  );
  const read = host.tools.find((tool) => tool["name"] === "read");
  assert.ok(read !== undefined, "the owned read is declared");
  const hook = read["prepareLoadout"] as ((value: unknown) => LoadoutChanges) | undefined;
  assert.ok(hook !== undefined, "the owned read carries the seam");
  const changes = hook(loadout(hostDeclarations())) ?? {};
  assert.equal(changes.descriptions?.["find"], `${HOST_FIND} ${FIND_DESCRIPTION_LINE}`);
  assert.deepEqual([...(changes.hiddenDeclarations ?? [])], [], "the owned read stays declared");
});

/* -------------------------------------------------------------------------- */
/* the wiring: `features.augmentation` decides whether the seam exists at all   */
/* -------------------------------------------------------------------------- */

const roots: string[] = [];

after(async () => {
  for (const root of roots) {
    await rm(root, { recursive: true, force: true });
  }
});

interface Wiring {
  readonly host: ReturnType<typeof createFakeHost>;
  readonly ctx: Record<string, unknown>;
}

/** Registers the package the host would load, with one user configuration layer. */
async function wiring(layer?: unknown): Promise<Wiring> {
  const root = await mkdtemp(join(tmpdir(), "pi-tool-descriptions-"));
  roots.push(root);
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  if (layer !== undefined) {
    await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
    await writeFile(join(agentDir, "code-intelligence", "config.json"), JSON.stringify(layer), "utf8");
  }
  const host = createFakeHost();
  (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => [
    "read",
    "grep",
    "bash",
    "edit",
    "write",
  ];
  registerCodeIntelligence(host.pi as never, { agentDir: () => agentDir });
  const ctx = {
    cwd,
    model: { provider: "example", id: "model-default" },
    sessionManager: { getSessionId: () => "session-descriptions", getLeafId: () => "leaf-1" },
    isProjectTrusted: () => false,
  };
  return { host, ctx };
}

test("a default install registers no separate description carrier", async () => {
  const off = await wiring();
  await emit(off.host, "session_start", {}, off.ctx);
  assert.equal(off.host.tools.some((tool) => tool["name"] === TOOL_DESCRIPTION_CARRIER), false);
});

test("with features.augmentation on, the fallback carrier is registered at session start and rewrites", async () => {
  const on = await wiring({ integration: { mode: "augmented", replaceTools: [] }, features: { augmentation: true } });
  await emit(on.host, "session_start", {}, on.ctx);
  const definition = on.host.tools.find((tool) => tool["name"] === TOOL_DESCRIPTION_CARRIER);
  assert.ok(definition !== undefined, "the arm registers its carrier at session start");
  const hook = definition["prepareLoadout"] as (value: unknown) => LoadoutChanges;
  const changes = hook(loadout(hostDeclarations())) ?? {};
  const described = declaredAfter(hostDeclarations(), changes);
  assert.equal(described.find((tool) => tool.name === "bash")?.description, `${HOST_BASH} ${BASH_DESCRIPTION_LINE}`);
  assert.deepEqual([...(changes.hiddenDeclarations ?? [])], [TOOL_DESCRIPTION_CARRIER]);
});

/* -------------------------------------------------------------------------- */
/* the inert case is visible: `doctor` reads the host's own inventory          */
/* -------------------------------------------------------------------------- */

/** Runs `doctor` against the composition with a host that reports `inventory` and `active`. */
async function doctorNotice(
  inventory: readonly string[],
  layer: unknown,
  active: readonly string[] = ["read", "grep", "bash", TOOL_DESCRIPTION_CARRIER],
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-tool-descriptions-doctor-"));
  roots.push(root);
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
  await mkdir(cwd, { recursive: true });
  await writeFile(join(agentDir, "code-intelligence", "config.json"), JSON.stringify(layer), "utf8");
  const host = createFakeHost();
  (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => [...active];
  (host.pi as unknown as { getAllTools: () => unknown }).getAllTools = () =>
    inventory.map((name) => ({ name, sourceInfo: { path: `builtin:${name}` } }));
  registerCodeIntelligence(host.pi as never, { agentDir: () => agentDir });
  const notices: string[] = [];
  const ctx = {
    cwd,
    model: { provider: "example", id: "model-default" },
    sessionManager: { getSessionId: () => "session-doctor", getLeafId: () => "leaf-1" },
    isProjectTrusted: () => false,
    ui: { notify: (message: string) => notices.push(message) },
  };
  await emit(host, "session_start", {}, ctx);
  const handler = host.commandHandlers.get("code-intelligence");
  assert.ok(handler, "the doctor command is registered");
  await handler("doctor", ctx as never);
  return notices.at(-1) ?? "";
}

test("doctor reports the seam inert when the host's selection admits no carrier, naming both invocations", async () => {
  const report = await doctorNotice(["read", "grep", "bash", "find", "ls"], {
    integration: { mode: "augmented", replaceTools: [] },
    features: { augmentation: true },
  });
  assert.match(
    report,
    /^loadout descriptions: inert \(the host's tool selection does not admit surface_descriptions; add it with --tools "…,surface_descriptions" or -t "\+surface_descriptions"\)$/m,
  );
});

test("doctor reports the carrier once the host's selection admits it and the session declares it", async () => {
  const report = await doctorNotice(["read", "grep", "bash", "surface_descriptions"], {
    integration: { mode: "augmented", replaceTools: [] },
    features: { augmentation: true },
  });
  assert.match(report, /^loadout descriptions: on \(carried by surface_descriptions\)$/m);
});

test("doctor reports a carrier the session deactivated as inactive, not on", async () => {
  // The admitted carrier is registered and still in the host's inventory; the session then
  // deactivated it, so no `prepareLoadout` hook runs and no request carries a line. Reading the
  // registry alone answers `on`, which is the state this case exists to keep out of the report.
  const report = await doctorNotice(
    ["read", "grep", "bash", "surface_descriptions"],
    { integration: { mode: "augmented", replaceTools: [] }, features: { augmentation: true } },
    ["read", "grep", "bash"],
  );
  assert.match(report, /^loadout descriptions: inactive \(surface_descriptions is registered and admitted, /m);
  assert.doesNotMatch(report, /^loadout descriptions: on/m);
});

test("doctor reports an unknown active set as unknown, never as on", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-tool-descriptions-doctor-unknown-"));
  roots.push(root);
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
  await mkdir(cwd, { recursive: true });
  await writeFile(
    join(agentDir, "code-intelligence", "config.json"),
    JSON.stringify({ features: { augmentation: true } }),
    "utf8",
  );
  const host = createFakeHost();
  (host.pi as unknown as { getAllTools: () => unknown }).getAllTools = () =>
    ["surface_descriptions"].map((name) => ({ name, sourceInfo: { path: `builtin:${name}` } }));
  registerCodeIntelligence(host.pi as never, { agentDir: () => agentDir });
  const notices: string[] = [];
  const ctx = {
    cwd,
    model: { provider: "example", id: "model-default" },
    sessionManager: { getSessionId: () => "session-doctor-unknown", getLeafId: () => "leaf-1" },
    isProjectTrusted: () => false,
    ui: { notify: (message: string) => notices.push(message) },
  };
  await emit(host, "session_start", {}, ctx);
  const handler = host.commandHandlers.get("code-intelligence");
  assert.ok(handler, "the doctor command is registered");
  await handler("doctor", ctx as never);
  assert.match(notices.at(-1) ?? "", /^loadout descriptions: unknown \(the host did not report its active tool set/m);
});
