/**
 * CIE evidence query layer (T5, S1-S5): pure, deterministic, bounded evidence
 * queries over supplied workspace snapshots / resolver graphs.
 *
 * This layer reuses the committed syntax facts (`syntax.ts`) and JS/TS resolver
 * graph (`resolver.ts`) verbatim — it contains no parser and no module/binding
 * resolution logic of its own. Call/importer/exporter answers come from the
 * resolver graph; statement/call text and ranges come from syntax facts; the
 * only new logic is filtering, minimal-evidence shaping, pagination, and honest
 * coverage accounting. There is no filesystem, shell, network, or runtime
 * dependency here: every input is a supplied in-memory snapshot (Map or file
 * list) and/or a built resolver graph plus its syntax facts.
 *
 * Coverage contract (never overclaims):
 * - `complete-within-scope` is claimed only when, inside the requested scope,
 *   there are no scoped unresolved entries, no snapshot invalid paths, no
 *   parse/truncation issues in scoped syntax facts, and no dynamic `import()`
 *   call facts. The resolver's unconditional slice limits (e.g. dynamic
 *   import() unsupported) are always listed in `limits`; coverage is only
 *   downgraded by a limit when evidence shows it bites inside the scope.
 * - `partial` when some scoped evidence is unresolved/ambiguous, a parse or
 *   package issue is in scope, the queried binding does not trace cleanly, or
 *   snapshot paths were refused.
 * - `unknown` when the target path is invalid/denied, the scope matches no
 *   files, the target file is absent from the snapshot, or statement evidence
 *   was requested from a graph-only workspace without syntax facts.
 * Invalid targets return typed `invalid` entries (never throws). `unverified`
 * calls (see `queryCallers`) are textual candidates only and are never merged
 * into verified caller results.
 */

import {
  createResolverGraph,
  normalizeWorkspacePath,
  type ImporterEntry,
  type ProvenanceStep,
  type ResolverConfidence,
  type ResolverGraph,
  type ResolverOptions,
  type ResolverSnapshot,
  type UnresolvedEntry,
} from "./resolver.ts";
import {
  extractSyntaxFactsFromSource,
  loadDefaultSyntaxBackend,
  syntaxGrammarForPath,
  type SyntaxAstBackend,
  type SyntaxBackendLoader,
  type SyntaxCallFact,
  type SyntaxDeclaration,
  type SyntaxFileFacts,
  type SyntaxRange,
  type SyntaxStatementFact,
  type SyntaxTargetKind,
} from "./syntax.ts";
import { createMultilangResolverGraph, isMultilangTestPath } from "./resolver-multilang.ts";
import {
  multilangGrammarForPath,
  type MultilangDeclaration,
  type MultilangSyntaxFileFacts,
} from "./syntax-multilang.ts";

/** Maximum page size a caller may request; larger limits are capped (and noted). */
export const QUERY_MAX_LIMIT = 1000;
/** Default page size when `limit` is omitted. */
export const QUERY_DEFAULT_LIMIT = 100;
/** Cap on scoped unresolved entries echoed per result (totals stay exact). */
export const QUERY_MAX_UNRESOLVED = 1000;
/** Note emitted when dynamic `import()` call facts are present in scope (they are not resolved here). */
export const DYNAMIC_IMPORT_PRESENT_LIMIT =
  "dynamic import() call facts present in scope; they are not resolved in this slice";

export type CieCoverage = "complete-within-scope" | "partial" | "unknown";
export type TypeOnlyMode = "include" | "exclude" | "only";

export interface QueryInvalidEntry {
  readonly path: string;
  readonly reason: string;
}

export interface QueryUnresolvedEvidence {
  readonly file: string;
  readonly kind: UnresolvedEntry["kind"];
  readonly specifier: string | null;
  readonly sourceName: string | null;
  readonly localName: string | null;
  readonly exportedName: string | null;
  readonly status: "unresolved" | "ambiguous";
  readonly reason: string;
  readonly statementRange?: SyntaxRange;
}

export interface EvidencePage<T> {
  readonly items: readonly T[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly nextOffset: number | null;
}

export interface EvidenceQueryMeta {
  readonly coverage: CieCoverage;
  readonly unresolved: readonly QueryUnresolvedEvidence[];
  /** Exact scoped unresolved count, even when the echoed list is capped. */
  readonly unresolvedTotal: number;
  readonly limits: readonly string[];
  readonly invalid: readonly QueryInvalidEntry[];
}

export interface EvidenceCommonOptions {
  /** Page size (default {@link QUERY_DEFAULT_LIMIT}, capped at {@link QUERY_MAX_LIMIT}). */
  readonly limit?: number;
  /** Zero-based page offset (default 0); past-end offsets return empty pages with exact totals. */
  readonly offset?: number;
  /** Include path patterns (`*` within a segment, `**` across segments; a bare pattern matches a file or directory prefix). */
  readonly include?: readonly string[];
  /** Exclude path patterns, applied after `include`/`scope`. */
  readonly exclude?: readonly string[];
  /** Alias for `include`: scope pattern(s) restricting files to search. */
  readonly scope?: string | readonly string[];
  /** Type-only handling. Defaults to `"exclude"` for relational queries and `"include"` for statements. */
  readonly typeOnly?: TypeOnlyMode;
  /** Convenience alias: `true` ≡ `typeOnly: "include"`, `false` ≡ `"exclude"`. Wins over `typeOnly` when set. */
  readonly includeTypeOnly?: boolean;
  /** Restrict results to test-classified files (see {@link isTestPath}). */
  readonly testsOnly?: boolean;
}

function resolveTypeOnly(options: EvidenceCommonOptions, fallback: TypeOnlyMode): TypeOnlyMode {
  if (options.includeTypeOnly !== undefined) return options.includeTypeOnly ? "include" : "exclude";
  return options.typeOnly ?? fallback;
}

function sanitizeLimitOffset(
  options: EvidenceCommonOptions,
  notes: string[],
): { readonly limit: number; readonly offset: number } {
  let limit = options.limit === undefined ? QUERY_DEFAULT_LIMIT : Math.floor(options.limit);
  if (!Number.isFinite(limit) || limit < 0) limit = 0;
  if (limit > QUERY_MAX_LIMIT) {
    notes.push(`limit capped at ${QUERY_MAX_LIMIT} (requested ${String(options.limit)})`);
    limit = QUERY_MAX_LIMIT;
  }
  let offset = options.offset === undefined ? 0 : Math.floor(options.offset);
  if (!Number.isFinite(offset) || offset < 0) offset = 0;
  return { limit, offset };
}

function pageOf<T>(allSorted: readonly T[], limit: number, offset: number): EvidencePage<T> {
  const total = allSorted.length;
  const items = limit === 0 ? [] : allSorted.slice(offset, offset + limit);
  const nextOffset = limit > 0 && offset + limit < total ? offset + limit : null;
  return { items, total, limit, offset, nextOffset };
}

/** Path-pattern support: `**` crosses segments, `*`/`?` stay inside one; bare patterns match a file or directory prefix. */
function compilePattern(pattern: string): RegExp | null {
  if (pattern.length === 0 || /[\u0000-\u001f\u007f\\]/.test(pattern)) return null;
  const trimmed = pattern.endsWith("/") ? pattern.slice(0, -1) : pattern;
  if (trimmed.length === 0) return null;
  const escape = (ch: string): string => ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!trimmed.includes("*") && !trimmed.includes("?")) {
    return new RegExp(`^${escape(trimmed)}(?:/.*)?$`);
  }
  let source = "^";
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] as string;
    if (ch === "*") {
      if (trimmed[i + 1] === "*") {
        source += ".*";
        i += 1;
      } else {
        source += "[^/]*";
      }
    } else if (ch === "?") {
      source += "[^/]";
    } else {
      source += escape(ch);
    }
  }
  return new RegExp(`${source}$`);
}

interface ScopeFilter {
  readonly matches: (path: string) => boolean;
  readonly invalid: readonly QueryInvalidEntry[];
}

function buildScopeFilter(options: EvidenceCommonOptions): ScopeFilter {
  const includePatterns: string[] = [
    ...(options.include ?? []),
    ...(options.scope === undefined ? [] : Array.isArray(options.scope) ? [...options.scope] : [options.scope]),
  ];
  const invalid: QueryInvalidEntry[] = [];
  const compileAll = (patterns: readonly string[]): readonly RegExp[] => {
    const out: RegExp[] = [];
    for (const pattern of patterns) {
      const regex = compilePattern(pattern);
      if (regex === null) {
        invalid.push({ path: pattern, reason: "invalid-pattern" });
        continue;
      }
      out.push(regex);
    }
    return out;
  };
  const includes = compileAll(includePatterns);
  const excludes = compileAll(options.exclude ?? []);
  return {
    invalid,
    matches: (path) =>
      (includes.length === 0 || includes.some((re) => re.test(path))) &&
      !excludes.some((re) => re.test(path)),
  };
}

/** Heuristic test-file classification by path only (`.test.`/`.spec.` infix or a `__tests__` segment). */
export function isTestPath(path: string): boolean {
  const segments = path.split("/");
  if (segments.includes("__tests__")) return true;
  const basename = segments[segments.length - 1] ?? "";
  return /\.(test|spec)\.[^/]+$/.test(basename);
}

// ---------------------------------------------------------------------------
// Workspace construction
// ---------------------------------------------------------------------------

export interface CieQueryWorkspace {
  /** The resolver graph relational queries delegate to (JS/TS graph). */
  readonly graph: ResolverGraph;
  /** Syntax facts by normalized path; empty for graph-only workspaces (statements then report `unknown`). */
  readonly factsByPath: ReadonlyMap<string, SyntaxFileFacts>;
  /** Multi-language resolver graph over the same snapshot, when multilang facts/graph were supplied. */
  readonly multilangGraph?: ResolverGraph;
  /** Raw multi-language syntax facts by normalized path. */
  readonly multilangFactsByPath?: ReadonlyMap<string, MultilangSyntaxFileFacts>;
  /** Multilang facts adapted to the JS fact shape for statement/caller scans (internal). */
  readonly multilangAdaptedFactsByPath?: ReadonlyMap<string, SyntaxFileFacts>;
  readonly source: "snapshot" | "graph" | "snapshot+facts";
  readonly limits: readonly string[];
}

/** Languages whose multilang graph carries code relationships (JSON/YAML are structural-only). */
export const MULTILANG_RELATIONSHIP_GRAMMARS: ReadonlySet<string> = new Set([
  "python", "rust", "go", "java", "c", "cpp", "csharp", "php", "ruby", "lua", "bash",
  "vue", "svelte", "astro", "xml", "properties", "liquid", "twig",
  "arkts", "razor", "swift", "kotlin", "dart", "pascal", "scala", "luau", "objc", "r",
  "solidity", "nix", "cfml", "cfscript", "cfquery", "cobol", "vbnet", "erlang", "terraform",
]);

function normalizeMultilangFacts(
  facts: ReadonlyMap<string, MultilangSyntaxFileFacts> | readonly MultilangSyntaxFileFacts[] | undefined,
): ReadonlyMap<string, MultilangSyntaxFileFacts> {
  if (facts === undefined) return new Map();
  const list: readonly MultilangSyntaxFileFacts[] =
    facts instanceof Map
      ? [...(facts as ReadonlyMap<string, MultilangSyntaxFileFacts>).values()]
      : (facts as readonly MultilangSyntaxFileFacts[]);
  const out = new Map<string, MultilangSyntaxFileFacts>();
  for (const entry of list) {
    const key = normalizeWorkspacePath(entry.path) ?? entry.path;
    if (!out.has(key)) out.set(key, entry);
  }
  return out;
}

function adaptMultilangDeclaration(decl: MultilangDeclaration): SyntaxDeclaration {
  const kind: SyntaxDeclaration["kind"] = (() => {
    switch (decl.kind) {
      case "function": return "function";
      case "method": case "constructor": return "method";
      case "class": case "struct": case "record": case "module": case "namespace": return "class";
      case "interface": case "trait": return "interface";
      case "enum": case "union": return "enum";
      case "type-alias": return "type-alias";
      case "field": case "property": return "field";
      default: return "variable";
    }
  })();
  return { name: decl.name, kind, exported: decl.exported, isDefault: false, ambient: false, signature: decl.signature, text: decl.text, range: decl.range };
}

/** Adapt one multilang fact set to the JS `SyntaxFileFacts` shape (statement/caller scans only). */
export function adaptMultilangFacts(facts: MultilangSyntaxFileFacts): SyntaxFileFacts {
  const statements: SyntaxStatementFact[] = facts.statements.map((stmt) => {
    const kind: SyntaxStatementFact["kind"] = stmt.kind === "export" ? "export" : "import";
    return {
      kind,
      text: stmt.text,
      range: stmt.range,
      specifier: stmt.specifier,
      bindings: stmt.bindings,
      declaredNames: stmt.declaredNames,
      isTypeOnly: stmt.bindings.some((b) => b.isTypeOnly),
      isDefault: false,
      isNamespace: stmt.isNamespace,
      isReExport: false,
      isSideEffect: stmt.isSideEffect,
      targetKind: kind === "import" ? "import" : "unknown",
    };
  });
  const calls: SyntaxCallFact[] = facts.calls.map((call) => ({
    kind: call.kind === "new" ? "new" : "call",
    calleeText: call.calleeText,
    calleeBaseName: call.calleeBaseName,
    calleePropertyName: call.calleePropertyName,
    text: call.text,
    enclosingName: call.enclosingName,
    range: call.range,
  }));
  return {
    path: facts.path,
    grammar: facts.grammar,
    parseStatus: facts.parseStatus,
    provenance: facts.provenance,
    confidence: facts.confidence,
    errors: facts.errors,
    truncated: facts.truncated,
    limitReasons: facts.limitReasons,
    source: facts.source,
    statements,
    imports: statements.filter((s) => s.kind === "import"),
    exports: statements.filter((s) => s.kind === "export"),
    declarations: facts.declarations.map(adaptMultilangDeclaration),
    calls,
  };
}

/**
 * Returns a copy of `ws` carrying a multilang graph built over `snapshot`
 * from precomputed multilang facts (parsed once by the caller). The JS/TS
 * graph and facts are untouched.
 */
export function attachMultilangFacts(
  ws: CieQueryWorkspace,
  snapshot: ResolverSnapshot,
  multilangFacts: ReadonlyMap<string, MultilangSyntaxFileFacts> | readonly MultilangSyntaxFileFacts[],
  options: ResolverOptions = {},
): CieQueryWorkspace {
  const factsByPath = normalizeMultilangFacts(multilangFacts);
  const adapted = new Map<string, SyntaxFileFacts>();
  for (const [path, facts] of factsByPath) adapted.set(path, adaptMultilangFacts(facts));
  return {
    ...ws,
    multilangGraph: createMultilangResolverGraph(snapshot, [...factsByPath.values()], options),
    multilangFactsByPath: factsByPath,
    multilangAdaptedFactsByPath: adapted,
  };
}

/** True when `file` should be answered by the multilang graph/facts of this workspace. */
export function isMultilangWorkspaceFile(ws: CieQueryWorkspace, file: string): boolean {
  if (ws.multilangGraph === undefined) return false;
  if (ws.multilangFactsByPath?.has(file) === true) return true;
  return syntaxGrammarForPath(file) === null && multilangGrammarForPath(file) !== null;
}

function graphForFile(ws: CieQueryWorkspace, file: string): ResolverGraph {
  return isMultilangWorkspaceFile(ws, file) ? (ws.multilangGraph as ResolverGraph) : ws.graph;
}

function factsOfFile(ws: CieQueryWorkspace, file: string): SyntaxFileFacts | undefined {
  if (isMultilangWorkspaceFile(ws, file)) {
    return ws.multilangAdaptedFactsByPath?.get(file) ?? ws.factsByPath.get(file);
  }
  return ws.factsByPath.get(file);
}

function isAnyTestPath(ws: CieQueryWorkspace, file: string): boolean {
  return isMultilangWorkspaceFile(ws, file) ? isMultilangTestPath(file) : isTestPath(file);
}

export interface BuildQueryWorkspaceOptions {
  readonly syntaxFacts?: ReadonlyMap<string, SyntaxFileFacts> | readonly SyntaxFileFacts[];
  /** Precomputed multilang facts (parsed once by caller); builds the multilang graph over the snapshot. */
  readonly multilangFacts?: ReadonlyMap<string, MultilangSyntaxFileFacts> | readonly MultilangSyntaxFileFacts[];
  readonly backend?: SyntaxAstBackend;
  readonly loadBackend?: SyntaxBackendLoader;
  readonly conditions?: ResolverOptions["conditions"];
  readonly preferVitestSource?: ResolverOptions["preferVitestSource"];
  readonly maxChainDepth?: ResolverOptions["maxChainDepth"];
  readonly maxFiles?: ResolverOptions["maxFiles"];
}

function resolverOptionsOf(options: BuildQueryWorkspaceOptions): ResolverOptions {
  return {
    ...(options.conditions !== undefined ? { conditions: options.conditions } : {}),
    ...(options.preferVitestSource !== undefined ? { preferVitestSource: options.preferVitestSource } : {}),
    ...(options.maxChainDepth !== undefined ? { maxChainDepth: options.maxChainDepth } : {}),
    ...(options.maxFiles !== undefined ? { maxFiles: options.maxFiles } : {}),
  };
}

function normalizeFacts(
  facts: ReadonlyMap<string, SyntaxFileFacts> | readonly SyntaxFileFacts[] | undefined,
): ReadonlyMap<string, SyntaxFileFacts> {
  if (facts === undefined) return new Map();
  const list: readonly SyntaxFileFacts[] =
    facts instanceof Map
      ? [...(facts as ReadonlyMap<string, SyntaxFileFacts>).values()]
      : (facts as readonly SyntaxFileFacts[]);
  const out = new Map<string, SyntaxFileFacts>();
  for (const entry of list) {
    const key = normalizeWorkspacePath(entry.path) ?? entry.path;
    if (!out.has(key)) out.set(key, entry);
  }
  return out;
}

function emptyFactsFor(path: string, parseStatus: SyntaxFileFacts["parseStatus"], message: string): SyntaxFileFacts {
  return {
    path,
    grammar: syntaxGrammarForPath(path),
    parseStatus,
    provenance: "verified-syntax",
    confidence: "none",
    errors: [{ message }],
    truncated: false,
    limitReasons: [message],
    source: { byteLength: 0, utf16Length: 0, lineCount: 0 },
    statements: [],
    imports: [],
    exports: [],
    declarations: [],
    calls: [],
  };
}

function snapshotEntries(snapshot: ResolverSnapshot): readonly { readonly path: string; readonly content: string }[] {
  if (snapshot instanceof Map) {
    return [...(snapshot as ReadonlyMap<string, string>).entries()].map(([path, content]) => ({ path, content }));
  }
  return [...(snapshot as readonly { readonly path: string; readonly content: string }[])];
}

/**
 * Builds a query workspace from a supplied snapshot, extracting syntax facts
 * once (same seam/grammar gates as `buildResolverGraph`) and building the
 * resolver graph over those facts. Re-parses on every build; retains only
 * plain fact objects, never parse roots. Never mutates the snapshot.
 */
export async function buildQueryWorkspace(
  snapshot: ResolverSnapshot,
  options: BuildQueryWorkspaceOptions = {},
): Promise<CieQueryWorkspace> {
  const resolverOptions = resolverOptionsOf(options);
  if (options.syntaxFacts !== undefined) {
    const factsByPath = normalizeFacts(options.syntaxFacts);
    const ws: CieQueryWorkspace = {
      graph: createResolverGraph(snapshot, options.syntaxFacts, resolverOptions),
      factsByPath,
      source: "snapshot+facts",
      limits: [],
    };
    return options.multilangFacts !== undefined ? attachMultilangFacts(ws, snapshot, options.multilangFacts, resolverOptions) : ws;
  }
  const backend = options.backend ?? (await (options.loadBackend ?? loadDefaultSyntaxBackend)().catch(() => null));
  const grammarAvailable = new Map<string, boolean>();
  const facts: SyntaxFileFacts[] = [];
  for (const input of snapshotEntries(snapshot)) {
    const normalized = normalizeWorkspacePath(input.path);
    const path = normalized ?? input.path;
    if (typeof input.content !== "string") continue;
    const grammar = syntaxGrammarForPath(path);
    if (grammar === null) {
      facts.push(emptyFactsFor(path, "unsupported-extension", `unsupported-extension: no syntax grammar for path "${path}"; handled by caller`));
      continue;
    }
    if (backend === null) {
      facts.push(emptyFactsFor(path, "grammar-unavailable", "grammar-unavailable: optional @ast-grep/napi backend could not be loaded"));
      continue;
    }
    let available = grammarAvailable.get(grammar);
    if (available === undefined) {
      available = backend.ensureLanguage !== undefined
        ? await backend.ensureLanguage(grammar).catch(() => false)
        : true;
      grammarAvailable.set(grammar, available);
    }
    if (!available) {
      facts.push(emptyFactsFor(path, "grammar-unavailable", `grammar-unavailable: grammar "${grammar}" is not available in the supplied backend`));
      continue;
    }
    facts.push(extractSyntaxFactsFromSource(input.content, { path, backend, grammar }));
  }
  const ws: CieQueryWorkspace = {
    graph: createResolverGraph(snapshot, facts, resolverOptions),
    factsByPath: normalizeFacts(facts),
    source: "snapshot",
    limits: [],
  };
  return options.multilangFacts !== undefined ? attachMultilangFacts(ws, snapshot, options.multilangFacts, resolverOptions) : ws;
}

/**
 * Synchronous workspace construction. With `graph`, relational queries work
 * fully; statement queries need `syntaxFacts` too, otherwise they return
 * typed `unknown` coverage with an explanatory limit. With `snapshot`,
 * `syntaxFacts` should accompany it (otherwise the resolver records
 * grammar-unavailable facts internally and statement evidence is empty).
 */
export function createQueryWorkspace(input: {
  readonly snapshot?: ResolverSnapshot;
  readonly graph?: ResolverGraph;
  readonly syntaxFacts?: ReadonlyMap<string, SyntaxFileFacts> | readonly SyntaxFileFacts[];
  readonly resolverOptions?: ResolverOptions;
  /** Precomputed multilang facts; builds the multilang graph over `snapshot` (parsed once by caller). */
  readonly multilangFacts?: ReadonlyMap<string, MultilangSyntaxFileFacts> | readonly MultilangSyntaxFileFacts[];
  /** Pre-built multilang graph (wins over `multilangFacts` graph construction). */
  readonly multilangGraph?: ResolverGraph;
}): CieQueryWorkspace {
  const factsByPath = normalizeFacts(input.syntaxFacts);
  const limits: string[] = [];
  const withMultilang = (ws: CieQueryWorkspace): CieQueryWorkspace => {
    if (input.multilangGraph !== undefined) {
      const mfacts = normalizeMultilangFacts(input.multilangFacts);
      const adapted = new Map<string, SyntaxFileFacts>();
      for (const [path, facts] of mfacts) adapted.set(path, adaptMultilangFacts(facts));
      return { ...ws, multilangGraph: input.multilangGraph, multilangFactsByPath: mfacts, multilangAdaptedFactsByPath: adapted };
    }
    if (input.multilangFacts !== undefined && input.snapshot !== undefined) {
      return attachMultilangFacts(ws, input.snapshot, input.multilangFacts, input.resolverOptions ?? {});
    }
    if (input.multilangFacts !== undefined) {
      const mfacts = normalizeMultilangFacts(input.multilangFacts);
      const adapted = new Map<string, SyntaxFileFacts>();
      for (const [path, facts] of mfacts) adapted.set(path, adaptMultilangFacts(facts));
      const paths = [...new Set([...ws.graph.files, ...mfacts.keys()])].sort();
      return {
        ...ws,
        multilangGraph: createMultilangResolverGraph(paths.map((path) => ({ path, content: "" })), [...mfacts.values()], input.resolverOptions ?? {}),
        multilangFactsByPath: mfacts,
        multilangAdaptedFactsByPath: adapted,
      };
    }
    return ws;
  };
  if (input.graph !== undefined) {
    if (input.syntaxFacts === undefined && input.multilangFacts === undefined) {
      limits.push("graph-only workspace: syntax facts not supplied; statement evidence is unavailable in this slice (relational queries still answered by the resolver graph)");
    }
    return withMultilang({ graph: input.graph, factsByPath, source: "graph", limits });
  }
  if (input.snapshot === undefined) {
    throw new Error("createQueryWorkspace requires a snapshot or a resolver graph");
  }
  if (input.syntaxFacts === undefined) {
    limits.push("snapshot workspace without syntax facts: statements/calls are unavailable; resolver records grammar-unavailable per file");
  }
  return withMultilang({
    graph: createResolverGraph(input.snapshot, input.syntaxFacts, input.resolverOptions ?? {}),
    factsByPath,
    source: input.syntaxFacts !== undefined ? "snapshot+facts" : "snapshot",
    limits,
  });
}

// ---------------------------------------------------------------------------
// Coverage / meta helpers
// ---------------------------------------------------------------------------

interface CoverageInput {
  readonly ws: CieQueryWorkspace;
  readonly scopedFiles: readonly string[];
  readonly scope: ScopeFilter;
  readonly needsFacts: boolean;
  readonly forceUnknown?: boolean;
  readonly extraPartial?: boolean;
  readonly notes?: readonly string[];
  /** Graph whose unresolved/limits scope this result (defaults to the JS/TS graph). */
  readonly graph?: ResolverGraph;
}

function scopedUnresolved(ws: CieQueryWorkspace, scope: ScopeFilter, graph: ResolverGraph = ws.graph): QueryUnresolvedEvidence[] {
  return graph.unresolved
    .filter((entry) => scope.matches(entry.file))
    .map((entry) => ({
      file: entry.file,
      kind: entry.kind,
      specifier: entry.specifier,
      sourceName: entry.sourceName,
      localName: entry.localName,
      exportedName: entry.exportedName,
      status: entry.status,
      reason: entry.reason,
      ...(entry.statementRange !== undefined ? { statementRange: entry.statementRange } : {}),
    }));
}

function buildMeta(input: CoverageInput, extraLimits: readonly string[] = []): EvidenceQueryMeta {
  const { ws, scopedFiles, scope, needsFacts } = input;
  const notes: string[] = [...(input.notes ?? [])];
  const graph = input.graph ?? ws.graph;
  const unresolvedAll = scopedUnresolved(ws, scope, graph);
  const unresolved = unresolvedAll.slice(0, QUERY_MAX_UNRESOLVED);
  if (unresolvedAll.length > unresolved.length) {
    notes.push(`unresolved evidence truncated to ${QUERY_MAX_UNRESOLVED} of ${unresolvedAll.length} entries`);
  }
  const factsMissing = scopedFiles.some((file) => factsOfFile(ws, file) === undefined);
  let parseIssues = false;
  let dynamicImport = false;
  for (const file of scopedFiles) {
    const facts = factsOfFile(ws, file);
    if (facts === undefined) continue;
    // Non-JS/TS files (e.g. package.json, grammar null) are handled by the
    // resolver's config tier; only scoped files a grammar exists for can
    // degrade coverage via parse/truncation issues (mirrors resolver limits).
    if (facts.grammar !== null && (facts.parseStatus !== "ok" || facts.truncated)) parseIssues = true;
    if (!dynamicImport && facts.calls.some((c) => c.calleeBaseName === "import" && c.calleeText === "import")) {
      dynamicImport = true;
    }
  }
  const snapshotInvalid = graph.invalidPaths.length > 0;
  let coverage: CieCoverage;
  if (input.forceUnknown === true || scopedFiles.length === 0) {
    coverage = "unknown";
  } else if (needsFacts && factsMissing) {
    coverage = "unknown";
  } else if (
    unresolvedAll.length > 0 ||
    parseIssues ||
    dynamicImport ||
    snapshotInvalid ||
    input.extraPartial === true ||
    factsMissing
  ) {
    coverage = "partial";
  } else {
    coverage = "complete-within-scope";
  }
  if (dynamicImport) notes.push(DYNAMIC_IMPORT_PRESENT_LIMIT);
  if (snapshotInvalid) {
    notes.push(`snapshot contains ${graph.invalidPaths.length} invalid path(s); their evidence is unavailable`);
  }
  const limits = [...new Set([...ws.limits, ...ws.graph.limits, ...graph.limits, ...notes, ...extraLimits])];
  return {
    coverage,
    unresolved,
    unresolvedTotal: unresolvedAll.length,
    limits,
    invalid: [...scope.invalid],
  };
}

function scopedFilesOf(ws: CieQueryWorkspace, scope: ScopeFilter): string[] {
  const files = ws.multilangGraph !== undefined
    ? [...new Set([...ws.graph.files, ...ws.multilangGraph.files])].sort()
    : ws.graph.files;
  return files.filter((file) => scope.matches(file));
}

function targetCheck(
  ws: CieQueryWorkspace,
  targetFile: string,
): { readonly invalid: readonly QueryInvalidEntry[]; readonly normalized: string | null; readonly inSnapshot: boolean } {
  const normalized = normalizeWorkspacePath(targetFile);
  if (normalized === null) return { invalid: [{ path: targetFile, reason: "invalid-path" }], normalized: null, inSnapshot: false };
  return { invalid: [], normalized, inSnapshot: ws.graph.files.includes(normalized) || ws.multilangGraph?.files.includes(normalized) === true };
}

/** Trace status for a queried binding; `undefined` when no binding was named. */
function bindingTraceState(
  ws: CieQueryWorkspace,
  normalizedTarget: string,
  exportedName: string | undefined,
): { readonly extraPartial: boolean; readonly note?: string } {
  if (exportedName === undefined) return { extraPartial: false };
  const trace = graphForFile(ws, normalizedTarget).traceExport(normalizedTarget, exportedName);
  if (trace.status === "resolved") return { extraPartial: false };
  return {
    extraPartial: true,
    note: `binding "${exportedName}" in ${normalizedTarget} traces as ${trace.status}${trace.reason !== undefined ? ` (${trace.reason})` : ""}; relational evidence for it is incomplete`,
  };
}

export type MinimalProvenanceStep = {
  readonly file: string;
  readonly via: ProvenanceStep["via"];
  readonly specifier?: string;
  readonly targetFile?: string;
  readonly sourceName?: string | null;
  readonly localName?: string | null;
  readonly exportedName?: string | null;
  readonly isTypeOnly: boolean;
};

function typedChain(steps: readonly ProvenanceStep[]): readonly MinimalProvenanceStep[] {
  return steps.map((step) => ({
    file: step.file,
    via: step.via,
    ...(step.specifier !== undefined ? { specifier: step.specifier } : {}),
    ...(step.targetFile !== undefined ? { targetFile: step.targetFile } : {}),
    ...(step.sourceName !== undefined ? { sourceName: step.sourceName } : {}),
    ...(step.localName !== undefined ? { localName: step.localName } : {}),
    ...(step.exportedName !== undefined ? { exportedName: step.exportedName } : {}),
    isTypeOnly: step.isTypeOnly,
  }));
}

// ---------------------------------------------------------------------------
// queryStatements
// ---------------------------------------------------------------------------

export type StatementEvidenceKind = "import" | "export" | "re-export" | "declaration";
export type StatementKindFilter = StatementEvidenceKind;

export interface StatementBindingEvidence {
  readonly kind: "named" | "default" | "namespace";
  readonly sourceName: string | null;
  readonly localName: string | null;
  readonly exportedName: string | null;
  readonly isTypeOnly: boolean;
}

export interface StatementEvidence {
  readonly file: string;
  readonly kind: StatementEvidenceKind;
  readonly text: string;
  readonly range: SyntaxRange;
  readonly specifier: string | null;
  readonly bindings: readonly StatementBindingEvidence[];
  readonly declaredNames: readonly string[];
  readonly isTypeOnly: boolean;
  readonly isReExport: boolean;
  readonly targetKind: SyntaxTargetKind;
  /** Resolver status for the statement specifier (`resolved`/`unresolved`/…); absent for specifier-less statements. */
  readonly resolutionStatus?: string;
  readonly resolutionTargetFile?: string;
  readonly provenance: "verified-syntax";
  readonly confidence: "verified-syntax";
  /** Set when the same name is declared by multiple declaration statements in this file. */
  readonly ambiguous?: boolean;
  readonly duplicateNameCount?: number;
  /** Declaration-fact items (`includeDeclarations`): bounded signature instead of body text. */
  readonly declarationName?: string | null;
  readonly declarationKind?: SyntaxDeclaration["kind"];
  readonly signature?: string;
}

export interface QueryStatementsInput extends EvidenceCommonOptions {
  /** Exact file (workspace-relative); invalid values return typed `invalid`, never throw. */
  readonly path?: string;
  /** `import` | `export` (all export statements) | `re-export` | `declaration` (export-declaration statements); arrays union. */
  readonly kind?: StatementKindFilter | readonly StatementKindFilter[];
  /** Exact module specifier. */
  readonly specifier?: string;
  /** Exact symbol: matches any binding source/local/exported name or declared name. */
  readonly name?: string;
  /** Alias for `name`. */
  readonly symbol?: string;
  readonly targetKind?: SyntaxTargetKind;
  /** Also emit per-declaration items from syntax declarations (bounded signatures, no bodies). */
  readonly includeDeclarations?: boolean;
}

function statementLabel(stmt: SyntaxStatementFact): StatementEvidenceKind {
  if (stmt.kind === "import") return "import";
  if (stmt.isReExport) return "re-export";
  if (!stmt.isDefault && stmt.specifier === null && stmt.declaredNames.length > 0 && stmt.bindings.length === 0) {
    return "declaration";
  }
  return "export";
}

function kindMatches(label: StatementEvidenceKind, stmt: SyntaxStatementFact, filter: QueryStatementsInput["kind"]): boolean {
  if (filter === undefined) return true;
  const kinds = Array.isArray(filter) ? filter : [filter];
  return kinds.some((kind) => {
    switch (kind) {
      case "import": return stmt.kind === "import";
      case "export": return stmt.kind === "export";
      case "re-export": return stmt.isReExport;
      case "declaration": return label === "declaration";
    }
  });
}

export function queryStatements(
  ws: CieQueryWorkspace,
  query: QueryStatementsInput = {},
): EvidencePage<StatementEvidence> & EvidenceQueryMeta {
  const notes: string[] = [];
  const { limit, offset } = sanitizeLimitOffset(query, notes);
  const scope = buildScopeFilter(query);
  const typeOnly = resolveTypeOnly(query, "include");
  const invalid: QueryInvalidEntry[] = [...scope.invalid];
  let scopedFiles = scopedFilesOf(ws, scope);
  let forceUnknown = false;
  if (query.path !== undefined) {
    const normalized = normalizeWorkspacePath(query.path);
    if (normalized === null) {
      invalid.push({ path: query.path, reason: "invalid-path" });
      forceUnknown = true;
      scopedFiles = [];
    } else if (!ws.graph.files.includes(normalized) && ws.multilangGraph?.files.includes(normalized) !== true) {
      notes.push(`path "${normalized}" is not in the snapshot`);
      forceUnknown = true;
      scopedFiles = [];
    } else {
      scopedFiles = scope.matches(normalized) ? [normalized] : [];
    }
  }
  if (scopedFiles.length === 0 && !forceUnknown) {
    notes.push("empty scope: no files match the requested scope");
    forceUnknown = true;
  }
  if (query.testsOnly === true) {
    scopedFiles = scopedFiles.filter((file) => isAnyTestPath(ws, file));
    if (scopedFiles.length === 0) forceUnknown = true;
  }

  const nameWanted = query.name ?? query.symbol;
  const items: StatementEvidence[] = [];
  const wantDeclarations =
    query.includeDeclarations === true &&
    (query.kind === undefined || (Array.isArray(query.kind) ? query.kind : [query.kind]).includes("declaration"));

  for (const file of scopedFiles) {
    const facts = factsOfFile(ws, file);
    if (facts === undefined) continue;
    // Duplicate declaration-statement names within this file (labelled, never guessed).
    const declNameCounts = new Map<string, number>();
    for (const stmt of facts.statements) {
      if (statementLabel(stmt) !== "declaration") continue;
      for (const declared of stmt.declaredNames) {
        declNameCounts.set(declared, (declNameCounts.get(declared) ?? 0) + 1);
      }
    }
    const pushedDeclSpans: { readonly names: readonly string[]; readonly range: SyntaxRange }[] = [];
    for (const stmt of facts.statements) {
      const label = statementLabel(stmt);
      if (!kindMatches(label, stmt, query.kind)) continue;
      if (query.specifier !== undefined && stmt.specifier !== query.specifier) continue;
      if (query.targetKind !== undefined && stmt.targetKind !== query.targetKind) continue;
      if (nameWanted !== undefined) {
        const matches =
          stmt.declaredNames.includes(nameWanted) ||
          stmt.bindings.some(
            (b) => b.sourceName === nameWanted || b.localName === nameWanted || b.exportedName === nameWanted,
          );
        if (!matches) continue;
      }
      if (typeOnly === "exclude" && stmt.isTypeOnly) continue;
      if (typeOnly === "only" && !stmt.isTypeOnly) continue;
      let resolutionStatus: string | undefined;
      let resolutionTargetFile: string | undefined;
      if (stmt.specifier !== null) {
        const resolution = graphForFile(ws, file).resolveModule(file, stmt.specifier);
        resolutionStatus = resolution.status;
        resolutionTargetFile = resolution.targetFile;
      }
      const dupCounts = stmt.declaredNames.map((n) => declNameCounts.get(n) ?? 0);
      const duplicateNameCount = dupCounts.length > 0 ? Math.max(...dupCounts) : undefined;
      // Declaration statement items carry the covered declaration fact (see
      // the dedupe note in the declaration loop below) so consumers matching
      // on declarationName/signature keep working with one item per decl.
      const coveredDecl =
        label === "declaration"
          ? facts.declarations.find(
              (d) =>
                d.name !== null &&
                stmt.declaredNames.includes(d.name) &&
                d.range.startUtf16 >= stmt.range.startUtf16 &&
                d.range.endUtf16 <= stmt.range.endUtf16,
            )
          : undefined;
      items.push({
        file,
        kind: label,
        text: stmt.text,
        range: stmt.range,
        specifier: stmt.specifier,
        bindings: stmt.bindings.map((b) => ({
          kind: b.kind,
          sourceName: b.sourceName,
          localName: b.localName,
          exportedName: b.exportedName,
          isTypeOnly: b.isTypeOnly,
        })),
        declaredNames: [...stmt.declaredNames],
        isTypeOnly: stmt.isTypeOnly,
        isReExport: stmt.isReExport,
        targetKind: stmt.targetKind,
        ...(resolutionStatus !== undefined ? { resolutionStatus } : {}),
        ...(resolutionTargetFile !== undefined ? { resolutionTargetFile } : {}),
        provenance: "verified-syntax",
        confidence: "verified-syntax",
        ...(duplicateNameCount !== undefined && duplicateNameCount > 1
          ? { ambiguous: true, duplicateNameCount }
          : {}),
        ...(coveredDecl !== undefined
          ? { declarationName: coveredDecl.name, declarationKind: coveredDecl.kind, signature: coveredDecl.signature }
          : {}),
      });
      if (label === "declaration") pushedDeclSpans.push({ names: stmt.declaredNames, range: stmt.range });
    }
    if (wantDeclarations) {
      const declCounts = new Map<string, number>();
      for (const decl of facts.declarations) {
        if (decl.name !== null) declCounts.set(decl.name, (declCounts.get(decl.name) ?? 0) + 1);
      }
      for (const decl of facts.declarations) {
        if (query.specifier !== undefined) continue;
        if (nameWanted !== undefined && decl.name !== nameWanted) continue;
        // An exported declaration already emitted as its export statement is
        // not emitted twice (the Hono class appeared twice in offline runs).
        if (
          decl.name !== null &&
          pushedDeclSpans.some(
            (s) => s.names.includes(decl.name as string) && decl.range.startUtf16 >= s.range.startUtf16 && decl.range.endUtf16 <= s.range.endUtf16,
          )
        ) {
          continue;
        }
        const count = decl.name !== null ? (declCounts.get(decl.name) ?? 0) : 0;
        items.push({
          file,
          kind: "declaration",
          text: decl.signature,
          range: decl.range,
          specifier: null,
          bindings: [],
          declaredNames: decl.name !== null ? [decl.name] : [],
          isTypeOnly: false,
          isReExport: false,
          targetKind: "unknown",
          provenance: "verified-syntax",
          confidence: "verified-syntax",
          declarationName: decl.name,
          declarationKind: decl.kind,
          signature: decl.signature,
          ...(count > 1 ? { ambiguous: true, duplicateNameCount: count } : {}),
        });
      }
    }
  }
  items.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.range.startUtf16 - b.range.startUtf16 ||
      a.kind.localeCompare(b.kind) ||
      a.text.localeCompare(b.text),
  );
  const meta = buildMeta(
    { ws, scopedFiles, scope, needsFacts: true, forceUnknown, notes },
    notes,
  );
  return {
    ...pageOf(items, limit, offset),
    coverage: meta.coverage,
    unresolved: meta.unresolved,
    unresolvedTotal: meta.unresolvedTotal,
    limits: meta.limits,
    invalid: [...meta.invalid, ...invalid.filter((e) => !meta.invalid.some((m) => m.path === e.path && m.reason === e.reason))],
  };
}

// ---------------------------------------------------------------------------
// queryImporters / queryTests
// ---------------------------------------------------------------------------

export interface ImporterEvidence {
  readonly file: string;
  readonly localName: string | null;
  readonly sourceName: string | null;
  readonly specifier: string;
  readonly via: "direct" | "re-export";
  readonly isTypeOnly: boolean;
  readonly isTest: boolean;
  readonly statementText?: string;
  readonly statementRange?: SyntaxRange;
  readonly resolutionTargetFile?: string;
  readonly confidence: ResolverConfidence;
  readonly provenance: "resolved-config";
  readonly chain: readonly MinimalProvenanceStep[];
}

export interface CallerCallEvidence {
  readonly calleeText: string;
  readonly calleeKind: "call" | "new" | "tagged-template";
  readonly localName: string;
  readonly enclosingName: string | null;
  readonly range: SyntaxRange;
}

export interface TestEvidence extends ImporterEvidence {
  /** Verified call sites of this binding from the same file (empty when none proven). */
  readonly calls: readonly CallerCallEvidence[];
}

export interface QueryImportersInput extends EvidenceCommonOptions {
  readonly targetFile: string;
  /** When set, importers of this exported binding; otherwise importers of the whole file. */
  readonly exportedName?: string;
  /** Keep only importers with at least one verified call site (resolver-proven; decoys excluded). */
  readonly callsOnly?: boolean;
}

export interface ImporterSections {
  readonly direct: EvidencePage<ImporterEvidence>;
  readonly viaReexport: EvidencePage<ImporterEvidence>;
}

function importerEvidenceOf(entry: ImporterEntry, ws?: CieQueryWorkspace): ImporterEvidence {
  return {
    file: entry.importerFile,
    localName: entry.localName,
    sourceName: entry.sourceName,
    specifier: entry.specifier,
    via: entry.via,
    isTypeOnly: entry.isTypeOnly,
    isTest: ws !== undefined ? isAnyTestPath(ws, entry.importerFile) : isTestPath(entry.importerFile),
    ...(entry.statementText !== undefined ? { statementText: entry.statementText } : {}),
    ...(entry.statementRange !== undefined ? { statementRange: entry.statementRange } : {}),
    ...(entry.resolution.targetFile !== undefined ? { resolutionTargetFile: entry.resolution.targetFile } : {}),
    confidence: entry.confidence,
    provenance: "resolved-config",
    chain: typedChain(entry.chain),
  };
}

function sortImporters(items: ImporterEvidence[]): ImporterEvidence[] {
  return [...items].sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      (a.statementRange?.startUtf16 ?? 0) - (b.statementRange?.startUtf16 ?? 0) ||
      (a.localName ?? "").localeCompare(b.localName ?? "") ||
      (a.sourceName ?? "").localeCompare(b.sourceName ?? ""),
  );
}

interface RelationalMetaParts {
  readonly scope: ScopeFilter;
  readonly scopedFiles: readonly string[];
  readonly normalizedTarget: string | null;
  readonly forceUnknown: boolean;
  readonly notes: string[];
  readonly extraPartial: boolean;
  readonly graph: ResolverGraph;
}

function relationalParts(
  ws: CieQueryWorkspace,
  options: EvidenceCommonOptions,
  targetFile: string,
  exportedName: string | undefined,
): RelationalMetaParts {
  const notes: string[] = [];
  const scope = buildScopeFilter(options);
  const check = targetCheck(ws, targetFile);
  let forceUnknown = false;
  let extraPartial = false;
  if (check.normalized === null) {
    forceUnknown = true;
    notes.push(`target path "${targetFile}" is not a valid workspace-relative path`);
  } else if (!check.inSnapshot) {
    forceUnknown = true;
    notes.push(`target file "${check.normalized}" is not in the snapshot`);
  } else {
    const traceState = bindingTraceState(ws, check.normalized, exportedName);
    extraPartial = traceState.extraPartial;
    if (traceState.note !== undefined) notes.push(traceState.note);
  }
  const scopedFiles = scopedFilesOf(ws, scope);
  if (scopedFiles.length === 0 && !forceUnknown) {
    notes.push("empty scope: no files match the requested scope");
    forceUnknown = true;
  }
  const graph = check.normalized !== null ? graphForFile(ws, check.normalized) : ws.graph;
  return { scope, scopedFiles, normalizedTarget: check.normalized, forceUnknown, notes, extraPartial, graph };
}

function callerFilesFor(
  ws: CieQueryWorkspace,
  normalizedTarget: string,
  exportedName: string | undefined,
  includeTypeOnly: boolean,
  entrySourceNames: readonly (string | null)[],
): ReadonlySet<string> {
  const files = new Set<string>();
  const wanted = exportedName !== undefined ? [exportedName] : [...new Set(entrySourceNames.filter((n): n is string => n !== null && n !== "*"))];
  for (const name of wanted) {
    for (const caller of graphForFile(ws, normalizedTarget).callersOfBinding(normalizedTarget, name, { includeTypeOnly })) {
      files.add(caller.file);
    }
  }
  return files;
}

function collectImporterSections(
  ws: CieQueryWorkspace,
  input: QueryImportersInput & { readonly testsOnlyEffective?: boolean },
): { readonly direct: ImporterEvidence[]; readonly viaReexport: ImporterEvidence[]; readonly parts: RelationalMetaParts; readonly typeOnly: TypeOnlyMode } {
  const typeOnly = resolveTypeOnly(input, "exclude");
  const includeTypeOnly = typeOnly !== "exclude";
  const parts = relationalParts(ws, input, input.targetFile, input.exportedName);
  let direct: ImporterEvidence[] = [];
  let viaReexport: ImporterEvidence[] = [];
  if (parts.normalizedTarget !== null) {
    const raw = input.exportedName !== undefined
      ? parts.graph.importersOfBinding(parts.normalizedTarget, input.exportedName, { includeTypeOnly })
      : parts.graph.importersOfFile(parts.normalizedTarget, { includeTypeOnly });
    direct = raw.direct.map((e) => importerEvidenceOf(e, ws));
    viaReexport = raw.viaReexport.map((e) => importerEvidenceOf(e, ws));
  }
  if (typeOnly === "only") {
    direct = direct.filter((e) => e.isTypeOnly);
    viaReexport = viaReexport.filter((e) => e.isTypeOnly);
  }
  direct = direct.filter((e) => parts.scope.matches(e.file));
  viaReexport = viaReexport.filter((e) => parts.scope.matches(e.file));
  if (input.testsOnly === true || input.testsOnlyEffective === true) {
    direct = direct.filter((e) => e.isTest);
    viaReexport = viaReexport.filter((e) => e.isTest);
  }
  if (input.callsOnly === true && parts.normalizedTarget !== null) {
    const files = callerFilesFor(
      ws,
      parts.normalizedTarget,
      input.exportedName,
      includeTypeOnly,
      [...direct, ...viaReexport].map((e) => e.sourceName),
    );
    direct = direct.filter((e) => files.has(e.file));
    viaReexport = viaReexport.filter((e) => files.has(e.file));
  }
  return { direct: sortImporters(direct), viaReexport: sortImporters(viaReexport), parts, typeOnly };
}

export function queryImporters(
  ws: CieQueryWorkspace,
  input: QueryImportersInput,
): ImporterSections & EvidenceQueryMeta {
  const notes: string[] = [];
  const { limit, offset } = sanitizeLimitOffset(input, notes);
  const { direct, viaReexport, parts } = collectImporterSections(ws, input);
  const check = targetCheck(ws, input.targetFile);
  const meta = buildMeta(
    { ws, scopedFiles: parts.scopedFiles, scope: parts.scope, needsFacts: false, forceUnknown: parts.forceUnknown, extraPartial: parts.extraPartial, notes: [...parts.notes, ...notes], graph: parts.graph },
  );
  return {
    direct: pageOf(direct, limit, offset),
    viaReexport: pageOf(viaReexport, limit, offset),
    coverage: meta.coverage,
    unresolved: meta.unresolved,
    unresolvedTotal: meta.unresolvedTotal,
    limits: meta.limits,
    invalid: check.normalized === null ? [...check.invalid, ...meta.invalid] : meta.invalid,
  };
}

export function queryTests(
  ws: CieQueryWorkspace,
  input: QueryImportersInput,
): { readonly direct: EvidencePage<TestEvidence>; readonly viaReexport: EvidencePage<TestEvidence> } & EvidenceQueryMeta {
  const notes: string[] = [];
  const { limit, offset } = sanitizeLimitOffset(input, notes);
  const { direct, viaReexport, parts, typeOnly } = collectImporterSections(ws, { ...input, testsOnlyEffective: true });
  const includeTypeOnly = typeOnly !== "exclude";
  // Test candidates are not only importers: languages whose calls carry no
  // import edge (Erlang remote `mod:fun(...)` calls from eunit files, Go
  // same-package tests) exercise a binding from a test file that never
  // imports it. A verified caller in a test-classified file is an honest
  // test candidate for the binding; union those files here only (importer
  // sections above stay edge-derived and are never fabricated).
  let directAll = direct;
  let viaReexportAll = viaReexport;
  if (parts.normalizedTarget !== null && input.exportedName !== undefined) {
    const known = new Set([...direct, ...viaReexport].map((e) => e.file));
    const callerDirect: ImporterEvidence[] = [];
    const callerVia: ImporterEvidence[] = [];
    for (const caller of parts.graph.callersOfBinding(parts.normalizedTarget, input.exportedName, { includeTypeOnly })) {
      if (known.has(caller.file)) continue;
      if (!parts.scope.matches(caller.file)) continue;
      if (!isAnyTestPath(ws, caller.file)) continue;
      const callerIsTypeOnly = caller.chain.some((s) => s.isTypeOnly);
      if (typeOnly === "only" && !callerIsTypeOnly) continue;
      known.add(caller.file);
      const entry: ImporterEvidence = {
        file: caller.file,
        localName: caller.localName,
        sourceName: input.exportedName,
        specifier: caller.specifier,
        via: caller.via,
        isTypeOnly: callerIsTypeOnly,
        isTest: true,
        resolutionTargetFile: parts.normalizedTarget,
        confidence: caller.confidence,
        provenance: "resolved-config",
        chain: typedChain(caller.chain),
      };
      (caller.via === "re-export" ? callerVia : callerDirect).push(entry);
    }
    if (callerDirect.length > 0 || callerVia.length > 0) {
      directAll = sortImporters([...direct, ...callerDirect]);
      viaReexportAll = sortImporters([...viaReexport, ...callerVia]);
    }
  }
  const attachCalls = (entries: ImporterEvidence[]): TestEvidence[] =>
    entries.map((entry) => {
      let calls: CallerCallEvidence[] = [];
      if (parts.normalizedTarget !== null) {
        const wanted = input.exportedName !== undefined ? [input.exportedName] : entry.sourceName !== null && entry.sourceName !== "*" ? [entry.sourceName] : [];
        for (const name of wanted) {
          calls = calls.concat(
            parts.graph
              .callersOfBinding(parts.normalizedTarget, name, { includeTypeOnly })
              .filter((c) => c.file === entry.file)
              .map((c) => ({
                calleeText: c.calleeText,
                calleeKind: c.calleeKind,
                localName: c.localName,
                enclosingName: c.enclosingName,
                range: c.range,
              })),
          );
        }
        calls.sort((a, b) => a.range.startUtf16 - b.range.startUtf16 || a.calleeText.localeCompare(b.calleeText));
      }
      return { ...entry, calls };
    });
  const check = targetCheck(ws, input.targetFile);
  const meta = buildMeta(
    { ws, scopedFiles: parts.scopedFiles, scope: parts.scope, needsFacts: false, forceUnknown: parts.forceUnknown, extraPartial: parts.extraPartial, notes: [...parts.notes, ...notes], graph: parts.graph },
  );
  return {
    direct: pageOf(attachCalls(directAll), limit, offset),
    viaReexport: pageOf(attachCalls(viaReexportAll), limit, offset),
    coverage: meta.coverage,
    unresolved: meta.unresolved,
    unresolvedTotal: meta.unresolvedTotal,
    limits: meta.limits,
    invalid: check.normalized === null ? [...check.invalid, ...meta.invalid] : meta.invalid,
  };
}

// ---------------------------------------------------------------------------
// queryCallers
// ---------------------------------------------------------------------------

export interface CallerEvidence {
  readonly file: string;
  readonly localName: string;
  readonly calleeText: string;
  readonly calleeKind: "call" | "new" | "tagged-template";
  readonly enclosingName: string | null;
  /** Range of the enclosing declaration when syntax facts provide it; never fabricated. */
  readonly enclosingRange?: SyntaxRange;
  readonly range: SyntaxRange;
  readonly via: "direct" | "re-export";
  readonly specifier: string;
  readonly isTypeOnly: boolean;
  readonly isTest: boolean;
  readonly confidence: ResolverConfidence;
  readonly provenance: "resolved-config" | "verified-syntax";
  readonly chain: readonly MinimalProvenanceStep[];
}

export interface UnverifiedCallEvidence {
  readonly file: string;
  readonly calleeText: string;
  readonly calleeKind: "call" | "new" | "tagged-template";
  readonly localName: string;
  readonly enclosingName: string | null;
  readonly range: SyntaxRange;
  readonly reason: "no-verified-binding-origin";
  readonly confidence: "textual-candidate";
}

export interface QueryCallersInput extends EvidenceCommonOptions {
  readonly targetFile: string;
  readonly exportedName: string;
}

export function queryCallers(
  ws: CieQueryWorkspace,
  input: QueryCallersInput,
): EvidencePage<CallerEvidence> & EvidenceQueryMeta & { readonly unverified: readonly UnverifiedCallEvidence[] } {
  const notes: string[] = [];
  const { limit, offset } = sanitizeLimitOffset(input, notes);
  const typeOnly = resolveTypeOnly(input, "exclude");
  const includeTypeOnly = typeOnly !== "exclude";
  const parts = relationalParts(ws, input, input.targetFile, input.exportedName);
  const items: CallerEvidence[] = [];
  const resolvedKeys = new Set<string>();
  if (parts.normalizedTarget !== null) {
    for (const caller of parts.graph.callersOfBinding(parts.normalizedTarget, input.exportedName, { includeTypeOnly })) {
      const isTypeOnly = caller.chain.some((s) => s.isTypeOnly);
      if (typeOnly === "only" && !isTypeOnly) continue;
      if (!parts.scope.matches(caller.file)) continue;
      if (input.testsOnly === true && !isAnyTestPath(ws, caller.file)) continue;
      resolvedKeys.add(`${caller.file}:${caller.range.startUtf16}:${caller.range.endUtf16}`);
      const facts = factsOfFile(ws, caller.file);
      const enclosingDecl =
        caller.enclosingName !== null
          ? facts?.declarations.find((d) => d.name === caller.enclosingName)
          : undefined;
      items.push({
        file: caller.file,
        localName: caller.localName,
        calleeText: caller.calleeText,
        calleeKind: caller.calleeKind,
        enclosingName: caller.enclosingName,
        ...(enclosingDecl !== undefined ? { enclosingRange: enclosingDecl.range } : {}),
        range: caller.range,
        via: caller.via,
        specifier: caller.specifier,
        isTypeOnly,
        isTest: isAnyTestPath(ws, caller.file),
        confidence: caller.confidence,
        provenance: caller.confidence === "verified-syntax" ? "verified-syntax" : "resolved-config",
        chain: typedChain(caller.chain),
      });
    }
  }
  items.sort(
    (a, b) => a.file.localeCompare(b.file) || a.range.startUtf16 - b.range.startUtf16 || a.calleeText.localeCompare(b.calleeText),
  );

  // Unverified textual candidates: syntax call facts with no verified binding
  // origin. Plain calls count when the callee equals the exported name (and is
  // not shadowed by a local declaration) or is the local alias of an unresolved
  // import of this binding; member calls count only for namespace imports of
  // the target. Member decoys such as `JSON.stringify` never qualify: their
  // base is not a namespace import of the target binding.
  const unverified: UnverifiedCallEvidence[] = [];
  if (parts.normalizedTarget !== null) {
    for (const file of parts.scopedFiles) {
      const facts = factsOfFile(ws, file);
      if (facts === undefined) continue;
      if (input.testsOnly === true && !isAnyTestPath(ws, file)) continue;
      const declNames = new Set(facts.declarations.map((d) => d.name).filter((n): n is string => n !== null));
      const importedLocals = new Set<string>();
      const unresolvedImportLocals = new Set<string>();
      const namespaceCandidateLocals = new Set<string>();
      for (const stmt of facts.imports) {
        for (const binding of stmt.bindings) {
          if (binding.localName === null) continue;
          importedLocals.add(binding.localName);
          if (stmt.specifier === null) continue;
          const resolution = graphForFile(ws, file).resolveModule(file, stmt.specifier);
          if (binding.kind === "namespace") {
            // Member candidates stay honest only when the namespace target does
            // not provably bind this name to a different origin.
            if (resolution.status !== "resolved" || resolution.targetFile === undefined) {
              namespaceCandidateLocals.add(binding.localName);
            } else if (graphForFile(ws, resolution.targetFile).traceExport(resolution.targetFile, input.exportedName).status !== "resolved") {
              namespaceCandidateLocals.add(binding.localName);
            }
            continue;
          }
          const wanted = binding.kind === "default" ? "default" : binding.sourceName;
          if (wanted === null) continue;
          // Only bindings that could plausibly be the queried one (same source
          // name, or a whole-module default import) can be unverified
          // candidates; a binding proven to resolve elsewhere is excluded
          // below via `importedLocals` (the 923-candidate Hono defect).
          if (wanted !== input.exportedName && binding.kind !== "default") continue;
          if (resolution.status !== "resolved" || resolution.targetFile === undefined) {
            // An unresolved whole-module import only counts when its local
            // name is the queried name; unrelated unresolved defaults
            // (e.g. every external `require('supertest')`) must not flood
            // the candidate set. Resolved-but-untraceable defaults below
            // stay candidates unconditionally.
            if (wanted === input.exportedName || binding.localName === input.exportedName) {
              unresolvedImportLocals.add(binding.localName);
            }
          } else if (graphForFile(ws, resolution.targetFile).traceExport(resolution.targetFile, wanted).status !== "resolved") {
            unresolvedImportLocals.add(binding.localName);
          }
        }
      }
      for (const call of facts.calls) {
        if (call.calleeBaseName === null) continue;
        const key = `${file}:${call.range.startUtf16}:${call.range.endUtf16}`;
        if (resolvedKeys.has(key)) continue;
        let qualifies = false;
        if (call.calleePropertyName === null && call.calleeText === call.calleeBaseName) {
          qualifies =
            unresolvedImportLocals.has(call.calleeBaseName) ||
            (!importedLocals.has(call.calleeBaseName) &&
              call.calleeBaseName === input.exportedName &&
              !declNames.has(call.calleeBaseName));
        } else if (call.calleePropertyName === input.exportedName) {
          qualifies = namespaceCandidateLocals.has(call.calleeBaseName);
        }
        if (!qualifies) continue;
        unverified.push({
          file,
          calleeText: call.calleeText,
          calleeKind: call.kind,
          localName: call.calleeBaseName,
          enclosingName: call.enclosingName,
          range: call.range,
          reason: "no-verified-binding-origin",
          confidence: "textual-candidate",
        });
      }
    }
    unverified.sort(
      (a, b) => a.file.localeCompare(b.file) || a.range.startUtf16 - b.range.startUtf16 || a.calleeText.localeCompare(b.calleeText),
    );
  }

  const check = targetCheck(ws, input.targetFile);
  const meta = buildMeta(
    {
      ws,
      scopedFiles: parts.scopedFiles,
      scope: parts.scope,
      needsFacts: false,
      forceUnknown: parts.forceUnknown,
      extraPartial: parts.extraPartial || unverified.length > 0,
      notes: [...parts.notes, ...notes],
      graph: parts.graph,
    },
  );
  const page = pageOf(items, limit, offset);
  return {
    ...page,
    unverified,
    coverage: meta.coverage,
    unresolved: meta.unresolved,
    unresolvedTotal: meta.unresolvedTotal,
    limits: meta.limits,
    invalid: check.normalized === null ? [...check.invalid, ...meta.invalid] : meta.invalid,
  };
}

// ---------------------------------------------------------------------------
// queryExporters / queryExportChain
// ---------------------------------------------------------------------------

export interface ExporterEvidence {
  readonly file: string;
  readonly exportedName: string;
  readonly sourceName: string | null;
  readonly localName: string | null;
  readonly isTypeOnly: boolean;
  readonly isReExport: boolean;
  readonly status: "resolved" | "unresolved" | "ambiguous";
  readonly confidence: ResolverConfidence;
  readonly statementText?: string;
  readonly statementRange?: SyntaxRange;
  readonly origin?: { readonly file: string; readonly name: string | null; readonly kind: string; readonly exportedName?: string };
  readonly chain: readonly MinimalProvenanceStep[];
}

export interface QueryExportersInput extends EvidenceCommonOptions {
  readonly targetFile: string;
  readonly exportedName?: string;
}

export function queryExporters(
  ws: CieQueryWorkspace,
  input: QueryExportersInput,
): EvidencePage<ExporterEvidence> & EvidenceQueryMeta {
  const notes: string[] = [];
  const { limit, offset } = sanitizeLimitOffset(input, notes);
  const typeOnly = resolveTypeOnly(input, "exclude");
  const parts = relationalParts(ws, input, input.targetFile, input.exportedName);
  let items: ExporterEvidence[] = [];
  if (parts.normalizedTarget !== null) {
    items = parts.graph
      .findExporters(parts.normalizedTarget, input.exportedName)
      .filter((e) => parts.scope.matches(e.file))
      .filter((e) => input.testsOnly !== true || isAnyTestPath(ws, e.file))
      .filter((e) => typeOnly === "include" || (typeOnly === "only" ? e.isTypeOnly : !e.isTypeOnly))
      .map((e) => ({
        file: e.file,
        exportedName: e.exportedName,
        sourceName: e.sourceName,
        localName: e.localName,
        isTypeOnly: e.isTypeOnly,
        isReExport: e.isReExport,
        status: e.status,
        confidence: e.confidence,
        ...(e.statementText !== undefined ? { statementText: e.statementText } : {}),
        ...(e.statementRange !== undefined ? { statementRange: e.statementRange } : {}),
        ...(e.origin !== undefined
          ? {
              origin: {
                file: e.origin.file,
                name: e.origin.name,
                kind: e.origin.kind,
                ...(e.origin.exportedName !== undefined ? { exportedName: e.origin.exportedName } : {}),
              },
            }
          : {}),
        chain: typedChain(e.chain),
      }));
  }
  items.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.exportedName.localeCompare(b.exportedName) ||
      (a.statementRange?.startUtf16 ?? 0) - (b.statementRange?.startUtf16 ?? 0),
  );
  const check = targetCheck(ws, input.targetFile);
  const meta = buildMeta(
    { ws, scopedFiles: parts.scopedFiles, scope: parts.scope, needsFacts: false, forceUnknown: parts.forceUnknown, extraPartial: parts.extraPartial, notes: [...parts.notes, ...notes], graph: parts.graph },
  );
  return {
    ...pageOf(items, limit, offset),
    coverage: meta.coverage,
    unresolved: meta.unresolved,
    unresolvedTotal: meta.unresolvedTotal,
    limits: meta.limits,
    invalid: check.normalized === null ? [...check.invalid, ...meta.invalid] : meta.invalid,
  };
}

export interface ExportChainResult extends EvidenceQueryMeta {
  readonly file: string;
  readonly exportedName: string;
  readonly status: "resolved" | "unresolved" | "ambiguous";
  readonly confidence: ResolverConfidence;
  readonly reason?: string;
  readonly origin?: { readonly file: string; readonly name: string | null; readonly kind: string; readonly exportedName?: string };
  readonly chain: readonly MinimalProvenanceStep[];
}

/** Re-export chain for one (file, exportedName), via the resolver's binding trace. */
export function queryExportChain(
  ws: CieQueryWorkspace,
  file: string,
  exportedName: string,
  options: EvidenceCommonOptions = {},
): ExportChainResult {
  const scope = buildScopeFilter(options);
  const notes: string[] = [];
  const normalized = normalizeWorkspacePath(file);
  if (normalized === null) {
    const meta = buildMeta({ ws, scopedFiles: [], scope, needsFacts: false, forceUnknown: true, notes: [...notes, `target path "${file}" is not a valid workspace-relative path`] });
    return { ...meta, file, exportedName, status: "unresolved", confidence: "unresolved", reason: "invalid-path", chain: [], invalid: [{ path: file, reason: "invalid-path" }, ...meta.invalid] };
  }
  if (exportedName.length === 0) {
    const meta = buildMeta({ ws, scopedFiles: [], scope, needsFacts: false, forceUnknown: true, notes: ["empty exported name"] });
    return { ...meta, file: normalized, exportedName, status: "unresolved", confidence: "unresolved", reason: "invalid-name", chain: [], invalid: [{ path: exportedName, reason: "invalid-name" }, ...meta.invalid] };
  }
  const graph = graphForFile(ws, normalized);
  const trace = graph.traceExport(normalized, exportedName);
  const chainFiles = [...new Set([normalized, ...trace.chain.map((s) => s.file).filter((f) => graph.files.includes(f) || ws.graph.files.includes(f))])];
  const scopedFiles = options.include === undefined && options.exclude === undefined && options.scope === undefined
    ? chainFiles
    : chainFiles.filter((f) => scope.matches(f));
  const forceUnknown = trace.reason === "file-not-in-snapshot";
  if (forceUnknown) notes.push(`file "${normalized}" is not in the snapshot`);
  const meta = buildMeta({
    ws,
    scopedFiles,
    scope,
    needsFacts: false,
    forceUnknown,
    extraPartial: trace.status !== "resolved",
    notes,
    graph,
  });
  return {
    ...meta,
    file: normalized,
    exportedName,
    status: trace.status,
    confidence: trace.confidence,
    ...(trace.reason !== undefined ? { reason: trace.reason } : {}),
    ...(trace.origin !== undefined
      ? {
          origin: {
            file: trace.origin.file,
            name: trace.origin.name,
            kind: trace.origin.kind,
            ...(trace.origin.exportedName !== undefined ? { exportedName: trace.origin.exportedName } : {}),
          },
        }
      : {}),
    chain: typedChain(trace.chain),
  };
}

// ---------------------------------------------------------------------------
// queryImpact
// ---------------------------------------------------------------------------

export interface QueryImpactInput extends EvidenceCommonOptions {
  readonly targetFile: string;
  readonly exportedName?: string;
  readonly callsOnly?: boolean;
}

export interface ImpactResult extends EvidenceQueryMeta {
  readonly importers: ImporterSections;
  readonly tests: { readonly direct: EvidencePage<TestEvidence>; readonly viaReexport: EvidencePage<TestEvidence> };
  readonly exporters: EvidencePage<ExporterEvidence>;
  readonly callers: EvidencePage<CallerEvidence>;
  /** Unverified textual caller candidates for the binding; empty for file-level impact. */
  readonly unverifiedCalls: readonly UnverifiedCallEvidence[];
}

function weakening(a: CieCoverage, b: CieCoverage): CieCoverage {
  const rank = (c: CieCoverage): number => (c === "complete-within-scope" ? 0 : c === "partial" ? 1 : 2);
  return rank(a) >= rank(b) ? a : b;
}

/**
 * Composed impact candidates: resolved importers (direct/via-reexport), test
 * candidates, exporters, and verified callers, each section labelled with its
 * own provenance/confidence and paginated independently. Unverified textual
 * calls are reported separately and never counted as impact proof.
 */
export function queryImpact(ws: CieQueryWorkspace, input: QueryImpactInput): ImpactResult {
  const importers = queryImporters(ws, input);
  const tests = queryTests(ws, input);
  const exporters = queryExporters(ws, input);
  let callers: EvidencePage<CallerEvidence> = { items: [], total: 0, limit: 0, offset: 0, nextOffset: null };
  let unverifiedCalls: readonly UnverifiedCallEvidence[] = [];
  let callersCoverage: CieCoverage = importers.coverage;
  if (input.exportedName !== undefined) {
    const resolved = queryCallers(ws, { ...input, targetFile: input.targetFile, exportedName: input.exportedName });
    callers = { items: resolved.items, total: resolved.total, limit: resolved.limit, offset: resolved.offset, nextOffset: resolved.nextOffset };
    unverifiedCalls = resolved.unverified;
    callersCoverage = resolved.coverage;
  }
  const limits = [...new Set([...importers.limits, ...tests.limits, ...exporters.limits])];
  const invalid = importers.invalid;
  return {
    importers: { direct: importers.direct, viaReexport: importers.viaReexport },
    tests: { direct: tests.direct, viaReexport: tests.viaReexport },
    exporters,
    callers,
    unverifiedCalls,
    coverage: weakening(weakening(importers.coverage, tests.coverage), weakening(exporters.coverage, callersCoverage)),
    unresolved: importers.unresolved,
    unresolvedTotal: importers.unresolvedTotal,
    limits,
    invalid,
  };
}
