import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { inventory, runHost } from "./host-driver.ts";
import { findPi, gentleShellAvailable, makeScratch, requireGentleShell, type Scratch } from "./support.ts";

/**
 * SPIKE-05 question (a), host side: a package manifest whose `pi.extensions` names a directory
 * is expanded into its member extensions, and this package loads beside it in the same host.
 * The generated package mirrors Gentle Shell's shape (`"extensions": ["./extensions"]`) without
 * executing the checkout's own extensions.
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

/** A minimal extension that registers one uniquely named tool. */
function probeToolSource(toolName: string): string {
  return `import Type from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function probe(pi: ExtensionAPI): void {
  pi.registerTool({
    name: ${JSON.stringify(toolName)},
    label: ${JSON.stringify(toolName)},
    description: "Manifest-directory expansion probe.",
    parameters: Type.Object({}),
    async execute() {
      return { content: [{ type: "text", text: "ok" }], details: {} };
    },
  });
}
`;
}

describe("package manifest loading", () => {
  test("a directory manifest and this package load in the same host", async (t) => {
    if (!requireGentleShell(t)) return;
    if (binary === undefined) {
      t.skip("the installed `pi` binary cannot run (pi --version failed); real-host load cases skipped");
      return;
    }
    const root = makeScratch("pi-compat-package-");
    scratch.push(root);
    const packageRoot = root.path("gentle-like");
    const extensionsDir = join(packageRoot, "extensions");
    mkdirSync(extensionsDir, { recursive: true });
    writeFileSync(
      join(packageRoot, "package.json"),
      JSON.stringify({ name: "gentle-like", version: "0.0.0", pi: { extensions: ["./extensions"] } }),
      "utf8",
    );
    writeFileSync(join(extensionsDir, "probe-a.ts"), probeToolSource("gentle_probe_a"), "utf8");
    writeFileSync(join(extensionsDir, "probe-b.ts"), probeToolSource("gentle_probe_b"), "utf8");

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
      extensionPaths: [packageRoot],
      plan: { steps: [], finalText: "load complete" },
    });

    assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
    const names = inventory(run).map((entry) => entry.name);
    assert.equal(names.includes("gentle_probe_a"), true, "first declared member extension loaded");
    assert.equal(names.includes("gentle_probe_b"), true, "second declared member extension loaded");
    assert.equal(names.includes("explore"), true, "this package loaded beside it");
    assert.equal(names.includes("recall"), true);
  });
});
