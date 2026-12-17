/**
 * Baseline-vs-candidate provider-chain probe for T3/S4 status reuse.
 *
 * Runs one warm logical request chain (open -> search -> relationships -> impact)
 * per repetition with a fresh signal/callId and the same RequestContext inside the
 * chain, against the same pinned repository copy and index. Baseline provider source
 * comes from a safe `git archive` of `lib/` and `contracts/` at an explicit base ref
 * in a temp scratch with the existing node_modules symlinked; no cached/upstream
 * checkout is indexed or mutated and no dependencies are installed.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { CommandRequest, CommandResult, CommandRunner } from "../../contracts/ports.ts";
import type { RequestContext } from "../../contracts/workspace.ts";
import { createCodegraphProvider } from "../../lib/providers/codegraph.ts";
import { createCommandRunner } from "../../lib/providers/exec.ts";
import { prepareCodegraphIndex } from "../agents/workspace.ts";
import { FASTIFY, HONO, VITEST } from "../agents/corpus/repos/tasks.ts";
import { defaultCacheRoot, repositorySlug } from "../repos/cache.ts";
import { copyRepoTemp, dirSize, round, summarizeSamples } from "./probe-helpers.ts";

const PROBE_DIR = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(PROBE_DIR, "../..");
const REPORT_PATH = join(PROBE_DIR, "provider-chain-report.json");
const WARMUP_PER_VARIANT = 1;
const SAMPLES_PER_VARIANT = 5;
const STATUS_TIMEOUT_MS = 5_000;
const QUERY_TIMEOUT_MS = 20_000;
const SYNC_TIMEOUT_MS = 60_000;

type CreateProvider = typeof createCodegraphProvider;
type VariantId = "baseline" | "candidate";

interface SpawnRecord {
  readonly args: readonly string[];
  readonly durationMs: number;
  readonly exitCode: number | null;
  readonly cancelled: boolean;
  readonly timedOut: boolean;
  readonly spawnErrorCode?: string;
}

interface RepoSpec {
  readonly id: string;
  readonly url: string;
  readonly commit: string;
  readonly terms: readonly [string, string];
  readonly symbol: string;
}

// Pins come from benchmarks/agents/corpus/repos/tasks.ts (already-provisioned cache).
const REPO_SPECS: readonly RepoSpec[] = [
  { id: "fastify", url: FASTIFY.url, commit: FASTIFY.commit, terms: ["Hooks", "buildHooks"], symbol: "Hooks" },
  { id: "hono", url: HONO.url, commit: HONO.commit, terms: ["Hono", "test"], symbol: "Hono" },
  { id: "vitest", url: VITEST.url, commit: VITEST.commit, terms: ["main", "packages"], symbol: "main" },
];

function runSync(
  command: string,
  args: readonly string[],
  options: { readonly cwd?: string; readonly encoding?: "utf8" | "buffer" } = {},
): ReturnType<typeof spawnSync> {
  return spawnSync(command, [...args], {
    cwd: options.cwd,
    encoding: options.encoding === "buffer" ? "buffer" : "utf8",
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function requireOk(run: ReturnType<typeof spawnSync>, label: string): string {
  if (run.status !== 0) {
    const stderr = typeof run.stderr === "string" ? run.stderr : run.stderr?.toString("utf8") ?? "";
    throw new Error(`${label} failed (exit ${String(run.status ?? "null")}): ${stderr.trim().slice(0, 600)}`);
  }
  return typeof run.stdout === "string" ? run.stdout : run.stdout?.toString("utf8") ?? "";
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function walkFiles(root: string, prefix = ""): string[] {
  const files: string[] = [];
  const dir = prefix.length === 0 ? root : join(root, prefix);
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    const rel = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      files.push(...walkFiles(root, rel));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files.sort();
}

function sourceFingerprint(root: string): { readonly digest: string; readonly files: number; readonly codegraphSha256?: string; readonly fileHashes: Record<string, string> } {
  const files = [...walkFiles(root, "lib"), ...walkFiles(root, "contracts")].sort();
  const lines: string[] = [];
  const fileHashes: Record<string, string> = {};
  for (const file of files) {
    const hash = sha256(readFileSync(join(root, file)));
    fileHashes[file] = hash;
    lines.push(`${file}\0${hash}`);
  }
  return {
    digest: sha256(lines.join("\n")),
    files: files.length,
    ...(fileHashes["lib/providers/codegraph.ts"] === undefined
      ? {}
      : { codegraphSha256: fileHashes["lib/providers/codegraph.ts"] }),
    fileHashes,
  };
}

function directoryDigest(root: string): { readonly digest: string; readonly bytes: number; readonly files: number } {
  const files = walkFiles(root);
  const lines: string[] = [];
  let bytes = 0;
  for (const file of files) {
    const content = readFileSync(join(root, file));
    bytes += content.length;
    lines.push(`${file}\0${String(content.length)}\0${sha256(content)}`);
  }
  return { digest: sha256(lines.join("\n")), bytes, files: files.length };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, canonical(record[key])]),
  );
}

function canonicalOutcomes(value: unknown): string {
  return JSON.stringify(canonical(value));
}

function firstDifference(left: unknown, right: unknown, path = ""): string | undefined {
  if (Object.is(left, right)) return undefined;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return `${path}.length: ${String(left.length)} != ${String(right.length)}`;
    for (let index = 0; index < left.length; index += 1) {
      const diff = firstDifference(left[index], right[index], `${path}[${String(index)}]`);
      if (diff !== undefined) return diff;
    }
    return undefined;
  }
  if (typeof left === "object" && left !== null && typeof right === "object" && right !== null) {
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(leftRecord), ...Object.keys(rightRecord)])].sort();
    for (const key of keys) {
      const diff = firstDifference(leftRecord[key], rightRecord[key], path.length === 0 ? key : `${path}.${key}`);
      if (diff !== undefined) return diff;
    }
    return undefined;
  }
  return `${path}: ${JSON.stringify(left)} != ${JSON.stringify(right)}`;
}

function outcomeStatus(outcome: unknown): string {
  return typeof outcome === "object" && outcome !== null && typeof (outcome as { status?: unknown }).status === "string"
    ? (outcome as { status: string }).status
    : "unknown";
}

function itemCount(outcome: unknown): number {
  if (typeof outcome !== "object" || outcome === null) return 0;
  const value = (outcome as { value?: unknown }).value;
  if (typeof value !== "object" || value === null) return 0;
  const items = (value as { items?: unknown }).items;
  return Array.isArray(items) ? items.length : 0;
}

function outcomeSummary(outcome: unknown): Record<string, unknown> {
  if (typeof outcome !== "object" || outcome === null) return { status: outcomeStatus(outcome) };
  const record = outcome as Record<string, unknown>;
  return {
    status: outcomeStatus(outcome),
    ...(record["reason"] === undefined ? {} : { reason: record["reason"] }),
    items: itemCount(outcome),
    ...(record["limits"] === undefined ? {} : { limits: record["limits"] }),
    ...(record["stale"] === undefined ? {} : { stale: record["stale"] }),
  };
}

function chainContext(root: string, variant: VariantId, index: number, kind: "warmup" | "sample"): RequestContext {
  const controller = new AbortController();
  return {
    workspace: { id: `provider-chain-${basename(root)}`, root },
    sessionId: "provider-chain-session",
    branchId: "provider-chain-branch",
    callId: `provider-chain-${variant}-${kind}-${String(index)}`,
    role: "worker",
    modelProfile: "universal",
    authorizedScope: { readRoots: [root], allowedTools: ["read"], policyVersion: "provider-chain-1" },
    deadlineMs: 60_000,
    signal: controller.signal,
  };
}

interface ChainSample {
  readonly variant: VariantId;
  readonly kind: "warmup" | "sample";
  readonly index: number;
  readonly wallMs: number;
  readonly durations: Record<string, number>;
  readonly spawns: readonly SpawnRecord[];
  readonly spawnCounts: Record<string, number>;
  readonly outcomes: Record<string, unknown>;
  readonly summary: Record<string, unknown>;
  readonly digest: string;
}

async function runChain(input: {
  readonly provider: ReturnType<CreateProvider>;
  readonly root: string;
  readonly spec: RepoSpec;
  readonly variant: VariantId;
  readonly kind: "warmup" | "sample";
  readonly index: number;
  readonly setSpawns: (spawns: SpawnRecord[]) => void;
}): Promise<ChainSample> {
  const spawns: SpawnRecord[] = [];
  input.setSpawns(spawns);
  const ctx = chainContext(input.root, input.variant, input.index, input.kind);
  const timed = async <T>(call: () => Promise<T>): Promise<{ value: T; ms: number }> => {
    const started = performance.now();
    const value = await call();
    return { value, ms: performance.now() - started };
  };
  const wallStarted = performance.now();
  const open = await timed(() => input.provider.open(ctx));
  const search = await timed(() => input.provider.search(ctx, { term: input.spec.terms[0], limit: 5 }));
  const relationships = await timed(() =>
    input.provider.relationships(ctx, { direction: "callers", symbol: input.spec.symbol, limit: 5 }),
  );
  const impact = await timed(() => input.provider.impact(ctx, { symbol: input.spec.symbol, depth: 2 }));
  const wallMs = performance.now() - wallStarted;
  const outcomes = {
    open: open.value,
    search: search.value,
    relationships: relationships.value,
    impact: impact.value,
  };
  const spawnCounts: Record<string, number> = {};
  for (const spawn of spawns) {
    const verb = spawn.args[0] ?? "?";
    spawnCounts[verb] = (spawnCounts[verb] ?? 0) + 1;
  }
  return {
    variant: input.variant,
    kind: input.kind,
    index: input.index,
    wallMs,
    durations: {
      open: open.ms,
      search: search.ms,
      relationships: relationships.ms,
      impact: impact.ms,
    },
    spawns,
    spawnCounts,
    outcomes,
    summary: {
      open: outcomeSummary(open.value),
      search: outcomeSummary(search.value),
      relationships: outcomeSummary(relationships.value),
      impact: outcomeSummary(impact.value),
    },
    digest: sha256(canonicalOutcomes(outcomes)),
  };
}

function aggregateSamples(samples: readonly ChainSample[]): Record<string, unknown> {
  const byCommand = new Map<string, { count: number; totalMs: number; nonZeroExit: number; cancelled: number; timedOut: number; spawnErrors: number }>();
  let totalSpawns = 0;
  let totalSpawnMs = 0;
  for (const sample of samples) {
    for (const spawn of sample.spawns) {
      const verb = spawn.args[0] ?? "?";
      const entry = byCommand.get(verb) ?? { count: 0, totalMs: 0, nonZeroExit: 0, cancelled: 0, timedOut: 0, spawnErrors: 0 };
      entry.count += 1;
      entry.totalMs += spawn.durationMs;
      if (spawn.exitCode !== 0) entry.nonZeroExit += 1;
      if (spawn.cancelled) entry.cancelled += 1;
      if (spawn.timedOut) entry.timedOut += 1;
      if (spawn.spawnErrorCode !== undefined) entry.spawnErrors += 1;
      byCommand.set(verb, entry);
      totalSpawns += 1;
      totalSpawnMs += spawn.durationMs;
    }
  }
  const wallSamples = samples.map((sample) => sample.wallMs);
  const perOperation = Object.fromEntries(
    ["open", "search", "relationships", "impact"].map((operation) => [
      operation,
      summarizeSamples(samples.map((sample) => sample.durations[operation] ?? 0)),
    ]),
  );
  const spawnCounts = Object.fromEntries(
    [...byCommand.entries()].map(([verb, entry]) => [verb, { count: entry.count, totalMs: round(entry.totalMs) }]),
  );
  return {
    samples: samples.map((sample) => ({
      index: sample.index,
      wallMs: round(sample.wallMs),
      durationsMs: Object.fromEntries(
        Object.entries(sample.durations).map(([key, value]) => [key, round(value)]),
      ),
      spawnCommands: sample.spawns.map((spawn) => spawn.args[0] ?? "?"),
      spawnCounts: sample.spawnCounts,
      digest: sample.digest,
      summary: sample.summary,
    })),
    wallMs: summarizeSamples(wallSamples),
    wallRange: { min: round(Math.min(...wallSamples)), max: round(Math.max(...wallSamples)) },
    perOperationMs: perOperation,
    spawns: {
      total: totalSpawns,
      totalMs: round(totalSpawnMs),
      byCommand: spawnCounts,
      cliStatus: {
        allExitZero: [...byCommand.values()].every((entry) => entry.nonZeroExit === 0 && entry.cancelled === 0 && entry.timedOut === 0 && entry.spawnErrors === 0),
        nonZeroExit: [...byCommand.values()].reduce((sum, entry) => sum + entry.nonZeroExit, 0),
        cancelled: [...byCommand.values()].reduce((sum, entry) => sum + entry.cancelled, 0),
        timedOut: [...byCommand.values()].reduce((sum, entry) => sum + entry.timedOut, 0),
        spawnErrors: [...byCommand.values()].reduce((sum, entry) => sum + entry.spawnErrors, 0),
      },
    },
  };
}

function compareSamples(
  baseline: readonly ChainSample[],
  candidate: readonly ChainSample[],
): Record<string, unknown> {
  const mismatches: Array<Record<string, unknown>> = [];
  let identical = 0;
  for (const base of baseline) {
    const cand = candidate.find((sample) => sample.index === base.index);
    if (cand === undefined) {
      mismatches.push({ index: base.index, reason: "candidate sample missing" });
      continue;
    }
    const difference = firstDifference(base.outcomes, cand.outcomes);
    if (difference === undefined) {
      identical += 1;
    } else {
      mismatches.push({ index: base.index, difference });
    }
  }
  const baselineDigests = [...new Set(baseline.map((sample) => sample.digest))];
  const candidateDigests = [...new Set(candidate.map((sample) => sample.digest))];
  return {
    comparedIterations: baseline.length,
    identicalIterations: identical,
    mismatches,
    baselineResultDigests: baselineDigests,
    candidateResultDigests: candidateDigests,
    allSamplesIdentical: mismatches.length === 0 && baselineDigests.length === 1 && candidateDigests.length === 1 && baselineDigests[0] === candidateDigests[0],
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const baseArg = args.find((arg) => arg.startsWith("--base="));
  const baseRef = baseArg?.slice("--base=".length).trim();
  if (baseRef === undefined || baseRef.length === 0 || args.length !== 1) {
    process.stderr.write("usage: node benchmarks/engine-probe/provider-chain.ts --base=<git-ref>\n");
    process.exitCode = 2;
    return;
  }
  const tempRoot = mkdtempSync(join(tmpdir(), "pi-provider-chain-"));
  const report: Record<string, unknown> = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    command: `node benchmarks/engine-probe/provider-chain.ts --base=${baseRef}`,
    design: {
      warmupPerVariant: WARMUP_PER_VARIANT,
      samplesPerVariant: SAMPLES_PER_VARIANT,
      order: "interleaved per iteration: baseline then candidate on even iterations, candidate then baseline on odd iterations",
      freshRequestPerSample: "new AbortSignal and fresh callId per repetition; one RequestContext within the open->search->relationships->impact chain",
      chain: "open -> search -> relationships -> impact",
    },
    temporaryRoot: tempRoot,
  };
  let exitCode = 0;
  try {
    const resolvedBase = requireOk(runSync("git", ["-C", REPO_ROOT, "rev-parse", `${baseRef}^{commit}`]), "git rev-parse base").trim();
    const candidateHead = requireOk(runSync("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"]), "git rev-parse HEAD").trim();
    const cliVersionRun = runSync("codegraph", ["--version"]);
    const cliVersion = cliVersionRun.status === 0 ? requireOk(cliVersionRun, "codegraph --version").trim() : undefined;
    const cliPathRun = runSync("which", ["codegraph"]);
    const cliPath = cliPathRun.status === 0 ? requireOk(cliPathRun, "which codegraph").trim() : undefined;

    const scratch = join(tempRoot, "baseline");
    mkdirSync(scratch, { recursive: true });
    const archivePath = join(tempRoot, "base-lib-contracts.tar");
    requireOk(
      runSync("git", ["-C", REPO_ROOT, "archive", "--format=tar", `--output=${archivePath}`, resolvedBase, "lib", "contracts"]),
      "git archive baseline lib/contracts",
    );
    requireOk(runSync("tar", ["-xf", archivePath, "-C", scratch]), "extract baseline archive");
    writeFileSync(join(scratch, "package.json"), JSON.stringify({ name: "provider-chain-baseline", private: true, type: "module" }));
    symlinkSync(join(REPO_ROOT, "node_modules"), join(scratch, "node_modules"), "dir");

    const baselineModule = (await import(pathToFileURL(join(scratch, "lib/providers/codegraph.ts")).href)) as {
      createCodegraphProvider: CreateProvider;
    };
    const baselineFingerprint = sourceFingerprint(scratch);
    const candidateFingerprint = sourceFingerprint(REPO_ROOT);
    const changedFiles = [...new Set([...Object.keys(baselineFingerprint.fileHashes), ...Object.keys(candidateFingerprint.fileHashes)])]
      .sort()
      .filter((file) => baselineFingerprint.fileHashes[file] !== candidateFingerprint.fileHashes[file])
      .map((file) => ({
        path: file,
        baselineSha256: baselineFingerprint.fileHashes[file],
        candidateSha256: candidateFingerprint.fileHashes[file],
      }));
    report["environment"] = {
      node: process.version,
      platform: platform(),
      arch: arch(),
      osRelease: release(),
      cpus: cpus().length,
      codegraphCliVersion: cliVersion,
      codegraphCliPath: cliPath,
    };
    report["sourceFingerprints"] = {
      baseline: {
        ref: baseRef,
        resolvedCommit: resolvedBase,
        digest: baselineFingerprint.digest,
        files: baselineFingerprint.files,
        codegraphSha256: baselineFingerprint.codegraphSha256,
      },
      candidate: {
        commit: candidateHead,
        digest: candidateFingerprint.digest,
        files: candidateFingerprint.files,
        codegraphSha256: candidateFingerprint.codegraphSha256,
      },
      changedFiles,
    };

    const baseRunner = createCommandRunner();
    const repos: Array<Record<string, unknown>> = [];
    for (const spec of REPO_SPECS) {
      const cachePath = join(defaultCacheRoot(), repositorySlug(spec.url));
      const repoReport: Record<string, unknown> = {
        id: spec.id,
        pinnedCommit: spec.commit,
        cachePath,
        terms: spec.terms,
        symbol: spec.symbol,
      };
      if (!existsSync(cachePath)) {
        repoReport["status"] = "skipped";
        repoReport["skipReason"] = "cached repository unavailable; no install or fetch was attempted";
        repos.push(repoReport);
        continue;
      }
      const actualPinRun = runSync("git", ["-C", cachePath, "rev-parse", "HEAD"]);
      const actualPin = actualPinRun.status === 0 ? requireOk(actualPinRun, "git rev-parse cache HEAD").trim() : undefined;
      repoReport["actualPin"] = actualPin;
      if (actualPin !== spec.commit) {
        repoReport["status"] = "skipped";
        repoReport["skipReason"] = `cached repository is not at pinned commit (actual ${actualPin ?? "unknown"})`;
        repos.push(repoReport);
        continue;
      }
      const repoRoot = join(tempRoot, `repo-${spec.id}`);
      try {
        copyRepoTemp(cachePath, repoRoot);
        const copied = dirSize(repoRoot);
        repoReport["copy"] = { files: copied.files, bytes: copied.bytes };
        const prepared = await prepareCodegraphIndex(repoRoot);
        repoReport["indexPreparation"] = prepared;
        if (prepared.failure !== undefined) {
          repoReport["status"] = "failed";
          repoReport["skipReason"] = prepared.failure;
          repos.push(repoReport);
          exitCode = 1;
          continue;
        }
        const indexPath = join(repoRoot, ".codegraph");
        const indexBefore = directoryDigest(indexPath);

        let activeSpawns: SpawnRecord[] = [];
        const runWithSpawns = async (command: string, request: CommandRequest): Promise<CommandResult> => {
          const started = performance.now();
          const result = await baseRunner.run(command, request);
          activeSpawns.push({
            args: [...request.args],
            durationMs: performance.now() - started,
            exitCode: result.exitCode,
            cancelled: result.cancelled,
            timedOut: result.timedOut,
            ...(result.spawnErrorCode === undefined ? {} : { spawnErrorCode: result.spawnErrorCode }),
          });
          return result;
        };
        const runner: CommandRunner = { run: runWithSpawns };
        const providers: Record<VariantId, ReturnType<CreateProvider>> = {
          baseline: baselineModule.createCodegraphProvider({
            runner,
            statusTimeoutMs: STATUS_TIMEOUT_MS,
            queryTimeoutMs: QUERY_TIMEOUT_MS,
            syncTimeoutMs: SYNC_TIMEOUT_MS,
          }),
          candidate: createCodegraphProvider({
            runner,
            statusTimeoutMs: STATUS_TIMEOUT_MS,
            queryTimeoutMs: QUERY_TIMEOUT_MS,
            syncTimeoutMs: SYNC_TIMEOUT_MS,
          }),
        };
        const setSpawns = (spawns: SpawnRecord[]): void => {
          activeSpawns = spawns;
        };

        const warmups: Record<VariantId, ChainSample[]> = { baseline: [], candidate: [] };
        for (const variant of ["baseline", "candidate"] as const) {
          for (let index = 0; index < WARMUP_PER_VARIANT; index += 1) {
            warmups[variant].push(
              await runChain({
                provider: providers[variant],
                root: repoRoot,
                spec,
                variant,
                kind: "warmup",
                index,
                setSpawns,
              }),
            );
          }
        }
        const samples: Record<VariantId, ChainSample[]> = { baseline: [], candidate: [] };
        const order: Array<{ iteration: number; variant: VariantId }> = [];
        for (let index = 0; index < SAMPLES_PER_VARIANT; index += 1) {
          const variants: readonly VariantId[] = index % 2 === 0 ? ["baseline", "candidate"] : ["candidate", "baseline"];
          for (const variant of variants) {
            order.push({ iteration: index, variant });
            samples[variant].push(
              await runChain({
                provider: providers[variant],
                root: repoRoot,
                spec,
                variant,
                kind: "sample",
                index,
                setSpawns,
              }),
            );
          }
        }
        const indexAfter = directoryDigest(indexPath);
        const parity = compareSamples(samples.baseline, samples.candidate);
        const openReady =
          samples.baseline.every((sample) => outcomeStatus(sample.outcomes["open"]) === "ready") &&
          samples.candidate.every((sample) => outcomeStatus(sample.outcomes["open"]) === "ready");
        report["repos"] = repos;
        repoReport["status"] = openReady && parity["allSamplesIdentical"] === true ? "measured" : "failed";
        repoReport["measurement"] = {
          indexBefore,
          indexAfter,
          indexUnchanged: indexBefore.digest === indexAfter.digest,
          warmup: {
            baseline: aggregateSamples(warmups.baseline),
            candidate: aggregateSamples(warmups.candidate),
          },
          samples: {
            baseline: aggregateSamples(samples.baseline),
            candidate: aggregateSamples(samples.candidate),
          },
          order,
          parity,
          semantics: {
            chosenSymbol: spec.symbol,
            chosenTerms: spec.terms,
            baselineDigests: [...new Set(samples.baseline.map((sample) => sample.digest))],
            candidateDigests: [...new Set(samples.candidate.map((sample) => sample.digest))],
            firstSampleSummary: {
              baseline: samples.baseline[0]?.summary,
              candidate: samples.candidate[0]?.summary,
            },
          },
        };
        if (repoReport["status"] !== "measured") exitCode = 1;
        repos.push(repoReport);
        process.stderr.write(
          `[provider-chain] ${spec.id}: ${String(repoReport["status"])} baseline=${samples.baseline.length} candidate=${samples.candidate.length} parity=${String(parity["allSamplesIdentical"])}\n`,
        );
      } catch (error) {
        repoReport["status"] = "failed";
        repoReport["skipReason"] = error instanceof Error ? error.message : String(error);
        repos.push(repoReport);
        exitCode = 1;
        process.stderr.write(`[provider-chain] ${spec.id}: failed (${String(repoReport["skipReason"])})\n`);
      } finally {
        try {
          rmSync(repoRoot, { recursive: true, force: true });
        } catch {
          // recorded temp root cleanup below; repo copy is disposable
        }
      }
    }
    report["repos"] = repos;
    report["limitations"] = [
      "Measurements cover one warm request chain per sample with fresh signals/callIds; they do not measure agent turns, tokens or task pass rates.",
      "Provider status is reused only within a logical request; each sample is a fresh request, so no cache is shared across repetitions.",
      "Cached sources are copied to disposable OS temp directories and indexed there; cached/upstream checkouts are never indexed or mutated.",
      "Baseline source is a git archive of lib/ and contracts/ at the explicit base ref with the existing node_modules symlinked; no install was run.",
      "Timing is observed wall-clock on one machine and varies per run; result digests and spawn counts are deterministic except timing fields.",
      "Parity compares public typed outcomes for open, search, relationships and impact; status spawn count is expected to change from four to one per warm chain.",
    ];
    writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  } catch (error) {
    exitCode = 1;
    report["fatalError"] = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
    process.stderr.write(`[provider-chain] fatal: ${String(report["fatalError"])}\n`);
  } finally {
    try {
      rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      process.stderr.write(`[provider-chain] warning: could not remove temporary root ${tempRoot}\n`);
    }
  }
  process.exitCode = exitCode;
}

void main();
