import { performance } from "node:perf_hooks";

import type { StructuralProvider, TextSearchProvider } from "../../contracts/ports.ts";
import type { ExploreResult, SearchOperationsResult } from "../../contracts/tools.ts";
import {
  SEARCH_OPERATIONS_TOOL_DESCRIPTION,
  SEARCH_TOOL_DESCRIPTION,
  SearchInputSchema,
  SearchOperationsInputSchema,
  createSearchTool,
  type SearchOperationsInput,
} from "../../lib/pi/tools/search.ts";
import { createCodegraphProvider } from "../../lib/providers/codegraph.ts";
import { createCommandRunner } from "../../lib/providers/exec.ts";
import { createRipgrepProvider } from "../../lib/providers/ripgrep.ts";
import { resolveWorkspaceIdentity } from "../../lib/workspace/identity.ts";
import { armAExtractions, runArmA } from "./arms.ts";
import { QUERIES } from "./gold.ts";
import { abstentionOutcome, estimateTokens, scoreQuery } from "./metrics.ts";
import type { ArmOutput, GoldQuery, RetrievedItem } from "./types.ts";

/**
 * T5 offline evaluation (roadmap S2–S3): the gate-on typed `queries[]` operations surface
 * (`features.searchOperations`, T5a base) against query-first arm A on the existing Stage A
 * retrieval fixture. No model calls, no new harness: the product tool is composed exactly as
 * the retrieval arms compose their providers (CodeGraph structural lazy-index + ripgrep
 * textual), scored with the existing metrics, and arm A is the existing best-of-two-extraction
 * baseline (`runArmA` + `armAExtractions`, the same pick the Stage A runner reports) — it is
 * not a strawman. Selecting nothing here changes no retrieval benchmark behaviour.
 *
 * Honest gaps are recorded, not smoothed over:
 * - Precision denominators are the returned items only; for no-gold q18 recall/precision have
 *   no denominator and only abstention is scored. (The former q11 gap — `symbol`+`tests`
 *   returning only the test file's import line — is closed: the op now carries the same
 *   tests-demand phrasing as query-first, reaching the calls inside the gold `it` blocks.)
 */

const BUDGET_TOKENS = 2_000;
type OperationItem = SearchOperationsInput["queries"][number];

export interface SearchOperationCase {
  readonly queryId: string;
  readonly op: OperationItem;
}

/** Deterministic explicit-op mapping for the six-query gold subset. */
export const SEARCH_OPERATION_SIX: readonly SearchOperationCase[] = [
  { queryId: "q01-locate-refresh-session", op: { type: "symbol", name: "refreshSession" } },
  { queryId: "q04-literal-protocol", op: { type: "text", pattern: "x-gw/2.3" } },
  { queryId: "q09-impact-callers-refresh", op: { type: "symbol", name: "refreshSession", relations: ["callers"] } },
  { queryId: "q11-code2test-validate", op: { type: "symbol", name: "validateSession", relations: ["tests"] } },
  { queryId: "q14-config-key", op: { type: "text", pattern: "retryBudget" } },
  { queryId: "q18-no-gold-refund", op: { type: "text", pattern: "refundGateway" } },
];

const utf8 = (text: string): number => Buffer.byteLength(text, "utf8");

/** Structural stub that only counts: proves text/glob/directory never reach CIE. */
function countingStructural(counter: { calls: number }): StructuralProvider {
  const empty = async () => {
    counter.calls += 1;
    return { status: "no-matches", value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] } } as never;
  };
  return {
    capabilities: () => ({
      search: true, inspect: true, relationships: true, impact: true, sync: true,
      consistentSnapshot: false, cancellation: true, languages: ["typescript"],
    }),
    open: async () => {
      counter.calls += 1;
      return { status: "unavailable", detail: "counting stub: CIE must not be called" };
    },
    search: empty, inspect: empty, relationships: empty, impact: empty,
    status: async () => { counter.calls += 1; return { status: "unavailable", detail: "stub" } as never; },
    synchronize: async () => { counter.calls += 1; return { status: "unavailable", detail: "stub" } as never; },
    snapshot: async () => ({ status: "unsupported", capability: "consistentSnapshot", detail: "stub" }) as never,
    close: async () => {},
  };
}

const stubTextual: TextSearchProvider = {
  capabilities: () => ({ search: true, literal: true, regex: true, cancellation: true }),
  search: async () => ({ status: "no-matches", value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] } }) as never,
  close: async () => {},
};

interface MinimalTool {
  readonly description: string;
  readonly parameters: unknown;
  readonly outputSchema?: unknown;
  execute: (
    id: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}

function gateTool(root: string, structural: StructuralProvider, textual: TextSearchProvider, gated: boolean): MinimalTool {
  const runner = createCommandRunner();
  const tool = createSearchTool({
    providers: () => ({ structural, textual }),
    resolveWorkspace: (cwd: string) => resolveWorkspaceIdentity({ cwd, runner }),
    allowedTools: () => ["read", "grep", "search"],
    defaults: () => ({ role: "worker", modelProfile: "universal" }),
    ...(gated ? { searchOperations: true } : {}),
  }) as unknown as MinimalTool;
  void root;
  return tool;
}

function schemaBytes(gated: boolean): { schema: number; description: number } {
  const counter = { calls: 0 };
  const tool = gateTool("", countingStructural(counter), stubTextual, gated);
  return { schema: utf8(JSON.stringify(tool.parameters)), description: utf8(tool.description) };
}

/** Actual serialized JSON/UTF-8 bytes of the registered search surface, gate off vs on. */
export const SEARCH_OPERATION_SCHEMA_BYTES = {
  gateOffSchemaBytes: schemaBytes(false).schema,
  gateOnSchemaBytes: schemaBytes(true).schema,
  gateOffDescriptionBytes: utf8(SEARCH_TOOL_DESCRIPTION),
  gateOnDescriptionBytes: utf8(SEARCH_OPERATIONS_TOOL_DESCRIPTION),
  // T6b: declared outputSchema bytes — gate-off ExploreResult vs gate-on canonical v1.
  gateOffOutputSchemaBytes: utf8(JSON.stringify((gateTool("", countingStructural({ calls: 0 }), stubTextual, false) as MinimalTool).outputSchema ?? {})),
  gateOnOutputSchemaBytes: utf8(JSON.stringify((gateTool("", countingStructural({ calls: 0 }), stubTextual, true) as MinimalTool).outputSchema ?? {})),
} as const;
// Keep the round-trip honest: the exported constants must describe the same schemas.
void SearchInputSchema;
void SearchOperationsInputSchema;

function structuredItems(result: ExploreResult): RetrievedItem[] {
  const items: RetrievedItem[] = [];
  for (const group of result.groups) {
    for (const item of group.items) {
      items.push({
        file: item.relativePath,
        startLine: item.startLine,
        endLine: item.endLine,
        ...(item.symbol === undefined ? {} : { symbol: item.symbol }),
        ...(item.kind === "relation" ? { relation: "calls" as const } : {}),
        cost: estimateTokens(item.snippet ?? `${item.relativePath}:${String(item.startLine)}`),
        step: items.length,
      });
    }
  }
  return items;
}

/**
 * Canonical T6b blocks: ranged blocks score at their producer range; path-only blocks
 * (glob/directory/files/counts) score at line 1 — the same convention the rendered-lines
 * fallback below always used for path routes, never claimed as a real line.
 */
function canonicalItems(result: SearchOperationsResult): RetrievedItem[] {
  return result.blocks.map((block, index) => ({
    file: block.path,
    startLine: block.range?.startLine ?? 1,
    endLine: block.range?.endLine ?? 1,
    ...(block.symbols.length > 0 ? { symbol: block.symbols[0] } : {}),
    cost: estimateTokens(block.lines.join("\n") || block.path),
    step: index,
  }));
}

/** Parse a text/path route's rendered lines back to locations (the model-visible evidence). */
function renderedItems(text: string, mode: string | undefined): RetrievedItem[] {
  const items: RetrievedItem[] = [];
  for (const line of text.split("\n")) {
    const hit = /^(.+?):(\d+):\s?(.*)$/.exec(line);
    if (mode === "text" && hit?.[1] !== undefined && !line.startsWith("[")) {
      items.push({ file: hit[1], startLine: Number(hit[2]), endLine: Number(hit[2]), cost: estimateTokens(line), step: items.length });
      continue;
    }
    if (mode === "path" && line.trim() !== "" && !line.startsWith("[")) {
      items.push({ file: line.trim(), startLine: 1, endLine: 1, cost: estimateTokens(line), step: items.length });
    }
  }
  return items;
}

export interface ColdOperationOutput extends ArmOutput {
  readonly structuralCalls: number;
}

async function executeOp(
  tool: MinimalTool, root: string, op: OperationItem, id: string,
): Promise<{ output: ArmOutput; mode: string | undefined; isError: boolean }> {
  const started = performance.now();
  const out = await tool.execute(id, { queries: [op] }, undefined, undefined, {
    cwd: root,
    sessionManager: { getSessionId: () => "t5-offline", getLeafId: () => "t5-offline" },
    isProjectTrusted: () => true,
    signal: undefined,
  });
  const text = ((out["content"] as Array<{ text?: unknown }> | undefined) ?? [])
    .map((block) => (typeof block.text === "string" ? block.text : "")).join("");
  const mode = (out["details"] as { mode?: string } | undefined)?.mode;
  const structured = out["structuredContent"] as ExploreResult | SearchOperationsResult | undefined;
  const items = structured !== undefined && "blocks" in structured
    ? canonicalItems(structured)
    : structured?.groups !== undefined
      ? structuredItems(structured as ExploreResult)
      : renderedItems(text, mode);
  return {
    mode,
    isError: out["isError"] === true,
    output: {
      arm: "SOP",
      items,
      text,
      bytes: utf8(text),
      estimatedTokens: estimateTokens(text),
      latencyMs: performance.now() - started,
      candidates: items.length,
      failures: [],
      note: `mode: ${mode ?? "unknown"}`,
    },
  };
}

/**
 * T6a multi-operation cold proof: one gate-on call with several text/glob/directory items on a
 * fresh copy with a counting structural stub — the consolidated text, structural calls made,
 * and whether the shared planner context built any index (it must not for these lanes).
 */
export async function runExplicitOperationsCold(
  root: string,
  ops: readonly OperationItem[],
): Promise<ColdOperationOutput> {
  const counter = { calls: 0 };
  const structural = countingStructural(counter);
  const textual = createRipgrepProvider();
  try {
    const tool = gateTool(root, structural, textual, true);
    const started = performance.now();
    const out = await tool.execute("t6a-cold-multi", { queries: [...ops] }, undefined, undefined, {
      cwd: root,
      sessionManager: { getSessionId: () => "t6a-offline", getLeafId: () => "t6a-offline" },
      isProjectTrusted: () => true,
      signal: undefined,
    });
    const text = ((out["content"] as Array<{ text?: unknown }> | undefined) ?? [])
      .map((block) => (typeof block.text === "string" ? block.text : "")).join("");
    return {
      arm: "SOP",
      items: [],
      text,
      bytes: utf8(text),
      estimatedTokens: estimateTokens(text),
      latencyMs: performance.now() - started,
      candidates: 0,
      failures: out["isError"] === true ? ["multi call reported isError"] : [],
      note: `multi ops (${ops.length}): ${ops.map((op) => op.type).join("+")}; consolidated text only`,
      structuralCalls: counter.calls,
    };
  } finally {
    await structural.close();
    await textual.close();
  }
}

/** One op on a fresh copy with a counting structural stub: the no-CIE-cold proof. */
export async function runExplicitOperationCold(root: string, op: OperationItem): Promise<ColdOperationOutput> {
  const counter = { calls: 0 };
  const structural = countingStructural(counter);
  const textual = createRipgrepProvider();
  try {
    const tool = gateTool(root, structural, textual, true);
    const { output } = await executeOp(tool, root, op, `t5-cold-${op.type}`);
    return { ...output, structuralCalls: counter.calls };
  } finally {
    await structural.close();
    await textual.close();
  }
}

export interface SearchOperationComparison {
  readonly queryId: string;
  readonly opType: string;
  readonly opsOutcome: "found" | "empty" | "error";
  readonly opsItems: number;
  readonly opsFileRecall10: number;
  readonly opsRangeRecall10: number;
  readonly opsRangePrecision10: number;
  readonly opsAbstention: string;
  readonly aItems: number;
  readonly aRangeRecall10: number;
  readonly aAbstention: string;
  readonly note?: string;
}

/** Best-of-two-extraction arm A, mirroring the Stage A runner's pick. */
function pickBestA(variants: readonly ArmOutput[], query: GoldQuery): ArmOutput {
  const first = variants[0];
  if (first === undefined) throw new Error("arm A produced no output");
  if (query.gold.length === 0) {
    return variants.reduce((best, v) => (v.items.length < best.items.length ? v : best), first);
  }
  let best = first;
  let bestScore = scoreQuery(best.items, query.gold, BUDGET_TOKENS).ranges.recallAt10;
  for (const variant of variants) {
    const score = scoreQuery(variant.items, query.gold, BUDGET_TOKENS).ranges.recallAt10;
    if (score > bestScore) { best = variant; bestScore = score; }
  }
  return best;
}

/** Run the six mappings (order: text-like first assertion not needed; symbol lazily indexes). */
export async function evaluateSearchOperationsSix(root: string): Promise<readonly SearchOperationComparison[]> {
  const structural = createCodegraphProvider({
    allowLazyIndex: true, syncTimeoutMs: 20_000, statusTimeoutMs: 5_000, queryTimeoutMs: 10_000,
  });
  const textual = createRipgrepProvider();
  const results: SearchOperationComparison[] = [];
  try {
    const tool = gateTool(root, structural, textual, true);
    for (const kase of SEARCH_OPERATION_SIX) {
      const query = QUERIES.find((q) => q.id === kase.queryId);
      if (query === undefined) throw new Error(`unknown gold query ${kase.queryId}`);
      const aVariants: ArmOutput[] = [];
      for (const extraction of armAExtractions(query.query)) {
        aVariants.push(await runArmA(root, extraction));
      }
      const bestA = pickBestA(aVariants, query);
      const { output, isError } = await executeOp(tool, root, kase.op, `t5-${kase.queryId}`);
      const opsScore = scoreQuery(output.items, query.gold, BUDGET_TOKENS);
      const aScore = scoreQuery(bestA.items, query.gold, BUDGET_TOKENS);
      const goldKnown = query.gold.length > 0;
      results.push({
        queryId: query.id,
        opType: kase.op.type,
        opsOutcome: isError ? "error" : output.items.length > 0 ? "found" : "empty",
        opsItems: output.items.length,
        opsFileRecall10: opsScore.files.recallAt10,
        opsRangeRecall10: opsScore.ranges.recallAt10,
        opsRangePrecision10: opsScore.ranges.precisionAt10,
        opsAbstention: abstentionOutcome(query.expectAbstain, output.items.length),
        aItems: bestA.items.length,
        aRangeRecall10: aScore.ranges.recallAt10,
        aAbstention: abstentionOutcome(query.expectAbstain, bestA.items.length),
        ...(goldKnown && opsScore.ranges.recallAt10 === 0 && output.items.length > 0
          ? { note: "gap: op returned evidence outside every gold range (see roadmap Log)" }
          : goldKnown && output.items.length === 0
            ? { note: "gap: op returned no evidence for a gold-bearing query" }
            : {}),
      });
    }
  } finally {
    await structural.close();
    await textual.close();
  }
  return results;
}
