/**
 * Arm SI's benchmark-only multi-valued `command` experiment: a `search_intents` tool whose
 * required `query` carries the question and whose optional `command` selects one or more evidence
 * intents to combine in a single call:
 *
 *   grep     -> literal/regex text evidence (bench text mode)
 *   symbols  -> definition evidence (bench symbol mode)
 *   tests    -> test-candidate evidence (bench related bundle; see confound below)
 *   impact   -> caller/impact evidence (bench impact mode)
 *   context  -> related/context evidence (bench related mode)
 *
 * `command` accepts a single value or an array; arrays are deduped (order-preserving, <=5 valid
 * values). Unknown, empty or malformed values are refused by name before any backend runs.
 * Omitting `command` keeps the bench search auto behaviour. Multiple commands execute their
 * underlying bench modes, then present one section per distinct mode in requested order with
 * per-command reservations (`answered` / `partial(fallback)` / `unresolved`), line-level dedupe
 * (count reported), and a coverage footer that names unresolved evidence — completeness is never
 * claimed.
 *
 * Confounds vs production search (deliberate, benchmark-only; production `lib/` untouched):
 * 1. This wraps the older benchmark `unified-search.ts` implementation, not production
 *    `lib/pi/tools/search.ts` (whose multi-intent search is the LIVE worker's surface).
 * 2. The bench factory has no dedicated `tests` mode, so `tests` maps to the `related` bundle
 *    (definition/callers/tests/imports where the pipeline provides them) and shares its section
 *    with `context`.
 * 3. The tool is named `search_intents`, not `search`: on the S base the package layer `{}`
 *    registers production `search`, and a bench tool with the same name would collide.
 * 4. Bridge forms below use bench parameter names (`query`, `command`); production search takes
 *    only `query`/`scope`/`workdir`, so a production promotion would need its own schema change.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import Type, { type Static } from "typebox";

import {
  createUnifiedSearchTool,
  type UnifiedSearchDeps,
} from "./unified-search.ts";

export const SEARCH_INTENTS_TOOL_NAME = "search_intents";

export const SEARCH_INTENT_COMMANDS = ["grep", "symbols", "tests", "impact", "context"] as const;
export type SearchIntentCommand = (typeof SEARCH_INTENT_COMMANDS)[number];

const COMMAND_TO_MODE: Readonly<Record<SearchIntentCommand, string>> = {
  grep: "text",
  symbols: "symbol",
  tests: "related",
  impact: "impact",
  context: "related",
};

export const SEARCH_INTENTS_DESCRIPTION =
  "search_intents explores this repository with a required question `query` and an optional " +
  "`command` evidence selector. Pass one command (command:\"grep\") or several at once " +
  "(command:[\"symbols\", \"tests\", \"impact\"]) and get one combined answer with a section and a " +
  "coverage reservation per requested evidence type. Commands: grep = literal/regex text hits " +
  "(bridge: `grep -rn X` becomes search_intents({query:\"X\", command:\"grep\"})); symbols = the " +
  "definition of a symbol; tests = test candidates for an anchor (bridge: definition+tests in " +
  "one call, command:[\"symbols\",\"tests\"]); impact = who calls / what breaks if this changes " +
  "(bridge: search_intents({query:\"X\", command:\"impact\"})); context = related context " +
  "(definition, references, callers, tests, imports) for a file or symbol. Omit command (or " +
  "pass none) for auto routing by query shape, including path/glob listings. Never silently " +
  "ignored: unknown, empty or malformed commands are refused by name, duplicates are deduped, " +
  "and missing evidence is reported as partial/unresolved rather than complete. Caveats: " +
  "callers are direct edges only (re-export closure is a gap); tests are static candidates, not " +
  "proof of coverage; empty means no match within scope/coverage, not proof of absence. Prefer " +
  "search_intents over bash grep/rg/find/ls/cat/sed/awk for discovery; bash stays for builds, " +
  "tests, git and running programs.";

export const SEARCH_INTENTS_PROMPT_SNIPPET =
  "Explore with search_intents: required query plus command grep|symbols|tests|impact|context (single or array) in one call; omit command for auto";

export const SEARCH_INTENTS_PROMPT_GUIDELINES = [
  "Combine same-anchor evidence in one search_intents call: command:[\"symbols\",\"tests\",\"impact\"] answers definition, tests and impact together; never split it into bash greps.",
  "Omit command for auto routing (questions, literals, path/glob); grep only for literal text; callers are direct only and tests are static candidates.",
] as const;

export const SearchIntentsInputSchema = Type.Object(
  {
    query: Type.String({
      minLength: 1,
      maxLength: 500,
      description:
        'Required question, identifier, literal or path/glob, e.g. "refreshSession", "who calls refreshSession?" or "src/**/*.ts".',
    }),
    command: Type.Optional(
      Type.Union(
        [
          Type.Enum(SEARCH_INTENT_COMMANDS, {
            description: "Single evidence intent: grep (text), symbols (definition), tests (test candidates), impact (callers/impact), context (related).",
          }),
          Type.Array(Type.Enum(SEARCH_INTENT_COMMANDS), {
            minItems: 1,
            maxItems: 5,
            description: "Several evidence intents combined in one call, e.g. [\"symbols\", \"tests\", \"impact\"]. Duplicates are deduped.",
          }),
        ],
        {
          description:
            "Optional evidence intent(s): \"grep\"|\"symbols\"|\"tests\"|\"impact\"|\"context\", or an array of them (deduped, <=5). Omit for auto routing.",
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
    `search_intents: ${detail}; valid commands: ${SEARCH_INTENT_COMMANDS.join(", ")} ` +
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
    return { commands: undefined, error: refusal(`too many commands (${deduped.length} > 5)`) };
  }
  return { commands: deduped };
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
  if (/no matches found|no matching evidence/i.test(outcome.text)) {
    return "unresolved";
  }
  return "answered";
}

export function createSearchIntentsTool(deps: UnifiedSearchDeps = {}) {
  // Identity overrides belong to SX-style aliasing; the inner bench tool keeps its recorded
  // `search` identity/markers so fallback detection and coverage text stay shared with bench search.
  const inner = createUnifiedSearchTool({
    resolveWorkspace: deps.resolveWorkspace,
    providers: deps.providers,
    retrieve: deps.retrieve,
    runText: deps.runText,
    runPath: deps.runPath,
    now: deps.now,
  });

  async function runSubcall(
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    ctx: unknown,
  ): Promise<SubcallOutcome> {
    const result = (await inner.execute(toolCallId, params as never, signal, undefined, ctx as never)) as unknown as {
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
    label: "Search Intents",
    description: SEARCH_INTENTS_DESCRIPTION,
    promptSnippet: SEARCH_INTENTS_PROMPT_SNIPPET,
    promptGuidelines: [...SEARCH_INTENTS_PROMPT_GUIDELINES],
    parameters: SearchIntentsInputSchema,
    async execute(toolCallId: string, params: SearchIntentsInput, signal: AbortSignal | undefined, _onUpdate: unknown, ctx: unknown) {
      const raw = params as unknown as { query?: unknown; command?: unknown };
      if (typeof raw.query !== "string" || raw.query.trim().length === 0) {
        return {
          content: [{ type: "text" as const, text: 'search_intents: "query" is required (nonempty string).' }],
          details: { commands: [] } as SearchIntentsDetails,
          isError: true,
        };
      }
      const query = raw.query;
      const normalized = normalizeSearchIntentCommands(raw.command);
      if (normalized.error !== undefined) {
        return {
          content: [{ type: "text" as const, text: normalized.error }],
          details: { commands: [] } as SearchIntentsDetails,
          isError: true,
        };
      }

      try {
        if (normalized.commands === undefined) {
          const outcome = await runSubcall(toolCallId, { query }, signal, ctx);
          const status = statusOf(outcome);
          const text =
            `[search_intents: commands=auto mode=${outcome.mode}]\n` +
            `Evidence reservations: auto=${status}\n` +
            `## auto (${outcome.mode})\n${outcome.text.trim()}\n` +
            `Coverage: auto=${status}; combined results are never claimed complete (the section's own scope note is the underlying tool's). ` +
            (status === "unresolved" ? "Unresolved: auto. " : "") +
            `Empty or fallback evidence does not prove absence; verify named gaps with read.`;
          return {
            content: [{ type: "text" as const, text }],
            details: { commands: ["auto"], mode: outcome.mode } as SearchIntentsDetails,
          };
        }

        const commands = normalized.commands;
        // Group commands by underlying bench mode, preserving first-requested order.
        const groups: Array<{ mode: string; commands: SearchIntentCommand[] }> = [];
        for (const command of commands) {
          const mode = COMMAND_TO_MODE[command];
          const existing = groups.find((group) => group.mode === mode);
          if (existing === undefined) {
            groups.push({ mode, commands: [command] });
          } else {
            existing.commands.push(command);
          }
        }

        const seen = new Set<string>();
        const counter = { removed: 0 };
        const statuses: Record<string, string> = {};
        const sections: string[] = [];
        const modes: string[] = [];
        for (const group of groups) {
          const params =
            group.mode === "text"
              ? { mode: "text", pattern: query }
              : { mode: group.mode, query };
          const outcome = await runSubcall(toolCallId, params, signal, ctx);
          modes.push(outcome.mode);
          const status = statusOf(outcome);
          for (const command of group.commands) {
            statuses[command] = status;
          }
          const body = withDedupe(outcome.text.trim().split("\n"), seen, counter).join("\n");
          sections.push(`## ${group.commands.join("+")} (${outcome.mode})\n${body}`);
        }

        const reservations = commands.map((command) => `${command}=${statuses[command]}`).join("; ");
        const unresolved = commands.filter((command) => statuses[command] === "unresolved");
        const partial = commands.filter((command) => statuses[command] === "partial(fallback)");
        const coverage =
          `Coverage: ${reservations}; combined results are never claimed complete (each section's own scope note is the underlying tool's). ` +
          (partial.length > 0 ? `Partial (fallback): ${partial.join(", ")}. ` : "") +
          (unresolved.length > 0 ? `Unresolved: ${unresolved.join(", ")}. ` : "") +
          `Duplicates removed: ${counter.removed} line(s). ` +
          `Callers are direct edges only; tests are static candidates, not proof of coverage; ` +
          `empty or fallback evidence does not prove absence — verify named gaps with read.`;
        const text =
          `[search_intents: commands=${commands.join(",")} modes=${modes.join("+")}]\n` +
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
          content: [{ type: "text" as const, text: `search_intents: ${detail}` }],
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
