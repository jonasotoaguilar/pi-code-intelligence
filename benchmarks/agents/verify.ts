import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCommandRunner } from "../../lib/providers/exec.ts";
import { assertTempPath } from "../retrieval/fixture.ts";
import { namedFiles, probePartialScoreWithSource, scoreFileSet, type SetScore } from "./score.ts";
import { FIXTURE_DIR } from "./workspace.ts";
import type { AgentTask, VerifierResult } from "./types.ts";

/**
 * Independent verification: a probe test is copied into the resulting worktree and executed with
 * `node --test`, and the task's protected fixture paths are compared byte for byte against the
 * committed fixture. The agent's text is never read, and a worktree whose tests were rewritten
 * fails even when the probe itself passes.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBE_SOURCE = resolve(HERE, "corpus", "probes");
const PROBE_TIMEOUT_MS = 180_000;
const MAX_OUTPUT_BYTES = 1_000_000;
const MAX_REPORTED_CHANGES = 10;

/** Directory created inside the worktree for the probe; removed before verification returns. */
export const PROBE_DIRECTORY = ".pilot-verify";
/** The answer file an answer-style task writes at the worktree root. */
const ANSWER_FILE = "answer.json";
/** Cache a tool under test may create inside the worktree; never an agent edit. */
const TOOL_CACHE_DIRECTORY = ".codegraph";

function listFiles(directory: string, prefix = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    // Two root entries are the harness's, not the agent's: the probe the verifier copies in, and
    // `answer.json`, which is the declared deliverable of an answer-style task. Counting either
    // would report every repository task as a changed tree.
    if (prefix.length === 0 && (entry.name === PROBE_DIRECTORY || entry.name === ANSWER_FILE)) {
      continue;
    }
    // Tool-generated caches are not agent edits. `explore` builds `.codegraph/` the first time it
    // queries the structural provider; counting it made every cell that *used* the capability under
    // test fail as a changed tree, which is the worst possible bias for this benchmark.
    if (prefix.length === 0 && entry.name === TOOL_CACHE_DIRECTORY) {
      continue;
    }
    // `.git` is harness bookkeeping: any git command the agent runs refreshes the index, which is not
    // a change to the answer. A real edit still shows up in the working-tree bytes below.
    if (prefix.length === 0 && entry.name === ".git") {
      continue;
    }
    // `node_modules` is installed, not authored, and it is not versioned: an agent that runs an install
    // command - or a version drift between two installs - would otherwise read as a changed tree. The
    // task's own edits still show up, because every file it may change is tracked.
    if (prefix.length === 0 && entry.name === "node_modules") {
      continue;
    }
    const next = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...listFiles(join(directory, entry.name), next));
      continue;
    }
    if (entry.isFile()) {
      files.push(next);
    }
  }
  return files.sort();
}

/** `editable` may spell a path with or without a leading `./`; both name the same file. */
function isEditable(writes: readonly string[], path: string): boolean {
  const normalize = (value: string): string => value.replace(/^\.\//, "");
  return writes.some((write) => normalize(write) === normalize(path));
}

/** Byte comparison of the task's protected fixture paths; an empty list means untouched. */
export function protectedPathChanges(
  fixtureDir: string,
  worktree: string,
  paths: readonly string[],
  writes: readonly string[] = [],
): string[] {
  const changes: string[] = [];
  for (const relativePath of paths) {
    const expected = join(fixtureDir, relativePath);
    const actual = join(worktree, relativePath);
    if (!existsSync(actual)) {
      changes.push(`protected path missing: ${relativePath}`);
      continue;
    }
    if (statSync(expected).isDirectory()) {
      const expectedFiles = listFiles(expected);
      const actualFiles = listFiles(actual);
      if (expectedFiles.join("\n") !== actualFiles.join("\n")) {
        // Naming the difference is the whole diagnosis: "file list differs" made a real defect cost a
        // second paid run to identify.
        const added = actualFiles.filter((file) => !expectedFiles.includes(file));
        const removed = expectedFiles.filter((file) => !actualFiles.includes(file));
        const detail = [
          added.length === 0 ? undefined : `added ${added.slice(0, 5).join(", ")}`,
          removed.length === 0 ? undefined : `removed ${removed.slice(0, 5).join(", ")}`,
        ]
          .filter((part) => part !== undefined)
          .join("; ");
        changes.push(`protected path changed: ${relativePath} (file list differs: ${detail})`);
        continue;
      }
      for (const file of expectedFiles) {
        // "." + "/" + file must compare against the same string a task writes in `editable`.
        const base = relativePath === "." ? "" : relativePath.endsWith("/") ? relativePath : `${relativePath}/`;
        const changed = `${base}${file}`;
        if (isEditable(writes, changed)) {
          continue;
        }
        if (!readFileSync(join(expected, file)).equals(readFileSync(join(actual, file)))) {
          changes.push(`protected path changed: ${changed}`);
        }
      }
      continue;
    }
    // The `editable` exemption applies to single protected files too, not only inside directories.
    if (!isEditable(writes, relativePath) && !readFileSync(expected).equals(readFileSync(actual))) {
      changes.push(`protected path changed: ${relativePath}`);
    }
  }
  return changes.slice(0, MAX_REPORTED_CHANGES);
}

/** Failing probe test names, in the order the test runner reported them. */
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

export interface VerifyOptions {
  readonly task: AgentTask;
  readonly worktree: string;
  readonly fixtureDir?: string;
  readonly timeoutMs?: number;
}

export async function verifyTask(options: VerifyOptions): Promise<VerifierResult> {
  assertTempPath(options.worktree);
  const fixtureDir = options.fixtureDir ?? FIXTURE_DIR;
  const protectedChanges = protectedPathChanges(
    fixtureDir,
    options.worktree,
    options.task.verifier.protectedPaths,
    // `editable` is the same idea the non-code suite already uses: the files this task may change.
    options.task.verifier.editable ?? [],
  );

  const probe = options.task.verifier.probe;
  const probeDirectory = join(options.worktree, PROBE_DIRECTORY);
  const probeTarget = join(probeDirectory, probe);
  const runner = createCommandRunner();
  let exitCode: number | null = null;
  let output = "";

  mkdirSync(probeDirectory, { recursive: true });
  // The probe is ESM. Inside a repository that declares `"type": "commonjs"` Node would read a `.ts`
  // probe as CommonJS and reject its `import` before a single assertion runs, scoring the cell zero
  // for a reason that has nothing to do with the answer. A local package marker makes the probe's
  // own directory ESM whatever the repository says.
  writeFileSync(join(probeDirectory, "package.json"), '{"type":"module"}\n');
  copyFileSync(join(PROBE_SOURCE, probe), probeTarget);
  try {
    const result = await runner.run(process.execPath, {
      args: ["--test", `${PROBE_DIRECTORY}/${probe}`],
      cwd: options.worktree,
      timeoutMs: options.timeoutMs ?? PROBE_TIMEOUT_MS,
      maxOutputBytes: MAX_OUTPUT_BYTES,
    });
    exitCode = result.spawnErrorCode === undefined ? result.exitCode : null;
    output = `${result.stdout}\n${result.stderr}`.trim();
  } finally {
    rmSync(probeDirectory, { recursive: true, force: true });
  }

  // Partial credit: the probe decides pass or fail, and this reports how near a failing answer came.
  // An 18-of-20 answer and an empty one both fail, and they are not the same result.
  const score = partialCredit(options.task, options.worktree);
  const tagged = score === undefined
    ? probePartialScoreWithSource(output, options.task.verifier.editable ?? [])
    : undefined;
  const partialScore = score !== undefined ? score.recall : tagged?.score;
  const partialScoreSource =
    score !== undefined ? "gold-file-set" : tagged?.source;
  const failures = [...protectedChanges, ...parseProbeFailures(output, exitCode)];
  return {
    passed: exitCode === 0 && protectedChanges.length === 0,
    probe,
    exitCode,
    failures,
    output: tail(output),
    ...(score === undefined ? {} : { score }),
    ...(partialScore === undefined ? {} : { partialScore }),
    ...(partialScoreSource === undefined ? {} : { partialScoreSource }),
  };
}

/**
 * How near the answer came, for tasks whose answer is a file set. Read from `answer.json`, which the
 * protected comparison excludes, so a passing cell and a failing one are scored the same way.
 */
function partialCredit(task: AgentTask, worktree: string): SetScore | undefined {
  if (task.gold === undefined) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(worktree, "answer.json"), "utf8"));
  } catch {
    return scoreFileSet([], task.gold);
  }
  const named = namedFiles(parsed);
  // A task whose answer is not a file set is not scored at all, rather than scored as empty.
  return named === undefined ? undefined : scoreFileSet(named, task.gold);
}
