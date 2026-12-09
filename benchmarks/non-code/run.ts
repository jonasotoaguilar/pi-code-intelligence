import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCommandRunner } from "../../lib/providers/exec.ts";
import { assertTempPath, run } from "../retrieval/fixture.ts";
import { fixtureDigest, indexCopy, materializeNonCodeFixture } from "./fixture.ts";
import { QUERIES, goldDigest, resolvedGoldOf } from "./gold.ts";
import { createHarness, type Harness } from "./measure.ts";
import { BUDGET_TOKENS, parserFailureCheck, scoreQuery } from "./metrics.ts";
import { runMutationChecks } from "./mutation.ts";
import { writeReport } from "./report.ts";
import type {
  Environment,
  MeasuredItem,
  MutationCheck,
  NonCodeQuery,
  ParserCheck,
  QueryMeasurement,
  RunManifest,
  RunRecord,
  StructuralMode,
} from "./types.ts";

/**
 * Non-code retrieval runner (plan §7 B01, offline half of BENCHMARKS §10.1).
 *
 * One `explore` call per pinned query against the knowledge provider and the `content` selector,
 * on disposable copies of the committed corpus under the OS temp directory. No model, no network,
 * no paid inference. Every copy this runner creates is removed before it exits.
 *
 * Usage:
 *   node benchmarks/non-code/run.ts [--out <dir>] [--repeat <n>] [--only <substring>] [--report <path.md>]
 *
 * `--out` defaults to a fresh temp directory and receives `results.jsonl`, `manifest.json` and
 * `report.md`. `--report` additionally writes the same markdown to an explicit path (that is how
 * `benchmarks/reports/non-code-retrieval.md` is produced), and is never implicit.
 */

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_REPEATS = 3;

interface Args {
  readonly out: string;
  readonly repeats: number;
  readonly only?: string;
  readonly report?: string;
}

function parseArgs(argv: readonly string[]): Args {
  let out: string | undefined;
  let repeats = DEFAULT_REPEATS;
  let only: string | undefined;
  let report: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = argv[index + 1];
    if (arg === "--out" && value !== undefined) {
      out = value;
      index += 1;
      continue;
    }
    if (arg === "--repeat" && value !== undefined) {
      const parsed = Number(value);
      repeats = Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : DEFAULT_REPEATS;
      index += 1;
      continue;
    }
    if (arg === "--only" && value !== undefined) {
      only = value;
      index += 1;
      continue;
    }
    if (arg === "--report" && value !== undefined) {
      report = value;
      index += 1;
    }
  }
  const outDir = out === undefined ? mkdtempSync(join(tmpdir(), "pi-non-code-run-")) : resolve(out);
  assertTempPath(outDir);
  mkdirSync(outDir, { recursive: true });
  return {
    out: outDir,
    repeats,
    ...(only === undefined ? {} : { only }),
    ...(report === undefined ? {} : { report: resolve(report) }),
  };
}

async function version(command: string, args: readonly string[]): Promise<string> {
  const outcome = await run(command, args, tmpdir());
  const first = (outcome.stdout || outcome.stderr).split("\n")[0]?.trim() ?? "unknown";
  return `${first} (exit ${String(outcome.code)})`;
}

function packageJson(): { name: string; version: string } {
  try {
    const parsed = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
      name?: string;
      version?: string;
    };
    return { name: parsed.name ?? "unknown", version: parsed.version ?? "unknown" };
  } catch {
    return { name: "unknown", version: "unknown" };
  }
}

async function packageCommit(): Promise<string> {
  const runner = createCommandRunner();
  const outcome = await runner.run("git", {
    args: ["rev-parse", "--short", "HEAD"],
    cwd: REPO_ROOT,
    timeoutMs: 10_000,
  });
  if (outcome.spawnErrorCode !== undefined || outcome.exitCode !== 0) {
    return "unknown (git could not report a commit)";
  }
  const commit = outcome.stdout.trim() || "unknown";
  // A report that named a commit while the working tree carried uncommitted fixture edits would
  // claim more than it can show, so the state is part of the recorded version.
  const status = await runner.run("git", {
    args: ["status", "--porcelain"],
    cwd: REPO_ROOT,
    timeoutMs: 10_000,
  });
  const dirty = status.exitCode === 0 && status.stdout.trim().length > 0;
  return dirty ? `${commit} (working tree not clean)` : commit;
}

async function environment(): Promise<Environment> {
  const pkg = packageJson();
  return {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    cpus: String((await import("node:os")).cpus().length),
    packageVersion: `${pkg.name}@${pkg.version}`,
    packageCommit: await packageCommit(),
    codegraph: await version("codegraph", ["--version"]),
    ripgrep: await version("rg", ["--version"]),
    git: await version("git", ["--version"]),
  };
}

function sameLocations(left: readonly MeasuredItem[], right: readonly MeasuredItem[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every(
    (item, index) =>
      item.file === right[index]?.file &&
      item.startLine === right[index]?.startLine &&
      item.endLine === right[index]?.endLine &&
      item.provider === right[index]?.provider,
  );
}

function median(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

async function measureQuery(
  harness: Harness,
  query: NonCodeQuery,
  repeats: number,
): Promise<QueryMeasurement> {
  const calls = [];
  for (let repetition = 0; repetition < repeats; repetition += 1) {
    calls.push(await harness.measure(query.query, query.content, `${query.id}-${String(repetition)}`));
  }
  const first = calls[0];
  if (first === undefined) {
    throw new Error(`${query.id} produced no call`);
  }
  const identical = calls.every((call) => sameLocations(first.items, call.items));
  const evidence = resolvedGoldOf(query);
  return {
    id: query.id,
    fixtureClass: query.fixtureClass,
    query: query.query,
    content: query.content ?? null,
    structuralMode: query.structural,
    outcome: first.result.outcome,
    items: first.items,
    providerReports: first.result.coverage.providers,
    limits: first.result.coverage.limits,
    calls: first.calls,
    estimatedTokens: first.result.coverage.estimatedTokens,
    renderedBytes: first.renderedBytes,
    latencyMs: median(calls.map((call) => call.latencyMs)),
    repeatItemsIdentical: identical,
    repeats,
    scores: scoreQuery(query.expectedKind, evidence, first.items, {
      budget: BUDGET_TOKENS,
      limits: first.result.coverage.limits,
      selectedKinds: first.calls.kinds,
      expectAbstain: query.expectAbstain,
      decoys: query.decoys,
    }),
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const queries = args.only === undefined ? QUERIES : QUERIES.filter((query) => query.id.includes(args.only ?? ""));
  if (queries.length === 0) {
    throw new Error(`no query matches --only ${String(args.only)}`);
  }
  const needsIndex = queries.some((query) => query.structural === "indexed");

  const env = await environment();
  const wallStart = Date.now();
  let copies = 0;
  const measurements: QueryMeasurement[] = [];
  const mutations: MutationCheck[] = [];
  const parser: ParserCheck[] = [];
  let indexed = false;
  let indexNote = "not needed by this selection";

  const unindexedCopy = await materializeNonCodeFixture();
  copies += 1;
  let indexedCopy: Awaited<ReturnType<typeof materializeNonCodeFixture>> | undefined;
  const harnesses = new Map<StructuralMode, Harness>();
  try {
    if (needsIndex) {
      indexedCopy = await materializeNonCodeFixture();
      copies += 1;
      const result = await indexCopy(indexedCopy.root);
      indexed = result.indexed;
      indexNote = result.note;
    }

    harnesses.set("unindexed", await createHarness(unindexedCopy.root, { indexed: false }));
    if (indexedCopy !== undefined) {
      harnesses.set("indexed", await createHarness(indexedCopy.root, { indexed: true }));
    }

    for (const query of queries) {
      const harness = harnesses.get(query.structural);
      if (harness === undefined) {
        throw new Error(`no harness for structural mode ${query.structural} (${query.id})`);
      }
      process.stderr.write(`${query.id} (${query.fixtureClass}, structural: ${query.structural})\n`);
      const measurement = await measureQuery(harness, query, args.repeats);
      measurements.push(measurement);
      if (query.expectParserFailure && query.malformedFile !== undefined) {
        parser.push(parserFailureCheck(query.id, query.malformedFile, measurement.items, measurement.limits));
      }
    }

    process.stderr.write("worktree-mutation checks\n");
    mutations.push(
      ...(await runMutationChecks({
        createHarness: async (root) => await createHarness(root, { indexed: false }),
      })),
    );
  } finally {
    for (const harness of harnesses.values()) {
      await harness.close();
    }
    indexedCopy?.cleanup();
    unindexedCopy.cleanup();
  }

  const manifest: RunManifest = {
    generatedAt: new Date().toISOString(),
    environment: env,
    fixtureDigest: fixtureDigest(),
    goldDigest: goldDigest(),
    budgetTokens: BUDGET_TOKENS,
    repeats: args.repeats,
    queries: measurements.length,
    wallMs: Date.now() - wallStart,
    fixtureCopies: copies,
    indexed,
    indexNote,
  };
  const record: RunRecord = { manifest, queries: measurements, mutations, parser };

  const jsonl = [
    JSON.stringify({ type: "manifest", ...manifest }),
    ...measurements.map((measurement) => JSON.stringify({ type: "query", ...measurement })),
    ...mutations.map((check) => JSON.stringify({ type: "mutation", ...check })),
    ...parser.map((check) => JSON.stringify({ type: "parser", ...check })),
  ].join("\n");
  writeFileSync(join(args.out, "results.jsonl"), `${jsonl}\n`);
  writeFileSync(join(args.out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const markdown = writeReport(record, join(args.out, "report.md"));
  if (args.report !== undefined) {
    mkdirSync(dirname(args.report), { recursive: true });
    writeReport(record, args.report);
  }

  process.stdout.write(markdown);
  process.stdout.write(`\nwrote ${join(args.out, "results.jsonl")}, ${join(args.out, "manifest.json")} and ${join(args.out, "report.md")}\n`);
  if (args.report !== undefined) {
    process.stdout.write(`wrote ${args.report}\n`);
  }
  process.stdout.write(`temp fixture copies removed: ${String(copies)}\n`);
}

await main();
