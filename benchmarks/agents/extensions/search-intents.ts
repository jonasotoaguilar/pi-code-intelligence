/**
 * Arm SI's benchmark-only multi-valued `command` experiment, on the real tool name `search` and
 * the production `createSearchTool` handler.
 *
 * The arm suppresses the package's production `search` registration (`features.search: false`)
 * and registers this bench extension's tool under the same name `search`. Its schema is the
 * production SearchInputSchema plus optional `command`:
 *
 *   grep     -> forced text/literal evidence (grep-style controls pass through)
 *   symbols  -> definition query (bare identifier)
 *   tests    -> test-candidate query
 *   callers  -> direct callers query
 *   impact   -> impact query
 *   related  -> related/context query
 *   flow     -> execution/data-flow query
 *
 * `command` accepts one value or an array (deduped, order-preserving, 1..7 values). Unknown,
 * empty or malformed values are refused by name before any backend runs. Omitting `command`
 * invokes the production handler with untouched params and returns its result verbatim (content
 * and details), so the control path stays byte-identical to production search.
 *
 * Confounds (benchmark-only; no production lib edits): the bench instance uses the bench search
 * provider composition (`defaultSearchProviders`/`defaultResolveWorkspace`) rather than the
 * product keeper/telemetry/delivered composition, and the search_many companion is not advertised.
 * Explicit commands execute sequentially per requested command with per-command coverage,
 * cross-section line dedupe and a never-complete footer; results are not claimed complete.
 */

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import Type, { type Static } from "typebox";

import {
  SEARCH_TOOL_NAME,
  SearchInputSchema,
  createSearchTool,
  resolveAutoMode,
  structuralQueryFor,
  type SearchToolDeps,
  type SearchToolDetails,
} from "../../../lib/pi/tools/search.ts";
import { defaultResolveWorkspace, defaultSearchProviders } from "./search-pipeline.ts";

export const SEARCH_INTENTS_TOOL_NAME = SEARCH_TOOL_NAME;

/** Vetted evidence vocabulary; each value maps to a distinct production query shape. */
export const SEARCH_INTENT_COMMANDS = [
  "grep",
  "symbols",
  "tests",
  "callers",
  "impact",
  "related",
  "flow",
] as const;
export type SearchIntentCommand = (typeof SEARCH_INTENT_COMMANDS)[number];

export const SEARCH_INTENTS_DESCRIPTION =
  "Ask search first with a required `query` and an optional `command` evidence selector. Pass one " +
  "command (command:\"grep\") or several at once (command:[\"symbols\", \"tests\", \"impact\"]) and get " +
  "one combined answer with a section and a coverage reservation per requested evidence type. " +
  "Commands: grep = literal/regex text hits (bridge: `grep -rn X` becomes " +
  "search({query:\"X\", command:\"grep\"})); symbols = a symbol definition; tests = test candidates " +
  "for an anchor; callers = direct callers; impact = who calls / what breaks if this changes; " +
  "related = related context; flow = execution/data flow through the anchor. Omit command for " +
  "production auto routing by query shape (literal text, paths/globs, identifiers, questions, and " +
  "multi-intent queries). Explicit commands are never silently ignored: unknown, empty or " +
  "malformed values are refused by name, duplicates are deduped, and missing evidence is reported " +
  "as partial/unresolved rather than complete. Callers are direct edges only (re-export closure is " +
  "a gap); tests are static candidates, not proof of coverage; empty means no match within " +
  "scope/coverage, not proof of absence. Prefer search over bash grep/rg/find/ls/cat/sed/awk for " +
  "discovery; bash stays for builds, tests, git and running programs.";

export const SEARCH_INTENTS_PROMPT_SNIPPET =
  "Explore with search: required query plus command grep|symbols|tests|callers|impact|related|flow (single or array) in one call; omit command for auto";

export const SEARCH_INTENTS_PROMPT_GUIDELINES = [
  "Combine same-anchor evidence in one search call: command:[\"symbols\",\"tests\",\"impact\"] answers definition, tests and impact together; never split it into bash greps.",
  "Omit command for auto routing (questions, literals, path/glob); grep only for literal/regex text; callers are direct only and tests are static candidates.",
] as const;

export const SearchIntentsInputSchema = Type.Object(
  {
    ...SearchInputSchema.properties,
    command: Type.Optional(
      Type.Union(
        [
          Type.Enum(SEARCH_INTENT_COMMANDS, {
            description:
              "Single evidence intent: grep (text), symbols (definition), tests (test candidates), callers (direct callers), impact (callers/impact), related (related context), flow (execution flow).",
          }),
          Type.Array(Type.Enum(SEARCH_INTENT_COMMANDS), {
            minItems: 1,
            maxItems: SEARCH_INTENT_COMMANDS.length,
            description:
              "Several evidence intents combined in one call, e.g. [\"symbols\", \"tests\", \"impact\"]. Duplicates are deduped.",
          }),
        ],
        {
          description:
            "Optional evidence intent(s): grep|symbols|tests|callers|impact|related|flow, or an array of them (deduped, <=7). Omit for production auto routing.",
        },
      ),
    ),
  },
  { additionalProperties: false },
);
export type SearchIntentsInput = Static<typeof SearchIntentsInputSchema>;

export type NormalizeSearchIntentCommandsResult =
  | { readonly commands: readonly SearchIntentCommand[] | undefined; readonly error?: undefined }
  | { readonly commands?: undefined; readonly error: string };

function renderValue(value: unknown): string {
  if (typeof value === "string") return value.length === 0 ? "(empty string)" : value;
  if (value === null) return "null";
  return String(value);
}

function refusal(detail: string): string {
  return (
    `search: ${detail}; valid commands: ${SEARCH_INTENT_COMMANDS.join(", ")} ` +
    `(pass one value, an array of them, or omit command for auto)`
  );
}

/** Normalize single/array/omitted `command`. Pure and exported for tests; refuses by name. */
export function normalizeSearchIntentCommands(
  input: unknown,
): NormalizeSearchIntentCommandsResult {
  if (input === undefined) {
    return { commands: undefined };
  }
  const values: unknown[] = Array.isArray(input) ? input : [input];
  if (values.length === 0) {
    return { commands: undefined, error: refusal("command array is empty") };
  }
  const deduped: SearchIntentCommand[] = [];
  for (const value of values) {
    if (typeof value === "string" && value.trim().length === 0) {
      return { commands: undefined, error: refusal("command is empty") };
    }
    if (typeof value !== "string" || !(SEARCH_INTENT_COMMANDS as readonly string[]).includes(value)) {
      return { commands: undefined, error: refusal(`unknown command "${renderValue(value)}"`) };
    }
    const command = value as SearchIntentCommand;
    if (!deduped.includes(command)) {
      deduped.push(command);
    }
  }
  if (deduped.length > SEARCH_INTENT_COMMANDS.length) {
    return {
      commands: undefined,
      error: refusal(`too many commands (${deduped.length} > ${SEARCH_INTENT_COMMANDS.length})`),
    };
  }
  return { commands: deduped };
}

function quoteLiteral(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith("`") && trimmed.endsWith("`")))
  ) {
    return value;
  }
  const quote = !value.includes('"') ? '"' : !value.includes("'") ? "'" : "`";
  return `${quote}${value}${quote}`;
}

const TEXT_CONTROL_FIELDS = ["regex", "ignoreCase", "context", "output_mode", "include", "exclude"] as const;

/** The query text each command sends to the production search handler. Exported for tests. */
export function commandQueryFor(
  command: SearchIntentCommand,
  raw: string,
  params: Readonly<Record<string, unknown>> = {},
): string {
  switch (command) {
    case "grep": {
      if (
        TEXT_CONTROL_FIELDS.some((field) => params[field] !== undefined) ||
        resolveAutoMode(raw) === "text"
      ) {
        return raw;
      }
      return quoteLiteral(raw);
    }
    case "symbols":
      return structuralQueryFor("symbol", raw);
    case "tests":
      return resolveAutoMode(raw) === "tests" ? raw : `which tests cover ${raw}?`;
    case "callers":
      return structuralQueryFor("callers", raw);
    case "impact":
      return structuralQueryFor("impact", raw);
    case "related":
      return resolveAutoMode(raw) === "related" ? raw : `related context for ${raw}`;
    case "flow":
      return structuralQueryFor("flow", raw);
  }
}

export interface SearchIntentsDetails {
  readonly commands: readonly string[];
  readonly mode?: string;
  readonly modes?: readonly string[];
  readonly statuses?: Readonly<Record<string, string>>;
}

type CommandStatus = "answered" | "partial(fallback)" | "unresolved";

interface SubcallOutcome {
  readonly text: string;
  readonly mode: string;
  readonly isError: boolean;
}

function statusOf(outcome: SubcallOutcome): CommandStatus {
  if (outcome.isError || outcome.text.trim().length === 0) {
    return "unresolved";
  }
  if (/structural retrieval unavailable|fell back to/i.test(outcome.text)) {
    return "partial(fallback)";
  }
  if (/no matches found|no matching evidence|\[search: no match/i.test(outcome.text)) {
    return "unresolved";
  }
  return "answered";
}

export interface SearchIntentsDeps extends Partial<SearchToolDeps> {
  /** Test seam: override the production tool instance (default constructs createSearchTool). */
  readonly inner?: ToolDefinition<typeof SearchInputSchema, SearchToolDetails>;
}

function createInner(deps: SearchIntentsDeps): ToolDefinition<typeof SearchInputSchema, SearchToolDetails> {
  if (deps.inner !== undefined) {
    return deps.inner;
  }
  const { inner: _ignored, ...base } = deps;
  return createSearchTool({
    ...base,
    resolveWorkspace: base.resolveWorkspace ?? defaultResolveWorkspace,
    allowedTools: base.allowedTools ?? (() => [SEARCH_TOOL_NAME]),
    providers: base.providers ?? defaultSearchProviders,
  });
}

export function createSearchIntentsTool(
  deps: SearchIntentsDeps = {},
): ToolDefinition<typeof SearchIntentsInputSchema, SearchIntentsDetails> {
  const inner = createInner(deps);

  async function runSubcall(
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ): Promise<SubcallOutcome> {
    const result = (await inner.execute(
      toolCallId,
      params as never,
      signal,
      onUpdate as never,
      ctx as never,
    )) as unknown as {
      content?: readonly { text?: string }[];
      isError?: boolean;
      details?: { mode?: string };
    };
    return {
      text: (result.content ?? []).map((block) => block.text ?? "").join(""),
      mode: result.details?.mode ?? "unknown",
      isError: result.isError === true,
    };
  }

  function withDedupe(lines: string[], seen: Set<string>, counter: { removed: number }): string[] {
    const kept: string[] = [];
    for (const line of lines) {
      if (line.trim().length === 0) {
        kept.push(line);
        continue;
      }
      if (seen.has(line)) {
        counter.removed += 1;
        continue;
      }
      seen.add(line);
      kept.push(line);
    }
    return kept;
  }

  return {
    name: SEARCH_INTENTS_TOOL_NAME,
    label: "Search",
    description: SEARCH_INTENTS_DESCRIPTION,
    promptSnippet: SEARCH_INTENTS_PROMPT_SNIPPET,
    promptGuidelines: [...SEARCH_INTENTS_PROMPT_GUIDELINES],
    parameters: SearchIntentsInputSchema,
    async execute(
      toolCallId: string,
      params: SearchIntentsInput,
      signal: AbortSignal | undefined,
      onUpdate: unknown,
      ctx: unknown,
    ) {
      const raw = params as unknown as Record<string, unknown>;
      const command = raw.command;
      if (command === undefined) {
        // Untouched production params and verbatim result: omitted `command` is the control path.
        // The production details shape rides along verbatim, hence the cast at this one boundary.
        return (await inner.execute(
          toolCallId,
          raw as never,
          signal,
          onUpdate as never,
          ctx as never,
        )) as never;
      }
      if (typeof raw.query !== "string" || raw.query.trim().length === 0) {
        return {
          content: [{ type: "text" as const, text: 'search: "query" is required (nonempty string).' }],
          details: { commands: [] } as SearchIntentsDetails,
          isError: true,
        };
      }
      const normalized = normalizeSearchIntentCommands(command);
      if (normalized.error !== undefined) {
        return {
          content: [{ type: "text" as const, text: normalized.error }],
          details: { commands: [] } as SearchIntentsDetails,
          isError: true,
        };
      }

      const query = raw.query;
      const commands = normalized.commands ?? [];
      const { command: _command, ...baseParams } = raw;
      try {
        const seen = new Set<string>();
        const counter = { removed: 0 };
        const statuses: Record<string, string> = {};
        const sections: string[] = [];
        const modes: string[] = [];
        for (const commandName of commands) {
          const transformed = commandQueryFor(commandName, query, baseParams);
          const outcome = await runSubcall(
            toolCallId,
            { ...baseParams, query: transformed },
            signal,
            onUpdate,
            ctx,
          );
          modes.push(outcome.mode);
          const status = statusOf(outcome);
          statuses[commandName] = status;
          const body = withDedupe(outcome.text.trim().split("\n"), seen, counter).join("\n");
          sections.push(`## ${commandName} (${outcome.mode})\n${body}`);
        }

        const reservations = commands.map((commandName) => `${commandName}=${statuses[commandName]}`).join("; ");
        const unresolved = commands.filter((commandName) => statuses[commandName] === "unresolved");
        const partial = commands.filter((commandName) => statuses[commandName] === "partial(fallback)");
        const coverage =
          `Coverage: ${reservations}; combined results are never claimed complete (each section's own scope note is the underlying tool's). ` +
          (partial.length > 0 ? `Partial (fallback): ${partial.join(", ")}. ` : "") +
          (unresolved.length > 0 ? `Unresolved: ${unresolved.join(", ")}. ` : "") +
          `Duplicates removed: ${counter.removed} line(s). ` +
          `Callers are direct edges only; tests are static candidates, not proof of coverage; ` +
          `empty or fallback evidence does not prove absence — verify named gaps with read.`;
        const text =
          `[search: commands=${commands.join(",")} modes=${modes.join("+")}]\n` +
          `Evidence reservations: ${reservations}\n` +
          `${sections.join("\n")}\n${coverage}`;
        return {
          content: [{ type: "text" as const, text }],
          details: {
            commands: [...commands],
            modes: [...modes],
            statuses: { ...statuses },
          } as SearchIntentsDetails,
        };
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return {
          content: [{ type: "text" as const, text: `search: ${detail}` }],
          details: { commands: [] } as SearchIntentsDetails,
          isError: true,
        };
      }
    },
  };
}

export function searchIntentsExtension(pi: ExtensionAPI): void {
  pi.registerTool(createSearchIntentsTool());
}

export default searchIntentsExtension;
