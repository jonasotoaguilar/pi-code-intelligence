import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { resultOf, runHost, type HostRun } from "./host-driver.ts";
import type { CompatProbePlan } from "./probe-extension.ts";
import { findPi, makeScratch, type Scratch } from "./support.ts";

/**
 * T11 (evidence-driven-tooling S1, S8, S11-S12) on the real host, through the scripted
 * transport the compat probe already uses: one controlled alternative workflow across
 * exploration, implementation and verification. No benchmark, no model API call and no
 * measured token/time saving is claimed — the turn count below is the number of provider
 * requests in this plan, whose steps this test controls, and nothing about agent discovery.
 *
 * Exploration: a `search` path/glob lists the candidate files, then one batched `read`
 * returns only the bounded line ranges the task needs — the unrelated sibling file the glob
 * also listed, and the unrelated preamble/tail lines of the two files read, never reach the
 * result. That exclusion is the control: the glob demonstrably saw the unrelated file.
 *
 * Implementation, TDD-shaped (S8): one codemode round writes both test files and runs the
 * focused checks after the writes settle. A second round, after the observed RED, applies
 * both edits and reruns the same checks for GREEN. The RED result stays visible to the model;
 * the fixture adds no model response boundary between a mutation batch and its known check.
 *
 * Verification of preserved state: after the run, the two implementation files hold exactly
 * the expected bytes, while the unrelated file and both test files are byte-identical to
 * what they were before the implementation round — the edits touched nothing else.
 *
 * Route note: exploration uses direct native calls (the shipped `search`, and the batched
 * form of the shipped `read`); the grouped mutations and the focused test runs use codemode,
 * whose script surface is what codemode-parity.test.ts already pins for read/edit/bash.
 * The script reports the callable types it found, so a route this host cannot take fails
 * here instead of being assumed.
 */

const ALPHA = "src/alpha.mjs";
const BETA = "src/beta.mjs";
const UNRELATED = "src/unrelated.mjs";

const ALPHA_SOURCE = [
  "// UNRELATED_ALPHA_PREAMBLE",
  "export function alpha(value) {",
  "  return value + 1;",
  "}",
  "// UNRELATED_ALPHA_TAIL",
  "",
].join("\n");

const BETA_SOURCE = [
  "// UNRELATED_BETA_PREAMBLE",
  'import { alpha } from "./alpha.mjs";',
  "export function beta(value) {",
  "  return alpha(value) * 2;",
  "}",
  "// UNRELATED_BETA_TAIL",
  "",
].join("\n");

const UNRELATED_SOURCE = 'export const UNRELATED_EXCLUDED = "UNRELATED_MARKER";\n';

const ALPHA_FINAL = ALPHA_SOURCE.replace("return value + 1;", "return value + 9;");
const BETA_FINAL = BETA_SOURCE.replace("return alpha(value) * 2;", "return alpha(value) * 3;");

const ALPHA_TEST_SOURCE = [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'import { alpha } from "../src/alpha.mjs";',
  "",
  'test("alpha adds nine", () => {',
  "  assert.equal(alpha(1), 10);",
  "});",
  "",
].join("\n");

const BETA_TEST_SOURCE = [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'import { beta } from "../src/beta.mjs";',
  "",
  'test("beta triples alpha", () => {',
  "  assert.equal(beta(3), 36);",
  "});",
  "",
].join("\n");

// `env -u NODE_TEST_CONTEXT`: this run is spawned from inside the outer `node --test`,
// and an inherited test-context marker makes the inner runner skip its files recursively.
const TEST_COMMAND = "env -u NODE_TEST_CONTEXT -u NODE_TEST_ONLY node --test tests/alpha.test.mjs tests/beta.test.mjs";

/** One codemode round: both test files written together, then their callable types reported. */
const WRITE_TESTS_SCRIPT = `
const written = await Promise.allSettled([
  tools.write({ path: "tests/alpha.test.mjs", content: ${JSON.stringify(ALPHA_TEST_SOURCE)} }),
  tools.write({ path: "tests/beta.test.mjs", content: ${JSON.stringify(BETA_TEST_SOURCE)} }),
]);
text("WRITTEN>>>" + written.map((entry) => entry.status).join(","));
text("TYPES>>>" + [typeof tools.write, typeof tools.read, typeof tools.edit, typeof tools.bash].join(","));
`;

/** Focused run inside the script; a non-zero exit settles either way and is reported, not thrown. */
function runTestsScript(marker: string): string {
  return `
const settled = await Promise.allSettled([tools.bash({ command: ${JSON.stringify(TEST_COMMAND)} })]);
const entry = settled[0];
const value = entry.status === "fulfilled" ? entry.value : { rejected: String(entry.reason) };
text("${marker}>>>" + JSON.stringify(value));
`;
}

/** One codemode round: both implementation edits, on distinct files, in a single script. */
const IMPLEMENT_SCRIPT = `
const edited = await Promise.allSettled([
  tools.edit({ path: "${ALPHA}", edits: [{ oldText: "return value + 1;", newText: "return value + 9;" }] }),
  tools.edit({ path: "${BETA}", edits: [{ oldText: "return alpha(value) * 2;", newText: "return alpha(value) * 3;" }] }),
]);
text("EDITED>>>" + JSON.stringify(edited.map((entry) => entry.status === "fulfilled" ? entry.value : { rejected: String(entry.reason) })));
`;

/**
 * Exploration (direct), tests written (one codemode round), observed RED, implementation
 * (one codemode round), observed GREEN. Four scripted steps plus the final stop: five
 * provider requests, two of them codemode calls.
 */
const PLAN: CompatProbePlan = {
  steps: [
    { calls: [{ tool: "search", args: { query: "src/**/*.mjs" }, callId: "glob" }] },
    {
      // One file per read call (S13): the two bounded ranges are parallel calls in one step.
      calls: [
        {
          tool: "read",
          args: { path: ALPHA, reads: [{ offset: 2, limit: 3 }] },
          callId: "bounded-read-alpha",
        },
        {
          tool: "read",
          args: { path: BETA, reads: [{ offset: 2, limit: 4 }] },
          callId: "bounded-read-beta",
        },
      ],
    },
    { calls: [{ tool: "codemode", args: { code: WRITE_TESTS_SCRIPT + runTestsScript("RED") }, callId: "write-tests" }] },
    { calls: [{ tool: "codemode", args: { code: IMPLEMENT_SCRIPT + runTestsScript("GREEN") }, callId: "implement" }] },
  ],
  finalText: "workflow complete",
};

/** No Gentle Shell marker, quiet tools explicitly disabled: the gate's settled environment. */
const SETTLED_ENV: Record<string, string | undefined> = {
  PI_PROGRAM_STATUS_APP: undefined,
  GENTLE_PI_QUIET_TOOLS: "0",
};

let binary: string | undefined;
let binarySkip: string | undefined;
const cases: Scratch[] = [];

before(async () => {
  binary = await findPi();
  if (binary === undefined) {
    binarySkip = "the installed `pi` binary cannot run (pi --version failed); workflow-tools cases skipped";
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

function sectionOf(result: string, marker: string): string {
  const start = result.indexOf(`${marker}>>>`);
  if (start === -1) return "";
  const body = result.slice(start + marker.length + 3);
  const next = /\n[A-Z]+>>>/u.exec(body);
  return next === null ? body : body.slice(0, next.index);
}

interface BashRunValue {
  readonly exit_code?: number;
  readonly output?: string;
  readonly rejected?: string;
}

/** The marker's own line; codemode annotates following `text()` lines with `==> text n/m <==` footers. */
function firstLine(section: string): string {
  return section.trim().split("\n")[0] ?? "";
}

function bashValue(section: string, stage: string): BashRunValue {
  assert.ok(section.length > 0, `${stage} run reported nothing: ${section}`);
  return JSON.parse(firstLine(section)) as BashRunValue;
}

describe("one alternative workflow across exploration, implementation and verification", () => {
  test("search glob, bounded parallel reads, grouped RED tests, grouped edits, focused GREEN", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const root = makeScratch("pi-workflow-tools-");
    cases.push(root);
    const agentDir = root.path("agent");
    const workDir = root.path("work");
    const scratchDir = root.path("run");
    for (const dir of [agentDir, workDir, scratchDir]) mkdirSync(dir, { recursive: true });
    mkdirSync(join(workDir, "src"), { recursive: true });
    mkdirSync(join(workDir, "tests"), { recursive: true });
    writeFileSync(join(workDir, ALPHA), ALPHA_SOURCE, "utf8");
    writeFileSync(join(workDir, BETA), BETA_SOURCE, "utf8");
    writeFileSync(join(workDir, UNRELATED), UNRELATED_SOURCE, "utf8");

    const run: HostRun = await runHost({
      binary: pi,
      agentDir,
      workDir,
      scratchDir,
      wiring: true,
      plan: PLAN,
      // Codemode is not in this host's default active set (codemode-parity passes it
      // explicitly too); search is listed beside the builtins the scripts call.
      tools: "read,edit,write,bash,search,codemode",
      env: SETTLED_ENV,
    });
    assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);

    // The plan's own boundary: four steps plus the final stop, two codemode calls in total.
    // These counts describe this scripted plan only; they are not a measurement of an agent.
    const requests = run.records.filter((record) => record.event === "provider_request");
    assert.equal(requests.length, PLAN.steps.length + 1, "one provider request per scripted step, plus the final stop");
    const codemodeResults = run.records.filter(
      (record) => record.event === "tool_result" && record.toolName === "codemode",
    );
    assert.equal(codemodeResults.length, 2, "one codemode call for test writes and RED, one for edits and GREEN");

    // Exploration: the glob lists every candidate, including the unrelated file (the control
    // that makes the bounded read's exclusion observable rather than vacuous).
    const glob = resultOf(run, "probe-glob");
    const globText = text(glob);
    assert.equal(glob?.isError, false, `search glob probe failed: ${globText}`);
    assert.match(globText, /^\[search: mode=path\b/m, `the glob did not route to path search: ${globText}`);
    for (const path of [ALPHA, BETA, UNRELATED]) {
      assert.ok(globText.includes(path), `the glob did not list ${path}: ${globText}`);
    }

    // Exploration: parallel bounded reads return exactly the bounded ranges of the two needed
    // files — no unrelated lines from those files, and nothing from the unrelated file.
    const boundedAlpha = resultOf(run, "probe-bounded-read-alpha");
    const boundedBeta = resultOf(run, "probe-bounded-read-beta");
    assert.equal(boundedAlpha?.isError, false);
    assert.equal(boundedBeta?.isError, false);
    const boundedText = `${text(boundedAlpha)}\n${text(boundedBeta)}`;
    for (const needed of [
      "export function alpha(value) {",
      "return value + 1;",
      'import { alpha } from "./alpha.mjs";',
      "export function beta(value) {",
      "return alpha(value) * 2;",
    ]) {
      assert.ok(boundedText.includes(needed), `the bounded read missed a needed line (${needed}): ${boundedText}`);
    }
    for (const excluded of ["UNRELATED_ALPHA_PREAMBLE", "UNRELATED_ALPHA_TAIL", "UNRELATED_BETA_PREAMBLE", "UNRELATED_BETA_TAIL", "UNRELATED_MARKER"]) {
      assert.equal(boundedText.includes(excluded), false, `the bounded read leaked ${excluded}: ${boundedText}`);
    }

    // The grouped test writes really took the codemode route in this host.
    const writtenResult = text(resultOf(run, "probe-write-tests"));
    assert.match(writtenResult, /^Script completed/u, `the write script did not complete: ${writtenResult}`);
    assert.equal(firstLine(sectionOf(writtenResult, "WRITTEN")), "fulfilled,fulfilled", "both test writes settle in the one round");
    assert.equal(
      firstLine(sectionOf(writtenResult, "TYPES")),
      "function,function,function,function",
      `a tool the script needs is not callable in codemode here: ${writtenResult}`,
    );

    // RED: before any implementation edit, the focused run fails both tests and exits != 0.
    const red = bashValue(sectionOf(writtenResult, "RED"), "RED");
    assert.equal(red.rejected, undefined, `the RED run was rejected instead of reporting an exit status: ${writtenResult}`);
    assert.equal(red.exit_code, 1, `the pre-implementation run did not report the expected test failure: ${writtenResult}`);
    assert.match(red.output ?? "", /# fail 2/u, `the RED run did not fail both tests: ${red.output ?? ""}`);
    assert.match(red.output ?? "", /# pass 0/u, `the RED run passed a test it should not have: ${red.output ?? ""}`);

    // Implementation: both edits settle in the one codemode round that follows the RED.
    const editedResult = text(resultOf(run, "probe-implement"));
    assert.match(editedResult, /^Script completed/u, `the implementation script did not complete: ${editedResult}`);
    const edited = sectionOf(editedResult, "EDITED");
    assert.ok(edited.includes(ALPHA), `the grouped edit did not report ${ALPHA}: ${edited}`);
    assert.ok(edited.includes(BETA), `the grouped edit did not report ${BETA}: ${edited}`);

    // GREEN: the same focused run now passes both tests and exits 0.
    const green = bashValue(sectionOf(editedResult, "GREEN"), "GREEN");
    assert.equal(green.rejected, undefined, `the GREEN run was rejected instead of reporting an exit status: ${editedResult}`);
    assert.equal(green.exit_code, 0, `the post-implementation run did not pass: ${editedResult}`);
    assert.match(green.output ?? "", /# pass 2/u, `the GREEN run did not pass both tests: ${green.output ?? ""}`);
    assert.match(green.output ?? "", /# fail 0/u, `the GREEN run still failed a test: ${green.output ?? ""}`);

    // Preserved state, byte for byte: the implementation files hold exactly the expected
    // result, and nothing the grouped edits had no business touching moved at all.
    assert.equal(readFileSync(join(workDir, ALPHA), "utf8"), ALPHA_FINAL);
    assert.equal(readFileSync(join(workDir, BETA), "utf8"), BETA_FINAL);
    assert.equal(readFileSync(join(workDir, UNRELATED), "utf8"), UNRELATED_SOURCE, "the unrelated file changed");
    assert.equal(readFileSync(join(workDir, "tests/alpha.test.mjs"), "utf8"), ALPHA_TEST_SOURCE, "the alpha test changed after RED");
    assert.equal(readFileSync(join(workDir, "tests/beta.test.mjs"), "utf8"), BETA_TEST_SOURCE, "the beta test changed after RED");
  });
});
