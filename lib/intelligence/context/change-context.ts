/**
 * Structural change context (ADR-0019 T4, P4): Git's textual diff stays
 * authoritative; CIE facts at the compared sides *enrich* it with
 * added/removed/modified/renamed symbol candidates and dependency/test
 * candidates. Structural ≠ semantic: moves/renames are labelled structural,
 * behaviour equivalence and coverage are never claimed, and where CIE
 * facts or tier do not support a structural view the file falls back
 * honestly to a labelled textual view with no symbol-identity claims.
 *
 * No shell/network/storage here: git results arrive through the existing
 * `ProjectContextProvider.diffSummary` port (fixed argv, validated refs),
 * and CIE facts/relations arrive through the injected `StructuralFactsProvider`.
 * Symbol *renames* within a file are only ever rename candidates (same kind,
 * signature equal modulo the declared name) — never asserted renames.
 */

import { comparePaths } from "../../providers/knowledge/policy.ts";
import type { SyntaxDeclaration, SyntaxFileFacts } from "../../code-intelligence/syntax.ts";
import { isTestPath } from "../../code-intelligence/query.ts";
import type {
  ChangedFile,
  ProjectContextOutcome,
  ProjectContextProvider,
  ProjectFailureOutcome,
} from "./project.ts";
import { isSafeRef, validateRepoPath } from "./project.ts";
import type { DiffLanguageTier } from "./project-wiring.ts";

/* -------------------------------------------------------------------------- */
/* Injected CIE facts / relations                                             */
/* -------------------------------------------------------------------------- */

export type DependentRelation = "importer" | "test-candidate" | "caller" | "exporter";

export interface DependentRef {
  readonly file: string;
  readonly relation: DependentRelation;
  readonly exportedName?: string;
  readonly provenance: string;
}

export interface StructuralFactsProvider {
  readonly beforeByPath?: ReadonlyMap<string, SyntaxFileFacts>;
  readonly afterByPath?: ReadonlyMap<string, SyntaxFileFacts>;
  /** Async per-path facts (provider form); takes precedence over the maps when present. */
  readonly factsAt?: (
    side: "before" | "after",
    path: string,
  ) => SyntaxFileFacts | null | undefined | Promise<SyntaxFileFacts | null | undefined>;
  readonly tierForPath?: (path: string) => DiffLanguageTier;
  /** CIE relation query (importers/tests/callers). May throw — callers degrade to a named limit. */
  readonly dependentsOf?: (
    input: { readonly path: string; readonly exportedName?: string },
  ) => readonly DependentRef[] | Promise<readonly DependentRef[]>;
}

/* -------------------------------------------------------------------------- */
/* Structural diff types                                                      */
/* -------------------------------------------------------------------------- */

export interface SymbolRef {
  readonly name: string;
  readonly kind: string;
  readonly signature: string;
}

export interface StructuralFileChange {
  readonly path: string;
  readonly previousPath?: string;
  readonly fileChange: "added" | "modified" | "deleted" | "renamed" | "copied" | "typechange" | "unmerged" | "unknown";
  readonly mode: "structural" | "textual-fallback";
  readonly languageTier: DiffLanguageTier;
  readonly coverage: "before+after" | "after-only" | "before-only" | "metadata-only";
  readonly addedSymbols: readonly SymbolRef[];
  readonly removedSymbols: readonly SymbolRef[];
  readonly modifiedSymbols: readonly SymbolRef[];
  readonly keptSymbols: readonly SymbolRef[];
  readonly renamedSymbolCandidates: readonly { readonly from: string; readonly to: string; readonly kind: string }[];
  readonly affectedDependents: readonly DependentRef[];
  readonly candidateTests: readonly string[];
  readonly limits: readonly string[];
  readonly provenance: string;
}

export interface ChangeContextValue {
  readonly status: "changed" | "no-changes";
  readonly baseLabel?: string;
  readonly headLabel?: string;
  readonly files: readonly StructuralFileChange[];
  readonly candidateTests: readonly string[];
  readonly affectedFiles: readonly string[];
  readonly limits: readonly string[];
  readonly summary: {
    readonly totalFiles: number;
    readonly structuralFiles: number;
    readonly textualFallbackFiles: number;
    readonly addedSymbols: number;
    readonly removedSymbols: number;
    readonly modifiedSymbols: number;
    readonly renamedFiles: number;
  };
}

export type ChangeContextOutcome =
  | { readonly status: "ok"; readonly value: ChangeContextValue }
  | { readonly status: "partial"; readonly value: ChangeContextValue; readonly limits: readonly string[] }
  | { readonly status: "no-matches"; readonly value: ChangeContextValue }
  | { readonly status: "invalid-ref"; readonly detail: string; readonly ref?: string }
  | ProjectFailureOutcome;

function declKey(d: SyntaxDeclaration): string | undefined {
  return d.name === null || d.name === "" ? undefined : `${d.kind}:${d.name}`;
}

function toRef(d: SyntaxDeclaration): SymbolRef {
  return { name: d.name as string, kind: d.kind, signature: (d.signature || d.text || "").trim().slice(0, 200) };
}

/** Signature with the declared name blanked, for conservative rename-candidate matching. */
function signatureModuloName(d: SyntaxDeclaration): string {
  const sig = (d.signature || d.text || "").trim();
  if (d.name === null) return sig;
  return sig.split(d.name).join("¤").replace(/\s+/g, " ");
}

function declMap(facts: SyntaxFileFacts | null | undefined): Map<string, SyntaxDeclaration> {
  const map = new Map<string, SyntaxDeclaration>();
  if (facts === null || facts === undefined) return map;
  for (const d of facts.declarations) {
    const key = declKey(d);
    if (key !== undefined && !map.has(key)) map.set(key, d);
  }
  return map;
}

const SUPPORTED_TIERS: ReadonlySet<DiffLanguageTier> = new Set(["verified-syntax", "delegated-AST"]);

/**
 * Pure structural comparison over git changed-file results + injected CIE
 * facts. Deterministic output (sorted by path, then symbol name); every cap
 * and fallback is named in `limits`.
 */
export function compareStructuralChanges(
  changedIn: readonly ChangedFile[],
  options: {
    readonly facts?: StructuralFactsProvider;
    readonly baseLabel?: string;
    readonly headLabel?: string;
    readonly maxFiles?: number;
    readonly maxSymbolsPerFile?: number;
    readonly maxDependentsPerFile?: number;
  } = {},
): ChangeContextValue {
  const limits: string[] = [];
  const pushOnce = (l: string): void => { if (!limits.includes(l)) limits.push(l); };
  const maxFiles = Math.max(1, Math.floor(options.maxFiles ?? 200) || 200);
  const maxSymbols = Math.max(1, Math.floor(options.maxSymbolsPerFile ?? 50) || 50);
  const maxDependents = Math.max(0, Math.floor(options.maxDependentsPerFile ?? 20) || 0);
  const facts = options.facts ?? {};

  const changed = [...changedIn].sort((a, b) => comparePaths(a.path, b.path));
  if (changed.length > maxFiles) pushOnce(`max-files:${maxFiles}`);

  const files: StructuralFileChange[] = [];
  const candidateTestSet = new Set<string>();
  const affectedSet = new Set<string>();

  for (const file of changed.slice(0, maxFiles)) {
    const fileLimits: string[] = [];
    const beforeFacts = readFacts(facts.beforeByPath, file.previousPath ?? file.path);
    const afterFacts = readFacts(facts.afterByPath, file.path);
    const tier = facts.tierForPath?.(file.path) ?? "unknown";
    const tierSupported = SUPPORTED_TIERS.has(tier);
    const coverage: StructuralFileChange["coverage"] =
      beforeFacts !== null && afterFacts !== null ? "before+after"
      : afterFacts !== null ? "after-only"
      : beforeFacts !== null ? "before-only"
      : "metadata-only";
    const hasFacts = coverage !== "metadata-only";
    const structural = hasFacts && tierSupported;
    if (!structural) {
      fileLimits.push(
        hasFacts && !tierSupported
          ? `textual-fallback:${file.path}:tier-${tier}-does-not-support-symbol-identity`
          : `textual-fallback:${file.path}:no-cie-facts`,
      );
    }

    let added: SymbolRef[] = [];
    let removed: SymbolRef[] = [];
    let modified: SymbolRef[] = [];
    let kept: SymbolRef[] = [];
    let renamedCandidates: { from: string; to: string; kind: string }[] = [];

    if (structural) {
      const beforeMap = declMap(beforeFacts);
      const afterMap = declMap(afterFacts);
      const beforeKeys = new Set(beforeMap.keys());
      const afterKeys = new Set(afterMap.keys());
      for (const key of [...afterKeys].sort(comparePaths)) {
        const afterDecl = afterMap.get(key) as SyntaxDeclaration;
        const beforeDecl = beforeMap.get(key);
        if (beforeDecl === undefined) { added.push(toRef(afterDecl)); continue; }
        const sameSignature = signatureModuloName(beforeDecl) === signatureModuloName(afterDecl) && beforeDecl.signature === afterDecl.signature;
        const sameText = (beforeDecl.text || "").trim() === (afterDecl.text || "").trim();
        if (sameSignature && sameText) kept.push(toRef(afterDecl));
        else modified.push(toRef(afterDecl));
      }
      for (const key of [...beforeKeys].sort(comparePaths)) {
        if (!afterKeys.has(key)) removed.push(toRef(beforeMap.get(key) as SyntaxDeclaration));
      }
      // Rename candidates: exactly-matching signature-modulo-name, same kind,
      // unique on both sides. Labelled candidates only.
      const usedAdded = new Set<string>();
      for (const rem of removed) {
        const remDecl = [...beforeMap.values()].find((d) => d.name === rem.name && d.kind === rem.kind);
        if (remDecl === undefined) continue;
        const matches = added.filter((add) => {
          if (add.kind !== rem.kind || usedAdded.has(add.name)) return false;
          const addDecl = afterMap.get(`${add.kind}:${add.name}`);
          return addDecl !== undefined && signatureModuloName(addDecl) === signatureModuloName(remDecl);
        });
        if (matches.length === 1) {
          const match = matches[0] as SymbolRef;
          usedAdded.add(match.name);
          renamedCandidates.push({ from: rem.name, to: match.name, kind: rem.kind });
        }
      }
      if (added.length > maxSymbols || removed.length > maxSymbols || modified.length > maxSymbols || kept.length > maxSymbols) {
        fileLimits.push(`max-symbols-per-file:${maxSymbols}`);
        added = added.slice(0, maxSymbols);
        removed = removed.slice(0, maxSymbols);
        modified = modified.slice(0, maxSymbols);
        kept = kept.slice(0, maxSymbols);
      }
    }

    // Dependents / candidate tests (structural mode only; labelled candidates).
    let dependents: DependentRef[] = [];
    if (structural && facts.dependentsOf !== undefined) {
      try {
        const raw = facts.dependentsOf({ path: file.path });
        if (raw instanceof Promise) {
          fileLimits.push(`dependents-unavailable:${file.path}:async-provider-requires-compare`);
        } else {
          dependents = [...raw].sort((a, b) => comparePaths(a.file, b.file) || comparePaths(a.relation, b.relation));
          if (dependents.length > maxDependents) {
            fileLimits.push(`max-dependents-per-file:${maxDependents}`);
            dependents = dependents.slice(0, maxDependents);
          }
        }
      } catch {
        fileLimits.push(`dependents-unavailable:${file.path}`);
      }
    }
    const candidateTests = [...new Set([
      ...dependents.filter((d) => d.relation === "test-candidate").map((d) => d.file),
      ...dependents.filter((d) => isTestPath(d.file)).map((d) => d.file),
    ])].sort(comparePaths);
    for (const t of candidateTests) candidateTestSet.add(t);
    for (const d of dependents) affectedSet.add(d.file);
    for (const l of fileLimits) pushOnce(l);

    files.push({
      path: file.path,
      ...(file.previousPath === undefined ? {} : { previousPath: file.previousPath }),
      fileChange: file.status,
      mode: structural ? "structural" : "textual-fallback",
      languageTier: tier,
      coverage,
      addedSymbols: added,
      removedSymbols: removed,
      modifiedSymbols: modified,
      keptSymbols: kept,
      renamedSymbolCandidates: renamedCandidates,
      affectedDependents: dependents,
      candidateTests,
      limits: fileLimits,
      provenance: structural ? `cie-facts:${tier}` : `textual-diff:${tier}`,
    });
  }

  const value: ChangeContextValue = {
    status: files.length === 0 ? "no-changes" : "changed",
    ...(options.baseLabel === undefined ? {} : { baseLabel: options.baseLabel }),
    ...(options.headLabel === undefined ? {} : { headLabel: options.headLabel }),
    files,
    candidateTests: [...candidateTestSet].sort(comparePaths),
    affectedFiles: [...affectedSet].sort(comparePaths),
    limits,
    summary: {
      totalFiles: files.length,
      structuralFiles: files.filter((f) => f.mode === "structural").length,
      textualFallbackFiles: files.filter((f) => f.mode === "textual-fallback").length,
      addedSymbols: files.reduce((n, f) => n + f.addedSymbols.length, 0),
      removedSymbols: files.reduce((n, f) => n + f.removedSymbols.length, 0),
      modifiedSymbols: files.reduce((n, f) => n + f.modifiedSymbols.length, 0),
      renamedFiles: files.filter((f) => f.fileChange === "renamed" || f.fileChange === "copied").length,
    },
  };
  return value;
}

function readSyncFacts(map: ReadonlyMap<string, SyntaxFileFacts> | undefined, path: string): SyntaxFileFacts | null {
  return map?.get(path) ?? null;
}
function readFacts(map: ReadonlyMap<string, SyntaxFileFacts> | undefined, path: string): SyntaxFileFacts | null {
  return readSyncFacts(map, path);
}

/** Bounded rendering for prompt delivery; textual diff remains authoritative, equivalence never claimed. */
export function renderChangeContext(value: ChangeContextValue, options: { readonly maxBytes?: number } = {}): string {
  const maxBytes = Math.max(256, Math.min(16384, Math.floor(options.maxBytes ?? 4096) || 4096));
  const lines: string[] = [
    "Change context (Git textual diff remains authoritative; structural CIE enrichment only; structural ≠ semantic — behaviour equivalence and coverage are never claimed)",
  ];
  if (value.baseLabel !== undefined || value.headLabel !== undefined) {
    lines.push(`Comparison: ${value.baseLabel ?? "?"} → ${value.headLabel ?? "worktree"}`);
  }
  if (value.status === "no-changes") {
    lines.push("Changed files: none");
  } else {
    lines.push(`Changed files: ${value.summary.totalFiles} (${value.summary.structuralFiles} structural, ${value.summary.textualFallbackFiles} textual-fallback)`);
    for (const file of value.files) {
      const rename = file.previousPath === undefined ? "" : ` (renamed from ${file.previousPath}; structural rename)`;
      const parts: string[] = [];
      if (file.addedSymbols.length > 0) parts.push(`added[${file.addedSymbols.slice(0, 8).map((s) => `${s.kind}:${s.name}`).join(", ")}]`);
      if (file.removedSymbols.length > 0) parts.push(`removed[${file.removedSymbols.slice(0, 8).map((s) => `${s.kind}:${s.name}`).join(", ")}]`);
      if (file.modifiedSymbols.length > 0) parts.push(`modified[${file.modifiedSymbols.slice(0, 8).map((s) => `${s.kind}:${s.name}`).join(", ")}]`);
      if (file.renamedSymbolCandidates.length > 0) parts.push(`rename-candidates[${file.renamedSymbolCandidates.map((r) => `${r.from}→${r.to}`).join(", ")}]`);
      lines.push(`- ${file.path}${rename} (${file.fileChange}, ${file.mode}, tier ${file.languageTier}${parts.length > 0 ? `; ${parts.join("; ")}` : ""})`);
    }
  }
  if (value.candidateTests.length > 0) {
    lines.push(`Candidate tests (CIE relation candidates, not coverage): ${value.candidateTests.join(", ")}`);
  }
  if (value.limits.length > 0) lines.push(`Limits: ${value.limits.slice(0, 6).join("; ")}`);
  let text = lines.join("\n");
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    text = `${Buffer.from(text, "utf8").subarray(0, maxBytes - 24).toString("utf8")}\n…[truncated]`;
  }
  return text;
}

/* -------------------------------------------------------------------------- */
/* Provider over the existing git diff port                                   */
/* -------------------------------------------------------------------------- */

export interface ChangeCompareOptions {
  readonly ref?: string;
  readonly fromRef?: string;
  readonly toRef?: string;
  readonly paths?: readonly string[];
  /** Expected resolved hash of `fromRef` (or `ref`); a mismatch is labelled stale, never fresh. */
  readonly expectedFromHash?: string;
  readonly maxFiles?: number;
  readonly maxSymbolsPerFile?: number;
  readonly maxDependentsPerFile?: number;
}

export interface ChangeContextProvider {
  compare(ctx: import("../../../contracts/workspace.ts").RequestContext, options?: ChangeCompareOptions): Promise<ChangeContextOutcome>;
}

function isMissingRefFailure(outcome: ProjectContextOutcome<unknown>): boolean {
  if (outcome.status !== "command-failure") return false;
  return /unknown revision|ambiguous argument|invalid ref|bad revision|no such path/i.test(outcome.detail);
}

export function createChangeContextProvider(deps: {
  readonly diffProvider: ProjectContextProvider;
  readonly facts?: StructuralFactsProvider;
  readonly resolveRef?: (ref: string) => Promise<string | undefined>;
}): ChangeContextProvider {
  return {
    async compare(ctx, options = {}) {
      // Validate refs/paths before any git call, with the same whitelist as project.ts.
      const ref = options.ref ?? (options.fromRef === undefined && options.toRef === undefined ? "HEAD" : undefined);
      if (options.fromRef !== undefined || options.toRef !== undefined) {
        if (options.fromRef === undefined || options.toRef === undefined) {
          return { status: "invalid", detail: "fromRef and toRef must be given together" };
        }
        if (!isSafeRef(options.fromRef)) return { status: "invalid", detail: `unsafe fromRef: ${JSON.stringify(options.fromRef)}` };
        if (!isSafeRef(options.toRef)) return { status: "invalid", detail: `unsafe toRef: ${JSON.stringify(options.toRef)}` };
      } else if (ref !== undefined && !isSafeRef(ref)) {
        return { status: "invalid", detail: `unsafe ref: ${JSON.stringify(ref)}` };
      }
      for (const p of options.paths ?? []) {
        if (validateRepoPath(p) === undefined) return { status: "invalid", detail: `unsafe path: ${JSON.stringify(p)}` };
      }

      const baseLabel = options.fromRef ?? ref ?? "HEAD";
      const headLabel = options.fromRef !== undefined ? (options.toRef as string) : "worktree";

      const extraLimits: string[] = [];
      if (deps.resolveRef !== undefined && options.expectedFromHash !== undefined) {
        let resolved: string | undefined;
        try { resolved = await deps.resolveRef(baseLabel); } catch { resolved = undefined; }
        if (resolved === undefined) {
          extraLimits.push("stale-base-ref:unresolved");
        } else if (resolved !== options.expectedFromHash) {
          extraLimits.push(`stale-base-ref:${baseLabel}`);
        }
      }

      const diff = await deps.diffProvider.diffSummary(ctx, {
        ...(options.fromRef === undefined ? { ref: baseLabel } : {}),
        ...(options.fromRef === undefined ? {} : { fromRef: options.fromRef, toRef: options.toRef }),
        ...(options.paths === undefined ? {} : { paths: options.paths }),
        includeNumstat: false,
      });
      if (diff.status === "denied" || diff.status === "invalid" || diff.status === "timeout" || diff.status === "cancelled" || diff.status === "not-a-git-repo") {
        return diff;
      }
      if (diff.status === "command-failure") {
        if (isMissingRefFailure(diff)) {
          return { status: "invalid-ref", detail: diff.detail, ref: baseLabel };
        }
        return diff;
      }
      // ok | partial | truncated | no-matches all carry a value
      const changed = diff.value.files;

      // Resolve async facts if the provider supplies them; a failure degrades per-file to textual.
      let facts = deps.facts;
      if (deps.facts?.factsAt !== undefined) {
        const beforeByPath = new Map<string, SyntaxFileFacts>();
        const afterByPath = new Map<string, SyntaxFileFacts>();
        const maps: StructuralFactsProvider = { ...deps.facts, factsAt: undefined };
        for (const file of changed) {
          try {
            const before = await deps.facts.factsAt("before", file.previousPath ?? file.path);
            if (before !== null && before !== undefined) beforeByPath.set(file.previousPath ?? file.path, before);
          } catch { extraLimits.push(`facts-unavailable:${file.path}`); }
          try {
            const after = await deps.facts.factsAt("after", file.path);
            if (after !== null && after !== undefined) afterByPath.set(file.path, after);
          } catch { extraLimits.push(`facts-unavailable:${file.path}`); }
        }
        // dependentsOf may be async: wrap sync access via a pre-resolved cache per file.
        const depCache = new Map<string, readonly DependentRef[]>();
        if (deps.facts.dependentsOf !== undefined) {
          for (const file of changed) {
            try {
              depCache.set(file.path, await deps.facts.dependentsOf({ path: file.path }));
            } catch { extraLimits.push(`dependents-unavailable:${file.path}`); }
          }
        }
        facts = {
          ...maps,
          beforeByPath,
          afterByPath,
          ...(deps.facts.dependentsOf === undefined ? {} : { dependentsOf: (input) => depCache.get(input.path) ?? [] }),
        };
      }

      const value = compareStructuralChanges(changed, {
        ...(facts === undefined ? {} : { facts }),
        baseLabel,
        headLabel,
        ...(options.maxFiles === undefined ? {} : { maxFiles: options.maxFiles }),
        ...(options.maxSymbolsPerFile === undefined ? {} : { maxSymbolsPerFile: options.maxSymbolsPerFile }),
        ...(options.maxDependentsPerFile === undefined ? {} : { maxDependentsPerFile: options.maxDependentsPerFile }),
      });
      const allLimits = [...new Set([...value.limits, ...extraLimits, ...(diff.status === "partial" || diff.status === "truncated" ? diff.limits : [])])];
      if (value.status === "no-changes") {
        if (allLimits.length > 0) return { status: "partial", value, limits: allLimits };
        return { status: "no-matches", value };
      }
      if (allLimits.length > 0) return { status: "partial", value, limits: allLimits };
      return { status: "ok", value };
    },
  };
}
