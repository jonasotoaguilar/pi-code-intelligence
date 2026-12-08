import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

import { DEFAULT_CONFIG } from "../../../../contracts/config.ts";
import { configPaths, loadConfig } from "../../../../lib/pi/config/load.ts";

const roots: string[] = [];

async function workspace(): Promise<{ agentDir: string; cwd: string }> {
  const root = await mkdtemp(join(tmpdir(), "pi-ci-config-"));
  roots.push(root);
  return { agentDir: join(root, "agent"), cwd: join(root, "project") };
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, JSON.stringify(value), "utf8");
}

after(async () => {
  for (const root of roots) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("configPaths", () => {
  test("reads the global layer from the agent home and the project layer from .pi", async () => {
    const { agentDir, cwd } = await workspace();
    assert.deepEqual(configPaths({ agentDir, cwd }), {
      global: join(agentDir, "code-intelligence", "config.json"),
      project: join(cwd, ".pi", "code-intelligence.json"),
    });
  });
});

describe("loadConfig", () => {
  test("missing files leave the documented defaults", async () => {
    const { agentDir, cwd } = await workspace();
    const loaded = loadConfig({ agentDir, cwd, projectTrusted: true });

    assert.deepEqual(loaded.config, DEFAULT_CONFIG);
    assert.deepEqual(loaded.diagnostics, []);
    assert.equal(loaded.sources["features.recall"], "default");
  });

  test("a global file turns a gate arm on and its path is reported as the source", async () => {
    const { agentDir, cwd } = await workspace();
    const paths = configPaths({ agentDir, cwd });
    await writeJson(paths.global, { features: { recall: true, outputShaping: true } });

    const loaded = loadConfig({ agentDir, cwd, projectTrusted: true });

    assert.equal(loaded.config.features.recall, true);
    assert.equal(loaded.config.features.outputShaping, true);
    assert.equal(loaded.config.features.explore, false);
    assert.equal(loaded.sources["features.recall"], "global");
    assert.deepEqual(loaded.diagnostics, []);
  });

  test("a project file cannot turn a gate arm on, and the report says so", async () => {
    const { agentDir, cwd } = await workspace();
    const paths = configPaths({ agentDir, cwd });
    await writeJson(paths.project, { features: { recall: true } });

    const loaded = loadConfig({ agentDir, cwd, projectTrusted: true });

    assert.equal(loaded.config.features.recall, false);
    assert.ok(loaded.diagnostics.some((issue) => issue.layer === "project" && issue.code === "protected"));
  });

  test("an untrusted project file is ignored", async () => {
    const { agentDir, cwd } = await workspace();
    const paths = configPaths({ agentDir, cwd });
    await writeJson(paths.project, { output: { retentionDays: 30 } });

    const loaded = loadConfig({ agentDir, cwd, projectTrusted: false });

    assert.equal(loaded.config.output.retentionDays, 7);
    assert.ok(loaded.diagnostics.some((issue) => issue.layer === "project" && issue.code === "untrusted"));
  });

  test("a file that is not valid JSON is reported and ignored instead of throwing", async () => {
    const { agentDir, cwd } = await workspace();
    const paths = configPaths({ agentDir, cwd });
    await mkdir(join(paths.global, ".."), { recursive: true });
    await writeFile(paths.global, "{ this is not json", "utf8");

    const loaded = loadConfig({ agentDir, cwd, projectTrusted: true });

    assert.deepEqual(loaded.config, DEFAULT_CONFIG);
    assert.equal(loaded.diagnostics.length, 1);
    assert.equal(loaded.diagnostics[0]?.layer, "global");
    assert.equal(loaded.diagnostics[0]?.code, "invalid");
    assert.match(loaded.diagnostics[0]?.message ?? "", /global configuration|not valid JSON/);
  });

  test("a path that cannot be read as a file is reported, not assumed empty", async () => {
    const { agentDir, cwd } = await workspace();
    const paths = configPaths({ agentDir, cwd });
    await mkdir(paths.global, { recursive: true });

    const loaded = loadConfig({ agentDir, cwd, projectTrusted: true });

    assert.ok(loaded.diagnostics.some((issue) => issue.layer === "global" && issue.code === "invalid"));
  });

  test("a global file with an unknown key is reported and discarded whole", async () => {
    const { agentDir, cwd } = await workspace();
    const paths = configPaths({ agentDir, cwd });
    await writeJson(paths.global, { features: { recall: true, teleport: true } });

    const loaded = loadConfig({ agentDir, cwd, projectTrusted: true });

    assert.equal(loaded.config.features.recall, false);
    assert.ok(loaded.diagnostics.some((issue) => issue.code === "unknown-key"));
  });
});
