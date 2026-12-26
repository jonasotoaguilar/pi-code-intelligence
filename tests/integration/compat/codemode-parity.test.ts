import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { BASH_DESCRIPTION_LINE } from "../../../contracts/tools.ts";
import { AUGMENTATION_ANNOTATION_OPEN } from "../../../lib/intelligence/augmentation/index.ts";
import { BASH_PURPOSE_CLAUSE } from "../../../lib/pi/tools/bash.ts";
import { inventory, resultOf, runHost, type HostRun } from "./host-driver.ts";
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

/**
 * G1 (context-engine roadmap T4, S2-S3): live-host `search` parity on the pinned 1.10.0 bundle.
 *
 * Pins CURRENT declaration behaviour (T4 runs before any outputSchema/schema change): in Code Mode a
 * script receives the typed object ONLY from structural routes; native and option-backed text/path
 * routes arrive as strings despite the declared ExploreResult type, a structural denial fulfills
 * with its object, and unstructured failures reject. A structural fallback on the live host cannot
 * be forced honestly from this fixture (the index builds in-session), so its known pre-fallback
 * typed/text divergence (T2 audit) stays documented in the roadmap ledger, not asserted here.
 */
const SEARCH_SCRIPT = `
const settled = await Promise.allSettled([
  tools.search({ query: "who calls alphaSymbol?" }),
  tools.search({ query: "who calls alphaSymbol?", scope: "../outside" }),
  tools.search({ query: "\\"alphaSymbol\\"" }),
  tools.search({ query: "src/**/*.ts" }),
  tools.search({ query: "alphaSymbol", regex: true }),
  tools.search({ query: "src/**/*.ts", output_mode: "count" }),
  tools.search({ query: "alphaSymbol", regex: true, context: 1, output_mode: "count" }),
  tools.search({ query: "[", regex: true }),
]);
settled.forEach((entry, index) => {
  if (entry.status === "fulfilled") {
    const v = entry.value;
    const isObj = typeof v === "object" && v !== null;
    text("CASE" + index + ">>>fulfilled>>>" + typeof v + ">>>" + (isObj ? String(v.outcome) : "-") + ">>>" + (isObj ? String("query" in v) + "," + String(Array.isArray(v.groups)) + "," + String(typeof v.coverage === "object" && v.coverage !== null) + "," + String("text" in v) : String(v).includes("alphaSymbol")));
  } else {
    text("CASE" + index + ">>>rejected>>>" + String(entry.reason).slice(0, 80));
  }
});
`;

const SEARCH_DIRECT: CompatProbePlan = {
  steps: [
    { calls: [{ tool: "search", args: { query: "who calls alphaSymbol?" }, callId: "structural" }] },
    { calls: [{ tool: "search", args: { query: '"alphaSymbol"' }, callId: "native-text" }] },
    { calls: [{ tool: "search", args: { query: "who calls alphaSymbol?", scope: "../outside" }, callId: "denied" }] },
    {
      calls: [
        {
          tool: "search",
          args: { query: "alphaSymbol", regex: true, context: 1, output_mode: "count" },
          callId: "validation",
        },
      ],
    },
  ],
  finalText: "codemode search direct complete",
};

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

  test("codemode search receives the current per-route types under Promise.allSettled (G1/T4)", async (t) => {
    const pinnedBundle = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));
    const pinned = existsSync(pinnedBundle) ? await findPi(pinnedBundle) : undefined;
    if (pinned === undefined) {
      t.skip("the pinned Pi bundle cannot run: codemode search case skipped");
      return;
    }
    const run = await runCase({
      label: "codemode-search",
      config: REPLACEMENTS,
      plan: { steps: [{ calls: [{ tool: "codemode", args: { code: SEARCH_SCRIPT }, callId: "script" }] }], finalText: "codemode search complete" },
      tools: "read,grep,edit,search,codemode",
      binary: pinned,
    });
    assertStarted(run);
    const result = text(resultOf(run, "probe-script"));
    assert.match(result, /^Script completed/u, `the script did not complete: ${result}`);
    const caseLine = (index: number): string => sectionOf(result, `CASE${index}`).split("\n")[0]?.trim() ?? "";
    // Structural success: fulfilled object with outcome/query/groups/coverage.
    assert.equal(caseLine(0), "fulfilled>>>object>>>found>>>true,true,true,false", `structural case: ${caseLine(0)}`);
    // Structural denial: FULFILLS with the denied object; no rendered `text` field leaks into it.
    assert.equal(caseLine(1), "fulfilled>>>object>>>denied>>>true,true,true,false", `denied case: ${caseLine(1)}`);
    // Native text and path: strings (the current declaration overpromises an object here).
    assert.ok(caseLine(2).startsWith("fulfilled>>>string>>>->>>true"), `native text case: ${caseLine(2)}`);
    assert.ok(caseLine(3).startsWith("fulfilled>>>string>>>"), `native path case: ${caseLine(3)}`);
    // Option-backed text (regex:true) and path (count): strings.
    assert.ok(caseLine(4).startsWith("fulfilled>>>string>>>->>>true"), `regex text case: ${caseLine(4)}`);
    assert.ok(caseLine(5).startsWith("fulfilled>>>string>>>"), `count path case: ${caseLine(5)}`);
    // Unstructured validation and provider failures REJECT under allSettled, never fulfill.
    assert.ok(caseLine(6).startsWith("rejected>>>"), `validation case: ${caseLine(6)}`);
    assert.ok(caseLine(7).startsWith("rejected>>>"), `provider case: ${caseLine(7)}`);
  });

  test("gate-on codemode search receives the canonical object for text/glob/directory/symbol/multi (T6b)", async (t) => {
    const pinnedBundle = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));
    const pinned = existsSync(pinnedBundle) ? await findPi(pinnedBundle) : undefined;
    if (pinned === undefined) {
      t.skip("the pinned Pi bundle cannot run: gate-on codemode search case skipped");
      return;
    }
    const OPS_SCRIPT = `
const fmt = (entry) => entry.status !== "fulfilled"
  ? "rejected>>>" + String(entry.reason?.message ?? entry.reason).slice(0, 80)
  : "fulfilled>>>" + typeof entry.value + ">>>" + (entry.value?.schemaVersion ?? "-") + ">>>" + (entry.value?.outcome ?? "-")
    + ">>>" + (entry.value?.queries?.length ?? "-") + ">>>" + (entry.value?.blocks?.length ?? "-")
    + ">>>" + (entry.value?.blocks?.[0]?.range ? "range" : "norange") + ">>>" + (entry.value?.blocks?.[0]?.path ?? "-")
    + ">>>Q:" + (entry.value?.queries ?? []).map((q) => q.queryId + ":" + q.outcome + ":" + q.found + "/" + q.delivered).join(",");
const settled = await Promise.allSettled([
  tools.search({ queries: [{ type: "text", pattern: "alphaSymbol" }] }),
  tools.search({ queries: [{ type: "glob", pattern: "src/*.ts" }] }),
  tools.search({ queries: [{ type: "directory", path: "src" }] }),
  tools.search({ queries: [{ type: "symbol", name: "alphaSymbol" }] }),
  tools.search({ queries: [{ type: "text", pattern: "alphaSymbol" }, { type: "glob", pattern: "src/*.ts" }] }),
  tools.search({ queries: [{ type: "text" }] }),
  tools.search({ queries: [{ type: "text", pattern: "(unclosed", regex: true }] }),
]);
text("OPCASES>>>\\n" + settled.map(fmt).join("\\n"));
const glob = settled[1]?.status === "fulfilled" ? settled[1].value : undefined;
text("OPPATHS>>>" + JSON.stringify(glob?.blocks?.map((b) => b.path) ?? []));
`;
    const run = await runCase({
      label: "codemode-search-ops",
      config: { ...REPLACEMENTS, features: { searchOperations: true } },
      plan: { steps: [{ calls: [{ tool: "codemode", args: { code: OPS_SCRIPT }, callId: "script" }] }], finalText: "codemode search ops complete" },
      tools: "read,grep,edit,search,codemode",
      binary: pinned,
    });
    assertStarted(run);
    const result = text(resultOf(run, "probe-script"));
    assert.match(result, /^Script completed/u, `the script did not complete: ${result}`);
    const lines = result.split("\n").filter((line) => line.startsWith("fulfilled>>>") || line.startsWith("rejected>>>"));
    assert.equal(lines.length, 7, `expected 7 settled lines:\n${result}`);
    // text/glob/directory/symbol single: fulfilled canonical objects, never strings.
    for (const i of [0, 1, 2, 3]) assert.ok(lines[i]?.startsWith("fulfilled>>>object>>>search-operations.v1>>>"), `case ${i}: ${lines[i]}`);
    assert.ok(lines[0]?.includes(">>>range>>>"), `text block carries its range: ${lines[0]}`);
    assert.ok(lines[1]?.includes(">>>norange>>>"), `glob block has no fabricated range: ${lines[1]}`);
    assert.ok(lines[2]?.includes(">>>norange>>>"), `directory block has no fabricated range: ${lines[2]}`);
    // multi: two attributed queries in one fulfilled object.
    assert.ok(lines[4]?.startsWith("fulfilled>>>object>>>search-operations.v1>>>"), `multi case: ${lines[4]}`);
    assert.ok(lines[4]?.includes(">>>2>>>"), `multi carries 2 queries: ${lines[4]}`);
    assert.match(lines[4] ?? "", /Q1:(found|partial|empty):\d+\/\d+,Q2:(found|partial|empty):\d+\/\d+/);
    // Pre-routing validation still REJECTS (no structuredContent); a lane error under the
    // gate FULFILLS with its error object — the pinned T6b decision, distinct from both.
    assert.ok(lines[5]?.startsWith("rejected>>>"), `validation case: ${lines[5]}`);
    assert.ok(lines[6]?.startsWith("fulfilled>>>object>>>search-operations.v1>>>error>>>"), `lane-error case: ${lines[6]}`);
    // The script itself processed evidence fields out of the received object.
    assert.match(result, /OPPATHS>>>.*src\/alpha\.ts/, result);
  });

  // T6c pinned-host probe (1.10.0, mock transport, no network/model): with
  // `features.structuredToolOutputs` on, a Code Mode script receives the canonical
  // read/edit objects (never the rendered string) for plain, ranged, delegated and owned
  // calls, an unstructured failure still rejects, and a direct call keeps its text/details
  // beside the same structured object.
  test("gate-on codemode read/edit receive canonical structured objects; direct calls unaffected (T6c)", async (t) => {
    const pinnedBundle = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));
    const pinned = existsSync(pinnedBundle) ? await findPi(pinnedBundle) : undefined;
    if (pinned === undefined) {
      t.skip("the pinned Pi bundle cannot run: gate-on structured outputs case skipped");
      return;
    }
    const script = `
const fmtValue = (value) => "fulfilled>>>" + typeof value + ">>>" + (value?.schemaVersion ?? "-")
  + ">>>" + (value?.operations?.map((o) => o.kind + ":" + o.status + ":" + String(o.startLine ?? "-") + "-" + String(o.endLine ?? "-")).join(",") ?? "-")
  + ">>>" + (value?.source ?? "-") + ">>>" + String(value?.changed ?? "-")
  + ">>>" + (value?.edits?.map((e) => e.kind + ":" + String(e.occurrences ?? "-")).join(",") ?? "-");
const fmt = (entry) => entry.status !== "fulfilled"
  ? "rejected>>>" + String(entry.reason?.message ?? entry.reason).slice(0, 80)
  : fmtValue(entry.value);
// Reads first (parallel, as the shipped parity script does), then edits: a read racing
// an edit of the same file in one allSettled batch can stream an empty ranged payload
// on the pinned host, which is a fixture race, not a structured-output property.
const readValues = await Promise.all([
  tools.read({ path: "${ALPHA}", reads: [{ offset: 1, limit: 2 }] }),
  tools.read({ path: "${BETA}" }),
]);
const editSettled = await Promise.allSettled([
  tools.edit({ path: "${ALPHA}", edits: [{ oldText: "return value + 1;", newText: "return value + 2;" }] }),
  tools.edit({ path: "${BETA}", edits: [{ oldText: "input", newText: "value", replace_all: true }] }),
]);
const missingSettled = await Promise.allSettled([tools.read({ path: "${MISSING}" })]);
const lines = [...readValues.map(fmtValue), ...editSettled.map(fmt), ...missingSettled.map(fmt)];
text("STCASES>>>\\n" + lines.join("\\n"));
text("STTEXT>>>" + String(readValues[0]?.operations?.[0]?.text ?? "-"));
`;
    const run = await runCase({
      label: "codemode-structured",
      config: { ...REPLACEMENTS, features: { structuredToolOutputs: true } },
      plan: {
        steps: [
          { calls: [{ tool: "codemode", args: { code: script }, callId: "script" }] },
          { calls: [{ tool: "read", args: { path: ALPHA }, callId: "direct-read" }] },
        ],
        finalText: "codemode structured complete",
      },
      tools: "read,grep,edit,codemode",
      binary: pinned,
    });
    assertStarted(run);
    const result = text(resultOf(run, "probe-script"));
    assert.match(result, /^Script completed/u, `the script did not complete: ${result}`);
    const lines = result.split("\n").filter((line) => line.startsWith("fulfilled>>>") || line.startsWith("rejected>>>"));
    assert.equal(lines.length, 5, `expected 5 settled lines:\n${result}`);
    assert.ok(lines[0]?.startsWith("fulfilled>>>object>>>read-structured.v1>>>range:read:1-2>>>"), `ranged read case: ${lines[0]}`);
    assert.ok(lines[1]?.startsWith("fulfilled>>>object>>>read-structured.v1>>>file:read:1-"), `whole-file read case: ${lines[1]}`);
    assert.ok(lines[2]?.startsWith("fulfilled>>>object>>>edit-structured.v1>>>->>>delegated>>>true>>>text:-"), `delegated edit case: ${lines[2]}`);
    assert.ok(lines[3]?.startsWith("fulfilled>>>object>>>edit-structured.v1>>>->>>owned>>>true>>>text:2"), `owned edit case: ${lines[3]}`);
    assert.ok(lines[4]?.startsWith("rejected>>>"), `missing read still rejects: ${lines[4]}`);
    assert.match(sectionOf(result, "STTEXT"), /alphaSymbol/, "script received the exact ranged operation text");
    const direct = resultOf(run, "probe-direct-read");
    assert.equal(direct?.isError, false, `direct read errored: ${text(direct)}`);
    assert.match(text(direct), /alphaSymbol/, "direct model text is kept beside the structured object");
    for (const key of ["schemaVersion", "path", "operations"]) {
      assert.ok(direct?.structuredKeys?.includes(key), `direct structuredContent lacks ${key}: ${JSON.stringify(direct?.structuredKeys)}`);
    }
  });

  // T7 catalog consolidation on the pinned host: hideTools registers same-name
  // `exposure: "hidden"` definitions for grep/find/ls under the ADR-0012 gate. The pinned
  // 1.10.0 host excludes hidden tools from the active set (no direct declarations) and from
  // the Code Mode callable catalog (`ctx.tools`), so every script-visible surface must omit
  // them while bash keeps executing the host's own bytes.
  test("hideTools removes grep/find/ls from codemode callable and discovery catalogs; gate-off keeps them native (T7)", async (t) => {
    const pinnedBundle = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));
    const pinned = existsSync(pinnedBundle) ? await findPi(pinnedBundle) : undefined;
    if (pinned === undefined) {
      t.skip("the pinned Pi bundle cannot run: hideTools codemode case skipped");
      return;
    }
    const script = `
const typeofTool = (name) => { try { return typeof tools[name]; } catch { return "throws"; } };
text("TYPES>>>" + typeofTool("grep") + "," + typeofTool("find") + "," + typeofTool("ls") + "," + typeofTool("bash"));
const allNames = ALL_TOOLS.map((tool) => tool && tool.name);
text("ALL>>>" + ["grep", "find", "ls"].map((n) => allNames.includes(n)).join(",") + ">>>" + allNames.includes("bash"));
for (const name of ["grep", "find", "ls"]) {
  try { const v = await api(name); text("API" + name.toUpperCase() + ">>>" + typeof v + ">>>" + String(v).slice(0, 60)); }
  catch (e) { text("API" + name.toUpperCase() + ">>>threw>>>" + String(e).slice(0, 60)); }
  try { const v = await describeTool(name); text("DESC" + name.toUpperCase() + ">>>" + typeof v + ">>>" + String(v).slice(0, 60)); }
  catch (e) { text("DESC" + name.toUpperCase() + ">>>threw>>>" + String(e).slice(0, 60)); }
  try { const v = await searchTools(name); text("SEARCH" + name.toUpperCase() + ">>>" + JSON.stringify(v).slice(0, 80)); }
  catch (e) { text("SEARCH" + name.toUpperCase() + ">>>threw>>>" + String(e).slice(0, 60)); }
}
const ran = await tools.bash({ command: "printf 'HIDDENBYTES\\n'" });
text("BASH>>>" + JSON.stringify(ran).slice(0, 120));
`;
    const hiddenConfig = {
      integration: { mode: "replacement", replaceTools: ["read", "edit", "bash"], hideTools: ["grep", "find", "ls"] },
    };
    const hidden = await runCase({
      label: "hide-tools",
      config: hiddenConfig,
      plan: { steps: [{ calls: [{ tool: "codemode", args: { code: script }, callId: "script" }] }], finalText: "hideTools complete" },
      tools: "read,grep,edit,bash,find,ls,codemode",
      binary: pinned,
    });
    assertStarted(hidden);
    const result = text(resultOf(hidden, "probe-script"));
    t.diagnostic(`hide-tools codemode result:\n${result}`);
    assert.match(result, /^Script completed/u, `the script did not complete: ${result}`);
    // The pinned sandbox throws on member access for a name outside its catalog:
    // `throws,throws,throws,function` is the strongest form of "not callable".
    assert.ok(sectionOf(result, "TYPES").startsWith("throws,throws,throws,function"), `hidden tools must not be callable: ${sectionOf(result, "TYPES")}`);
    assert.ok(sectionOf(result, "ALL").startsWith("false,false,false>>>true"), `ALL_TOOLS must omit hidden names and keep bash: ${sectionOf(result, "ALL")}`);
    for (const name of ["grep", "find", "ls"]) {
      const upper = name.toUpperCase();
      // Observed pinned-host shapes for a name outside the catalog: api() answers a
      // "no namespace or tool named" search string, describeTool() is undefined,
      // searchTools() is an empty list.
      assert.ok(sectionOf(result, `API${upper}`).includes(`no namespace or tool named "${name}"`), `api(${name}) must omit it: ${sectionOf(result, `API${upper}`)}`);
      assert.ok(sectionOf(result, `DESC${upper}`).startsWith("undefined>>>undefined"), `describeTool(${name}) must be undefined: ${sectionOf(result, `DESC${upper}`)}`);
      assert.ok(sectionOf(result, `SEARCH${upper}`).startsWith("[]"), `searchTools(${name}) must be empty: ${sectionOf(result, `SEARCH${upper}`)}`);
    }
    assert.ok(sectionOf(result, "BASH").includes("HIDDENBYTES"), `bash still executes host bytes: ${sectionOf(result, "BASH")}`);
    const inventoryEntries = inventory(hidden);
    for (const name of ["grep", "find", "ls"]) {
      assert.equal(inventoryEntries.find((e) => e.name === name)?.exposure, "hidden", `${name} registered hidden in the host inventory`);
    }
    // Gate-off native control: same script, no hideTools — the catalog is unchanged.
    const native = await runCase({
      label: "hide-tools-off",
      config: REPLACEMENTS_WITH_BASH,
      plan: { steps: [{ calls: [{ tool: "codemode", args: { code: script }, callId: "script" }] }], finalText: "hideTools off complete" },
      tools: "read,grep,edit,bash,find,ls,codemode",
      binary: pinned,
    });
    assertStarted(native);
    const nativeResult = text(resultOf(native, "probe-script"));
    assert.ok(sectionOf(nativeResult, "TYPES").startsWith("function,function,function"), `gate-off native catalog unchanged: ${sectionOf(nativeResult, "TYPES")}`);
    assert.ok(sectionOf(nativeResult, "ALL").startsWith("true,true,true>>>true"), `gate-off ALL_TOOLS keeps grep/find/ls: ${sectionOf(nativeResult, "ALL")}`);
  });

  test("direct search calls retain text/details and structured presence without schema rejection (G1/T4)", async (t) => {
    const pinnedBundle = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));
    const pinned = existsSync(pinnedBundle) ? await findPi(pinnedBundle) : undefined;
    if (pinned === undefined) {
      t.skip("the pinned Pi bundle cannot run: direct search case skipped");
      return;
    }
    const run = await runCase({
      label: "codemode-search-direct",
      config: REPLACEMENTS,
      plan: SEARCH_DIRECT,
      tools: "read,grep,edit,search,codemode",
      binary: pinned,
    });
    assertStarted(run);
    const structural = resultOf(run, "probe-structural");
    assert.equal(structural?.isError, false, `structural direct call errored: ${text(structural)}`);
    assert.match(text(structural), /alphaSymbol/);
    for (const key of ["coverage", "groups", "outcome", "query"]) {
      assert.ok(structural?.structuredKeys?.includes(key), `structural structuredContent lacks ${key}: ${JSON.stringify(structural?.structuredKeys)}`);
    }
    assert.ok(structural?.detailsKeys?.includes("mode"), `structural details lack mode: ${JSON.stringify(structural?.detailsKeys)}`);

    const nativeText = resultOf(run, "probe-native-text");
    assert.equal(nativeText?.isError, false, `native text direct call errored: ${text(nativeText)}`);
    assert.match(text(nativeText), /alphaSymbol/);
    assert.equal(nativeText?.structuredKeys, undefined, "native text direct call must not fabricate structuredContent");
    assert.ok(nativeText?.detailsKeys?.includes("mode"), `native text details lack mode: ${JSON.stringify(nativeText?.detailsKeys)}`);

    const denied = resultOf(run, "probe-denied");
    assert.equal(denied?.isError, true, "structural denial retains its error flag direct");
    assert.match(text(denied), /denied/i);
    assert.ok(denied?.structuredKeys?.includes("outcome"), `denied structuredContent lacks outcome: ${JSON.stringify(denied?.structuredKeys)}`);

    const validation = resultOf(run, "probe-validation");
    assert.equal(validation?.isError, true, "validation failure retains its error flag direct");
    assert.equal(validation?.structuredKeys, undefined, "validation failure carries no structuredContent");
  });
});
