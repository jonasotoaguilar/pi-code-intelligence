/**
 * Deterministic scoring for the interface microbench.
 *
 * Four numbers per cell, never a model's opinion (BENCHMARKS §2: measure tool selection and valid
 * arguments separately from quality; §4: no model grading as sole verifier):
 *
 * 1. **selection** — is the first tool the model called the tool this prompt expects?
 * 2. **arguments** — does that first call carry every argument property the prompt requires, with
 *    a well-formed value (present, right primitive, accepted spelling, and for an edit anchor text
 *    that occurs exactly once in the file the call targets)?
 * 3. **comprehension** — does the model's final answer carry the fact the prompt asked for, read
 *    out of the output it was given, and none of the fact's named wrong answers?
 * 4. **extra calls** — how many tool calls followed the first one. Diagnostic, not a gate.
 *
 * Scoring is offline and re-runnable: it reads the per-cell JSON the runner wrote plus the
 * committed fixture (for edit anchors), and never starts a host.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { TokenUsage } from "../agents/types.ts";
import { FIXTURE_DIR } from "../agents/workspace.ts";
import { PROMPTS, type ArgumentRule, type InterfacePrompt } from "./prompts.ts";
import { VARIANTS, type DeclaredTool, type InterfaceVariantId } from "./variants.ts";

export interface FirstToolCall {
  readonly toolName: string;
  /** The arguments exactly as the transport delivered them; never coerced by this module. */
  readonly args: unknown;
}

export interface ToolResultView {
  readonly text: string;
  readonly isError: boolean;
}

/** One tool call's result in a sequence, matched by `toolCallId` to the call that produced it. */
export interface ToolResultRecord extends ToolResultView {
  readonly toolCallId?: string;
  readonly toolName?: string;
}

export type InterfaceCellOutcome =
  | "observed"
  | "turn-limit"
  | "wall-clock-limit"
  | "variant-not-applied"
  | "error";

/** One cell as the runner recorded it, and as scoring reads it back. */
export interface InterfaceCellResult {
  readonly runId: string;
  readonly promptId: string;
  readonly case: string;
  readonly variantId: InterfaceVariantId;
  readonly model: string;
  readonly provider: string | undefined;
  readonly thinking: string | undefined;
  readonly hostVersion: string;
  readonly fixtureCommit: string;
  readonly prompt: string;
  readonly limits: { readonly maxTurns: number; readonly wallTimeMs: number };
  readonly outcome: InterfaceCellOutcome;
  readonly variantApplied: boolean;
  /** What the declarations showed about the variant, in one line. */
  readonly variantEvidence: string;
  readonly firstCall: FirstToolCall | undefined;
  readonly firstResult: ToolResultView | undefined;
  /** Every tool call's result in the sequence, in arrival order; absent on pre-sequence records. */
  readonly toolResults?: readonly ToolResultRecord[];
  /** The model's final answer, or "" when the cell settled without one. */
  readonly assistantText: string;
  readonly toolCalls: readonly string[];
  readonly declaredTools: readonly DeclaredTool[];
  readonly usage: TokenUsage;
  readonly errors: readonly string[];
  readonly startedAt: string;
  readonly finishedAt: string;
}

export interface ArgumentCheck {
  readonly rule: string;
  readonly passed: boolean;
  readonly observed: string;
  readonly reason: string;
}

export interface SelectionScore {
  readonly passed: boolean;
  readonly expected: readonly string[];
  readonly observed: string | undefined;
  readonly reason: string;
}

export interface ArgumentScore {
  readonly passed: boolean;
  readonly checks: readonly ArgumentCheck[];
  readonly reason: string;
}

export interface ComprehensionScore {
  readonly passed: boolean;
  /** The groups that matched no alternative, as the assertion named them. */
  readonly missing: readonly (readonly string[])[];
  readonly forbidden: readonly string[];
  readonly reason: string;
}

export interface CellScore {
  readonly runId: string;
  readonly promptId: string;
  readonly variantId: InterfaceVariantId;
  readonly outcome: InterfaceCellOutcome;
  readonly selection: SelectionScore;
  readonly arguments: ArgumentScore;
  readonly comprehension: ComprehensionScore;
  readonly totalCalls: number;
  readonly extraCalls: number;
  /** Results captured for the whole call sequence (falls back to `firstResult` alone). */
  readonly toolResultCount: number;
  readonly toolResultErrors: number;
}

/** Reads a repository-relative fixture path; `undefined` when the fixture has no such file. */
export type FixtureReader = (path: string) => string | undefined;

/** The committed fixture tree, which is what a cell's scratch workspace starts from. */
export function readFixtureFile(path: string): string | undefined {
  try {
    return readFileSync(join(FIXTURE_DIR, path), "utf8");
  } catch {
    return undefined;
  }
}

function objectAt(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function valueLabel(value: unknown): string {
  if (value === undefined) {
    return "(absent)";
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Lower-cased with runs of whitespace collapsed, so an assertion does not fail on formatting. */
export function normalizeAnswer(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

export function scoreSelection(call: FirstToolCall | undefined, prompt: InterfacePrompt): SelectionScore {
  if (call === undefined) {
    return {
      passed: false,
      expected: prompt.tools,
      observed: undefined,
      reason: "the model made no tool call, so no selection was observed",
    };
  }
  const passed = prompt.tools.includes(call.toolName);
  return {
    passed,
    expected: prompt.tools,
    observed: call.toolName,
    reason: passed
      ? `selected ${call.toolName}`
      : `selected ${call.toolName}, expected ${prompt.tools.join(" or ")}`,
  };
}

function occurrences(haystack: string, needle: string): number {
  if (needle.length === 0) {
    return 0;
  }
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index >= 0) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

/** Every anchor text an edit call carries, whether it used `edits[]` or the legacy fields. */
export function editAnchors(args: object): readonly string[] {
  const anchors: string[] = [];
  const edits = (args as { edits?: unknown }).edits;
  if (Array.isArray(edits)) {
    for (const edit of edits) {
      const entry = objectAt(edit);
      const oldText = entry === undefined ? undefined : entry["oldText"];
      if (typeof oldText === "string") {
        anchors.push(oldText);
      }
    }
  }
  const legacy = (args as { oldText?: unknown }).oldText;
  if (typeof legacy === "string") {
    anchors.push(legacy);
  }
  return anchors;
}

function checkRule(
  rule: ArgumentRule,
  args: object,
  fixture: FixtureReader,
): ArgumentCheck {
  if (rule.kind === "edit-anchor") {
    const anchors = editAnchors(args);
    const file = fixture(rule.path);
    if (file === undefined) {
      return {
        rule: `edit-anchor ${rule.path}`,
        passed: false,
        observed: `${String(anchors.length)} anchor(s)`,
        reason: `the fixture has no ${rule.path}, so an anchor cannot be confirmed`,
      };
    }
    if (anchors.length === 0) {
      return {
        rule: `edit-anchor ${rule.path}`,
        passed: false,
        observed: "(no anchor)",
        reason: "the call carries no edits[].oldText, so nothing could be matched",
      };
    }
    for (const anchor of anchors) {
      if (anchor.trim().length === 0) {
        return {
          rule: `edit-anchor ${rule.path}`,
          passed: false,
          observed: valueLabel(anchor),
          reason: "an anchor is empty",
        };
      }
      if (occurrences(file, anchor) !== 1) {
        return {
          rule: `edit-anchor ${rule.path}`,
          passed: false,
          observed: valueLabel(anchor),
          reason: `the anchor occurs ${String(occurrences(file, anchor))} times in ${rule.path}, so it is not an exact unique anchor`,
        };
      }
    }
    const matched = rule.contains.every((token) => anchors.some((anchor) => anchor.includes(token)));
    return {
      rule: `edit-anchor ${rule.path}`,
      passed: matched,
      observed: anchors.map((anchor) => valueLabel(anchor)).join(", "),
      reason: matched
        ? "the anchor is exact and unique in the file"
        : `no anchor contains ${rule.contains.map((token) => JSON.stringify(token)).join(" and ")}`,
    };
  }

  const value = (args as Record<string, unknown>)[rule.name];
  if (rule.kind === "number") {
    const passed = typeof value === "number" && Number.isFinite(value) && value === rule.equals;
    return {
      rule: `number ${rule.name} = ${String(rule.equals)}`,
      passed,
      observed: valueLabel(value),
      reason: passed
        ? `${rule.name} carries the requested value`
        : `${rule.name} is ${valueLabel(value)}, expected the number ${String(rule.equals)}`,
    };
  }

  if (typeof value !== "string" || value.trim().length === 0) {
    return {
      rule: `string ${rule.name}`,
      passed: false,
      observed: valueLabel(value),
      reason: `${rule.name} is missing or not a non-empty string`,
    };
  }
  if (rule.anyOf !== undefined && !rule.anyOf.includes(value)) {
    return {
      rule: `string ${rule.name}`,
      passed: false,
      observed: valueLabel(value),
      reason: `${rule.name} is ${valueLabel(value)}, expected one of ${rule.anyOf.join(", ")}`,
    };
  }
  const missing = (rule.contains ?? []).filter((token) => !value.includes(token));
  return {
    rule: `string ${rule.name}`,
    passed: missing.length === 0,
    observed: valueLabel(value),
    reason: missing.length === 0
      ? `${rule.name} is well formed`
      : `${rule.name} is missing ${missing.map((token) => JSON.stringify(token)).join(" and ")}`,
  };
}

export function scoreArguments(
  call: FirstToolCall | undefined,
  prompt: InterfacePrompt,
  fixture: FixtureReader,
): ArgumentScore {
  const args = call === undefined ? undefined : objectAt(call.args);
  if (args === undefined) {
    return {
      passed: false,
      checks: prompt.args.map((rule) => ({
        rule: rule.summary,
        passed: false,
        observed: call === undefined ? "(no call)" : valueLabel(call.args),
        reason: "the call carried no argument object",
      })),
      reason: "the call carried no argument object",
    };
  }
  const checks = prompt.args.map((rule) => checkRule(rule, args, fixture));
  const failed = checks.filter((check) => !check.passed);
  return {
    passed: failed.length === 0,
    checks,
    reason:
      failed.length === 0
        ? `${String(checks.length)} argument propert${checks.length === 1 ? "y" : "ies"} present and well formed`
        : failed.map((check) => check.reason).join("; "),
  };
}

export function scoreComprehension(cell: InterfaceCellResult, prompt: InterfacePrompt): ComprehensionScore {
  const answer = normalizeAnswer(cell.assistantText);
  if (answer.length === 0) {
    return {
      passed: false,
      missing: prompt.reads.groups,
      forbidden: [],
      reason: "the cell produced no assistant answer to read",
    };
  }
  const missing = prompt.reads.groups.filter(
    (group) => !group.some((alternative) => answer.includes(normalizeAnswer(alternative))),
  );
  const forbidden = prompt.reads.forbidden.filter((token) => answer.includes(normalizeAnswer(token)));
  const passed = missing.length === 0 && forbidden.length === 0;
  const problems: string[] = [];
  if (missing.length > 0) {
    problems.push(`the answer is missing ${missing.map((group) => group.join(" or ")).join("; ")}`);
  }
  if (forbidden.length > 0) {
    problems.push(`the answer contains ${forbidden.join(", ")}`);
  }
  return {
    passed,
    missing,
    forbidden,
    reason: passed ? "the answer carries the fact the prompt asked for" : problems.join("; "),
  };
}

export function scoreCell(
  cell: InterfaceCellResult,
  prompt: InterfacePrompt,
  fixture: FixtureReader = readFixtureFile,
): CellScore {
  const selection = scoreSelection(cell.firstCall, prompt);
  const args = scoreArguments(cell.firstCall, prompt, fixture);
  const comprehension = scoreComprehension(cell, prompt);
  const sequence = cell.toolResults ?? (cell.firstResult === undefined ? [] : [cell.firstResult]);
  return {
    runId: cell.runId,
    promptId: cell.promptId,
    variantId: cell.variantId,
    outcome: cell.outcome,
    selection,
    arguments: args,
    comprehension,
    totalCalls: cell.toolCalls.length,
    extraCalls: Math.max(0, cell.toolCalls.length - 1),
    toolResultCount: sequence.length,
    toolResultErrors: sequence.filter((result) => result.isError).length,
  };
}

export interface VariantSummary {
  readonly variantId: InterfaceVariantId;
  readonly cells: number;
  readonly selectionPassed: number;
  readonly argumentsPassed: number;
  readonly comprehensionPassed: number;
  readonly extraCalls: number;
  readonly outcomes: Readonly<Record<string, number>>;
}

export interface ScoreReport {
  readonly generatedAt: string;
  readonly model: string;
  readonly variants: readonly VariantSummary[];
  readonly cells: readonly CellScore[];
}

/** Per-variant counts. Counts only: BENCHMARKS §4 forbids a sole model verifier, not arithmetic. */
export function summarize(counts: readonly CellScore[]): readonly VariantSummary[] {
  const order = VARIANTS.map((variant) => variant.id);
  const ids = [...new Set(counts.map((score) => score.variantId))].sort(
    (left, right) => order.indexOf(left) - order.indexOf(right),
  );
  return ids.map((variantId) => {
    const cells = counts.filter((score) => score.variantId === variantId);
    const outcomes: Record<string, number> = {};
    for (const cell of cells) {
      outcomes[cell.outcome] = (outcomes[cell.outcome] ?? 0) + 1;
    }
    return {
      variantId,
      cells: cells.length,
      selectionPassed: cells.filter((cell) => cell.selection.passed).length,
      argumentsPassed: cells.filter((cell) => cell.arguments.passed).length,
      comprehensionPassed: cells.filter((cell) => cell.comprehension.passed).length,
      extraCalls: cells.reduce((total, cell) => total + cell.extraCalls, 0),
      outcomes,
    };
  });
}

export function formatSummary(summaries: readonly VariantSummary[]): string[] {
  const lines = ["variant  cells  selection  arguments  comprehension  extra calls  outcomes"];
  for (const summary of summaries) {
    const outcomes = Object.entries(summary.outcomes)
      .map(([outcome, count]) => `${outcome}=${String(count)}`)
      .join(",");
    lines.push(
      [
        summary.variantId.padEnd(7, " "),
        String(summary.cells).padStart(5, " "),
        String(summary.selectionPassed).padStart(10, " "),
        String(summary.argumentsPassed).padStart(10, " "),
        String(summary.comprehensionPassed).padStart(14, " "),
        String(summary.extraCalls).padStart(12, " "),
        ` ${outcomes}`,
      ].join(" "),
    );
  }
  return lines;
}

/** Scores every cell JSON in a results directory, offline. */
export function scoreResults(
  cells: readonly InterfaceCellResult[],
  fixture: FixtureReader = readFixtureFile,
  generatedAt = new Date().toISOString(),
): ScoreReport {
  const byId = new Map(PROMPTS.map((prompt) => [prompt.id, prompt]));
  const scores = cells.map((cell) => {
    const prompt = byId.get(cell.promptId);
    if (prompt === undefined) {
      throw new Error(`cell ${cell.runId} names an unknown prompt ${cell.promptId}`);
    }
    return scoreCell(cell, prompt, fixture);
  });
  return {
    generatedAt,
    model: cells[0]?.model ?? "",
    variants: summarize(scores),
    cells: scores,
  };
}

/** Scoring CLI: `node benchmarks/interface/verify.ts --results <dir> [--out <dir>]`. */
export interface ScoreMainContext {
  readonly write: (line: string) => void;
  readonly writeError: (line: string) => void;
}

const EXIT_REFUSED = 2;

function parseScoreArguments(argv: readonly string[]): { results: string; out?: string } | string {
  let results: string | undefined;
  let out: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag !== "--results" && flag !== "--out") {
      return `unknown argument ${String(flag)}`;
    }
    if (value === undefined) {
      return `${flag} needs a value`;
    }
    if (flag === "--results") {
      results = value;
    } else {
      out = value;
    }
    index += 1;
  }
  if (results === undefined) {
    return "--results <dir> is required: point it at the directory the runner wrote";
  }
  return out === undefined ? { results } : { results, out };
}

export async function main(argv: readonly string[], context: ScoreMainContext): Promise<number> {
  const parsed = parseScoreArguments(argv);
  if (typeof parsed === "string") {
    context.writeError(parsed);
    return EXIT_REFUSED;
  }
  const cellsDirectory = join(parsed.results, "cells");
  let names: string[];
  try {
    names = readdirSync(cellsDirectory)
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch (error) {
    context.writeError(
      `cannot read ${cellsDirectory}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return EXIT_REFUSED;
  }
  if (names.length === 0) {
    context.writeError(`no cell results in ${cellsDirectory}; nothing was scored`);
    return EXIT_REFUSED;
  }
  const cells = names.map(
    (name) => JSON.parse(readFileSync(join(cellsDirectory, name), "utf8")) as InterfaceCellResult,
  );
  const report = scoreResults(cells);
  const outDir = parsed.out ?? parsed.results;
  writeFileSync(join(outDir, "scores.json"), `${JSON.stringify(report, null, 2)}\n`);
  for (const line of formatSummary(report.variants)) {
    context.write(line);
  }
  context.write(`scored ${String(report.cells.length)} cells, written to ${join(outDir, "scores.json")}`);
  return 0;
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && pathToFileURL(invokedPath).href === import.meta.url) {
  process.exitCode = await main(process.argv.slice(2), {
    write: (line) => {
      process.stdout.write(`${line}\n`);
    },
    writeError: (line) => {
      process.stderr.write(`${line}\n`);
    },
  });
}
