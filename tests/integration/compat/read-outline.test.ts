import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { owner, resultOf, runHost, type HostRun } from "./host-driver.ts";
import type { CompatProbePlan } from "./probe-extension.ts";
import { findPi, makeScratch, type Scratch } from "./support.ts";

/**
 * T1 on the real pinned host: a direct plain read the host truncates gains the bounded structural
 * continuation, while `reads` range items and a nested codemode read of the same file do not. The faux
 * provider issues the calls; no model or network is involved, and an unavailable host skips as the
 * sibling compat cases do.
 */

const BIG = "src/big.ts";

function bigSource(): string {
  const lines: string[] = Array.from({ length: 2100 }, (_line, index) => `// filler ${String(index + 1)}`);
  lines[2049] = "export const tailArrow = (value: number): number => value + 1;";
  lines[2059] = "export function tailFn(value: number): number {";
  lines[2060] = "  return value;";
  lines[2061] = "}";
  return `${lines.join("\n")}\n`;
}

const NESTED_SCRIPT = [
  'const r = await tools.read({ path: "src/big.ts" });',
  'const s = typeof r === "string" ? r : JSON.stringify(r);',
  'text("NESTED>>>hasOutline=" + String(s.includes("[read outline:")));',
].join("\n");

const PLAN: CompatProbePlan = {
  steps: [
    {
      calls: [
        { tool: "read", args: { path: BIG }, callId: "outline-direct" },
        { tool: "read", args: { path: BIG, reads: [{ outline: true }] }, callId: "outline-explicit" },
        { tool: "read", args: { path: BIG, outline: true, symbol: "tailFn" }, callId: "outline-mixed" },
        {
          tool: "read",
          args: { path: BIG, reads: [{ offset: 1, limit: 2 }, { offset: 3, limit: 2 }] },
          callId: "outline-reads",
        },
        { tool: "codemode", args: { code: NESTED_SCRIPT }, callId: "outline-nested" },
      ],
    },
    // One call per step, like the schema-forms case: a validation refusal is synthesized by
    // the host before dispatch, so it produces no tool events of its own to assert on.
    { calls: [{ tool: "read", args: { reads: [] }, callId: "outline-empty-reads" }] },
    { calls: [{ tool: "read", args: { path: BIG, outline: true, reads: [] }, callId: "outline-empty-mixed" }] },
    {
      calls: [
        {
          tool: "read",
          args: { path: BIG, reads: [{ offset: 1, limit: 1 }, { offset: 2, limit: 1 }] },
          callId: "outline-after",
        },
      ],
    },
  ],
  finalText: "read outline complete",
};

/** A host with no Gentle Shell marker: the gate's settled environment. */
const SETTLED_ENV: Record<string, string | undefined> = {
  PI_PROGRAM_STATUS_APP: undefined,
  GENTLE_PI_QUIET_TOOLS: "0",
};

const REPLACEMENT_READ = { integration: { mode: "replacement", replaceTools: ["read"] } } as const;

let binary: string | undefined;
let binarySkip: string | undefined;
const cases: Scratch[] = [];

before(async () => {
  binary = await findPi();
  if (binary === undefined) {
    binarySkip = "the installed `pi` binary cannot run (pi --version failed); real-host outline cases skipped";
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

async function runCase(): Promise<HostRun> {
  const binaryPath = binary;
  if (binaryPath === undefined) throw new Error("host run requested without a binary");
  const root = makeScratch("pi-read-outline-");
  cases.push(root);
  const agentDir = root.path("agent");
  const workDir = root.path("work");
  const scratchDir = root.path("run");
  for (const dir of [agentDir, workDir, scratchDir]) mkdirSync(dir, { recursive: true });
  mkdirSync(join(workDir, "src"), { recursive: true });
  writeFileSync(join(workDir, BIG), bigSource(), "utf8");
  return await runHost({
    binary: binaryPath,
    agentDir,
    workDir,
    scratchDir,
    plan: PLAN,
    wiring: true,
    config: REPLACEMENT_READ,
    tools: "read,grep,edit,codemode",
    env: SETTLED_ENV,
  });
}

describe("on the real host a truncated direct read gains the outline, reads items and nested reads do not", () => {
  test("direct plain read maps the omitted tail; reads items and codemode-nested reads stay native", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;

    const run = await runCase();
    assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
    assert.ok(owner(run, "read")?.path, "the replacement read did not own the name on the real host");

    const direct = text(resultOf(run, "probe-outline-direct"));
    assert.match(direct, /Use offset=2001 to continue\./, "the host did not truncate the direct read");
    const noticeAt = direct.indexOf("Use offset=2001 to continue.");
    const outlineAt = direct.indexOf("[read outline:");
    assert.notEqual(outlineAt, -1, "the direct truncated read carries no outline footer");
    assert.ok(outlineAt > noticeAt, "the footer does not follow the host notice");
    assert.ok(direct.includes("- 2050-2050 function tailArrow(value: number): number"), direct.slice(-600));
    assert.ok(direct.includes("- 2060-2062 function tailFn(value: number): number"), direct.slice(-600));
    assert.match(direct.slice(outlineAt), /next offset=2001/);

    const explicit = text(resultOf(run, "probe-outline-explicit"));
    assert.ok(explicit.startsWith("[read outline: src/big.ts]"), explicit.slice(0, 300));
    assert.ok(explicit.includes("- 2050-2050 function tailArrow(value: number): number"), explicit.slice(-400));
    assert.ok(explicit.includes("- 2060-2062 function tailFn(value: number): number"), explicit.slice(-400));
    assert.equal(explicit.includes("// filler"), false, "the explicit outline leaked file body");
    assert.equal(explicit.includes("return value;"), false, "the explicit outline leaked a symbol body");
    assert.equal(explicit.includes("omitted tail"), false, "the explicit outline is not the automatic footer");

    const mixed = resultOf(run, "probe-outline-mixed");
    assert.equal(mixed?.isError, true, "outline beside symbol is reported as an error");
    assert.equal(
      text(mixed),
      'read: "outline" cannot be combined with "symbol"; outline lists a whole file\'s symbols without reading its contents.',
    );

    const readsItems = text(resultOf(run, "probe-outline-reads"));
    assert.equal(readsItems.includes("[read outline:"), false, "a reads range item gained an outline footer");
    assert.match(readsItems, /\[read 1\/2: src\/big\.ts\]/);
    assert.match(readsItems, /\[read 2\/2: src\/big\.ts\]/);

    // Schema behavior, preserved exactly: `reads` keeps `minItems: 1` (beside required
    // `path`), so on the real host an empty list fails host validation before dispatch —
    // alone, and beside a top-level `outline` alike. The handler's named refusals are what a direct call reaches
    // (pinned in the unit suite); on the host the empty list never dispatches at all: no
    // `tool_call` and no `tool_result` record exists for either id, while the provider turns
    // carrying them were served (4 steps + final) and later calls still execute.
    for (const callId of ["probe-outline-empty-reads", "probe-outline-empty-mixed"]) {
      const dispatched = run.records.some((record) => record.event === "tool_call" && record.toolCallId === callId);
      assert.equal(dispatched, false, `${callId} never dispatched: minItems refused it pre-dispatch`);
      assert.equal(resultOf(run, callId), undefined, `${callId} produced no handler result`);
    }
    assert.deepEqual(
      run.records.filter((record) => record.event === "provider_request").map((record) => record.requestIndex),
      [1, 2, 3, 4, 5],
      "every step, including the two refused empty lists, was served",
    );
    assert.ok(text(resultOf(run, "probe-outline-after")).includes("[read 1/2: src/big.ts]"), "calls after the refused empty lists still execute");

    const nested = text(resultOf(run, "probe-outline-nested"));
    assert.match(nested, /Script completed/, `the codemode script did not complete: ${nested.slice(0, 400)}`);
    assert.ok(nested.includes("hasOutline=false"), `the nested codemode read gained an outline: ${nested.slice(0, 800)}`);
  });
});
