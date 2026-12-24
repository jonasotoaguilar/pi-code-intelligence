/**
 * Frozen-baseline markdown rendering for the slice-0 arm.
 *
 * The renderer is pure except for the caller-supplied environment block
 * (date, node, platform, package commit), so unit tests can pin the exact
 * structure and the measured numbers without depending on the machine that
 * renders it. Latency is the only machine-dependent measurement and is
 * labelled as such wherever it appears.
 */

import type { ContextCase, UnmeasuredStratum } from "./corpus.ts";
import type { EvalSummary } from "./harness.ts";
import { fmt, type StratumScore } from "./metrics.ts";

export interface EvalEnvironment {
  readonly generatedAt: string;
  readonly nodeVersion: string;
  readonly platform: string;
  readonly packageCommit: string;
}

function stratumTable(title: string, rows: readonly StratumScore[], label: string): string {
  const lines = [
    `### ${title}`,
    "",
    `| ${label} | n | gold queries | P (micro) | R (micro) | F1 (micro) | P (macro) | R (macro) | F1 (macro) | utilization (proxy) | abstained | mean delivered | mean est. tokens | latency p50 ms | latency p95 ms | duplicated | stale |`,
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const row of rows) {
    const name =
      label === "language" ? row.language : label === "family" ? row.family : label === "tier" ? row.tier : row.corpus;
    lines.push(
      `| ${name} | ${row.n} | ${row.goldQueries} | ${fmt(row.precisionMicro)} | ${fmt(row.recallMicro)} | ${fmt(row.f1Micro)} | ${fmt(row.precisionMacro)} | ${fmt(row.recallMacro)} | ${fmt(row.f1Macro)} | ${fmt(row.utilization)} | ${row.abstentionCorrect}/${row.abstentionQueries} | ${fmt(row.meanDelivered, 2)} | ${fmt(row.meanEstimatedTokens, 1)} | ${fmt(row.latencyP50Ms, 1)} | ${fmt(row.latencyP95Ms, 1)} | ${row.duplicated} | ${row.stale} |`,
    );
  }
  return lines.join("\n");
}

export function renderBaselineReport(
  summary: EvalSummary,
  cases: readonly ContextCase[],
  unmeasured: readonly UnmeasuredStratum[],
  env: EvalEnvironment,
): string {
  const total = summary.total;
  const languages = [...summary.byLanguage.values()].sort((a, b) => (a.language < b.language ? -1 : 1));
  const families = [...summary.byFamily.values()];
  const tiers = [...summary.byTier.values()];
  const corpora = [...summary.byCorpus.values()];
  const measuredLanguages = [...new Set(cases.map((c) => c.language))].sort();
  const perCase = summary.results
    .map(
      (r) =>
        `| ${r.case.corpus} | ${r.case.id} | ${r.case.language} | ${r.case.tier} | ${r.score.delivered} | ${r.score.goldTotal} | ${fmt(r.score.precision)} | ${fmt(r.score.recall)} | ${fmt(r.score.f1)} | ${r.score.abstention} | ${r.score.estimatedTokens} | ${fmt(r.score.latencyMs, 1)} | ${r.score.duplicated} | ${r.score.stale} |`,
    )
    .join("\n");

  return `# buildContext offline baseline (context-engine slice 0, frozen)

- Generated: ${env.generatedAt}
- Node: ${env.nodeVersion} · Platform: ${env.platform} · Package commit: ${env.packageCommit}
- Arm: lib-only \`buildContext\` facade (\`createContextEngine\`) fed by a deterministic offline lexical provider (benchmark-only, \`benchmarks/context/provider.ts\`). No network, no model, no CIE index, no production wiring. Knowledge/project/static sources are absent and report \`unavailable\`; they are not measured.
- Cases: n=${cases.length} (gold-bearing=${total.goldQueries}, abstention=${total.abstentionQueries}). Corpora: Stage-A retrieval gold (pinned + held-out, \`retrieval-repo\`), CIE embedded gold (arkts/razor/cfml/cfscript/cfquery/cobol/objc), polyglot fixture (\`multilingual-repo\`: TypeScript + JSON + Markdown es/pt/ja).
- Measured languages: ${measuredLanguages.join(", ")}.
- Tokens are bytes/4 estimates of the delivered evidence JSON, not billed cost. Latency is wall-clock on the generating machine and is not comparable across machines. Utilization is a delivered∩goldUsed proxy, not an observed agent trace (see Limitations).

## Headline (aggregate is reported only alongside the strata below)

| n | gold queries | P micro | R micro | F1 micro | P macro | R macro | F1 macro | utilization (proxy) | abstained | mean est. tokens | duplicated | stale |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| ${total.n} | ${total.goldQueries} | ${fmt(total.precisionMicro)} | ${fmt(total.recallMicro)} | ${fmt(total.f1Micro)} | ${fmt(total.precisionMacro)} | ${fmt(total.recallMacro)} | ${fmt(total.f1Macro)} | ${fmt(total.utilization)} | ${total.abstentionCorrect}/${total.abstentionQueries} | ${fmt(total.meanEstimatedTokens, 1)} | ${total.duplicated} | ${total.stale} |

## Stratified metrics (§9)

${stratumTable("By language", languages, "language")}

${stratumTable("By language family", families, "family")}

${stratumTable("By grammar tier", tiers, "tier")}

${stratumTable("By corpus", corpora, "corpus")}

## Per-case results

| corpus | case | language | tier | delivered | gold | precision | recall | F1 | abstention | est. tokens | latency ms | duplicated | stale |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |
${perCase}

## Unmeasured strata (no claim made)

These strata have no committed corpus in this arm, or cannot be observed offline. \`unmeasured\` is a statement about evidence, not a result.

| stratum | reason |
| --- | --- |
${unmeasured.map((u) => `| ${u.stratum} | ${u.reason} |`).join("\n")}

## Limitations — no claims beyond this evidence

- This baseline measures the lib-only facade composed with a lexical text provider. It does **not** measure production CIE/search quality, any live agent outcome, adoption, or billed cost: those are unmeasured above.
- The lexical provider emits \`inferred\` text-match evidence for every language. Tier labels describe the corpus language's CIE grammar tier; they do not upgrade lexical hits to verified syntax.
- Precision/recall are range-overlap scores against gold definitions/ranges for locate-style queries (plus the Stage-A gold ranges). Impact/flow gold relations beyond ranges are not scored here.
- Latency is single-machine wall-clock for an in-memory scan; cold/warm index behaviour is unmeasured.
- Utilization here is delivered∩goldUsed (goldUse proxy). Explored-vs-utilized with a real agent is unmeasured.
- Frozen numbers: re-running \`node benchmarks/context/run.ts\` on the same commit reproduces every precision/recall/F1/abstention/token figure exactly (the provider is deterministic); latency may differ. A change in the figures below requires a new baseline, not an edit in place.
`;
}

export function summaryToJson(summary: EvalSummary, env: EvalEnvironment): unknown {
  const strip = (row: StratumScore) => ({ ...row });
  return {
    environment: env,
    total: strip(summary.total),
    byLanguage: [...summary.byLanguage.values()].map(strip),
    byFamily: [...summary.byFamily.values()].map(strip),
    byTier: [...summary.byTier.values()].map(strip),
    byCorpus: [...summary.byCorpus.values()].map(strip),
    cases: summary.results.map((r) => ({
      id: r.case.id,
      corpus: r.case.corpus,
      language: r.case.language,
      family: r.case.family,
      tier: r.case.tier,
      query: r.case.query,
      score: r.score,
    })),
  };
}
