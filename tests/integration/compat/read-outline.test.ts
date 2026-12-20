import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { owner, resultOf, runHost, type HostRun } from "./host-driver.ts";
import type { CompatProbePlan } from "./probe-extension.ts";
import { findPi, makeScratch, type Scratch } from "./support.ts";

/**
 * T1 on the real pinned host: a direct plain read the host truncates gains the bounded structural
 * continuation, while a batch item and a nested codemode read of the same file do not. The faux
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
        { tool: "read", args: { path: BIG, outline: true }, callId: "outline-explicit" },
        { tool: "read", args: { path: BIG, outline: true, symbol: "tailFn" }, callId: "outline-mixed" },
        { tool: "read", args: { reads: [{ path: BIG }] }, callId: "outline-batch" },
        { tool: "codemode", args: { code: NESTED_SCRIPT }, callId: "outline-nested" },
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

describe("on the real host a truncated direct read gains the outline, batch and nested reads do not", () => {
  test("direct plain read maps the omitted tail; batch and codemode-nested reads stay native", async (t) => {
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

    const batch = text(resultOf(run, "probe-outline-batch"));
    assert.equal(batch.includes("[read outline:"), false, "a batch item gained an outline footer");

    const nested = text(resultOf(run, "probe-outline-nested"));
    assert.match(nested, /Script completed/, `the codemode script did not complete: ${nested.slice(0, 400)}`);
    assert.ok(nested.includes("hasOutline=false"), `the nested codemode read gained an outline: ${nested.slice(0, 800)}`);
  });
});
