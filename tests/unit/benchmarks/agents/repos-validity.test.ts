import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { EXPRESS, NEST_HELPERS_IMPORTERS, REPO_TASKS } from "../../../../benchmarks/agents/corpus/repos/tasks.ts";
import { applyExpressTimeoutSolution } from "../../../../benchmarks/agents/corpus/repos/solutions.ts";
import { defaultCacheRoot, repositorySlug } from "../../../../benchmarks/repos/cache.ts";
import { verifyTask } from "../../../../benchmarks/agents/verify.ts";
import { materializeWorkspace } from "../../../../benchmarks/agents/workspace.ts";
import type { AgentTask } from "../../../../benchmarks/agents/types.ts";

/**
 * Validity checks for the repository tasks that the recorded runs found broken: a prompt that did
 * not name what its probe asserted, and a gold set that did not match the question the prompt asked.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBES = resolve(HERE, "..", "..", "..", "..", "benchmarks", "agents", "corpus", "probes");

function task(id: string): AgentTask {
  const found = REPO_TASKS.find((candidate) => candidate.id === id);
  assert.ok(found, `${id} is in the repository corpus`);
  return found;
}

function cachedClone(slug: string): string | undefined {
  const path = join(defaultCacheRoot(), slug);
  return existsSync(join(path, ".git")) ? path : undefined;
}

function walk(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const next = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      out.push(...walk(dir, next));
    } else if (entry.isFile()) {
      out.push(next);
    }
  }
  return out.sort();
}

/** Resolve every relative import in a file, ignoring comments and package specifiers. */
function relativeSpecifiers(source: string): string[] {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const specifiers: string[] = [];
  for (const match of withoutComments.matchAll(/(?:from\s*|require\(\s*)["']([^"']+)["']/g)) {
    const specifier = match[1];
    if (specifier?.startsWith(".") === true) {
      specifiers.push(specifier);
    }
  }
  return specifiers;
}

const CORRECTED_NEST_GOLD = [
  "packages/core/injector/injector.ts",
  "packages/core/injector/instance-loader.ts",
  "packages/core/injector/instance-wrapper.ts",
  "packages/core/injector/internal-core-module/internal-core-module-factory.ts",
  "packages/core/injector/internal-providers-storage.ts",
  "packages/core/injector/module-ref.ts",
  "packages/core/injector/module.ts",
];

test("the timeout prompt and probe use the public response method and property", () => {
  const timeoutTask = task("repo-express-impl-timeout");
  assert.match(timeoutTask.prompt, /`timeout` property/, "the prompt must name the `timeout` property the probe reads");
  assert.match(timeoutTask.prompt, /`res\.responseTimeout\(ms\)`/, "the prompt names the public method");
  const probe = readFileSync(join(PROBES, timeoutTask.verifier.probe), "utf8");
  assert.match(probe, /\["timeout"\]/, "the probe reads the documented property");
  assert.match(probe, /Object\.create\(express\.response\)/, "the probe uses a response inheriting the prototype");
  assert.equal(probe.includes("express.response.responseTimeout.call"), false, "the probe calls through public dispatch");
});

test("an express timeout solved from the prompt alone passes and the untouched clone fails", async (t) => {
  const clone = cachedClone(repositorySlug(EXPRESS.url));
  if (clone === undefined || !existsSync(join(clone, "node_modules"))) {
    t.skip("express cache has no installed clone; warm it once to run the reference solution");
    return;
  }
  const timeoutTask = task("repo-express-impl-timeout");
  const workspace = await materializeWorkspace(timeoutTask);
  try {
    const untouched = await verifyTask({ task: timeoutTask, worktree: workspace.root, fixtureDir: clone });
    assert.equal(untouched.passed, false, "the untouched clone must fail");
    applyExpressTimeoutSolution(workspace.root);
    const solved = await verifyTask({ task: timeoutTask, worktree: workspace.root, fixtureDir: clone });
    assert.equal(solved.passed, true, `${solved.probe}\n${solved.failures.join("\n")}\n${solved.output}`);
    assert.deepEqual(solved.failures, []);
  } finally {
    workspace.cleanup();
  }
});

test("the nest gold is the non-test injector files importing packages/core/helpers", (t) => {
  assert.deepEqual([...NEST_HELPERS_IMPORTERS].sort(), [...CORRECTED_NEST_GOLD].sort());
  const clone = cachedClone(repositorySlug("https://github.com/nestjs/nest"));
  if (clone === undefined) {
    t.skip("nest clone is not cached; the static gold above still pins the expected set");
    return;
  }
  const found: string[] = [];
  for (const file of walk(join(clone, "packages/core/injector"))) {
    if (!file.endsWith(".ts") || file.endsWith(".spec.ts")) {
      continue;
    }
    const absolute = join(clone, "packages/core/injector", file);
    const source = readFileSync(absolute, "utf8");
    const resolvesToHelpers = relativeSpecifiers(source).some((specifier) => {
      const resolved = normalize(join(dirname(`packages/core/injector/${file}`), specifier))
        .replace(/\.(js|ts)$/, "");
      return resolved.startsWith("packages/core/helpers/");
    });
    if (resolvesToHelpers) {
      found.push(`packages/core/injector/${file}`);
    }
  }
  assert.deepEqual(found.sort(), [...CORRECTED_NEST_GOLD].sort());
  assert.deepEqual([...NEST_HELPERS_IMPORTERS].sort(), found.sort());
});

test("the nest probe accepts the corrected answer and rejects the old submodule-only answer", (t) => {
  const probe = "repo-nest-helpers.test.ts";
  const makeWorktree = (answer: unknown): string => {
    const dir = mkdtempSync(join(tmpdir(), "nest-probe-validity-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), '{"type":"module"}\n');
    copyFileSync(join(PROBES, probe), join(dir, probe));
    writeFileSync(join(dir, "answer.json"), `${JSON.stringify(answer)}\n`);
    return dir;
  };
  const runProbe = (dir: string): number | null => {
    const env = { ...process.env };
    delete env["NODE_TEST_CONTEXT"];
    const result = spawnSync(process.execPath, ["--test", probe], {
      cwd: dir,
      encoding: "utf8",
      timeout: 60_000,
      env,
    });
    return result.status;
  };
  assert.equal(runProbe(makeWorktree({ files: [...CORRECTED_NEST_GOLD].sort() })), 0, "the corrected answer passes");
  const oldGold = [
    "packages/core/injector/injector.ts",
    "packages/core/injector/instance-loader.ts",
    "packages/core/injector/instance-wrapper.ts",
    "packages/core/injector/internal-providers-storage.ts",
    "packages/core/injector/lazy-module-loader/lazy-module-loader.ts",
    "packages/core/injector/module-ref.ts",
    "packages/core/injector/module.ts",
  ];
  assert.notEqual(runProbe(makeWorktree({ files: oldGold })), 0, "the old mismatched set fails");
  assert.notEqual(runProbe(makeWorktree({ files: [] })), 0, "an empty answer fails");
});
