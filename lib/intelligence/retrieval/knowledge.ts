import type { Evidence, ResourceCandidate } from "../../../contracts/evidence.ts";
import type { KnowledgeProvider } from "../../../contracts/ports.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import type { ExploreProviderReport, ExploreProviderStatus } from "../../../contracts/tools.ts";
import type { ExploreBudgets } from "./budgets.ts";
import { KNOWLEDGE_PROVIDER_NAME, contentKindLabel, type ContentRouting } from "./routing.ts";

/**
 * The knowledge candidate pool of one `explore` call (plan §4 A01 extension, E-13).
 *
 * Discovery is asked for the query's terms and the selected kinds; every purchased candidate is
 * extracted from current bytes by the provider, and only a verified unit becomes evidence. The pool
 * keeps each provider state as its own coverage limit: a cut, unsupported, stale or timed-out
 * extraction is reported next to the candidate it concerns, never served as a claim and never
 * collapsed into a silent no-match. Nothing here ranks or fuses: the pipeline does that once, with
 * the pool as one more ranked input.
 */

export interface KnowledgePool {
  readonly items: readonly Evidence[];
  readonly limits: readonly string[];
  readonly unresolved: readonly string[];
  /** The pool's own explanation of its state, never the routing summary that precedes it. */
  readonly detail?: string;
  readonly report: ExploreProviderReport;
}

export type KnowledgePoolResult =
  | { readonly status: "cancelled" }
  | { readonly status: "done"; readonly pool: KnowledgePool };

export interface KnowledgePoolRequest {
  readonly provider: KnowledgeProvider;
  readonly routing: ContentRouting;
  readonly ctx: RequestContext;
  readonly budgets: ExploreBudgets;
  /** Milliseconds left of the call's deadline; zero stops the bounded plan. */
  readonly remaining: () => number;
  /** The call's scope prefix, when the request restricted retrieval to one directory. */
  readonly scope?: string;
}

function reportOf(
  routing: ContentRouting,
  status: ExploreProviderStatus,
  detail?: string,
): ExploreProviderReport {
  const summary = decisionSummary(routing);
  return {
    name: KNOWLEDGE_PROVIDER_NAME,
    role: "textual",
    status,
    detail: detail === undefined ? summary : `${summary}; ${detail}`,
  };
}

/**
 * The routing decision as the result states it: the step that ended it, the reason, and the
 * signals it rested on. A later routing step updates it, so the answer never shows a decision the
 * call did not end with.
 */
export function decisionSummary(routing: ContentRouting): string {
  const signals = routing.decision.signals;
  const base = `${routing.decision.step}: ${routing.decision.reason}`;
  return signals.length === 0 ? base : `${base}; signals: ${signals.join(",")}`;
}

/**
 * One provider name carries one state, so two rounds of the same pool report the stronger one: an
 * answer stays an answer, and otherwise the state that explains the most is kept.
 */
export function combineStatus(
  left: ExploreProviderStatus | undefined,
  right: ExploreProviderStatus,
): ExploreProviderStatus {
  if (left === undefined) {
    return right;
  }
  if (left === "answered" || right === "answered") {
    return "answered";
  }
  const severity: ReadonlyArray<ExploreProviderStatus> = [
    "failed",
    "timeout",
    "denied",
    "unsupported",
    "unavailable",
    "not-initialized",
    "no-matches",
    "cancelled",
    "skipped",
  ];
  const rank = (status: ExploreProviderStatus): number => {
    const index = severity.indexOf(status);
    return index === -1 ? severity.length : index;
  };
  return rank(left) <= rank(right) ? left : right;
}

function quoted(terms: readonly string[]): string {
  return terms.map((term) => `"${term}"`).join(", ");
}

/**
 * One pool result, with its own explanation kept apart from the routing summary the report states
 * first, so a later round can be reported beside it instead of replacing it.
 */
function poolOf(
  routing: ContentRouting,
  status: ExploreProviderStatus,
  items: readonly Evidence[],
  limits: readonly string[],
  unresolved: readonly string[],
  detail?: string,
): KnowledgePool {
  return {
    items: [...items],
    limits: [...limits],
    unresolved: [...unresolved],
    ...(detail === undefined ? {} : { detail }),
    report: reportOf(routing, status, detail),
  };
}

/** A path is read segment by segment, so `pool` never matches `pooling`. */
const PATH_SEGMENT_SPLIT = /[^\p{L}\p{M}\p{Nd}]+/u;

/** True when a resource's own path names one of the terms the round is looking for. */
function pathNamesTerm(relativePath: string, terms: readonly string[]): boolean {
  const segments = new Set(
    relativePath
      .split(PATH_SEGMENT_SPLIT)
      .map((segment) => segment.toLowerCase())
      .filter((segment) => segment.length > 0),
  );
  return terms.some((term) =>
    term
      .toLowerCase()
      .split(".")
      .some((part) => part.length > 0 && segments.has(part)),
  );
}

/**
 * The discovered candidates in the order the bounded extraction slots are spent.
 *
 * A resource whose own path names a queried term is the one that owns the topic; a page that only
 * mentions the words in its body restates the query. When the cut leaves slots for fewer resources
 * than discovery reported, a restatement must not take the slot the answer needs (measured on
 * `nc08-adversarial-readme-crowding`, where the README and the FAQ pages sort before the page that
 * states the budget), so a path that names a term comes first. Discovery order stays the tie-break,
 * which keeps the whole order deterministic and adds no second ranker: the answer's own order still
 * comes from the existing fusion and selection.
 */
function extractionOrder(
  candidates: readonly ResourceCandidate[],
  terms: readonly string[],
): readonly ResourceCandidate[] {
  const named: ResourceCandidate[] = [];
  const rest: ResourceCandidate[] = [];
  for (const candidate of candidates) {
    (pathNamesTerm(candidate.relativePath, terms) ? named : rest).push(candidate);
  }
  return [...named, ...rest];
}

export async function retrieveKnowledge(request: KnowledgePoolRequest): Promise<KnowledgePoolResult> {
  const { provider, routing, ctx, budgets, remaining } = request;
  const limits: string[] = [];
  const unresolved: string[] = [];
  const items: Evidence[] = [];

  if (ctx.signal.aborted) {
    return { status: "cancelled" };
  }
  if (routing.terms.length === 0) {
    const missing = "documentation and configuration were not searched: no lookup term";
    return {
      status: "done",
      pool: poolOf(
        routing,
        "skipped",
        items,
        limits,
        [...unresolved, missing],
        "no lookup term to search with",
      ),
    };
  }

  let discovered;
  // Discovery and every extraction run under the budget that is actually left, not the whole call.
  const phase = (): RequestContext => ({ ...ctx, deadlineMs: Math.max(1, remaining()) });
  try {
    discovered = await provider.discover(phase(), {
      terms: [...routing.terms],
      kinds: [...routing.kinds],
      ...(request.scope === undefined ? {} : { paths: [request.scope] }),
      maxCandidates: budgets.initialCandidates,
    });
  } catch (error) {
    limits.push(`knowledge-error:${error instanceof Error ? error.message : String(error)}`);
    return {
      status: "done",
      pool: poolOf(routing, "failed", items, limits, unresolved, "discovery failed"),
    };
  }

  switch (discovered.status) {
    case "cancelled":
      return { status: "cancelled" };
    case "timeout":
      limits.push(`knowledge-timeout:discovery:${String(discovered.deadlineMs)}`);
      return {
        status: "done",
        pool: poolOf(routing, "timeout", items, limits, unresolved, "discovery timed out"),
      };
    case "denied":
      limits.push(`knowledge-denied:discovery:${discovered.reason}`);
      unresolved.push(discovered.detail);
      return {
        status: "done",
        pool: poolOf(routing, "denied", items, limits, unresolved, discovered.detail),
      };
    case "unsupported":
      limits.push(`knowledge-unsupported:discovery:${discovered.capability}`);
      unresolved.push(discovered.detail);
      return {
        status: "done",
        pool: poolOf(routing, "unsupported", items, limits, unresolved, discovered.detail),
      };
    case "backend-failure":
      limits.push(`knowledge-failure:discovery:${discovered.reason}`);
      unresolved.push(discovered.detail);
      return {
        status: "done",
        pool: poolOf(
          routing,
          discovered.reason === "missing-backend" ? "unavailable" : "failed",
          items,
          limits,
          unresolved,
          discovered.detail,
        ),
      };
    default:
      break;
  }

  for (const limit of discovered.value.limits) {
    limits.push(`knowledge-discovery:${limit}`);
  }
  for (const entry of discovered.value.unresolved) {
    unresolved.push(`${KNOWLEDGE_PROVIDER_NAME}:${entry}`);
  }
  if (discovered.status === "stale") {
    for (const stale of discovered.stale) {
      limits.push(`knowledge-stale:${stale.relativePath}:${stale.reason}`);
    }
  }

  const candidates = extractionOrder(discovered.value.items, routing.terms).slice(
    0,
    budgets.knowledgeCandidates,
  );
  if (discovered.value.items.length > candidates.length) {
    limits.push(`knowledge-candidate-limit:${String(budgets.knowledgeCandidates)}`);
  }

  // Every candidate keeps its own outcome: one unreadable resource never hides the others, and a
  // cut resource is never returned as if its span were the whole unit.
  let unsupported = 0;
  let stale = 0;
  let partial = 0;
  let failed = 0;
  let denied = 0;
  let timedOut = false;
  // The first state that explains why a candidate produced no evidence travels with the report, so
  // an unparseable format is never summarised as a plain no-match.
  let firstProblem: string | undefined;

  for (const candidate of candidates) {
    if (ctx.signal.aborted) {
      return { status: "cancelled" };
    }
    if (remaining() <= 0) {
      limits.push("time-budget:exhausted");
      timedOut = true;
      break;
    }
    let outcome;
    try {
      outcome = await provider.extract(phase(), { relativePath: candidate.relativePath });
    } catch (error) {
      failed += 1;
      const detail = error instanceof Error ? error.message : String(error);
      limits.push(`knowledge-error:${candidate.relativePath}:${detail}`);
      firstProblem ??= `${candidate.relativePath} could not be read as knowledge: ${detail}`;
      continue;
    }
    switch (outcome.status) {
      case "cancelled":
        return { status: "cancelled" };
      case "ok":
        for (const limit of outcome.value.limits) {
          limits.push(`knowledge:${candidate.relativePath}:${limit}`);
        }
        for (const entry of outcome.value.unresolved) {
          unresolved.push(`${KNOWLEDGE_PROVIDER_NAME}:${candidate.relativePath}:${entry}`);
        }
        items.push(...outcome.value.items);
        break;
      case "partial":
        partial += 1;
        for (const limit of outcome.value.limits.length === 0 ? ["truncated"] : outcome.value.limits) {
          limits.push(`knowledge-partial:${candidate.relativePath}:${limit}`);
        }
        firstProblem ??= `${candidate.relativePath} was cut (${outcome.value.limits.join(", ") || "truncated"})`;
        for (const entry of outcome.value.unresolved) {
          unresolved.push(`${KNOWLEDGE_PROVIDER_NAME}:${candidate.relativePath}:${entry}`);
        }
        break;
      case "no-matches":
        for (const limit of outcome.value.limits) {
          limits.push(`knowledge:${candidate.relativePath}:${limit}`);
        }
        for (const entry of outcome.value.unresolved) {
          unresolved.push(`${KNOWLEDGE_PROVIDER_NAME}:${candidate.relativePath}:${entry}`);
        }
        break;
      case "stale":
        stale += 1;
        for (const location of outcome.stale) {
          limits.push(`knowledge-stale:${location.relativePath}:${location.reason}`);
          firstProblem ??= `${location.relativePath} is stale (${location.reason})`;
        }
        break;
      case "unsupported":
        unsupported += 1;
        limits.push(`knowledge-unsupported:${candidate.relativePath}:${outcome.capability}`);
        unresolved.push(outcome.detail);
        firstProblem ??= outcome.detail;
        break;
      case "denied":
        denied += 1;
        limits.push(`knowledge-denied:${candidate.relativePath}:${outcome.reason}`);
        unresolved.push(outcome.detail);
        firstProblem ??= outcome.detail;
        break;
      case "timeout":
        timedOut = true;
        limits.push(`knowledge-timeout:${candidate.relativePath}:${String(outcome.deadlineMs)}`);
        firstProblem ??= `${candidate.relativePath} timed out after ${String(outcome.deadlineMs)} ms`;
        break;
      case "backend-failure":
        failed += 1;
        limits.push(`knowledge-failure:${candidate.relativePath}:${outcome.reason}`);
        unresolved.push(outcome.detail);
        firstProblem ??= outcome.detail;
        break;
    }
  }

  // A state that carried no evidence is never reported as a plain no-match.
  const status: ExploreProviderStatus =
    items.length > 0
      ? "answered"
      : unsupported > 0
        ? "unsupported"
        : timedOut
          ? "timeout"
          : denied > 0
            ? "denied"
            : failed > 0 || partial > 0 || stale > 0
              ? "failed"
              : "no-matches";

  const kindLabel = contentKindLabel(routing.kinds);
  const detail =
    items.length > 0
      ? undefined
      : firstProblem ?? `no ${kindLabel} resource answered ${quoted(routing.terms)}`;
  return {
    status: "done",
    pool: poolOf(routing, status, items, limits, unresolved, detail),
  };
}
