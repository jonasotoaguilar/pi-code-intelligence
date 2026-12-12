import type { CellMetrics, CostSource, ObservedRecord, TokenUsage } from "./types.ts";

/**
 * Metric extraction from the RPC event stream, per IMPLEMENTATION_PLAN §12 and BENCHMARKS §5.
 *
 * Counts come from the documented session events: `turn_start` is one turn, each
 * `tool_execution_start` is one tool call (nested when it carries `parentToolCallId`), `bash`
 * calls are command executions, and the arm's backend tools are the retrieval calls. Usage comes
 * from assistant `message_end` records and is replaced by the session totals when the host
 * reports them, because those include nested tool usage. Nothing here estimates tokens: when the
 * provider reports no usage the metrics say so instead of inventing a number.
 *
 * The reported wall time is the prompt-to-settle window plus the index preparation the cell paid
 * for before that window opened, which is also kept as its own field.
 */

export interface MetricInput {
  readonly records: readonly ObservedRecord[];
  readonly startedAtMs: number;
  readonly finishedAtMs: number;
  /**
   * Index preparation that happened before `startedAtMs` and is added to the wall time, so the
   * reported duration covers the whole cell instead of hiding the preparation.
   */
  readonly indexPrepMs?: number;
  readonly backendTools: readonly string[];
}

interface UsageAccumulator {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  reasoningReported: boolean;
  total: number;
  cost: number;
  costFromProvider: boolean;
  reported: boolean;
}

/**
 * The repository-relative path a tool call asked for, when it asked for one. `read`, `write` and
 * `edit` carry it as `path`; a call that names no file is not a file read and adds nothing.
 */
function pathArgument(args: unknown): string | undefined {
  const object = objectAt(args);
  const path = object === undefined ? undefined : stringAt(object["path"]);
  if (path === undefined || path.length === 0) {
    return undefined;
  }
  const normalized = path.replace(/^\.\//, "").replace(/\/+/g, "/");
  return normalized.startsWith("/") ? undefined : normalized;
}

function numberAt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function objectAt(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringAt(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function accumulate(target: UsageAccumulator, usage: Record<string, unknown>): void {
  const input = numberAt(usage["input"]);
  const output = numberAt(usage["output"]);
  const cacheRead = numberAt(usage["cacheRead"]);
  const cacheWrite = numberAt(usage["cacheWrite"]);
  const total = numberAt(usage["totalTokens"]);
  if (input === undefined && output === undefined && total === undefined) {
    return;
  }
  target.reported = true;
  target.input += input ?? 0;
  target.output += output ?? 0;
  target.cacheRead += cacheRead ?? 0;
  target.cacheWrite += cacheWrite ?? 0;
  target.total += total ?? (input ?? 0) + (output ?? 0);
  const reasoning = numberAt(usage["reasoning"]);
  if (reasoning !== undefined) {
    target.reasoningReported = true;
    target.reasoning += reasoning;
  }
  const cost = objectAt(usage["cost"]);
  if (cost !== undefined) {
    target.cost += numberAt(cost["total"]) ?? 0;
    if (cost["totalFromProvider"] === true) {
      target.costFromProvider = true;
    }
  }
}

/**
 * The tool names the host declared to the model in its leading system message.
 *
 * `--tools` is an allowlist over registered tools: Pi silently drops a name that no extension
 * registers, so this declaration is the only in-band record of what the model can actually call.
 * Returns `undefined` when the stream carries no system message.
 */
export function declaredTools(records: readonly ObservedRecord[]): string[] | undefined {
  for (const observed of records) {
    if (observed.record.type !== "message_end") {
      continue;
    }
    const message = objectAt(observed.record["message"]);
    if (message === undefined || stringAt(message["role"]) !== "system") {
      continue;
    }
    const added = message["toolsAdded"];
    if (!Array.isArray(added)) {
      continue;
    }
    const names: string[] = [];
    for (const tool of added) {
      const entry = objectAt(tool);
      const name = entry === undefined ? undefined : stringAt(entry["name"]);
      if (name !== undefined) {
        names.push(name);
      }
    }
    if (names.length > 0) {
      return names;
    }
  }
  return undefined;
}

export function extractMetrics(input: MetricInput): CellMetrics {
  const usage: UsageAccumulator = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    reasoningReported: false,
    total: 0,
    cost: 0,
    costFromProvider: false,
    reported: false,
  };
  const toolCallsByName: Record<string, number> = {};
  const filesRead = new Set<string>();
  let turns = 0;
  let directToolCalls = 0;
  let nestedToolCalls = 0;
  let backendCalls = 0;
  let commandExecutions = 0;
  let timeToFirstEditMs: number | undefined;

  for (const observed of input.records) {
    const record = observed.record;
    switch (record.type) {
      case "turn_start":
        turns += 1;
        break;
      case "tool_execution_start": {
        const toolName = stringAt(record["toolName"]) ?? "unknown";
        toolCallsByName[toolName] = (toolCallsByName[toolName] ?? 0) + 1;
        // Exploration quality is not how many times a file was opened but how many distinct files
        // were needed: two arms can both fail on turns and differ entirely on whether they read two
        // files or twenty. The path is whatever the tool was asked for, normalised to the worktree.
        const argumentPath = pathArgument(record["args"]);
        if (argumentPath !== undefined) {
          filesRead.add(argumentPath);
        }
        if (stringAt(record["parentToolCallId"]) === undefined) {
          directToolCalls += 1;
        } else {
          nestedToolCalls += 1;
        }
        if (input.backendTools.includes(toolName)) {
          backendCalls += 1;
        }
        if (toolName === "bash") {
          commandExecutions += 1;
        }
        if (timeToFirstEditMs === undefined && (toolName === "edit" || toolName === "write")) {
          timeToFirstEditMs = Math.max(0, observed.atMs - input.startedAtMs);
        }
        break;
      }
      case "message_end": {
        const message = objectAt(record["message"]);
        if (message !== undefined && stringAt(message["role"]) === "assistant") {
          const reported = objectAt(message["usage"]);
          if (reported !== undefined) {
            accumulate(usage, reported);
          }
        }
        break;
      }
      default:
        break;
    }
  }

  const totals: TokenUsage = {
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    reasoning: usage.reasoningReported ? usage.reasoning : undefined,
    total: usage.total,
    costUsd: usage.reported ? usage.cost : undefined,
  };
  const costSource: CostSource = usage.reported
    ? usage.costFromProvider
      ? "provider-billed"
      : "catalog-estimate"
    : "unreported";

  return {
    turns,
    directToolCalls,
    nestedToolCalls,
    backendCalls,
    commandExecutions,
    timeToFirstEditMs,
    wallTimeMs: Math.max(0, input.finishedAtMs - input.startedAtMs) + (input.indexPrepMs ?? 0),
    indexPrepMs: input.indexPrepMs ?? 0,
    toolCallsByName,
    filesRead: [...filesRead].sort(),
    usage: totals,
    usageSource: usage.reported ? "message-usage" : "unreported",
    costSource,
  };
}

/** Session totals include nested tool usage, so they replace the per-message sums when present. */
export function withSessionStats(metrics: CellMetrics, stats: unknown): CellMetrics {
  const data = objectAt(stats);
  const tokens = data === undefined ? undefined : objectAt(data["tokens"]);
  const total = tokens === undefined ? undefined : numberAt(tokens["total"]);
  if (tokens === undefined || total === undefined) {
    return metrics;
  }
  const cost = data === undefined ? undefined : numberAt(data["cost"]);
  return {
    ...metrics,
    usage: {
      input: numberAt(tokens["input"]) ?? 0,
      output: numberAt(tokens["output"]) ?? 0,
      cacheRead: numberAt(tokens["cacheRead"]) ?? 0,
      cacheWrite: numberAt(tokens["cacheWrite"]) ?? 0,
      reasoning: metrics.usage.reasoning,
      total,
      costUsd: cost,
    },
    usageSource: "session-stats",
    costSource: "session-total",
  };
}
