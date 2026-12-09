/**
 * The one bounded gather of a scoped task prefetch (E03).
 *
 * It reads the names a task text carries, asks the textual provider for the symbols among them,
 * and hands the outcomes to {@link composePrefetchEvidence}. Nothing else happens here: no index
 * is created, no file is written, and no structural provider is asked.
 *
 * The structural provider is deliberately not used. Its one automatic write is the index creation
 * `explore` owns, and a hook that runs before a turn may not spend it; a symbol lookup is therefore
 * a literal text search, which still reports the exact lines the name occurs on.
 *
 * Bounds: `maxQueries` provider queries in total, at most `maxCandidates` candidates each, all
 * inside one wall clock (`deadlineMs`, further capped by the caller's request deadline) and the
 * caller's abort signal. A query that fails, times out or is denied is a reported failure, never a
 * silent empty result: "nothing matched" and "the gather could not run" stay distinguishable.
 */

import type { TextSearchProvider } from "../../../contracts/ports.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import type { ExploreResult } from "../../../contracts/tools.ts";
import { retrieveExploration } from "../retrieval/retrieve.ts";
import { mergePrefetchCaps, type PrefetchCaps } from "./caps.ts";
import { composePrefetchEvidence, type PrefetchEvidenceItem } from "./evidence.ts";
import { extractPrefetchNames } from "./extract.ts";

export type PrefetchGatherStatus = "found" | "nothing-named" | "path-only" | "empty" | "weak" | "failed";

export interface PrefetchGatherResult {
  readonly status: PrefetchGatherStatus;
  /** Published locations; empty unless the status is `found`. */
  readonly items: readonly PrefetchEvidenceItem[];
  /** Provider queries this gather spent. */
  readonly queries: number;
  /** Bytes of the published block; zero unless the status is `found`. */
  readonly bytes: number;
  /** The block to append; present exactly when the status is `found`. */
  readonly text?: string;
  /** Why nothing was published, or what failed, in this module's own words. */
  readonly reason?: string;
}

export interface PrefetchGatherDeps {
  /** The textual provider the arm may ask; absent means the arm cannot run at all. */
  readonly textual?: TextSearchProvider;
  readonly caps?: Partial<PrefetchCaps>;
  /** Injected clock for the arm's wall clock; defaults to `Date.now`. */
  readonly now?: () => number;
}

export interface PrefetchGatherRequest {
  /** The user prompt that started the task. */
  readonly taskText: string;
  /** The caller's request context: scope, role, profile, deadline and cancellation. */
  readonly ctx: RequestContext;
}

/** An arm that could not run at all, reported as a failure rather than as empty evidence. */
export function prefetchFailure(reason: string): PrefetchGatherResult {
  return { status: "failed", items: [], queries: 0, bytes: 0, reason };
}

function empty(queries: number): PrefetchGatherResult {
  return { status: "empty", items: [], queries, bytes: 0 };
}

/** The outcome of one query, when it answered at all. */
function answered(result: ExploreResult): boolean {
  return result.outcome === "found" || result.outcome === "empty";
}

/**
 * A provider that could not answer is a failure of the arm, not an empty result. The pipeline
 * reports it as a provider state beside an empty answer, so it is read from there.
 */
function providerFailure(result: ExploreResult): string | undefined {
  for (const provider of result.coverage.providers) {
    const broken =
      provider.status === "failed" ||
      provider.status === "unavailable" ||
      provider.status === "denied" ||
      provider.status === "timeout";
    if (!broken) {
      continue;
    }
    const detail = provider.detail === undefined ? "" : `: ${provider.detail}`;
    return `${provider.name} is ${provider.status}${detail}`;
  }
  return undefined;
}

function failureOf(result: ExploreResult): string {
  const message = result.message === undefined ? "" : `: ${result.message}`;
  return `the lookup ended with "${result.outcome}"${message}`;
}

/**
 * Gathers the evidence one task may prefetch. It never throws: a provider failure, an exhausted
 * budget or a cancellation is a `failed` result with the reason it happened.
 */
export async function gatherPrefetch(
  request: PrefetchGatherRequest,
  deps: PrefetchGatherDeps = {},
): Promise<PrefetchGatherResult> {
  const caps = mergePrefetchCaps(deps.caps);
  const now = deps.now ?? Date.now;
  const names = extractPrefetchNames(request.taskText, caps);

  if (names.paths.length === 0 && names.symbols.length === 0) {
    return {
      status: "nothing-named",
      items: [],
      queries: 0,
      bytes: 0,
      reason: "the task names no path or symbol",
    };
  }
  if (names.symbols.length === 0) {
    return {
      status: "path-only",
      items: [],
      queries: 0,
      bytes: 0,
      reason: "the task names only paths; a path on its own is something the model can read itself",
    };
  }
  if (deps.textual === undefined) {
    return prefetchFailure("no textual provider is composed, so the named symbols cannot be looked up");
  }

  const textual = deps.textual;
  const budget = Math.min(caps.deadlineMs, request.ctx.deadlineMs);
  const deadlineAt = now() + budget;
  const results: ExploreResult[] = [];
  let queries = 0;
  let failed: string | undefined;

  for (const symbol of names.symbols.slice(0, caps.maxQueries)) {
    if (request.ctx.signal.aborted) {
      failed = "the prefetch was cancelled before the next query";
      break;
    }
    const remaining = deadlineAt - now();
    if (remaining <= 0) {
      failed = `the prefetch did not finish inside ${String(budget)} ms`;
      break;
    }
    queries += 1;
    try {
      const result = await retrieveExploration(
        { query: symbol, ctx: { ...request.ctx, deadlineMs: Math.max(1, remaining) } },
        {
          textual,
          now,
          budgets: {
            initialCandidates: caps.maxCandidates,
            // The pipeline hands over what it found, bounded by the candidate cap; the one publish
            // bound is the arm's `maxItems`, applied where the block is rendered.
            maxItems: caps.maxCandidates,
            perGroupLimit: caps.maxCandidates,
            // The block carries locations, never source text, and expansion belongs to `explore`.
            snippetMaxItems: 0,
            expansionTargets: 0,
            expansionLimit: 0,
            deadlineMs: caps.deadlineMs,
          },
        },
      );
      if (answered(result)) {
        if (result.outcome === "found") {
          results.push(result);
          continue;
        }
        // An empty answer from a provider that could not run is a failed gather, not silence.
        const broken = providerFailure(result);
        if (broken === undefined) {
          results.push(result);
          continue;
        }
        failed = broken;
        break;
      }
      failed = failureOf(result);
      // A denial, a cancellation, a failure or a spent budget has nothing left to give.
      break;
    } catch (error) {
      failed = `the prefetch failed: ${error instanceof Error ? error.message : String(error)}`;
      break;
    }
  }

  if (results.length === 0) {
    return failed === undefined ? empty(queries) : { ...prefetchFailure(failed), queries };
  }
  const evidence = composePrefetchEvidence(results, names, caps);
  if (evidence.status === "found") {
    return {
      status: "found",
      items: evidence.items,
      queries,
      bytes: evidence.bytes,
      ...(evidence.text === undefined ? {} : { text: evidence.text }),
    };
  }
  return {
    status: evidence.status,
    items: [],
    queries,
    bytes: 0,
    ...(evidence.reason === undefined ? {} : { reason: evidence.reason }),
  };
}
