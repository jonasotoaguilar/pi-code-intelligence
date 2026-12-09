import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

import { assertTempPath, materializeFixture, run as runCommand, type Materialized } from "./fixture.ts";
import { QUERIES, HELDOUT_QUERIES, fixtureDigest, goldDigest, heldoutDigest } from "./gold.ts";
import { abstained, armAExtractions, createArmC, runArmA, runArmB, type Extraction } from "./arms.ts";
import {
  average,
  meanScores,
  distractorHits,
  percentile,
  relationPrecision,
  relationRecall,
  scoreQuery,
  type QueryScore,
} from "./metrics.ts";
import type { ArmOutput, GoldQuery, RetrievedItem } from "./types.ts";

/**
 * Stage A retrieval runner: the same queries and the same token budget through three arms.
 *
 * Everything runs on disposable copies of the committed fixture under the OS temp directory.
 * An arm only ever sees the query string; the gold corpus is used by the scorer, never by an
 * arm. Every copy the runner creates is removed before it exits.
 *
 * Usage:
 *   node benchmarks/retrieval/run.ts [--out <dir>] [--warm <n>] [--only <substring>] [--group <corpus>]
 *
 * `--group` selects one corpus: `pinned` (the twenty Stage A queries, the default), `heldout`
 * (the five queries written after the report) or `all`. Corpora are scored separately.
 */

const BUDGET_TOKENS = 2_000;
const DEFAULT_WARM_RUNS = 10;

interface QueryRecord {
  readonly query: GoldQuery;
  readonly cold: readonly ArmOutput[];
  readonly warm: readonly ArmOutput[];
  readonly bestA: ArmOutput;
  readonly scores: Readonly<Record<string, QueryScore>>;
  readonly latencies: Readonly<Record<string, readonly number[]>>;
  readonly deterministic: Readonly<Record<string, boolean>>;
  /** Warm repetitions that produced different items, for the textual baseline. */
  readonly textualVariance: boolean;
  /** Min and max range recall@10 across the warm repetitions, per arm. */
  readonly spreads: Readonly<Record<string, readonly [number, number]>>;
}

interface ArmSummary {
  readonly arm: string;
  readonly goldQueries: number;
  readonly fileRecall5: number;
  readonly fileRecall10: number;
  readonly filePrecision10: number;
  readonly fileMrr: number;
  readonly rangeRecall5: number;
  readonly rangeRecall10: number;
  readonly rangePrecision10: number;
  readonly rangeMrr: number;
  readonly fileRecallBudget: number;
  readonly rangeRecallBudget: number;
  readonly relationPrecision: number | undefined;
  readonly relationRecall: number;
  readonly distractorHits: number;
  readonly abstentionCorrect: number;
  readonly abstentionTotal: number;
  readonly candidates: number;
  readonly tokens: number;
  readonly coldP50: number;
  readonly warmP50: number;
  readonly warmP95: number;
}

type Corpus = "pinned" | "heldout" | "all";

function parseArgs(argv: readonly string[]): { out: string; warm: number; only?: string; group: Corpus } {
  let out: string | undefined;
  let warm = DEFAULT_WARM_RUNS;
  let only: string | undefined;
  let group: Corpus = "pinned";
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = argv[index + 1];
    if (arg === "--out" && value !== undefined) {
      out = value;
      index += 1;
      continue;
    }
    if (arg === "--warm" && value !== undefined) {
      warm = Number(value);
      index += 1;
      continue;
    }
    if (arg === "--only" && value !== undefined) {
      only = value;
      index += 1;
      continue;
    }
    if (arg === "--group" && value !== undefined) {
      if (value === "pinned" || value === "heldout" || value === "all") {
        group = value;
      } else {
        throw new Error(`unknown --group ${value}; expected pinned, heldout or all`);
      }
      index += 1;
    }
  }
  const outDir = out === undefined ? mkdtempSync(join(tmpdir(), "pi-t8-retrieval-")) : resolve(out);
  assertTempPath(outDir);
  mkdirSync(outDir, { recursive: true });
  return { out: outDir, warm: Number.isFinite(warm) && warm >= 1 ? Math.floor(warm) : DEFAULT_WARM_RUNS, ...(only === undefined ? {} : { only }), group };
}

function corpusQueries(corpus: Corpus): readonly GoldQuery[] {
  return corpus === "heldout" ? HELDOUT_QUERIES : corpus === "all" ? [...QUERIES, ...HELDOUT_QUERIES] : QUERIES;
}

function sameItems(left: readonly RetrievedItem[], right: readonly RetrievedItem[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every(
    (item, index) =>
      item.file === right[index]?.file &&
      item.startLine === right[index]?.startLine &&
      item.endLine === right[index]?.endLine &&
      item.symbol === right[index]?.symbol,
  );
}

function extractionAt(query: string, index: number): Extraction {
  const extractions = armAExtractions(query);
  return extractions[index] ?? { name: index === 0 ? "identifier" : "literal", terms: [] };
}

/**
 * The textual baseline is reported as best-of-two extractions so it is not a strawman: for a
 * gold query the better extraction by range recall@10 is used, and for a no-gold query the one
 * that returns fewer lines (an abstention is its best possible answer).
 */
function pickBestA(variants: readonly ArmOutput[], query: GoldQuery): ArmOutput {
  const first = variants[0];
  if (first === undefined) {
    throw new Error("arm A produced no output");
  }
  let best = first;
  if (query.gold.length === 0) {
    for (const variant of variants) {
      if (variant.items.length < best.items.length) {
        best = variant;
      }
    }
    return best;
  }
  let bestScore = scoreQuery(best.items, query.gold, BUDGET_TOKENS).ranges.recallAt10;
  for (const variant of variants) {
    const score = scoreQuery(variant.items, query.gold, BUDGET_TOKENS).ranges.recallAt10;
    if (score > bestScore) {
      best = variant;
      bestScore = score;
    }
  }
  return best;
}

function outputFor(record: QueryRecord, arm: string): ArmOutput | undefined {
  if (arm === "A") {
    return record.bestA;
  }
  return record.warm.find((output) => output.arm === arm);
}

function summarize(records: readonly QueryRecord[], arm: string): ArmSummary {
  const goldBearing = records.filter((record) => record.query.gold.length > 0);
  const noGold = records.filter((record) => record.query.expectAbstain);
  const scores = goldBearing
    .map((record) => record.scores[arm])
    .filter((score): score is QueryScore => score !== undefined);

  const relationQueries = goldBearing.filter((record) => record.query.relations.length > 0);
  const relationPrecisions: number[] = [];
  const relationRecalls: number[] = [];
  for (const record of relationQueries) {
    const output = outputFor(record, arm);
    if (output === undefined) {
      relationRecalls.push(0);
      continue;
    }
    const precision = relationPrecision(output.items, record.query.relations);
    if (precision.precision !== undefined) {
      relationPrecisions.push(precision.precision);
    }
    relationRecalls.push(relationRecall(output.items, record.query.relations));
  }

  let distractors = 0;
  for (const record of records) {
    const output = outputFor(record, arm);
    if (output !== undefined) {
      distractors += distractorHits(output.items, record.query.distractors);
    }
  }

  const latencies = records.flatMap((record) => record.latencies[arm] ?? []);
  const coldLatencies = records
    .map((record) => record.cold.find((output) => output.arm === arm))
    .filter((output): output is ArmOutput => output !== undefined)
    .map((output) => output.latencyMs);
  const outputs = records
    .map((record) => outputFor(record, arm))
    .filter((output): output is ArmOutput => output !== undefined);

  return {
    arm,
    goldQueries: goldBearing.length,
    fileRecall5: average(scores.map((score) => score.files.recallAt5)),
    fileRecall10: average(scores.map((score) => score.files.recallAt10)),
    filePrecision10: average(scores.map((score) => score.files.precisionAt10)),
    fileMrr: average(scores.map((score) => score.files.mrr)),
    rangeRecall5: average(scores.map((score) => score.ranges.recallAt5)),
    rangeRecall10: average(scores.map((score) => score.ranges.recallAt10)),
    rangePrecision10: average(scores.map((score) => score.ranges.precisionAt10)),
    rangeMrr: average(scores.map((score) => score.ranges.mrr)),
    fileRecallBudget: average(scores.map((score) => score.files.recallAtBudget)),
    rangeRecallBudget: average(scores.map((score) => score.ranges.recallAtBudget)),
    relationPrecision: relationPrecisions.length === 0 ? undefined : average(relationPrecisions),
    relationRecall: average(relationRecalls),
    distractorHits: distractors,
    abstentionCorrect: noGold.filter((record) => {
      const output = outputFor(record, arm);
      return output !== undefined && abstained(output);
    }).length,
    abstentionTotal: noGold.length,
    candidates: average(records.map((record) => outputFor(record, arm)?.candidates ?? 0)),
    tokens: average(outputs.map((output) => output.estimatedTokens)),
    coldP50: percentile(coldLatencies, 0.5),
    warmP50: percentile(latencies, 0.5),
    warmP95: percentile(latencies, 0.95),
  };
}

function number(value: number, digits = 2): string {
  return value.toFixed(digits);
}

function armTable(summaries: readonly ArmSummary[]): string {
  const header =
    "| Arm | gold queries | file R@5 | file R@10 | file P@10 | file MRR | range R@5 | range R@10 | range P@10 | range MRR | file R@budget | range R@budget | relation P | relation R | distractor hits | abstained | candidates | est. tokens | cold p50 ms | warm p50 ms | warm p95 ms |\n" +
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n";
  const rows = summaries
    .map(
      (summary) =>
        `| ${summary.arm} | ${String(summary.goldQueries)} | ${number(summary.fileRecall5)} | ${number(
          summary.fileRecall10,
        )} | ${number(summary.filePrecision10)} | ${number(summary.fileMrr)} | ${number(summary.rangeRecall5)} | ${number(
          summary.rangeRecall10,
        )} | ${number(summary.rangePrecision10)} | ${number(summary.rangeMrr)} | ${number(
          summary.fileRecallBudget,
        )} | ${number(summary.rangeRecallBudget)} | ${
          summary.relationPrecision === undefined ? "n/a" : number(summary.relationPrecision)
        } | ${number(summary.relationRecall)} | ${String(summary.distractorHits)} | ${String(
          summary.abstentionCorrect,
        )}/${String(summary.abstentionTotal)} | ${number(summary.candidates, 1)} | ${number(summary.tokens)} | ${number(
          summary.coldP50,
          0,
        )} | ${number(summary.warmP50, 0)} | ${number(summary.warmP95, 0)} |`,
    )
    .join("\n");
  return `${header}${rows}\n`;
}

async function version(command: string, args: readonly string[]): Promise<string> {
  const outcome = await runCommand(command, args, tmpdir());
  const first = (outcome.stdout || outcome.stderr).split("\n")[0]?.trim() ?? "unknown";
  return `${first} (exit ${String(outcome.code)})`;
}

/**
 * Cold stratum. Arm C measures a call on a copy with no index (its lazy init is inside the timed
 * call), and arm B measures init plus its first query on its own unindexed copy, so neither arm
 * borrows the other's index.
 */
async function coldStratum(
  query: GoldQuery,
  created: Materialized[],
): Promise<readonly ArmOutput[]> {
  const outputs: ArmOutput[] = [];
  const unindexed = await materializeFixture();
  created.push(unindexed);
  for (const extraction of armAExtractions(query.query)) {
    outputs.push(await runArmA(unindexed.root, query.query, extraction));
  }
  const coldC = await createArmC(unindexed.root);
  try {
    outputs.push(await coldC.run(query.query, `cold-${query.id}`));
  } finally {
    await coldC.close();
  }

  const unindexedB = await materializeFixture();
  created.push(unindexedB);
  const bStart = performance.now();
  await unindexedB.index();
  const b = await runArmB(unindexedB.root, query.query);
  outputs.push({ ...b, latencyMs: performance.now() - bStart });
  return outputs;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const corpus = corpusQueries(args.group);
  const queries = args.only === undefined ? corpus : corpus.filter((query) => query.id.includes(args.only ?? ""));
  if (queries.length === 0) {
    throw new Error(`no query matches --only ${String(args.only)}`);
  }

  const environment = {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    cpus: String((await import("node:os")).cpus().length),
    codegraph: await version("codegraph", ["--version"]),
    ripgrep: await version("rg", ["--version"]),
    git: await version("git", ["--version"]),
  };

  const records: QueryRecord[] = [];
  const created: Materialized[] = [];
  let coldIndexBuilds = 0;
  const wallStart = Date.now();
  try {
    process.stderr.write(`cold stratum: ${String(queries.length)} queries on fresh copies\n`);
    for (const query of queries) {
      coldIndexBuilds += 1;
      const cold = await coldStratum(query, created);
      const first = cold[0];
      if (first === undefined) {
        throw new Error("cold stratum produced no arm output");
      }
      records.push({
        query,
        cold,
        warm: [],
        bestA: first,
        scores: {},
        latencies: {},
        deterministic: {},
        textualVariance: false,
        spreads: {},
      });
    }

    process.stderr.write("warm stratum: one indexed copy, repeated runs per query\n");
    const warmCopy = await materializeFixture();
    created.push(warmCopy);
    await warmCopy.index();
    const warmRunner = await createArmC(warmCopy.root);
    try {
      for (const [index, query] of queries.entries()) {
        const record = records[index];
        if (record === undefined) {
          continue;
        }
        const latencies: Record<string, number[]> = { A: [], "A/identifier": [], "A/literal": [], B: [], C: [] };
        let firstIdentifier: ArmOutput | undefined;
        let firstLiteral: ArmOutput | undefined;
        let firstB: ArmOutput | undefined;
        let firstC: ArmOutput | undefined;
        const deterministic: Record<string, boolean> = { A: true, "A/identifier": true, "A/literal": true, B: true, C: true };
        const repScores: Record<string, QueryScore[]> = { A: [], "A/identifier": [], "A/literal": [], B: [], C: [] };
        let textualVariance = false;
        for (let repetition = 0; repetition < args.warm; repetition += 1) {
          const identifier = await runArmA(warmCopy.root, query.query, extractionAt(query.query, 0));
          const literal = await runArmA(warmCopy.root, query.query, extractionAt(query.query, 1));
          const b = await runArmB(warmCopy.root, query.query);
          const c = await warmRunner.run(query.query, `warm-${query.id}-${String(repetition)}`);
          latencies["A"]?.push(identifier.latencyMs, literal.latencyMs);
          latencies["A/identifier"]?.push(identifier.latencyMs);
          latencies["A/literal"]?.push(literal.latencyMs);
          latencies["B"]?.push(b.latencyMs);
          latencies["C"]?.push(c.latencyMs);
          repScores["A/identifier"]?.push(scoreQuery(identifier.items, query.gold, BUDGET_TOKENS));
          repScores["A/literal"]?.push(scoreQuery(literal.items, query.gold, BUDGET_TOKENS));
          repScores["A"]?.push(scoreQuery(pickBestA([identifier, literal], query).items, query.gold, BUDGET_TOKENS));
          repScores["B"]?.push(scoreQuery(b.items, query.gold, BUDGET_TOKENS));
          repScores["C"]?.push(scoreQuery(c.items, query.gold, BUDGET_TOKENS));
          if (repetition === 0) {
            firstIdentifier = identifier;
            firstLiteral = literal;
            firstB = b;
            firstC = c;
            continue;
          }
          deterministic["A/identifier"] =
            (deterministic["A/identifier"] ?? true) && sameItems(firstIdentifier?.items ?? [], identifier.items);
          deterministic["A/literal"] =
            (deterministic["A/literal"] ?? true) && sameItems(firstLiteral?.items ?? [], literal.items);
          deterministic["B"] = (deterministic["B"] ?? true) && sameItems(firstB?.items ?? [], b.items);
          deterministic["C"] = (deterministic["C"] ?? true) && sameItems(firstC?.items ?? [], c.items);
          if (!sameItems(identifier.items, firstIdentifier?.items ?? [])) {
            textualVariance = true;
          }
          if (!sameItems(literal.items, firstLiteral?.items ?? [])) {
            textualVariance = true;
          }
        }
        if (firstIdentifier === undefined || firstLiteral === undefined || firstB === undefined || firstC === undefined) {
          throw new Error("warm stratum produced no arm output");
        }
        deterministic["A"] = Boolean(deterministic["A/identifier"]) && Boolean(deterministic["A/literal"]);
        const bestA = pickBestA([firstIdentifier, firstLiteral], query);
        const spreads: Record<string, readonly [number, number]> = {};
        const scores: Record<string, QueryScore> = {};
        for (const [arm, runs] of Object.entries(repScores)) {
          scores[arm] = meanScores(runs);
          const values = runs.map((score) => score.ranges.recallAt10);
          spreads[arm] = [Math.min(...values), Math.max(...values)];
        }
        records[index] = {
          ...record,
          warm: [firstIdentifier, firstLiteral, firstB, firstC],
          bestA,
          latencies,
          deterministic,
          textualVariance,
          spreads,
          scores,
        };
      }
    } finally {
      await warmRunner.close();
    }
  } finally {
    for (const copy of created) {
      copy.cleanup();
    }
  }
  const wallMs = Date.now() - wallStart;

  const summaries = [summarize(records, "A"), summarize(records, "B"), summarize(records, "C")];
  const extractionSummaries = [summarize(records, "A/identifier"), summarize(records, "A/literal")];

  const coldWarmDiffs = records.filter((record) => {
    const coldC = record.cold.find((output) => output.arm === "C");
    const warmC = record.warm.find((output) => output.arm === "C");
    return coldC !== undefined && warmC !== undefined && !sameItems(coldC.items, warmC.items);
  });
  const nondeterministic = records.filter(
    (record) => record.deterministic["B"] === false || record.deterministic["C"] === false,
  );
  const textualVariant = records.filter((record) => record.textualVariance);
  const maxTextualSpread = records.reduce((max, record) => {
    const [low, high] = record.spreads["A"] ?? [0, 0];
    return Math.max(max, high - low);
  }, 0);
  const providerFailures = new Map<string, number>();
  for (const record of records) {
    for (const output of [...record.cold, ...record.warm]) {
      for (const failure of output.failures) {
        const key = failure.replace(/:.*$/, "");
        providerFailures.set(key, (providerFailures.get(key) ?? 0) + 1);
      }
    }
  }

  const jsonl = [
    JSON.stringify({
      type: "manifest",
      generatedAt: new Date().toISOString(),
      environment,
      fixtureDigest: fixtureDigest(),
      goldDigest: goldDigest(),
      heldoutDigest: heldoutDigest(),
      corpus: args.group,
      budgetTokens: BUDGET_TOKENS,
      warmRunsPerQuery: args.warm,
      queries: queries.length,
      coldIndexBuilds,
      wallMs,
    }),
    ...records.flatMap((record) =>
      record.warm.map((output) => {
        const score = record.scores[output.arm === "A" ? "A" : output.arm];
        return JSON.stringify({
          type: "query",
          stratum: "warm",
          queryId: record.query.id,
          group: record.query.group,
          arm: output.arm,
          goldRanges: record.query.gold.length,
          goldFiles: new Set(record.query.gold.map((range) => range.file)).size,
          score,
          relationPrecision: relationPrecision(output.items, record.query.relations),
          relationRecall: relationRecall(output.items, record.query.relations),
          distractors: distractorHits(output.items, record.query.distractors),
          abstained: abstained(output),
          candidates: output.candidates,
          bytes: output.bytes,
          estimatedTokens: output.estimatedTokens,
          latencyMs: Math.round(output.latencyMs),
          failures: output.failures,
          note: output.note,
          items: output.items.map((item) => ({
            file: item.file,
            startLine: item.startLine,
            endLine: item.endLine,
            symbol: item.symbol,
            relation: item.relation,
          })),
        });
      }),
    ),
    ...records.flatMap((record) =>
      record.cold.map((output) =>
        JSON.stringify({
          type: "query",
          stratum: "cold",
          queryId: record.query.id,
          group: record.query.group,
          arm: output.arm,
          score: scoreQuery(output.items, record.query.gold, BUDGET_TOKENS),
          candidates: output.candidates,
          estimatedTokens: output.estimatedTokens,
          latencyMs: Math.round(output.latencyMs),
          failures: output.failures,
          note: output.note,
          items: output.items.map((item) => ({
            file: item.file,
            startLine: item.startLine,
            endLine: item.endLine,
            symbol: item.symbol,
            relation: item.relation,
          })),
        }),
      ),
    ),
    JSON.stringify({
      type: "summary",
      arms: summaries,
      extractions: extractionSummaries,
      coldWarmEvidenceDiffs: coldWarmDiffs.map((record) => record.query.id),
      nondeterministic: nondeterministic.map((record) => record.query.id),
      textualOrderVariance: textualVariant.map((record) => ({
        queryId: record.query.id,
        spread: record.spreads["A"],
      })),
      maxTextualSpread,
      providerFailures: [...providerFailures.entries()],
    }),
  ].join("\n");

  const perQuery = records
    .map((record) => {
      const cell = (arm: string): string => {
        const score = record.scores[arm];
        return score === undefined ? "—" : `${number(score.files.recallAt10)}/${number(score.ranges.recallAt10)}`;
      };
      const relationCell = (arm: string): string => {
        const output = outputFor(record, arm);
        if (output === undefined || record.query.relations.length === 0) {
          return "—";
        }
        const precision = relationPrecision(output.items, record.query.relations);
        return precision.precision === undefined
          ? "n/a"
          : `${number(precision.precision)} (${String(precision.correct)}/${String(precision.returned)})`;
      };
      const abstainCell = (arm: string): string => {
        const output = outputFor(record, arm);
        if (output === undefined || !record.query.expectAbstain) {
          return "—";
        }
        return abstained(output) ? "yes" : `no (${String(output.items.length)} items)`;
      };
      return `| ${record.query.id} | ${record.query.group} | ${String(record.query.gold.length)} | ${cell("A")} | ${cell(
        "B",
      )} | ${cell("C")} | ${relationCell("A")} | ${relationCell("B")} | ${relationCell("C")} | ${abstainCell(
        "A",
      )} | ${abstainCell("B")} | ${abstainCell("C")} |`;
    })
    .join("\n");

  const losses: string[] = [];
  for (const record of records) {
    if (record.query.gold.length === 0) {
      continue;
    }
    const a = record.scores["A"];
    const b = record.scores["B"];
    const c = record.scores["C"];
    if (a === undefined || b === undefined || c === undefined) {
      continue;
    }
    const bestBaseline = Math.max(b.ranges.recallAt10, a.ranges.recallAt10);
    if (c.ranges.recallAt10 >= bestBaseline) {
      continue;
    }
    losses.push(
      `| ${record.query.id} | ${record.query.group} | ${number(a.ranges.recallAt10)} | ${number(
        b.ranges.recallAt10,
      )} | ${number(c.ranges.recallAt10)} | ${number(c.ranges.precisionAt10)} |`,
    );
  }
  const ties = records
    .filter((record) => record.query.gold.length > 0)
    .filter((record) => {
      const a = record.scores["A"];
      const b = record.scores["B"];
      const c = record.scores["C"];
      if (a === undefined || b === undefined || c === undefined) {
        return false;
      }
      return c.ranges.recallAt10 === Math.max(a.ranges.recallAt10, b.ranges.recallAt10);
    })
    .map((record) => record.query.id);

  const coldRows: string[] = [];
  for (const record of records) {
    if (record.query.gold.length === 0) {
      continue;
    }
    const coldC = record.cold.find((output) => output.arm === "C");
    const warmC = record.warm.find((output) => output.arm === "C");
    if (coldC === undefined || warmC === undefined) {
      continue;
    }
    const coldScore = scoreQuery(coldC.items, record.query.gold, BUDGET_TOKENS);
    const warmScore = record.scores["C"];
    if (warmScore === undefined) {
      continue;
    }
    if (coldScore.ranges.recallAt10 === warmScore.ranges.recallAt10) {
      continue;
    }
    coldRows.push(
      `| ${record.query.id} | ${number(coldScore.files.recallAt10)}/${number(coldScore.ranges.recallAt10)} | ${number(
        warmScore.files.recallAt10,
      )}/${number(warmScore.ranges.recallAt10)} | ${String(coldC.candidates)} | ${
        coldC.failures.slice(0, 3).join("; ") || "none"
      } |`,
    );
  }

  const markdown = [
    "# Stage A retrieval results",
    "",
    `- Generated: ${new Date().toISOString()}`,
    `- Node: ${environment.node}; platform: ${environment.platform}`,
    `- codegraph: ${environment.codegraph}`,
    `- ripgrep: ${environment.ripgrep}`,
    `- git: ${environment.git}`,
    `- fixture sha256: ${fixtureDigest()}`,
    `- gold sha256: ${goldDigest()}`,
    `- held-out sha256: ${heldoutDigest()}`,
    `- corpus: ${args.group}`,
    `- token budget: ${String(BUDGET_TOKENS)} estimated tokens (bytes/4) per arm and query`,
    `- warm runs per query per arm: ${String(args.warm)}; cold index builds: ${String(coldIndexBuilds)}`,
    `- runner wall time: ${String(Math.round(wallMs / 1000))} s`,
    "",
    "## Arm comparison",
    "",
    armTable(summaries),
    "## Textual baseline, both term extractions (A/identifier and A/literal, no oracle)",
    "",
    armTable(extractionSummaries),
    "## Per-query appendix",
    "",
    "Cells are `file recall@10 / range recall@10`; relation cells are `precision (correct/returned)`; `A` is the oracle-selected best of the two textual extractions.",
    "",
    "| Query | Group | Gold ranges | A | B | C | rel P A | rel P B | rel P C | abstain A | abstain B | abstain C |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    perQuery,
    "## Where explore loses against the better baseline (range recall@10)",
    "",
    losses.length === 0
      ? "None: explore matched or beat the better baseline on every gold query."
      : `| Query | Group | A | B | C | C precision@10 |\n| --- | --- | --- | --- | --- | --- |\n${losses.join("\n")}`,
    "",
    `Ties with the better baseline on range recall@10: ${ties.length === 0 ? "none" : ties.join(", ")}`,
    "",
    "## Determinism and strata",
    "",
    `- Cold and warm evidence differed for: ${coldWarmDiffs.length === 0 ? "no query" : coldWarmDiffs.map((record) => record.query.id).join(", ")}`,
    "",
    "### Cold stratum, explore arm (first call on an unindexed copy)",
    "",
    coldRows.length === 0
      ? "Cold and warm recall were identical for every gold query."
      : `| Query | cold file/range R@10 | warm file/range R@10 | cold candidates | cold limitations |\n| --- | --- | --- | --- | --- |\n${coldRows.join("\n")}`,
    "",
    `- Warm runs of the graph arms that were not item-identical across repetitions: ${
      nondeterministic.length === 0 ? "none" : nondeterministic.map((record) => record.query.id).join(", ")
    }`,
    `- Textual baseline repetitions that differed in item order: ${String(textualVariant.length)} of ${String(
      records.length,
    )} queries (largest range recall@10 spread: ${String(maxTextualSpread)}). Arm A is scored as the mean over its repetitions for this reason.`,
    "",
    `- Provider or command failures observed: ${
      providerFailures.size === 0
        ? "none"
        : [...providerFailures.entries()].map(([key, count]) => `${key} (${String(count)})`).join(", ")
    }`,
    "",
  ].join("\n");

  writeFileSync(join(args.out, "results.jsonl"), `${jsonl}\n`);
  writeFileSync(join(args.out, "report.md"), markdown);
  writeFileSync(
    join(args.out, "manifest.json"),
    `${JSON.stringify(
      { environment, fixtureDigest: fixtureDigest(), goldDigest: goldDigest(), heldoutDigest: heldoutDigest(), corpus: args.group, wallMs, queries: queries.length, warmRunsPerQuery: args.warm },
      null,
      2,
    )}\n`,
  );

  process.stdout.write(markdown);
  process.stdout.write(`\nwrote ${join(args.out, "results.jsonl")} and ${join(args.out, "report.md")}\n`);
  process.stdout.write(`temp fixture copies removed: ${String(created.length)}\n`);
}

await main();
