import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { BASH_DESCRIPTION_LINE } from "../../../contracts/tools.ts";
import { AUGMENTATION_ANNOTATION_OPEN } from "../../../lib/intelligence/augmentation/index.ts";
import { BASH_PURPOSE_CLAUSE } from "../../../lib/pi/tools/bash.ts";
import { resultOf, runHost, type HostRun } from "./host-driver.ts";
import type { CompatProbePlan } from "./probe-extension.ts";
import { findPi, makeScratch, type Scratch } from "./support.ts";

/**
 * T12 on the real host: this package's replacements behave the same inside a codemode script.
 *
 * A script calls `tools.<name>(args)` and resolves through the same registry a same-name
 * registration overrides, so a replacement that only worked as a declared tool would be a tool the
 * model loses the moment it batches. One script exercises the shapes the replacement surface exists for —
 * parallel same-file reads, the structural search, the multi-file edit, and a failure — and the script's own
 * output is the only thing that reaches the model, so everything asserted here is read from the
 * codemode result and not from the tools' own results.
 *
 * The second case records where the two routes part: the annotation arm does not reach a call made
 * from a script, because the block's provider lookup needs the call's working directory and the
 * scripting context does not carry one. The same document read directly in a separate run does
 * carry the block, so the difference is the route and not the fixture. That limitation is stated
 * here and taken up as its own task rather than papered over with a fallback nobody measured.
 */

const ALPHA = "src/alpha.ts";
const BETA = "src/beta.ts";
const MISSING = "src/missing.ts";
/** A documentation file: a plain read of a code file has no unit claim to state. */
const DOCS = "cap/short.md";

const ALPHA_SOURCE = [
  "export function alphaSymbol(value: number): number {",
  "  return value + 1;",
  "}",
  "",
  "export const ALPHA_LIMIT = 10;",
  "",
].join("\n");

const BETA_SOURCE = [
  'import { alphaSymbol } from "./alpha.ts";',
  "",
  "export function betaEntry(input: number): number {",
  "  return alphaSymbol(input) * 2;",
  "}",
  "",
].join("\n");

const DOCS_SOURCE = (() => {
  const lines = ["# Short"];
  for (let index = 1; index <= 30; index += 1) lines.push(`line-${String(index)}`);
  return `${lines.join("\n")}\n`;
})();

/** One script, four calls: the shapes a batched tool surface has to survive inside the sandbox. */
const SCRIPT = `
const batched = await Promise.all([
  tools.read({ path: "${ALPHA}", reads: [{ offset: 1, limit: 2 }] }),
  tools.read({ path: "${BETA}" }),
]);
text("BATCHED>>>" + JSON.stringify(batched));

const search = await tools.grep({ pattern: "alphaSymbol" });
text("SEARCH>>>" + JSON.stringify(search));

const edited = await Promise.allSettled([
  tools.edit({ path: "${ALPHA}", edits: [{ oldText: "return value + 1;", newText: "return value + 2;" }] }),
  tools.edit({ path: "${BETA}", edits: [{ oldText: "alphaSymbol(input) * 2", newText: "alphaSymbol(input) * 3" }] }),
]);
text("EDITED>>>" + JSON.stringify(edited.map((entry) => entry.status === "fulfilled" ? entry.value : { rejected: String(entry.reason) })));

const doc = await tools.read({ path: "${DOCS}" });
text("DOC>>>" + JSON.stringify(doc));

const settled = await Promise.allSettled([tools.read({ path: "${MISSING}" })]);
text("FAILED>>>" + settled.map((entry) => entry.status).join(","));
`;

const VIA_SCRIPT: CompatProbePlan = {
  steps: [{ calls: [{ tool: "codemode", args: { code: SCRIPT }, callId: "script" }] }],
  finalText: "codemode script complete",
};

const BASH_SCRIPT = `
const apiBash = await api("bash");
text("APIBASH>>>" + JSON.stringify(apiBash));
const descBash = await describeTool("bash");
text("DESCBASH>>>" + JSON.stringify(descBash));
text("TYPEOF>>>" + typeof tools.bash);
const ran = await tools.bash({ command: "printf 'HOSTBYTES\\n'; head -n 1 short.md", workdir: "cap" });
text("RAN>>>" + JSON.stringify(ran));
text("BYTESOK>>>" + String(ran?.output === "HOSTBYTES\\n# Short\\n" && ran?.exit_code === 0));
`;

const VIA_BASH_SCRIPT: CompatProbePlan = {
  steps: [{ calls: [{ tool: "codemode", args: { code: BASH_SCRIPT }, callId: "script" }] }],
  finalText: "codemode bash complete",
};

const DIRECT: CompatProbePlan = {
  steps: [{ calls: [{ tool: "read", args: { path: DOCS }, callId: "direct" }] }],
  finalText: "codemode parity complete",
};

/** A host with no Gentle Shell marker: the gate's settled environment. */
const SETTLED_ENV: Record<string, string | undefined> = {
  PI_PROGRAM_STATUS_APP: undefined,
  GENTLE_PI_QUIET_TOOLS: "0",
};

const REPLACEMENTS = {
  integration: { mode: "replacement", replaceTools: ["read", "grep", "edit"] },
} as const;
const AUGMENTED = { ...REPLACEMENTS, features: { augmentation: true } } as const;
const REPLACEMENTS_WITH_BASH = {
  integration: { mode: "replacement", replaceTools: ["read", "grep", "edit", "bash"] },
} as const;

let binary: string | undefined;
let binarySkip: string | undefined;
const cases: Scratch[] = [];

before(async () => {
  binary = await findPi();
  if (binary === undefined) {
    binarySkip = "the installed `pi` binary cannot run (pi --version failed); real-host codemode cases skipped";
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

async function runCase(options: {
  readonly label: string;
  readonly config: unknown;
  readonly plan: CompatProbePlan;
  readonly tools?: string;
  readonly binary?: string;
}): Promise<HostRun> {
  const binaryPath = options.binary ?? binary;
  if (binaryPath === undefined) throw new Error("host run requested without a binary");
  const root = makeScratch(`pi-codemode-${options.label}-`);
  cases.push(root);
  const agentDir = root.path("agent");
  const workDir = root.path("work");
  const scratchDir = root.path("run");
  for (const dir of [agentDir, workDir, scratchDir]) mkdirSync(dir, { recursive: true });
  mkdirSync(join(workDir, "src"), { recursive: true });
  mkdirSync(join(workDir, "cap"), { recursive: true });
  writeFileSync(join(workDir, ALPHA), ALPHA_SOURCE, "utf8");
  writeFileSync(join(workDir, BETA), BETA_SOURCE, "utf8");
  writeFileSync(join(workDir, DOCS), DOCS_SOURCE, "utf8");

  return await runHost({
    binary: binaryPath,
    agentDir,
    workDir,
    scratchDir,
    plan: options.plan,
    wiring: true,
    config: options.config,
    tools: options.tools ?? "read,grep,edit,codemode",
    env: SETTLED_ENV,
  });
}

function assertStarted(run: HostRun): void {
  assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
}

/** The text one marker introduced, up to the marker that follows it. */
function sectionOf(result: string, marker: string): string {
  const start = result.indexOf(`${marker}>>>`);
  if (start === -1) return "";
  const body = result.slice(start + marker.length + 3);
  const next = /\n[A-Z]+>>>/u.exec(body);
  return next === null ? body : body.slice(0, next.index);
}

describe("in replacement mode a codemode script reaches the same replacements", () => {
  test("parallel same-file reads, a structural search, a multi-file edit and a failure all behave inside the script", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase({ label: "parity", config: REPLACEMENTS, plan: VIA_SCRIPT });
    assertStarted(run);
    const result = text(resultOf(run, "probe-script"));
    assert.match(result, /^Script completed/u, `the script did not complete: ${result}`);

    const batched = sectionOf(result, "BATCHED");
    assert.ok(batched.includes("alphaSymbol"), `the bounded read did not reach the first file: ${batched}`);
    assert.ok(batched.includes("betaEntry"), `the whole-file read did not reach the second file: ${batched}`);
    assert.equal(batched.includes("ALPHA_LIMIT"), false, "the first read's limit was not honoured inside the script");

    const search = sectionOf(result, "SEARCH");
    assert.ok(search.includes(ALPHA), `the structural search lost the match: ${search}`);

    const edited = sectionOf(result, "EDITED");
    assert.ok(edited.includes(ALPHA), `the multi-file edit did not report the first file: ${edited}`);
    assert.ok(edited.includes(BETA), `the multi-file edit did not report the second file: ${edited}`);

    // The arm is off in this run, so the document read carries no block, script or not.
    assert.equal(sectionOf(result, "DOC").includes(AUGMENTATION_ANNOTATION_OPEN), false);

    const failed = sectionOf(result, "FAILED");
    assert.match(failed, /rejected/u, `a failing call did not settle as a rejection: ${failed}`);
  });

  test("the annotation reaches a direct call and not a call made from a script", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    // Same config, same fixture, one route each: whatever differs is the route.
    const direct = await runCase({ label: "direct", config: AUGMENTED, plan: DIRECT });
    assertStarted(direct);
    assert.ok(
      text(resultOf(direct, "probe-direct")).includes(AUGMENTATION_ANNOTATION_OPEN),
      "the arm is silent for a direct read of this fixture, so the comparison says nothing",
    );

    const scripted = await runCase({ label: "script", config: AUGMENTED, plan: VIA_SCRIPT });
    assertStarted(scripted);
    const result = text(resultOf(scripted, "probe-script"));
    assert.match(result, /^Script completed/u, `the script did not complete: ${result}`);
    const doc = sectionOf(result, "DOC");
    assert.ok(doc.includes("line-30"), `the scripted read did not return the whole document: ${doc}`);
    // The block's lookup needs the call's working directory and the scripting context carries none,
    // so the arm contributes nothing there. Pinned as the observed behaviour: a fallback nobody
    // measured would be worse than a stated gap (own task), and a silent change shows up here.
    assert.equal(doc.includes(AUGMENTATION_ANNOTATION_OPEN), false, "the block reached a scripted call");
  });

  test("script introspection sees the owned bash purpose clause and tools.bash keeps host bytes and workdir", async (t) => {
    // The introspection globals (`api`/`describeTool`) are pinned-host APIs: `findPi` falls back
    // to whatever `pi` is on PATH, so this case selects the repo's pinned bundle explicitly and
    // skips, as a stated proof gap, when that bundle cannot run.
    const pinnedBundle = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));
    const pinned = existsSync(pinnedBundle) ? await findPi(pinnedBundle) : undefined;
    if (pinned === undefined) {
      t.skip("the pinned Pi bundle cannot run: script-introspection case skipped");
      return;
    }

    // Arm off and owned bash: the only place the boundary can come from is the owned definition
    // itself, which is also what the codemode catalog and `api()`/`describeTool()` answer from.
    const run = await runCase({
      label: "bash-introspection",
      config: REPLACEMENTS_WITH_BASH,
      plan: VIA_BASH_SCRIPT,
      tools: "read,grep,edit,bash,codemode",
      binary: pinned,
    });
    assertStarted(run);
    const result = text(resultOf(run, "probe-script"));
    assert.match(result, /^Script completed/u, `the script did not complete: ${result}`);

    for (const marker of ["APIBASH", "DESCBASH"]) {
      const section = sectionOf(result, marker);
      assert.ok(section.includes(BASH_PURPOSE_CLAUSE), `${marker} does not carry the owned purpose clause: ${section}`);
      assert.equal(section.includes(BASH_DESCRIPTION_LINE), false, `${marker} carries the seam's sentence with the arm off: ${section}`);
    }
    assert.ok(sectionOf(result, "TYPEOF").startsWith("function"), "tools.bash is the callable script tool");
    assert.ok(sectionOf(result, "BYTESOK").startsWith("true"), `tools.bash did not return the host bytes from workdir cap: ${result}`);
  });

  // T3 baseline (Code Mode scope only): what a script can actually see of each declaration.
  // `api(name)` returns the inline TypeScript declaration string — for `search` its Promise
  // type renders the declared output schema as TS, not as a JSON schema object — and
  // `ALL_TOOLS` entries carry only name+description in this loadout. Assertions pin that
  // content shape only; no sizes, hashes or token counts (volatile, and not a wire claim).
  test("codemode discovery exposes search/read/edit declarations as script-visible text", async (t) => {
    const pinnedBundle = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));
    const pinned = existsSync(pinnedBundle) ? await findPi(pinnedBundle) : undefined;
    if (pinned === undefined) {
      t.skip("the pinned Pi bundle cannot run: codemode discovery case skipped");
      return;
    }
    const script = `
const s = await api("search");
text("APISEARCH>>>" + typeof s + ">>>" + String(s).includes("tools.search(args:") + ">>>" + String(s).includes('outcome: "found"'));
const r = await api("read");
text("APIREAD>>>" + typeof r + ">>>" + String(r).includes("tools.read(args:"));
const e2 = await api("edit");
text("APIEDIT>>>" + typeof e2 + ">>>" + String(e2).includes("tools.edit(args:"));
const entry = ALL_TOOLS.find((tool) => tool && tool.name === "search");
text("ALLSEARCH>>>" + (entry ? Object.keys(entry).sort().join(",") : "missing"));
const entryRead = ALL_TOOLS.find((tool) => tool && tool.name === "read");
text("ALLREAD>>>" + (entryRead ? Object.keys(entryRead).sort().join(",") : "missing"));
const entryEdit = ALL_TOOLS.find((tool) => tool && tool.name === "edit");
text("ALLEDIT>>>" + (entryEdit ? Object.keys(entryEdit).sort().join(",") : "missing"));
// Negative control for the exact key-list assertions below: a synthetic third key must NOT
// satisfy them (the earlier startsWith form would have accepted it).
const synthetic = { name: "x", description: "y", outputSchema: {} };
text("ALLSYNTH>>>" + Object.keys(synthetic).sort().join(","));
for (const name of ["search", "read", "edit"]) {
  const d = await describeTool(name);
  text("DESC" + name.toUpperCase() + ">>>" + typeof d + ">>>" + String(d).includes("codemode tool declaration:") + ">>>" + String(d).includes(name + "(args:"));
}
`;
    const run = await runCase({
      label: "codemode-discovery",
      config: REPLACEMENTS_WITH_BASH,
      plan: { steps: [{ calls: [{ tool: "codemode", args: { code: script }, callId: "script" }] }], finalText: "codemode discovery complete" },
      tools: "read,grep,edit,bash,search,codemode",
      binary: pinned,
    });
    assertStarted(run);
    const result = text(resultOf(run, "probe-script"));
    assert.match(result, /^Script completed/u, `the script did not complete: ${result}`);
    assert.ok(sectionOf(result, "APISEARCH").startsWith("string>>>true>>>true"), `search discovery declaration shape: ${sectionOf(result, "APISEARCH")}`);
    assert.ok(sectionOf(result, "APIREAD").startsWith("string>>>true"), `read discovery declaration shape: ${sectionOf(result, "APIREAD")}`);
    assert.ok(sectionOf(result, "APIEDIT").startsWith("string>>>true"), `edit discovery declaration shape: ${sectionOf(result, "APIEDIT")}`);
    // Exact first-logical-line equality: enough script output makes the host split result
    // text into paged blocks, inserting its own marker on a following line — compare only
    // the section's first line, exactly, so a third key (e.g. outputSchema) is rejected.
    const firstLineOf = (marker: string): string => sectionOf(result, marker).split("\n")[0]?.trim() ?? "";
    assert.equal(firstLineOf("ALLSEARCH"), "description,name", "ALL_TOOLS entries carry only name and description to scripts");
    assert.equal(firstLineOf("ALLREAD"), "description,name", "ALL_TOOLS read entry likewise");
    assert.equal(firstLineOf("ALLEDIT"), "description,name", "ALL_TOOLS edit entry likewise");
    assert.equal(firstLineOf("ALLSYNTH"), "description,name,outputSchema", "negative control: the synthetic third key is present in its section");
    assert.notEqual(firstLineOf("ALLSYNTH"), "description,name", "negative control: exact equality rejects the third key (startsWith would have accepted it)");
    for (const marker of ["DESCSEARCH", "DESCREAD", "DESCEDIT"]) {
      const name = marker.slice(4).toLowerCase();
      assert.ok(
        sectionOf(result, marker).startsWith("string>>>true>>>true"),
        `describeTool(${name}) returns the fenced codemode declaration naming ${name}(args: ${sectionOf(result, marker)}`,
      );
    }
  });
});
