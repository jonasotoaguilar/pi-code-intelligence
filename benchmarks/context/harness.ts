/**
 * Offline slice-0 harness: drives the lib-only `buildContext` facade
 * (`createContextEngine`) with the deterministic lexical provider over each
 * case's files, then scores the delivered bundle against gold.
 *
 * Only the code-evidence source is injected; knowledge/project/static
 * sources are absent, so those sections report `unavailable` honestly in
 * every bundle (they are not measured wins or losses). No network, no
 * model, no CIE index, no production wiring: this measures the facade +
 * lexical provider composition only, and the report says so.
 */

import { performance } from "node:perf_hooks";

import { createContextEngine, type CodeEvidenceProvider, type ContextBundle } from "../../lib/intelligence/context/engine.ts";
import type { ContextCase } from "./corpus.ts";
import { aggregateStratum, scoreCase, stratify, type CaseScore, type StratumScore } from "./metrics.ts";
import { lexicalCodeProvider } from "./provider.ts";

export interface CaseResult {
  readonly case: ContextCase;
  readonly score: CaseScore;
  readonly bundle: ContextBundle;
}

export interface EvalSummary {
  readonly results: readonly CaseResult[];
  readonly total: StratumScore;
  readonly byLanguage: ReadonlyMap<string, StratumScore>;
  readonly byFamily: ReadonlyMap<string, StratumScore>;
  readonly byTier: ReadonlyMap<string, StratumScore>;
  readonly byCorpus: ReadonlyMap<string, StratumScore>;
}

export interface RunOptions {
  /** Provider override for tests (e.g. a duplicate/stale fake). */
  readonly providerFor?: (testCase: ContextCase) => CodeEvidenceProvider;
  /** Clock override for deterministic latency in tests. */
  readonly now?: () => number;
  readonly role?: string;
}

export async function runCase(testCase: ContextCase, options: RunOptions = {}): Promise<CaseResult> {
  const provider = options.providerFor?.(testCase) ?? lexicalCodeProvider(testCase.files, { revision: testCase.repoLabel });
  const engine = createContextEngine({ codeEvidence: provider });
  const now = options.now ?? ((): number => performance.now());
  const started = now();
  const bundle = await engine.buildContext({
    query: testCase.query,
    kind: testCase.kind,
    ...(options.role === undefined ? {} : { role: options.role }),
  });
  const latencyMs = Math.max(0, now() - started);
  const score = scoreCase({
    id: testCase.id,
    gold: testCase.gold,
    goldUsed: testCase.goldUsed,
    expectAbstain: testCase.expectAbstain,
    bundle,
    latencyMs,
    files: testCase.files,
  });
  return { case: testCase, score, bundle };
}

export async function runContextEval(cases: readonly ContextCase[], options: RunOptions = {}): Promise<EvalSummary> {
  const results: CaseResult[] = [];
  for (const testCase of cases) {
    results.push(await runCase(testCase, options));
  }
  const keyed = results.map((result) => ({
    score: result.score,
    key: {
      language: result.case.language,
      family: result.case.family,
      tier: result.case.tier,
      corpus: result.case.corpus,
    },
  }));
  const total = aggregateStratum(
    { language: "all", family: "all", tier: "all", corpus: "all" },
    results.map((r) => r.score),
  );
  return {
    results,
    total,
    byLanguage: stratify(keyed, (k) => k.language),
    byFamily: stratify(keyed, (k) => k.family),
    byTier: stratify(keyed, (k) => k.tier),
    byCorpus: stratify(keyed, (k) => k.corpus),
  };
}
