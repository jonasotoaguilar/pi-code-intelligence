/**
 * Bounded, additive prompt composition.
 *
 * Sections are appended in one fixed order (global, role, model profile) to one namespaced
 * system-prompt section, and an optional evidence block is appended after all of them. The
 * composer never rewrites the host's own prompt text, never rewrites a section it already
 * composed, never includes a timestamp or identifier, and never lets a missing or oversized asset
 * fail the turn: each degradation is reported and the remaining sections still apply.
 *
 * Guidance clauses naming a disabled feature or an inactive tool are left out, so the composed
 * text never advertises something the role cannot call. The surviving text is kept verbatim. The
 * evidence block is not guidance: it is filtered by nothing, because a location that happens to
 * contain a tool name is still the location the task asked about.
 */

import type { ModelProfileResolution } from "./models.ts";
import type { RoleResolution } from "./roles.ts";

export type PromptSectionName = "global" | "role" | "model";

/** Report name of the trailing evidence block; it is not a guidance section. */
export const EVIDENCE_SECTION_NAME = "prefetch";
export type ComposedSectionName = PromptSectionName | typeof EVIDENCE_SECTION_NAME;

/** Fixed appending order; the first section is the most general. */
export const SECTION_ORDER = ["global", "role", "model"] as const satisfies readonly PromptSectionName[];

/** Stable identifier of the one system-prompt section this package owns. */
export const PROMPT_SECTION_ID = "pi_code_intelligence";

/**
 * Provisional per-section byte bounds. The configuration schema has no prompt-size field yet, so
 * the task Log records these numbers as TBD rather than as evidence-backed limits.
 */
export const MAX_PROMPT_SECTION_BYTES: Readonly<Record<PromptSectionName, number>> = {
  global: 4096,
  role: 4096,
  model: 2048,
};

/**
 * Hard bound of the trailing evidence block. It is deliberately larger than the prefetch arm's own
 * byte cap (`lib/intelligence/prefetch/caps.ts`), so the block that arm renders always fits: this
 * bound only stops a caller that hands the composer something larger.
 */
export const MAX_EVIDENCE_SECTION_BYTES = 2048;

export type SectionAsset =
  | { status: "loaded"; text: string }
  | { status: "missing" | "unreadable" | "skipped"; reason: string };

export interface PromptCapabilities {
  features: Readonly<Record<string, boolean>>;
  tools: readonly string[];
}

export interface ComposeInput {
  sections: Partial<Record<PromptSectionName, SectionAsset>>;
  /**
   * A trailing block appended after every guidance section, in the one fixed order above. It is
   * never reordered and never merged into a guidance section, so the guidance bytes stay a prefix.
   */
  evidence?: SectionAsset;
  capabilities: PromptCapabilities;
}

export interface ComposeSectionReport {
  name: ComposedSectionName;
  status: "applied" | "omitted";
  /** Bytes actually appended, or the filtered size of an oversized section that was omitted. */
  bytes: number;
  reason?: string;
  omittedClauses?: number;
}

export interface PromptComposition {
  content: string;
  sections: ComposeSectionReport[];
  totalBytes: number;
  applied: boolean;
}

interface FeatureTerm {
  name: string;
  pattern: RegExp;
  /** A feature-backed tool also has to be active in the host. */
  tool?: string;
}

const FEATURE_TERMS: readonly FeatureTerm[] = [
  { name: "explore", pattern: /\bexplore\b/, tool: "explore" },
  { name: "recall", pattern: /\brecall\b/, tool: "recall" },
  { name: "prefetch", pattern: /\bprefetch(?:ed|ing)?\b/ },
  { name: "knowledgeRetrieval", pattern: /\bknowledge retrieval\b/ },
  { name: "outputShaping", pattern: /\boutput shaping\b/ },
];

/** Lowercase tool identifiers only: a capitalised sentence-initial verb is not a tool reference. */
const TOOL_TERMS = ["read", "grep", "bash", "edit", "write", "find", "ls"] as const;

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function clauseAllowed(clause: string, capabilities: PromptCapabilities): boolean {
  for (const term of FEATURE_TERMS) {
    if (!term.pattern.test(clause)) {
      continue;
    }
    if (capabilities.features[term.name] !== true) {
      return false;
    }
    if (term.tool !== undefined && !capabilities.tools.includes(term.tool)) {
      return false;
    }
  }
  for (const tool of TOOL_TERMS) {
    if (new RegExp(`\\b${tool}\\b`).test(clause) && !capabilities.tools.includes(tool)) {
      return false;
    }
  }
  return true;
}

/** Keeps the original bytes when nothing is dropped, so a fully active configuration is verbatim. */
function filterGuidance(text: string, capabilities: PromptCapabilities): { text: string; omitted: number } {
  const clauses = text.split(/(?<=[.!?])\s+/);
  const kept = clauses.filter((clause) => clauseAllowed(clause, capabilities));
  if (kept.length === clauses.length) {
    return { text, omitted: 0 };
  }
  const filtered = kept.join(" ").trim();
  return { text: filtered, omitted: clauses.length - kept.length };
}

export function composePromptSections(input: ComposeInput): PromptComposition {
  const texts: string[] = [];
  const reports: ComposeSectionReport[] = [];

  for (const name of SECTION_ORDER) {
    const asset = input.sections[name];
    if (asset === undefined) {
      reports.push({ name, status: "omitted", bytes: 0, reason: "section not requested" });
      continue;
    }
    if (asset.status !== "loaded") {
      reports.push({ name, status: "omitted", bytes: 0, reason: asset.reason });
      continue;
    }

    const filtered = filterGuidance(asset.text, input.capabilities);
    const bytes = byteLength(filtered.text);
    const bound = MAX_PROMPT_SECTION_BYTES[name];
    if (filtered.text.length === 0) {
      reports.push({
        name,
        status: "omitted",
        bytes: 0,
        reason: "no clause applies to the active tools and features",
        omittedClauses: filtered.omitted,
      });
      continue;
    }
    if (bytes > bound) {
      reports.push({
        name,
        status: "omitted",
        bytes,
        reason: `section exceeds the ${bound}-byte section bound`,
        omittedClauses: filtered.omitted,
      });
      continue;
    }

    texts.push(filtered.text);
    reports.push({ name, status: "applied", bytes, omittedClauses: filtered.omitted });
  }

  const evidence = input.evidence;
  if (evidence !== undefined) {
    if (evidence.status !== "loaded") {
      reports.push({ name: EVIDENCE_SECTION_NAME, status: "omitted", bytes: 0, reason: evidence.reason });
    } else {
      const bytes = byteLength(evidence.text);
      if (evidence.text.length === 0) {
        reports.push({ name: EVIDENCE_SECTION_NAME, status: "omitted", bytes: 0, reason: "no evidence to append" });
      } else if (bytes > MAX_EVIDENCE_SECTION_BYTES) {
        reports.push({
          name: EVIDENCE_SECTION_NAME,
          status: "omitted",
          bytes,
          reason: `evidence exceeds the ${MAX_EVIDENCE_SECTION_BYTES}-byte section bound`,
        });
      } else {
        texts.push(evidence.text);
        reports.push({ name: EVIDENCE_SECTION_NAME, status: "applied", bytes });
      }
    }
  }

  const content = texts.join("\n\n");
  return { content, sections: reports, totalBytes: byteLength(content), applied: content.length > 0 };
}

export type PromptSkipReason = "forced-prompt";

export interface PromptDiagnostics {
  /** Stable identifier of the section this package composes. */
  sectionId: string;
  /** Whether this call changed the host's section map. */
  changed: boolean;
  /** Whether any section was included. */
  applied: boolean;
  skipped?: PromptSkipReason;
  role: RoleResolution;
  modelProfile: ModelProfileResolution;
  sections: ComposeSectionReport[];
  totalBytes: number;
}

export interface BuildDiagnosticsInput {
  composition: PromptComposition;
  changed: boolean;
  role: RoleResolution;
  modelProfile: ModelProfileResolution;
  skipped?: PromptSkipReason;
}

export function buildPromptDiagnostics(input: BuildDiagnosticsInput): PromptDiagnostics {
  return {
    sectionId: PROMPT_SECTION_ID,
    changed: input.changed,
    applied: input.composition.applied,
    ...(input.skipped === undefined ? {} : { skipped: input.skipped }),
    role: input.role,
    modelProfile: input.modelProfile,
    sections: input.composition.sections,
    totalBytes: input.composition.totalBytes,
  };
}

/** Reports sizes, role, profile and reasons only; never the composed prompt text. */
export function formatPromptDiagnostics(diagnostics: PromptDiagnostics): string {
  const applied = diagnostics.sections.filter((section) => section.status === "applied").length;
  const lines = [
    `section: ${diagnostics.sectionId}`,
    diagnostics.skipped === undefined
      ? `prompt composition: applied ${applied} sections (${diagnostics.totalBytes} bytes)`
      : `prompt composition: skipped (${diagnostics.skipped})`,
    `role: ${diagnostics.role.role} (${diagnostics.role.source})`,
    `role reason: ${diagnostics.role.reason}`,
    `model profile: ${diagnostics.modelProfile.profile} (${diagnostics.modelProfile.source})`,
    `model profile reason: ${diagnostics.modelProfile.reason}`,
    "sections:",
  ];
  for (const section of diagnostics.sections) {
    const reason = section.reason === undefined ? "" : ` (${section.reason})`;
    lines.push(`  ${section.name}: ${section.status} ${section.bytes} bytes${reason}`);
  }
  return lines.join("\n");
}
