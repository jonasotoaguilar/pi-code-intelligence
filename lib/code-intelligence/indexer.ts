/**
 * CIE background/indexer manager (T6, S4/S5/S7): lazy, content-addressed
 * workspace indexing over the committed snapshot loader (`snapshot.ts`),
 * syntax extractor (`syntax.ts`), query workspace (`query.ts`) and SQLite
 * manifest store (`manifest.ts`).
 *
 * What this makes real (previously only designed in
 * `docs/CODE_INTELLIGENCE_ENGINE_ARCHITECTURE.md` §6):
 * - **Per-worktree manifests, shared blob facts.** Each registered
 *   root/worktree gets a manifest key (`manifest.ts` workspace key) mapping
 *   path → content hash/size. Parsed syntax facts are stored once per blob
 *   hash + parser + parser version and reused across every worktree/branch
 *   and across manager instances (sessions) sharing the same store file:
 *   an unchanged blob is never re-parsed.
 * - **Incremental refresh.** A refresh re-loads the bounded snapshot with
 *   the exact `snapshot.ts` semantics (authorized scope fail-closed, symlinks
 *   never followed, caps, binary/oversize skips), parses only blobs whose
 *   facts are missing from the store, then atomically replaces the manifest.
 *   Edits, deletes, renames and untracked files are therefore reflected by
 *   hash/size diff, and a cancelled/timed-out refresh never mutates the
 *   previous manifest.
 * - **Freshness honesty.** `getWorkspaceSnapshot` verifies the held snapshot
 *   against current disk bytes (`verifyFreshness` per entry) and against the
 *   store's manifest revision (another session may have refreshed). A held
 *   snapshot that no longer matches is returned as `stale` with reasons —
 *   never labelled `fresh`.
 * - **Background scheduling, lazily.** Nothing runs at import or at manager
 *   creation: no store connection, no timers, no watchers. The store opens
 *   and the optional poll interval / `fs.watch` watchers start on the first
 *   `start()`/`ensureWorkspace()`/`refreshWorkspace()` (or explicit
 *   `watch()`), and `close()`/`stop()` idempotently tears down only this
 *   manager's own timers, watchers and SQLite connection. `notePathChanged`
 *   is the editor/tool hook: it validates the workspace-relative path and
 *   schedules a debounced refresh (also usable when no OS watcher exists).
 * - **Bounded concurrency + coalescing.** Concurrent refresh requests for
 *   one root share one in-flight run (a follow-up run is queued only if work
 *   arrived during it); across roots, at most `maxConcurrentRefreshes` runs
 *   proceed at once.
 *
 * Safety: source files are never mutated; the store lives at an injected
 * path or the cache/env convention (`PI_CIE_INDEX_STORE`, else
 * `$XDG_CACHE_HOME`/`~/.cache` + `pi-code-intelligence/cie-index.db`) and a
 * store path inside a hidden index/cache directory is refused outright.
 * Worktree identity is derived
 * without a shell: explicit key, else a hash of workspace id + git common
 * dir (read from `.git`/`commondir` files) + canonical root.
 *
 * Limits (honest): `fs.watch(recursive)` support and event delivery vary by
 * platform/filesystem (WSL2, network mounts lose events) — the poll interval
 * and manual `notePathChanged` are the backstops, and `getWorkspaceSnapshot`
 * verification is the last line of defence. Facts cached under a parser
 * version are only valid for that backend: bump `parserVersion` when the
 * backend/grammar set changes.
 */

import { existsSync, readdirSync, realpathSync, watch, type FSWatcher } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import type { DenialReason } from "../../contracts/evidence.ts";
import type { AuthorizedScope, WorkspaceIdentity } from "../../contracts/workspace.ts";
import { sha256Hex } from "../storage/hash.ts";
import {
  createQueryWorkspace,
  type CieQueryWorkspace,
} from "./query.ts";
import {
  openManifestStore,
  validateWorkspaceRelativePath,
  verifyFreshness,
  type ManifestStore,
} from "./manifest.ts";
import {
  loadWorkspaceSnapshot,
  type LoadWorkspaceSnapshotOptions,
  type WorkspaceSnapshot,
} from "./snapshot.ts";
import {
  extractSyntaxFactsFromSource,
  loadDefaultSyntaxBackend,
  SYNTAX_MAX_SOURCE_BYTES,
  syntaxGrammarForPath,
  type SyntaxAstBackend,
  type SyntaxBackendLoader,
  type SyntaxFileFacts,
} from "./syntax.ts";
import {
  isPersistableMultilangFacts,
  multilangFactsKind,
  restoreMultilangSyntaxFacts,
  type MultilangSyntaxFileFacts,
} from "./syntax-multilang.ts";
import {
  buildStoredCommentFactsPayload,
  commentDeclarationsKey,
  commentFactsKind,
  COMMENT_FACTS_PARSER,
  COMMENT_FACTS_PARSER_VERSION,
  validateCommentFactsPayload,
  restoreCommentFacts,
  type CommentDeclarationInput,
  type CommentFact,
  type ExtractCommentFactsResult,
} from "./comment-index.ts";

export { COMMENT_FACTS_PARSER, COMMENT_FACTS_PARSER_VERSION } from "./comment-index.ts";

/** Parser identity under which blob facts are keyed in the manifest store. */
export const CIE_FACTS_PARSER = "cie-syntax";
/** Default parser version; bump when backend/grammar/extraction semantics change. */
export const CIE_FACTS_PARSER_VERSION = "v1";
/**
 * Bound on batched fact persistence during a refresh (T19/S50): freshly
 * parsed persistable facts are accumulated and flushed via one store
 * transaction per batch of this many facts, instead of one transaction per
 * file. A refresh persisting N facts therefore runs at most
 * ceil(N / CIE_FACT_BATCH_SIZE) fact-write transactions, plus the single
 * `replaceManifest` transaction. Facts are flushed BEFORE the manifest
 * publish (in their own transactions, never across the `replaceManifest`
 * CAS boundary): if the publish is refused, the flushed facts remain
 * unreferenced until GC grace expires — exactly as the previous per-file
 * `putFact` behaviour left them — and never corrupt published state.
 */
export const CIE_FACT_BATCH_SIZE = 256;
const FACTS_KIND = "syntax";

/**
 * Blob-facts kind for JS/TS syntax facts (F05): keyed by resolved grammar and
 * the semantically relevant config (source cap) in addition to the parser +
 * parser-version columns, mirroring `multilangFactsKind`. Files with no
 * grammar use a deterministic `unsupported:<ext>` key so an extension change
 * never reuses another grammar's facts. Identical bytes under different
 * grammars therefore never share facts.
 */
function syntaxFactsKind(grammar: string | null, path: string, maxSourceBytes: number): string {
  if (grammar !== null) return `${FACTS_KIND}:${grammar}:${maxSourceBytes}`;
  const basename = path.slice(path.lastIndexOf("/") + 1);
  const dot = basename.lastIndexOf(".");
  const ext = dot > 0 ? basename.slice(dot).toLowerCase() : "";
  return `${FACTS_KIND}:unsupported:${ext}`;
}

/**
 * Persistable syntax facts (F05): content-determined outcomes only.
 * Transient `grammar-unavailable` (backend/grammar not yet installed) is
 * never persisted, so a later-installed grammar is used on the next refresh.
 */
function isPersistableSyntaxFacts(facts: SyntaxFileFacts): boolean {
  if (facts.parseStatus === "unsupported-extension") return true;
  return facts.parseStatus === "ok" || facts.parseStatus === "parser-failure" || facts.parseStatus === "too-large";
}

/** Parser identity for persisted multi-language syntax facts (slice 4). */
export const CIE_MULTILANG_FACTS_PARSER = "cie-multilang-syntax";
/** Parser version for multilang facts; bump with extraction/tier-key semantics. */
export const CIE_MULTILANG_FACTS_PARSER_VERSION = "v1";

/** Store lookup outcome for persisted multilang facts (content-addressed). */
export type StoredMultilangFactLookup =
  | { readonly status: "found"; readonly facts: MultilangSyntaxFileFacts }
  | { readonly status: "not-found" }
  | { readonly status: "invalid"; readonly reason: string }
  | { readonly status: "unavailable"; readonly reason: string };

/** Store write outcome for persisted multilang facts. */
export type StoredMultilangFactStoreResult =
  | { readonly status: "stored" }
  | { readonly status: "invalid"; readonly reason: string }
  | { readonly status: "unavailable"; readonly reason: string };

/** Parser identity for persisted comment/documentation facts (ADR-0018 T3). */
export const CIE_COMMENT_FACTS_PARSER = COMMENT_FACTS_PARSER;
/** Parser version for comment facts; bump with extraction/tier semantics. */
export const CIE_COMMENT_FACTS_PARSER_VERSION = COMMENT_FACTS_PARSER_VERSION;

/** Store lookup outcome for persisted comment facts (content-addressed). */
export type StoredCommentFactLookup =
  | { readonly status: "found"; readonly facts: ExtractCommentFactsResult; readonly result: ExtractCommentFactsResult }
  | { readonly status: "not-found" }
  | { readonly status: "invalid"; readonly reason: string }
  | { readonly status: "unavailable"; readonly reason: string };

/** Store write outcome for persisted comment facts. */
export type StoredCommentFactStoreResult =
  | { readonly status: "stored" }
  | { readonly status: "invalid"; readonly reason: string }
  | { readonly status: "unavailable"; readonly reason: string };

const CONFIG_BASENAMES: ReadonlySet<string> = new Set(["package.json", "tsconfig.json", "jsconfig.json"]);

/** Snapshot-shaping options a workspace registration may carry (forwarded to the loader). */
export interface CieWorkspaceSnapshotOptions {
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly excludeDirs?: readonly string[];
  readonly includeHidden?: boolean;
  readonly maxFiles?: number;
  readonly maxBytes?: number;
  readonly maxFileBytes?: number;
}

export interface CieIndexManagerOptions {
  /** Store DB path (parent created lazily on first use). Defaults to env/cache convention. */
  readonly storePath?: string;
  readonly busyTimeoutMs?: number;
  readonly maxPayloadBytes?: number;
  readonly parser?: string;
  readonly parserVersion?: string;
  /** Backend seam for syntax extraction; defaults to the lazy builtin loader. */
  readonly backend?: SyntaxAstBackend;
  readonly loadBackend?: SyntaxBackendLoader;
  /** Debounce window for `notePathChanged` scheduling (default 50 ms). */
  readonly debounceMs?: number;
  /** Backstop poll interval in ms; 0/absent disables. Timer is `unref`ed. */
  readonly pollIntervalMs?: number;
  /** Start `fs.watch(recursive)` watchers for registered workspaces (default false). */
  readonly watch?: boolean;
  /** Max simultaneous refresh runs across roots (default 1). */
  readonly maxConcurrentRefreshes?: number;
}

export interface CieOpenWorkspaceInput extends CieWorkspaceSnapshotOptions {
  readonly root: string;
  /** Explicit manifest key (validated/sanitised); wins over derivation. */
  readonly workspaceKey?: string;
  /** Alias for `workspaceKey`. */
  readonly worktreeKey?: string;
  readonly workspace?: WorkspaceIdentity;
  readonly authorizedScope?: AuthorizedScope;
}

export interface CieWorkspaceHandle {
  readonly workspaceKey: string;
  /** Resolved absolute root as registered (snapshot carries the realpath). */
  readonly root: string;
}

export type CieOpenOutcome =
  | { readonly status: "ready"; readonly workspace: CieWorkspaceHandle }
  | { readonly status: "invalid"; readonly reason: string }
  | { readonly status: "unavailable"; readonly reason: string; readonly detail?: string };

export interface CieRefreshStats {
  readonly added: number;
  readonly modified: number;
  readonly removed: number;
  /** Blobs actually parsed by this refresh (cache misses needing a parser). */
  readonly parsed: number;
  /** Entries whose facts were reused from the content-addressed store. */
  readonly reused: number;
  readonly files: number;
}

export type CieRefreshOutcome =
  | {
      readonly status: "refreshed";
      readonly workspaceKey: string;
      readonly root: string;
      readonly snapshot: WorkspaceSnapshot;
      readonly queryWorkspace: CieQueryWorkspace;
      readonly manifestRevision: number;
      readonly stats: CieRefreshStats;
      readonly limits: readonly string[];
      readonly unresolved: readonly string[];
      readonly freshness: "fresh";
    }
  | { readonly status: "denied"; readonly reason: DenialReason; readonly detail: string; readonly snapshot?: WorkspaceSnapshot | null }
  | { readonly status: "invalid-root"; readonly detail: string; readonly snapshot?: WorkspaceSnapshot | null }
  | { readonly status: "cancelled"; readonly snapshot?: WorkspaceSnapshot | null }
  | { readonly status: "timeout"; readonly deadlineMs: number; readonly snapshot?: WorkspaceSnapshot | null }
  | { readonly status: "not-found"; readonly detail: string }
  | { readonly status: "unavailable"; readonly reason: string; readonly detail?: string; readonly snapshot?: WorkspaceSnapshot | null };

export type CieGetSnapshotOutcome =
  | {
      readonly status: "fresh";
      readonly workspaceKey: string;
      readonly root: string;
      readonly snapshot: WorkspaceSnapshot;
      readonly queryWorkspace: CieQueryWorkspace | null;
      readonly manifestRevision: number | null;
      readonly limits: readonly string[];
      readonly unresolved: readonly string[];
      readonly freshness: "fresh";
    }
  | {
      readonly status: "stale";
      readonly workspaceKey: string;
      readonly root: string;
      readonly snapshot: WorkspaceSnapshot;
      readonly queryWorkspace: CieQueryWorkspace | null;
      readonly manifestRevision: number | null;
      readonly staleReasons: readonly string[];
      readonly limits: readonly string[];
      readonly unresolved: readonly string[];
      readonly freshness: "stale";
    }
  | { readonly status: "denied"; readonly reason: DenialReason; readonly detail: string }
  | { readonly status: "invalid-root"; readonly detail: string }
  | { readonly status: "cancelled" }
  | { readonly status: "timeout"; readonly deadlineMs: number }
  | { readonly status: "not-found"; readonly detail: string }
  | { readonly status: "unavailable"; readonly reason: string; readonly detail?: string };

/** Cheap view of a manager-held fresh snapshot: no scan, no disk-byte verification. */
export interface CieHeldWorkspaceSnapshot {
  readonly workspaceKey: string;
  readonly root: string;
  readonly snapshot: WorkspaceSnapshot;
  readonly queryWorkspace: CieQueryWorkspace;
  readonly manifestRevision: number;
  readonly limits: readonly string[];
  readonly unresolved: readonly string[];
  readonly freshness: "fresh";
}

export interface CieWorkspaceStatus {
  readonly workspaceKey: string;
  readonly root: string;
  readonly freshness: "fresh" | "stale" | "unknown";
  readonly staleReasons: readonly string[];
  /** Manifest revision last committed by this manager; null before first refresh. */
  readonly manifestRevision: number | null;
  /**
   * Revision currently committed in the shared store for this workspace, as
   * read from this manager's open store connection (another session/process
   * may have moved it). Null when the store is not open or holds no manifest
   * for the workspace. Cheap freshness signal: no file bytes are read.
   */
  readonly storeManifestRevision: number | null;
  readonly files: number;
  readonly pending: boolean;
  readonly refreshing: boolean;
  readonly watching: boolean;
  readonly lastRefreshedAt: string | null;
  readonly limits: readonly string[];
  readonly unresolved: readonly string[];
}

export interface CieIndexStatus {
  readonly started: boolean;
  readonly closed: boolean;
  readonly storePath: string;
  readonly storeOpened: boolean;
  readonly storeError: string | null;
  readonly workspaces: readonly CieWorkspaceStatus[];
}

export interface CieRefreshRequestOptions {
  readonly signal?: AbortSignal;
  readonly deadlineMs?: number;
}

/**
 * Default store location: `PI_CIE_INDEX_STORE` override, else
 * `$XDG_CACHE_HOME/pi-code-intelligence/cie-index.db`, else
 * `~/.cache/pi-code-intelligence/cie-index.db`.
 */
export function defaultCieIndexStorePath(
  env: Readonly<Record<string, string | undefined>> = process.env,
  homeDir: string = homedir(),
): string {
  const override = env["PI_CIE_INDEX_STORE"]?.trim();
  if (override !== undefined && override.length > 0) return resolve(override);
  const xdg = env["XDG_CACHE_HOME"]?.trim();
  const base = xdg !== undefined && xdg.length > 0 ? xdg : join(homeDir, ".cache");
  return join(base, "pi-code-intelligence", "cie-index.db");
}

/**
 * Store paths refuse hidden index/cache directories generically. The known
 * cache roots (`.cache`, `.local`) stay allowed: the default store lives
 * under `$XDG_CACHE_HOME`/`~/.cache`.
 */
function isAllowedHiddenSegment(segment: string): boolean {
  return segment === ".cache" || segment === ".local" || /cache/i.test(segment);
}

function isHiddenStorePath(storePath: string): boolean {
  const parts = storePath.split(sep);
  const canonical = storePath.endsWith(`${sep}pi-code-intelligence${sep}cie-index.db`);
  for (let i = 0; i < parts.length; i++) {
    const segment = parts[i] ?? "";
    if (!segment.startsWith(".") || segment === "." || segment === ".." || isAllowedHiddenSegment(segment)) continue;
    if (!canonical) return true;
    const dir = parts.slice(0, i + 1).join(sep) || sep;
    if (existsSync(dir)) {
      try {
        const entries = readdirSync(dir);
        // Reopening an explicit hidden root is allowed once CIE created its
        // own layout there; other pre-existing hidden state stays untouched.
        if (entries.length > 0 && !entries.includes("pi-code-intelligence")) return true;
      } catch {
        return true;
      }
    }
  }
  return false;
}

function isValidManifestKey(key: string): boolean {
  if (key.length === 0 || key.length > 256) return false;
  for (const ch of key) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

async function realpathOrResolved(path: string): Promise<string> {
  const absolute = resolve(path);
  try {
    return await realpath(absolute);
  } catch {
    return absolute;
  }
}

/** Reads the git common dir from `.git` files only — never spawns git. */
async function deriveGitCommonDir(rootAbsolute: string): Promise<string | undefined> {
  try {
    const gitPath = join(rootAbsolute, ".git");
    const info = await lstat(gitPath);
    if (info.isDirectory()) {
      const commonFile = join(gitPath, "commondir");
      try {
        const raw = (await readFile(commonFile, "utf8")).trim();
        if (raw.length > 0) return await realpathOrResolved(isAbsolute(raw) ? raw : resolve(gitPath, raw));
      } catch { /* main worktree: common dir is .git itself */ }
      return await realpathOrResolved(gitPath);
    }
    if (info.isFile()) {
      const raw = await readFile(gitPath, "utf8");
      const match = /^gitdir:\s*(.+)$/m.exec(raw);
      if (match === null || match[1] === undefined) return undefined;
      const gitDir = resolve(rootAbsolute, match[1].trim());
      try {
        const commonRaw = (await readFile(join(gitDir, "commondir"), "utf8")).trim();
        if (commonRaw.length > 0) return await realpathOrResolved(isAbsolute(commonRaw) ? commonRaw : resolve(gitDir, commonRaw));
      } catch { /* fall through */ }
      return await realpathOrResolved(gitDir);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function canonicalList(values: readonly string[] | undefined): string {
  if (values === undefined) return "";
  return JSON.stringify([...new Set(values)].sort());
}

/**
 * Authorization/snapshot-shaping factors that change indexed content
 * (F06/S46): authorized read roots, policy version, inclusions/exclusions,
 * hidden-directory handling and indexing limits. Session/conversation
 * identity and `allowedTools` are deliberately excluded — they do not
 * change what a snapshot contains. Returns null when the caller supplied
 * none of these factors, preserving the legacy key derivation (and its
 * persisted manifests) for factor-free registrations.
 */
function scopeFactorsDigest(input: {
  readonly authorizedScope?: AuthorizedScope;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly excludeDirs?: readonly string[];
  readonly includeHidden?: boolean;
  readonly maxFiles?: number;
  readonly maxBytes?: number;
  readonly maxFileBytes?: number;
}): string | null {
  const hasScope = input.authorizedScope !== undefined;
  const hasOptions =
    input.include !== undefined ||
    input.exclude !== undefined ||
    input.excludeDirs !== undefined ||
    input.includeHidden !== undefined ||
    input.maxFiles !== undefined ||
    input.maxBytes !== undefined ||
    input.maxFileBytes !== undefined;
  if (!hasScope && !hasOptions) return null;
  const source = JSON.stringify([
    input.authorizedScope?.policyVersion ?? "",
    canonicalList(input.authorizedScope?.readRoots),
    canonicalList(input.include),
    canonicalList(input.exclude),
    canonicalList(input.excludeDirs),
    input.includeHidden === undefined ? "" : String(input.includeHidden),
    input.maxFiles === undefined ? "" : String(input.maxFiles),
    input.maxBytes === undefined ? "" : String(input.maxBytes),
    input.maxFileBytes === undefined ? "" : String(input.maxFileBytes),
  ]);
  return sha256Hex(new TextEncoder().encode(source));
}

export async function deriveCieWorkspaceKey(input: {
  readonly root: string;
  readonly workspaceKey?: string;
  readonly worktreeKey?: string;
  readonly workspace?: WorkspaceIdentity;
  readonly authorizedScope?: AuthorizedScope;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly excludeDirs?: readonly string[];
  readonly includeHidden?: boolean;
  readonly maxFiles?: number;
  readonly maxBytes?: number;
  readonly maxFileBytes?: number;
}): Promise<string> {
  const explicit = input.workspaceKey ?? input.worktreeKey;
  const scopeDigest = scopeFactorsDigest(input);
  if (explicit !== undefined) {
    // F06: an explicit key names the worktree, not the authorization. When
    // scope factors are present they must be folded in, or a second caller
    // under a different authorization would reuse the first caller's state.
    if (scopeDigest !== null) {
      return `cie-${sha256Hex(new TextEncoder().encode(`${explicit}\0${scopeDigest}`))}`;
    }
    if (isValidManifestKey(explicit)) return explicit;
    return `cie-${sha256Hex(new TextEncoder().encode(explicit))}`;
  }
  const realRoot = await realpathOrResolved(input.root);
  const gitCommonDir = input.workspace?.gitCommonDir ?? (await deriveGitCommonDir(realRoot));
  const base = `${input.workspace?.id ?? ""}\0${gitCommonDir ?? ""}\0${realRoot}`;
  const source = scopeDigest !== null ? `${base}\0${scopeDigest}` : base;
  return `cie-${sha256Hex(new TextEncoder().encode(source))}`;
}

function emptyFacts(path: string, parseStatus: SyntaxFileFacts["parseStatus"], message: string): SyntaxFileFacts {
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

function asSyntaxFacts(payload: unknown, path: string): SyntaxFileFacts | null {
  if (typeof payload !== "object" || payload === null) return null;
  const rec = payload as Record<string, unknown>;
  if (!Array.isArray(rec["statements"]) || !Array.isArray(rec["declarations"]) || !Array.isArray(rec["calls"])) return null;
  return { ...(payload as SyntaxFileFacts), path };
}

function dedupe(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

interface WorkspaceState {
  readonly handle: CieWorkspaceHandle;
  readonly rootInput: string;
  readonly snapshotOptions: CieWorkspaceSnapshotOptions;
  readonly workspace?: WorkspaceIdentity;
  readonly authorizedScope?: AuthorizedScope;
  snapshot: WorkspaceSnapshot | null;
  queryWorkspace: CieQueryWorkspace | null;
  manifestRevision: number | null;
  freshness: "fresh" | "stale" | "unknown";
  staleReasons: string[];
  limits: string[];
  unresolved: string[];
  lastRefreshedAt: string | null;
  inFlight: Promise<CieRefreshOutcome> | null;
  pendingRerun: boolean;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  watcher: FSWatcher | null;
  watcherError: string | null;
  /** Path → change generation at which it was last noted; pruned only when a scan that started at/after that generation publishes. */
  dirtyPaths: Map<string, number>;
  /** Monotonic counter bumped by every `notePathChanged` (F08 generation tracking). */
  changeGeneration: number;
}

export class CieIndexManager {
  readonly #options: CieIndexManagerOptions;
  readonly #storePath: string;
  readonly #storePathInvalid: string | null;
  #store: ManifestStore | null = null;
  #storeError: string | null = null;
  #backendPromise: Promise<SyntaxAstBackend | null> | null = null;
  #states = new Map<string, WorkspaceState>();
  #byRoot = new Map<string, string>();
  #started = false;
  #closed = false;
  #pollTimer: ReturnType<typeof setInterval> | null = null;
  #abort = new AbortController();
  #activeRefreshes = 0;
  #refreshWaiters: Array<() => void> = [];

  constructor(options: CieIndexManagerOptions = {}) {
    this.#options = options;
    const raw = options.storePath ?? defaultCieIndexStorePath();
    this.#storePath = raw === ":memory:" ? raw : resolve(raw);
    this.#storePathInvalid =
      this.#storePath !== ":memory:" && isHiddenStorePath(this.#storePath)
        ? "store path is inside a hidden directory; refusing to touch it"
        : null;
  }

  /** Resolved store path this manager will use (opened lazily). */
  get storePath(): string {
    return this.#storePath;
  }

  /**
   * Slice 4: looks up persisted multi-language facts for one blob under the
   * same content-addressed store semantics as JS/TS facts (content hash +
   * parser/version/kind, kind carrying grammar + tier). A hit is validated
   * (language/tier/status/evidence-tier/byte length) and restored onto the
   * caller's current path, so facts reuse across sessions and worktrees.
   * Corrupt or tier-mismatched payloads report `invalid` — never a stale
   * or upgraded fact — and callers reparse instead.
   */
  getStoredMultilangFacts(input: {
    readonly contentHash: string;
    readonly grammar: string;
    readonly path: string;
    readonly byteLength: number;
  }): StoredMultilangFactLookup {
    if (this.#closed) return { status: "unavailable", reason: "closed" };
    const store = this.#ensureStore();
    if (store === null) return { status: "unavailable", reason: this.#storeError ?? "store-unavailable" };
    try {
      const got = store.getFact({
        contentHash: input.contentHash,
        parser: CIE_MULTILANG_FACTS_PARSER,
        parserVersion: CIE_MULTILANG_FACTS_PARSER_VERSION,
        kind: multilangFactsKind(input.grammar),
      });
      if (got.status === "not-found") return { status: "not-found" };
      if (got.status === "invalid") return { status: "invalid", reason: got.reason };
      const restored = restoreMultilangSyntaxFacts(got.fact.payload, input.grammar, input.path, input.byteLength);
      if (restored === null) return { status: "invalid", reason: "unusable-payload" };
      return { status: "found", facts: restored };
    } catch (error) {
      return { status: "invalid", reason: `lookup-failed:${error instanceof Error ? error.message : String(error)}` };
    }
  }

  /**
   * Slice 4: persists freshly extracted multi-language facts for one blob.
   * Only content-determined outcomes are stored (see
   * `isPersistableMultilangFacts`): parser failures persist AS parser
   * failures, never as ok; grammar-unavailable and textual-candidate
   * fallbacks are refused here so they are re-derived per build. Bounded
   * payload limits surface as `invalid` (e.g. `payload-too-large`) — the
   * caller keeps using its in-memory facts and names the gap.
   */
  storeMultilangFacts(input: {
    readonly contentHash: string;
    readonly grammar: string;
    readonly facts: MultilangSyntaxFileFacts;
  }): StoredMultilangFactStoreResult {
    if (this.#closed) return { status: "unavailable", reason: "closed" };
    const store = this.#ensureStore();
    if (store === null) return { status: "unavailable", reason: this.#storeError ?? "store-unavailable" };
    if (input.facts.grammar !== input.grammar) return { status: "invalid", reason: "grammar-mismatch" };
    if (!isPersistableMultilangFacts(input.facts)) return { status: "invalid", reason: "not-persistable" };
    try {
      const put = store.putFact({
        contentHash: input.contentHash,
        parser: CIE_MULTILANG_FACTS_PARSER,
        parserVersion: CIE_MULTILANG_FACTS_PARSER_VERSION,
        kind: multilangFactsKind(input.grammar),
        payload: input.facts,
      });
      return put.status === "stored" ? { status: "stored" } : { status: "invalid", reason: put.reason };
    } catch (error) {
      return { status: "unavailable", reason: `store-failed:${error instanceof Error ? error.message : String(error)}` };
    }
  }

  /**
   * ADR-0018 T3: looks up persisted comment/documentation facts for one
   * blob under the existing content-addressed store (content hash +
   * `cie-comments` parser/version + kind carrying language and tier
   * class). A hit is validated against the requested language, byte
   * length, UTF-16 length and declarations key (associations depend on
   * the supplied declaration ranges) and restored onto the caller's
   * current path, so facts reuse across sessions and worktrees without
   * re-extraction. Corrupt, wrong-language/tier or otherwise unusable
   * payloads report `invalid` — never a fabricated fact — and callers
   * re-extract instead.
   */
  getStoredCommentFacts(input: {
    readonly contentHash: string;
    readonly language: string;
    readonly path: string;
    readonly byteLength: number;
    readonly utf16Length?: number;
    readonly declarationsKey?: string;
    readonly declarations?: readonly CommentDeclarationInput[];
  }): StoredCommentFactLookup {
    if (this.#closed) return { status: "unavailable", reason: "closed" };
    const store = this.#ensureStore();
    if (store === null) return { status: "unavailable", reason: this.#storeError ?? "store-unavailable" };
    const declarationsKey = input.declarationsKey ?? (input.declarations !== undefined ? commentDeclarationsKey(input.declarations) : undefined);
    try {
      const got = store.getFact({
        contentHash: input.contentHash,
        parser: CIE_COMMENT_FACTS_PARSER,
        parserVersion: CIE_COMMENT_FACTS_PARSER_VERSION,
        kind: commentFactsKind(input.language),
      });
      if (got.status === "not-found") return { status: "not-found" };
      if (got.status === "invalid") return { status: "invalid", reason: got.reason };
      const restored = restoreCommentFacts(got.fact.payload, {
        language: input.language,
        path: input.path,
        byteLength: input.byteLength,
        ...(input.utf16Length !== undefined ? { utf16Length: input.utf16Length } : {}),
        ...(declarationsKey !== undefined ? { declarationsKey } : {}),
      });
      if (restored === null) return { status: "invalid", reason: "unusable-payload" };
      return { status: "found", facts: restored, result: restored };
    } catch (error) {
      return { status: "invalid", reason: `lookup-failed:${error instanceof Error ? error.message : String(error)}` };
    }
  }

  /**
   * ADR-0018 T3: persists freshly extracted comment facts for one blob.
   * The full extraction result (facts with associations, limits,
   * truncation) is stored honestly — parser failures and truncated
   * results persist AS failures, never as clean facts — after the same
   * validation a later restore applies. Bounded payload limits surface
   * as `invalid` (e.g. `payload-too-large`); the caller keeps using its
   * in-memory facts and names the gap.
   */
  storeCommentFacts(input: {
    readonly contentHash: string;
    readonly language: string;
    readonly path?: string;
    readonly byteLength: number;
    readonly utf16Length?: number;
    readonly declarationsKey?: string;
    readonly declarations?: readonly CommentDeclarationInput[];
    readonly result?: ExtractCommentFactsResult;
    readonly facts?: ExtractCommentFactsResult | readonly CommentFact[];
  }): StoredCommentFactStoreResult {
    if (this.#closed) return { status: "unavailable", reason: "closed" };
    const store = this.#ensureStore();
    if (store === null) return { status: "unavailable", reason: this.#storeError ?? "store-unavailable" };
    let rawResult: ExtractCommentFactsResult | undefined = input.result;
    if (rawResult === undefined && input.facts !== undefined) {
      rawResult = Array.isArray(input.facts)
        ? { facts: input.facts as readonly CommentFact[], limits: [], truncated: (input.facts as readonly CommentFact[]).some((f) => f.truncated) }
        : (input.facts as ExtractCommentFactsResult);
    }
    if (rawResult === undefined) return { status: "invalid", reason: "not-persistable" };
    const declarationsKey = input.declarationsKey ?? (input.declarations !== undefined ? commentDeclarationsKey(input.declarations) : "");
    const utf16Length = input.utf16Length ?? Math.max(0, ...rawResult.facts.map((f) => f.range.endUtf16), ...rawResult.facts.flatMap((f) => f.associatedRange !== null ? [f.associatedRange.endUtf16] : []));
    const payload = buildStoredCommentFactsPayload({
      language: input.language,
      byteLength: input.byteLength,
      utf16Length,
      declarationsKey,
      result: rawResult,
    });
    if (validateCommentFactsPayload(payload, { language: input.language, byteLength: input.byteLength, utf16Length, declarationsKey }) === null) {
      return { status: "invalid", reason: "not-persistable" };
    }
    try {
      const put = store.putFact({
        contentHash: input.contentHash,
        parser: CIE_COMMENT_FACTS_PARSER,
        parserVersion: CIE_COMMENT_FACTS_PARSER_VERSION,
        kind: commentFactsKind(input.language),
        payload,
      });
      return put.status === "stored" ? { status: "stored" } : { status: "invalid", reason: put.reason };
    } catch (error) {
      return { status: "unavailable", reason: `store-failed:${error instanceof Error ? error.message : String(error)}` };
    }
  }

  status(workspace?: CieWorkspaceHandle | string): CieIndexStatus {
    let states = [...this.#states.values()];
    if (workspace !== undefined) {
      const state = this.#resolve(workspace);
      states = state !== null ? [state] : [];
    }
    return {
      started: this.#started,
      closed: this.#closed,
      storePath: this.#storePath,
      storeOpened: this.#store !== null,
      storeError: this.#storeError,
      workspaces: states.map((s) => ({
        workspaceKey: s.handle.workspaceKey,
        root: s.snapshot?.root ?? s.handle.root,
        freshness: s.freshness,
        staleReasons: [...s.staleReasons],
        manifestRevision: s.manifestRevision,
        storeManifestRevision: (() => {
          if (this.#store === null) return null;
          try {
            const manifest = this.#store.readManifestRevision(s.handle.workspaceKey);
            return manifest.status === "found" ? manifest.revision : null;
          } catch {
            return null;
          }
        })(),
        files: s.snapshot?.stats.files ?? 0,
        pending: s.dirtyPaths.size > 0 || s.debounceTimer !== null || s.pendingRerun,
        refreshing: s.inFlight !== null,
        watching: s.watcher !== null,
        lastRefreshedAt: s.lastRefreshedAt,
        limits: dedupe([...s.limits, ...(s.watcherError !== null ? [`cie-watcher-error:${s.watcherError}`] : [])]),
        unresolved: [...s.unresolved],
      })),
    };
  }

  /** Lazily opens the store and starts the poll backstop. Idempotent. */
  async start(): Promise<{ readonly status: "ready" } | { readonly status: "unavailable"; readonly reason: string; readonly detail?: string }> {
    if (this.#closed) return { status: "unavailable", reason: "closed" };
    const store = this.#ensureStore();
    if (store === null) {
      return { status: "unavailable", reason: "store-unavailable", detail: this.#storeError ?? undefined };
    }
    this.#started = true;
    this.#startPolling();
    if (this.#options.watch === true) {
      for (const state of this.#states.values()) this.#ensureWatching(state);
    }
    return { status: "ready" };
  }

  /**
   * Registers a workspace root/worktree. Registration alone is lazy: it
   * opens no store and loads no snapshot; the first refresh does.
   */
  async openWorkspace(input: CieOpenWorkspaceInput): Promise<CieOpenOutcome> {
    if (this.#closed) return { status: "unavailable", reason: "closed" };
    if (typeof input?.root !== "string" || input.root.trim().length === 0) {
      return { status: "invalid", reason: "invalid-root" };
    }
    const key = await deriveCieWorkspaceKey(input);
    const existing = this.#states.get(key);
    if (existing !== undefined) return { status: "ready", workspace: existing.handle };

    const rootResolved = await realpathOrResolved(input.root);
    const handle: CieWorkspaceHandle = { workspaceKey: key, root: rootResolved };
    const state: WorkspaceState = {
      handle,
      rootInput: input.root,
      snapshotOptions: {
        ...(input.include !== undefined ? { include: input.include } : {}),
        ...(input.exclude !== undefined ? { exclude: input.exclude } : {}),
        ...(input.excludeDirs !== undefined ? { excludeDirs: input.excludeDirs } : {}),
        ...(input.includeHidden !== undefined ? { includeHidden: input.includeHidden } : {}),
        ...(input.maxFiles !== undefined ? { maxFiles: input.maxFiles } : {}),
        ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
        ...(input.maxFileBytes !== undefined ? { maxFileBytes: input.maxFileBytes } : {}),
      },
      ...(input.workspace !== undefined ? { workspace: input.workspace } : {}),
      ...(input.authorizedScope !== undefined ? { authorizedScope: input.authorizedScope } : {}),
      snapshot: null,
      queryWorkspace: null,
      manifestRevision: null,
      freshness: "unknown",
      staleReasons: [],
      limits: [],
      unresolved: [],
      lastRefreshedAt: null,
      inFlight: null,
      pendingRerun: false,
      debounceTimer: null,
      watcher: null,
      watcherError: null,
      dirtyPaths: new Map(),
      changeGeneration: 0,
    };
    this.#states.set(key, state);
    this.#byRoot.set(resolve(input.root), key);
    this.#byRoot.set(rootResolved, key);
    if (this.#options.watch === true && this.#started) this.#ensureWatching(state);
    return { status: "ready", workspace: handle };
  }

  /** Starts `fs.watch` for one workspace explicitly (even without the `watch` option). */
  watch(workspace: CieWorkspaceHandle | string): boolean {
    if (this.#closed) return false;
    const state = this.#resolve(workspace);
    if (state === null) return false;
    this.#ensureWatching(state);
    return state.watcher !== null;
  }

  /**
   * Editor/tool hook: records a changed workspace-relative path and schedules
   * a debounced refresh. Returns false for unknown workspaces, invalid paths
   * (absolute/`..`/backslash/controls) or a closed manager — never throws.
   */
  notePathChanged(workspace: CieWorkspaceHandle | string, relativePath?: string): boolean {
    if (this.#closed) return false;
    const state = this.#resolve(workspace);
    if (state === null) return false;
    if (relativePath !== undefined && relativePath.length > 0) {
      if (!validateWorkspaceRelativePath(relativePath)) return false;
      state.changeGeneration += 1;
      state.dirtyPaths.set(relativePath, state.changeGeneration);
    } else {
      state.changeGeneration += 1;
      state.dirtyPaths.set("*", state.changeGeneration);
    }
    this.#scheduleDebounced(state);
    return true;
  }

  noteFileChanged(workspace: CieWorkspaceHandle | string, relativePath?: string): boolean {
    return this.notePathChanged(workspace, relativePath);
  }

  /** Resolves when no refresh is in flight and no debounce is pending for the target. */
  async whenIdle(workspace?: CieWorkspaceHandle | string): Promise<void> {
    for (;;) {
      const states = workspace !== undefined
        ? [this.#resolve(workspace)].filter((s): s is WorkspaceState => s !== null)
        : [...this.#states.values()];
      const busy = states.find((s) => s.inFlight !== null || s.debounceTimer !== null);
      if (busy === undefined) return;
      if (busy.inFlight !== null) {
        await busy.inFlight.catch(() => undefined);
      } else {
        await new Promise((r) => setTimeout(r, 5));
      }
      if (this.#closed) return;
    }
  }

  /** Refreshes if never loaded; otherwise verifies freshness (see `getWorkspaceSnapshot`). */
  async ensureWorkspace(
    workspace: CieWorkspaceHandle | string,
    options: CieRefreshRequestOptions = {},
  ): Promise<CieGetSnapshotOutcome> {
    const state = this.#resolve(workspace);
    if (state === null) return { status: "not-found", detail: `unknown CIE workspace: ${String(workspace)}` };
    if (state.snapshot === null) {
      const refreshed = await this.refreshWorkspace(state.handle, options);
      return this.#refreshToGet(refreshed);
    }
    return this.getWorkspaceSnapshot(state.handle, options);
  }

  async refreshWorkspace(
    workspace: CieWorkspaceHandle | string,
    options: CieRefreshRequestOptions = {},
  ): Promise<CieRefreshOutcome> {
    const state = this.#resolve(workspace);
    if (state === null) return { status: "not-found", detail: `unknown CIE workspace: ${String(workspace)}` };
    if (this.#closed) return { status: "unavailable", reason: "closed", snapshot: state.snapshot };
    if (state.debounceTimer !== null) {
      // A refresh that starts/runs now supersedes any pending debounced
      // refresh for this workspace: clear it so the same change is not
      // scanned twice (once here, once when the timer fires).
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }
    if (state.inFlight !== null) {
      state.pendingRerun = true;
      return state.inFlight;
    }
    const run = this.#refreshLoop(state, options);
    state.inFlight = run;
    try {
      return await run;
    } catch (error) {
      return {
        status: "unavailable",
        reason: "refresh-failed",
        detail: error instanceof Error ? error.message : String(error),
        snapshot: state.snapshot,
      };
    } finally {
      if (state.inFlight === run) state.inFlight = null;
    }
  }

  /**
   * Returns the held snapshot only when it is provably current: the store
   * manifest revision still matches the one this manager committed/loaded
   * and every entry still hashes to the same bytes on disk. A never-loaded
   * workspace is refreshed first (lazy load, facts reused from the store).
   */
  async getWorkspaceSnapshot(
    workspace: CieWorkspaceHandle | string,
    options: CieRefreshRequestOptions = {},
  ): Promise<CieGetSnapshotOutcome> {
    const state = this.#resolve(workspace);
    if (state === null) return { status: "not-found", detail: `unknown CIE workspace: ${String(workspace)}` };
    if (this.#closed) return { status: "unavailable", reason: "closed" };
    if (options.signal?.aborted === true) return { status: "cancelled" };
    if (options.deadlineMs !== undefined && options.deadlineMs <= 0) return { status: "timeout", deadlineMs: options.deadlineMs };

    if (state.snapshot === null) {
      const refreshed = await this.refreshWorkspace(state.handle, options);
      return this.#refreshToGet(refreshed);
    }
    const snapshot = state.snapshot;

    const store = this.#ensureStore();
    if (store === null) {
      return { status: "unavailable", reason: "store-unavailable", detail: this.#storeError ?? undefined };
    }
    const staleReasons: string[] = [];
    const manifest = store.readManifestRevision(state.handle.workspaceKey);
    if (manifest.status === "found") {
      if (state.manifestRevision !== null && manifest.revision !== state.manifestRevision) {
        staleReasons.push(`manifest-revision-changed: held ${state.manifestRevision}, store ${manifest.revision}`);
      }
    } else if (manifest.status === "not-found" && state.manifestRevision !== null) {
      staleReasons.push("manifest-missing-in-store");
    }
    if (staleReasons.length === 0) {
      const startedAt = Date.now();
      for (const entry of snapshot.entries) {
        if (options.signal?.aborted || this.#abort.signal.aborted) return { status: "cancelled" };
        if (options.deadlineMs !== undefined && Date.now() - startedAt >= options.deadlineMs) {
          return { status: "timeout", deadlineMs: options.deadlineMs };
        }
        const check = await verifyFreshness({
          root: snapshot.root,
          relativePath: entry.path,
          expectedHash: entry.contentHash,
        });
        switch (check.status) {
          case "fresh":
            break;
          case "changed":
            staleReasons.push(`content-changed:${entry.path}`);
            break;
          case "missing":
            staleReasons.push(`path-missing:${entry.path}`);
            break;
          case "denied":
            staleReasons.push(`denied:${entry.path}:${check.reason}`);
            break;
          case "too-large":
            staleReasons.push(`too-large:${entry.path}`);
            break;
          case "unavailable":
            staleReasons.push(`unavailable:${entry.path}:${check.reason}`);
            break;
        }
      }
    }

    if (staleReasons.length > 0) {
      state.freshness = "stale";
      state.staleReasons = staleReasons;
      return {
        status: "stale",
        workspaceKey: state.handle.workspaceKey,
        root: snapshot.root,
        snapshot,
        queryWorkspace: state.queryWorkspace,
        manifestRevision: state.manifestRevision,
        staleReasons,
        limits: state.limits,
        unresolved: state.unresolved,
        freshness: "stale",
      };
    }
    state.freshness = "fresh";
    state.staleReasons = [];
    return {
      status: "fresh",
      workspaceKey: state.handle.workspaceKey,
      root: snapshot.root,
      snapshot,
      queryWorkspace: state.queryWorkspace,
      manifestRevision: state.manifestRevision,
      limits: state.limits,
      unresolved: state.unresolved,
      freshness: "fresh",
    };
  }

  /**
   * Cheap held-snapshot reuse: returns the manager's current snapshot only
   * when it exists, is labelled fresh, nothing is pending/refreshing, and
   * its manifest revision still matches the store's current revision. No
   * scan and no per-file disk verification (that is `getWorkspaceSnapshot`);
   * null in every other case so callers fall back to `refreshWorkspace`.
   */
  heldWorkspaceSnapshot(workspace: CieWorkspaceHandle | string): CieHeldWorkspaceSnapshot | null {
    if (this.#closed) return null;
    const state = this.#resolve(workspace);
    if (state === null) return null;
    if (state.snapshot === null || state.queryWorkspace === null || state.manifestRevision === null) return null;
    if (state.watcherError !== null) return null;
    if (state.freshness !== "fresh") return null;
    if (state.inFlight !== null || state.pendingRerun || state.debounceTimer !== null || state.dirtyPaths.size > 0) return null;
    if (this.#store === null) return null;
    try {
      const manifest = this.#store.readManifestRevision(state.handle.workspaceKey);
      if (manifest.status !== "found" || manifest.revision !== state.manifestRevision) return null;
    } catch {
      return null;
    }
    return {
      workspaceKey: state.handle.workspaceKey,
      root: state.snapshot.root,
      snapshot: state.snapshot,
      queryWorkspace: state.queryWorkspace,
      manifestRevision: state.manifestRevision,
      limits: [...state.limits],
      unresolved: [...state.unresolved],
      freshness: "fresh",
    };
  }

  /** Idempotent shutdown: own timers/watchers cancelled, own store closed. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#abort.abort();
    if (this.#pollTimer !== null) {
      clearInterval(this.#pollTimer);
      this.#pollTimer = null;
    }
    const inFlights: Promise<CieRefreshOutcome>[] = [];
    for (const state of this.#states.values()) {
      if (state.debounceTimer !== null) {
        clearTimeout(state.debounceTimer);
        state.debounceTimer = null;
      }
      if (state.watcher !== null) {
        try { state.watcher.close(); } catch { /* already closed */ }
        state.watcher = null;
      }
      if (state.inFlight !== null) inFlights.push(state.inFlight);
    }
    await Promise.allSettled(inFlights);
    for (const waiter of this.#refreshWaiters.splice(0)) waiter();
    if (this.#store !== null) {
      try { this.#store.close(); } catch { /* idempotent at the store too */ }
      this.#store = null;
    }
    this.#started = false;
  }

  stop(): Promise<void> {
    return this.close();
  }

  // -------------------------------------------------------------------------

  #resolve(target: CieWorkspaceHandle | string): WorkspaceState | null {
    if (typeof target === "object" && target !== null && typeof target.workspaceKey === "string") {
      const byKey = this.#states.get(target.workspaceKey);
      if (byKey !== undefined) return byKey;
    }
    const asString = typeof target === "string" ? target : target.workspaceKey;
    const direct = this.#states.get(asString);
    if (direct !== undefined) return direct;
    const byRoot = this.#byRoot.get(resolve(asString));
    return byRoot !== undefined ? (this.#states.get(byRoot) ?? null) : null;
  }

  #ensureStore(): ManifestStore | null {
    if (this.#store !== null) return this.#store;
    if (this.#storePathInvalid !== null) {
      this.#storeError = this.#storePathInvalid;
      return null;
    }
    // Keep the lazy-open promise-free: store failure is a typed outcome,
    // and a later call may retry after the cause is fixed.
    const opened = openManifestStore({
      path: this.#storePath,
      ...(this.#options.busyTimeoutMs !== undefined ? { busyTimeoutMs: this.#options.busyTimeoutMs } : {}),
      ...(this.#options.maxPayloadBytes !== undefined ? { maxPayloadBytes: this.#options.maxPayloadBytes } : {}),
    });
    if (opened.status !== "opened") {
      this.#storeError = opened.detail !== undefined ? `${opened.reason}: ${opened.detail}` : opened.reason;
      return null;
    }
    this.#store = opened.store;
    this.#storeError = null;
    return opened.store;
  }

  #startPolling(): void {
    const interval = this.#options.pollIntervalMs;
    if (interval === undefined || interval <= 0 || this.#pollTimer !== null || this.#closed) return;
    this.#pollTimer = setInterval(() => {
      if (this.#closed) return;
      for (const state of this.#states.values()) {
        void this.refreshWorkspace(state.handle).catch(() => undefined);
      }
    }, interval);
    this.#pollTimer.unref?.();
  }

  #scheduleDebounced(state: WorkspaceState): void {
    if (this.#closed) return;
    if (state.debounceTimer !== null) clearTimeout(state.debounceTimer);
    const debounceMs = this.#options.debounceMs ?? 50;
    state.debounceTimer = setTimeout(() => {
      state.debounceTimer = null;
      if (this.#closed) return;
      void this.refreshWorkspace(state.handle).catch(() => undefined);
    }, Math.max(0, debounceMs));
    state.debounceTimer.unref?.();
  }

  #ensureWatching(state: WorkspaceState): void {
    if (this.#closed || state.watcher !== null) return;
    const root = state.snapshot?.root ?? state.handle.root;
    // The manager's own store (and SQLite sidecars) must never trigger a
    // refresh, even when the store path lives inside the watched root:
    // compare the resolved store path relative to the watched root.
    const ownStorePaths = new Set<string>();
    if (this.#storePath !== ":memory:") {
      for (const suffix of ["", "-wal", "-shm", "-journal"]) {
        const candidate = resolve(`${this.#storePath}${suffix}`);
        ownStorePaths.add(candidate);
        try { ownStorePaths.add(realpathSync(candidate)); } catch { /* sidecar may not exist yet */ }
        const relToRoot = relative(resolve(root), candidate);
        if (relToRoot !== "" && relToRoot !== ".." && !relToRoot.startsWith(`..${sep}`) && !isAbsolute(relToRoot)) {
          ownStorePaths.add(candidate);
        }
      }
    }
    const onEvent = (_event: string, filename: string | Buffer | null): void => {
      if (this.#closed) return;
      if (filename !== null && filename.length > 0) {
        const rawName = String(filename);
        const absolute = isAbsolute(rawName) ? resolve(rawName) : resolve(root, rawName);
        if (ownStorePaths.has(absolute)) return;
        try { if (ownStorePaths.has(realpathSync(absolute))) return; } catch { /* gone or unresolvable: fall through */ }
        // Also match by store-relative form when the root spelling differs.
        const rel = String(filename).split(sep).join("/");
        const segments = rel.split("/");
        // F08: only `.git` internals are noise the snapshot always excludes.
        // Other dot-prefixed segments (e.g. `.hidden-dir/`, `.config/`) are
        // relevant paths on `includeHidden` workspaces and must reach the
        // refresh, which applies snapshot policy itself.
        if (segments.includes(".git")) return;
        this.notePathChanged(state.handle, rel);
      } else {
        this.notePathChanged(state.handle);
      }
    };
    let watcher: FSWatcher;
    let recursiveUnavailable = false;
    try {
      watcher = watch(root, { recursive: true }, onEvent);
    } catch {
      try {
        watcher = watch(root, onEvent);
        recursiveUnavailable = true;
      } catch (error) {
        state.watcherError = error instanceof Error ? error.message : String(error);
        return;
      }
    }
    watcher.on("error", (error: Error) => {
      state.watcherError = error.message;
      try { watcher.close(); } catch { /* ignore */ }
      if (state.watcher === watcher) state.watcher = null;
    });
    state.watcher = watcher;
    // F08: a non-recursive fallback can miss subdirectory changes, so it is
    // never silently "watching": the degraded marker makes status report
    // `cie-watcher-error:…`, the provider gate rescans per query, and
    // `heldWorkspaceSnapshot` refuses reuse — bounded on-demand
    // reconciliation instead of a periodic full scan.
    state.watcherError = recursiveUnavailable ? "recursive-watch-unavailable" : null;
  }

  #refreshToGet(outcome: CieRefreshOutcome): CieGetSnapshotOutcome {
    switch (outcome.status) {
      case "refreshed":
        return {
          status: "fresh",
          workspaceKey: outcome.workspaceKey,
          root: outcome.root,
          snapshot: outcome.snapshot,
          queryWorkspace: outcome.queryWorkspace,
          manifestRevision: outcome.manifestRevision,
          limits: outcome.limits,
          unresolved: outcome.unresolved,
          freshness: "fresh",
        };
      case "denied":
        return { status: "denied", reason: outcome.reason, detail: outcome.detail };
      case "invalid-root":
        return { status: "invalid-root", detail: outcome.detail };
      case "cancelled":
        return { status: "cancelled" };
      case "timeout":
        return { status: "timeout", deadlineMs: outcome.deadlineMs };
      case "not-found":
        return { status: "not-found", detail: outcome.detail };
      case "unavailable":
        return { status: "unavailable", reason: outcome.reason, ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}) };
    }
  }

  async #acquireRefreshSlot(): Promise<boolean> {
    const max = Math.max(1, Math.floor(this.#options.maxConcurrentRefreshes ?? 1));
    while (!this.#closed && this.#activeRefreshes >= max) {
      await new Promise<void>((resume) => this.#refreshWaiters.push(resume));
    }
    if (this.#closed) return false;
    this.#activeRefreshes += 1;
    return true;
  }

  #releaseRefreshSlot(): void {
    this.#activeRefreshes = Math.max(0, this.#activeRefreshes - 1);
    const next = this.#refreshWaiters.shift();
    next?.();
  }

  async #refreshLoop(state: WorkspaceState, options: CieRefreshRequestOptions): Promise<CieRefreshOutcome> {
    let result = await this.#refreshOnce(state, options);
    while (state.pendingRerun && !this.#closed) {
      state.pendingRerun = false;
      // The rerun itself re-reads disk, superseding any debounced refresh
      // scheduled for the same during-scan change (mirrors the explicit
      // `refreshWorkspace` entry rule); changes noted during the rerun
      // schedule a fresh timer of their own.
      if (state.debounceTimer !== null) {
        clearTimeout(state.debounceTimer);
        state.debounceTimer = null;
      }
      // A rerun requested during the first pass re-reads disk; facts parsed by
      // the first pass are reused, so this costs a snapshot load, not a re-parse.
      result = await this.#refreshOnce(state, options);
    }
    state.pendingRerun = false;
    return result;
  }

  async #resolveBackend(): Promise<SyntaxAstBackend | null> {
    this.#backendPromise ??= (async () => {
      if (this.#options.backend !== undefined) return this.#options.backend;
      try {
        return await (this.#options.loadBackend ?? loadDefaultSyntaxBackend)();
      } catch {
        return null;
      }
    })();
    return this.#backendPromise;
  }

  async #refreshOnce(state: WorkspaceState, options: CieRefreshRequestOptions): Promise<CieRefreshOutcome> {
    const store = this.#ensureStore();
    if (store === null) {
      return { status: "unavailable", reason: "store-unavailable", detail: this.#storeError ?? undefined, snapshot: state.snapshot };
    }
    this.#started = true;
    this.#startPolling();

    if (!(await this.#acquireRefreshSlot())) {
      return { status: "unavailable", reason: "closed", snapshot: state.snapshot };
    }
    try {
      return await this.#refreshLocked(state, store, options);
    } finally {
      this.#releaseRefreshSlot();
    }
  }

  async #refreshLocked(
    state: WorkspaceState,
    store: ManifestStore,
    options: CieRefreshRequestOptions,
  ): Promise<CieRefreshOutcome> {
    const parser = this.#options.parser ?? CIE_FACTS_PARSER;
    const parserVersion = this.#options.parserVersion ?? CIE_FACTS_PARSER_VERSION;
    const startedAt = Date.now();
    const timedOut = (): boolean =>
      options.deadlineMs !== undefined && (options.deadlineMs <= 0 || Date.now() - startedAt >= options.deadlineMs);
    const aborted = (): boolean =>
      options.signal?.aborted === true || this.#abort.signal.aborted || this.#closed;
    const previousSnapshot = state.snapshot;
    // F08: generation at scan start. Changes noted after this point carry a
    // higher generation and survive publish-pruning below, forcing a rerun.
    const generationAtScanStart = state.changeGeneration;

    if (aborted()) return { status: "cancelled", snapshot: previousSnapshot };
    if (timedOut()) return { status: "timeout", deadlineMs: options.deadlineMs as number, snapshot: previousSnapshot };

    // Combine caller + managerclosed signals for the snapshot loader.
    const linked = new AbortController();
    const onAbort = (): void => linked.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    this.#abort.signal.addEventListener("abort", onAbort, { once: true });

    let loadOptions: LoadWorkspaceSnapshotOptions;
    try {
      loadOptions = {
        root: state.rootInput,
        ...state.snapshotOptions,
        ...(state.workspace !== undefined ? { workspace: state.workspace } : {}),
        ...(state.authorizedScope !== undefined ? { authorizedScope: state.authorizedScope } : {}),
        signal: linked.signal,
        ...(options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {}),
      };
      const loaded = await loadWorkspaceSnapshot(loadOptions);
      if (loaded.status !== "loaded") {
        if (previousSnapshot !== null) {
          state.freshness = "stale";
          state.staleReasons = [`refresh-${loaded.status}`];
        }
        switch (loaded.status) {
          case "denied":
            return { status: "denied", reason: loaded.reason, detail: loaded.detail, snapshot: previousSnapshot };
          case "invalid-root":
            return { status: "invalid-root", detail: loaded.detail, snapshot: previousSnapshot };
          case "cancelled":
            return { status: "cancelled", snapshot: previousSnapshot };
          case "timeout":
            return { status: "timeout", deadlineMs: loaded.deadlineMs, snapshot: previousSnapshot };
        }
      }

      const snapshot = loaded.snapshot;
      this.#byRoot.set(snapshot.root, state.handle.workspaceKey);

      const before = store.readManifest(state.handle.workspaceKey);
      const beforeByPath = new Map<string, string>();
      // Base revision for optimistic-concurrency publish (F09d).
      const baseRevision = before.status === "found" ? before.manifest.revision : 0;
      if (before.status === "found") {
        for (const e of before.manifest.entries) beforeByPath.set(e.path, e.contentHash);
      }

      const factsByPath = new Map<string, SyntaxFileFacts>();
      const extraLimits: string[] = [];
      const extraUnresolved: string[] = [];
      let parsed = 0;
      let reused = 0;
      let backend: SyntaxAstBackend | null | undefined;
      const grammarAvailable = new Map<string, boolean>();
      // Batched fact persistence (T19/S50): accumulate persistable facts and
      // flush in bounded batches of CIE_FACT_BATCH_SIZE, mirroring the
      // already-batched replaceManifest. Flushes happen in their own
      // transactions, always before (never across) the manifest CAS publish;
      // a refused publish leaves unreferenced facts for GC grace, as before.
      const pendingFacts: { path: string; contentHash: string; kind: string; payload: SyntaxFileFacts }[] = [];
      const flushPendingFacts = (): void => {
        if (pendingFacts.length === 0) return;
        const batch = pendingFacts.splice(0, pendingFacts.length);
        const results = store.putFactsBatch(batch.map((f) => ({ contentHash: f.contentHash, parser, parserVersion, kind: f.kind, payload: f.payload })));
        batch.forEach((f, i) => {
          const put = results[i];
          if (put === undefined || put.status !== "stored") {
            extraLimits.push(`cie-fact-not-cached:${f.path}:${put?.status === "invalid" ? put.reason : "unknown"}`);
          }
        });
      };

      for (const entry of snapshot.entries) {
        if (aborted()) { flushPendingFacts(); return { status: "cancelled", snapshot: previousSnapshot }; }
        if (timedOut()) { flushPendingFacts(); return { status: "timeout", deadlineMs: options.deadlineMs as number, snapshot: previousSnapshot }; }

        // Resolve the grammar BEFORE any fact lookup (F05): facts are keyed
        // by grammar, so identical bytes renamed across grammars never reuse
        // another grammar's facts.
        const grammar = syntaxGrammarForPath(entry.path);
        const basename = entry.path.slice(entry.path.lastIndexOf("/") + 1);
        const maxSourceBytes = state.snapshotOptions.maxFileBytes ?? SYNTAX_MAX_SOURCE_BYTES;
        const factsKind = syntaxFactsKind(grammar, entry.path, maxSourceBytes);
        const existing = store.getFact({ contentHash: entry.contentHash, parser, parserVersion, kind: factsKind });
        if (existing.status === "found") {
          const restored = asSyntaxFacts(existing.fact.payload, entry.path);
          if (restored !== null && restored.grammar === grammar && (restored.parseStatus === "unsupported-extension" || restored.source.byteLength === entry.byteLength) && isPersistableSyntaxFacts(restored)) {
            factsByPath.set(entry.path, restored);
            reused += 1;
            continue;
          }
          extraLimits.push(`cie-fact-unusable:${entry.path}`);
        }
        let facts: SyntaxFileFacts;
        if (grammar === null || CONFIG_BASENAMES.has(basename)) {
          facts = emptyFacts(entry.path, "unsupported-extension", `unsupported-extension: no syntax grammar for path "${entry.path}"; handled by caller`);
        } else {
          backend ??= await this.#resolveBackend();
          if (backend === null) {
            facts = emptyFacts(entry.path, "grammar-unavailable", "grammar-unavailable: optional @ast-grep/napi backend could not be loaded");
          } else {
            let available = grammarAvailable.get(grammar);
            if (available === undefined) {
              available = backend.ensureLanguage !== undefined
                ? await backend.ensureLanguage(grammar).catch(() => false)
                : true;
              grammarAvailable.set(grammar, available);
            }
            if (!available) {
              facts = emptyFacts(entry.path, "grammar-unavailable", `grammar-unavailable: grammar "${grammar}" is not available in the supplied backend`);
            } else {
              parsed += 1;
              facts = extractSyntaxFactsFromSource(entry.content, {
                path: entry.path,
                backend,
                grammar,
                ...(state.snapshotOptions.maxFileBytes !== undefined ? { maxSourceBytes: state.snapshotOptions.maxFileBytes } : {}),
              });
            }
          }
        }
        factsByPath.set(entry.path, facts);
        if (grammar !== null && facts.parseStatus !== "ok") {
          extraUnresolved.push(`${entry.path}: ${facts.parseStatus}`);
        }
        if (isPersistableSyntaxFacts(facts)) {
          pendingFacts.push({ path: entry.path, contentHash: entry.contentHash, kind: factsKind, payload: facts });
          if (pendingFacts.length >= CIE_FACT_BATCH_SIZE) flushPendingFacts();
        }
      }

      flushPendingFacts();
      if (aborted()) return { status: "cancelled", snapshot: previousSnapshot };
      if (timedOut()) return { status: "timeout", deadlineMs: options.deadlineMs as number, snapshot: previousSnapshot };

      const entries = snapshot.entries.map((e) => ({ path: e.path, contentHash: e.contentHash, sizeBytes: e.byteLength }));
      let replaced = store.replaceManifest(state.handle.workspaceKey, entries, { expectedRevision: baseRevision });
      if (replaced.status === "conflict") {
        // Another writer published while we scanned (F09d). If it published
        // exactly our entries, adopt its revision; otherwise refuse rather
        // than overwrite the newer manifest with this stale scan.
        const current = store.readManifest(state.handle.workspaceKey);
        const identical = current.status === "found"
          && current.manifest.entries.length === entries.length
          && entries.every((e) => {
            const prev = current.manifest.entries.find((x) => x.path === e.path);
            return prev !== undefined && prev.contentHash === e.contentHash && prev.sizeBytes === e.sizeBytes;
          });
        if (identical && current.status === "found") {
          replaced = { status: "stored", revision: current.manifest.revision };
        } else {
          if (previousSnapshot !== null) {
            state.freshness = "stale";
            state.staleReasons = ["manifest-revision-conflict"];
          }
          return { status: "unavailable", reason: "manifest-conflict", detail: `manifest revision changed during refresh (base ${baseRevision}, current ${replaced.revision}); refusing stale publish`, snapshot: previousSnapshot };
        }
      }
      if (replaced.status !== "stored") {
        return { status: "unavailable", reason: "manifest-replace-failed", detail: replaced.reason, snapshot: previousSnapshot };
      }

      let added = 0;
      let modified = 0;
      const newPaths = new Set<string>();
      for (const entry of entries) {
        newPaths.add(entry.path);
        const prev = beforeByPath.get(entry.path);
        if (prev === undefined) added += 1;
        else if (prev !== entry.contentHash) modified += 1;
      }
      let removed = 0;
      for (const path of beforeByPath.keys()) if (!newPaths.has(path)) removed += 1;

      const queryWorkspace = createQueryWorkspace({ snapshot: snapshot.files, syntaxFacts: factsByPath });
      const limits = dedupe([...snapshot.limits, ...extraLimits]);
      const unresolved = dedupe([...snapshot.unresolved, ...extraUnresolved]);

      state.snapshot = snapshot;
      state.queryWorkspace = queryWorkspace;
      state.manifestRevision = replaced.revision;
      state.freshness = "fresh";
      state.staleReasons = [];
      state.limits = [...limits];
      state.unresolved = [...unresolved];
      state.lastRefreshedAt = snapshot.loadedAt;
      // F08: prune only changes noted at/before this scan started. A change
      // received during the scan (higher generation) may not be reflected in
      // the just-loaded snapshot, so it stays dirty and the refresh loop
      // reruns instead of the change being silently dropped by `clear()`.
      for (const [path, generation] of state.dirtyPaths) {
        if (generation <= generationAtScanStart) state.dirtyPaths.delete(path);
      }
      if (state.dirtyPaths.size > 0) state.pendingRerun = true;

      if (this.#options.watch === true) this.#ensureWatching(state);

      return {
        status: "refreshed",
        workspaceKey: state.handle.workspaceKey,
        root: snapshot.root,
        snapshot,
        queryWorkspace,
        manifestRevision: replaced.revision,
        stats: { added, modified, removed, parsed, reused, files: entries.length },
        limits,
        unresolved,
        freshness: "fresh",
      };
    } catch (error) {
      return {
        status: "unavailable",
        reason: "refresh-failed",
        detail: error instanceof Error ? error.message : String(error),
        snapshot: previousSnapshot,
      };
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
      this.#abort.signal.removeEventListener("abort", onAbort);
    }
  }
}

export function createCieIndexManager(options: CieIndexManagerOptions = {}): CieIndexManager {
  return new CieIndexManager(options);
}
