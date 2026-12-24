/**
 * Retrieval adapter for Test Intelligence: a pure labelling layer over
 * already-collected retrieval candidates / evidence items. It changes no
 * tool, runs nothing, and mutates nothing — it enriches candidates with
 * semantic test roles, framework, selection hints and impact annotations
 * derived from a caller-supplied Test Intelligence model, or, when no model
 * is supplied, from path/name signals alone (honestly marked partial).
 *
 * Output records are reusable evidence records: deterministic ids, labelled
 * provenance/confidence, explicit partialness and limits, so a later stage
 * can cite or re-check them without re-running classification.
 */

import type { Evidence } from "../../../contracts/evidence.ts";
import {
  classifyTestIntelligenceFiles,
  classifyTestSymbol,
  runnerHintFor,
  type TestEntity,
  type TestFramework,
  type TestImpactResult,
  type TestIntelligenceFileInput,
  type TestIntelligenceModel,
  type TestSemanticRole,
  type TestSelectionMetadata,
} from "../../code-intelligence/test-intelligence.ts";
import type { Candidate } from "./candidates.ts";

export type TestCandidateLabelSource = "model" | "signals";

export interface TestCandidateLabel {
  readonly id: string;
  readonly path: string;
  readonly symbol?: string;
  readonly role: TestSemanticRole;
  readonly framework: TestFramework;
  readonly confidence: "high" | "medium" | "low";
  readonly source: TestCandidateLabelSource;
  readonly provenance: string;
  readonly partial: boolean;
  readonly limits: readonly string[];
  readonly selection?: TestSelectionMetadata;
  /** Present when an impact result was supplied and this candidate is in it. */
  readonly impacted?: boolean;
  readonly impactDistance?: number;
}

export interface TestIntelligenceEvidenceRecord {
  readonly id: string;
  readonly kind: "test-intelligence-label";
  readonly path: string;
  readonly symbol?: string;
  readonly role: TestSemanticRole;
  readonly framework: TestFramework;
  readonly confidence: "high" | "medium" | "low";
  readonly provenance: string;
  readonly completeness: "partial" | "complete-within-scope";
  readonly partial: boolean;
  readonly limits: readonly string[];
  readonly selection?: TestSelectionMetadata;
}

type ModelOrFiles = TestIntelligenceModel | readonly TestIntelligenceFileInput[] | undefined;

function isModel(value: ModelOrFiles): value is TestIntelligenceModel {
  return value !== undefined && !Array.isArray(value) && "entities" in (value as object);
}

function bare(symbol: string | undefined): string | undefined {
  if (symbol === undefined) return undefined;
  const parts = symbol.split(/\.|::/).filter((p) => p.length > 0);
  return parts[parts.length - 1];
}

function entityFor(model: TestIntelligenceModel, path: string, symbol: string | undefined): TestEntity | undefined {
  const bareSymbol = bare(symbol);
  if (bareSymbol !== undefined) {
    const exact = model.entities.find((e) => e.path === path && e.name === bareSymbol);
    if (exact) return exact;
    const byName = model.entities.filter((e) => e.name === bareSymbol);
    if (byName.length === 1) return byName[0];
  }
  return undefined;
}

interface LabelContext {
  readonly model?: TestIntelligenceModel;
  readonly impact?: TestImpactResult;
}

function labelOne(
  id: string,
  path: string,
  symbol: string | undefined,
  kind: string | undefined,
  signature: string | undefined,
  ctx: LabelContext,
): TestCandidateLabel {
  const limits: string[] = [];
  let role: TestSemanticRole;
  let framework: TestFramework;
  let confidence: "high" | "medium" | "low";
  let source: TestCandidateLabelSource;
  let provenance: string;
  let partial: boolean;
  let selection: TestSelectionMetadata | undefined;

  const entity = ctx.model ? entityFor(ctx.model, path, symbol) : undefined;
  if (ctx.model && entity) {
    role = entity.role;
    framework = entity.framework;
    confidence = entity.confidence;
    source = "model";
    provenance = "test-intelligence:model";
    partial = ctx.model.partial;
    selection = {
      framework: entity.framework,
      runnerHint: runnerHintFor(entity.framework, undefined, ctx.model.configMarkers),
      execution: "not-executed",
      pattern: entity.role === "test_case" ? entity.name : entity.path,
    };
    limits.push(...ctx.model.limits);
  } else {
    if (ctx.model) limits.push(`no Test Intelligence entity for ${path}${symbol ? `#${bare(symbol)}` : ""}; labelled from signals`);
    else limits.push("no CIE facts supplied; labelled from path/name signals only");
    const cls = classifyTestSymbol({ path, name: symbol ?? null, kind, signature });
    role = cls.role;
    framework = cls.framework;
    confidence = cls.confidence;
    source = "signals";
    provenance = "test-intelligence:signals";
    partial = true;
  }

  let impacted: boolean | undefined;
  let impactDistance: number | undefined;
  if (ctx.impact) {
    const bareSymbol = bare(symbol);
    const hit = ctx.impact.candidates.find((c) =>
      c.path === path && (bareSymbol === undefined || c.name === bareSymbol));
    impacted = hit !== undefined;
    impactDistance = hit?.distance;
    if (hit) {
      selection = hit.selection;
    }
    partial = partial || ctx.impact.partial;
  }

  return {
    id,
    path,
    ...(symbol !== undefined ? { symbol } : {}),
    role,
    framework,
    confidence,
    source,
    provenance,
    partial,
    limits: [...new Set(limits)],
    ...(selection !== undefined ? { selection } : {}),
    ...(impacted !== undefined ? { impacted } : {}),
    ...(impactDistance !== undefined ? { impactDistance } : {}),
  };
}

export interface EnrichTestCandidatesOptions {
  readonly impact?: TestImpactResult;
}

/**
 * Labels retrieval candidates with semantic test roles. `modelOrFiles` may be
 * a classified Test Intelligence model or raw file facts to classify now;
 * when omitted, labels come from path/name signals and are partial.
 */
export function enrichTestCandidates(
  candidates: readonly Candidate[],
  modelOrFiles?: ModelOrFiles,
  options: EnrichTestCandidatesOptions = {},
): readonly TestCandidateLabel[] {
  const model: TestIntelligenceModel | undefined = modelOrFiles === undefined
    ? undefined
    : isModel(modelOrFiles)
      ? modelOrFiles
      : classifyTestIntelligenceFiles(modelOrFiles);
  const ctx: LabelContext = {
    ...(model ? { model } : {}),
    ...(options.impact ? { impact: options.impact } : {}),
  };
  return candidates.map((c) => labelOne(c.id, c.relativePath, c.symbol, c.symbolKind, c.signature, ctx));
}

/** Labels contract evidence items by their first ref path and symbol/name. */
export function enrichTestEvidence(
  items: readonly Evidence[],
  modelOrFiles?: ModelOrFiles,
  options: EnrichTestCandidatesOptions = {},
): readonly TestCandidateLabel[] {
  const model: TestIntelligenceModel | undefined = modelOrFiles === undefined
    ? undefined
    : isModel(modelOrFiles)
      ? modelOrFiles
      : classifyTestIntelligenceFiles(modelOrFiles);
  const ctx: LabelContext = {
    ...(model ? { model } : {}),
    ...(options.impact ? { impact: options.impact } : {}),
  };
  return items.map((item) => {
    const ref = item.refs[0];
    const symbol = item.kind === "symbol" ? item.name : ref?.symbol;
    const kind = item.kind === "symbol" ? item.symbolKind : undefined;
    const signature = item.kind === "symbol" ? item.signature : undefined;
    return labelOne(item.id, ref?.relativePath ?? "", symbol, kind, signature, ctx);
  });
}

/** Converts labels into deterministic, reusable evidence records. */
export function testIntelligenceEvidenceRecords(
  labels: readonly TestCandidateLabel[],
): readonly TestIntelligenceEvidenceRecord[] {
  return labels.map((label) => ({
    id: `test-intelligence:${label.id}`,
    kind: "test-intelligence-label" as const,
    path: label.path,
    ...(label.symbol !== undefined ? { symbol: label.symbol } : {}),
    role: label.role,
    framework: label.framework,
    confidence: label.confidence,
    provenance: label.provenance,
    completeness: label.partial ? ("partial" as const) : ("complete-within-scope" as const),
    partial: label.partial,
    limits: label.limits,
    ...(label.selection !== undefined ? { selection: label.selection } : {}),
  }));
}
