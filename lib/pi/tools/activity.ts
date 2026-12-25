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
  "Repository activity: local commit history plus issues/pull requests when a structured host adapter is configured. Use it first for a bug fix or triage, a new feature or change whose prior work may exist, or a history/ownership/why question: query task terms + paths/symbols. Fix/triage: types:[\"issue\",\"pull-request\"], state:\"open\", include:[\"src/...\"] for related bug reports/WIP; feature: open WIP issues/PRs + prior commits; follow hits with activity_get. Skip it for direct known-file reads/edits, formatting, tests or mechanical changes unless history matters; empty/unavailable is cheap. An open issue/PR is a proposal, never an approved decision; inferred co-change is never intent. Read-only; limit/offset named. Example: activity_search({query:\"refresh token rotation\", types:[\"commit\"], limit:5})";

export const ACTIVITY_GET_TOOL_DESCRIPTION =
  "Read one activity item by its recovered ref from activity_search (commit:<sha>, issue:<n>, pull-request:<n>) with bounded summary, patch, compare or worktree views. Read-only; malformed refs/unknown views refused before any command; post-cutoff items refused, never leaked.";

const strict = { additionalProperties: false } as const;
const nonEmpty = Type.String({ minLength: 1, maxLength: 500 });

export const ActivityItemTypeSchema = Type.Enum(["commit", "issue", "pull-request"] as const);
export const ActivityStateFilterSchema = Type.Enum(["open", "closed", "merged", "committed", "draft", "unknown"] as const);
export const ActivityViewSchema = Type.Enum(["summary", "patch", "compare", "worktree"] as const);

export const ActivitySearchSourcesSchema = Type.Object({
  commits: Type.Union([
    Type.Literal("ok"),
    Type.Literal("partial"),
    Type.Literal("unknown"),
    Type.Literal("unavailable"),
    Type.Literal("skipped"),
  ]),
  structured: Type.Union([
    Type.Literal("ok"),
    Type.Literal("partial"),
    Type.Literal("unavailable"),
    Type.Literal("skipped"),
  ]),
});

export const ActivityItemSchema = Type.Object({
  ref: Type.String(),
  id: Type.String(),
  type: ActivityItemTypeSchema,
  title: Type.String(),
  summary: Type.String(),
  paths: Type.Array(Type.String()),
  timestamp: Type.Optional(Type.String()),
  state: ActivityStateFilterSchema,
  provenance: Type.Union([Type.Literal("local-history"), Type.Literal("host-adapter")]),
  linkProvenance: Type.Union([Type.Literal("explicit"), Type.Literal("inferred"), Type.Literal("none")]),
  freshness: Type.Union([
    Type.Literal("fresh"),
    Type.Literal("aging"),
    Type.Literal("stale"),
    Type.Literal("unknown"),
  ]),
  score: Type.Optional(Type.Number()),
  changedSymbols: Type.Optional(Type.Array(Type.String())),
  explicitRefs: Type.Optional(Type.Array(Type.String())),
  author: Type.Optional(Type.String()),
});

export const ActivityGroupSchema = Type.Object({
  type: ActivityItemTypeSchema,
  items: Type.Array(ActivityItemSchema),
});

export const ActivitySearchOutcomeSchema = Type.Union([
  Type.Object({
    status: Type.Union([Type.Literal("ok"), Type.Literal("partial")]),
    items: Type.Array(ActivityItemSchema),
    groups: Type.Array(ActivityGroupSchema),
    total: Type.Number(),
    offset: Type.Number(),
    limit: Type.Number(),
    nextOffset: Type.Optional(Type.Number()),
    limits: Type.Array(Type.String()),
    sources: ActivitySearchSourcesSchema,
  }),
  Type.Object({
    status: Type.Union([
      Type.Literal("unknown"),
      Type.Literal("unavailable"),
      Type.Literal("invalid"),
      Type.Literal("denied"),
      Type.Literal("cutoff-violation"),
    ]),
    detail: Type.String(),
    limits: Type.Array(Type.String()),
    sources: Type.Optional(ActivitySearchSourcesSchema),
  }),
]);

export const ActivitySummarySchema = Type.Object({
  title: Type.String(),
  body: Type.Optional(Type.String()),
  trailers: Type.Array(Type.Object({ key: Type.String(), value: Type.String() })),
  paths: Type.Array(Type.String()),
  changedSymbols: Type.Array(Type.String()),
  explicitRefs: Type.Array(Type.String()),
  coChange: Type.Array(Type.Object({ path: Type.String(), count: Type.Number() })),
});

export const ActivityGetOutcomeSchema = Type.Union([
  Type.Object({
    status: Type.Union([Type.Literal("ok"), Type.Literal("partial")]),
    ref: Type.String(),
    view: ActivityViewSchema,
    item: Type.Optional(ActivityItemSchema),
    summary: Type.Optional(ActivitySummarySchema),
    patch: Type.Optional(Type.String()),
    files: Type.Optional(
      Type.Array(
        Type.Object({
          path: Type.String(),
          status: Type.Optional(Type.String()),
          previousPath: Type.Optional(Type.String()),
        }),
      ),
    ),
    truncated: Type.Optional(Type.Boolean()),
    limits: Type.Array(Type.String()),
  }),
  Type.Object({
    status: Type.Union([
      Type.Literal("invalid"),
      Type.Literal("not-found"),
      Type.Literal("unavailable"),
      Type.Literal("denied"),
      Type.Literal("cutoff-violation"),
    ]),
    ref: Type.String(),
    view: ActivityViewSchema,
    detail: Type.String(),
    limits: Type.Array(Type.String()),
  }),
]);

export const ActivitySearchInputSchema = Type.Object(
  {
    query: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description: "Words/symbol/path in commits, paths, symbols or issue/PR text.",
      }),
    ),
    types: Type.Optional(
      Type.Array(ActivityItemTypeSchema, {
        description: 'Activity types; omit for commits plus structured items when configured.',
      }),
    ),
    state: Type.Optional(ActivityStateFilterSchema),
    include: Type.Optional(
      Type.Array(nonEmpty, { description: "Path prefixes the item must touch." }),
    ),
    exclude: Type.Optional(
      Type.Array(nonEmpty, { description: "Path prefixes to exclude." }),
    ),
    workdir: Type.Optional(
      Type.String({ minLength: 1, maxLength: 4096, description: "Workspace directory; defaults to the session workspace." }),
    ),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "Max items (default 10)." })),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 10_000, description: "Offset." })),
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
      Type.Integer({ minimum: 1, maximum: 262144, description: "Patch/path bound (caps apply)." }),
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
      "For a bug fix/triage, new feature/change with possible prior work, or history/ownership/why question, start with activity_search once (task terms + paths/symbols; fix/triage: types issue/pull-request + state open + include paths; feature: open issues/PRs + commits); follow refs with activity_get. Skip it for direct known-file reads/edits or simple mechanical changes; empty/unavailable is cheap.",
    ],
    parameters: ActivitySearchInputSchema,
    outputSchema: ActivitySearchOutcomeSchema,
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
    promptGuidelines: ["Use activity_get with a ref for details."],
    parameters: ActivityGetInputSchema,
    outputSchema: ActivityGetOutcomeSchema,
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
