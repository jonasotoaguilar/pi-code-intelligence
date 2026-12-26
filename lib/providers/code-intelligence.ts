/**
 * CIE `StructuralProvider` adapter (T6, S1-S5/S7): serves the existing
 * structural-provider contract from the first-party CIE layers
 * (`lib/code-intelligence/snapshot.ts` + `query.ts`/`resolver.ts`/
 * `syntax.ts`) instead of an external index binary. No shell, no spawned
 * processes, no TypeScript-compiler runtime dependency, and no work at
 * import time: a workspace snapshot loads lazily on first use per
 * workspace+scope key, is cached in memory, and is rebuilt by `synchronize`.
 *
 * Honesty rules mirrored from the existing structural provider: every returned ref is
 * verified against current bytes (`readSourceRange` with the snapshot's
 * content hash), real snapshot incompleteness (truncation/skips of supported
 * files, parse gaps) downgrades `ready` to `degraded` and `ok` to `partial`,
 * `impact`/`callees` never claim completeness, and ordinary failures are
 * typed outcomes, never throws. Purely informational notes never force that
 * downgrade on their own: snapshot counts of unsupported files and
 * policy-excluded directories (the textual provider's territory, not a CIE
 * gap), the resolver's unconditional slice limits (dynamic `import()`,
 * tsconfig `extends`), and the textual class-name recovery note. They ride
 * along in `limits` only when the outcome is partial/unknown for a real
 * reason; a `complete-within-scope` result carries no such noise, so
 * retrieval (which recomputes completeness from `limits`) and the strict
 * rule's no-Limitations trust condition can both see the honest complete.
 * A dynamic `import()` only counts as a caller/importer gap when its literal
 * specifier actually resolves to the queried target file; unresolved entries
 * only count when they name the queried binding (or live in its file).
 *
 * Multi-language syntax tier: files the snapshot loads under the 13
 * `syntax-multilang.ts` grammars (python/rust/go/java/c/cpp/csharp/ruby/lua/
 * bash/json/yaml/php) are parsed once per cached snapshot/open (eagerly at entry
 * build, bounded, deadline-checked between files; never re-parsed per query,
 * no parse roots retained — only plain facts), and the committed
 * `resolver-multilang.ts` graph is built once over those facts and attached
 * to the query workspace. `search` matches their declarations, import-like
 * statement bindings, and JSON/YAML top-level keys with the same
 * byte-verified refs as JS/TS. `relationships`/`impact` for multi-language
 * declarations run that graph (callers/importers/tests/exporters/callees)
 * with the same verified-ref mapping as JS/TS; dynamic or ambiguous
 * constructs surface as partial/unresolved, never silently complete. Only
 * grammars with no code relationships (JSON/YAML structural keys) return
 * terminal `unsupported` (`multilang-relationships-unsupported`) so an
 * injected fallback can answer; without a fallback that unsupported outcome
 * is the honest answer. Parser failures and grammar-unavailable files
 * become named gaps, never throws.
 *
 * Fallback: an injected `fallback` structural provider is consulted exactly
 * once, only for terminal CIE outcomes (`unsupported`, `denied`,
 * `backend-failure` — which includes missing-index/missing-backend reasons),
 * with the same ctx/query. Valued fallback results are prefixed with a
 * `fallback:cie-…` limit and downgraded to `partial`; delegated evidence keeps
 * the fallback provider's own provenance, and this provider exposes its
 * `providerName` plus the fallback's label (`fallbackProviderName`, when the
 * injected fallback declares one) so retrieval can report delegation honestly.
 * `ok`/`no-matches`/`partial`/`stale`/`timeout`/`cancelled` results from CIE
 * itself never delegate. `snapshot()` stays typed-unsupported (the CIE
 * in-memory snapshot is not a consistent exported snapshot) and `close()`
 * only clears this provider's own caches.
 */

import { access, lstat, readdir, readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type {
  Evidence,
  EvidenceOutcome,
  EvidenceResult,
  FailureReason,
  ImpactQuery,
  IndexStatus,
  Outcome,
  ProviderCapabilities,
  ProviderOpenResult,
  RelationQuery,
  SourceRef,
  StaleLocation,
  SymbolQuery,
  SyncResult,
  UnsupportedOutcome,
} from "../../contracts/evidence.ts";
import type { StructuralProvider } from "../../contracts/ports.ts";
import type { RequestContext } from "../../contracts/workspace.ts";
import { readSourceRange, verifySourceRange } from "../workspace/source.ts";
import {
  SNAPSHOT_DEFAULT_EXCLUDE_DIRS,
  loadWorkspaceSnapshot,
  type SnapshotLoader,
  type SnapshotLoadOutcome,
  type WorkspaceSnapshot,
} from "../code-intelligence/snapshot.ts";
import {
  DYNAMIC_IMPORT_PRESENT_LIMIT,
  MULTILANG_RELATIONSHIP_GRAMMARS,
  attachMultilangFacts,
  buildQueryWorkspace,
  queryCallers,
  queryImpact,
  queryImporters,
  queryStatements,
  type CieQueryWorkspace,
  type QueryUnresolvedEvidence,
} from "../code-intelligence/query.ts";
import { RESOLVER_DYNAMIC_IMPORT_LIMIT, RESOLVER_TSCONFIG_LIMIT } from "../code-intelligence/resolver.ts";
import { syntaxGrammarForPath } from "../code-intelligence/syntax.ts";
import type { SyntaxAstBackend, SyntaxBackendLoader, SyntaxRange as CieRange } from "../code-intelligence/syntax.ts";
import {
  ensureWasmGrammar,
  extractMultilangSyntaxFactsFromSource,
  isWasmGrammarLoaded,
  loadDefaultMultilangBackend,
  MULTILANG_CUSTOM_FILE_GRAMMARS,
  MULTILANG_SFC_GRAMMARS,
  MULTILANG_WASM_GRAMMARS,
  multilangGrammarForPath,
  type MultilangAstBackend,
  type MultilangBackendLoader,
  type MultilangSyntaxFileFacts,
} from "../code-intelligence/syntax-multilang.ts";
import type { CieIndexManager, CieWorkspaceHandle } from "../code-intelligence/indexer.ts";
import { MULTILANG_RESOLVER_LIMITS } from "../code-intelligence/resolver-multilang.ts";
import {
  CommentFactCache,
  commentDeclarationsKey,
  commentLanguageForPath,
  type CommentDeclarationInput,
  type CommentFact,
} from "../code-intelligence/comment-index.ts";
import {
  classifyLexicalQuery,
  createFieldedLexicalIndex,
  type FieldedLexicalIndex,
  type LexicalDocumentInput,
  type LexicalField,
} from "../intelligence/retrieval/fielded-lexical.ts";

/** Report label of the native CIE provider, in evidence provenance and coverage. */
export const CODE_INTELLIGENCE_PROVIDER_NAME = "cie";

/**
 * Relationship-capable multilang grammars for this provider: the query-tier set
 * plus `php` (T22 — the multilang resolver graph carries PHP relationships)
 * and the SFC grammars `vue`/`svelte`/`astro` (T22 — script/frontmatter blocks
 * delegate to TS/JS; the shared query-tier set in `query.ts` is extended here
 * until that module is in scope for the same change).
 */
const MULTILANG_RELATIONSHIP_GRAMMARS_WITH_PHP: ReadonlySet<string> = new Set([
  ...MULTILANG_RELATIONSHIP_GRAMMARS,
  "php",
  ...MULTILANG_SFC_GRAMMARS,
  "arkts",
  "razor",
  ...MULTILANG_WASM_GRAMMARS,
]);

export interface CodeIntelligenceProviderOptions {
  /** Delegated to once on terminal CIE outcomes only; never consulted otherwise. */
  readonly fallback?: StructuralProvider;
  /** Snapshot loader seam (tests/injectable caches); defaults to the real safe loader. */
  readonly snapshotLoader?: SnapshotLoader;
  /**
   * Optional background index manager (`lib/code-intelligence/indexer.ts`):
   * when supplied, workspace loading goes through its content-addressed
   * manifest/fact store — unchanged blobs are reused across worktrees and
   * sessions instead of being re-parsed, and `synchronize` becomes a
   * manifest refresh. Wins over `snapshotLoader`. The provider still owns
   * its in-memory entry cache, but a warm hit is gated on the manager: a
   * pending/refreshing/stale workspace or a moved store manifest revision
   * misses the entry and rebuilds from the manager's current snapshot
   * (in addition to the on-disk HEAD-token gate), and per-ref byte
   * verification is unchanged.
   */
  readonly indexManager?: CieIndexManager;
  /** Also close the injected index manager on provider `close()` (default false: the manager outlives the provider). */
  readonly closeIndexManager?: boolean;
  /** ast-grep backend seam forwarded to `buildQueryWorkspace`. */
  readonly backend?: SyntaxAstBackend;
  readonly loadBackend?: SyntaxBackendLoader;
  /** Multi-language backend loader seam; defaults to the batched `@ast-grep/napi` loader in `syntax-multilang.ts`. */
  readonly loadMultilangBackend?: MultilangBackendLoader;
  readonly maxFiles?: number;
  readonly maxBytes?: number;
  readonly maxFileBytes?: number;
  readonly excludeDirs?: readonly string[];
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly includeHidden?: boolean;
  /**
   * ADR-0018 in-memory fielded lexical prototype gate (default off): builds
   * a per-entry fielded BM25-like index over declarations + comment/doc
   * facts and lets explanatory/prose/tag queries reach inferred lexical
   * candidates. Off (or unset): provider output is byte-identical to the
   * pre-prototype behavior. No SQLite schema change, no new store: when an
   * `indexManager` is present, comment facts persist in its existing
   * content-addressed `blob_facts` store and are reused without
   * re-extraction (gate-off performs no lookup or write). The parent
   * wires `features.fieldedLexical` config to this option.
   */
  readonly fieldedLexical?: boolean;
  /** Optional per-field weight overrides for the fielded lexical index (ablation seam). */
  readonly fieldedLexicalWeights?: Partial<Record<LexicalField, number>>;
  /** Optional bounds for the in-memory fielded lexical index. */
  readonly fieldedLexicalLimits?: { readonly maxDocuments?: number; readonly maxTermsPerDocument?: number; readonly maxTotalTerms?: number };
}

/** Query for the provider's `searchLexical` seam (parent-wired, not part of `StructuralProvider`). */
export interface SearchLexicalQuery {
  readonly term?: string;
  readonly query?: string;
  readonly limit?: number;
  readonly weights?: Partial<Record<LexicalField, number>>;
  readonly fields?: readonly LexicalField[];
}

/** CIE provider plus the ADR-0018 lexical seam the retrieval layer may call when gated on. */
export interface CodeIntelligenceProvider extends StructuralProvider {
  searchLexical(ctx: RequestContext, query: SearchLexicalQuery): Promise<EvidenceOutcome>;
}

const SUPPORTED_LANGUAGES: readonly string[] = ["javascript", "typescript"];
const RESOLVER_CONFIG_BASENAMES: ReadonlySet<string> = new Set(["package.json", "tsconfig.json", "jsconfig.json", ".luaurc", "DESCRIPTION"]);
const EMPTY_MULTILANG_FACTS: ReadonlyMap<string, MultilangSyntaxFileFacts> = new Map();
const NO_PENDING = { added: 0, modified: 0, removed: 0 } as const;

interface FileFingerprint { readonly size: number; readonly mtimeMs: number; readonly ctimeMs: number; readonly ino: number }
interface DirFingerprint { readonly mtimeMs: number; readonly ctimeMs: number; readonly ino: number; readonly names: readonly string[] }
/** Stat-only fingerprint of the indexed files plus every visited directory listing; no file bytes are read to revalidate. */
interface WorkspaceFingerprint {
  readonly root: string;
  readonly files: ReadonlyMap<string, FileFingerprint>;
  readonly dirs: ReadonlyMap<string, DirFingerprint>;
}

interface CachedWorkspace {
  readonly snapshot: WorkspaceSnapshot;
  readonly ws: CieQueryWorkspace;
  /** path → snapshot content hash, for current-bytes verification. */
  readonly hashByPath: ReadonlyMap<string, string>;
  /** Plain multi-language syntax facts by path (no parse roots retained); empty until attached at entry build. */
  readonly multilangFacts: ReadonlyMap<string, MultilangSyntaxFileFacts>;
  /** Named gaps for multi-language files that could not be parsed cleanly. */
  readonly multilangGaps: readonly string[];
  /** On-disk git HEAD token captured at build; a change forces a rebuild even when ctx identity is stale. */
  readonly diskHeadToken?: string;
  /** Store manifest revision this entry was built from (manager-backed builds only); a moved store revision forces a rebuild. */
  readonly managerRevision?: number;
  /** Bounded stat fingerprint captured at build (manager-less builds only); a cache hit is served only while it still matches. */
  readonly freshnessFingerprint?: WorkspaceFingerprint;
  /** Lazily built ADR-0018 in-memory fielded lexical index for this entry (gate-on only). */
  lexical?: CachedLexical;
}

type LexicalOrigin =
  | { readonly type: "declaration"; readonly file: string; readonly range: CieRange; readonly name: string; readonly kind: string; readonly signature: string }
  | { readonly type: "comment"; readonly file: string; readonly range: CieRange; readonly text: string };

interface CachedLexical {
  readonly index: FieldedLexicalIndex;
  readonly originsById: ReadonlyMap<string, LexicalOrigin>;
  /** Named comment-persistence gaps from this build (unusable/not-cached stored facts). */
  readonly gaps: readonly string[];
}

interface SearchCandidate {
  readonly file: string;
  readonly range: CieRange;
  readonly name: string;
  readonly symbolKind: string;
  readonly signature?: string;
  readonly declaration: boolean;
  readonly statementKind?: string;
  readonly targetKind?: string;
  readonly operation: string;
  /** Lexical textual-candidate facts: provider evidence is "inferred", never "verified". */
  readonly inferred?: boolean;
}

type EnsureResult =
  | { readonly kind: "ready"; readonly entry: CachedWorkspace }
  | { readonly kind: "denied"; readonly reason: Extract<Outcome<unknown>, { status: "denied" }>["reason"]; readonly detail: string }
  | { readonly kind: "cancelled" }
  | { readonly kind: "timeout"; readonly deadlineMs: number }
  | { readonly kind: "missing"; readonly detail: string }
  | { readonly kind: "backend-failure"; readonly reason: FailureReason; readonly detail: string };

function dedupe(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

/**
 * Best-effort on-disk HEAD token for a checkout root: `ref@sha` (or the
 * detached sha), `ref@` when no loose/packed sha resolves, `""` when the
 * root carries no readable `.git`. Handles linked worktrees (`.git` file +
 * `commondir`). A few small reads; never throws.
 */
async function readDiskHeadToken(root: string): Promise<string> {
  try {
    let gitDir = join(root, ".git");
    try {
      const dotGit = await readFile(join(root, ".git"), "utf8");
      const m = /^gitdir:\s*(.+)$/m.exec(dotGit);
      if (m !== null) {
        const target = (m[1] as string).trim();
        gitDir = isAbsolute(target) ? target : resolve(root, target);
      }
    } catch { /* `.git` is a directory (normal checkout) or absent */ }
    const headText = (await readFile(join(gitDir, "HEAD"), "utf8")).trim().split("\n")[0]?.trim() ?? "";
    if (headText === "") return "";
    if (!headText.startsWith("ref:")) return headText.slice(0, 128);
    const ref = headText.slice(4).trim();
    let commonDir = gitDir;
    try {
      const common = (await readFile(join(gitDir, "commondir"), "utf8")).trim();
      if (common !== "") commonDir = isAbsolute(common) ? common : resolve(gitDir, common);
    } catch { /* main worktree: refs live in gitDir itself */ }
    for (const base of [gitDir, commonDir]) {
      try {
        const sha = (await readFile(join(base, ref), "utf8")).trim().split(/\s+/)[0] ?? "";
        if (sha !== "") return `${ref}@${sha}`;
      } catch { /* try next base / packed-refs */ }
    }
    try {
      const packed = await readFile(join(commonDir, "packed-refs"), "utf8");
      for (const line of packed.split("\n")) {
        if (line.endsWith(` ${ref}`)) return `${ref}@${line.split(/\s+/)[0] ?? ""}`;
      }
    } catch { /* no packed refs */ }
    return `${ref}@`;
  } catch {
    return "";
  }
}

const INFORMATIONAL_SNAPSHOT_LIMIT_PREFIXES = ["snapshot-unsupported-files:", "snapshot-excluded-dirs:"] as const;
const TEXTUAL_NAME_RECOVERY_PREFIX = "some exported class/function names are recovered textually";

/**
 * Informational limits: true statements about the slice/config that do not
 * hide evidence for the queried binding. They never force `partial`/`degraded`
 * on their own (see the header classification note).
 */
const MULTILANG_LIMIT_VALUES: ReadonlySet<string> = new Set(Object.values(MULTILANG_RESOLVER_LIMITS));

function isInformationalLimit(limit: string): boolean {
  return (
    MULTILANG_LIMIT_VALUES.has(limit) ||
    limit === RESOLVER_DYNAMIC_IMPORT_LIMIT ||
    limit === RESOLVER_TSCONFIG_LIMIT ||
    limit === DYNAMIC_IMPORT_PRESENT_LIMIT ||
    limit.startsWith(TEXTUAL_NAME_RECOVERY_PREFIX) ||
    INFORMATIONAL_SNAPSHOT_LIMIT_PREFIXES.some((prefix) => limit.startsWith(prefix))
  );
}

function partitionLimits(limits: readonly string[]): { readonly real: string[]; readonly informational: string[] } {
  const real: string[] = [];
  const informational: string[] = [];
  for (const limit of limits) {
    (isInformationalLimit(limit) ? informational : real).push(limit);
  }
  return { real, informational };
}

/** Unresolved entries that name the queried binding (or sit in its file) — the only ones that can hide evidence for it. */
function relevantUnresolved(
  entries: readonly QueryUnresolvedEvidence[],
  symbol: string,
  targetFiles: readonly string[],
): QueryUnresolvedEvidence[] {
  const targets = new Set(targetFiles);
  return entries.filter((entry) => {
    if (entry.sourceName === symbol || entry.localName === symbol || entry.exportedName === symbol) return true;
    if (targets.has(entry.file)) return true;
    if (entry.specifier !== null) {
      const spec = entry.specifier;
      for (const target of targetFiles) {
        const stem = target.replace(/\.[^/]+$/, "");
        if (spec === target || spec.endsWith(stem) || stem.endsWith(spec.replace(/^\.\//, ""))) return true;
      }
    }
    return false;
  });
}

function firstLine(text: string): string {
  return (text.split("\n")[0] ?? "").trim().slice(0, 240);
}

function isTerminalForFallback(outcome: Outcome<unknown>): boolean {
  return outcome.status === "unsupported" || outcome.status === "denied" || outcome.status === "backend-failure";
}

function terminalSummary(outcome: Outcome<unknown>): string {
  switch (outcome.status) {
    case "unsupported":
      return `unsupported:${outcome.capability}:${outcome.detail}`.slice(0, 200);
    case "denied":
      return `denied:${outcome.reason}:${outcome.detail}`.slice(0, 200);
    case "backend-failure":
      return `backend-failure:${outcome.reason}:${outcome.detail}`.slice(0, 200);
    default:
      return outcome.status;
  }
}

/** The only factors the CIE entry cache may depend on (F02/S42): each affects the code data itself. */
export interface CodeIntelligenceCacheKeyContext {
  readonly workspace: { readonly id: string; readonly root: string; readonly head?: string; readonly branch?: string };
  readonly authorizedScope: { readonly readRoots: Iterable<string>; readonly policyVersion: string | number };
  /** Conversation identity; accepted for call-site compatibility, never a cache factor. */
  readonly branchId?: string;
}

/** Workspace+scope identity plus git HEAD/branch freshness — never transcript position (F02). */
export function codeIntelligenceCacheKey(ctx: CodeIntelligenceCacheKeyContext): string {
  const roots = [...ctx.authorizedScope.readRoots].sort().join("\0");
  const workspaceKey = [ctx.workspace.id, ctx.workspace.root, roots, ctx.authorizedScope.policyVersion].join("\0");
  return [workspaceKey, ctx.workspace.head ?? "", ctx.workspace.branch ?? ""].join("\0");
}

export function createCodeIntelligenceProvider(options: CodeIntelligenceProviderOptions = {}): CodeIntelligenceProvider {
  const fallback = options.fallback;
  const loadSnapshot: SnapshotLoader = options.snapshotLoader ?? loadWorkspaceSnapshot;
  const indexManager = options.indexManager;
  const cache = new Map<string, CachedWorkspace>();
  const MAX_CACHED_WORKSPACES = 4;
  const cacheSet = (key: string, value: CachedWorkspace): void => {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, value);
    while (cache.size > MAX_CACHED_WORKSPACES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };
  const managerHandles = new Map<string, CieWorkspaceHandle>();
  // Observed-language reporting for `capabilities()` (mirrors the observed
  // pattern of the other structural provider): seeded with the fully
  // relationally-supported JS/TS languages, then unioned with every language
  // a loaded snapshot actually contained. `open`/`status` always report the
  // exact per-snapshot observed languages, never this union.
  const observedLanguages = new Set<string>(SUPPORTED_LANGUAGES);
  const commentCache = new CommentFactCache();
  const fieldedLexicalEnabled = options.fieldedLexical === true;

  /** Stable worktree/scope identity (manager-handle key): one handle per checkout+scope. */
  function workspaceKey(ctx: RequestContext): string {
    const roots = [...ctx.authorizedScope.readRoots].sort().join("\0");
    return [ctx.workspace.id, ctx.workspace.root, roots, ctx.authorizedScope.policyVersion].join("\0");
  }

  /**
   * Entry-cache key: workspace identity PLUS git branch/HEAD freshness tokens
   * (`workspace.head`/`workspace.branch` checkout metadata). F02/S42: the call's
   * conversation `branchId` is deliberately NOT a factor — CIE data depends only on
   * the code, and a transcript append must never invalidate it. A git branch switch
   * or HEAD move therefore misses the cache and rebuilds instead of serving the
   * previous branch's snapshot; same-token warm hits stay cheap (no rescan). The
   * on-disk `.git/HEAD` token validated in `ensure()` covers switches where ctx
   * identity is stale.
   */
  function cacheKey(ctx: RequestContext): string {
    return codeIntelligenceCacheKey(ctx);
  }

  function precheck(ctx: RequestContext): EnsureResult | null {
    if (ctx.signal.aborted) return { kind: "cancelled" };
    if (ctx.deadlineMs <= 1) return { kind: "timeout", deadlineMs: ctx.deadlineMs };
    return null;
  }

  function provenance(operation: string, revision: string): Evidence["provenance"] {
    return { provider: CODE_INTELLIGENCE_PROVIDER_NAME, operation, revision };
  }

  function languageOfPath(path: string): string | null {
    const jsGrammar = syntaxGrammarForPath(path);
    if (jsGrammar !== null) return jsGrammar === "JavaScript" ? "javascript" : "typescript";
    return multilangGrammarForPath(path);
  }

  function languagesOf(snapshot: WorkspaceSnapshot): readonly string[] {
    if (snapshot.languages !== undefined) return [...snapshot.languages].sort();
    const found = new Set<string>();
    for (const entry of snapshot.entries) {
      if (RESOLVER_CONFIG_BASENAMES.has(entry.path.slice(entry.path.lastIndexOf("/") + 1))) continue;
      const language = languageOfPath(entry.path);
      if (language !== null) found.add(language);
    }
    return [...found].sort();
  }

  function noteObservedLanguages(snapshot: WorkspaceSnapshot): void {
    for (const language of languagesOf(snapshot)) observedLanguages.add(language);
  }

  function parseErrorsOf(entry: CachedWorkspace): number {
    let count = 0;
    for (const facts of entry.ws.factsByPath.values()) {
      if (facts.grammar !== null && facts.parseStatus !== "ok") count += 1;
    }
    for (const facts of entry.multilangFacts.values()) {
      if (facts.parseStatus !== "ok") count += 1;
    }
    return count;
  }

  function snapshotDegraded(entry: CachedWorkspace): boolean {
    return (
      entry.snapshot.truncated ||
      entry.snapshot.limits.some((limit) => !isInformationalLimit(limit)) ||
      entry.snapshot.unresolved.length > 0 ||
      entry.ws.limits.length > 0 ||
      entry.multilangGaps.length > 0 ||
      parseErrorsOf(entry) > 0
    );
  }

  /** True when a literal dynamic `import(specifier)` in any fact file resolves to `targetFile`. */
  function dynamicImportTargets(entry: CachedWorkspace, targetFile: string): boolean {
    for (const [file, facts] of entry.ws.factsByPath) {
      for (const call of facts.calls) {
        if (call.calleeBaseName !== "import" || call.calleeText !== "import") continue;
        const literal = /(["'])([^"']*)\1/.exec(call.text);
        if (literal === null) continue;
        const resolution = entry.ws.graph.resolveModule(file, literal[2] as string);
        if (resolution.targetFile === targetFile) return true;
      }
    }
    return false;
  }

  function buildIndexStatus(ctx: RequestContext, entry: CachedWorkspace): IndexStatus {
    let nodes = 0;
    let edges = 0;
    for (const facts of entry.ws.factsByPath.values()) {
      nodes += facts.declarations.length + facts.statements.length;
      edges += facts.calls.length;
    }
    for (const facts of entry.multilangFacts.values()) {
      nodes += facts.declarations.length + facts.statements.length + facts.topLevelKeys.length;
      edges += facts.calls.length;
    }
    const degraded = snapshotDegraded(entry);
    return {
      initialized: true,
      state: degraded ? "degraded" : "ready",
      pendingChanges: { ...NO_PENDING },
      rebuildInProgress: false,
      reindexRecommended: false,
      parseErrors: parseErrorsOf(entry),
      languages: languagesOf(entry.snapshot),
      ...(degraded ? {} : { lastIndexed: entry.snapshot.loadedAt }),
      counts: { files: entry.snapshot.stats.files, nodes, edges },
      root: ctx.workspace.root,
    };
  }

  function missingIndexStatus(ctx: RequestContext): IndexStatus {
    return {
      initialized: false,
      state: "missing",
      pendingChanges: { ...NO_PENDING },
      rebuildInProgress: false,
      reindexRecommended: false,
      parseErrors: 0,
      languages: [],
      counts: { files: 0, nodes: 0, edges: 0 },
      root: ctx.workspace.root,
    };
  }

  function mapLoadOutcome(outcome: SnapshotLoadOutcome): EnsureResult | { readonly snapshot: WorkspaceSnapshot } {
    switch (outcome.status) {
      case "loaded":
        return { snapshot: outcome.snapshot };
      case "denied":
        return { kind: "denied", reason: outcome.reason, detail: outcome.detail };
      case "cancelled":
        return { kind: "cancelled" };
      case "timeout":
        return { kind: "timeout", deadlineMs: outcome.deadlineMs };
      case "invalid-root":
        if (/does not exist/i.test(outcome.detail)) return { kind: "missing", detail: outcome.detail };
        return { kind: "backend-failure", reason: "internal", detail: outcome.detail };
    }
  }

  async function buildEntry(ctx: RequestContext, snapshot: WorkspaceSnapshot): Promise<EnsureResult | CachedWorkspace> {
    try {
      const ws = await buildQueryWorkspace(snapshot.files, {
        ...(options.backend !== undefined ? { backend: options.backend } : {}),
        ...(options.loadBackend !== undefined ? { loadBackend: options.loadBackend } : {}),
      });
      const blocked = precheck(ctx);
      if (blocked !== null) return blocked;
      const hashByPath = new Map(snapshot.entries.map((e) => [e.path, e.contentHash]));
      return { snapshot, ws, hashByPath, multilangFacts: EMPTY_MULTILANG_FACTS, multilangGaps: [] };
    } catch (error) {
      return {
        kind: "backend-failure",
        reason: "internal",
        detail: `code-intelligence workspace build failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  async function loadEntryViaManager(ctx: RequestContext, forceRefresh = false, allowHeldReuse = false): Promise<EnsureResult | CachedWorkspace> {
    const manager = indexManager as CieIndexManager;
    const key = workspaceKey(ctx);
    let handle = managerHandles.get(key);
    if (handle === undefined) {
      const opened = await manager.openWorkspace({
        root: ctx.workspace.root,
        authorizedScope: ctx.authorizedScope,
        workspace: ctx.workspace,
        ...(options.include !== undefined ? { include: options.include } : {}),
        ...(options.exclude !== undefined ? { exclude: options.exclude } : {}),
        ...(options.excludeDirs !== undefined ? { excludeDirs: options.excludeDirs } : {}),
        ...(options.includeHidden !== undefined ? { includeHidden: options.includeHidden } : {}),
        ...(options.maxFiles !== undefined ? { maxFiles: options.maxFiles } : {}),
        ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
        ...(options.maxFileBytes !== undefined ? { maxFileBytes: options.maxFileBytes } : {}),
      });
      if (opened.status !== "ready") {
        return {
          kind: "backend-failure",
          reason: "internal",
          detail: `code-intelligence index manager unavailable: ${opened.reason}`,
        };
      }
      handle = opened.workspace;
      managerHandles.set(key, handle);
    }
    if (!forceRefresh && allowHeldReuse) {
      // Cheap held reuse: when this same manager already refreshed and holds
      // a fresh snapshot matching the store revision, reuse it instead of a
      // second full `refreshWorkspace` scan. `synchronize` (force) never
      // takes this path; a missing/stale/pending held state falls through.
      const held = typeof manager.heldWorkspaceSnapshot === "function" ? manager.heldWorkspaceSnapshot(handle) : null;
      if (held !== null) {
        return {
          snapshot: held.snapshot,
          ws: held.queryWorkspace,
          hashByPath: new Map(held.snapshot.entries.map((e) => [e.path, e.contentHash])),
          multilangFacts: EMPTY_MULTILANG_FACTS,
          multilangGaps: [],
          managerRevision: held.manifestRevision,
        };
      }
    }
    const refreshed = await manager.refreshWorkspace(handle, { signal: ctx.signal, deadlineMs: ctx.deadlineMs });
    switch (refreshed.status) {
      case "refreshed":
        return {
          snapshot: refreshed.snapshot,
          ws: refreshed.queryWorkspace,
          hashByPath: new Map(refreshed.snapshot.entries.map((e) => [e.path, e.contentHash])),
          multilangFacts: EMPTY_MULTILANG_FACTS,
          multilangGaps: [],
          managerRevision: refreshed.manifestRevision,
        };
      case "denied":
        return { kind: "denied", reason: refreshed.reason, detail: refreshed.detail };
      case "cancelled":
        return { kind: "cancelled" };
      case "timeout":
        return { kind: "timeout", deadlineMs: refreshed.deadlineMs };
      case "invalid-root":
        return /does not exist/i.test(refreshed.detail)
          ? { kind: "missing", detail: refreshed.detail }
          : { kind: "backend-failure", reason: "internal", detail: refreshed.detail };
      case "not-found":
        return { kind: "backend-failure", reason: "internal", detail: refreshed.detail };
      case "unavailable":
        return {
          kind: "backend-failure",
          reason: "missing-backend",
          detail: refreshed.detail !== undefined ? `${refreshed.reason}: ${refreshed.detail}` : refreshed.reason,
        };
    }
  }

  async function loadEntry(ctx: RequestContext, forceRefresh = false, allowHeldReuse = false): Promise<EnsureResult | CachedWorkspace> {
    const pre = precheck(ctx);
    if (pre !== null) return pre;
    if (indexManager !== undefined) {
      try {
        return await loadEntryViaManager(ctx, forceRefresh, allowHeldReuse);
      } catch (error) {
        return {
          kind: "backend-failure",
          reason: "internal",
          detail: `code-intelligence index manager failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    let outcome: SnapshotLoadOutcome;
    try {
      outcome = await loadSnapshot({
        root: ctx.workspace.root,
        authorizedScope: ctx.authorizedScope,
        workspace: ctx.workspace,
        ...(options.include !== undefined ? { include: options.include } : {}),
        ...(options.exclude !== undefined ? { exclude: options.exclude } : {}),
        ...(options.excludeDirs !== undefined ? { excludeDirs: options.excludeDirs } : {}),
        ...(options.includeHidden !== undefined ? { includeHidden: options.includeHidden } : {}),
        ...(options.maxFiles !== undefined ? { maxFiles: options.maxFiles } : {}),
        ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
        ...(options.maxFileBytes !== undefined ? { maxFileBytes: options.maxFileBytes } : {}),
        signal: ctx.signal,
        deadlineMs: ctx.deadlineMs,
      });
    } catch (error) {
      return {
        kind: "backend-failure",
        reason: "internal",
        detail: `code-intelligence snapshot load failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const mapped = mapLoadOutcome(outcome);
    if ("kind" in mapped) return mapped;
    return buildEntry(ctx, mapped.snapshot);
  }

  function emptyMultilangFacts(path: string, grammar: string | null, parseStatus: MultilangSyntaxFileFacts["parseStatus"], message: string): MultilangSyntaxFileFacts {
    return {
      path,
      grammar,
      language: grammar,
      parseStatus,
      provenance: "verified-syntax",
      confidence: "none",
      errors: [{ message }],
      truncated: false,
      limitReasons: [message],
      source: { byteLength: 0, utf16Length: 0, lineCount: 0 },
      statements: [],
      declarations: [],
      calls: [],
      topLevelKeys: [],
    };
  }

  /**
   * Parses every multi-language snapshot file once into plain facts and
   * attaches them (plus named gaps) to the freshly built entry. Resolver
   * config basenames are skipped: they are resolver inputs, not declaration
   * search targets, and tsconfig may be JSONC the strict json grammar would
   * flag. Deadline/signal are checked between files; grammar-unavailable
   * and parser failures become facts/gaps, never throws.
   *
   * Slice 4: when an index manager is supplied, facts are persisted in its
   * existing content-addressed blob store (content hash + parser/version/
   * kind carrying grammar+tier) and reused across sessions/worktrees —
   * a validated store hit is served without loading the backend or
   * reparsing. Newly parsed facts are stored back (parser failures persist
   * AS parser failures; grammar-unavailable outcomes are never persisted).
   * Corrupt/tier-mismatched stored payloads and bounded-payload refusals
   * are named gaps (`multilang-fact-unusable:` / `multilang-fact-not-cached:`)
   * with an honest reparse fallback. Without a manager, behavior is the
   * previous in-memory-only parse.
   */
  async function attachMultilang(ctx: RequestContext, entry: CachedWorkspace): Promise<EnsureResult | CachedWorkspace> {
    const targets = entry.snapshot.entries.filter((candidate) =>
      multilangGrammarForPath(candidate.path) !== null &&
      syntaxGrammarForPath(candidate.path) === null &&
      !RESOLVER_CONFIG_BASENAMES.has(candidate.path.slice(candidate.path.lastIndexOf("/") + 1)),
    );
    if (targets.length === 0) return entry;
    const pre = precheck(ctx);
    if (pre !== null) return pre;
    const manager = indexManager;
    const canPersist = manager !== undefined &&
      typeof manager.getStoredMultilangFacts === "function" &&
      typeof manager.storeMultilangFacts === "function";
    // Backend loads lazily, only on the first target that is neither a
    // store hit nor a custom file-level grammar — a fully warm build never
    // touches the backend loader at all.
    let backendLoaded = false;
    let backend: MultilangAstBackend | null = null;
    const loadBackendOnce = async (): Promise<MultilangAstBackend | null> => {
      if (!backendLoaded) {
        backendLoaded = true;
        try {
          backend = await (options.loadMultilangBackend ?? loadDefaultMultilangBackend)();
        } catch {
          backend = null;
        }
      }
      return backend;
    };
    const factsByPath = new Map<string, MultilangSyntaxFileFacts>();
    const gaps: string[] = [];
    const grammarAvailable = new Map<string, boolean>();
    for (const target of targets) {
      const blocked = precheck(ctx);
      if (blocked !== null) return blocked;
      const grammar = multilangGrammarForPath(target.path) as string;
      let facts: MultilangSyntaxFileFacts | undefined;
      if (canPersist) {
        const hit = manager.getStoredMultilangFacts({
          contentHash: target.contentHash,
          grammar,
          path: target.path,
          byteLength: target.byteLength,
        });
        if (hit.status === "found") {
          facts = hit.facts;
        } else if (hit.status === "invalid") {
          gaps.push(`multilang-fact-unusable:${target.path}`);
        }
      }
      if (facts === undefined) {
        const isWasm = MULTILANG_WASM_GRAMMARS.has(grammar);
        const isCustomFile = MULTILANG_CUSTOM_FILE_GRAMMARS.has(grammar);
        const isCustom = isCustomFile || isWasm;
        let extractorProduced = false;
        const currentBackend = isCustomFile ? null : await loadBackendOnce();
        if (currentBackend === null && !isCustom) {
          facts = emptyMultilangFacts(target.path, grammar, "grammar-unavailable", "grammar-unavailable: optional @ast-grep/napi backend could not be loaded");
        } else {
          let available = grammarAvailable.get(grammar);
          if (available === undefined) {
            if (isWasm) {
              // Real tree-sitter WASM grammar (probed by grammar id, lazy-loaded
              // once per process). Extraction falls back honestly when the
              // wasm file is unavailable in this worktree.
              if (!isWasmGrammarLoaded(grammar)) {
                await ensureWasmGrammar(grammar, { rootHint: ctx.workspace.root }).catch(() => false);
              }
              available = true;
            } else if (isCustom) {
              available = true; // custom file-level extractors need no AST grammar
            } else if (currentBackend === null) {
              available = false;
            } else {
              // SFC grammars have no package of their own: probe the delegated TS grammar.
              const probeGrammar = MULTILANG_SFC_GRAMMARS.has(grammar) ? "TypeScript" : grammar === "razor" ? "csharp" : grammar;
              available = currentBackend.ensureLanguage !== undefined
                ? await currentBackend.ensureLanguage(probeGrammar).catch(() => false)
                : true;
            }
            grammarAvailable.set(grammar, available);
          }
          if (!available) {
            facts = emptyMultilangFacts(target.path, grammar, "grammar-unavailable", `grammar-unavailable: grammar "${grammar}" is not available in the supplied backend`);
          } else {
            try {
              facts = extractMultilangSyntaxFactsFromSource(target.content, {
                path: target.path,
                backend: currentBackend ?? {
                  parse: () => { throw new Error("custom/WASM file-level grammars do not use an AST backend"); },
                  pattern: () => { throw new Error("custom/WASM file-level grammars do not use an AST backend"); },
                },
                grammar,
                // Worktree-scoped parse cache: in-process WASM parses stay
                // root-scoped; persisted facts are content-addressed only.
                cacheScope: ctx.workspace.root,
              });
              extractorProduced = true;
            } catch (error) {
              facts = emptyMultilangFacts(target.path, grammar, "parser-failure", `parser-failure: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
        }
        if (canPersist && extractorProduced) {
          const stored = manager.storeMultilangFacts({
            contentHash: target.contentHash,
            grammar,
            facts,
          });
          if (stored.status !== "stored") {
            gaps.push(`multilang-fact-not-cached:${target.path}:${stored.reason}`);
          }
        }
      }
      factsByPath.set(target.path, facts);
      if (facts.parseStatus === "grammar-unavailable") gaps.push(`multilang-grammar-unavailable:${grammar}:${target.path}`);
      else if (facts.parseStatus === "parser-failure") gaps.push(`multilang-parser-failure:${target.path}`);
      else if (facts.parseStatus !== "ok") gaps.push(`multilang-${facts.parseStatus}:${target.path}`);
      else if (facts.evidenceTier === "textual-candidate" && MULTILANG_WASM_GRAMMARS.has(grammar)) gaps.push(`multilang-wasm-unavailable:${grammar}:${target.path}`);
      else if (facts.truncated) gaps.push(`multilang-truncated:${target.path}`);
    }
    return {
      ...entry,
      ws: attachMultilangFacts(entry.ws, entry.snapshot.files, factsByPath),
      multilangFacts: factsByPath,
      multilangGaps: dedupe(gaps),
    };
  }

  function absFromRel(root: string, rel: string): string {
    return rel === "" ? root : join(root, ...rel.split("/"));
  }

  /**
   * Captures the manager-less freshness fingerprint for a freshly built
   * snapshot: one `lstat` per indexed file plus, for every directory the
   * snapshot scope visits (same excluded/hidden pruning as the loader),
   * its stat and sorted entry-name listing. An added file changes its
   * parent listing; a new directory changes its parent listing; a
   * modified/deleted indexed file changes its file stat. Returns
   * `undefined` when the workspace cannot be fingerprinted consistently
   * with the snapshot just built (e.g. a file changed size mid-build) —
   * such an entry is then never served from cache (S35/S28).
   */
  async function captureFingerprint(snapshot: WorkspaceSnapshot): Promise<WorkspaceFingerprint | undefined> {
    try {
      const root = snapshot.root;
      const excludeDirNames = new Set(options.excludeDirs ?? SNAPSHOT_DEFAULT_EXCLUDE_DIRS);
      const includeHidden = options.includeHidden ?? false;
      const dirs = new Map<string, DirFingerprint>();
      const walk = async (rel: string): Promise<void> => {
        const abs = absFromRel(root, rel);
        const st = await lstat(abs);
        if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`fingerprint root/dir not a directory: ${rel}`);
        const names = (await readdir(abs)).sort();
        dirs.set(rel, { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, names });
        for (const name of names) {
          if (excludeDirNames.has(name)) continue;
          if (!includeHidden && name.startsWith(".")) continue;
          const childRel = rel === "" ? name : `${rel}/${name}`;
          const childStat = await lstat(absFromRel(root, childRel)).catch(() => null);
          if (childStat !== null && childStat.isDirectory() && !childStat.isSymbolicLink()) await walk(childRel);
        }
      };
      await walk("");
      const files = new Map<string, FileFingerprint>();
      for (const entry of snapshot.entries) {
        const st = await lstat(absFromRel(root, entry.path));
        if (!st.isFile() || st.isSymbolicLink() || st.size !== entry.byteLength) return undefined;
        files.set(entry.path, { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino });
      }
      return { root, files, dirs };
    } catch {
      return undefined;
    }
  }

  /** Stat-only revalidation: `dirs + files` lstats and one readdir per visited directory, zero reads/hashes/parses. */
  async function fingerprintIntact(fp: WorkspaceFingerprint): Promise<boolean> {
    try {
      for (const [rel, dir] of fp.dirs) {
        const abs = absFromRel(fp.root, rel);
        const st = await lstat(abs);
        if (!st.isDirectory() || st.isSymbolicLink()) return false;
        if (st.ino !== dir.ino || st.mtimeMs !== dir.mtimeMs || st.ctimeMs !== dir.ctimeMs) return false;
        const names = (await readdir(abs)).sort();
        if (names.length !== dir.names.length || names.some((n, i) => n !== dir.names[i])) return false;
      }
      for (const [path, file] of fp.files) {
        const st = await lstat(absFromRel(fp.root, path));
        if (!st.isFile() || st.isSymbolicLink()) return false;
        if (st.ino !== file.ino || st.size !== file.size || st.mtimeMs !== file.mtimeMs || st.ctimeMs !== file.ctimeMs) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  async function ensure(ctx: RequestContext, forceRefresh = false): Promise<EnsureResult> {
    const pre = precheck(ctx);
    if (pre !== null) return pre;
    const key = cacheKey(ctx);
    // Held reuse is allowed ONLY when an existing cached entry for THIS
    // exact cache key was hit, passed the HEAD-token check below, the
    // miss was manager-driven (pending/refreshing/stale/moved revision),
    // and that hit's recorded disk HEAD token still equals the token read
    // at the build attempt (checked in the loop below). Never on a cold
    // provider, a key change (branch/head ctx change), a HEAD-token/root
    // miss, or `synchronize`/force: the manager's held snapshot may
    // predate an on-disk branch switch or removal it never saw, so those
    // paths must scan via `refreshWorkspace`.
    let allowHeldReuse = false;
    let heldHitToken: string | undefined;
    if (!forceRefresh) {
      const hit = cache.get(key);
      if (hit !== undefined) {
        // Freshness gate: a changed on-disk HEAD (branch switch/commit in
        // this checkout) invalidates the hit even if ctx tokens are stale.
        // No readable `.git` (temp/plain trees) keeps the plain cache hit —
        // unless the root itself is gone, which must miss so the rebuild
        // answers the honest missing-index outcome instead of cache.
        const diskToken = await readDiskHeadToken(ctx.workspace.root).catch(() => "");
        const tokenOk = diskToken === ""
          ? await access(ctx.workspace.root).then(() => true, () => false)
          : hit.diskHeadToken === diskToken;
        if (tokenOk) {
          if (indexManager === undefined) {
            // Manager-less freshness gate (S35): serve the cached snapshot
            // only while its stat fingerprint still proves it matches the
            // workspace. A missing/unprovable or mismatched fingerprint
            // falls through to a full rebuild — stale evidence is never
            // served as current, and no `complete-within-scope` claim is
            // ever made for an unproven snapshot (S28). Unchanged code
            // costs only lstats + directory listings, never a reload.
            if (hit.freshnessFingerprint !== undefined && await fingerprintIntact(hit.freshnessFingerprint)) {
              return { kind: "ready", entry: hit };
            }
          } else {
          // Manager-backed gate: a manager-side refresh/change (watcher,
          // mutation note, poll, or another session committing to the shared
          // store) moves the store manifest revision, or leaves the
          // workspace pending/refreshing/stale. Any of those misses the warm
          // entry so the rebuild below serves the manager's current snapshot
          // instead of this cached one. The HEAD-token gate above still
          // applies first, and `synchronize` (forceRefresh) is unchanged.
          const handle = managerHandles.get(workspaceKey(ctx));
          const wsStatus = handle !== undefined
            ? indexManager.status(handle).workspaces[0]
            : undefined;
          if (wsStatus === undefined) {
            return { kind: "ready", entry: hit };
          }
          const storeRevision = wsStatus.storeManifestRevision ?? wsStatus.manifestRevision;
          const watcherDegraded = wsStatus.limits.some((limit) => limit.startsWith("cie-watcher-error:"));
          const managerMoved =
            wsStatus.pending ||
            wsStatus.refreshing ||
            wsStatus.freshness === "stale" ||
            watcherDegraded ||
            (hit.managerRevision !== undefined && storeRevision !== null && storeRevision !== hit.managerRevision);
            if (!managerMoved) {
              return { kind: "ready", entry: hit };
            }
            // A dead/failed watcher cannot vouch for held bytes: rebuild rather than reusing the held snapshot.
            allowHeldReuse = !watcherDegraded;
            heldHitToken = hit.diskHeadToken ?? "";
          }
        }
      }
    }
    // Bounded build with a HEAD-token bracket: read the on-disk token BEFORE
    // building and again AFTER. If both are readable and differ, the snapshot
    // may straddle a branch switch/commit, so discard it and rebuild the
    // whole entry; never cache a snapshot stamped with a token it was not
    // built under (that turned a mid-build switch into a stale complete
    // no-matches). Still changing after the bound -> honest backend-failure
    // (terminal, so an injected fallback may answer), nothing cached.
    // No readable `.git` (empty token) keeps the plain single-build path.
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const beforeToken = await readDiskHeadToken(ctx.workspace.root).catch(() => "");
      // Held reuse is attempt-1 only, and only when the matched hit's
      // recorded disk HEAD token still equals the token read at this build
      // attempt: a switch landing after the warm check but before this read
      // makes the tokens differ, so the pre-switch held snapshot must not
      // be re-stamped with the new token — fall through to a scan. After
      // any HEAD-token mismatch below, a retry likewise forces a
      // `refreshWorkspace` scan instead of reusing that held snapshot.
      const reuseHeld =
        attempt === 1 && allowHeldReuse && heldHitToken !== undefined && heldHitToken === beforeToken;
      const loaded = await loadEntry(ctx, forceRefresh, reuseHeld);
      if ("kind" in loaded) return loaded as EnsureResult;
      const enriched = await attachMultilang(ctx, loaded);
      if ("kind" in enriched) return enriched;
      const afterToken = await readDiskHeadToken(ctx.workspace.root).catch(() => "");
      if (beforeToken !== "" && afterToken !== "" && beforeToken !== afterToken) {
        if (attempt < 3) continue;
        return {
          kind: "backend-failure",
          reason: "internal",
          detail: `code-intelligence snapshot HEAD changed during build (3 attempts, last ${beforeToken} -> ${afterToken}); refusing to cache a mismatched snapshot`,
        };
      }
      // Manager-less entries capture their freshness fingerprint now (once
      // per build, not per search); manager-backed entries keep the
      // existing watcher/revision gate untouched.
      const freshnessFingerprint = indexManager === undefined
        ? await captureFingerprint(enriched.snapshot)
        : undefined;
      const stamped: CachedWorkspace = {
        ...enriched,
        diskHeadToken: beforeToken !== "" ? beforeToken : afterToken,
        ...(freshnessFingerprint !== undefined ? { freshnessFingerprint } : {}),
      };
      noteObservedLanguages(stamped.snapshot);
      cacheSet(key, stamped);
      return { kind: "ready", entry: stamped };
    }
    return {
      kind: "backend-failure",
      reason: "internal",
      detail: "code-intelligence snapshot HEAD changed during build; refusing to cache a mismatched snapshot",
    };
  }

  function ensureToEvidenceOutcome(ensure: EnsureResult): EvidenceOutcome | null {
    switch (ensure.kind) {
      case "ready":
        return null;
      case "cancelled":
        return { status: "cancelled" };
      case "timeout":
        return { status: "timeout", deadlineMs: ensure.deadlineMs };
      case "denied":
        return { status: "denied", reason: ensure.reason, detail: ensure.detail };
      case "missing":
        return { status: "backend-failure", reason: "missing-index", detail: ensure.detail };
      case "backend-failure":
        return { status: "backend-failure", reason: ensure.reason, detail: ensure.detail };
    }
  }

  /** Verifies one snapshot range against current bytes; the returned ref is the current one. */
  async function verify(
    ctx: RequestContext,
    entry: CachedWorkspace,
    file: string,
    range: CieRange,
    symbol?: string,
  ): Promise<{ readonly ref?: SourceRef; readonly gap?: string; readonly unresolved?: string; readonly stale?: StaleLocation }> {
    const expected = entry.hashByPath.get(file);
    const read = await readSourceRange(ctx, {
      relativePath: file,
      startLine: range.startLine,
      endLine: range.endLine,
      ...(expected !== undefined ? { expectedContentHash: expected } : {}),
      ...(symbol !== undefined ? { symbol } : {}),
    });
    switch (read.status) {
      case "verified":
        return { ref: read.ref };
      case "partial":
        return { ref: read.ref, gap: read.limit };
      case "stale":
        return { stale: read.stale, gap: `stale:${read.stale.relativePath}:${read.stale.reason}` };
      case "missing":
        return { gap: `missing:${file}`, unresolved: `${file}: missing` };
      case "denied":
        return { gap: `denied:${file}`, unresolved: `${file}: ${read.reason}` };
    }
  }

  interface OutcomeParts {
    readonly items: readonly Evidence[];
    readonly gaps: readonly string[];
    readonly unresolved: readonly string[];
    readonly stale: readonly StaleLocation[];
    readonly forcePartial?: boolean;
    readonly completeness?: EvidenceResult<Evidence>["completeness"];
    /** Limits carried in the value without forcing a partial outcome (e.g. unconditional slice notes under complete coverage). */
    readonly informationalLimits?: readonly string[];
  }

  function toEvidenceOutcome(parts: OutcomeParts): EvidenceOutcome {
    const unresolved = dedupe(parts.unresolved);
    const completeness =
      parts.completeness ??
      (parts.gaps.length === 0 && unresolved.length === 0 && parts.stale.length === 0 && parts.forcePartial !== true
        ? "complete-within-scope"
        : "partial");
    // Informational notes ride along only on partial/unknown outcomes; a
    // complete result must not carry limits, or retrieval recomputes it partial.
    const limits = dedupe([
      ...parts.gaps,
      ...(completeness === "complete-within-scope" ? [] : (parts.informationalLimits ?? [])),
    ]);
    const value: EvidenceResult<Evidence> = {
      items: parts.items,
      completeness,
      unresolved,
      limits,
    };
    if (parts.stale.length > 0) return { status: "stale", value, stale: parts.stale };
    if (parts.forcePartial === true || parts.gaps.length > 0 || unresolved.length > 0) {
      return { status: "partial", value, limits };
    }
    if (parts.items.length === 0) return { status: "no-matches", value };
    return { status: "ok", value };
  }

  function snapshotGaps(entry: CachedWorkspace): {
    readonly gaps: readonly string[];
    readonly unresolved: readonly string[];
    readonly informational: readonly string[];
  } {
    const partitioned = partitionLimits(entry.snapshot.limits);
    return {
      gaps: dedupe([...partitioned.real, ...entry.ws.limits, ...entry.multilangGaps]),
      unresolved: [...entry.snapshot.unresolved],
      informational: partitioned.informational,
    };
  }

  /** First multi-language declaration (or JSON/YAML top-level key) with this exact name, when one exists. */
  function multilangDeclarationOf(entry: CachedWorkspace, symbol: string): { readonly file: string; readonly grammar: string; readonly kind: string } | undefined {
    for (const [file, facts] of entry.multilangFacts) {
      const grammar = facts.grammar ?? facts.language ?? "unknown";
      const decl = facts.declarations.find((d) => d.name === symbol);
      if (decl !== undefined) return { file, grammar, kind: decl.kind };
      if (facts.topLevelKeys.some((k) => k.name === symbol)) return { file, grammar, kind: "property" };
    }
    return undefined;
  }

  async function maybeFallback<T>(
    outcome: Outcome<T>,
    call: () => Promise<Outcome<T>>,
  ): Promise<Outcome<T>> {
    if (fallback === undefined || !isTerminalForFallback(outcome)) return outcome;
    let delegated: Outcome<T>;
    try {
      delegated = await call();
    } catch (error) {
      return {
        status: "backend-failure",
        reason: "internal",
        detail: `fallback provider failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (!("value" in delegated)) return delegated;
    const prefix = `fallback:${CODE_INTELLIGENCE_PROVIDER_NAME}-${terminalSummary(outcome)}`;
    const delegatedLimits = delegated.status === "partial" ? delegated.limits : [];
    const limits = dedupe([prefix, ...delegatedLimits]);
    const value = delegated.value as unknown as Record<string, unknown>;
    const nextValue =
      typeof value === "object" && value !== null && "limits" in value
        ? { ...value, limits, completeness: "partial" }
        : delegated.value;
    if (delegated.status === "stale") {
      return { status: "stale", value: nextValue, stale: delegated.stale } as Outcome<T>;
    }
    return { status: "partial", value: nextValue, limits } as Outcome<T>;
  }

  async function fallbackEvidence(
    outcome: EvidenceOutcome,
    call: () => Promise<EvidenceOutcome>,
  ): Promise<EvidenceOutcome> {
    return (await maybeFallback(outcome, call)) as EvidenceOutcome;
  }

  interface TargetCandidate {
    readonly file: string;
    readonly exportedName: string;
  }

  /** Origin-first target resolution: true declaration origin, then any exporter, then any declaration fact. */
  function targetCandidates(entry: CachedWorkspace, symbol: string): readonly TargetCandidate[] {
    const origin: TargetCandidate[] = [];
    const exporters: TargetCandidate[] = [];
    const seen = new Set<string>();
    const push = (list: TargetCandidate[], file: string, exportedName: string): void => {
      const key = `${file}\0${exportedName}`;
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ file, exportedName });
    };
    for (const file of entry.ws.graph.files) {
      for (const exp of entry.ws.graph.listExports(file)) {
        if (exp.origin !== undefined && exp.origin.file === file && (exp.origin.name === symbol || exp.exportedName === symbol)) {
          push(origin, file, exp.exportedName);
        } else if (exp.exportedName === symbol || exp.origin?.name === symbol) {
          push(exporters, file, exp.exportedName);
        }
      }
    }
    if (origin.length > 0) return origin;
    if (exporters.length > 0) return exporters;
    // Multi-language graph (T20): origin/exporter candidates over the same
    // contract, only reached when no JS/TS candidate exists (JS wins ties).
    const mlGraph = entry.ws.multilangGraph;
    if (mlGraph !== undefined) {
      const mlOrigin: TargetCandidate[] = [];
      const mlExporters: TargetCandidate[] = [];
      for (const file of mlGraph.files) {
        if (!entry.multilangFacts.has(file)) continue;
        for (const exp of mlGraph.listExports(file)) {
          if (exp.origin !== undefined && exp.origin.file === file && (exp.origin.name === symbol || exp.exportedName === symbol)) {
            push(mlOrigin, file, exp.exportedName);
          } else if (exp.exportedName === symbol || exp.origin?.name === symbol) {
            push(mlExporters, file, exp.exportedName);
          }
        }
      }
      if (mlOrigin.length > 0) return mlOrigin;
      if (mlExporters.length > 0) return mlExporters;
    }
    const declarations: TargetCandidate[] = [];
    for (const file of entry.ws.graph.files) {
      const facts = entry.ws.factsByPath.get(file);
      if (facts?.declarations.some((d) => d.name === symbol) === true) declarations.push({ file, exportedName: symbol });
    }
    if (declarations.length > 0) return declarations;
    for (const [file, facts] of entry.multilangFacts) {
      if (facts.declarations.some((d) => d.name === symbol)) declarations.push({ file, exportedName: symbol });
    }
    return declarations;
  }

  /**
   * Terminal-unsupported detail when the symbol's only declaration lives in a
   * grammar with no code relationships (JSON/YAML keys) or an unknown grammar.
   * Supported multilang grammars are answered by the multilang graph instead.
   */
  function multilangUnsupportedDetail(entry: CachedWorkspace, symbol: string): string | undefined {
    const multi = multilangDeclarationOf(entry, symbol);
    if (multi === undefined) return undefined;
    if (MULTILANG_RELATIONSHIP_GRAMMARS_WITH_PHP.has(multi.grammar) && entry.ws.multilangGraph !== undefined) return undefined;
    return `multilang-relationships-unsupported: "${symbol}" is declared in ${multi.file} (${multi.grammar} ${multi.kind}); CIE has no code-relationship resolution for this grammar in this slice`;
  }

  /**
   * Builds (once per cached entry) the ADR-0018 in-memory fielded index:
   * one document per declaration (name/signature/path/docs/comments/code)
   * plus one document per comment fact, so comment hits surface at the
   * comment's own range and never masquerade as the declaration. Comment
   * extraction is cached by (contentHash, declarations) in `commentCache`.
   * Only called when the gate is on. ADR-0018 T3 persistence: when the
   * gate is on and an index manager is present, stored comment facts are
   * looked up (content hash + language/tier kind + declarations key)
   * before extraction — a validated hit is reused without extraction
   * across sessions/worktrees, freshly extracted facts are stored back,
   * and corrupt/wrong-tier or oversize payloads become named gaps with
   * an honest re-extraction fallback. Gate off never reaches this path,
   * so it performs no comment-fact lookup or write.
   */
  function ensureLexical(entry: CachedWorkspace): CachedLexical {
    if (entry.lexical !== undefined) return entry.lexical;
    const documents: LexicalDocumentInput[] = [];
    const originsById = new Map<string, LexicalOrigin>();
    const commentGaps: string[] = [];
    const addDoc = (doc: LexicalDocumentInput, origin: LexicalOrigin): void => {
      if (originsById.has(doc.id)) return;
      originsById.set(doc.id, origin);
      documents.push(doc);
    };
    const commentFactsFor = (file: string, content: string, byteLength: number, decls: readonly CommentDeclarationInput[]): readonly CommentFact[] => {
      const language = commentLanguageForPath(file);
      if (language === null) return [];
      const contentHash = entry.hashByPath.get(file) ?? `${file}:${content.length}`;
      const manager = fieldedLexicalEnabled ? indexManager : undefined;
      const canPersist = manager !== undefined &&
        entry.hashByPath.has(file) &&
        typeof manager.getStoredCommentFacts === "function" &&
        typeof manager.storeCommentFacts === "function";
      if (canPersist) {
        const declarationsKey = commentDeclarationsKey(decls);
        const hit = manager.getStoredCommentFacts({
          contentHash, language, path: file, byteLength,
          utf16Length: content.length, declarationsKey,
        });
        if (hit.status === "found") return hit.facts.facts;
        if (hit.status === "invalid") commentGaps.push(`comment-fact-unusable:${file}`);
        const result = commentCache.getOrExtract({ path: file, content, contentHash, declarations: decls });
        const stored = manager.storeCommentFacts({
          contentHash, language, path: file, byteLength,
          utf16Length: content.length, declarationsKey, result,
        });
        if (stored.status !== "stored") {
          commentGaps.push(`comment-fact-not-cached:${file}:${stored.reason}`);
        }
        return result.facts;
      }
      const result = commentCache.getOrExtract({ path: file, content, contentHash, declarations: decls });
      return result.facts;
    };
    for (const snapshotEntry of entry.snapshot.entries) {
      const file = snapshotEntry.path;
      const isMultilang = entry.multilangFacts.has(file);
      const jsFacts = isMultilang ? undefined : entry.ws.factsByPath.get(file);
      const mlFacts = entry.multilangFacts.get(file);
      const declInputs: CommentDeclarationInput[] = [];
      interface DeclDoc { readonly name: string; readonly kind: string; readonly signature: string; readonly text: string; readonly range: CieRange }
      const declDocs: DeclDoc[] = [];
      if (jsFacts !== undefined) {
        for (const d of jsFacts.declarations) {
          if (d.name === null) continue;
          declInputs.push({ name: d.name, kind: d.kind, range: d.range, signature: d.signature });
          declDocs.push({ name: d.name, kind: d.kind, signature: d.signature, text: d.text, range: d.range });
        }
      }
      if (mlFacts !== undefined) {
        for (const d of mlFacts.declarations) {
          if (d.name === null) continue;
          declInputs.push({ name: d.name, kind: d.kind, range: d.range, signature: d.signature });
          declDocs.push({ name: d.name, kind: d.kind, signature: d.signature, text: d.text, range: d.range });
        }
      }
      const comments = commentFactsFor(file, snapshotEntry.content, snapshotEntry.byteLength, declInputs);
      for (const declDoc of declDocs) {
        const associated = comments.filter(
          (f) => f.associatedSymbol === declDoc.name && f.associatedRange !== null &&
            f.associatedRange.startUtf16 === declDoc.range.startUtf16 && f.associatedRange.endUtf16 === declDoc.range.endUtf16,
        );
        const docsText = associated.filter((f) => f.kind === "documentation").map((f) => f.text).join("\n");
        const commentsText = associated.filter((f) => f.kind !== "documentation")
          .map((f) => [f.text, ...f.tags.map((t) => t.value !== undefined ? `${t.label} ${t.value}` : t.label)].join("\n"))
          .join("\n");
        const id = `decl:${file}:${declDoc.range.startUtf16}:${declDoc.name}`;
        addDoc(
          {
            id, path: file, name: declDoc.name, kind: declDoc.kind, signature: declDoc.signature,
            docs: docsText, comments: commentsText, code: declDoc.text.slice(0, 4000),
            range: { startLine: declDoc.range.startLine, endLine: declDoc.range.endLine, startUtf16: declDoc.range.startUtf16 },
          },
          { type: "declaration", file, range: declDoc.range, name: declDoc.name, kind: declDoc.kind, signature: declDoc.signature },
        );
      }
      if (mlFacts !== undefined) {
        for (const keyFact of mlFacts.topLevelKeys) {
          const id = `key:${file}:${keyFact.range.startUtf16}:${keyFact.name}`;
          addDoc(
            { id, path: file, name: keyFact.name, kind: "property", signature: firstLine(keyFact.text), code: keyFact.text.slice(0, 4000) },
            { type: "declaration", file, range: keyFact.range, name: keyFact.name, kind: "property", signature: firstLine(keyFact.text) },
          );
        }
      }
      for (const fact of comments) {
        const id = `comment:${file}:${fact.range.startUtf16}`;
        const tagText = fact.tags.map((t) => t.value !== undefined ? `${t.label} ${t.value}` : t.label).join("\n");
        addDoc(
          {
            id, path: file, name: fact.associatedSymbol ?? "", kind: fact.kind,
            docs: fact.kind === "documentation" ? fact.text : "",
            comments: `${fact.text}\n${tagText}`, code: fact.text,
            tier: fact.tier,
            range: { startLine: fact.range.startLine, endLine: fact.range.endLine, startUtf16: fact.range.startUtf16 },
          },
          { type: "comment", file, range: fact.range, text: fact.text },
        );
      }
    }
    const index = createFieldedLexicalIndex(documents, {
      ...(options.fieldedLexicalLimits?.maxDocuments !== undefined ? { maxDocuments: options.fieldedLexicalLimits.maxDocuments } : {}),
      ...(options.fieldedLexicalLimits?.maxTermsPerDocument !== undefined ? { maxTermsPerDocument: options.fieldedLexicalLimits.maxTermsPerDocument } : {}),
      ...(options.fieldedLexicalLimits?.maxTotalTerms !== undefined ? { maxTotalTerms: options.fieldedLexicalLimits.maxTotalTerms } : {}),
      ...(options.fieldedLexicalWeights !== undefined ? { weights: options.fieldedLexicalWeights } : {}),
    });
    const cached: CachedLexical = { index, originsById, gaps: dedupe(commentGaps) };
    entry.lexical = cached;
    return cached;
  }

  /** Verified-ref lexical candidates; always `inferred`, partial by construction. */
  async function lexicalEvidence(
    ctx: RequestContext,
    entry: CachedWorkspace,
    term: string,
    searchOptions?: SearchLexicalQuery,
  ): Promise<{ readonly items: Evidence[]; readonly gaps: string[]; readonly stale: StaleLocation[] }> {
    const cached = ensureLexical(entry);
    const limit = Math.min(searchOptions?.limit ?? 20, 200);
    const hits = cached.index.search(term, {
      limit: Math.max(limit * 3, limit),
      ...(searchOptions?.weights !== undefined ? { weights: searchOptions.weights } : {}),
      ...(searchOptions?.fields !== undefined ? { fields: searchOptions.fields } : {}),
    });
    const items: Evidence[] = [];
    const gaps: string[] = [];
    const stale: StaleLocation[] = [];
    const seen = new Set<string>();
    for (const hit of hits) {
      if (items.length >= limit) break;
      const origin = cached.originsById.get(hit.id);
      if (origin === undefined) continue;
      const key = `${origin.type}:${origin.file}:${origin.range.startLine}:${origin.type === "declaration" ? origin.name : origin.range.startUtf16}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const verified = await verify(ctx, entry, origin.file, origin.range, origin.type === "declaration" ? origin.name : undefined);
      if (verified.stale !== undefined) { stale.push(verified.stale); gaps.push(verified.gap as string); continue; }
      if (verified.ref === undefined) {
        if (verified.gap !== undefined) gaps.push(verified.gap);
        continue;
      }
      if (verified.gap !== undefined) gaps.push(verified.gap);
      const operation = `search:fielded-lexical:${hit.matchedFields.join("+")}`;
      if (origin.type === "declaration") {
        items.push({
          id: `code-intelligence:fielded-lexical:${verified.ref.relativePath}:${verified.ref.startLine}:${origin.name}`,
          kind: "symbol",
          provenance: provenance(operation, entry.snapshot.revision),
          confidence: "inferred",
          freshness: "current",
          refs: [verified.ref],
          name: origin.name,
          symbolKind: origin.kind,
          signature: origin.signature,
        });
      } else {
        items.push({
          id: `code-intelligence:fielded-lexical-comment:${verified.ref.relativePath}:${verified.ref.startLine}:${origin.range.startUtf16}`,
          kind: "text-match",
          provenance: { ...provenance(operation, entry.snapshot.revision), extraction: `comment/${hit.tier ?? "lexer"}` },
          confidence: "inferred",
          freshness: "current",
          refs: [verified.ref],
          mode: "literal",
          line: verified.ref.startLine,
          preview: firstLine(origin.text),
        });
      }
    }
    if (items.length > 0) {
      gaps.push("fielded-lexical: inferred textual candidates only; comment/documentation facts never satisfy structural coverage");
    }
    gaps.push(...cached.gaps, ...cached.index.limits);
    return { items, gaps, stale };
  }

  async function runSearch(ctx: RequestContext, query: SymbolQuery): Promise<EvidenceOutcome> {
    const pre = precheck(ctx);
    if (pre !== null && pre.kind !== "ready") return ensureToEvidenceOutcome(pre) as unknown as EvidenceOutcome;
    if (query.term.trim().length === 0) {
      const value: EvidenceResult<Evidence> = { items: [], completeness: "partial", unresolved: ["empty symbol term"], limits: ["empty symbol term"] };
      return { status: "partial", value, limits: value.limits };
    }
    const ensured = await ensure(ctx);
    const blocked = ensureToEvidenceOutcome(ensured);
    if (blocked !== null) return blocked;
    if (ensured.kind !== "ready") return { status: "backend-failure", reason: "internal", detail: "code-intelligence workspace unavailable" };
    const entry = ensured.entry;
    const limit = Math.min(query.limit ?? 100, 200);

    const res = queryStatements(entry.ws, { name: query.term, includeDeclarations: true, limit: 1000 });
    const snap = snapshotGaps(entry);
    const metaComplete = res.coverage === "complete-within-scope";
    // Dynamic-import presence never hides a declaration/statement, so for
    // search it is informational along with the unconditional slice notes;
    // only scoped unresolved entries naming this term are real gaps.
    const partitioned = partitionLimits(res.limits);
    const gaps: string[] = [...snap.gaps, ...(metaComplete ? [] : partitioned.real)];
    const informationalLimits: string[] = [...snap.informational, ...partitioned.informational];
    const unresolved: string[] = [
      ...snap.unresolved,
      ...(metaComplete
        ? []
        : relevantUnresolved(res.unresolved, query.term, []).map((u) => `${u.file}: ${u.status}: ${u.reason}`)),
    ];

    // Merge JS/TS statement/declaration items with multi-language facts into
    // one candidate set, deduped by range (declaration facts win over the
    // statement fact covering the same range), then byte-verify each ref.
    const byRange = new Map<string, SearchCandidate>();
    const addCandidate = (candidate: SearchCandidate): void => {
      const key = `${candidate.file}:${candidate.range.startLine}:${candidate.range.endLine}`;
      const existing = byRange.get(key);
      if (existing === undefined || (candidate.declaration && !existing.declaration)) byRange.set(key, candidate);
    };
    for (const item of res.items) {
      // Multilang files are merged from raw facts below (exact kinds/signatures);
      // skip their adapted query-layer duplicates here.
      if (entry.multilangFacts.has(item.file)) continue;
      const isDeclaration = item.declarationName !== undefined || item.signature !== undefined;
      const name =
        item.declarationName ??
        (item.declaredNames.includes(query.term)
          ? query.term
          : item.bindings.find((b) => b.sourceName === query.term || b.localName === query.term || b.exportedName === query.term)
              ?.exportedName ??
            query.term);
      addCandidate({
        file: item.file,
        range: item.range,
        name: name ?? query.term,
        symbolKind: item.declarationKind ?? (isDeclaration ? "declaration" : item.kind),
        ...(isDeclaration
          ? { signature: item.signature ?? firstLine(item.text) }
          : item.kind === "export" || item.kind === "re-export"
            ? { signature: firstLine(item.text) }
            : {}),
        declaration: isDeclaration,
        statementKind: item.kind,
        targetKind: item.targetKind,
        operation: isDeclaration ? "search:declaration" : `search:statement:${item.kind}`,
      });
    }
    for (const [file, facts] of entry.multilangFacts) {
      const grammar = facts.grammar ?? "unknown";
      for (const decl of facts.declarations) {
        if (decl.name !== query.term) continue;
        addCandidate({
          file,
          range: decl.range,
          name: decl.name,
          symbolKind: decl.kind,
          signature: decl.signature,
          declaration: true,
          operation: `search:multilang-declaration:${grammar}`,
          ...(facts.evidenceTier === "textual-candidate" ? { inferred: true } : {}),
        });
      }
      for (const stmt of facts.statements) {
        const binding = stmt.bindings.find(
          (b) => b.sourceName === query.term || b.localName === query.term || b.exportedName === query.term,
        );
        const declared = stmt.declaredNames.includes(query.term);
        if (binding === undefined && !declared) continue;
        addCandidate({
          file,
          range: stmt.range,
          name: declared ? query.term : (binding?.exportedName ?? binding?.localName ?? binding?.sourceName ?? query.term),
          symbolKind: stmt.kind,
          signature: firstLine(stmt.text),
          declaration: false,
          statementKind: stmt.kind,
          targetKind: stmt.targetKind,
          operation: `search:multilang-statement:${stmt.kind}`,
          ...(facts.evidenceTier === "textual-candidate" ? { inferred: true } : {}),
        });
      }
      for (const keyFact of facts.topLevelKeys) {
        if (keyFact.name !== query.term) continue;
        addCandidate({
          file,
          range: keyFact.range,
          name: keyFact.name,
          symbolKind: "property",
          signature: firstLine(keyFact.text),
          declaration: true,
          operation: `search:multilang-property:${grammar}`,
        });
      }
    }
    // Natural-language segment fallback: a question term such as `refresh`
    // names no exact symbol (`refreshSession`), so when the exact lookup
    // found nothing, declarations whose camelCase/snake_case segments
    // contain every term segment are offered as INFERRED evidence (never
    // verified) with their real ranges byte-verified below.
    if (byRange.size === 0) {
      const segmentsOf = (name: string): string[] =>
        name.split(/[^A-Za-z0-9]+/).flatMap((part) =>
          part.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(" "),
        ).map((s) => s.toLowerCase()).filter((s) => s !== "");
      const termSegments = segmentsOf(query.term);
      const segmentMatches = (name: string | null): boolean => {
        if (name === null || termSegments.length === 0) return false;
        const segs = segmentsOf(name);
        return termSegments.every((t) => segs.includes(t)) || segs.join("") === termSegments.join("");
      };
      for (const [file, facts] of entry.ws.factsByPath) {
        if (entry.multilangFacts.has(file)) continue;
        for (const decl of facts.declarations) {
          if (!segmentMatches(decl.name)) continue;
          addCandidate({
            file, range: decl.range, name: decl.name as string, symbolKind: decl.kind,
            signature: decl.signature !== "" ? decl.signature : firstLine(decl.text),
            declaration: true, operation: "search:declaration", inferred: true,
          });
        }
      }
      for (const [file, facts] of entry.multilangFacts) {
        const grammar = facts.grammar ?? "unknown";
        for (const decl of facts.declarations) {
          if (!segmentMatches(decl.name)) continue;
          addCandidate({
            file, range: decl.range, name: decl.name as string, symbolKind: decl.kind,
            signature: decl.signature, declaration: true,
            operation: `search:multilang-declaration:${grammar}`, inferred: true,
          });
        }
      }
    }
    const candidates = [...byRange.values()].sort(
      (a, b) =>
        a.file.localeCompare(b.file) ||
        a.range.startUtf16 - b.range.startUtf16 ||
        a.symbolKind.localeCompare(b.symbolKind) ||
        a.name.localeCompare(b.name),
    );
    const items: Evidence[] = [];
    const stale: StaleLocation[] = [];
    // Kind-eligible candidates in emission order; if the limit stops the
    // loop before this list is exhausted, the result is truncated and must
    // never claim complete coverage (exact-name precedence is preserved:
    // the segment fallback above only runs when no exact candidate exists).
    const kindEligible = candidates.filter(
      (candidate) =>
        query.kind === undefined ||
        candidate.symbolKind === query.kind ||
        candidate.targetKind === query.kind ||
        candidate.statementKind === query.kind,
    );
    let truncatedAtLimit = false;
    for (let candidateIndex = 0; candidateIndex < kindEligible.length; candidateIndex += 1) {
      const candidate = kindEligible[candidateIndex] as SearchCandidate;
      const verified = await verify(ctx, entry, candidate.file, candidate.range, query.term);
      if (verified.stale !== undefined) {
        stale.push(verified.stale);
        gaps.push(verified.gap as string);
        continue;
      }
      if (verified.ref === undefined) {
        if (verified.gap !== undefined) gaps.push(verified.gap);
        if (verified.unresolved !== undefined) unresolved.push(verified.unresolved);
        continue;
      }
      if (verified.gap !== undefined) gaps.push(verified.gap);
      const evidence: Evidence = candidate.declaration
        ? {
            id: `code-intelligence:symbol:${verified.ref.relativePath}:${verified.ref.startLine}:${candidate.name}`,
            kind: "symbol",
            provenance: provenance(candidate.operation, entry.snapshot.revision),
            confidence: candidate.inferred === true ? "inferred" : "verified",
            freshness: "current",
            refs: [verified.ref],
            name: candidate.name,
            symbolKind: candidate.symbolKind,
            signature: candidate.signature ?? "",
          }
        : {
            id: `code-intelligence:statement:${candidate.statementKind}:${verified.ref.relativePath}:${verified.ref.startLine}:${candidate.name}`,
            kind: "symbol",
            provenance: provenance(candidate.operation, entry.snapshot.revision),
            confidence: candidate.inferred === true ? "inferred" : "verified",
            freshness: "current",
            refs: [verified.ref],
            name: candidate.name,
            symbolKind: candidate.symbolKind,
            ...(candidate.signature !== undefined ? { signature: candidate.signature } : {}),
          };
      items.push(evidence);
      if (items.length >= limit) {
        truncatedAtLimit = candidateIndex + 1 < kindEligible.length;
        break;
      }
    }
    if (truncatedAtLimit) {
      gaps.push(`limit: search results truncated at limit ${String(limit)} of ${String(kindEligible.length)} candidates`);
    }

    // ADR-0018: explanatory/prose/tag queries additionally consult the
    // in-memory fielded lexical index (gate-on only). Code-shaped queries
    // never reach this branch, so they stay byte-identical with the gate
    // off. Lexical items are inferred candidates appended after the
    // structural ones and deduped against them.
    if (fieldedLexicalEnabled && classifyLexicalQuery(query.term) === "explanatory") {
      // The requested limit is a TOTAL across structural + lexical items:
      // lexical evidence may only fill the slots the structural pass left.
      const remainingSlots = limit - items.length;
      if (remainingSlots <= 0) {
        if (!truncatedAtLimit) {
          gaps.push(`limit: search results truncated at limit ${String(limit)}; fielded-lexical candidates not consulted`);
        }
      } else {
        const existing = new Set(items.map((i) => `${i.kind}:${i.refs[0]?.relativePath}:${i.refs[0]?.startLine}:${i.kind === "symbol" ? i.name : ""}`));
        // With a kind filter the lexical pass must over-fetch (filtering
        // happens after it); without one it is capped at the remaining
        // slots directly. Either way the append loop below never pushes
        // the total past `limit`.
        // One past the remaining slots (no kind filter) so the append
        // loop can observe — and report — lexical overflow past the cap.
        const lex = await lexicalEvidence(ctx, entry, query.term, ...(query.kind !== undefined ? [{ limit: limit }] : [{ limit: remainingSlots + 1 }]));
        const lexItems = query.kind === undefined ? lex.items : lex.items.filter((i) => i.kind === "symbol" && i.symbolKind === query.kind);
        let cappedLexical = false;
        for (const item of lexItems) {
          const key = `${item.kind}:${item.refs[0]?.relativePath}:${item.refs[0]?.startLine}:${item.kind === "symbol" ? item.name : ""}`;
          if (existing.has(key)) continue;
          if (items.length >= limit) { cappedLexical = true; break; }
          existing.add(key);
          items.push(item);
        }
        if (cappedLexical) {
          gaps.push(`limit: search results truncated at limit ${String(limit)}; fielded-lexical results capped by remaining slots`);
        }
        gaps.push(...(lexItems.length > 0 ? lex.gaps : lex.gaps.filter((g) => !g.startsWith("fielded-lexical: inferred"))));
        stale.push(...lex.stale);
      }
    }

    const completeness =
      res.coverage === "unknown" && items.length === 0 && gaps.length === 0 && unresolved.length === 0
        ? "unknown"
        : undefined;
    return toEvidenceOutcome({ items, gaps, unresolved, stale, completeness, informationalLimits });
  }

  async function runRelationships(ctx: RequestContext, query: RelationQuery): Promise<EvidenceOutcome> {
    const ensured = await ensure(ctx);
    const blocked = ensureToEvidenceOutcome(ensured);
    if (blocked !== null) return blocked;
    if (ensured.kind !== "ready") return { status: "backend-failure", reason: "internal", detail: "code-intelligence workspace unavailable" };
    const entry = ensured.entry;
    const limit = Math.min(query.limit ?? 100, 200);
    const snap = snapshotGaps(entry);
    const gaps: string[] = [...snap.gaps];
    const unresolved: string[] = [...snap.unresolved];
    const stale: StaleLocation[] = [];
    const items: Evidence[] = [];
    const represented = new Set<string>();
    const informationalLimits: string[] = [...snap.informational];
    // Classify one query layer result for this candidate: slice/dynamic notes
    // are informational unless a literal dynamic import targets this file;
    // unresolved entries only count when they name this binding.
    const classify = (
      result: { readonly coverage: string; readonly limits: readonly string[]; readonly unresolved: readonly QueryUnresolvedEvidence[] },
      candidate: TargetCandidate,
    ): void => {
      const partitioned = partitionLimits(result.limits);
      informationalLimits.push(...partitioned.informational);
      if (result.coverage !== "complete-within-scope") gaps.push(...partitioned.real);
      if (
        result.limits.includes(DYNAMIC_IMPORT_PRESENT_LIMIT) &&
        dynamicImportTargets(entry, candidate.file)
      ) {
        gaps.push(DYNAMIC_IMPORT_PRESENT_LIMIT);
      }
      if (result.coverage !== "complete-within-scope") {
        unresolved.push(
          ...relevantUnresolved(result.unresolved, candidate.exportedName, [candidate.file]).map(
            (u) => `${u.file}: ${u.status}: ${u.reason}`,
          ),
        );
        // Multilang dynamic constructs (dynamic require/source/import specifiers
        // in a same-grammar file) can hide callers/importers even when they do
        // not name the binding; surface them instead of claiming completeness.
        const mlGraph = entry.ws.multilangGraph;
        const targetGrammar = multilangGrammarForPath(candidate.file);
        if (mlGraph !== undefined && targetGrammar !== null) {
          for (const u of result.unresolved) {
            if (!u.reason.includes("dynamic")) continue;
            if (multilangGrammarForPath(u.file) !== targetGrammar) continue;
            unresolved.push(`${u.file}: ${u.status}: ${u.reason}`);
          }
        }
      }
    };

    const candidates = targetCandidates(entry, query.symbol);
    const unsupportedDetail = multilangUnsupportedDetail(entry, query.symbol);
    const hasCapableCandidate = candidates.some((c) => syntaxGrammarForPath(c.file) !== null || MULTILANG_RELATIONSHIP_GRAMMARS_WITH_PHP.has(multilangGrammarForPath(c.file) ?? ""));
    if (unsupportedDetail !== undefined && !hasCapableCandidate) {
      return { status: "unsupported", capability: "relationships", detail: unsupportedDetail };
    }
    if (candidates.length === 0) {
      unresolved.push(`symbol "${query.symbol}": no declaration or exporter found in the snapshot`);
      gaps.push(`unresolved-symbol:${query.symbol}`);
      return toEvidenceOutcome({ items, gaps, unresolved, stale, forcePartial: true, informationalLimits });
    }
    const ambiguous = candidates.length > 1;

    if (query.direction === "callers") {
      for (const candidate of candidates) {
        if (items.length >= limit) break;
        const callers = queryCallers(entry.ws, { targetFile: candidate.file, exportedName: candidate.exportedName, limit: 1000 });
        classify(callers, candidate);
        if (callers.unverified.length > 0) {
          unresolved.push(
            ...callers.unverified.map((u) => `${u.file}: textual-candidate call ${u.calleeText} has no verified binding origin`),
          );
        }
        for (const caller of callers.items) {
          if (items.length >= limit) break;
          const verified = await verify(ctx, entry, caller.file, caller.range, caller.localName);
          if (verified.stale !== undefined) {
            stale.push(verified.stale);
            gaps.push(verified.gap as string);
            continue;
          }
          if (verified.ref === undefined) {
            if (verified.gap !== undefined) gaps.push(verified.gap);
            if (verified.unresolved !== undefined) unresolved.push(verified.unresolved);
            continue;
          }
          if (verified.gap !== undefined) gaps.push(verified.gap);
          represented.add(`${caller.file}\0${caller.localName}`);
          items.push({
            id: `code-intelligence:callers:${caller.via}:${verified.ref.relativePath}:${verified.ref.startLine}:${caller.localName}`,
            kind: "relation",
            provenance: provenance(`relationships:callers:${caller.via}`, entry.snapshot.revision),
            confidence: ambiguous ? "ambiguous" : "inferred",
            freshness: "current",
            refs: [verified.ref],
            relation: "calls",
            from: caller.enclosingName ?? caller.localName,
            to: query.symbol,
          });
        }
        // Import-only files (imported, never called) are references, not callers.
        const importers = queryImporters(entry.ws, {
          targetFile: candidate.file,
          exportedName: candidate.exportedName,
          limit: 1000,
        });
        classify(importers, candidate);
        for (const importer of [...importers.direct.items, ...importers.viaReexport.items]) {
          if (items.length >= limit) break;
          if (importer.localName !== null && represented.has(`${importer.file}\0${importer.localName}`)) continue;
          if (importer.statementRange === undefined) {
            gaps.push(`unlocated-importer:${importer.file}`);
            continue;
          }
          const verified = await verify(ctx, entry, importer.file, importer.statementRange, importer.localName ?? query.symbol);
          if (verified.stale !== undefined) {
            stale.push(verified.stale);
            gaps.push(verified.gap as string);
            continue;
          }
          if (verified.ref === undefined) {
            if (verified.gap !== undefined) gaps.push(verified.gap);
            if (verified.unresolved !== undefined) unresolved.push(verified.unresolved);
            continue;
          }
          if (verified.gap !== undefined) gaps.push(verified.gap);
          items.push({
            id: `code-intelligence:references:${importer.via}:${verified.ref.relativePath}:${verified.ref.startLine}:${importer.localName ?? query.symbol}`,
            kind: "relation",
            provenance: provenance(`relationships:references:${importer.via}`, entry.snapshot.revision),
            confidence: ambiguous ? "ambiguous" : "inferred",
            freshness: "current",
            refs: [verified.ref],
            relation: "references",
            from: importer.localName ?? importer.file,
            to: query.symbol,
          });
        }
      }
      return toEvidenceOutcome({ items, gaps, unresolved, stale, informationalLimits });
    }

    // callees: syntactic call sites inside the declaration, origins best-effort.
    gaps.push("callees: syntactic call sites inside the declaration only; origins are best-effort binding resolution, not transitive");
    const declarations: { readonly file: string; readonly decl: CieRange; readonly multilang: boolean }[] = [];
    for (const file of entry.ws.graph.files) {
      const facts = entry.ws.factsByPath.get(file);
      if (facts === undefined) continue;
      for (const decl of facts.declarations) {
        if (decl.name === query.symbol) declarations.push({ file, decl: decl.range, multilang: false });
      }
    }
    for (const [file, facts] of entry.multilangFacts) {
      for (const decl of facts.declarations) {
        if (decl.name === query.symbol) declarations.push({ file, decl: decl.range, multilang: true });
      }
    }
    if (declarations.length === 0) {
      unresolved.push(`symbol "${query.symbol}": no declaration found for callee inspection`);
      return toEvidenceOutcome({ items, gaps, unresolved, stale, forcePartial: true, informationalLimits });
    }
    for (const { file, decl, multilang } of declarations) {
      if (items.length >= limit) break;
      const calls = multilang ? entry.multilangFacts.get(file)?.calls : entry.ws.factsByPath.get(file)?.calls;
      if (calls === undefined) continue;
      const inside = calls
        .filter((c) => c.range.startUtf16 >= decl.startUtf16 && c.range.endUtf16 <= decl.endUtf16)
        .sort((a, b) => a.range.startUtf16 - b.range.startUtf16);
      for (const call of inside) {
        if (items.length >= limit) break;
        let to = call.calleeText;
        if (call.calleePropertyName === null && call.calleeBaseName !== null) {
          const graph = multilang ? entry.ws.multilangGraph : entry.ws.graph;
          const resolved = graph?.resolveBinding(file, call.calleeBaseName);
          if (resolved?.origin?.name != null) to = resolved.origin.name;
          else to = call.calleeBaseName;
        }
        const verified = await verify(ctx, entry, file, call.range, call.calleeBaseName ?? undefined);
        if (verified.stale !== undefined) {
          stale.push(verified.stale);
          gaps.push(verified.gap as string);
          continue;
        }
        if (verified.ref === undefined) {
          if (verified.gap !== undefined) gaps.push(verified.gap);
          if (verified.unresolved !== undefined) unresolved.push(verified.unresolved);
          continue;
        }
        if (verified.gap !== undefined) gaps.push(verified.gap);
        items.push({
          id: `code-intelligence:callees:${verified.ref.relativePath}:${verified.ref.startLine}:${to}`,
          kind: "relation",
          provenance: provenance("relationships:callees:syntactic", entry.snapshot.revision),
          confidence: "inferred",
          freshness: "current",
          refs: [verified.ref],
          relation: "calls",
          from: query.symbol,
          to,
        });
      }
    }
    return toEvidenceOutcome({ items, gaps, unresolved, stale, forcePartial: true, informationalLimits });
  }

  async function runImpact(ctx: RequestContext, query: ImpactQuery): Promise<EvidenceOutcome> {
    const ensured = await ensure(ctx);
    const blocked = ensureToEvidenceOutcome(ensured);
    if (blocked !== null) return blocked;
    if (ensured.kind !== "ready") return { status: "backend-failure", reason: "internal", detail: "code-intelligence workspace unavailable" };
    const entry = ensured.entry;
    const limit = Math.min(query.limit ?? 100, 200);
    const snap = snapshotGaps(entry);
    const gaps: string[] = [
      ...snap.gaps,
      ...(query.depth > 1 ? [`impact-transitive-depth-not-traversed:${String(query.depth)}`] : []),
    ];
    // Impact stays always-partial by contract; the direct-only depth note is
    // informational at depth 1 (emitted because the outcome is partial) and
    // the transitive note above is the real gap at depth > 1.
    const informationalLimits: string[] = [
      ...snap.informational,
      `impact-depth:${String(query.depth)}: CIE impact covers direct importers/callers/exporters/tests only`,
    ];
    const unresolved: string[] = [...snap.unresolved];
    const stale: StaleLocation[] = [];
    const items: Evidence[] = [];
    const seenKeys = new Set<string>();

    const candidates = targetCandidates(entry, query.symbol);
    const unsupportedDetail = multilangUnsupportedDetail(entry, query.symbol);
    const hasCapableCandidate = candidates.some((c) => syntaxGrammarForPath(c.file) !== null || MULTILANG_RELATIONSHIP_GRAMMARS_WITH_PHP.has(multilangGrammarForPath(c.file) ?? ""));
    if (unsupportedDetail !== undefined && !hasCapableCandidate) {
      return { status: "unsupported", capability: "impact", detail: unsupportedDetail };
    }
    if (candidates.length === 0) {
      unresolved.push(`symbol "${query.symbol}": no declaration or exporter found in the snapshot`);
      gaps.push(`unresolved-symbol:${query.symbol}`);
      return toEvidenceOutcome({ items, gaps, unresolved, stale, forcePartial: true, informationalLimits });
    }

    const addRelation = async (
      operation: string,
      file: string,
      range: CieRange,
      relation: "calls" | "references",
      from: string,
      to: string,
      symbol?: string,
    ): Promise<void> => {
      if (items.length >= limit) return;
      const key = `${relation}\0${file}\0${range.startLine}\0${range.endLine}\0${from}\0${to}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      const verified = await verify(ctx, entry, file, range, symbol);
      if (verified.stale !== undefined) {
        stale.push(verified.stale);
        gaps.push(verified.gap as string);
        return;
      }
      if (verified.ref === undefined) {
        if (verified.gap !== undefined) gaps.push(verified.gap);
        if (verified.unresolved !== undefined) unresolved.push(verified.unresolved);
        return;
      }
      if (verified.gap !== undefined) gaps.push(verified.gap);
      items.push({
        id: `code-intelligence:impact:${operation}:${verified.ref.relativePath}:${verified.ref.startLine}:${from}`,
        kind: "relation",
        provenance: provenance(`impact:${operation}`, entry.snapshot.revision),
        confidence: "inferred",
        freshness: "current",
        refs: [verified.ref],
        relation,
        from,
        to,
      });
    };

    for (const candidate of candidates) {
      if (items.length >= limit) break;
      const impact = queryImpact(entry.ws, { targetFile: candidate.file, exportedName: candidate.exportedName, limit: 1000 });
      const partitioned = partitionLimits(impact.limits);
      informationalLimits.push(...partitioned.informational);
      gaps.push(...partitioned.real);
      if (impact.limits.includes(DYNAMIC_IMPORT_PRESENT_LIMIT) && dynamicImportTargets(entry, candidate.file)) {
        gaps.push(DYNAMIC_IMPORT_PRESENT_LIMIT);
      }
      unresolved.push(
        ...relevantUnresolved(impact.unresolved, candidate.exportedName, [candidate.file]).map(
          (u) => `${u.file}: ${u.status}: ${u.reason}`,
        ),
      );
      const targetGrammar = multilangGrammarForPath(candidate.file);
      if (entry.ws.multilangGraph !== undefined && targetGrammar !== null) {
        for (const u of impact.unresolved) {
          if (!u.reason.includes("dynamic")) continue;
          if (multilangGrammarForPath(u.file) !== targetGrammar) continue;
          unresolved.push(`${u.file}: ${u.status}: ${u.reason}`);
        }
      }

      for (const caller of impact.callers.items) {
        await addRelation(
          `callers:${caller.via}`,
          caller.file,
          caller.range,
          "calls",
          caller.enclosingName ?? caller.localName,
          query.symbol,
          caller.localName,
        );
      }
      for (const section of [impact.importers.direct.items, impact.importers.viaReexport.items]) {
        for (const importer of section) {
          if (importer.statementRange === undefined) continue;
          await addRelation(
            `references:${importer.via}`,
            importer.file,
            importer.statementRange,
            "references",
            importer.localName ?? importer.file,
            query.symbol,
            importer.localName ?? undefined,
          );
        }
      }
      for (const section of [impact.tests.direct.items, impact.tests.viaReexport.items]) {
        for (const test of section) {
          for (const call of test.calls) {
            await addRelation(
              `tests:${test.via}`,
              test.file,
              call.range,
              "calls",
              call.enclosingName ?? call.localName,
              query.symbol,
              call.localName,
            );
          }
        }
      }
      for (const exporter of impact.exporters.items) {
        if (items.length >= limit) break;
        if (exporter.statementRange === undefined) continue;
        const key = `exporter\0${exporter.file}\0${exporter.statementRange.startLine}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const verified = await verify(ctx, entry, exporter.file, exporter.statementRange, exporter.exportedName);
        if (verified.stale !== undefined) {
          stale.push(verified.stale);
          gaps.push(verified.gap as string);
          continue;
        }
        if (verified.ref === undefined) continue;
        if (verified.gap !== undefined) gaps.push(verified.gap);
        items.push({
          id: `code-intelligence:impact:exporter:${verified.ref.relativePath}:${verified.ref.startLine}:${exporter.exportedName}`,
          kind: "symbol",
          provenance: provenance("impact:exporter", entry.snapshot.revision),
          confidence: "inferred",
          freshness: "current",
          refs: [verified.ref],
          name: exporter.exportedName,
          symbolKind: "export",
          ...(exporter.statementText !== undefined ? { signature: firstLine(exporter.statementText) } : {}),
        });
      }
    }
    return toEvidenceOutcome({ items, gaps, unresolved, stale, forcePartial: true, informationalLimits });
  }

  async function runInspect(ctx: RequestContext, ref: SourceRef): Promise<EvidenceOutcome> {
    const pre = precheck(ctx);
    if (pre !== null && pre.kind !== "ready") return ensureToEvidenceOutcome(pre) as unknown as EvidenceOutcome;
    const read = await verifySourceRange(ctx, ref);
    if (read.status === "denied") return { status: "denied", reason: read.reason, detail: read.detail };
    if (read.status === "missing") {
      const stale: StaleLocation = {
        relativePath: ref.relativePath,
        startLine: ref.startLine,
        endLine: ref.endLine,
        reason: "path-missing",
        detail: read.detail,
      };
      return {
        status: "stale",
        value: { items: [], completeness: "partial", unresolved: [ref.relativePath], limits: [`stale:${ref.relativePath}:path-missing`] },
        stale: [stale],
      };
    }
    if (read.status === "stale") {
      return {
        status: "stale",
        value: { items: [], completeness: "partial", unresolved: [], limits: [`stale:${read.stale.relativePath}:${read.stale.reason}`] },
        stale: [read.stale],
      };
    }
    const item: Evidence = {
      id: `code-intelligence:${read.ref.relativePath}:${read.ref.startLine}:source`,
      kind: "source",
      provenance: { provider: CODE_INTELLIGENCE_PROVIDER_NAME, operation: "inspect", revision: read.ref.contentHash },
      confidence: "verified",
      freshness: "current",
      refs: [read.ref],
      text: read.text,
    };
    const gaps = read.status === "partial" ? [read.limit] : [];
    return toEvidenceOutcome({ items: [item], gaps, unresolved: [], stale: [] });
  }

  async function guardedEvidence(run: () => Promise<EvidenceOutcome>): Promise<EvidenceOutcome> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return { status: "cancelled" };
      return {
        status: "backend-failure",
        reason: "internal",
        detail: `code-intelligence provider failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  return {
    providerName: CODE_INTELLIGENCE_PROVIDER_NAME,
    ...(fallback?.providerName === undefined ? {} : { fallbackProviderName: fallback.providerName }),

    capabilities(): ProviderCapabilities {
      return {
        search: true,
        inspect: true,
        relationships: true,
        impact: true,
        sync: true,
        consistentSnapshot: false,
        cancellation: true,
        languages: [...observedLanguages].sort(),
      };
    },

    async open(ctx: RequestContext): Promise<ProviderOpenResult> {
      const ensured = await ensure(ctx).catch((error: unknown): EnsureResult => ({
        kind: "backend-failure",
        reason: "internal",
        detail: error instanceof Error ? error.message : String(error),
      }));
      let result: ProviderOpenResult;
      switch (ensured.kind) {
        case "ready": {
          const degraded = snapshotDegraded(ensured.entry);
          const index = buildIndexStatus(ctx, ensured.entry);
          if (!degraded) {
            result = { status: "ready", index };
          } else {
            const limits = dedupe([
              ...ensured.entry.snapshot.limits.filter((limit) => !isInformationalLimit(limit)),
              ...ensured.entry.ws.limits,
              ...ensured.entry.multilangGaps,
              ...(parseErrorsOf(ensured.entry) > 0 ? [`parse-errors:${String(parseErrorsOf(ensured.entry))}`] : []),
            ]);
            const detail = `code-intelligence snapshot is incomplete: ${limits.slice(0, 5).join("; ")}${limits.length > 5 ? ` (+${String(limits.length - 5)} more)` : ""}`;
            result = { status: "degraded", index, detail };
          }
          break;
        }
        case "missing":
          result = { status: "missing", detail: ensured.detail };
          break;
        case "denied":
          result = { status: "failed", detail: `denied (${ensured.reason}): ${ensured.detail}` };
          break;
        case "cancelled":
          result = { status: "failed", detail: "cancelled" };
          break;
        case "timeout":
          result = { status: "failed", detail: `timeout after ${String(ensured.deadlineMs)} ms` };
          break;
        case "backend-failure":
          result =
            ensured.reason === "missing-backend"
              ? { status: "unavailable", detail: ensured.detail }
              : { status: "failed", detail: ensured.detail };
          break;
      }
      if (fallback !== undefined && (result.status === "unavailable" || result.status === "missing" || result.status === "failed")) {
        try {
          return await fallback.open(ctx);
        } catch {
          return result;
        }
      }
      return result;
    },

    async search(ctx: RequestContext, query: SymbolQuery): Promise<EvidenceOutcome> {
      const outcome = await guardedEvidence(() => runSearch(ctx, query));
      if (fallback === undefined) return outcome;
      return fallbackEvidence(outcome, () => fallback.search(ctx, query));
    },

    /**
     * ADR-0018 lexical seam for the retrieval layer (parent wires the
     * `features.fieldedLexical` gate to the provider option): explanatory
     * candidates over the in-memory fielded index, byte-verified refs,
     * always `inferred`/partial. Gate off → typed `unsupported`.
     */
    async searchLexical(ctx: RequestContext, query: SearchLexicalQuery): Promise<EvidenceOutcome> {
      if (!fieldedLexicalEnabled) {
        return {
          status: "unsupported",
          capability: "fieldedLexical",
          detail: "fielded lexical index is disabled (fieldedLexical gate off); enable the provider option to consult docs/comments fields",
        };
      }
      const term = (query.term ?? query.query ?? "").trim();
      return guardedEvidence(async () => {
        const ensured = await ensure(ctx);
        const blocked = ensureToEvidenceOutcome(ensured);
        if (blocked !== null) return blocked;
        if (ensured.kind !== "ready") return { status: "backend-failure", reason: "internal", detail: "code-intelligence workspace unavailable" } as EvidenceOutcome;
        if (term === "") {
          return toEvidenceOutcome({ items: [], gaps: ["fielded-lexical: empty term"], unresolved: [], stale: [], forcePartial: true });
        }
        const lex = await lexicalEvidence(ctx, ensured.entry, term, query);
        const gaps = lex.items.length === 0 && lex.gaps.length === 0
          ? ["fielded-lexical: no candidates"]
          : lex.gaps;
        return toEvidenceOutcome({ items: lex.items, gaps, unresolved: [], stale: lex.stale, forcePartial: lex.items.length > 0 });
      });
    },

    async inspect(ctx: RequestContext, ref: SourceRef): Promise<EvidenceOutcome> {
      const outcome = await guardedEvidence(() => runInspect(ctx, ref));
      if (fallback === undefined) return outcome;
      return fallbackEvidence(outcome, () => fallback.inspect(ctx, ref));
    },

    async relationships(ctx: RequestContext, query: RelationQuery): Promise<EvidenceOutcome> {
      const outcome = await guardedEvidence(() => runRelationships(ctx, query));
      if (fallback === undefined) return outcome;
      return fallbackEvidence(outcome, () => fallback.relationships(ctx, query));
    },

    async impact(ctx: RequestContext, query: ImpactQuery): Promise<EvidenceOutcome> {
      const outcome = await guardedEvidence(() => runImpact(ctx, query));
      if (fallback === undefined) return outcome;
      return fallbackEvidence(outcome, () => fallback.impact(ctx, query));
    },

    async status(ctx: RequestContext): Promise<Outcome<IndexStatus>> {
      const run = async (): Promise<Outcome<IndexStatus>> => {
        const ensured = await ensure(ctx);
        switch (ensured.kind) {
          case "ready":
            return { status: "ok", value: buildIndexStatus(ctx, ensured.entry) };
          case "missing":
            return { status: "ok", value: missingIndexStatus(ctx) };
          case "cancelled":
            return { status: "cancelled" };
          case "timeout":
            return { status: "timeout", deadlineMs: ensured.deadlineMs };
          case "denied":
            return { status: "denied", reason: ensured.reason, detail: ensured.detail };
          case "backend-failure":
            return { status: "backend-failure", reason: ensured.reason, detail: ensured.detail };
        }
      };
      let outcome: Outcome<IndexStatus>;
      try {
        outcome = await run();
      } catch (error) {
        outcome = {
          status: "backend-failure",
          reason: "internal",
          detail: error instanceof Error ? error.message : String(error),
        };
      }
      if (fallback === undefined) return outcome;
      return maybeFallback(outcome, () => fallback.status(ctx));
    },

    async synchronize(ctx: RequestContext): Promise<Outcome<SyncResult>> {
      const run = async (): Promise<Outcome<SyncResult>> => {
        const pre = precheck(ctx);
        if (pre !== null && pre.kind !== "ready") {
          return pre.kind === "cancelled"
            ? { status: "cancelled" }
            : { status: "timeout", deadlineMs: (pre as Extract<EnsureResult, { kind: "timeout" }>).deadlineMs };
        }
        const key = cacheKey(ctx);
        const before = cache.get(key);
        const ensured = await ensure(ctx, true);
        switch (ensured.kind) {
          case "ready": {
            let pendingBefore: SyncResult["pendingBefore"] = { ...NO_PENDING };
            if (before !== undefined) {
              const afterHashes = new Map(ensured.entry.snapshot.entries.map((e) => [e.path, e.contentHash]));
              const beforeHashes = new Map(before.snapshot.entries.map((e) => [e.path, e.contentHash]));
              let added = 0;
              let modified = 0;
              let removed = 0;
              for (const [path, hash] of afterHashes) {
                const prev = beforeHashes.get(path);
                if (prev === undefined) added += 1;
                else if (prev !== hash) modified += 1;
              }
              for (const path of beforeHashes.keys()) if (!afterHashes.has(path)) removed += 1;
              pendingBefore = { added, modified, removed };
            }
            return { status: "ok", value: { pendingBefore, pendingAfter: { ...NO_PENDING } } };
          }
          case "missing":
            return { status: "backend-failure", reason: "missing-index", detail: ensured.detail };
          case "cancelled":
            return { status: "cancelled" };
          case "timeout":
            return { status: "timeout", deadlineMs: ensured.deadlineMs };
          case "denied":
            return { status: "denied", reason: ensured.reason, detail: ensured.detail };
          case "backend-failure":
            return { status: "backend-failure", reason: ensured.reason, detail: ensured.detail };
        }
      };
      let outcome: Outcome<SyncResult>;
      try {
        outcome = await run();
      } catch (error) {
        outcome = {
          status: "backend-failure",
          reason: "internal",
          detail: error instanceof Error ? error.message : String(error),
        };
      }
      if (fallback === undefined) return outcome;
      return maybeFallback(outcome, () => fallback.synchronize(ctx));
    },

    async snapshot(_ctx: RequestContext): Promise<UnsupportedOutcome> {
      return {
        status: "unsupported",
        capability: "consistentSnapshot",
        detail: "the code-intelligence provider loads an in-memory workspace snapshot per call; it exports no consistent cross-worktree snapshot",
      };
    },

    async close(): Promise<void> {
      cache.clear();
      commentCache.clear();
      managerHandles.clear();
      observedLanguages.clear();
      for (const language of SUPPORTED_LANGUAGES) observedLanguages.add(language);
      if (options.closeIndexManager === true) {
        await indexManager?.close().catch(() => undefined);
      }
    },
  };
}
