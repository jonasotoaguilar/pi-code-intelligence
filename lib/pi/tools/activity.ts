/**
 * Experimental `activity_search` / `activity_get` tools (ADR-0019 §5,
 * proposal P5). Local-first repository activity: commits from local git
 * history, issues/PRs only through an optional structured host adapter the
 * composition root injects.
 *
 * Registration is the parent's decision: `registerActivityTools` registers
 * both tools only when the gate allows it (`enabled` not false; the parent
 * gates by calling it only while `features.repositoryActivity` is on)
 * AND a service exists. The factories
 * themselves return plain tool definitions for tests and alternate hosts.
 * Execution never throws into the host loop: a missing/throwing service,
 * a denied workdir, or any service failure renders as an honest
 * `unavailable`/`invalid`/`not-found` result with `isError: true`.
 * Output is compact and bounded (the service owns caps and pagination);
 * every item carries a recoverable handle for `activity_get`. Read-only:
 * no mutation path exists in either tool.
 */

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import Type, { type Static } from "typebox";

import type { ActivityService } from "../../intelligence/activity/service.ts";
import type {
  ActivityGetOutcome,
  ActivityItem,
  ActivitySearchOutcome,
  ActivityView,
} from "../../intelligence/activity/types.ts";

export const ACTIVITY_SEARCH_TOOL_NAME = "activity_search";
export const ACTIVITY_GET_TOOL_NAME = "activity_get";

export const ACTIVITY_SEARCH_TOOL_LABEL = "Activity Search";
export const ACTIVITY_GET_TOOL_LABEL = "Activity Get";

export const ACTIVITY_SEARCH_PROMPT_SNIPPET = "Activity Search with activity_search: commits/issues/PRs";
export const ACTIVITY_GET_PROMPT_SNIPPET = "Activity Get with activity_get: item details by ref";

export const ACTIVITY_SEARCH_TOOL_DESCRIPTION =
  "Repository activity: local commit history plus issues/pull requests when a structured host adapter is configured. " +
  "Use it first when the task is a bug fix or triage, a new feature or change whose prior work may exist, or a history/ownership/why question: query task keywords plus paths/symbols to find related commits, issues and PRs. For fix/triage, filter types:[\"issue\", \"pull-request\"], state:\"open\", include:[\"src/...\"] to surface related bug reports and in-progress work; for a feature, look for open WIP issues/PRs and prior commits; follow hits with activity_get. Skip it for direct known-file reads/edits, formatting, test runs or simple mechanical changes unless history or related work matters; empty/unavailable is cheap. " +
  "Returns compact grouped results with recoverable refs for activity_get, provenance (local-history vs host-adapter), state and freshness. " +
  "An open issue/PR is a proposal, never an approved decision; inferred co-change is never stated intent. " +
  "Read-only and bounded: use limit/offset; limits are named, never silent. " +
  'Example: activity_search({query:"refresh token rotation", types:["commit"], limit:5})';

export const ACTIVITY_GET_TOOL_DESCRIPTION =
  "Read one repository activity item by its recoverable ref from activity_search (commit:<sha>, issue:<n>, pull-request:<n>), with a bounded view: " +
  "summary (message/body/trailers, touched paths, changed symbols), patch (bounded git-authoritative diff), compare (paths changed vs HEAD), or worktree (paths at the ref). " +
  "Read-only; malformed refs and unknown views are refused before any command runs, and post-cutoff items are refused rather than leaked.";

const strict = { additionalProperties: false } as const;
const nonEmpty = Type.String({ minLength: 1, maxLength: 500 });

export const ActivityItemTypeSchema = Type.Enum(["commit", "issue", "pull-request"] as const);
export const ActivityStateFilterSchema = Type.Enum(["open", "closed", "merged", "committed", "draft", "unknown"] as const);
export const ActivityViewSchema = Type.Enum(["summary", "patch", "compare", "worktree"] as const);

export const ActivitySearchInputSchema = Type.Object(
  {
    query: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description: "Words, symbol or path to find in commit messages, paths, changed symbols, or structured titles/bodies.",
      }),
    ),
    types: Type.Optional(
      Type.Array(ActivityItemTypeSchema, {
        description: 'Activity kinds to include; omit for commits plus structured items when an adapter is configured.',
      }),
    ),
    state: Type.Optional(ActivityStateFilterSchema),
    include: Type.Optional(
      Type.Array(nonEmpty, { description: "Repo-relative path prefixes an item must touch." }),
    ),
    exclude: Type.Optional(
      Type.Array(nonEmpty, { description: "Repo-relative path prefixes an item must not touch." }),
    ),
    workdir: Type.Optional(
      Type.String({ minLength: 1, maxLength: 4096, description: "Workspace directory; defaults to the session workspace." }),
    ),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "Maximum items to return (default 10)." })),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 10_000, description: "Pagination offset (default 0)." })),
  },
  strict,
);
export type ActivitySearchInput = Static<typeof ActivitySearchInputSchema>;

export const ActivityGetInputSchema = Type.Object(
  {
    ref: Type.String({
      minLength: 1,
      maxLength: 300,
      description: "Recoverable handle from activity_search, e.g. commit:<sha>, a short sha, issue:42, or pull-request:7.",
    }),
    view: ActivityViewSchema,
    workdir: Type.Optional(
      Type.String({ minLength: 1, maxLength: 4096, description: "Workspace directory; defaults to the session workspace." }),
    ),
    limit: Type.Optional(
      Type.Integer({ minimum: 1, maximum: 262144, description: "Bound for patch bytes or listed paths (service caps apply)." }),
    ),
  },
  strict,
);
export type ActivityGetInput = Static<typeof ActivityGetInputSchema>;

export interface ActivityToolDeps {
  /** Re-read on every call so a closed/replaced service answers unavailable. */
  service(): ActivityService | undefined;
  /**
   * Set by the composition root from `features.repositoryActivity`. Only
   * `registerActivityTools` consults it; the factories stay pure. The
   * parent wires registration itself, so it may omit this and gate by
   * only calling the registrar while the feature is on; an explicit
   * `false` always refuses registration.
   */
  enabled?: boolean;
}

type AnyToolDefinition = ToolDefinition<typeof ActivitySearchInputSchema, { status: string }>;

function ctxWorkdir(ctx: unknown): string | undefined {
  if (ctx !== null && typeof ctx === "object" && typeof (ctx as { cwd?: unknown }).cwd === "string") {
    return (ctx as { cwd: string }).cwd;
  }
  return undefined;
}

function textResult(text: string, structured: unknown, isError: boolean) {
  return {
    content: [{ type: "text" as const, text }],
    details: { status: (structured as { status: string }).status },
    structuredContent: structured,
    ...(isError ? { isError: true } : {}),
  };
}

function unavailableSearch(query: ActivitySearchInput): ActivitySearchOutcome {
  return {
    status: "unavailable",
    detail: "repository activity service is unavailable",
    limits: [`query:${query.query ?? ""}`],
  };
}

function unavailableGet(ref: string, view: ActivityView): ActivityGetOutcome {
  return { status: "unavailable", ref, view, detail: "repository activity service is unavailable", limits: [] };
}

const SEARCH_ERROR_STATUSES: ReadonlySet<string> = new Set(["unknown", "unavailable", "invalid", "denied", "cutoff-violation"]);
const GET_ERROR_STATUSES: ReadonlySet<string> = new Set(["invalid", "not-found", "unavailable", "denied", "cutoff-violation"]);

export function createActivitySearchTool(deps: ActivityToolDeps): AnyToolDefinition {
  return {
    name: ACTIVITY_SEARCH_TOOL_NAME,
    label: ACTIVITY_SEARCH_TOOL_LABEL,
    description: ACTIVITY_SEARCH_TOOL_DESCRIPTION,
    promptSnippet: ACTIVITY_SEARCH_PROMPT_SNIPPET,
    promptGuidelines: [
      "For a bug fix/triage, a new feature or change with possible prior work, or a history/ownership/why question, start with activity_search once: task terms + paths/symbols; fix/triage: types issue/pull-request + state open + include paths; feature: open issues/PRs + commits; follow refs with activity_get. Skip it for direct known-file reads/edits or simple mechanical changes unless history/related work matters; empty/unavailable is cheap.",
    ],
    parameters: ActivitySearchInputSchema,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      let outcome: ActivitySearchOutcome;
      try {
        const service = deps.service();
        outcome =
          service === undefined
            ? unavailableSearch(params)
            : await service.search({
                ...(params.query === undefined ? {} : { query: params.query }),
                ...(params.types === undefined ? {} : { types: [...params.types] }),
                ...(params.state === undefined ? {} : { state: params.state }),
                ...(params.include === undefined ? {} : { include: [...params.include] }),
                ...(params.exclude === undefined ? {} : { exclude: [...params.exclude] }),
                workdir: params.workdir ?? ctxWorkdir(ctx),
                ...(params.limit === undefined ? {} : { limit: params.limit }),
                ...(params.offset === undefined ? {} : { offset: params.offset }),
              });
      } catch {
        outcome = unavailableSearch(params);
      }
      return textResult(
        renderSearch(outcome),
        outcome,
        SEARCH_ERROR_STATUSES.has(outcome.status),
      ) as never;
    },
  };
}

export function createActivityGetTool(deps: ActivityToolDeps): ToolDefinition<typeof ActivityGetInputSchema, { status: string }> {
  return {
    name: ACTIVITY_GET_TOOL_NAME,
    label: ACTIVITY_GET_TOOL_LABEL,
    description: ACTIVITY_GET_TOOL_DESCRIPTION,
    promptSnippet: ACTIVITY_GET_PROMPT_SNIPPET,
    promptGuidelines: ["Use activity_get with a ref from activity_search to read summary/patch/compare/worktree details."],
    parameters: ActivityGetInputSchema,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      let outcome: ActivityGetOutcome;
      try {
        const service = deps.service();
        outcome =
          service === undefined
            ? unavailableGet(params.ref, params.view)
            : await service.get(params.ref, params.view, {
                workdir: params.workdir ?? ctxWorkdir(ctx),
                ...(params.limit === undefined ? {} : { limit: params.limit }),
              });
      } catch {
        outcome = unavailableGet(params.ref, params.view);
      }
      return textResult(renderGet(outcome), outcome, GET_ERROR_STATUSES.has(outcome.status)) as never;
    },
  };
}

/**
 * Register both experimental tools. Returns `registered: false` without
 * touching the host when the gate is off or no service exists — the parent
 * wires this behind `features.repositoryActivity` only.
 */
export function registerActivityTools(
  pi: Pick<ExtensionAPI, "registerTool">,
  deps: ActivityToolDeps,
): { registered: boolean } {
  if (deps.enabled === false) return { registered: false };
  let serviceAvailable = false;
  try {
    serviceAvailable = deps.service() !== undefined;
  } catch {
    serviceAvailable = false;
  }
  if (!serviceAvailable) return { registered: false };
  pi.registerTool(createActivitySearchTool(deps) as never);
  pi.registerTool(createActivityGetTool(deps) as never);
  return { registered: true };
}

// ---------------------------------------------------------------------------
// Compact rendering: bounded lines, recoverable handles, named limits.
// ---------------------------------------------------------------------------

function renderItem(item: ActivityItem): string {
  const parts = [
    `- ${item.ref} [${item.type}/${item.state}/${item.provenance}/${item.freshness}] ${item.title}`,
  ];
  if (item.timestamp !== undefined) parts.push(`  date: ${item.timestamp}`);
  if (item.author !== undefined) parts.push(`  author: ${item.author}`);
  if (item.paths.length > 0) parts.push(`  paths: ${item.paths.slice(0, 8).join(", ")}${item.paths.length > 8 ? ` (+${item.paths.length - 8} more)` : ""}`);
  if (item.changedSymbols !== undefined && item.changedSymbols.length > 0) {
    parts.push(`  symbols: ${item.changedSymbols.slice(0, 8).join(", ")}`);
  }
  if (item.explicitRefs !== undefined && item.explicitRefs.length > 0) {
    parts.push(`  explicit refs: ${item.explicitRefs.join(", ")}`);
  }
  if (item.score !== undefined) parts.push(`  score: ${item.score}`);
  return parts.join("\n");
}

export function renderSearch(outcome: ActivitySearchOutcome): string {
  if ("detail" in outcome) {
    return [
      `Activity search: ${outcome.status}`,
      `Detail: ${outcome.detail}`,
      ...(outcome.limits.length > 0 ? [`Limits: ${outcome.limits.join("; ")}`] : []),
    ].join("\n");
  }
  const lines: string[] = [
    `Activity search: ${outcome.status} — ${outcome.total} item(s), showing ${outcome.items.length} (offset ${outcome.offset}, limit ${outcome.limit})`,
    `Sources: commits=${outcome.sources.commits}, structured=${outcome.sources.structured}`,
  ];
  for (const group of outcome.groups) {
    lines.push(`${group.type}:`);
    for (const item of group.items) lines.push(renderItem(item));
  }
  if (outcome.items.length === 0) lines.push("(no matching activity)");
  if (outcome.nextOffset !== undefined) lines.push(`Next offset: ${outcome.nextOffset}`);
  if (outcome.limits.length > 0) lines.push(`Limits: ${outcome.limits.join("; ")}`);
  return lines.join("\n");
}

export function renderGet(outcome: ActivityGetOutcome): string {
  if ("detail" in outcome) {
    return [`Activity get: ${outcome.status} (${outcome.ref}, view ${outcome.view})`, `Detail: ${outcome.detail}`].join("\n");
  }
  const lines: string[] = [`Activity get: ${outcome.status} — ${outcome.ref} [view ${outcome.view}]`];
  if (outcome.item !== undefined) lines.push(renderItem(outcome.item));
  if (outcome.summary !== undefined) {
    if (outcome.summary.body !== undefined && outcome.summary.body !== "") {
      lines.push("Body:");
      lines.push(outcome.summary.body.slice(0, 4000));
    }
    if (outcome.summary.trailers.length > 0) {
      lines.push(`Trailers: ${outcome.summary.trailers.map((t) => `${t.key}: ${t.value}`).join("; ")}`);
    }
    if (outcome.summary.changedSymbols.length > 0) {
      lines.push(`Changed symbols: ${outcome.summary.changedSymbols.slice(0, 20).join(", ")}`);
    }
    if (outcome.summary.coChange.length > 0) {
      lines.push(
        `Co-change (inferred signal only): ${outcome.summary.coChange.map((c) => `${c.path} ×${c.count}`).join(", ")}`,
      );
    }
  }
  if (outcome.patch !== undefined) {
    lines.push("Patch:");
    lines.push(outcome.patch);
    if (outcome.truncated === true) lines.push("(patch truncated by the byte bound; Limits names it)");
  }
  if (outcome.files !== undefined) {
    lines.push("Files:");
    for (const file of outcome.files.slice(0, 50)) {
      lines.push(`- ${file.path}${file.status === undefined ? "" : ` [${file.status}]`}`);
    }
    if (outcome.files.length > 50) lines.push(`(+${outcome.files.length - 50} more; Limits names the bound)`);
  }
  if (outcome.limits.length > 0) lines.push(`Limits: ${outcome.limits.join("; ")}`);
  return lines.join("\n");
}
