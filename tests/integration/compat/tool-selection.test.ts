import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { after, before, describe, test } from "node:test";

import { activeTools, inventory, runHost } from "./host-driver.ts";
import { findPi, gentleShellAvailable, makeScratch, requireGentleShell, type Scratch } from "./support.ts";

/**
 * SPIKE-05 question (e): the allowed/denied tool set a role's `--tools` allowlist produces,
 * including this package's internal tools. A child agent gets `--tools <exact names>` from its
 * markdown (plus tool overlays); the host must hide every tool the list omits, even when that
 * extension registered it. Runs against the installed Pi with the isolated agent dir.
 */

const GATE_ARMS = { features: { explore: true, recall: true, outputShaping: true } };

let binary: string | undefined;
const scratch: Scratch[] = [];

before(async () => {
  if (gentleShellAvailable()) binary = await findPi();
});

after(() => {
  for (const entry of scratch) entry.dispose();
});

describe("role tool allowlist", () => {
  test("--tools hides explore and recall from the registry entirely", async (t) => {
    if (!requireGentleShell(t)) return;
    if (binary === undefined) {
      t.skip("the installed `pi` binary cannot run (pi --version failed); real-host tool-selection cases skipped");
      return;
    }
    const root = makeScratch("pi-compat-tools-");
    scratch.push(root);
    const agentDir = root.path("agent");
    const workDir = root.path("work");
    const scratchDir = root.path("run");
    for (const dir of [agentDir, workDir, scratchDir]) mkdirSync(dir, { recursive: true });

    const run = await runHost({
      binary,
      agentDir,
      workDir,
      scratchDir,
      wiring: true,
      config: GATE_ARMS,
      tools: "read,grep,find,bash,codemode",
      plan: { steps: [], finalText: "selection complete" },
    });

    assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
    const names = inventory(run).map((entry) => entry.name);
    // Pi filters the tool registry by the role's allowlist, so a denied registered tool is
    // indistinguishable from an absent one through the public API, not merely inactive.
    assert.equal(names.includes("explore"), false, "explore is not in this role's registry");
    assert.equal(names.includes("recall"), false, "recall is not in this role's registry");
    assert.equal(names.includes("read"), true);
    assert.equal(activeTools(run).includes("explore"), false, "explore is denied to this role");
    assert.equal(activeTools(run).includes("recall"), false, "recall is denied to this role");
  });

  test("naming them in --tools activates them for that role", async (t) => {
    if (!requireGentleShell(t)) return;
    if (binary === undefined) {
      t.skip("the installed `pi` binary cannot run (pi --version failed); real-host tool-selection cases skipped");
      return;
    }
    const root = makeScratch("pi-compat-tools-on-");
    scratch.push(root);
    const agentDir = root.path("agent");
    const workDir = root.path("work");
    const scratchDir = root.path("run");
    for (const dir of [agentDir, workDir, scratchDir]) mkdirSync(dir, { recursive: true });

    const run = await runHost({
      binary,
      agentDir,
      workDir,
      scratchDir,
      wiring: true,
      config: GATE_ARMS,
      tools: "read,grep,find,bash,codemode,explore,recall",
      plan: { steps: [], finalText: "selection complete" },
    });

    assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
    assert.equal(activeTools(run).includes("explore"), true);
    assert.equal(activeTools(run).includes("recall"), true);
    assert.equal(inventory(run).find((entry) => entry.name === "explore")?.exposure, "direct");
    assert.equal(activeTools(run).includes("edit"), false, "a plain --tools list is an allowlist, not an addition");
  });
});
