/**
 * Arm B's conventional CodeGraph tools (T13, S8): a thin pass-through to the installed `codegraph`
 * CLI, loaded only for the benchmark.
 *
 * Each tool runs exactly one CLI subcommand in the session workspace and returns the CLI's own
 * text. There is no ranking, no source verification, no evidence model and no `explore` pipeline
 * here: arm B must measure what a conventional CodeGraph tool surface gives a model, so this file
 * imports nothing from the code-intelligence package.
 *
 * Usage: `PI_PILOT_CODEGRAPH_EXTENSION=<absolute path to this file>`.
 *
 * The tools never initialize or sync an index and never write to the workspace: an unindexed
 * project is reported to the model as an explanation. Output and wall time are bounded, and the
 * child is killed when either bound is reached.
 */

import { spawn } from "node:child_process";

import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionToolContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import Type, { type TSchema } from "typebox";

/** The executable the tools call; resolved from the host's `PATH`. */
export const CODEGRAPH_BINARY = "codegraph";

/** Hard wall-clock bound for one CLI call: a warm read is ~100-200 ms. */
export const DEFAULT_TIMEOUT_MS = 5_000;

/** Bound on the text handed back to the model. */
export const MAX_OUTPUT_CHARS = 8 * 1024;

/** Explicit, greppable marker appended to a bounded answer. */
export const TRUNCATION_MARKER = "[codegraph output truncated]";

/** Bound on a symbol or search term, so a model cannot pass a file-sized argument. */
export const MAX_ARGUMENT_CHARS = 200;

const MAX_STDERR_CHARS = 2_000;

const QuerySchema = Type.Object({
  query: Type.String({
    minLength: 1,
    maxLength: MAX_ARGUMENT_CHARS,
    description: "Symbol name or text to search for in the CodeGraph index.",
  }),
  limit: Type.Optional(
    Type.Integer({ minimum: 1, maximum: 1_000, description: "Maximum results (default 10)." }),
  ),
});

const CallersSchema = Type.Object({
  symbol: Type.String({
    minLength: 1,
    maxLength: MAX_ARGUMENT_CHARS,
    description: "Name of the symbol whose callers to list.",
  }),
  limit: Type.Optional(
    Type.Integer({ minimum: 1, maximum: 1_000, description: "Maximum callers per definition (default 20)." }),
  ),
});

const ImpactSchema = Type.Object({
  symbol: Type.String({
    minLength: 1,
    maxLength: MAX_ARGUMENT_CHARS,
    description: "Name of the symbol that would change.",
  }),
  depth: Type.Optional(
    Type.Integer({ minimum: 1, maximum: 10, description: "Traversal depth (default 2)." }),
  ),
});

export interface CodegraphToolDetails {
  readonly subcommand: "query" | "callers" | "impact";
  readonly exitCode: number | null;
  readonly truncated: boolean;
  readonly timedOut: boolean;
}

export interface CodegraphToolOptions {
  /** Test seam: the registration uses {@link DEFAULT_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
}

interface CliOutcome {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly timedOut: boolean;
  readonly spawnError: string | undefined;
}

/**
 * The child environment: only the variables the CLI needs to start, with color off (the text goes
 * to a model, not a terminal) and telemetry off (a benchmark tool call makes no network request).
 */
function cliEnvironment(): Record<string, string> {
  const env: Record<string, string> = { NO_COLOR: "1", DO_NOT_TRACK: "1" };
  for (const key of ["PATH", "HOME", "TMPDIR", "TMP", "LANG", "LC_ALL"] as const) {
    const value = process.env[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

function runCli(subcommand: string, args: readonly string[], cwd: string, timeoutMs: number): Promise<CliOutcome> {
  return new Promise<CliOutcome>((resolveOutcome) => {
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let timedOut = false;
    let spawnError: string | undefined;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (exitCode: number | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      resolveOutcome({ exitCode, stdout, stderr, truncated, timedOut, spawnError });
    };

    const child = spawn(CODEGRAPH_BINARY, [subcommand, ...args], {
      cwd,
      env: cliEnvironment(),
      // Closed stdin: the CLI has no prompt to answer.
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      const room = MAX_OUTPUT_CHARS - stdout.length;
      if (chunk.length > room) {
        truncated = true;
        stdout += chunk.slice(0, Math.max(0, room));
        // The answer is already longer than anything the model should read.
        child.kill("SIGKILL");
        return;
      }
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      const room = MAX_STDERR_CHARS - stderr.length;
      if (room > 0) {
        stderr += chunk.slice(0, room);
      }
    });
    child.on("error", (error: Error) => {
      spawnError = (error as { code?: string }).code ?? "spawn-failure";
      finish(null);
    });
    child.on("close", (code) => {
      finish(code);
    });

    timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, Math.max(1, timeoutMs));
  });
}

function bounded(text: string, truncated: boolean): string {
  if (!truncated && text.length <= MAX_OUTPUT_CHARS) {
    return text;
  }
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n${TRUNCATION_MARKER}`;
}

function textResult(
  details: CodegraphToolDetails,
  text: string,
  isError: boolean,
): AgentToolResult<CodegraphToolDetails> {
  return {
    content: [{ type: "text", text }],
    details,
    ...(isError ? { isError: true } : {}),
  };
}

function formatFailure(
  subcommand: string,
  outcome: CliOutcome,
  cwd: string,
  timeoutMs: number,
): { text: string; isError: boolean } {
  if (outcome.spawnError === "ENOENT") {
    return {
      text:
        `\`${CODEGRAPH_BINARY}\` is not installed or not on PATH, so the CodeGraph tools cannot answer. ` +
        "Install the CodeGraph CLI or use the filesystem tools.",
      isError: true,
    };
  }
  if (outcome.spawnError !== undefined) {
    return { text: `\`${CODEGRAPH_BINARY}\` could not be started (${outcome.spawnError}).`, isError: true };
  }
  if (outcome.timedOut) {
    return {
      text:
        `\`${CODEGRAPH_BINARY} ${subcommand}\` did not finish within ${String(timeoutMs)} ms and was stopped. ` +
        "The index may be busy; retry later or use the filesystem tools.",
      isError: true,
    };
  }
  if (/not initialized/i.test(outcome.stderr)) {
    return {
      text:
        `CodeGraph is not initialized for ${cwd}. The project has no index, so this tool cannot answer. ` +
        `Run \`${CODEGRAPH_BINARY} init\` in the project yourself if you want an index; ` +
        "these tools never create or change one.",
      isError: false,
    };
  }
  const detail = outcome.stderr.trim();
  return {
    text:
      `\`${CODEGRAPH_BINARY} ${subcommand}\` exited with ${String(outcome.exitCode)}` +
      (detail.length === 0 ? "." : `:\n${detail}`),
    isError: true,
  };
}

function formatSuccess(subcommand: string, outcome: CliOutcome): string {
  const answer = outcome.stdout.trim();
  const warning = outcome.stderr.trim();
  const text =
    answer.length === 0
      ? `\`${CODEGRAPH_BINARY} ${subcommand}\` returned no output.`
      : warning.length === 0
        ? answer
        : `${answer}\n\n[${CODEGRAPH_BINARY} stderr]\n${warning}`;
  return bounded(text, outcome.truncated);
}

async function runTool(
  subcommand: "query" | "callers" | "impact",
  args: readonly string[],
  ctx: ExtensionToolContext | undefined,
  timeoutMs: number,
): Promise<AgentToolResult<CodegraphToolDetails>> {
  const cwd = ctx !== undefined && ctx.cwd.length > 0 ? ctx.cwd : process.cwd();
  const outcome = await runCli(subcommand, [...args, "-p", cwd], cwd, timeoutMs);
  const details: CodegraphToolDetails = {
    subcommand,
    exitCode: outcome.exitCode,
    truncated: outcome.truncated,
    timedOut: outcome.timedOut,
  };
  const failed =
    outcome.spawnError !== undefined || outcome.timedOut || (outcome.exitCode !== 0 && !outcome.truncated);
  if (failed) {
    const failure = formatFailure(subcommand, outcome, cwd, timeoutMs);
    return textResult(details, failure.text, failure.isError);
  }
  return textResult(details, formatSuccess(subcommand, outcome), false);
}

function queryTool(timeoutMs: number): ToolDefinition<typeof QuerySchema, CodegraphToolDetails> {
  return {
    name: "codegraph_query",
    label: "CodeGraph query",
    description:
      "Search the project's CodeGraph index for symbols and imports by name and print the " +
      "matching locations with their signatures. Read-only; the project must already be indexed.",
    parameters: QuerySchema,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const args = [params.query];
      if (params.limit !== undefined) {
        args.push("-l", String(params.limit));
      }
      return runTool("query", args, ctx, timeoutMs);
    },
  };
}

function callersTool(timeoutMs: number): ToolDefinition<typeof CallersSchema, CodegraphToolDetails> {
  return {
    name: "codegraph_callers",
    label: "CodeGraph callers",
    description:
      "List the functions, methods and importing files that call a symbol, according to the " +
      "project's CodeGraph index. Read-only; the project must already be indexed.",
    parameters: CallersSchema,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const args = [params.symbol];
      if (params.limit !== undefined) {
        args.push("-l", String(params.limit));
      }
      return runTool("callers", args, ctx, timeoutMs);
    },
  };
}

function impactTool(timeoutMs: number): ToolDefinition<typeof ImpactSchema, CodegraphToolDetails> {
  return {
    name: "codegraph_impact",
    label: "CodeGraph impact",
    description:
      "Show which symbols a change to a symbol would affect, to a bounded depth, according to the " +
      "project's CodeGraph index. Read-only; the project must already be indexed.",
    parameters: ImpactSchema,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const args = [params.symbol];
      if (params.depth !== undefined) {
        args.push("-d", String(params.depth));
      }
      return runTool("impact", args, ctx, timeoutMs);
    },
  };
}

/** The three tool definitions, in arm B's declared order. */
export function createCodegraphTools(
  options: CodegraphToolOptions = {},
): ToolDefinition<TSchema, CodegraphToolDetails>[] {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return [queryTool(timeoutMs), callersTool(timeoutMs), impactTool(timeoutMs)];
}

export default function codegraphToolsExtension(pi: ExtensionAPI): void {
  for (const tool of createCodegraphTools()) {
    pi.registerTool(tool);
  }
}
