import { performance } from "node:perf_hooks";

import type { RequestContext } from "../../contracts/workspace.ts";
import type { ExploreItem, ExploreResult } from "../../contracts/tools.ts";
import { retrieveExploration } from "../../lib/intelligence/retrieval/retrieve.ts";
import { formatExploreResult } from "../../lib/intelligence/retrieval/render.ts";
import { LOCATION_TOKEN_COST } from "../../lib/intelligence/retrieval/budgets.ts";
import { createCodegraphProvider } from "../../lib/providers/codegraph.ts";
import { createCommandRunner } from "../../lib/providers/exec.ts";
import { createRipgrepProvider } from "../../lib/providers/ripgrep.ts";
import { resolveWorkspaceIdentity } from "../../lib/workspace/identity.ts";
import { estimateTokens } from "./metrics.ts";
import { run } from "./fixture.ts";
import type { ArmOutput, RetrievedItem } from "./types.ts";

/**
 * The three arms of the Stage A retrieval measurement.
 *
 * A is a native-style textual baseline as an agent would triage it with ripgrep; B is a
 * conventional CodeGraph exposure with no fusion, ranking or budget-aware shaping; C is the
 * `explore` pipeline composed exactly as `lib/pi/index.ts` composes it. No arm reads the gold
 * corpus: they only see the query string.
 */

const BUDGET_TOKENS = 2_000;

/** Words that carry no lookup value for either textual extraction. */
const STOPWORDS: ReadonlySet<string> = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with", "from", "by", "at", "as",
  "is", "are", "was", "were", "be", "been", "being", "do", "does", "did", "how", "what", "where",
  "when", "why", "which", "who", "whom", "whose", "this", "that", "these", "those", "it", "its",
  "can", "could", "should", "would", "will", "work", "works", "working", "use", "used", "uses",
  "using", "handle", "handled", "handles", "handler", "handlers", "call", "calls", "called",
  "caller", "callers", "get", "gets", "set", "find", "show", "list", "explain", "describe",
  "tell", "me", "we", "our", "you", "your", "there", "here", "about", "into", "over", "under",
  "after", "before", "between", "all", "any", "each", "some", "more", "most", "not", "no", "yes",
  "code", "test", "tests", "tested", "testing", "error", "at", "if", "i", "my", "reach", "reaches",
  "break", "breaks", "rename", "renamed",
]);

export interface Extraction {
  readonly name: string;
  readonly terms: readonly string[];
}

function trimEdge(token: string): string {
  return token.replace(/^[.:/\\-]+/, "").replace(/[.:/\\-]+$/, "");
}

/**
 * Extraction 1, identifier-first: split on whitespace and shell punctuation, keep every
 * identifier-like token (dotted names stay whole) and split a path-like token into its segments.
 * This is the naive grep an agent does when it treats the query as a list of names.
 */
export function extractionIdentifier(query: string): Extraction {
  const cleaned = query.replace(/["'`]/g, " ");
  const raw = cleaned.split(/[\s,;()[\]{}<>|]+/);
  const terms: string[] = [];
  for (const piece of raw) {
    const token = trimEdge(piece);
    if (token.length < 2) {
      continue;
    }
    if (!STOPWORDS.has(token.toLowerCase())) {
      terms.push(token);
    }
    if (token.includes("/")) {
      for (const segment of token.split("/")) {
        const cleanedSegment = trimEdge(segment);
        if (cleanedSegment.length >= 2 && !STOPWORDS.has(cleanedSegment.toLowerCase())) {
          terms.push(cleanedSegment);
        }
      }
    }
    if (terms.length >= 4) {
      break;
    }
  }
  return { name: "identifier", terms: [...new Set(terms)].slice(0, 4) };
}

/** Frames of a pasted stack trace: the symbol and the file path of each frame. */
function stackTerms(query: string): string[] {
  const terms: string[] = [];
  for (const line of query.split("\n")) {
    const frame = /^\s*at\s+(\S+)\s+\(([^()]+?):(\d+)/.exec(line) ?? /^\s*at\s+([^()\s]+):(\d+)/.exec(line);
    if (frame === null) {
      continue;
    }
    const symbol = frame[1];
    if (symbol !== undefined && /[A-Za-z_$]/.test(symbol)) {
      terms.push(symbol);
    }
    const path = frame[2] ?? symbol;
    if (path !== undefined && path.includes("/")) {
      terms.push(path);
    }
  }
  return terms;
}

/**
 * Extraction 2, literal-and-frames: a quoted value and a single token are searched literally,
 * a stack trace contributes its frame symbols and paths, and free text becomes its keywords.
 * This is the grep an agent does when it reads the query as a value, a trace or a question.
 */
export function extractionLiteral(query: string): Extraction {
  const trimmed = query.trim();
  if (trimmed.includes("\n") || /^\s*at\s/.test(trimmed) || /^\w*Error\b/.test(trimmed)) {
    return { name: "literal", terms: [...new Set(stackTerms(trimmed))].slice(0, 4) };
  }
  for (const quote of ['"', "'", "`"]) {
    if (trimmed.length >= 2 && trimmed.startsWith(quote) && trimmed.endsWith(quote)) {
      return { name: "literal", terms: [trimmed.slice(1, -1)] };
    }
  }
  if (!/\s/.test(trimmed)) {
    return { name: "literal", terms: [trimmed] };
  }
  const words: string[] = [];
  for (const raw of trimmed.split(/[^A-Za-z0-9_$]+/)) {
    for (const part of [raw, ...raw.split(/(?=[A-Z])/)]) {
      if (part.length < 3 || STOPWORDS.has(part.toLowerCase()) || words.includes(part)) {
        continue;
      }
      words.push(part);
    }
  }
  return { name: "literal", terms: words.slice(0, 4) };
}

export function armAExtractions(query: string): readonly Extraction[] {
  return [extractionIdentifier(query), extractionLiteral(query)];
}

interface RawHit {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

interface RgMatchEvent {
  type?: unknown;
  data?: {
    path?: { text?: unknown };
    lines?: { text?: unknown };
    line_number?: unknown;
  };
}

const MAX_HITS_PER_TERM = 400;

async function rgTerm(root: string, term: string): Promise<{ hits: RawHit[]; error?: string }> {
  const outcome = await run(
    "rg",
    // The explicit `.` keeps the search rooted in the fixture instead of reading stdin.
    ["--json", "--no-config", "--fixed-strings", "--max-count", "50", "--", term, "."],
    root,
  );
  if (outcome.code !== 0 && outcome.code !== 1) {
    return { hits: [], error: `rg exit ${String(outcome.code)}: ${outcome.stderr.split("\n")[0] ?? ""}` };
  }
  const hits: RawHit[] = [];
  for (const line of outcome.stdout.split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    let parsed: RgMatchEvent;
    try {
      parsed = JSON.parse(line) as RgMatchEvent;
    } catch {
      continue;
    }
    if (parsed.type !== "match") {
      continue;
    }
    const path = parsed.data?.path?.text;
    const text = parsed.data?.lines?.text;
    const lineNumber = parsed.data?.line_number;
    if (typeof path !== "string" || typeof text !== "string" || typeof lineNumber !== "number") {
      continue;
    }
    hits.push({ file: path.replace(/^\.\//, ""), line: lineNumber, text });
    if (hits.length >= MAX_HITS_PER_TERM) {
      break;
    }
  }
  return { hits };
}

/**
 * Arm A: one ripgrep call per term, union of the matching lines, ranked by how many of the
 * query's terms matched that line (then path and line number). The rendered text is what a
 * `grep`-style answer shows; the same 2,000-token budget truncates it.
 */
export async function runArmA(root: string, extraction: Extraction): Promise<ArmOutput> {
  const started = performance.now();
  const failures: string[] = [];
  const byLocation = new Map<string, { hit: RawHit; terms: number[]; order: number }>();
  let discovery = 0;
  for (const [index, term] of extraction.terms.entries()) {
    const result = await rgTerm(root, term);
    if (result.error !== undefined) {
      failures.push(result.error);
    }
    for (const hit of result.hits) {
      const key = `${hit.file}:${String(hit.line)}`;
      const existing = byLocation.get(key) ?? { hit, terms: [], order: discovery++ };
      existing.terms.push(index);
      byLocation.set(key, existing);
    }
  }
  const candidates = [...byLocation.values()].sort(
    (left, right) =>
      right.terms.length - left.terms.length || left.order - right.order,
  );

  const items: RetrievedItem[] = [];
  const lines: string[] = [];
  for (const [index, entry] of candidates.entries()) {
    const text = `${entry.hit.file}:${String(entry.hit.line)}: ${entry.hit.text.replace(/\n$/, "")}`;
    const cost = estimateTokens(text);
    if (items.length > 0 && items.reduce((sum, item) => sum + item.cost, 0) + cost > BUDGET_TOKENS) {
      break;
    }
    items.push({
      file: entry.hit.file,
      startLine: entry.hit.line,
      endLine: entry.hit.line,
      cost,
      step: index,
    });
    lines.push(text);
  }
  const text = lines.join("\n");
  return {
    arm: `A/${extraction.name}`,
    items,
    text,
    bytes: Buffer.byteLength(text, "utf8"),
    estimatedTokens: estimateTokens(text),
    latencyMs: performance.now() - started,
    candidates: candidates.length,
    failures,
    note: `terms: ${extraction.terms.join(", ") || "(none)"}`,
  };
}

interface QueryNode {
  kind?: string;
  name?: string;
  filePath?: string;
  startLine?: number;
  endLine?: number;
}

interface QueryHit {
  node?: QueryNode;
  score?: number;
}

interface CallerEntry {
  name?: string;
  filePath?: string;
  startLine?: number;
  lines?: number[];
  relationships?: string[];
}

interface CallersPayload {
  symbol?: string;
  callers?: CallerEntry[];
  definitions?: Array<{ callers?: CallerEntry[] }>;
}

/** Terms arm B looks up: the readable terms of both extractions, most specific first. */
export function armBTerms(query: string): string[] {
  const literal = extractionLiteral(query).terms;
  const identifier = extractionIdentifier(query).terms;
  return [...new Set([...literal, ...identifier])].slice(0, 3);
}

/**
 * Arm B: conventional CodeGraph exposure. One `query` per term, then one `callers` call for the
 * best symbol the first term returned — what an agent does with the raw CLI. No fusion, no
 * ranking, no per-item budget shaping beyond cutting the rendered list at the shared budget.
 */
export async function runArmB(root: string, query: string): Promise<ArmOutput> {
  const started = performance.now();
  const failures: string[] = [];
  const terms = armBTerms(query);
  const items: RetrievedItem[] = [];
  const lines: string[] = [];
  let bestSymbol: string | undefined;

  const push = (item: Omit<RetrievedItem, "step" | "cost">, rendered: string): void => {
    const cost = estimateTokens(rendered);
    const spent = items.reduce((sum, existing) => sum + existing.cost, 0);
    if (items.length > 0 && spent + cost > BUDGET_TOKENS) {
      return;
    }
    items.push({ ...item, cost, step: items.length });
    lines.push(rendered);
  };

  for (const term of terms) {
    const outcome = await run("codegraph", ["query", term, "-j", "-l", "20", "-p", root], root);
    if (outcome.code !== 0) {
      failures.push(`codegraph query ${term}: exit ${String(outcome.code)}`);
      continue;
    }
    let hits: QueryHit[];
    try {
      hits = JSON.parse(outcome.stdout) as QueryHit[];
    } catch {
      failures.push(`codegraph query ${term}: invalid JSON`);
      continue;
    }
    if (!Array.isArray(hits)) {
      failures.push(`codegraph query ${term}: unexpected payload`);
      continue;
    }
    for (const hit of hits) {
      const node = hit.node;
      if (node?.filePath === undefined || node.name === undefined) {
        continue;
      }
      const startLine = node.startLine ?? 1;
      const endLine = node.endLine ?? startLine;
      if (bestSymbol === undefined && (node.kind === "function" || node.kind === "class" || node.kind === "method")) {
        bestSymbol = node.name;
      }
      push(
        {
          file: node.filePath,
          startLine,
          endLine,
          symbol: node.name,
          ...(node.kind === undefined ? {} : {}),
        },
        `${node.filePath}:${String(startLine)}-${String(endLine)} ${node.name} (${node.kind ?? "node"})`,
      );
    }
  }

  if (bestSymbol !== undefined) {
    const outcome = await run("codegraph", ["callers", bestSymbol, "-j", "-l", "20", "-p", root], root);
    if (outcome.code === 0) {
      let payload: CallersPayload | undefined;
      try {
        payload = JSON.parse(outcome.stdout) as CallersPayload;
      } catch {
        failures.push(`codegraph callers ${bestSymbol}: invalid JSON`);
      }
      const entries = payload === undefined ? [] : (payload.callers ?? payload.definitions?.flatMap((definition) => definition.callers ?? []) ?? []);
      for (const entry of entries) {
        if (entry.filePath === undefined || entry.name === undefined) {
          continue;
        }
        const line = entry.lines?.[0] ?? entry.startLine ?? 1;
        const relation = entry.relationships !== undefined && !entry.relationships.includes("calls") ? "references" : "calls";
        push(
          {
            file: entry.filePath,
            startLine: entry.startLine ?? line,
            endLine: entry.startLine ?? line,
            symbol: entry.name,
            relation,
          },
          `${entry.filePath}:${String(entry.startLine ?? line)} ${entry.name} ${relation} ${bestSymbol}`,
        );
      }
    } else {
      failures.push(`codegraph callers ${bestSymbol}: exit ${String(outcome.code)}`);
    }
  }

  const text = lines.join("\n");
  return {
    arm: "B",
    items,
    text,
    bytes: Buffer.byteLength(text, "utf8"),
    estimatedTokens: estimateTokens(text),
    latencyMs: performance.now() - started,
    candidates: items.length,
    failures,
    note: `terms: ${terms.join(", ") || "(none)"}${bestSymbol === undefined ? "" : `; callers of ${bestSymbol}`}`,
  };
}

/** Per-item token cost of an `explore` item, using the pipeline's own cost model. */
export function exploreItemCost(item: ExploreItem): number {
  return item.snippet === undefined ? LOCATION_TOKEN_COST : Math.ceil(Buffer.byteLength(item.snippet, "utf8") / 4);
}

function exploreItems(result: ExploreResult): RetrievedItem[] {
  const items: RetrievedItem[] = [];
  for (const group of result.groups) {
    for (const item of group.items) {
      items.push({
        file: item.relativePath,
        startLine: item.startLine,
        endLine: item.endLine,
        ...(item.symbol === undefined ? {} : { symbol: item.symbol }),
        // The model-visible item does not carry the graph relation type, so a Caller entry is
        // scored as a claimed call edge; import-only references therefore score as false positives.
        ...(item.kind === "relation" ? { relation: "calls" as const } : {}),
        cost: exploreItemCost(item),
        step: items.length,
      });
    }
  }
  return items;
}

export interface ArmCRunner {
  /** `options.scope` restricts retrieval to a subtree, exactly as the shipped tool's `scope` does. */
  run(query: string, callId: string, options?: { readonly scope?: string }): Promise<ArmOutput>;
  close(): Promise<void>;
}

/** Arm C: the `explore` pipeline, composed exactly as the Pi adapter composes it. */
export async function createArmC(root: string): Promise<ArmCRunner> {
  const resolution = await resolveWorkspaceIdentity({ cwd: root, runner: createCommandRunner() });
  if (resolution.status !== "resolved") {
    throw new Error(`the benchmark fixture workspace cannot be resolved: ${resolution.detail}`);
  }
  const workspace = resolution.workspace;
  const structural = createCodegraphProvider({
    allowLazyIndex: true,
    syncTimeoutMs: 20_000,
    statusTimeoutMs: 5_000,
    queryTimeoutMs: 10_000,
  });
  const textual = createRipgrepProvider();

  return {
    async run(query: string, callId: string, options?: { readonly scope?: string }): Promise<ArmOutput> {
      const controller = new AbortController();
      const ctx: RequestContext = {
        workspace,
        sessionId: "stage-a-benchmark",
        branchId: "main",
        callId,
        role: "default",
        modelProfile: "universal",
        authorizedScope: {
          readRoots: [workspace.root],
          allowedTools: [],
          policyVersion: "explore:benchmark",
        },
        deadlineMs: 30_000,
        signal: controller.signal,
      };
      const started = performance.now();
      const result = await retrieveExploration(
        { query, ctx, ...(options?.scope === undefined ? {} : { scope: options.scope }) },
        { structural, textual, lazyIndex: true, lazyIndexMs: 20_000 },
      );
      const latencyMs = performance.now() - started;
      const text = formatExploreResult(result);
      return {
        arm: "C",
        items: exploreItems(result),
        text,
        bytes: Buffer.byteLength(text, "utf8"),
        estimatedTokens: result.coverage.estimatedTokens,
        latencyMs,
        candidates: result.groups.reduce((sum, group) => sum + group.items.length, 0),
        failures: result.coverage.limits,
        note: `outcome: ${result.outcome}; intent: ${result.intent.shape}/${result.intent.mode}${
          result.intent.ambiguous === true ? " (ambiguous)" : ""
        }`,
      };
    },
    async close(): Promise<void> {
      await structural.close();
      await textual.close();
    },
  };
}

/** True when an arm returned no evidence at all: the abstention answer for a no-gold query. */
export function abstained(output: ArmOutput): boolean {
  return output.items.length === 0;
}
