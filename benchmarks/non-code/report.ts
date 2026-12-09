import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { aggregate, type Aggregate } from "./metrics.ts";
import { FIXTURE_CLASSES, type FixtureClass, type LeadKind, type QueryMeasurement, type RunRecord } from "./types.ts";

/**
 * Markdown report of one non-code measurement run.
 *
 * Pure: it reads a `RunRecord` and returns markdown, so the committed report is generated from a
 * run's own results and a unit test can render a known record without touching a provider. Every
 * number below is computed here from the per-query measurements; nothing is transcribed by hand.
 */

function num(value: number, digits = 2): string {
  return value.toFixed(digits);
}

function ratio(found: number, total: number): string {
  return `${String(found)}/${String(total)}`;
}

function classTable(record: RunRecord): string {
  const header =
    "| Fixture class | queries | R@5 | R@10 | P@10 | span accuracy | required coverage | expected-kind lead | withheld | redundancy | knowledge calls | structural | textual | p50 ms | est. tokens |\n" +
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n";
  const rows = FIXTURE_CLASSES.map((fixtureClass: FixtureClass) => {
    const measurements = record.queries.filter((query) => query.fixtureClass === fixtureClass);
    if (measurements.length === 0) {
      return `| ${fixtureClass} | 0 | — | — | — | — | — | — | — | — | — | — | — | — | — |`;
    }
    const summary = aggregate(measurements);
    const scored = summary.goldQueries > 0;
    const cell = (value: number): string => (scored ? num(value) : "—");
    return `| ${fixtureClass} | ${String(summary.queries)} | ${cell(summary.recallAt5)} | ${cell(
      summary.recallAt10,
    )} | ${cell(summary.precisionAt10)} | ${cell(summary.spanAccuracy)} | ${cell(
      summary.requiredCoverage,
    )} | ${
      summary.routedQueries === 0
        ? "—"
        : `${num(summary.routingPrecision)} (${ratio(summary.routedQueries, summary.queries)})`
    } | ${ratio(summary.withheldCorrect, summary.withheldTotal)} | ${num(summary.redundancy)} | ${String(
      summary.knowledgeCalls,
    )} | ${String(summary.structuralCalls)} | ${String(summary.textualCalls)} | ${num(
      summary.latencyP50,
      0,
    )} | ${num(summary.estimatedTokens, 0)} |`;
  });
  return `${header}${rows.join("\n")}\n`;
}

function kindTable(record: RunRecord): string {
  const header =
    "| Expected kind | queries | R@10 | span accuracy | required coverage | expected-kind lead | p50 ms | knowledge calls/query |\n" +
    "| --- | --- | --- | --- | --- | --- | --- | --- |\n";
  const kinds: LeadKind[] = ["code", "docs", "config"];
  const rows = kinds.map((kind) => {
    const measurements = record.queries.filter((query) => expectedKindOf(query) === kind);
    if (measurements.length === 0) {
      return `| ${kind} | 0 | — | — | — | — | — | — |`;
    }
    const summary = aggregate(measurements);
    const scored = summary.goldQueries > 0;
    const cell = (value: number): string => (scored ? num(value) : "—");
    return `| ${kind} | ${String(summary.queries)} | ${cell(summary.recallAt10)} | ${cell(
      summary.spanAccuracy,
    )} | ${cell(summary.requiredCoverage)} | ${num(summary.routingPrecision)} | ${num(
      summary.latencyP50,
      0,
    )} | ${num(summary.knowledgeCalls / summary.queries)} |`;
  });
  return `${header}${rows.join("\n")}\n`;
}

/** The expected kind is recorded in the score, which is where the report reads it from. */
function expectedKindOf(query: QueryMeasurement): LeadKind {
  return query.scores.routing.expected;
}

function queryTable(record: RunRecord): string {
  const header =
    "| Query | class | expected kind | kinds asked | items | R@10 | span | required | lead | expected lead | abstain | extraction states | knowledge calls (discover/docs/config) |\n" +
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n";
  const rows = record.queries.map((query) => {
    const score = query.scores;
    const abstain = score.abstention === "not-applicable" ? "—" : score.abstention;
    const asked = query.calls.kinds.length === 0 ? "—" : query.calls.kinds.join("+");
    return `| ${query.id} | ${query.fixtureClass} | ${score.routing.expected} | ${asked} | ${String(
      score.returnedItems,
    )} | ${num(score.recallAt10)} | ${num(score.spanAccuracy)} | ${ratio(score.requiredFound, score.requiredTotal)} | ${
      score.routing.lead ?? "—"
    } | ${score.routing.leadsExpected ? "yes" : "no"} | ${abstain} | ${
      score.extractionStates.join(", ") || "—"
    } | ${String(query.calls.knowledgeDiscover)}/${String(query.calls.knowledgeDocs)}/${String(query.calls.knowledgeConfig)} |`;
  });
  return `${header}${rows.join("\n")}\n`;
}

function mutationTable(record: RunRecord): string {
  if (record.mutations.length === 0) {
    return "No worktree-mutation check ran.\n";
  }
  const header = "| Check | Query | Mutation | Passed | Observed |\n| --- | --- | --- | --- | --- |\n";
  const rows = record.mutations.map(
    (check) =>
      `| ${check.id} | \`${check.query}\` | ${check.mutation} | ${check.passed ? "yes" : "**no**"} | ${check.detail} |`,
  );
  return `${header}${rows.join("\n")}\n`;
}

function parserTable(record: RunRecord): string {
  if (record.parser.length === 0) {
    return "No parser-failure check ran.\n";
  }
  const header =
    "| Check | Malformed file | Typed failure reported | Whole-document lines only | Passed | Observed |\n| --- | --- | --- | --- | --- | --- |\n";
  const rows = record.parser.map(
    (check) =>
      `| ${check.id} | ${check.file} | ${check.typed ? "yes" : "no"} | ${check.wholeFileOnly ? "yes" : "no"} | ${
        check.passed ? "yes" : "**no**"
      } | ${check.detail} |`,
  );
  return `${header}${rows.join("\n")}\n`;
}

/** Statements the run's own numbers support, computed rather than transcribed. */
function findings(record: RunRecord): string {
  const lines: string[] = [];
  const missed = record.queries.filter(
    (query) => query.scores.requiredTotal > 0 && query.scores.requiredFound < query.scores.requiredTotal,
  );
  lines.push(
    missed.length === 0
      ? "- Every query's required evidence was inside the shared budget."
      : `- Required evidence was missing for ${String(missed.length)} of ${String(
          record.queries.length,
        )} queries: ${missed.map((query) => `${query.id} (${ratio(query.scores.requiredFound, query.scores.requiredTotal)})`).join(", ")}.`,
  );

  const decoys = record.queries.filter((query) => query.scores.decoyLeads);
  lines.push(
    decoys.length === 0
      ? "- No declared decoy file led an answer."
      : `- A declared decoy led the answer for: ${decoys.map((query) => query.id).join(", ")}.`,
  );

  const knowledgeItems = record.queries.flatMap((query) =>
    query.items.filter((item) => item.provider === "knowledge"),
  );
  const knowledgeLines = [...new Set(knowledgeItems.map((item) => String(item.endLine - item.startLine + 1)))];
  lines.push(
    `- Returned knowledge items: ${String(knowledgeItems.length)}${
      knowledgeItems.length === 0 ? "" : `, spanning ${knowledgeLines.join(", ")} lines`
    }; span accuracy counts only a byte-exact range, so a whole-document item counts only when the gold range is that whole document.`,
  );

  const withheldQueries = record.queries.filter((query) => query.scores.routing.expected === "code" && !query.scores.routing.nonCodeNeeded);
  const withheldCorrect = withheldQueries.filter((query) => query.scores.routing.withheld);
  lines.push(
    `- Code-only queries that received no non-code evidence: ${ratio(withheldCorrect.length, withheldQueries.length)}.`,
  );

  const unrouted = record.queries.filter(
    (query) => query.scores.routing.nonCodeNeeded && !query.scores.routing.nonCodeRetrieved,
  );
  lines.push(
    unrouted.length === 0
      ? "- Every query that needed non-code evidence received some."
      : `- Queries that needed non-code evidence and received none: ${unrouted.map((query) => query.id).join(", ")}.`,
  );

  const noKnowledgeCall = record.queries.filter(
    (query) => query.scores.routing.nonCodeNeeded && query.calls.knowledgeDiscover === 0,
  );
  lines.push(
    noKnowledgeCall.length === 0
      ? "- Every query with non-code gold asked the knowledge provider."
      : `- Queries with non-code gold that never asked the knowledge provider: ${noKnowledgeCall
          .map((query) => `${query.id} (asked: ${query.calls.kinds.join("+") || "nothing"})`)
          .join(", ")}.`,
  );

  const failures = record.queries.filter((query) => query.scores.extractionStates.length > 0);
  lines.push(
    failures.length === 0
      ? "- No extraction state was reported by any call."
      : `- Extraction states observed: ${failures
          .map((query) => `${query.id}: ${query.scores.extractionStates.join("+")}`)
          .join("; ")}.`,
  );

  // Defensive: this number only ever appears when an invariant is broken, and it is never hidden.
  lines.push(`- Fabricated spans (a range that does not exist in the copy): ${String(summaryFabricated(record))}.`);
  return lines.join("\n");
}

function summaryFabricated(record: RunRecord): number {
  return record.queries.reduce((sum, query) => sum + query.scores.fabricatedBytes, 0);
}

/**
 * A finding a earlier recorded run stated. Each one is re-checked against this run's own numbers,
 * so a finding the corpus no longer shows is stated as resolved and one that still shows is stated
 * as open beside what this run observed. A finding is never dropped because the numbers moved.
 */
interface CarriedFinding {
  /** The earlier statement, quoted from the recorded run. */
  readonly statement: string;
  readonly query: string;
  readonly resolved: (query: QueryMeasurement) => boolean;
  readonly observed: (query: QueryMeasurement) => string;
}

const CARRIED_FINDINGS: readonly CarriedFinding[] = [
  {
    statement: "Required evidence was missing for nc08-adversarial-readme-crowding (0/1).",
    query: "nc08-adversarial-readme-crowding",
    resolved: (query) => query.scores.requiredTotal > 0 && query.scores.requiredFound === query.scores.requiredTotal,
    observed: (query) =>
      `required evidence ${ratio(query.scores.requiredFound, query.scores.requiredTotal)} inside the budget`,
  },
  {
    statement: "A declared decoy led the answer for: nc08-adversarial-readme-crowding.",
    query: "nc08-adversarial-readme-crowding",
    resolved: (query) => !query.scores.decoyLeads,
    observed: (query) =>
      `${query.scores.decoyLeads ? "a declared decoy" : "no declared decoy"} leads the answer (lead: ${
        query.scores.routing.lead ?? "nothing"
      })`,
  },
  {
    statement:
      "nc08-adversarial-readme-crowding was reported candidate-limited while its required evidence was missing.",
    query: "nc08-adversarial-readme-crowding",
    resolved: (query) => query.scores.requiredTotal > 0 && query.scores.requiredFound === query.scores.requiredTotal,
    observed: (query) =>
      `extraction states ${query.scores.extractionStates.join(", ") || "none"}; required evidence ${ratio(
        query.scores.requiredFound,
        query.scores.requiredTotal,
      )}`,
  },
  {
    statement:
      "Queries with non-code gold that never asked the knowledge provider: nc13-multilingual-spanish-key-path (asked: nothing), nc15-multilingual-japanese-prose (asked: nothing).",
    query: "nc13-multilingual-spanish-key-path",
    resolved: (query) => query.calls.knowledgeDiscover > 0,
    observed: (query) =>
      `asked ${query.calls.kinds.join("+") || "nothing"}; ${String(query.calls.knowledgeDiscover)} discovery call(s)`,
  },
  {
    statement:
      "Queries with non-code gold that never asked the knowledge provider: nc13-multilingual-spanish-key-path (asked: nothing), nc15-multilingual-japanese-prose (asked: nothing).",
    query: "nc15-multilingual-japanese-prose",
    resolved: (query) => query.calls.knowledgeDiscover > 0,
    observed: (query) =>
      `asked ${query.calls.kinds.join("+") || "nothing"}; ${String(query.calls.knowledgeDiscover)} discovery call(s)`,
  },
  {
    statement:
      "Required evidence was missing for nc15-multilingual-japanese-prose (0/1), and it received no non-code evidence.",
    query: "nc15-multilingual-japanese-prose",
    resolved: (query) =>
      query.scores.requiredTotal > 0 &&
      query.scores.requiredFound === query.scores.requiredTotal &&
      query.scores.routing.nonCodeRetrieved,
    observed: (query) =>
      `required evidence ${ratio(query.scores.requiredFound, query.scores.requiredTotal)}; non-code evidence ${
        query.scores.routing.nonCodeRetrieved ? "yes" : "none"
      }`,
  },
];

/** The earlier findings, each with what this run observed and whether it is resolved or open. */
function carriedTable(record: RunRecord): string {
  const header =
    "| Earlier finding | Query | Observed in this run | Status |\n| --- | --- | --- | --- |\n";
  const rows = CARRIED_FINDINGS.map((finding) => {
    const query = record.queries.find((measurement) => measurement.id === finding.query);
    if (query === undefined) {
      return `| ${finding.statement} | ${finding.query} | the query was not measured in this run | not measured |`;
    }
    const status = finding.resolved(query) ? "resolved" : "open";
    return `| ${finding.statement} | ${finding.query} | ${finding.observed(query)} | ${status} |`;
  });
  return `${header}${rows.join("\n")}\n`;
}

function total(record: RunRecord): Aggregate {
  return aggregate(record.queries);
}

export function renderReport(record: RunRecord): string {
  const { manifest } = record;
  const overall = total(record);
  return [
    "# Non-code retrieval (B01, offline half)",
    "",
    "Status: offline measurement of the non-code fixture corpus. No model call, no network, no paid",
    "inference. Every call below ran on a disposable copy of a committed synthetic repository, and the",
    "runner removed every copy it created.",
    "",
    `- Date of the recorded run: ${manifest.generatedAt.slice(0, 10)}`,
    `- Host: Node ${manifest.environment.node}, ${manifest.environment.platform} (${manifest.environment.cpus} CPUs)`,
    `- Package: ${manifest.environment.packageVersion} at commit \`${manifest.environment.packageCommit}\``,
    `- \`codegraph\`: ${manifest.environment.codegraph}`,
    `- ripgrep: ${manifest.environment.ripgrep}`,
    `- git: ${manifest.environment.git}`,
    `- Fixture sha256: \`${manifest.fixtureDigest}\``,
    `- Gold corpus sha256: \`${manifest.goldDigest}\``,
    `- Runner wall time: ${String(Math.round(manifest.wallMs / 1000))} s; fixture copies created and removed: ${String(manifest.fixtureCopies)}`,
    `- CodeGraph index on the indexed copy: ${manifest.indexed ? "yes" : "no"} (${manifest.indexNote})`,
    `- Token budget: ${String(manifest.budgetTokens)} estimated tokens (bytes/4) per call`,
    `- Repetitions per query: ${String(manifest.repeats)}; metrics are scored from the first, and latency is the median of the repetitions`,
    "",
    "## 1. Method",
    "",
    "One `explore` call per query, composed as the Pi adapter composes it while",
    "`features.knowledgeRetrieval` is on: the `createKnowledgeProvider()` instance plus the `content`",
    "selector merged as #23, beside the production structural (`codegraph`) and textual (`ripgrep`)",
    "providers. Provider calls are counted by wrappers inside the runner, so a call count is an",
    "observation and not a re-derivation from the result.",
    "",
    "The corpus is `benchmarks/fixtures/non-code-repo`: a small hand-written service repository (code,",
    "documentation, configuration, a long repetitive reference, an irrelevant README, two malformed",
    "configuration files and Spanish, Portuguese and Japanese pages). Each of the twelve BENCHMARKS",
    "§10.1 fixture classes has at least one pinned query; the gold is the exact evidence, verified",
    "against the committed bytes by `tests/unit/benchmarks/non-code-gold.test.ts`.",
    "",
    "Classes whose gold includes code run on a copy with a CodeGraph index; the other classes run on a",
    "copy that was never indexed, which is the `docs-only` class's stated condition (a documentation",
    "answer with the structural provider uninitialized). The worktree-mutation checks create their own",
    "copies and are listed in §5.",
    "",
    "Metrics, computed per query and then per class (classes are never pooled silently):",
    "",
    "- **recall@k**: section/property-level gold evidence reached in the first `k` returned items, using",
    "  the same overlap rule as the Stage A retrieval report, and `R@5`, `R@10`, `P@10` and MRR come from",
    "  the same helpers (`benchmarks/retrieval/metrics.ts`), not a second metrics path.",
    "- **span accuracy**: returned spans whose file, range and bytes are exactly the annotated bytes,",
    "  divided by returned spans. A near miss is zero, and that is the point of the metric. A query",
    "  that returned no span is not scored here; its abstention outcome covers it.",
    "- **required-evidence coverage**: required gold evidence present inside the shared budget",
    "  (the prefix whose cumulative estimated cost stays inside 2 000 tokens).",
    "- **routing precision**: whether the kind this query needs led the answer; `withheld` reports the",
    "  code-only queries that returned no non-code evidence at all.",
    "- **redundancy**: returned locations that repeat an earlier location, and the repeats whose exact",
    "  bytes appear under a different content kind.",
    "- **provider calls**: structural, textual and knowledge calls per query, with knowledge extraction",
    "  counts split by the content kind the provider classified for the path it extracted.",
    "- **latency**: wall time of the call, including extraction and parsing.",
    "",
    "## 2. Per fixture class",
    "",
    "`routing precision` is the parenthesised count of routed queries over all queries in the class;",
    "`withheld` counts code-only queries that returned no non-code evidence. The `worktree-mutation`",
    "class is measured by the hard checks in §5, not by a scored query, so its row has no queries.",
    "",
    classTable(record),
    "## 3. Per expected content kind",
    "",
    kindTable(record),
    "## 4. Per-query appendix",
    "",
    queryTable(record),
    "## 5. Worktree mutation (hard checks)",
    "",
    mutationTable(record),
    "## 6. Parser failure (hard checks)",
    "",
    parserTable(record),
    "## 7. Hard invariants",
    "",
    `- Fabricated spans: ${String(overall.fabricated)} (must be zero).`,
    `- Worktree-mutation checks passed: ${ratio(record.mutations.filter((check) => check.passed).length, record.mutations.length)}.`,
    `- Parser-failure checks passed: ${ratio(record.parser.filter((check) => check.passed).length, record.parser.length)}.`,
    `- Abstention queries answered correctly: ${ratio(overall.abstainCorrect, overall.abstainTotal)}.`,
    `- Repetition determinism: ${ratio(
      record.queries.filter((query) => query.repeatItemsIdentical).length,
      record.queries.length,
    )} of queries returned identical locations on every repetition.`,
    `- Returned items: ${String(overall.returnedItems)}; byte-exact against gold: ${String(overall.byteExactItems)}; repeated locations: ${String(overall.crossKindRepeats)} across a different kind.`,
    "",
    "## 8. What the run observed",
    "",
    findings(record),
    "",
    "## 9. What this fixture cannot prove",
    "",
    "- **One repository.** A single synthetic repository, hand-written for this measurement. Nothing here",
    "  says how another layout, language, documentation style or configuration format behaves.",
    "- **No model.** No model call ran, so this says nothing about task success, agent behaviour, turns,",
    "  cost or whether an agent would act on the evidence it was given. The live layer that answers that",
    "  is B03a, which needs its own budget and attempt cap and did not run.",
    "- **No statistical claim.** The corpus has the queries listed above, one fixture and one repetition",
    "  set; no confidence interval, significance test or non-inferiority margin applies. Differences of a",
    "  few hundredths between classes are noise.",
    "- **No policy comparison.** Each query pins its own `content` selector; the K0–K3 arms of",
    "  BENCHMARKS §10.2 are a separate, unrun experiment, so this report does not promote `auto` or any",
    "  other default.",
    "- **Whole-document knowledge spans.** The shipped pipeline extracts a knowledge candidate without a",
    "  selector, so a documentation or configuration answer is currently a whole-file span. Section- and",
    "  property-level span accuracy therefore cannot pass for those kinds; the numbers measure the gap,",
    "  and the section-level narrowing (`read section`/`key`, plan item A02) is not delivered.",
    "- **English-only routing vocabulary.** The selector's documentation and configuration word lists are",
    "  English. The multilingual queries measure the signals that do not depend on them (path, extension,",
    "  key shape) and record the ones that do; they do not claim Japanese segmentation, transliteration or",
    "  semantic understanding.",
    "- **Estimates, not bills.** Tokens are `bytes/4` estimates of model-visible output, never tokenizer",
    "  counts and never billed tokens. Latency is one host with warm filesystem caches, not a throughput",
    "  benchmark.",
    "- **Path-shaped slot ordering.** When discovery reports more resources than the extraction budget",
    "  allows, the pool spends its slots on the resources whose own path names a queried term first.",
    "  That rule is what keeps a large README from taking the slot the page that states the budget needs",
    "  (nc08), and it is a proxy, not understanding: a page named after the topic that does not state the",
    "  answer still ranks ahead of one that does.",
    "",
    "## 10. Earlier findings, re-checked",
    "",
    "The findings the previous recorded run reported, re-checked against this run's own numbers instead",
    "of being dropped when the numbers move. `resolved` means this run no longer shows the finding;",
    "`open` means it still does, and the observation column states what this run saw. A query this run",
    "did not measure (`--only`) is reported as `not measured`, never as resolved.",
    "",
    carriedTable(record),
    "",
  ].join("\n");
}

/** Reads a run directory written by `run.ts` back into a record. */
export function readResults(directory: string): RunRecord {
  const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8")) as RunRecord["manifest"];
  const lines = readFileSync(join(directory, "results.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as { readonly type: string } & Record<string, unknown>);
  const queries: QueryMeasurement[] = [];
  const mutations: Array<RunRecord["mutations"][number]> = [];
  const parser: Array<RunRecord["parser"][number]> = [];
  for (const line of lines) {
    if (line.type === "query") {
      queries.push(line as unknown as QueryMeasurement);
      continue;
    }
    if (line.type === "mutation") {
      mutations.push(line as unknown as RunRecord["mutations"][number]);
      continue;
    }
    if (line.type === "parser") {
      parser.push(line as unknown as RunRecord["parser"][number]);
    }
  }
  return { manifest, queries, mutations, parser };
}

/** Writes the markdown for one record, and returns it so a caller can print it. */
export function writeReport(record: RunRecord, target: string): string {
  const markdown = renderReport(record);
  writeFileSync(target, markdown);
  return markdown;
}

/** Re-renders the report of a finished run: `node benchmarks/non-code/report.ts --results <dir>`. */
async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let results: string | undefined;
  let out: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = argv[index + 1];
    if (arg === "--results" && value !== undefined) {
      results = value;
      index += 1;
      continue;
    }
    if (arg === "--out" && value !== undefined) {
      out = value;
      index += 1;
    }
  }
  if (results === undefined) {
    throw new Error("usage: node benchmarks/non-code/report.ts --results <run-dir> [--out <report.md>]");
  }
  const record = readResults(results);
  if (out === undefined) {
    process.stdout.write(renderReport(record));
    return;
  }
  writeReport(record, out);
  process.stdout.write(`wrote ${out}\n`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
