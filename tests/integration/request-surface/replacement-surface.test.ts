/**
 * T35/L41 on the real host: the *request* declares one tool per replaced name, and it is ours.
 *
 * L41 settled same-name registration by reading the host's own source: a builtin seeds the
 * definition registry and an extension `registerTool` `set`s the same key, so `Map.set` keeps one
 * entry per name and nothing refuses or duplicates at startup. No test observed the consequence on
 * the wire. This file does: one real host per scenario, one prompt, and the **first** provider
 * request the host makes, read through the context-visibility probe — the same instrument
 * `descriptions-request.test.ts` uses, but here for the declaration *set*.
 *
 * The pin matters. `pi` on `PATH` is 1.8.0 and is not the runtime under test, and the harness skips
 * every case when the pointed binary cannot run, so `PI_SPIKE_PI_BIN` must be the absolute
 * `node_modules/.bin/pi` (1.10.0). A relative value silently skips everything.
 *
 * Four scenarios, each its own host: the host's default active set with no `--tools` flag; the
 * benchmark's full `--tools` allowlist; `--no-builtin-tools` (which only empties the *default*
 * active list, so the replacements stay active); and `--tools read` (an allowlist that names one
 * replacement, the case where the host could re-activate the builtin under the same key).
 *
 * The negative control is the assertion's own proof: the same host, with this package absent,
 * declares the four names as the host's own tools — no `reads`, no `files`, no enrichment sentence,
 * and the host's own `<tools>` line for `bash` — so each ownership marker distinguishes the two and
 * none of them is true of every tool with that name.
 *
 * L45 also recorded the *other* half of what a default session faces: the host's system prompt
 * emits `Use bash for file operations like ls, rg, find` whenever `bash` or `powershell` is
 * selected and `grep`, `find` and `ls` are all absent. Scenario (a) measured that this package's
 * `grep` is declared with no `--tools` flag at all, so that rule should be gone. "Gone" is an
 * observation, not an inference: scenarios (a), (b) and (d) assert its absence in the first request,
 * and a second negative control proves the check can fail by finding the rule in a request without
 * this package. The allowlist that excludes `grep` is measured and printed, not asserted, because
 * whether the rule returns there is exactly the open question.
 */

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { BASH_PROMPT_SNIPPET } from "../../../lib/pi/tools/bash.ts";
import { GREP_PROMPT_SNIPPET } from "../../../lib/pi/tools/grep.ts";
import {
  childEnvironment,
  findHost,
  makeScratch,
  readRecords,
  runProcess,
  type HostBinary,
  type Scratch,
} from "../support/host-harness.ts";
import {
  OUT_ENV,
  PLAN_ENV,
  PROBE_MODEL,
  PROBE_PROVIDER,
  type DeclaredTool,
  type ProbeRecord,
} from "../visibility/probe-extension.ts";

const PACKAGE_EXTENSION = fileURLToPath(new URL("../../../extensions/index.ts", import.meta.url));
const VISIBILITY_PROBE = fileURLToPath(new URL("../visibility/probe-extension.ts", import.meta.url));

/** The four native names this package replaces in `replacement` mode (ADR-0012). */
const REPLACED = ["read", "grep", "edit", "bash"] as const;

/** The tool selection the benchmark arms pass (`benchmarks/agents/arms.ts`). */
const FULL_SURFACE = "read,write,edit,bash,find,grep,ls";

const REPLACEMENT_CONFIG = {
  integration: { mode: "replacement", replaceTools: [...REPLACED] },
  features: { search: false },
};

/** T7: grep/find/ls registered hidden instead of replaced; read/edit/bash stay actively replaced. */
const HIDE_CONFIG = {
  integration: {
    mode: "replacement",
    replaceTools: ["read", "edit", "bash"],
    hideTools: ["grep", "find", "ls"],
  },
  features: { search: false },
};

/** ADR-0009: the pre-registration gate admits a same-name registration only with this off. */
const SETTLED_ENV = { GENTLE_PI_QUIET_TOOLS: "0" };

/** The host's own `<tools>` line for `bash`, the one owning the name has to replace (S12). */
const HOST_BASH_SNIPPET = "Execute bash commands (ls, grep, find, etc.)";

/**
 * The host's pro-bash rule, verbatim.
 *
 * Source: `/home/sv-home/dev/upstream/pi/packages/coding-agent/src/core/system-prompt.ts:121-128` —
 * the `else` branch at `:126-127` emits this line when `(hasBash || hasPowerShell) && !hasGrep &&
 * !hasFind && !hasLs` (`:121`). The pinned 1.10.0 build has the same string at
 * `dist/core/system-prompt.js:55`.
 *
 * L45's consequence: with the host's default active set the only tools selected are
 * `read,bash,edit,write`, so the condition holds and the host tells the model to use bash for
 * `ls`, `rg` and `find`. This package registering `grep` is what removes it — asserted, not assumed.
 */
const HOST_PRO_BASH_RULE = "Use bash for file operations like ls, rg, find";

const SKIP_HOST =
  "the pinned Pi host cannot run (`PI_SPIKE_PI_BIN` or the CLI bundle failed): the request-surface cases skipped";

let host: HostBinary | undefined;
const scratches: Scratch[] = [];

before(() => {
  // `PI_SPIKE_PI_BIN` is authoritative: `pi` on `PATH` is 1.8.0 and is not the runtime that loads
  // the pinned package, so an override that cannot run must skip rather than fall back.
  host = findHost({ overrideEnv: "PI_SPIKE_PI_BIN" });
});

after(() => {
  for (const scratch of scratches) scratch.dispose();
});

interface HostRequest {
  /** Every declaration the first request carried, in the host's own order. */
  readonly declarations: readonly DeclaredTool[];
  /** The leading prompt the request carried, which is where `<tools>` lives. */
  readonly systemPrompt: string;
}

interface CaseInput {
  readonly label: string;
  /** `false` is the negative control: the host runs with no package extension at all. */
  readonly packageLoaded: boolean;
  /** `--tools` value; omitted sends no flag, so the host's default active set applies. */
  readonly tools?: string;
  /** Adds `--no-builtin-tools`, which empties the default active list and leaves extension tools. */
  readonly noBuiltinTools?: boolean;
  /** `--exclude-tools` value, when a case measures the exclusion path. */
  readonly excludeTools?: string;
  readonly config?: unknown;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * One isolated `--mode text` host, one prompt, and the first provider request it made.
 *
 * This is the shape `runTextHost` cannot express and the reason this file has its own launcher:
 * scenario (a) needs `--tools` absent and scenario (c) needs `--no-builtin-tools`, and the shared
 * helper always sends `--tools`. Everything else — the flags, the isolation, the child environment,
 * the bounded runner, the scratch root — is the shared harness.
 */
async function firstRequest(input: CaseInput): Promise<HostRequest> {
  const binary = host;
  if (binary === undefined) throw new Error("host case started without a host");
  const scratch = makeScratch(`pi-request-surface-${input.label}-`);
  scratches.push(scratch);
  const runDir = scratch.path("run");
  const workDir = scratch.path("work");
  const agentDir = scratch.path("agent");
  const home = scratch.path("home");
  const temp = scratch.path("tmp");
  for (const directory of [runDir, workDir, agentDir, home, temp]) mkdirSync(directory, { recursive: true });
  writeFileSync(join(workDir, "seed.txt"), "ALPHA_MARKER\n", "utf8");
  if (input.config !== undefined) {
    const configDirectory = join(agentDir, "code-intelligence");
    mkdirSync(configDirectory, { recursive: true });
    writeFileSync(join(configDirectory, "config.json"), JSON.stringify(input.config), "utf8");
  }
  const planPath = join(runDir, "plan.json");
  const outPath = join(runDir, "observations.jsonl");
  writeFileSync(planPath, JSON.stringify({ responses: [{ text: "done" }], finalText: "done" }), "utf8");
  writeFileSync(outPath, "", "utf8");

  const args = [
    "-e",
    VISIBILITY_PROBE,
    ...(input.packageLoaded ? ["-e", PACKAGE_EXTENSION] : []),
    "--agent-dir",
    agentDir,
    "--no-session",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    "--no-themes",
    "--offline",
    "-na",
    "--provider",
    PROBE_PROVIDER,
    "--model",
    PROBE_MODEL,
    ...(input.tools === undefined ? [] : ["--tools", input.tools]),
    ...(input.noBuiltinTools === true ? ["--no-builtin-tools"] : []),
    ...(input.excludeTools === undefined ? [] : ["--exclude-tools", input.excludeTools]),
    "-p",
    "say done",
    "--mode",
    "text",
  ];

  const outcome = await runProcess(binary.command, [...binary.prefix, ...args], {
    cwd: workDir,
    env: childEnvironment({
      HOME: home,
      TMPDIR: temp,
      LANG: "C",
      NO_COLOR: "1",
      [PLAN_ENV]: planPath,
      [OUT_ENV]: outPath,
      ...(input.env ?? {}),
    }),
    timeoutMs: 120_000,
  });
  assert.equal(
    outcome.exitCode,
    0,
    `the host finished cleanly (${input.label}): ${outcome.stderr.toString("utf8").slice(-2_000)}`,
  );

  const records = readRecords<ProbeRecord>(outPath);
  const request = records.find((record) => record.event === "provider_request" && record.requestIndex === 1);
  assert.ok(request !== undefined, `the transport received a first request (${input.label})`);
  return {
    declarations: [...(request.declaredTools ?? [])],
    systemPrompt: request.systemPrompt ?? "",
  };
}

function names(request: HostRequest): string[] {
  return request.declarations.map((tool) => tool.name);
}

function named(request: HostRequest, name: string): DeclaredTool | undefined {
  return request.declarations.find((tool) => tool.name === name);
}

function occurrences(request: HostRequest, name: string): number {
  return names(request).filter((declared) => declared === name).length;
}

/**
 * Declared names that are one of the replaced names under another spelling: a different casing, or
 * a `builtin:`/`namespace:name`/`name-suffix` alias. A second tool of the same name in disguise is
 * exactly the duplicate the owner asked to rule out.
 */
function aliasesOf(request: HostRequest, name: string): string[] {
  const target = name.toLowerCase();
  return names(request).filter((declared) => {
    if (declared === name) return false;
    const lower = declared.toLowerCase();
    return (
      lower === target ||
      lower.startsWith(`builtin:${target}`) ||
      lower.endsWith(`:${target}`) ||
      lower.endsWith(`.${target}`) ||
      lower.endsWith(`-${target}`) ||
      lower.endsWith(`/${target}`)
    );
  });
}

/** Requirement 1: exactly one declaration per name, no case or prefix variant, no `builtin:` alias. */
function assertSingleDeclarations(request: HostRequest, expected: readonly string[], optional: readonly string[]): void {
  for (const name of expected) {
    assert.equal(
      occurrences(request, name),
      1,
      `${name} is declared exactly once: ${names(request).join(",")}`,
    );
  }
  for (const name of optional) {
    assert.ok(
      occurrences(request, name) <= 1,
      `${name} is declared at most once: ${names(request).join(",")}`,
    );
  }
  for (const name of REPLACED) {
    assert.deepEqual(
      aliasesOf(request, name),
      [],
      `no declaration aliases ${name} under another spelling: ${names(request).join(",")}`,
    );
  }
  assert.deepEqual(
    names(request).filter((declared) => declared.startsWith("builtin:")),
    [],
    `no declaration carries the synthetic builtin prefix: ${names(request).join(",")}`,
  );
}

/** Requirement 3: the request declares as many tools as it has distinct names. */
function assertNoDuplicateNames(request: HostRequest): void {
  const declared = names(request);
  assert.equal(
    declared.length,
    new Set(declared).size,
    `every declared name is distinct, carrier included: ${declared.join(",")}`,
  );
}

/** Requirement 2, `read`: the package's batch property is on the declaration that is present. */
function assertPackageRead(request: HostRequest): void {
  const read = named(request, "read");
  assert.ok(read !== undefined, "read is declared");
  assert.ok(
    read.parameterKeys.includes("reads"),
    `the declared read is this package's (S2/S9): parameter keys ${read.parameterKeys.join(",")}`,
  );
  // S13: outline lives only inside reads[] items — no top-level outline/offset/limit/selector duplication.
  for (const retired of ["outline", "offset", "limit", "section", "key", "symbol", "symbols"]) {
    assert.equal(
      read.parameterKeys.includes(retired),
      false,
      `no top-level ${retired} is declared: parameter keys ${read.parameterKeys.join(",")}`,
    );
  }
}

/** Requirement 2, `edit`: the package's unified single-file path + edits schema. */
function assertPackageEdit(request: HostRequest): void {
  const edit = named(request, "edit");
  assert.ok(edit !== undefined, "edit is declared");
  assert.ok(
    edit.parameterKeys.includes("edits") && edit.parameterKeys.includes("path"),
    `the declared edit is this package's: parameter keys ${edit.parameterKeys.join(",")}`,
  );
  for (const retired of ["files", "range", "symbol", "newText", "replace_all"]) {
    assert.equal(
      edit.parameterKeys.includes(retired),
      false,
      `the declared edit no longer exposes top-level ${retired}: parameter keys ${edit.parameterKeys.join(",")}`,
    );
  }
}

/**
 * Requirement 2, `grep`: the declared schema and description are the host's own now, so the marker
 * is the snippet this package writes into the `<tools>` section.
 */
function assertPackageGrep(request: HostRequest): void {
  const grep = named(request, "grep");
  assert.ok(grep !== undefined, "grep is declared");
  assert.ok(
    request.systemPrompt.includes(`- grep: ${GREP_PROMPT_SNIPPET}`),
    "the declared grep carries this package's snippet",
  );
}

/** The system-prompt lines that name `bash`, for the failure messages and the diagnostics. */
function bashLines(request: HostRequest): string[] {
  return request.systemPrompt.split("\n").filter((line) => line.toLowerCase().includes("bash"));
}

/** Requirement 2, `bash`: the `<tools>` line is ours, never the host's "ls, grep, find, etc.". */
function assertPackageBash(request: HostRequest): void {
  assert.ok(named(request, "bash") !== undefined, "bash is declared");
  assert.ok(
    request.systemPrompt.includes(`- bash: ${BASH_PROMPT_SNIPPET}`),
    "the request's <tools> line for bash is this package's snippet",
  );
  assert.equal(
    request.systemPrompt.includes(HOST_BASH_SNIPPET),
    false,
    "the host's own bash snippet does not reach the request",
  );
}

/** L45: the host's "use bash for `ls`, `rg`, `find`" rule must not reach a request with our tools. */
function assertNoProBashRule(request: HostRequest, scenario: string): void {
  if (request.systemPrompt.includes(HOST_PRO_BASH_RULE)) {
    assert.fail(
      `${scenario}: the host's pro-bash rule reached the request even though \`grep\` is declared; ` +
        `lines naming bash:\n${bashLines(request).join("\n")}`,
    );
  }
}

/** Requirements 1–3 over one request; a present replaced name is always checked for ownership. */
function assertSurface(request: HostRequest, expected: readonly string[], optional: readonly string[]): void {
  assertSingleDeclarations(request, expected, optional);
  assertNoDuplicateNames(request);
  if (named(request, "read") !== undefined) assertPackageRead(request);
  if (named(request, "edit") !== undefined) assertPackageEdit(request);
  if (named(request, "grep") !== undefined) assertPackageGrep(request);
  if (named(request, "bash") !== undefined) assertPackageBash(request);
  if (named(request, "rewrite") !== undefined) assertPackageRewrite(request);
}

/** Requirement 2, `rewrite`: the additive tool carries this package's preview/apply schema. */
function assertPackageRewrite(request: HostRequest): void {
  const rewrite = named(request, "rewrite");
  assert.ok(rewrite !== undefined, "rewrite is declared");
  assert.ok(
    rewrite.parameterKeys.includes("scope") && rewrite.parameterKeys.includes("planRef"),
    `the declared rewrite is this package's: parameter keys ${rewrite.parameterKeys.join(",")}`,
  );
}

test("(a) the host's default active set declares each replaced name once, and it is this package's", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  const request = await firstRequest({ label: "default", packageLoaded: true, config: REPLACEMENT_CONFIG, env: SETTLED_ENV });
  t.diagnostic(`scenario (a) on host ${host.version} declared: ${names(request).join(",")}`);
  // No `--tools` flag. The host's default *builtin* list is `read,bash,edit,write`, and the request
  // declares `grep` as well: a tool an extension registered is active by default. That is measured
  // here rather than assumed, and it is the load-bearing half of L41's consequence (1) — our `grep`
  // is in a default session's surface without the model or the user naming it.
  assertSurface(request, ["read", "grep", "edit", "bash"], []);
  // The measured surface, verbatim: the host's four default builtins plus our default-on `grep`
  // and additive `rewrite`, and nothing else — no second entry under another name and no carrier.
  assert.deepEqual(names(request).sort(), ["bash", "edit", "grep", "read", "rewrite", "write"]);
  // L45: with `grep` selected, the host's own "use bash for ls, rg, find" rule cannot fire.
  assertNoProBashRule(request, "scenario (a)");
  // What the request says about bash instead of that rule, verbatim.
  for (const line of bashLines(request)) t.diagnostic(`scenario (a) bash line: ${line}`);
});

test("(b) --tools read,write,edit,bash,find,grep,ls declares the whole surface once, four of it ours", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  const request = await firstRequest({
    label: "full-surface",
    packageLoaded: true,
    tools: FULL_SURFACE,
    config: REPLACEMENT_CONFIG,
    env: SETTLED_ENV,
  });
  t.diagnostic(`scenario (b) on host ${host.version} declared: ${names(request).join(",")}`);
  assertSurface(request, [...REPLACED], []);
  // The three names this package does not own stay the host's own tools, declared once each.
  for (const name of ["write", "find", "ls"]) {
    assert.equal(occurrences(request, name), 1, `${name} is declared exactly once: ${names(request).join(",")}`);
  }
  assert.deepEqual(names(request).sort(), ["bash", "edit", "find", "grep", "ls", "read", "write"]);
  // `grep`, `find` and `ls` are all selected, so the host's rule has every one of its conditions
  // false; this case is the full-set counterpart of (a).
  assertNoProBashRule(request, "scenario (b)");
});

test("(c) --no-builtin-tools together with the package still declares the replacements and rewrite, ours", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  const request = await firstRequest({
    label: "no-builtin-tools",
    packageLoaded: true,
    noBuiltinTools: true,
    config: REPLACEMENT_CONFIG,
    env: SETTLED_ENV,
  });
  t.diagnostic(`scenario (c) on host ${host.version} declared: ${names(request).join(",")}`);
  assertSurface(request, [...REPLACED], []);
  // The flag empties the default active list only (L41): the builtins are registered but inactive,
  // and the extension tools this package registered — including default-on `rewrite` — are what
  // the request declares.
  assert.deepEqual(names(request).sort(), ["bash", "edit", "grep", "read", "rewrite"]);
});

test("(d) --tools read declares read once, and it is still this package's", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  const request = await firstRequest({
    label: "read-only",
    packageLoaded: true,
    tools: "read",
    config: REPLACEMENT_CONFIG,
    env: SETTLED_ENV,
  });
  t.diagnostic(`scenario (d) on host ${host.version} declared: ${names(request).join(",")}`);
  // The host source says `-t read` edits the default active names, so the allowlist can re-activate
  // the name; what it may not do is put the host's own definition back over ours.
  assertSurface(request, ["read"], ["grep", "edit", "bash"]);
  assert.deepEqual(names(request), ["read"]);
  // Vacuously true on the rule's own condition: `bash` is not selected here, so the rule could not
  // fire whichever tools this package registered. Asserted anyway, so the case is recorded.
  assertNoProBashRule(request, "scenario (d)");
});

test("negative control: without this package the four names are the host's own tools, so every marker discriminates", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  const request = await firstRequest({ label: "native-control", packageLoaded: false, tools: "read,grep,edit,bash" });
  t.diagnostic(`negative control on host ${host.version} declared: ${names(request).join(",")}`);
  assert.deepEqual(names(request).sort(), ["bash", "edit", "grep", "read"]);
  assertNoDuplicateNames(request);

  // The marker requirement 2 uses is not vacuous: the same four names exist here, declared once
  // each, and every one of them is the host's own declaration.
  const read = named(request, "read");
  const edit = named(request, "edit");
  const grep = named(request, "grep");
  assert.ok(read !== undefined, "read is declared");
  assert.ok(edit !== undefined, "edit is declared");
  assert.ok(grep !== undefined, "grep is declared");
  assert.deepEqual(
    [...read.parameterKeys].sort(),
    ["limit", "offset", "path"],
    "the host's own read is the native parameter set, with no `reads`",
  );
  assert.deepEqual(
    [...edit.parameterKeys].sort(),
    ["edits", "path"],
    "the host's own edit is the native parameter set, with no `files`",
  );
  assert.equal(
    request.systemPrompt.includes(`- grep: ${GREP_PROMPT_SNIPPET}`),
    false,
    `the host's own grep carries its own snippet, not this package's: ${grep.description}`,
  );
  assert.equal(
    request.systemPrompt.includes(HOST_BASH_SNIPPET),
    true,
    "the host's own <tools> line for bash is what a request without this package carries",
  );
  assert.equal(
    request.systemPrompt.includes(`- bash: ${BASH_PROMPT_SNIPPET}`),
    false,
    "and this package's snippet is absent, so the bash marker is not true of every host",
  );
});

test("negative control for the pro-bash rule: without this package, the host's default set carries it", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // `read,bash,edit,write` is the host's own default active set, so `grep`, `find` and `ls` are all
  // absent and the rule's condition (`system-prompt.ts:121`) holds. If the rule is missing here, the
  // absence assertions in (a), (b) and (d) prove nothing — a vacuous check — so this case fails and
  // prints every system-prompt line that names bash instead of weakening anything.
  const request = await firstRequest({
    label: "native-pro-bash-rule",
    packageLoaded: false,
    tools: "read,bash,edit,write",
  });
  t.diagnostic(`pro-bash-rule control on host ${host.version} declared: ${names(request).join(",")}`);
  assert.deepEqual(names(request).sort(), ["bash", "edit", "read", "write"]);
  const ruleLine = request.systemPrompt.split("\n").find((line) => line.includes(HOST_PRO_BASH_RULE));
  t.diagnostic(`pro-bash-rule control, verbatim rule line: ${ruleLine ?? "<absent>"}`);
  if (ruleLine === undefined) {
    assert.fail(
      "the host's pro-bash rule is not in a request without this package, so the absence assertions " +
        `would be vacuous; system-prompt lines naming bash:\n${bashLines(request).join("\n")}`,
    );
  }
});

test("measurement, not an assertion: with the package but grep not selected, the pro-bash rule's fate is recorded", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  // The open question L45 leaves: our `grep` removes the rule when it is active, but an allowlist
  // that does not name it (`--tools read,bash,edit,write`) can still leave the condition true. The
  // answer is printed and asserted on nothing about the rule: measuring it must not decide it.
  const request = await firstRequest({
    label: "read-bash-edit-write",
    packageLoaded: true,
    tools: "read,bash,edit,write",
    config: REPLACEMENT_CONFIG,
    env: SETTLED_ENV,
  });
  t.diagnostic(`grep-not-allowed, package loaded, declared: ${names(request).join(",")}`);
  t.diagnostic(`grep-not-allowed, pro-bash rule present: ${String(request.systemPrompt.includes(HOST_PRO_BASH_RULE))}`);
  for (const line of bashLines(request)) t.diagnostic(`grep-not-allowed, bash line: ${line}`);
  // The run itself did happen, and the names it declared are reported: without that the two
  // diagnostics above would describe an empty request.
  assert.ok(names(request).length > 0, "the host declared its tools to the first request");
});

/**
 * T7 direct-request surface: with hideTools on, grep/find/ls register hidden, so the first
 * request declares none of them even when `--tools` names them explicitly. The host's
 * pro-bash rule (bash selected, grep/find/ls all absent) is therefore expected to fire —
 * observed here and documented, not blocked: the owned bash purpose clause/guidelines are
 * the package's mitigation, and bash itself stays untouched. Gate-off (scenario (b) above)
 * keeps the native/active catalog byte-identical.
 */
test("(e) hideTools: no grep/find/ls declaration even with --tools naming them; the host pro-bash rule re-arms (observed)", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  const request = await firstRequest({
    label: "hide-tools",
    packageLoaded: true,
    tools: FULL_SURFACE,
    config: HIDE_CONFIG,
    env: SETTLED_ENV,
  });
  t.diagnostic(`hide-tools declared: ${names(request).join(",")}`);
  for (const name of ["grep", "find", "ls"]) {
    assert.equal(occurrences(request, name), 0, `${name} is not declared: ${names(request).join(",")}`);
  }
  assertSurface(request, ["read", "edit", "bash"], []);
  assert.equal(request.systemPrompt.includes("- grep:"), false, "no grep <tools> line reaches the request");
  // Observed, pinned: hiding all three satisfies the host rule's condition when bash is
  // selected, so the rule returns. This is the documented cost of consolidation; the owned
  // bash snippet/purpose clause still reach the request beside it.
  t.diagnostic(`hide-tools pro-bash rule present: ${String(request.systemPrompt.includes(HOST_PRO_BASH_RULE))}`);
  for (const line of bashLines(request)) t.diagnostic(`hide-tools bash line: ${line}`);
  assert.equal(
    request.systemPrompt.includes(HOST_PRO_BASH_RULE),
    true,
    "the host pro-bash rule re-arms when grep/find/ls are all hidden (documented T7 cost)",
  );
  assertPackageBash(request);
});

test("(f) hideTools with an explicit --tools grep,find,ls allowlist still declares none of them", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  const request = await firstRequest({
    label: "hide-tools-explicit",
    packageLoaded: true,
    tools: "read,grep,find,ls",
    config: HIDE_CONFIG,
    env: SETTLED_ENV,
  });
  t.diagnostic(`hide-tools explicit declared: ${names(request).join(",")}`);
  for (const name of ["grep", "find", "ls"]) {
    assert.equal(occurrences(request, name), 0, `${name} stays hidden under an explicit allowlist`);
  }
  assert.equal(occurrences(request, "read"), 1, "read is still declared once");
});

test("(g) --exclude-tools grep,find,ls removes them under the active-replacement config too", async (t) => {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return;
  }
  const request = await firstRequest({
    label: "exclude-tools",
    packageLoaded: true,
    tools: FULL_SURFACE,
    excludeTools: "grep,find,ls",
    config: REPLACEMENT_CONFIG,
    env: SETTLED_ENV,
  });
  t.diagnostic(`exclude-tools declared: ${names(request).join(",")}`);
  for (const name of ["grep", "find", "ls"]) {
    assert.equal(occurrences(request, name), 0, `${name} excluded by --exclude-tools`);
  }
  assertNoDuplicateNames(request);
});
