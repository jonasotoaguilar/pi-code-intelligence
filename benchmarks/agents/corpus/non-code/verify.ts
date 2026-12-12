import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCommandRunner } from "../../../../lib/providers/exec.ts";
import type { AgentTask, VerifierResult } from "../../types.ts";
import { NON_CODE_FIXTURE_DIR, listFixtureFiles } from "./workspace.ts";

/**
 * Independent verification for the non-code suite.
 *
 * It is the same contract as `../verify.ts` — a probe is copied into the resulting worktree, run
 * with `node --test`, and the agent's prose is never read — with two differences that follow from
 * the suite itself, not from taste:
 *
 * - the probe lives under `corpus/non-code/probes/`, so the fixed probe root of the Stage B
 *   verifier cannot be reused;
 * - the whole fixture is protected instead of a named list. An answer task may change exactly one
 *   file (`answer.json`) and an implementation task may change exactly the file it names as
 *   `editable`; anything else that differs from the committed fixture is a failure, because a
 *   rewritten document would make an answer true that the fixture does not support.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBE_SOURCE = resolve(HERE, "probes");
const PROBE_TIMEOUT_MS = 180_000;
const MAX_OUTPUT_BYTES = 1_000_000;
const MAX_REPORTED_CHANGES = 10;

/** Directory created inside the worktree for the probe; removed before verification returns. */
export const NON_CODE_PROBE_DIRECTORY = ".pilot-verify";

/** The declared protection of a non-code task: the entire fixture. */
export const WHOLE_FIXTURE = ".";

function walk(directory: string, prefix = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const next = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...walk(join(directory, entry.name), next));
      continue;
    }
    if (entry.isFile()) {
      files.push(next);
    }
  }
  return files.sort();
}

/** Files in the copy that the fixture does not contain, ignoring the probe's own directory. */
function addedFiles(worktree: string, expected: ReadonlySet<string>, allowed: ReadonlySet<string>): string[] {
  return walk(worktree)
    .filter((path) => !path.startsWith(`${NON_CODE_PROBE_DIRECTORY}/`))
    .filter((path) => !expected.has(path) && !allowed.has(path));
}

function fixtureChanges(
  fixtureDir: string,
  worktree: string,
  editable: readonly string[],
): string[] {
  const expected = listFixtureFiles(fixtureDir);
  const allowed = new Set(["answer.json", ...editable]);
  const expectedSet = new Set(expected);
  const changes: string[] = [];

  for (const path of expected) {
    if (allowed.has(path)) {
      continue;
    }
    const actual = join(worktree, path);
    if (!existsSync(actual)) {
      changes.push(`fixture file missing: ${path}`);
      continue;
    }
    if (!readFileSync(join(fixtureDir, path)).equals(readFileSync(actual))) {
      changes.push(`fixture file changed: ${path}`);
    }
  }
  for (const path of addedFiles(worktree, expectedSet, allowed)) {
    changes.push(`file added to the fixture: ${path}`);
  }
  return changes.slice(0, MAX_REPORTED_CHANGES);
}

function parseProbeFailures(output: string, exitCode: number | null): string[] {
  const failures: string[] = [];
  for (const line of output.split("\n")) {
    const match = /^not ok \d+ - (.+)$/.exec(line.trim());
    if (match?.[1] !== undefined) {
      failures.push(`probe failed: ${match[1]}`);
    }
  }
  if (failures.length === 0 && exitCode !== 0) {
    failures.push(`probe exited with ${exitCode ?? "no exit code"}`);
  }
  return failures;
}

function tail(text: string): string {
  const limit = 8_000;
  return text.length <= limit ? text : `…\n${text.slice(text.length - limit)}`;
}

export interface VerifyNonCodeOptions {
  readonly task: AgentTask;
  readonly worktree: string;
  readonly fixtureDir?: string;
  readonly timeoutMs?: number;
}

export async function verifyNonCodeTask(options: VerifyNonCodeOptions): Promise<VerifierResult> {
  const { task, worktree } = options;
  const fixtureDir = options.fixtureDir ?? NON_CODE_FIXTURE_DIR;
  const changes = fixtureChanges(fixtureDir, worktree, task.verifier.editable ?? []);

  const probe = task.verifier.probe;
  const probeDirectory = join(worktree, NON_CODE_PROBE_DIRECTORY);
  const probeTarget = join(probeDirectory, probe);
  const runner = createCommandRunner();
  let exitCode: number | null = null;
  let output = "";

  mkdirSync(probeDirectory, { recursive: true });
  copyFileSync(join(PROBE_SOURCE, probe), probeTarget);
  try {
    const result = await runner.run(process.execPath, {
      args: ["--test", `${NON_CODE_PROBE_DIRECTORY}/${probe}`],
      cwd: worktree,
      timeoutMs: options.timeoutMs ?? PROBE_TIMEOUT_MS,
      maxOutputBytes: MAX_OUTPUT_BYTES,
    });
    exitCode = result.spawnErrorCode === undefined ? result.exitCode : null;
    output = `${result.stdout}\n${result.stderr}`.trim();
  } finally {
    rmSync(probeDirectory, { recursive: true, force: true });
  }

  const failures = [...changes, ...parseProbeFailures(output, exitCode)];
  return {
    passed: exitCode === 0 && changes.length === 0,
    probe,
    exitCode,
    failures,
    output: tail(output),
  };
}
