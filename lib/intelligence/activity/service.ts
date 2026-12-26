/**
 * Unified Repository Activity service (ADR-0019): compact grouped
 * search/get over the local commit index plus the optional structured
 * issue/PR adapter seam.
 *
 * Guarantees:
 * - Read-only. Commits come from local git through the injected
 *   `CommandRunner` (argv arrays, caps, timeouts); structured items only
 *   through a host-supplied structured provider. No network, credentials,
 *   new storage, or model is introduced here.
 * - Pre-task cutoff is enforced before results are built: anything
 *   created/updated after the cutoff is filtered (counted in `limits`),
 *   structured items with unknown timestamps cannot prove pre-cutoff
 *   status and are excluded too, and a post-filter verification that any
 *   surviving item violates the cutoff refuses the whole answer with
 *   `cutoff-violation` instead of leaking it.
 * - Provenance is explicit: commits are `local-history`, adapter items
 *   are `host-adapter`; stated references (`#42` in messages/trailers)
 *   are `explicit` links, co-change is an `inferred` signal only.
 * - Degradation is honest: low/shallow history is `partial`, no history
 *   is `unknown`, a missing adapter is named `unavailable`.
 * - Retrieval is BM25-style lexical scoring over subject/body/trailers,
 *   paths and changed symbols (field-weighted), with bounded
 *   limit/offset pagination and named limits. Raw scores never leave
 *   this service as a cross-kind ranking.
 */

import { isAbsolute, resolve } from "node:path";

import type { CommandRunner } from "../../../contracts/ports.ts";
import { parseNameStatusZ } from "../context/project.ts";
import {
  buildCommitIndex,
  coChangeFor,
  commitIndexFingerprint,
  COMMIT_INDEX_ENV,
  type ChangedSymbolsExtractor,
  type CommitIndex,
  type CommitRecord,
} from "./commit-index.ts";
import type {
  StructuredActivityItem,
  StructuredActivityProvider,
} from "./structured.ts";
import {
  ACTIVITY_ITEM_TYPES,
  ACTIVITY_STATES,
  ACTIVITY_VIEWS,
  freshnessFor,
  type ActivityCutoff,
  type ActivityGetOutcome,
  type ActivityGroup,
  type ActivityItem,
  type ActivitySearchOutcome,
  type ActivitySearchQuery,
  type ActivityState,
  type ActivitySummary,
  type ActivityView,
} from "./types.ts";
import { extractExplicitRefs } from "./commit-index.ts";

export const DEFAULT_SEARCH_LIMIT = 10;
export const HARD_SEARCH_LIMIT = 50;
export const HARD_SEARCH_OFFSET = 10_000;
export const DEFAULT_PATCH_BYTES = 32 * 1024;
export const HARD_PATCH_BYTES = 256 * 1024;
export const HARD_GET_ENTRIES = 200;

export interface ActivityServiceOptions {
  readonly runner: CommandRunner;
  /** Optional structured seam; absent means commits only, issues named unavailable. */
  readonly structured?: StructuredActivityProvider;
  /** Pre-task cutoff; absent means no temporal restriction. */
  readonly cutoff?: ActivityCutoff;
  /** Canonical base (session cwd) relative workdirs resolve against; never the host process cwd when supplied. */
  readonly defaultWorkdir?: string;
  readonly maxCommits?: number;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  /** Injected CIE-backed changed-symbol extractor; absent means none reported. */
  readonly changedSymbols?: ChangedSymbolsExtractor;
  /** Composition-root scope guard; a refused workdir answers `denied`. */
  readonly isWorkdirAllowed?: (workdir: string) => boolean;
  readonly now?: () => number;
}

export interface ActivityService {
  search(query: ActivitySearchQuery): Promise<ActivitySearchOutcome>;
  get(ref: string, view?: ActivityView, options?: { readonly workdir?: string; readonly limit?: number; readonly signal?: AbortSignal }): Promise<ActivityGetOutcome>;
  /** Drop cached indexes so the next call re-reads local history. */
  refresh(workdir?: string): void;
}

// ---------------------------------------------------------------------------
// Lexical scoring (BM25-style, field-weighted)
// ---------------------------------------------------------------------------

/** Code-aware tokenization: lowercases words and adds camelCase pieces. */
function tokenizeField(text: string): readonly string[] {
  const tokens: string[] = [];
  for (const match of text.matchAll(/[A-Za-z0-9]+/g)) {
    const word = match[0];
    tokens.push(word.toLowerCase());
    const pieces = word.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/);
    if (pieces.length > 1) {
      for (const piece of pieces) {
        if (piece.length > 1) tokens.push(piece.toLowerCase());
      }
    }
  }
  return tokens;
}

interface ScoredFields {
  readonly subject: readonly string[];
  readonly body: readonly string[];
  readonly paths: readonly string[];
  readonly symbols: readonly string[];
}

const FIELD_WEIGHTS = { subject: 3, paths: 2, symbols: 2, body: 1 } as const;

function bm25Like(queryTokens: readonly string[], docs: readonly ScoredFields[]): readonly number[] {
  const docFreq = new Map<string, number>();
  for (const doc of docs) {
    const seen = new Set<string>();
    for (const field of [doc.subject, doc.body, doc.paths, doc.symbols]) {
      for (const token of field) seen.add(token);
    }
    for (const token of new Set(queryTokens)) {
      if (seen.has(token)) docFreq.set(token, (docFreq.get(token) ?? 0) + 1);
    }
  }
  const total = Math.max(1, docs.length);
  return docs.map((doc) => {
    let score = 0;
    for (const token of new Set(queryTokens)) {
      const df = docFreq.get(token) ?? 0;
      if (df === 0) continue;
      const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5));
      let weightedTf = 0;
      weightedTf += FIELD_WEIGHTS.subject * countToken(doc.subject, token);
      weightedTf += FIELD_WEIGHTS.paths * countToken(doc.paths, token);
      weightedTf += FIELD_WEIGHTS.symbols * countToken(doc.symbols, token);
      weightedTf += FIELD_WEIGHTS.body * countToken(doc.body, token);
      if (weightedTf > 0) score += idf * (weightedTf / (1 + weightedTf * 0.1));
    }
    return score;
  });
}

function countToken(tokens: readonly string[], token: string): number {
  let count = 0;
  for (const candidate of tokens) if (candidate === token) count += 1;
  return count;
}

function commitFields(commit: CommitRecord): ScoredFields {
  return {
    subject: tokenizeField(commit.subject),
    body: tokenizeField(`${commit.body} ${commit.trailers.map((t) => `${t.key} ${t.value}`).join(" ")}`),
    paths: commit.files.flatMap((f) => tokenizeField(f)),
    symbols: commit.changedSymbols.flatMap((s) => tokenizeField(s)),
  };
}

function structuredFields(item: StructuredActivityItem): ScoredFields {
  return {
    subject: tokenizeField(item.title),
    body: tokenizeField(`${item.body ?? ""} ${item.labels.join(" ")}`),
    paths: item.paths.flatMap((f) => tokenizeField(f)),
    symbols: [],
  };
}

// ---------------------------------------------------------------------------
// Refs, cutoff, freshness
// ---------------------------------------------------------------------------

type ParsedRef =
  | { readonly kind: "commit"; readonly sha: string }
  | { readonly kind: "commit-range"; readonly base: string; readonly head: string }
  | { readonly kind: "issue" | "pull-request"; readonly id: string; readonly handle: string };

const HEX_RE = /^[0-9a-f]{7,64}$/i;

function parseRef(ref: string): ParsedRef | undefined {
  if (typeof ref !== "string" || ref.length === 0 || ref.length > 300) return undefined;
  const range = /^commit:([0-9a-fA-F]{7,64})\.\.([0-9a-fA-F]{7,64}|HEAD)$/.exec(ref);
  if (range !== null) return { kind: "commit-range", base: range[1] as string, head: range[2] as string };
  const commit = /^(?:commit:)?([0-9a-fA-F]{7,64})$/.exec(ref);
  if (commit !== null) return { kind: "commit", sha: (commit[1] as string).toLowerCase() };
  const structured = /^(issue|pull-request|pr):(\d{1,9})$/.exec(ref);
  if (structured !== null) {
    const kind = (structured[1] === "issue" ? "issue" : "pull-request") as "issue" | "pull-request";
    return { kind, id: structured[2] as string, handle: `${kind}:${structured[2]}` };
  }
  return undefined;
}

function cutoffMs(cutoff: ActivityCutoff | undefined): number | undefined {
  if (cutoff === undefined) return undefined;
  const at = Date.parse(cutoff.before);
  return Number.isFinite(at) ? at : undefined;
}

/** True when the item provably exists after the cutoff (or cannot prove it does not, for structured items). */
function violatesCutoff(
  item: { readonly timestamp?: string; readonly createdAt?: string; readonly updatedAt?: string | undefined },
  cutoffAt: number,
  requireKnownTimestamp: boolean,
): boolean {
  const stamps = [item.createdAt, item.updatedAt, item.timestamp].filter(
    (s): s is string => typeof s === "string" && s !== "",
  );
  if (stamps.length === 0) return requireKnownTimestamp;
  return stamps.some((stamp) => {
    const at = Date.parse(stamp);
    return !Number.isFinite(at) || at > cutoffAt;
  });
}

function pathMatchesPrefix(path: string, prefix: string): boolean {
  const normalized = path.startsWith("./") ? path.slice(2) : path;
  const wanted = prefix.startsWith("./") ? prefix.slice(2) : prefix;
  const trimmed = wanted.endsWith("/") ? wanted.slice(0, -1) : wanted;
  return normalized === trimmed || normalized.startsWith(`${trimmed}/`);
}

function summarize(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function commitToItem(commit: CommitRecord, nowMs: number): ActivityItem {
  return {
    ref: `commit:${commit.sha}`,
    id: commit.sha,
    type: "commit",
    title: commit.subject,
    summary: summarize(commit.body || commit.subject),
    paths: [...commit.files],
    timestamp: Number.isFinite(commit.timestampMs) ? new Date(commit.timestampMs).toISOString() : undefined,
    state: "committed",
    provenance: "local-history",
    linkProvenance: commit.explicitRefs.length > 0 ? "explicit" : "none",
    freshness: freshnessFor(Number.isFinite(commit.timestampMs) ? new Date(commit.timestampMs).toISOString() : undefined, nowMs),
    changedSymbols: [...commit.changedSymbols],
    explicitRefs: [...commit.explicitRefs],
    author: commit.authorName,
  };
}

function structuredToItem(item: StructuredActivityItem, nowMs: number): ActivityItem {
  const timestamp = item.updatedAt ?? item.createdAt;
  const explicitRefs = extractExplicitRefs(`${item.title}\n${item.body ?? ""}`);
  return {
    ref: `${item.type}:${item.id}`,
    id: item.id,
    type: item.type,
    title: item.title,
    summary: summarize(item.body ?? item.title),
    paths: [...item.paths],
    ...(timestamp === undefined ? {} : { timestamp }),
    state: item.state,
    provenance: "host-adapter",
    linkProvenance: explicitRefs.length > 0 ? "explicit" : "none",
    freshness: freshnessFor(timestamp, nowMs),
    explicitRefs,
    ...(item.author === undefined ? {} : { author: item.author }),
  };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export function createActivityService(options: ActivityServiceOptions): ActivityService {
  const now = options.now ?? (() => Date.now());
  const cutoffAt = cutoffMs(options.cutoff);
  const indexCache = new Map<string, { readonly fingerprint: string | undefined; readonly promise: Promise<CommitIndex> }>();

  async function indexFor(workdir: string): Promise<CommitIndex> {
    // Freshness: serve the cached index only while branch+HEAD still match
    // the fingerprint captured at build time. A new commit, HEAD move or
    // branch switch rebuilds; an unresolvable fingerprint (transient git
    // failure, unborn HEAD) never matches, so it rebuilds too.
    const fingerprint = await commitIndexFingerprint(options.runner, workdir, {
      timeoutMs: options.timeoutMs,
      maxOutputBytes: options.maxOutputBytes,
    });
    const cached = indexCache.get(workdir);
    if (cached !== undefined && fingerprint !== undefined && cached.fingerprint === fingerprint) {
      return cached.promise;
    }
    const promise = buildCommitIndex(options.runner, {
      workdir,
      maxCommits: options.maxCommits,
      timeoutMs: options.timeoutMs,
      maxOutputBytes: options.maxOutputBytes,
      changedSymbols: options.changedSymbols,
    }).catch((error: unknown) => ({
      workdir,
      status: "unavailable" as const,
      commits: [],
      detail: `commit index failed: ${error instanceof Error ? error.message : String(error)}`,
      limits: [],
    }));
    const entry = { fingerprint, promise };
    indexCache.set(workdir, entry);
    // Transient failures are not cached: an `unavailable` index is evicted
    // once settled so the next call retries instead of pinning the failure.
    void promise.then((index) => {
      if (index.status === "unavailable" && indexCache.get(workdir) === entry) indexCache.delete(workdir);
    });
    return promise;
  }

  /**
   * The one canonical workdir resolution, shared by authorization and
   * execution: relative values resolve against the session cwd
   * (`defaultWorkdir`), never the host process cwd; the result is always
   * absolute, and that same path is what `isWorkdirAllowed` tests and what
   * the git runner receives as `cwd`. Without a default the process cwd is
   * the only available base.
   */
  function resolveWorkdir(requested: string | undefined): string {
    const base = options.defaultWorkdir !== undefined ? resolve(options.defaultWorkdir) : process.cwd();
    const value = requested ?? base;
    return isAbsolute(value) ? resolve(value) : resolve(base, value);
  }

  function denied(workdir: string): boolean {
    return options.isWorkdirAllowed !== undefined && !options.isWorkdirAllowed(workdir);
  }

  async function search(query: ActivitySearchQuery): Promise<ActivitySearchOutcome> {
    const limits: string[] = [];
    if (options.cutoff !== undefined && cutoffAt === undefined) {
      return { status: "cutoff-violation", detail: "invalid pre-task cutoff; refusing activity search", limits };
    }
    // Validation first: refused input never touches a runner or adapter.
    const types = query.types ?? ACTIVITY_ITEM_TYPES;
    for (const type of types) {
      if (!ACTIVITY_ITEM_TYPES.includes(type)) {
        return { status: "invalid", detail: `unknown activity type: ${JSON.stringify(type)}`, limits };
      }
    }
    if (query.state !== undefined && !ACTIVITY_STATES.includes(query.state)) {
      return { status: "invalid", detail: `unknown activity state: ${JSON.stringify(query.state)}`, limits };
    }
    const offset = query.offset ?? 0;
    if (!Number.isInteger(offset) || offset < 0 || offset > HARD_SEARCH_OFFSET) {
      return { status: "invalid", detail: `offset must be an integer in [0, ${HARD_SEARCH_OFFSET}]`, limits };
    }
    let limit = query.limit ?? DEFAULT_SEARCH_LIMIT;
    if (!Number.isInteger(limit) || limit < 1) {
      return { status: "invalid", detail: "limit must be a positive integer", limits };
    }
    if (limit > HARD_SEARCH_LIMIT) {
      limits.push(`limit:${HARD_SEARCH_LIMIT}`);
      limit = HARD_SEARCH_LIMIT;
    }
    for (const bucket of [query.include ?? [], query.exclude ?? []]) {
      for (const entry of bucket) {
        if (typeof entry !== "string" || entry.trim() === "") {
          return { status: "invalid", detail: "include/exclude entries must be non-empty strings", limits };
        }
      }
    }
    const workdir = resolveWorkdir(query.workdir);
    if (denied(workdir)) {
      return { status: "denied", detail: `workdir is outside the authorized scope: ${workdir}`, limits };
    }

    const wantsCommits = types.includes("commit");
    const structuredTypes = types.filter((t) => t === "issue" || t === "pull-request") as Extract<
      (typeof types)[number],
      "issue" | "pull-request"
    >[];
    const nowMs = now();

    // --- Commits (local history) ---
    let commitStatus: "ok" | "partial" | "unknown" | "unavailable" | "skipped" = "skipped";
    let commitItems: ActivityItem[] = [];
    let commitFieldsList: ScoredFields[] = [];
    let commitDetail: string | undefined;
    if (wantsCommits) {
      const index = await indexFor(workdir);
      limits.push(...index.limits);
      if (index.status === "unavailable") {
        commitStatus = "unavailable";
        commitDetail = index.detail ?? "local commit history unavailable";
      } else if (index.status === "unknown") {
        commitStatus = "unknown";
        commitDetail = index.detail ?? "local commit history unknown";
      } else {
        commitStatus = index.status === "partial" ? "partial" : "ok";
        commitItems = index.commits.map((c) => commitToItem(c, nowMs));
        commitFieldsList = index.commits.map(commitFields);
      }
    }

    // --- Structured items (optional adapter) ---
    let structuredStatus: "ok" | "partial" | "unavailable" | "skipped" = "skipped";
    let structuredItems: ActivityItem[] = [];
    let structuredFieldsList: ScoredFields[] = [];
    let structuredRaw: StructuredActivityItem[] = [];
    let structuredDetail: string | undefined;
    if (structuredTypes.length > 0) {
      if (options.structured === undefined) {
        // Explicitly requesting structured kinds without an adapter is named
        // unavailable; with implicit default types the source is simply
        // skipped and the local commit answer stays a clean ok.
        if (query.types !== undefined) {
          structuredStatus = "unavailable";
          structuredDetail = "structured issue/PR adapter is not configured (local commits only)";
        } else {
          structuredStatus = "skipped";
        }
      } else {
        const fetchLimit = Math.max(limit + offset, limit);
        const outcome = await options.structured.search({
          query: query.query,
          types: structuredTypes,
          limit: Math.min(Math.max(fetchLimit, DEFAULT_SEARCH_LIMIT), 100),
          workdir,
        });
        if (outcome.status === "ok") {
          structuredStatus = "ok";
          // Defensive: never surface kinds the caller did not ask for, even
          // if a provider returns them.
          structuredRaw = outcome.items.filter((item) => structuredTypes.includes(item.type));
          limits.push(...(outcome.limits ?? []));
          structuredItems = structuredRaw.map((item) => structuredToItem(item, nowMs));
          structuredFieldsList = structuredRaw.map(structuredFields);
        } else {
          structuredStatus = "unavailable";
          structuredDetail = outcome.detail;
        }
      }
    }

    const sources = { commits: commitStatus, structured: structuredStatus };

    // Only-structured request with no adapter (or failed adapter and no
    // commits source): answer unavailable, naming the adapter failure.
    if (!wantsCommits && structuredStatus === "unavailable") {
      return { status: "unavailable", detail: structuredDetail ?? "structured adapter unavailable", limits, sources };
    }
    if (wantsCommits && commitStatus === "unavailable" && structuredStatus !== "ok") {
      return { status: "unavailable", detail: commitDetail ?? "local commit history unavailable", limits, sources };
    }
    if (wantsCommits && commitStatus === "unknown" && structuredStatus !== "ok") {
      return { status: "unknown", detail: commitDetail ?? "no local commit history", limits, sources };
    }

    // --- Cutoff: filter, count, then verify nothing violating survives. ---
    let cutoffFiltered = 0;
    if (cutoffAt !== undefined) {
      const keptCommits: ActivityItem[] = [];
      const keptCommitFields: ScoredFields[] = [];
      commitItems.forEach((item, index) => {
        const at = item.timestamp === undefined ? Number.NaN : Date.parse(item.timestamp);
        if (!Number.isFinite(at) || at > cutoffAt) {
          cutoffFiltered += 1;
        } else {
          keptCommits.push(item);
          keptCommitFields.push(commitFieldsList[index] as ScoredFields);
        }
      });
      commitItems = keptCommits;
      commitFieldsList = keptCommitFields;

      const keptStructured: ActivityItem[] = [];
      const keptStructuredFields: ScoredFields[] = [];
      const keptRaw: StructuredActivityItem[] = [];
      structuredItems.forEach((item, index) => {
        const raw = structuredRaw[index] as StructuredActivityItem;
        if (violatesCutoff(raw, cutoffAt, true)) {
          cutoffFiltered += 1;
        } else {
          keptStructured.push(item);
          keptStructuredFields.push(structuredFieldsList[index] as ScoredFields);
          keptRaw.push(raw);
        }
      });
      structuredItems = keptStructured;
      structuredFieldsList = keptStructuredFields;
      structuredRaw = keptRaw;
      if (cutoffFiltered > 0) limits.push(`pre-task-cutoff-filtered:${cutoffFiltered}`);

      // Verification pass: a survivor violating the cutoff refuses the answer.
      const leaked =
        commitItems.some((i) => {
          const at = i.timestamp === undefined ? Number.NaN : Date.parse(i.timestamp);
          return !Number.isFinite(at) || at > cutoffAt;
        }) ||
        structuredRaw.some((raw) => violatesCutoff(raw, cutoffAt, false));
      if (leaked) {
        return {
          status: "cutoff-violation",
          detail: "post-cutoff activity would leak into results; refusing the answer",
          limits,
          sources,
        };
      }
    }

    // --- Filters: state, include/exclude paths. ---
    const stateOf = (item: ActivityItem): ActivityState => item.state;
    const applyFilters = (list: ActivityItem[], fields: ScoredFields[]) => {
      const keptItems: ActivityItem[] = [];
      const keptFields: ScoredFields[] = [];
      list.forEach((item, index) => {
        if (query.state !== undefined && stateOf(item) !== query.state) return;
        if (query.include !== undefined && query.include.length > 0) {
          if (!item.paths.some((p) => query.include!.some((inc) => pathMatchesPrefix(p, inc)))) return;
        }
        if (query.exclude !== undefined && query.exclude.length > 0) {
          if (item.paths.some((p) => query.exclude!.some((exc) => pathMatchesPrefix(p, exc)))) return;
        }
        keptItems.push(item);
        keptFields.push(fields[index] as ScoredFields);
      });
      return { items: keptItems, fields: keptFields };
    };
    const filteredCommits = applyFilters(commitItems, commitFieldsList);
    const filteredStructured = applyFilters(structuredItems, structuredFieldsList);

    // --- Scoring over the union (per-kind pools are not cross-ranked by
    // raw score across kinds in presentation: groups keep their order,
    // the flat list is score-sorted only within the query search). ---
    const queryTokens = tokenizeField(query.query ?? "");
    const withScores = (items: ActivityItem[], fields: ScoredFields[]): ActivityItem[] => {
      if (queryTokens.length === 0) return items;
      const scores = bm25Like(queryTokens, fields);
      return items
        .map((item, index) => ({ item, score: scores[index] ?? 0 }))
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score || compareTimestampDesc(a.item, b.item))
        .map((entry) => ({ ...entry.item, score: Math.round(entry.score * 1000) / 1000 }));
    };
    let commitScored = withScores(filteredCommits.items, filteredCommits.fields);
    let structuredScored = withScores(filteredStructured.items, filteredStructured.fields);
    if (queryTokens.length === 0) {
      commitScored = [...commitScored].sort((a, b) => compareTimestampDesc(a, b));
      structuredScored = [...structuredScored].sort((a, b) => compareTimestampDesc(a, b));
    }

    const all = [...commitScored, ...structuredScored].sort((a, b) => {
      const byScore = (b.score ?? 0) - (a.score ?? 0);
      if (byScore !== 0 && queryTokens.length > 0) return byScore;
      return compareTimestampDesc(a, b);
    });
    const total = all.length;
    const page = all.slice(offset, offset + limit);
    const nextOffset = offset + page.length < total ? offset + page.length : undefined;

    const groups: ActivityGroup[] = [];
    for (const item of page) {
      let group = groups.find((g) => g.type === item.type);
      if (group === undefined) {
        group = { type: item.type, items: [] };
        groups.push(group);
      }
      (group.items as ActivityItem[]).push(item);
    }

    const partial =
      commitStatus === "partial" ||
      commitStatus === "unavailable" ||
      commitStatus === "unknown" ||
      structuredStatus === "unavailable" ||
      cutoffFiltered > 0 ||
      limits.length > 0;
    if (structuredStatus === "unavailable" && structuredDetail !== undefined) {
      limits.push(`structured-unavailable:${structuredDetail.slice(0, 120)}`);
    }
    if (commitStatus === "unavailable" && commitDetail !== undefined) {
      limits.push(`commits-unavailable:${commitDetail.slice(0, 120)}`);
    }
    return {
      status: partial ? "partial" : "ok",
      items: page,
      groups,
      total,
      offset,
      limit,
      ...(nextOffset === undefined ? {} : { nextOffset }),
      limits,
      sources,
    };
  }

  function resolveCommit(index: CommitIndex, sha: string): CommitRecord | "ambiguous" | undefined {
    const exact = index.commits.find((c) => c.sha === sha);
    if (exact !== undefined) return exact;
    const prefixed = index.commits.filter((c) => c.sha.startsWith(sha));
    if (prefixed.length === 1) return prefixed[0] as CommitRecord;
    if (prefixed.length > 1) return "ambiguous";
    return undefined;
  }

  async function get(
    ref: string,
    view: ActivityView = "summary",
    getOptions: { readonly workdir?: string; readonly limit?: number; readonly signal?: AbortSignal } = {},
  ): Promise<ActivityGetOutcome> {
    const limits: string[] = [];
    if (options.cutoff !== undefined && cutoffAt === undefined) {
      return failure(ref, view, "cutoff-violation", "invalid pre-task cutoff; refusing activity access", limits);
    }
    if (!ACTIVITY_VIEWS.includes(view)) {
      return failure(ref, view, "invalid", `unknown activity view: ${JSON.stringify(view)}`, limits);
    }
    const parsed = parseRef(ref);
    if (parsed === undefined) {
      return failure(ref, view, "invalid", `malformed activity ref: ${JSON.stringify(ref)}`, limits);
    }
    const workdir = resolveWorkdir(getOptions.workdir);
    if (denied(workdir)) {
      return failure(parsedHandle(parsed, ref), view, "denied", `workdir is outside the authorized scope: ${workdir}`, limits);
    }
    const handle = parsedHandle(parsed, ref);
    const nowMs = now();

    if (parsed.kind === "issue" || parsed.kind === "pull-request") {
      if (view !== "summary") {
        return failure(handle, view, "invalid", `view ${view} is not applicable to ${parsed.kind} items`, limits);
      }
      if (options.structured === undefined) {
        return failure(handle, view, "unavailable", "structured issue/PR adapter is not configured (local commits only)", limits);
      }
      const outcome = await options.structured.get(handle, { workdir, signal: getOptions.signal });
      if (outcome.status === "not-found") return failure(handle, view, "not-found", outcome.detail, limits);
      if (outcome.status !== "ok") return failure(handle, view, outcome.status, outcome.detail, limits);
      if (cutoffAt !== undefined && violatesCutoff(outcome.item, cutoffAt, true)) {
        return failure(handle, view, "cutoff-violation", "item was created or updated after the pre-task cutoff", limits);
      }
      const item = structuredToItem(outcome.item, nowMs);
      return {
        status: "ok",
        ref: handle,
        view,
        item,
        summary: structuredSummary(outcome.item),
        limits,
      };
    }

    // Commit-backed views.
    const index = await indexFor(workdir);
    if (index.status === "unavailable") {
      return failure(handle, view, "unavailable", index.detail ?? "local commit history unavailable", limits);
    }
    if (index.status === "unknown") {
      return failure(handle, view, "not-found", index.detail ?? "no local commit history", limits);
    }
    limits.push(...index.limits);

    // A compare range is only answerable under a cutoff when BOTH endpoints
    // are provably pre-cutoff: HEAD is a moving ref (never provable), an
    // endpoint outside the bounded index or with unknown/non-finite time is
    // conservative-refused, and a post-cutoff endpoint is refused outright.
    // Without a cutoff this guard is inert and behaviour is unchanged.
    const endpointProvablyPreCutoff = (endpoint: string): boolean => {
      if (cutoffAt === undefined) return true;
      if (endpoint === "HEAD") return false;
      const resolvedEndpoint = resolveCommit(index, endpoint.toLowerCase());
      return (
        resolvedEndpoint !== undefined &&
        resolvedEndpoint !== "ambiguous" &&
        Number.isFinite(resolvedEndpoint.timestampMs) &&
        resolvedEndpoint.timestampMs <= cutoffAt
      );
    };

    if (parsed.kind === "commit-range") {
      if (view !== "compare") {
        return failure(handle, view, "invalid", "a commit range is only valid with the compare view", limits);
      }
      if (!endpointProvablyPreCutoff(parsed.base) || !endpointProvablyPreCutoff(parsed.head)) {
        return failure(handle, view, "cutoff-violation", "commit range cannot be proven pre-cutoff; refusing to expose a compare that could include post-cutoff history", limits);
      }
      return compareView(options.runner, workdir, parsed.base, parsed.head, getOptions, limits);
    }

    if (parsed.kind !== "commit") {
      return failure(handle, view, "invalid", "malformed activity ref", limits);
    }
    const resolved = resolveCommit(index, parsed.sha);
    if (resolved === "ambiguous") {
      return failure(handle, view, "invalid", `ambiguous commit prefix: ${parsed.sha}`, limits);
    }
    if (resolved === undefined) {
      // Patch/compare/worktree may still be answerable directly by git for a
      // ref outside the bounded index window, unless a cutoff cannot be
      // proven — then refuse rather than leak.
      if (view === "summary") return failure(handle, view, "not-found", `commit not in local index: ${parsed.sha}`, limits);
      if (cutoffAt !== undefined) {
        return failure(handle, view, "cutoff-violation", "commit date cannot be proven pre-cutoff outside the bounded index", limits);
      }
    }
    const commit = resolved !== undefined ? resolved : undefined;
    if (commit !== undefined && cutoffAt !== undefined && (!Number.isFinite(commit.timestampMs) || commit.timestampMs > cutoffAt)) {
      return failure(handle, view, "cutoff-violation", "commit is after the pre-task cutoff or its date cannot be proven pre-cutoff", limits);
    }
    const sha = commit?.sha ?? parsed.sha;

    switch (view) {
      case "summary": {
        if (commit === undefined) return failure(handle, view, "not-found", `commit not in local index: ${parsed.sha}`, limits);
        return {
          status: limits.length > 0 ? "partial" : "ok",
          ref: `commit:${commit.sha}`,
          view,
          item: commitToItem(commit, nowMs),
          summary: commitSummary(commit, index.commits),
          limits,
        };
      }
      case "patch":
        return patchView(options.runner, workdir, sha, getOptions, limits);
      case "compare":
        // Single-commit compare diffs against HEAD, a moving ref that cannot
        // be proven pre-cutoff, so under a cutoff it is refused rather than
        // allowed to leak post-cutoff files (patch/worktree stay at the
        // single, already cutoff-checked commit).
        if (!endpointProvablyPreCutoff("HEAD")) {
          return failure(handle, view, "cutoff-violation", "compare against HEAD cannot be proven pre-cutoff; refusing to expose post-cutoff history", limits);
        }
        return compareView(options.runner, workdir, sha, "HEAD", getOptions, limits);
      case "worktree":
        return worktreeView(options.runner, workdir, sha, getOptions, limits);
    }
  }

  return {
    search,
    get,
    refresh(workdir?: string): void {
      if (workdir === undefined) indexCache.clear();
      else indexCache.delete(resolveWorkdir(workdir));
    },
  };
}

function compareTimestampDesc(a: ActivityItem, b: ActivityItem): number {
  const at = a.timestamp === undefined ? -Infinity : Date.parse(a.timestamp);
  const bt = b.timestamp === undefined ? -Infinity : Date.parse(b.timestamp);
  const av = Number.isFinite(at) ? at : -Infinity;
  const bv = Number.isFinite(bt) ? bt : -Infinity;
  return bv - av;
}

function parsedHandle(parsed: ParsedRef, raw: string): string {
  if (parsed.kind === "commit") return `commit:${parsed.sha}`;
  if (parsed.kind === "commit-range") return raw;
  return parsed.handle;
}

function failure(
  ref: string,
  view: ActivityView,
  status: "invalid" | "not-found" | "unavailable" | "denied" | "cutoff-violation",
  detail: string,
  limits: readonly string[],
) {
  return { status, ref, view, detail, limits } as const;
}

function commitSummary(commit: CommitRecord, all: readonly CommitRecord[]): ActivitySummary {
  return {
    title: commit.subject,
    body: commit.body,
    trailers: [...commit.trailers],
    paths: [...commit.files],
    changedSymbols: [...commit.changedSymbols],
    explicitRefs: [...commit.explicitRefs],
    coChange: coChangeFor(commit, all),
  };
}

function structuredSummary(item: StructuredActivityItem): ActivitySummary {
  return {
    title: item.title,
    ...(item.body === undefined ? {} : { body: item.body }),
    trailers: [],
    paths: [...item.paths],
    changedSymbols: [],
    explicitRefs: extractExplicitRefs(`${item.title}\n${item.body ?? ""}`),
    coChange: [],
  };
}

async function runBoundedGit(
  runner: CommandRunner,
  workdir: string,
  args: readonly string[],
  opts: { readonly limit?: number; readonly signal?: AbortSignal; readonly timeoutMs?: number },
): Promise<{ readonly ok: boolean; readonly stdout: string; readonly detail?: string; readonly truncated: boolean }> {
  const result = await runner.run("git", {
    args: [...args],
    cwd: workdir,
    timeoutMs: opts.timeoutMs ?? 15_000,
    maxOutputBytes: HARD_PATCH_BYTES,
    env: COMMIT_INDEX_ENV,
    signal: opts.signal,
  });
  if (result.cancelled) return { ok: false, stdout: "", detail: "cancelled", truncated: false };
  if (result.timedOut) return { ok: false, stdout: "", detail: "git timed out", truncated: false };
  if (result.spawnErrorCode !== undefined) {
    return { ok: false, stdout: "", detail: `git could not be started (${result.spawnErrorCode})`, truncated: false };
  }
  if (result.exitCode !== 0) {
    return {
      ok: false,
      stdout: result.stdout,
      detail: (result.stderr.trim().split("\n")[0] ?? "").slice(0, 300) || `git exited with code ${result.exitCode}`,
      truncated: result.truncated,
    };
  }
  return { ok: true, stdout: result.stdout, truncated: result.truncated };
}

async function patchView(
  runner: CommandRunner,
  workdir: string,
  sha: string,
  opts: { readonly limit?: number; readonly signal?: AbortSignal },
  limits: string[],
): Promise<ActivityGetOutcome> {
  let maxBytes = opts.limit ?? DEFAULT_PATCH_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes < 1) maxBytes = DEFAULT_PATCH_BYTES;
  if (maxBytes > HARD_PATCH_BYTES) {
    limits.push(`patch-bytes:${HARD_PATCH_BYTES}`);
    maxBytes = HARD_PATCH_BYTES;
  }
  const run = await runBoundedGit(runner, workdir, ["show", "--no-ext-diff", "--no-textconv", "--format=", sha], opts);
  if (!run.ok) return failure(`commit:${sha}`, "patch", "unavailable", run.detail ?? "git show failed", limits);
  let patch = run.stdout;
  let truncated = run.truncated;
  const byteLength = Buffer.byteLength(patch, "utf8");
  if (byteLength > maxBytes) {
    truncated = true;
    patch = Buffer.from(patch, "utf8").subarray(0, maxBytes).toString("utf8");
    limits.push(`patch-bytes:${maxBytes}`);
  }
  return {
    status: truncated ? "partial" : "ok",
    ref: `commit:${sha}`,
    view: "patch",
    patch,
    truncated,
    limits,
  };
}

async function compareView(
  runner: CommandRunner,
  workdir: string,
  base: string,
  head: string,
  opts: { readonly limit?: number; readonly signal?: AbortSignal },
  limits: string[],
): Promise<ActivityGetOutcome> {
  const safe = (value: string) => value === "HEAD" || HEX_RE.test(value);
  if (!safe(base) || !safe(head)) {
    return failure(`commit:${base}`, "compare", "invalid", "compare refs must be hex shas or HEAD", limits);
  }
  const maxEntries = boundedEntries(opts.limit, limits);
  const run = await runBoundedGit(
    runner,
    workdir,
    ["diff", "--name-status", "-z", "--no-ext-diff", "--no-textconv", base, head],
    opts,
  );
  if (!run.ok) return failure(`commit:${base}`, "compare", "unavailable", run.detail ?? "git diff failed", limits);
  const parsed = parseNameStatusZ(run.stdout);
  if (parsed.malformed > 0) limits.push(`malformed-records:${parsed.malformed}`);
  const files = parsed.files.slice(0, maxEntries).map((f) => ({
    path: f.path,
    status: f.status,
    ...(f.previousPath === undefined ? {} : { previousPath: f.previousPath }),
  }));
  if (parsed.files.length > maxEntries) limits.push(`max-entries:${maxEntries}`);
  return { status: "ok", ref: `commit:${base}`, view: "compare", files, truncated: run.truncated, limits };
}

async function worktreeView(
  runner: CommandRunner,
  workdir: string,
  sha: string,
  opts: { readonly limit?: number; readonly signal?: AbortSignal },
  limits: string[],
): Promise<ActivityGetOutcome> {
  const maxEntries = boundedEntries(opts.limit, limits);
  const run = await runBoundedGit(runner, workdir, ["ls-tree", "-r", "--name-only", "-z", sha], opts);
  if (!run.ok) return failure(`commit:${sha}`, "worktree", "unavailable", run.detail ?? "git ls-tree failed", limits);
  const paths = run.stdout.split("\x00").filter((p) => p !== "");
  const files = paths.slice(0, maxEntries).map((path) => ({ path }));
  if (paths.length > maxEntries) limits.push(`max-entries:${maxEntries}`);
  return { status: "ok", ref: `commit:${sha}`, view: "worktree", files, truncated: run.truncated, limits };
}

function boundedEntries(limit: number | undefined, limits: string[]): number {
  if (limit === undefined) return HARD_GET_ENTRIES;
  if (!Number.isInteger(limit) || limit < 1) return HARD_GET_ENTRIES;
  if (limit > HARD_GET_ENTRIES) {
    limits.push(`max-entries:${HARD_GET_ENTRIES}`);
    return HARD_GET_ENTRIES;
  }
  return limit;
}
