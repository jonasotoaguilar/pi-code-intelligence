/**
 * Interface microbench runner: first tool call, arguments, the result the model then saw.
 *
 *   node benchmarks/interface/runner.ts --dry-run --model example/model
 *   PI_CI_PILOT_APPROVED=1 node benchmarks/interface/runner.ts --model <provider/model> \
 *     --variants I0,I1 --max-attempts 40 --budget-usd 5 --out "$(mktemp -d)/interface"
 *
 * Each cell gets its own scratch copy of the pinned fixture (including its scripted git history),
 * its own isolated agent directory and its own Pi RPC session; the prompt, the model, the tool
 * allowlist and the limits are identical in every cell, and only the variant's launch additions
 * differ. From the transport this records the **first** tool call (name plus the arguments exactly
 * as they arrived), the tool result the model then saw, the model's final answer and every call
 * after the first (BENCHMARKS §2/§3: selection, valid arguments and output comprehension measured
 * apart from quality).
 *
 * Guards, mirrored from the Stage B pilot's runner shape (`benchmarks/agents/runner.ts`): a live
 * run is refused unless the owner's approval variable, an attempt cap and a budget are present, and
 * the plan fits the cap; the persisted attempt counter is incremented before a cell starts; there
 * is no retry. The two caps stop the run with distinct exit codes
 * ({@link EXIT_ATTEMPT_CAP} and {@link EXIT_BUDGET_CAP}) so a capped run is never read as a
 * completed one. The guard itself is `evaluateInterfaceLaunch`, which states why it is mirrored
 * rather than imported.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { extractMetrics, withSessionStats } from "../agents/metrics.ts";
import {
  buildInterfacePlan,
  evaluateInterfaceLaunch,
  formatInterfacePlan,
  selectVariants,
  type InterfaceLaunchDecision,
  type InterfaceLaunchOptions,
} from "./plan.ts";
import { childEnvironment } from "../agents/runner.ts";
import { DEFAULT_PI_BIN, PI_BIN_ENV, spawnRpcChild, type RpcChild, type RpcLaunch } from "../agents/rpc.ts";
import type { ObservedRecord } from "../agents/types.ts";
import { assertTempPath, materializeFixture } from "../agents/workspace.ts";
import { PROMPTS, type InterfacePrompt } from "./prompts.ts";
import {
  NATIVE_INTERFACE_TOOLS,
  variantLaunch,
  verifyVariantApplication,
  type DeclaredTool,
  type InterfaceVariant,
} from "./variants.ts";
import type {
  FirstToolCall,
  InterfaceCellOutcome,
  InterfaceCellResult,
  ToolResultRecord,
  ToolResultView,
} from "./verify.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(HERE, "..", "..");

const ATTEMPTS_FILE = "attempts.json";
const AGGREGATE_FILE = "aggregate.json";
const CELLS_DIRECTORY = "cells";
const STATS_TIMEOUT_MS = 5_000;
const EXIT_TIMEOUT_MS = 5_000;

/** The host started but the plan was refused (no approval, no caps, or a refused variant). */
export const EXIT_REFUSED = 2;
/** The attempt cap stopped the run; nothing is retried. */
export const EXIT_ATTEMPT_CAP = 3;
/** The budget cap stopped the run, or a dollar cap the provider cannot confirm did. */
export const EXIT_BUDGET_CAP = 4;
/**
 * The run finished but measured no cell: every cell was refused or errored. A run that answers
 * nothing must not exit 0 — the recorded I1 run did, which is why twenty refused cells were read as
 * a completed measurement.
 */
export const EXIT_NO_CELLS = 5;

export type InterfaceStop = "completed" | "attempts" | "budget";

export interface PreparedCell {
  readonly worktree: string;
  readonly agentDir: string;
  readonly fixtureCommit: string;
  cleanup(): void;
}

export interface InterfaceDependencies {
  /** Monotonic-enough clock for durations; injected so tests are deterministic. */
  readonly now: () => number;
  readonly hostVersion: () => string;
  readonly prepare: (cell: { readonly prompt: InterfacePrompt; readonly variant: InterfaceVariant }) => Promise<PreparedCell>;
  readonly launch: (launch: RpcLaunch) => RpcChild;
}

export interface InterfaceOptions {
  readonly plan: ReturnType<typeof buildInterfacePlan>;
  readonly maxAttempts: number;
  readonly budgetUsd: number;
  readonly outDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export interface InterfaceRunSummary {
  readonly cells: readonly InterfaceCellResult[];
  readonly exitCode: number;
  readonly stopped: InterfaceStop;
  readonly aggregatePath: string;
}

interface AttemptState {
  maxAttempts: number;
  used: number;
  cells: Array<{ runId: string; startedAt: string }>;
}

function installedHostVersion(): string {
  try {
    const manifest = JSON.parse(
      readFileSync(join(PACKAGE_ROOT, "node_modules", "@earendil-works", "pi-coding-agent", "package.json"), "utf8"),
    ) as { version?: string };
    return manifest.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** Waits for `promise`, but never longer than `ms`; the timer is cleared when it settles. */
function settleOrTimeout(promise: Promise<void>, ms: number): Promise<void> {
  return new Promise<void>((resolveWait) => {
    const timer = setTimeout(resolveWait, ms);
    const done = (): void => {
      clearTimeout(timer);
      resolveWait();
    };
    promise.then(done, done);
  });
}

function objectAt(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringAt(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Text of a message or tool-result `content`, which is either a string or content blocks. */
function contentText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const part of content) {
    const block = objectAt(part);
    if (block !== undefined && stringAt(block["type"]) === "text") {
      const text = stringAt(block["text"]);
      if (text !== undefined) {
        parts.push(text);
      }
    }
  }
  return parts.join("");
}

/**
 * Every tool call's result in a recorded sequence, matched by `toolCallId` to its start record
 * and kept in result-arrival order. Ends with no matching start are ignored. This is the sequence
 * the model actually saw; `firstResult` remains as the first call's view for compatibility.
 */
export function toolResultsFromRecords(records: readonly ObservedRecord[]): readonly ToolResultRecord[] {
  const toolNameById = new Map<string, string>();
  for (const observed of records) {
    if (observed.record.type !== "tool_execution_start") continue;
    const id = stringAt(observed.record["toolCallId"]);
    if (id !== undefined) toolNameById.set(id, stringAt(observed.record["toolName"]) ?? "unknown");
  }
  const results: ToolResultRecord[] = [];
  for (const observed of records) {
    if (observed.record.type !== "tool_execution_end") continue;
    const id = stringAt(observed.record["toolCallId"]);
    if (id === undefined || !toolNameById.has(id)) continue;
    const result = objectAt(observed.record["result"]);
    results.push({
      toolCallId: id,
      toolName: toolNameById.get(id),
      text: contentText(result?.["content"]),
      isError: observed.record["isError"] === true,
    });
  }
  return results;
}

/**
 * The tool declarations the host sent the model, read from its leading system message.
 *
 * `--tools` is an allowlist over registered tools, so this is the only in-band record of what the
 * model could call and of the description each declaration carried — which is how a description
 * variant is confirmed rather than assumed.
 */
export function declaredToolEntries(records: readonly ObservedRecord[]): readonly DeclaredTool[] {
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
    const tools: DeclaredTool[] = [];
    for (const tool of added) {
      const entry = objectAt(tool);
      if (entry === undefined) {
        continue;
      }
      const name = stringAt(entry["name"]);
      if (name === undefined) {
        continue;
      }
      tools.push({ name, description: stringAt(entry["description"]) ?? "" });
    }
    if (tools.length > 0) {
      return tools;
    }
  }
  return [];
}

function rpcArguments(
  options: InterfaceOptions,
  variant: InterfaceVariant,
  agentDir: string,
): string[] {
  const additions = variantLaunch(variant, PACKAGE_ROOT);
  const args = [
    "--mode",
    "rpc",
    "--no-session",
    "--agent-dir",
    agentDir,
    "--model",
    options.plan.model,
  ];
  if (options.plan.provider !== undefined) {
    args.push("--provider", options.plan.provider);
  }
  if (options.plan.thinking !== undefined) {
    args.push("--thinking", options.plan.thinking);
  }
  args.push("--tools", [...NATIVE_INTERFACE_TOOLS, ...additions.tools].join(","));
  for (const extension of additions.extensions) {
    args.push("-e", extension);
  }
  return args;
}

interface CellRun {
  readonly prompt: InterfacePrompt;
  readonly variant: InterfaceVariant;
  readonly runId: string;
}

function emptyUsage(): InterfaceCellResult["usage"] {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: undefined,
    total: 0,
    costUsd: undefined,
  };
}

async function runCell(
  cell: CellRun,
  options: InterfaceOptions,
  deps: InterfaceDependencies,
): Promise<InterfaceCellResult> {
  const { prompt, variant, runId } = cell;
  const startedAtMs = deps.now();
  let finishedAtMs = startedAtMs;
  let outcome: InterfaceCellOutcome = "error";
  let variantApplied = variant.application?.kind === "none";
  let variantEvidence = "not observed";
  let firstCall: FirstToolCall | undefined;
  let firstResult: ToolResultView | undefined;
  let toolResults: readonly ToolResultRecord[] = [];
  let assistantText = "";
  const toolCalls: string[] = [];
  const errors: string[] = [];
  let declaredTools: readonly DeclaredTool[] = [];
  let usage = emptyUsage();
  let prepared: PreparedCell | undefined;

  try {
    prepared = await deps.prepare({ prompt, variant });
    const child = deps.launch({
      command: options.env[PI_BIN_ENV] ?? DEFAULT_PI_BIN,
      args: rpcArguments(options, variant, prepared.agentDir),
      cwd: prepared.worktree,
      env: childEnvironment(options.env),
    });

    const records: ObservedRecord[] = [];
    let turns = 0;
    let limit: "turn-limit" | "wall-clock-limit" | undefined;
    let firstToolCallId: string | undefined;
    let settled = false;
    let settleResolve: (() => void) | undefined;
    const settlePromise = new Promise<void>((resolveSettle) => {
      settleResolve = resolveSettle;
    });
    let stats: unknown;
    let statsResolve: (() => void) | undefined;
    const statsPromise = new Promise<void>((resolveStats) => {
      statsResolve = resolveStats;
    });
    let exitResolve: (() => void) | undefined;
    const exitPromise = new Promise<void>((resolveExit) => {
      exitResolve = resolveExit;
    });

    child.onRecord((record) => {
      records.push({ record, atMs: deps.now() });
      if (record.type === "message_end") {
        const message = objectAt(record["message"]);
        const role = message === undefined ? undefined : stringAt(message["role"]);
        if (role === "system" && declaredTools.length === 0) {
          declaredTools = declaredToolEntries(records);
          if (declaredTools.length > 0) {
            const check = verifyVariantApplication(variant, declaredTools);
            variantApplied = check.applied;
            variantEvidence = check.evidence;
            if (!check.applied) {
              errors.push(check.evidence);
              if (!settled) {
                child.send({ id: "abort-variant", type: "abort" });
              }
            }
          }
        }
        if (role === "assistant") {
          const text = contentText(message?.["content"]);
          if (text.trim().length > 0) {
            assistantText = text;
          }
        }
      }
      if (record.type === "tool_execution_start") {
        const toolName = stringAt(record["toolName"]) ?? "unknown";
        toolCalls.push(toolName);
        if (firstCall === undefined) {
          firstCall = { toolName, args: record["args"] };
          firstToolCallId = stringAt(record["toolCallId"]);
        }
      }
      if (record.type === "tool_execution_end" && firstResult === undefined) {
        if (firstToolCallId !== undefined && stringAt(record["toolCallId"]) === firstToolCallId) {
          const result = objectAt(record["result"]);
          firstResult = {
            text: contentText(result?.["content"]),
            isError: record["isError"] === true,
          };
        }
      }
      if (record.type === "turn_start") {
        turns += 1;
        if (turns > prompt.limits.maxTurns && limit === undefined) {
          limit = "turn-limit";
          child.send({ id: "abort-limit", type: "abort" });
        }
      }
      if (record.type === "agent_settled") {
        settled = true;
        settleResolve?.();
      }
      if (record.type === "response" && record["command"] === "get_session_stats") {
        stats = record["data"];
        statsResolve?.();
      }
    });
    let exited = false;
    child.onExit(() => {
      exited = true;
      exitResolve?.();
      if (!settled) {
        settled = true;
        settleResolve?.();
      }
    });

    let killTimer: NodeJS.Timeout | undefined;
    const wallTimer = setTimeout(() => {
      if (settled) {
        return;
      }
      limit = "wall-clock-limit";
      child.send({ id: "abort-wall", type: "abort" });
      killTimer = setTimeout(() => {
        if (!settled) {
          errors.push("the host did not stop after the wall-clock abort; it was killed");
          child.kill();
        }
      }, EXIT_TIMEOUT_MS);
      killTimer.unref?.();
    }, prompt.limits.wallTimeMs);
    wallTimer.unref?.();

    child.send({ id: "prompt-1", type: "prompt", message: prompt.text });
    if (!settled) {
      await settlePromise;
    }
    clearTimeout(wallTimer);
    if (killTimer !== undefined) {
      clearTimeout(killTimer);
    }

    child.send({ id: "stats-1", type: "get_session_stats" });
    await settleOrTimeout(statsPromise, STATS_TIMEOUT_MS);
    child.close();
    await settleOrTimeout(exitPromise, EXIT_TIMEOUT_MS);
    if (!exited) {
      errors.push("the host did not exit after the run settled; it was killed");
      child.kill();
    }

    finishedAtMs = deps.now();
    toolResults = toolResultsFromRecords(records);
    const metrics = withSessionStats(
      extractMetrics({
        records,
        startedAtMs,
        finishedAtMs,
        backendTools: [],
      }),
      stats,
    );
    usage = metrics.usage;
    if (declaredTools.length > 0 && variantEvidence === "not observed") {
      const check = verifyVariantApplication(variant, declaredTools);
      variantApplied = check.applied;
      variantEvidence = check.evidence;
    }
    if (!variantApplied) {
      outcome = "variant-not-applied";
    } else {
      outcome =
        limit === "turn-limit"
          ? "turn-limit"
          : limit === "wall-clock-limit"
            ? "wall-clock-limit"
            : "observed";
    }
  } catch (error) {
    finishedAtMs = deps.now();
    errors.push(error instanceof Error ? error.message : String(error));
    outcome = "error";
  } finally {
    prepared?.cleanup();
  }

  return {
    runId,
    promptId: prompt.id,
    case: prompt.case,
    variantId: variant.id,
    model: options.plan.model,
    provider: options.plan.provider,
    thinking: options.plan.thinking,
    hostVersion: deps.hostVersion(),
    fixtureCommit: prepared?.fixtureCommit ?? "unknown",
    prompt: prompt.text,
    limits: prompt.limits,
    outcome,
    variantApplied,
    variantEvidence,
    firstCall,
    firstResult,
    toolResults,
    assistantText,
    toolCalls,
    declaredTools,
    usage,
    errors,
    startedAt: new Date(startedAtMs).toISOString(),
    finishedAt: new Date(finishedAtMs).toISOString(),
  };
}

function readAttempts(path: string, maxAttempts: number): AttemptState {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<AttemptState>;
    return {
      maxAttempts,
      used: typeof raw.used === "number" ? raw.used : 0,
      cells: Array.isArray(raw.cells) ? (raw.cells as AttemptState["cells"]) : [],
    };
  } catch {
    return { maxAttempts, used: 0, cells: [] };
  }
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export async function runInterfaceBench(
  options: InterfaceOptions,
  deps: InterfaceDependencies,
): Promise<InterfaceRunSummary> {
  assertTempPath(options.outDir);
  const cellsDirectory = join(options.outDir, CELLS_DIRECTORY);
  mkdirSync(cellsDirectory, { recursive: true });
  const attemptsPath = join(options.outDir, ATTEMPTS_FILE);
  const aggregatePath = join(options.outDir, AGGREGATE_FILE);
  const attempts = readAttempts(attemptsPath, options.maxAttempts);
  const results: InterfaceCellResult[] = [];
  let stopped: InterfaceStop = "completed";
  let spentUsd = 0;
  let observedCellUsd = 0;

  const writeAggregate = (stop: InterfaceStop): void => {
    writeJson(aggregatePath, {
      generatedAt: new Date(deps.now()).toISOString(),
      hostVersion: deps.hostVersion(),
      model: options.plan.model,
      provider: options.plan.provider,
      thinking: options.plan.thinking,
      variants: options.plan.variants.map((variant) => ({
        id: variant.id,
        title: variant.title,
        application: variant.application,
      })),
      caps: { maxAttempts: options.maxAttempts, budgetUsd: options.budgetUsd },
      stopped: stop,
      cells: results,
    });
  };

  for (const [index, planned] of options.plan.cells.entries()) {
    const prompt = options.plan.prompts.find((candidate) => candidate.id === planned.promptId);
    const variant = options.plan.variants.find((candidate) => candidate.id === planned.variantId);
    if (prompt === undefined || variant === undefined) {
      throw new Error(`plan cell ${planned.promptId}/${planned.variantId} does not resolve`);
    }

    const remaining = options.plan.cells.length - index;
    if (attempts.used >= options.maxAttempts) {
      stopped = "attempts";
      break;
    }
    if (observedCellUsd > 0 && spentUsd + observedCellUsd * remaining > options.budgetUsd) {
      stopped = "budget";
      break;
    }

    const runId = `${prompt.id}-variant-${variant.id}`;
    const startedAt = new Date(deps.now()).toISOString();
    attempts.used += 1;
    attempts.cells.push({ runId, startedAt });
    writeJson(attemptsPath, attempts);

    const result = await runCell({ prompt, variant, runId }, options, deps);
    results.push(result);
    writeJson(join(cellsDirectory, `${runId}.json`), result);
    writeAggregate("completed");

    const cellUsd = result.usage.costUsd;
    if (cellUsd === undefined) {
      // A dollar cap cannot be enforced when the provider reports no cost.
      stopped = "budget";
      break;
    }
    spentUsd += cellUsd;
    observedCellUsd = Math.max(observedCellUsd, cellUsd);
    if (spentUsd > options.budgetUsd) {
      stopped = "budget";
      break;
    }
  }

  writeAggregate(stopped);
  const exitCode =
    stopped === "attempts" ? EXIT_ATTEMPT_CAP : stopped === "budget" ? EXIT_BUDGET_CAP : 0;
  return { cells: results, exitCode, stopped, aggregatePath };
}

export interface MainContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly deps: InterfaceDependencies;
  readonly write: (line: string) => void;
  readonly writeError: (line: string) => void;
}

interface ParsedArguments extends InterfaceLaunchOptions {
  readonly variants?: string;
  readonly outDir?: string;
}

const USAGE = [
  "usage: node benchmarks/interface/runner.ts --dry-run --model <provider/model> [--variants I0,I1]",
  "       PI_CI_PILOT_APPROVED=1 node benchmarks/interface/runner.ts --model <provider/model> \\",
  "         --variants I0,I1 --max-attempts 40 --budget-usd 5 --out <temp dir>",
].join("\n");

function parseArguments(argv: readonly string[]): ParsedArguments | string {
  let dryRun = false;
  let model: string | undefined;
  let provider: string | undefined;
  let thinking: string | undefined;
  let variants: string | undefined;
  let maxAttempts: number | undefined;
  let budgetUsd: number | undefined;
  let outDir: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    switch (flag) {
      case "--dry-run":
        dryRun = true;
        break;
      case "--model":
      case "--provider":
      case "--thinking":
      case "--variants":
      case "--out": {
        if (value === undefined) {
          return `${flag} needs a value`;
        }
        if (flag === "--model") {
          model = value;
        } else if (flag === "--provider") {
          provider = value;
        } else if (flag === "--thinking") {
          thinking = value;
        } else if (flag === "--variants") {
          variants = value;
        } else {
          outDir = value;
        }
        index += 1;
        break;
      }
      case "--max-attempts":
      case "--budget-usd": {
        if (value === undefined) {
          return `${flag} needs a value`;
        }
        const parsed = Number(value);
        if (flag === "--max-attempts") {
          maxAttempts = parsed;
        } else {
          budgetUsd = parsed;
        }
        index += 1;
        break;
      }
      default:
        return `unknown argument ${String(flag)}`;
    }
  }

  return {
    dryRun,
    ...(model === undefined ? {} : { model }),
    ...(provider === undefined ? {} : { provider }),
    ...(thinking === undefined ? {} : { thinking }),
    ...(variants === undefined ? {} : { variants }),
    ...(maxAttempts === undefined ? {} : { maxAttempts }),
    ...(budgetUsd === undefined ? {} : { budgetUsd }),
    ...(outDir === undefined ? {} : { outDir }),
  };
}

function decisionLines(decision: InterfaceLaunchDecision): string[] {
  return [
    ...decision.refusals.map((reason) => `refused: ${reason}`),
    ...decision.warnings.map((warning) => `warning: ${warning}`),
  ];
}

export async function main(argv: readonly string[], context: MainContext): Promise<number> {
  const parsed = parseArguments(argv);
  if (typeof parsed === "string") {
    context.writeError(parsed);
    context.writeError(USAGE);
    return EXIT_REFUSED;
  }

  const selection = selectVariants(parsed.variants);
  if (!selection.ok) {
    context.writeError(`refused: ${selection.reason}`);
    return EXIT_REFUSED;
  }

  const plan = buildInterfacePlan({
    prompts: PROMPTS,
    variants: selection.variants,
    model: parsed.model ?? "",
    ...(parsed.provider === undefined ? {} : { provider: parsed.provider }),
    ...(parsed.thinking === undefined ? {} : { thinking: parsed.thinking }),
  });
  const decision = evaluateInterfaceLaunch({ plan, options: parsed, env: context.env });
  for (const line of decisionLines(decision)) {
    if (parsed.dryRun) {
      context.write(line);
    } else {
      context.writeError(line);
    }
  }
  if (parsed.dryRun) {
    for (const line of formatInterfacePlan(plan, decision)) {
      context.write(line);
    }
    context.write("dry run: no process was started");
    return decision.allowed ? 0 : EXIT_REFUSED;
  }
  if (!decision.allowed) {
    return EXIT_REFUSED;
  }

  for (const line of formatInterfacePlan(plan, decision)) {
    context.write(line);
  }
  const outDir = parsed.outDir === undefined ? mkdtempSync(join(tmpdir(), "pi-interface-")) : resolve(parsed.outDir);
  const summary = await runInterfaceBench(
    {
      plan,
      maxAttempts: decision.maxAttempts ?? plan.cells.length,
      budgetUsd: decision.budgetUsd ?? 0,
      outDir,
      env: context.env,
    },
    context.deps,
  );

  const observed = summary.cells.filter((cell) => cell.outcome === "observed").length;
  context.write(
    `interface: ${String(summary.cells.length)} cells, ${String(observed)} observed, stopped: ${summary.stopped}, results: ${summary.aggregatePath}`,
  );
  if (summary.stopped !== "completed") {
    context.writeError(
      `hard stop: ${summary.stopped} (exit ${String(summary.exitCode)}); no retry is attempted`,
    );
    return summary.exitCode;
  }
  if (summary.cells.length > 0 && observed === 0) {
    const reasons = summary.cells.flatMap((cell) =>
      cell.outcome === "observed" ? [] : [cell.variantEvidence],
    );
    context.writeError(
      `measured no cell: ${String(summary.cells.length)} cells ran and none was observed, so this run supports no comparison (exit ${String(EXIT_NO_CELLS)}); first reason: ${reasons[0] ?? "none recorded"}`,
    );
    return EXIT_NO_CELLS;
  }
  return summary.exitCode;
}

export function createLiveDependencies(): InterfaceDependencies {
  return {
    now: () => Date.now(),
    hostVersion: installedHostVersion,
    prepare: async () => {
      const fixture = await materializeFixture();
      const agentDir = mkdtempSync(join(tmpdir(), "pi-interface-agent-"));
      assertTempPath(agentDir);
      return {
        worktree: fixture.root,
        agentDir,
        fixtureCommit: fixture.fixtureCommit,
        cleanup: () => {
          fixture.cleanup();
          rmSync(agentDir, { recursive: true, force: true });
        },
      };
    },
    launch: spawnRpcChild,
  };
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && pathToFileURL(invokedPath).href === import.meta.url) {
  const write = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };
  const writeError = (line: string): void => {
    process.stderr.write(`${line}\n`);
  };
  process.exitCode = await main(process.argv.slice(2), {
    env: process.env,
    deps: createLiveDependencies(),
    write,
    writeError,
  });
}
