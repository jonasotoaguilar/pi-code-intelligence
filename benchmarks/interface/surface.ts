/**
 * The model-free half of the interface instrument: a fixed prompt set crossed with tool-surface
 * variants, reported as the first tool the surface steers toward, at zero API cost.
 *
 * Why this exists. The paid microbench (`runner.ts`) is the only thing that can say what a model
 * actually calls, and its one alternative returned zero cells, so it could not answer whether a
 * tool **name**, a **description** or a **`promptGuidelines`** bullet changes the first choice
 * ([S1](../../odd/tasks/tool-surface.md), [S7](../../odd/tasks/tool-surface.md)). This module
 * makes that question measurable without a model, deterministically, in CI:
 *
 * - the declarations are captured from the real host (`capture.ts`), so a variant's words are the
 *   words the model would be given, not a copy in a test fixture;
 * - the choice is a pure lexical score over the declarations a variant delivers, so it is
 *   reproducible and its whole rule is in this file: a token in the tool's **name** counts
 *   {@link NAME_WEIGHT}, a token in its description or its guidelines counts
 *   {@link TEXT_WEIGHT}, and the highest total wins with declaration order as the tie-break.
 *
 * It is a proxy, not a model, and the report says so: it measures whether the *interface signal*
 * moves, which is the precondition for a paid run being worth its budget. A variant whose words do
 * not move the proxy is not expected to move a model either; a variant that does move it still
 * needs the paid instrument before any claim about a model is made.
 */

import { TASKS } from "../agents/corpus/tasks.ts";
import { variantById, variantLaunch } from "./variants.ts";

/** One tool declaration as the host delivers it to the model. */
export interface SurfaceDeclaration {
  readonly name: string;
  readonly description: string;
  /** The `promptGuidelines` bullets the host resolved for this tool; empty when it has none. */
  readonly promptGuidelines: readonly string[];
}

/**
 * One tool-surface variant. It names what is different about the surface, not a model behaviour:
 *
 * - `P0` native: the host's own words, the baseline;
 * - `P1` description: `read` and `grep` re-described through the `prepareLoadout` seam;
 * - `P2` guidelines: one additional tool carrying a `promptSnippet` and `promptGuidelines`, which
 *   is the shape S7 allows (per-tool bullets, at most three, naming the tool).
 */
export interface SurfaceVariant {
  readonly id: SurfaceVariantId;
  readonly title: string;
  readonly summary: string;
}

export type SurfaceVariantId = "P0" | "P1" | "P2";

/** The tool the guideline variant adds; it does not reuse or rename a native tool (S6). */
export const EXPLORE_SURFACE_TOOL = "explore";

/** The benchmark-only extension that declares {@link EXPLORE_SURFACE_TOOL}. */
export const EXPLORE_SURFACE_EXTENSION = "benchmarks/interface/extensions/interface-explore.ts";

/**
 * The words of the guideline variant. `S1`'s measured defect is that the structural engine is only
 * reached through a name the model already calls, and `S7`'s is that a global prompt block bought
 * nothing; so this variant changes exactly the per-tool channels S7 keeps: the declaration's
 * description, its prompt snippet and at most three bullets, each naming the tool.
 */
export const EXPLORE_SURFACE = {
  description:
    "Answer structural questions a pattern cannot express: who calls a symbol, what a change affects, how a request flows across modules, and the complete set of matches.",
  promptSnippet:
    "explore: callers, impact of a change, request flow and complete sets — use it when grep cannot express the question",
  promptGuidelines: [
    "Use `explore` for the callers of a symbol and for the files a change affects; use grep for a pattern you can already write.",
    "Use `explore` for how a request flows across modules, and for a complete set rather than a first page of matches.",
    "`explore` takes no text pattern: for a literal or a regex, grep is the tool.",
  ],
} as const;

export const SURFACE_VARIANTS: readonly SurfaceVariant[] = [
  {
    id: "P0",
    title: "native",
    summary: "The host's own declarations: no extension, nothing rewritten. The baseline.",
  },
  {
    id: "P1",
    title: "description",
    summary: "`read` and `grep` keep their schema and execution; only their declared words change.",
  },
  {
    id: "P2",
    title: "guidelines",
    summary:
      "One added tool with a prompt snippet and at most three guidelines, each naming it (S7's shape).",
  },
];

export function surfaceById(id: string): SurfaceVariant {
  const variant = SURFACE_VARIANTS.find((candidate) => candidate.id === id);
  if (variant === undefined) {
    throw new Error(`unknown surface variant ${id}; known: ${SURFACE_VARIANTS.map((c) => c.id).join(", ")}`);
  }
  return variant;
}

/** Extra launch arguments a surface variant needs: `-e` entry points and tools to make active. */
export interface SurfaceLaunch {
  readonly extensions: readonly string[];
  readonly tools: readonly string[];
}

/**
 * What the host must be launched with for this variant to be delivered.
 *
 * `P1` deliberately reuses `variantLaunch` for the microbench's `I1`, so the words the paid run
 * would use and the words this probe measures cannot drift apart: there is one launch rule for the
 * description seam, and `surface.test.ts` proves it reaches the request the model is given.
 */
export function surfaceLaunch(variant: SurfaceVariant, packageRoot: string): SurfaceLaunch {
  switch (variant.id) {
    case "P0":
      return { extensions: [], tools: [] };
    case "P1":
      return variantLaunch(variantById("I1"), packageRoot);
    case "P2":
      return {
        extensions: [`${packageRoot}/${EXPLORE_SURFACE_EXTENSION}`],
        tools: [EXPLORE_SURFACE_TOOL],
      };
  }
}

// --- the fixed prompt set ----------------------------------------------------

/** One probe prompt: a real corpus task, verbatim. */
export interface ProbePrompt {
  readonly id: string;
  readonly title: string;
  readonly text: string;
}

/**
 * The fixed prompt set: every corpus task except the held-out ones, in corpus order.
 *
 * Verbatim, because a prompt edited for this probe would measure the edit. The holdouts are left
 * out for the reason the corpus marks them: an arm under test is not chosen by looking at them,
 * and this probe is such an arm.
 */
export const PROBE_PROMPTS: readonly ProbePrompt[] = TASKS.filter(
  (task) => !task.id.startsWith("holdout-"),
).map((task) => ({ id: task.id, title: task.title, text: task.prompt }));

// --- the selection rule ------------------------------------------------------

/** Weight of a token that appears in the tool's name. */
export const NAME_WEIGHT = 3;
/** Weight of a token that appears in the tool's description or its guidelines. */
export const TEXT_WEIGHT = 1;

/**
 * Words that appear in every prompt or every declaration and therefore cannot discriminate.
 * Short tokens are dropped for the same reason, not because they are unimportant.
 */
const STOP_WORDS = new Set([
  "the", "and", "for", "that", "with", "from", "into", "its", "are", "was", "were", "not",
  "any", "all", "one", "you", "your", "only", "inside", "work", "working", "repository", "file",
  "files", "use", "when", "what", "who", "how", "can", "does", "them", "then", "than", "this",
  "there", "each", "every", "must", "may", "should", "will", "would", "also",
]);

const SUFFIXES = ["ing", "ers", "er", "es", "ed", "s"] as const;

/** Crude, deterministic suffix folding so `callers`, `calls` and `calling` are one token. */
function fold(token: string): string {
  for (const suffix of SUFFIXES) {
    if (token.length - suffix.length >= 3 && token.endsWith(suffix)) {
      return token.slice(0, token.length - suffix.length);
    }
  }
  return token;
}

function tokensOf(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOP_WORDS.has(raw)) {
      continue;
    }
    tokens.add(fold(raw));
  }
  return tokens;
}

export interface SelectionScore {
  readonly tool: string;
  readonly score: number;
}

export interface FirstToolChoice {
  readonly tool: string;
  /** Every declaration's score, in declaration order, so a report can show the margin. */
  readonly scores: readonly SelectionScore[];
}

/**
 * The first tool a surface steers a prompt toward: highest lexical score, declaration order breaks
 * a tie. The whole rule is here on purpose — a probe whose rule is hidden cannot be argued with.
 */
export function selectFirstTool(
  prompt: string,
  declarations: readonly SurfaceDeclaration[],
): FirstToolChoice {
  if (declarations.length === 0) {
    throw new Error("the surface declares no tool, so no first choice exists");
  }
  const promptTokens = tokensOf(prompt);
  const scores: SelectionScore[] = declarations.map((declaration) => {
    const nameTokens = tokensOf(declaration.name);
    const textTokens = tokensOf([declaration.description, ...declaration.promptGuidelines].join(" "));
    let score = 0;
    for (const token of promptTokens) {
      if (nameTokens.has(token)) {
        score += NAME_WEIGHT;
      }
      if (textTokens.has(token)) {
        score += TEXT_WEIGHT;
      }
    }
    return { tool: declaration.name, score };
  });
  let best = scores[0] as SelectionScore;
  for (const candidate of scores) {
    if (candidate.score > best.score) {
      best = candidate;
    }
  }
  return { tool: best.tool, scores };
}

// --- the report --------------------------------------------------------------

/** One surface as the host delivered it, read from a real request (`capture.ts`). */
export interface SurfaceCapture {
  readonly variantId: SurfaceVariantId;
  readonly declarations: readonly SurfaceDeclaration[];
  /** The leading system prompt the request carried, where a `promptGuidelines` bullet lands. */
  readonly systemPrompt: string;
  readonly hostVersion: string;
}

export interface ProbeCell {
  readonly promptId: string;
  readonly variantId: SurfaceVariantId;
  readonly tool: string;
  readonly scores: readonly SelectionScore[];
}

export interface ProbeReport {
  readonly prompts: readonly ProbePrompt[];
  readonly variants: readonly { id: SurfaceVariantId; title: string; tools: readonly string[] }[];
  readonly cells: readonly ProbeCell[];
  /** Per variant, how often each tool was the first choice. One count per prompt. */
  readonly counts: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

/**
 * One cell per prompt and variant. A variant with no capture, or two captures for one variant, is
 * an error: a missing column would otherwise read as a variant that never changed anything.
 */
export function buildProbeReport(
  prompts: readonly ProbePrompt[],
  captures: readonly SurfaceCapture[],
): ProbeReport {
  const byVariant = new Map<SurfaceVariantId, SurfaceCapture>();
  for (const capture of captures) {
    if (byVariant.has(capture.variantId)) {
      throw new Error(`surface variant ${capture.variantId} was captured twice`);
    }
    byVariant.set(capture.variantId, capture);
  }
  if (byVariant.size !== captures.length) {
    throw new Error("surface captures do not have distinct variant ids");
  }

  const variants = [...byVariant.values()].map((capture) => {
    const declared = SURFACE_VARIANTS.find((variant) => variant.id === capture.variantId);
    return {
      id: capture.variantId,
      title: declared?.title ?? capture.variantId,
      tools: capture.declarations.map((declaration) => declaration.name),
    };
  });

  const cells: ProbeCell[] = [];
  const counts: Record<string, Record<string, number>> = {};
  for (const variant of variants) {
    const capture = byVariant.get(variant.id) as SurfaceCapture;
    const variantCounts: Record<string, number> = {};
    for (const prompt of prompts) {
      const choice = selectFirstTool(prompt.text, capture.declarations);
      cells.push({
        promptId: prompt.id,
        variantId: variant.id,
        tool: choice.tool,
        scores: choice.scores,
      });
      variantCounts[choice.tool] = (variantCounts[choice.tool] ?? 0) + 1;
    }
    counts[variant.id] = variantCounts;
  }

  return { prompts, variants, cells, counts };
}

/** The human-readable report: the counts first, then one line per prompt across the variants. */
export function formatProbeReport(report: ProbeReport): string[] {
  const cellCount = report.cells.length;
  const lines = [
    `interface selection probe: ${String(report.prompts.length)} prompts x ${String(report.variants.length)} variants = ${String(cellCount)} cells; lexical proxy, no model, no API cost`,
  ];
  for (const variant of report.variants) {
    const counts = report.counts[variant.id] ?? {};
    const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const summary = ranked.map(([tool, count]) => `${tool} ${String(count)}`).join(", ");
    lines.push(`${variant.id} ${variant.title}: ${summary.length === 0 ? "(no cell)" : summary}`);
  }
  lines.push("first tool per prompt:");
  for (const prompt of report.prompts) {
    const byVariant = report.variants.map((variant) => {
      const cell = report.cells.find(
        (candidate) => candidate.promptId === prompt.id && candidate.variantId === variant.id,
      );
      return `${variant.id}=${cell?.tool ?? "?"}`;
    });
    lines.push(`  ${prompt.id}: ${byVariant.join(" ")}`);
  }
  return lines;
}
