/**
 * CIE tree-sitter WASM runtime + AST fact extraction for the 18 languages that
 * have no `@ast-grep/lang-*` package (T22, S2/S8/S10): arkts, swift, kotlin,
 * dart, pascal, scala, luau, objc, r, solidity, nix, cfml, cfscript, cfquery,
 * cobol, vbnet, erlang, terraform. Parents installed `web-tree-sitter@0.25.3`
 * plus grammar WASMs (12 upstream grammars under `assets/grammars/`, 6 from
 * `tree-sitter-wasms` under `node_modules/tree-sitter-wasms/out/`); this module
 * lazy-loads each grammar ONCE per process, caches one reusable `Parser` per
 * grammar, parses synchronously, and walks the real AST. No lexical guessing:
 * every extraction table below was probed against these exact grammar builds
 * (node kinds/fields quoted in the per-language notes); unknown constructs are
 * simply not emitted.
 *
 * Performance/worktree contract (owner constraints, ADR-0014):
 * - `Parser.init()` and each `Language.load()` run at most once per grammar per
 *   process (failure outcomes are also cached per wasm path until reset).
 * - A bounded content-addressed parse cache (grammar + SHA-256 of source +
 *   extractor version) sits in FRONT of parsing, so repeated queries over the
 *   same bytes in the same worktree never reparse. The cache is scoped by an
 *   explicit `cacheScope` (callers pass the workspace root): different
 *   worktrees/branches never share entries and never see each other's facts —
 *   facts stay repository-relative plain data, keyed by content hash within
 *   their own root scope only. Each scope is capped (oldest-first eviction)
 *   and `wasmSyntaxStats()` reports parses/cache hits/size per scope so the
 *   benchmark harness can measure latency/RSS honestly. The extraction walks
 *   are pure functions of (grammar, source), so a future measured Rust hot
 *   core (ADR-0014) can replace this module behind the same raw-facts shape
 *   with the TS implementation as fallback.
 * - Trees are deleted after each walk; no parse root is retained (only plain
 *   offset facts). Grammar bytes are loaded from disk by path candidates
 *   resolved against an explicit root hint, then the repository root derived
 *   from this module's own location, then the process cwd — so any worktree
 *   layout that carries the installed assets works, and a missing grammar in
 *   some other worktree degrades honestly to the caller's lexical fallback.
 *
 * Ranges returned here are UTF-16 code-unit offsets (web-tree-sitter node
 * indexes are UTF-8 BYTE offsets and are converted) so the caller in
 * `syntax-multilang.ts` can build the shared `SyntaxRange` values unchanged.
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Bump when extraction tables change; part of every parse-cache key. */
export const WASM_EXTRACTOR_VERSION = "wasm-extractors-v2";

/** The 18 WASM grammars this module serves (grammar id = multilang grammar id). */
export const WASM_GRAMMARS: readonly string[] = Object.freeze([
  "arkts", "swift", "kotlin", "dart", "pascal", "scala", "luau", "objc", "r",
  "solidity", "nix", "cfml", "cfscript", "cfquery", "cobol", "vbnet",
  "erlang", "terraform",
]);

/** Wasm file name per grammar (all are `tree-sitter-<grammar>.wasm`). */
const WASM_FILE_BY_GRAMMAR: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(WASM_GRAMMARS.map((g) => [g, `tree-sitter-${g}.wasm`])),
);

/** Repository-relative candidate locations, in preference order. */
const WASM_PATH_PREFIXES: readonly string[] = Object.freeze([
  "assets/grammars/",
  "node_modules/tree-sitter-wasms/out/",
]);

export interface WasmEnsureOptions {
  /** Explicit wasm file path (absolute or cwd-relative); overrides candidate search. */
  readonly wasmPath?: string;
  /** Workspace/worktree root tried first for candidate wasm locations. */
  readonly rootHint?: string;
}

export interface WasmExtractOptions {
  /** Per-kind fact cap; exceeding it truncates that kind and records a limit reason. */
  readonly maxFactsPerKind?: number;
  /**
   * Cache scope key — callers pass the current worktree root so parse caches
   * never cross worktrees/branches. Defaults to the empty scope.
   */
  readonly cacheScope?: string;
}

export interface WasmRawBinding {
  readonly sourceName: string;
  readonly localName: string | null;
  readonly kind: "named" | "default" | "namespace";
  readonly isTypeOnly: boolean;
  readonly start: number;
  readonly end: number;
}

export interface WasmRawStatement {
  readonly kind: "import" | "export" | "include" | "require" | "use" | "package" | "source";
  readonly specifier: string | null;
  readonly bindings: readonly WasmRawBinding[];
  readonly declaredNames: readonly string[];
  readonly isNamespace: boolean;
  readonly isSideEffect: boolean;
  readonly partial: boolean;
  readonly targetKind: "module" | "package" | "file" | "namespace" | "unknown";
  readonly start: number;
  readonly end: number;
}

export interface WasmRawDeclaration {
  readonly name: string | null;
  readonly kind: string;
  readonly exported: boolean;
  readonly visibility: string | null;
  readonly enclosingName: string | null;
  readonly start: number;
  readonly end: number;
}

export interface WasmRawCall {
  readonly kind: "call" | "new" | "command" | "macro";
  readonly calleeText: string;
  readonly calleeBaseName: string | null;
  readonly calleePropertyName: string | null;
  readonly enclosingName: string | null;
  readonly start: number;
  readonly end: number;
}

export interface WasmRawError {
  readonly start: number;
  readonly end: number;
  readonly message: string;
}

export interface WasmExtractResult {
  readonly statements: readonly WasmRawStatement[];
  readonly declarations: readonly WasmRawDeclaration[];
  readonly calls: readonly WasmRawCall[];
  readonly errors: readonly WasmRawError[];
  readonly limitReasons: readonly string[];
  readonly truncated: boolean;
}

/** Minimal structural view of a web-tree-sitter Node (0.25.x). */
interface WasmNodeLike {
  readonly type: string;
  readonly text: string;
  /** UTF-8 byte offset (converted by the walker before use). */
  readonly startIndex: number;
  readonly endIndex: number;
  readonly isNamed: boolean;
  readonly isError: boolean;
  readonly isMissing: boolean;
  readonly hasError: boolean;
  readonly childCount: number;
  child(index: number): WasmNodeLike | null;
  childForFieldName(name: string): WasmNodeLike | null;
}

interface WasmParserLike {
  setLanguage(language: unknown): void;
  parse(source: string): { rootNode: WasmNodeLike; delete(): void } | null;
  delete?(): void;
}
// (method signatures above are intentionally not `readonly`)

interface LoadedGrammar {
  readonly parser: WasmParserLike;
  readonly wasmPath: string;
}

const DEFAULT_CACHE_CAP_PER_SCOPE = 256;
/** Hard bound on retained cache scopes (worktrees); oldest scope evicted first. */
export const MAX_WASM_CACHE_SCOPES = 16;
const MAX_ERRORS = 20;

const loadedGrammars = new Map<string, LoadedGrammar>();
const failedPaths = new Set<string>();
let initPromise: Promise<boolean> | undefined;
let parserModule: {
  Parser: new () => WasmParserLike;
  Language: { load(input: Uint8Array): Promise<unknown> };
} | null = null;

interface ScopeStats {
  parses: number;
  cacheHits: number;
  cacheMisses: number;
  parseMs: number;
  entries: number;
}

const scopeStatsMap = new Map<string, ScopeStats>();
const scopeCaches = new Map<string, Map<string, WasmExtractResult>>();
/** Cold-start evidence: Parser.init duration (null until first init) and per-grammar Language.load ms. */
let coldInitMs: number | null = null;
const grammarLoadMsByGrammar = new Map<string, number>();
let grammarLoadMsTotal = 0;

function evictOldestScope(keep?: string): void {
  for (const oldest of scopeStatsMap.keys()) {
    if (oldest === keep) continue;
    scopeStatsMap.delete(oldest);
    scopeCaches.delete(oldest);
    return;
  }
  for (const oldest of scopeCaches.keys()) {
    if (oldest === keep) continue;
    scopeCaches.delete(oldest);
    return;
  }
}

function statsFor(scope: string): ScopeStats {
  let s = scopeStatsMap.get(scope);
  if (s !== undefined) {
    // Refresh recency so eviction stays oldest-first over *unused* scopes.
    scopeStatsMap.delete(scope);
    scopeStatsMap.set(scope, s);
    return s;
  }
  while (scopeStatsMap.size >= MAX_WASM_CACHE_SCOPES) evictOldestScope(scope);
  s = { parses: 0, cacheHits: 0, cacheMisses: 0, parseMs: 0, entries: 0 };
  scopeStatsMap.set(scope, s);
  return s;
}

/** Measured runtime evidence for the benchmark harness (latency/cache/RSS inputs). Cold-start (`initMs`/`grammarLoadMs`) is reported separately from warm per-scope `parseMs` so first-init cost is never billed to a warm query. */
export function wasmSyntaxStats(): {
  readonly loadedGrammars: readonly string[];
  readonly loadedGrammarPaths: Readonly<Record<string, string>>;
  readonly scopes: Readonly<Record<string, {
    readonly parses: number;
    readonly cacheHits: number;
    readonly cacheMisses: number;
    readonly parseMs: number;
    readonly entries: number;
  }>>;
  readonly initMs: number | null;
  readonly grammarLoadMs: number;
  readonly grammarLoadMsByGrammar: Readonly<Record<string, number>>;
  readonly coldStartMs: number;
  readonly maxCacheScopes: number;
} {
  const scopes: Record<string, ScopeStats> = {};
  for (const [scope, s] of scopeStatsMap) scopes[scope] = { ...s };
  const loadedGrammarPaths: Record<string, string> = {};
  for (const [grammar, loaded] of loadedGrammars) loadedGrammarPaths[grammar] = loaded.wasmPath;
  return {
    loadedGrammars: [...loadedGrammars.keys()].sort(),
    loadedGrammarPaths,
    scopes,
    initMs: coldInitMs,
    grammarLoadMs: grammarLoadMsTotal,
    grammarLoadMsByGrammar: Object.fromEntries(grammarLoadMsByGrammar),
    coldStartMs: (coldInitMs ?? 0) + grammarLoadMsTotal,
    maxCacheScopes: MAX_WASM_CACHE_SCOPES,
  };
}

/** Test-only reset of every process-wide WASM/cache state. */
export function __resetWasmSyntaxForTests(): void {
  for (const loaded of loadedGrammars.values()) {
    try { loaded.parser.delete?.(); } catch { /* already gone */ }
  }
  loadedGrammars.clear();
  failedPaths.clear();
  initPromise = undefined;
  parserModule = null;
  scopeStatsMap.clear();
  scopeCaches.clear();
  coldInitMs = null;
  grammarLoadMsByGrammar.clear();
  grammarLoadMsTotal = 0;
}

async function ensureParserModule(): Promise<boolean> {
  initPromise ??= (async (): Promise<boolean> => {
    const coldStarted = Date.now();
    try {
      const mod = (await import("web-tree-sitter")) as unknown as {
        Parser: (new () => WasmParserLike) & { init(moduleOptions?: unknown): Promise<void> };
        Language: { load(input: Uint8Array): Promise<unknown> };
        init?(moduleOptions?: unknown): Promise<void>;
      };
      const init = mod.Parser?.init ?? mod.init;
      if (typeof mod.Parser !== "function" || typeof mod.Language?.load !== "function" || typeof init !== "function") return false;
      // The ESM build's dynamic-require of node builtins is broken for path
      // loading in Node, so grammars are loaded from bytes we read ourselves.
      await init();
      // Cold init includes the dynamic import of web-tree-sitter itself.
      coldInitMs = Date.now() - coldStarted;
      parserModule = mod;
      return true;
    } catch {
      return false;
    }
  })();
  return initPromise;
}

function moduleRepoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

/**
 * Hoisted-install candidate: resolve `tree-sitter-wasms` through Node's own
 * package resolution from this module, so a grammar hoisted to a parent
 * `node_modules` (npm/yarn/pnpm hoisting, unrelated checkout cwd/rootHint
 * with no local `node_modules`) is still found. Guarded: any resolution
 * failure simply contributes no candidate.
 */
function packageWasmCandidate(file: string): string | null {
  try {
    const pkgJson = createRequire(import.meta.url).resolve("tree-sitter-wasms/package.json");
    return join(dirname(pkgJson), "out", file);
  } catch {
    return null;
  }
}

function wasmCandidates(grammar: string, options: WasmEnsureOptions): string[] {
  if (options.wasmPath !== undefined) return [isAbsolute(options.wasmPath) ? options.wasmPath : resolve(options.wasmPath)];
  const file = WASM_FILE_BY_GRAMMAR[grammar];
  if (file === undefined) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (candidate: string): void => {
    if (!seen.has(candidate)) { seen.add(candidate); out.push(candidate); }
  };
  // Explicit root hint first (worktree isolation), then the Node-resolved
  // hoisted package location, then module-root/cwd fallbacks (dev checkout).
  if (options.rootHint !== undefined && options.rootHint !== "") {
    for (const prefix of WASM_PATH_PREFIXES) push(join(resolve(options.rootHint), prefix, file));
  }
  const packaged = packageWasmCandidate(file);
  if (packaged !== null) push(packaged);
  for (const base of [moduleRepoRoot(), process.cwd()]) {
    for (const prefix of WASM_PATH_PREFIXES) push(join(base, prefix, file));
  }
  return out;
}

/**
 * Lazily loads (once per process) the WASM grammar for `grammar`. Returns
 * false — never throws — when the runtime or every candidate wasm file is
 * missing/unloadable; callers then fall back honestly.
 */
export async function ensureWasmGrammar(grammar: string, options: WasmEnsureOptions = {}): Promise<boolean> {
  const file = WASM_FILE_BY_GRAMMAR[grammar];
  if (file === undefined) return false;
  const explicitPath = options.wasmPath !== undefined
    ? (isAbsolute(options.wasmPath) ? options.wasmPath : resolve(options.wasmPath))
    : undefined;
  const loaded = loadedGrammars.get(grammar);
  if (loaded !== undefined) {
    if (explicitPath !== undefined) {
      if (loaded.wasmPath === explicitPath) return true;
      // Caller asked for a specific (different) build: fall through and load
      // it; a parser built from another worktree's candidate must never
      // silently serve this request.
    } else if (options.rootHint !== undefined && options.rootHint !== "") {
      // Prefer a grammar that actually exists under the hinted root; if that
      // resolves to a different build than the loaded one, reload from it.
      // When the hinted root carries no grammar, the package-installed
      // fallback (module-root candidate, same bytes per install) is used —
      // worktree isolation then rests on the per-scope parse cache below,
      // not on grammar bytes. Recorded limitation: grammar *builds* are
      // per-install artifacts, not per-worktree state.
      const resolvedHint = resolve(options.rootHint);
      const hinted = wasmCandidates(grammar, { rootHint: options.rootHint })
        .filter((c) => c.startsWith(resolvedHint));
      const preferred = hinted.find((c) => existsSync(c));
      if (preferred === undefined || preferred === loaded.wasmPath) return true;
    } else {
      return true;
    }
  }
  if (!(await ensureParserModule()) || parserModule === null) return false;
  for (const candidate of wasmCandidates(grammar, options)) {
    if (failedPaths.has(candidate)) continue;
    let bytes: Buffer;
    try {
      bytes = await readFile(candidate);
    } catch {
      failedPaths.add(candidate);
      continue;
    }
    const loadStarted = Date.now();
    try {
      const language = await parserModule.Language.load(new Uint8Array(bytes));
      const parser = new parserModule.Parser();
      parser.setLanguage(language);
      const loadMs = Date.now() - loadStarted;
      grammarLoadMsByGrammar.set(grammar, (grammarLoadMsByGrammar.get(grammar) ?? 0) + loadMs);
      grammarLoadMsTotal += loadMs;
      const previous = loadedGrammars.get(grammar);
      if (previous !== undefined && previous.wasmPath !== candidate) {
        try { previous.parser.delete?.(); } catch { /* already gone */ }
      }
      loadedGrammars.set(grammar, { parser, wasmPath: candidate });
      return true;
    } catch {
      failedPaths.add(candidate);
    }
  }
  // An explicit candidate that cannot load must not leave a parser built
  // from a different path serving later extractions for this grammar.
  if (explicitPath !== undefined) {
    const current = loadedGrammars.get(grammar);
    if (current !== undefined && current.wasmPath !== explicitPath) {
      try { current.parser.delete?.(); } catch { /* already gone */ }
      loadedGrammars.delete(grammar);
    }
  }
  return false;
}

/** True when `grammar` already has a loaded parser in this process (sync gate). */
export function isWasmGrammarLoaded(grammar: string): boolean {
  return loadedGrammars.has(grammar);
}

/** Preloads several grammars; resolves per-grammar success, never rejects. */
export async function preloadWasmGrammars(
  grammars: readonly string[],
  options: WasmEnsureOptions = {},
): Promise<Readonly<Record<string, boolean>>> {
  const out: Record<string, boolean> = {};
  for (const grammar of grammars) out[grammar] = await ensureWasmGrammar(grammar, options);
  return out;
}

// ---------------------------------------------------------------------------
// AST walking (node tables probed against the installed grammar builds)
// ---------------------------------------------------------------------------

const IDENTIFIER_TYPES: ReadonlySet<string> = new Set([
  "identifier", "type_identifier", "simple_identifier", "field_identifier",
  "property_identifier", "package_identifier", "namespace_identifier",
  "blank_identifier", "atom", "WORD", "constant",
]);
const VISIBILITY_WORDS: ReadonlySet<string> = new Set([
  "public", "private", "protected", "internal", "fileprivate", "open", "pub",
]);
const PUSH_KINDS: ReadonlySet<string> = new Set([
  "class", "struct", "interface", "enum", "trait", "module", "namespace",
  "function", "method", "constructor", "type-alias", "record", "union",
]);

interface WalkCtx {
  readonly enclosingName: string | null;
  readonly enclosingKind: "type" | "function" | "module" | null;
  readonly visibility: string | null;
}

interface Walker {
  readonly grammar: string;
  readonly source: string;
  readonly utf16ByByte: Uint32Array;
  readonly statements: WasmRawStatement[];
  readonly declarations: WasmRawDeclaration[];
  readonly calls: WasmRawCall[];
  readonly errors: WasmRawError[];
  readonly limitReasons: string[];
  truncated: boolean;
  missingNoted: boolean;
  readonly maxFacts: number;
  /** Luau require call start offsets already emitted as statements (assignment forms own them). */
  readonly handledRequires: Set<number>;
}

function utf16ByByteIndex(source: string): Uint32Array {
  const byteLength = Buffer.byteLength(source, "utf8");
  const map = new Uint32Array(byteLength + 1);
  let bytes = 0;
  let index = 0;
  while (index < source.length) {
    const codePoint = source.codePointAt(index) as number;
    const byteLen = codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
    const units = codePoint > 0xffff ? 2 : 1;
    for (let b = 1; b <= byteLen; b++) map[bytes + b] = index + units;
    map[bytes] = index;
    bytes += byteLen;
    index += units;
  }
  map[byteLength] = source.length;
  return map;
}

function kids(node: WasmNodeLike): WasmNodeLike[] {
  const out: WasmNodeLike[] = [];
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child !== null && child.isNamed) out.push(child);
  }
  return out;
}

function allKids(node: WasmNodeLike): WasmNodeLike[] {
  const out: WasmNodeLike[] = [];
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child !== null) out.push(child);
  }
  return out;
}

function field(node: WasmNodeLike, ...names: string[]): WasmNodeLike | null {
  for (const name of names) {
    const hit = node.childForFieldName(name);
    if (hit !== null) return hit;
  }
  return null;
}

function isIdentifierType(type: string): boolean {
  return IDENTIFIER_TYPES.has(type) || /(^|_)identifier$/.test(type);
}

/** Identifier text of a node, unwrapping single-child wrappers (pattern, simple_name, …). */
function idText(node: WasmNodeLike | null, depth = 0): string | null {
  if (node === null || depth > 6) return null;
  if (isIdentifierType(node.type)) {
    const text = node.text.trim();
    return text === "" ? null : text;
  }
  const named = kids(node);
  if (named.length === 1) return idText(named[0] as WasmNodeLike, depth + 1);
  return null;
}

/** Dotted/path text with whitespace collapsed (`a . b` -> `a.b` is NOT claimed; source shape kept). */
function dottedText(node: WasmNodeLike | null): string | null {
  if (node === null) return null;
  const direct = idText(node);
  if (direct !== null) return direct;
  const text = node.text.replace(/\s+/g, " ").trim();
  return text === "" ? null : text;
}

function nameFrom(node: WasmNodeLike, fields: readonly string[]): string | null {
  for (const f of fields) {
    const hit = field(node, f);
    if (hit !== null) {
      const text = idText(hit) ?? dottedText(hit);
      if (text !== null && text !== "") return text;
    }
  }
  for (const kid of kids(node)) {
    if (/modifier|visibility|access_type|binding_pattern/.test(kid.type)) continue;
    if (kid.type === "modifiers") continue;
    const text = idText(kid);
    if (text !== null) return text;
  }
  return null;
}

function stringValue(node: WasmNodeLike | null): string | null {
  if (node === null) return null;
  const fragments: string[] = [];
  for (const kid of kids(node)) {
    if (/fragment|content|template_literal|path_fragment/.test(kid.type)) fragments.push(kid.text);
  }
  if (fragments.length > 0) return fragments.join("");
  let text = node.text.trim();
  if (text.startsWith("<") && text.endsWith(">")) text = text.slice(1, -1);
  if (text.length >= 2) {
    const first = text[0] as string;
    const last = text[text.length - 1] as string;
    if ((first === '"' || first === "'" || first === "`") && last === first) text = text.slice(1, -1);
  }
  return text;
}

function detectVisibility(node: WasmNodeLike): string | null {
  for (const kid of kids(node)) {
    if (/modifier|visibility|access_type/.test(kid.type)) {
      for (const word of kid.text.toLowerCase().split(/[^a-z]+/)) {
        if (VISIBILITY_WORDS.has(word)) return word;
      }
    }
  }
  return null;
}

function calleeParts(calleeText: string): { base: string | null; property: string | null } {
  const clean = calleeText.trim();
  if (clean === "") return { base: null, property: null };
  const segments = clean.split(/::|\.|:/).filter((s) => s !== "");
  const base = segments[0] ?? null;
  const property = segments.length > 1 ? (segments[segments.length - 1] as string) : null;
  return { base, property };
}

function findDescendant(node: WasmNodeLike, pred: (n: WasmNodeLike) => boolean, depth = 0): WasmNodeLike | null {
  if (depth > 6) return null;
  for (const kid of kids(node)) {
    if (pred(kid)) return kid;
    const hit = findDescendant(kid, pred, depth + 1);
    if (hit !== null) return hit;
  }
  return null;
}

function cfAttr(node: WasmNodeLike, attrName: string): string | null {
  // Attributes sit directly under most tags but wrap in cf_tag_attributes for
  // the component open tag (probed) — search descendants, not just children.
  const search = (n: WasmNodeLike, depth: number): string | null => {
    if (depth > 5) return null;
    for (const kid of kids(n)) {
      if (kid.type === "cf_attribute") {
        const nameKid = kids(kid).find((k) => k.type === "cf_attribute_name");
        if (nameKid !== undefined && nameKid.text.toLowerCase() === attrName) {
          const valueKid = kids(kid).find((k) => k.type === "quoted_cf_attribute_value" || k.type === "attribute_value" || k.type === "cf_attribute_value");
          if (valueKid !== undefined) {
            const inner = kids(valueKid).find((k) => k.type === "attribute_value");
            return (inner ?? valueKid).text;
          }
        }
      }
      const hit = search(kid, depth + 1);
      if (hit !== null) return hit;
    }
    return null;
  };
  return search(node, 0);
}

function visit(w: Walker, node: WasmNodeLike, ctx: WalkCtx, insideError: boolean, prevNamed: WasmNodeLike | null): void {
  const start = w.utf16ByByte[node.startIndex] ?? 0;
  const end = w.utf16ByByte[node.endIndex] ?? start;
  const rng = { start, end };

  const noteTrunc = (kind: string): void => {
    w.truncated = true;
    const reason = `${kind} facts truncated at cap`;
    if (!w.limitReasons.includes(reason)) w.limitReasons.push(reason);
  };
  const pushDecl = (name: string | null, kind: string, declCtx: WalkCtx, visibilityOverride?: string | null, at?: { start: number; end: number }): void => {
    if (name === null || name === "") return;
    if (insideError && node.hasError) return;
    if (w.declarations.length >= w.maxFacts) { noteTrunc("declaration"); return; }
    const visibility = visibilityOverride ?? detectVisibility(node) ?? declCtx.visibility;
    const exported = !["variable", "property", "field"].includes(kind) && visibility !== "private";
    w.declarations.push({ name, kind, exported, visibility, enclosingName: declCtx.enclosingName, ...(at ?? rng) });
  };
  const pushCall = (calleeText: string | null, kind: "call" | "new" | "command" | "macro" = "call", at?: { start: number; end: number }): void => {
    if (calleeText === null || calleeText.trim() === "" || insideError) return;
    if (w.calls.length >= w.maxFacts) { noteTrunc("call"); return; }
    const { base, property } = calleeParts(calleeText);
    w.calls.push({
      kind, calleeText: calleeText.trim(), calleeBaseName: base, calleePropertyName: property,
      enclosingName: ctx.enclosingName, ...(at ?? rng),
    });
  };
  const rangeOf = (n: WasmNodeLike): { start: number; end: number } => ({ start: w.utf16ByByte[n.startIndex] ?? 0, end: w.utf16ByByte[n.endIndex] ?? 0 });
  const binding = (sourceName: string, localName: string | null, kind: WasmRawBinding["kind"], at: { start: number; end: number } = rng): WasmRawBinding =>
    ({ sourceName, localName, kind, isTypeOnly: false, start: at.start, end: at.end });
  const pushStmt = (stmt: Omit<WasmRawStatement, "start" | "end"> & { at?: { start: number; end: number } }): void => {
    if (insideError && node.hasError) return;
    if (w.statements.length >= w.maxFacts) { noteTrunc("statement"); return; }
    const { at, ...rest } = stmt;
    w.statements.push({ ...rest, start: (at ?? rng).start, end: (at ?? rng).end });
  };
  const childCtxFor = (name: string | null, kind: string): WalkCtx => {
    if (name !== null && PUSH_KINDS.has(kind)) {
      const enclosingKind: WalkCtx["enclosingKind"] =
        kind === "function" || kind === "method" || kind === "constructor" ? "function"
        : kind === "module" || kind === "namespace" ? "module" : "type";
      return { enclosingName: name, enclosingKind, visibility: ctx.visibility };
    }
    return ctx;
  };
  const visitKids = (childCtx: WalkCtx): void => {
    let prev: WasmNodeLike | null = null;
    for (const kid of kids(node)) {
      visit(w, kid, childCtx, insideError, prev);
      prev = kid;
    }
  };
  const visitKidsRaw = (childCtx: WalkCtx): void => {
    let prev: WasmNodeLike | null = null;
    for (const kid of allKids(node)) {
      if (kid.isNamed) { visit(w, kid, childCtx, insideError, prev); prev = kid; }
    }
  };

  if (node.isError || node.type === "ERROR") {
    if (!insideError && w.errors.length < MAX_ERRORS) {
      w.errors.push({
        ...rng,
        message: `parse ERROR node at ${node.type}: ${JSON.stringify(node.text.slice(0, 80))}; facts inside the ERROR node are suppressed, facts outside ERROR nodes are retained`,
      });
    }
    let prev: WasmNodeLike | null = null;
    for (const kid of kids(node)) { visit(w, kid, ctx, true, prev); prev = kid; }
    return;
  }
  if (node.isMissing && !w.missingNoted) {
    w.missingNoted = true;
    w.limitReasons.push(`${w.grammar}: grammar inserted MISSING token(s) while parsing (incomplete constructs); facts are retained but the parse is not claimed clean`);
  }

  const type = node.type;
  const lang = w.grammar;

  // --- generic-ish per-language tables (probed node kinds) ---
  const DECL: Record<string, Record<string, string>> = {
    swift: {
      class_declaration: "class", function_declaration: "function",
      protocol_function_declaration: "function", property_declaration: "variable",
      typealias_declaration: "type-alias",
    },
    kotlin: {
      class_declaration: "class", object_declaration: "class",
      function_declaration: "function", property_declaration: "variable",
      type_alias: "type-alias",
    },
    dart: {
      class_definition: "class", enum_declaration: "enum",
      mixin_declaration: "class", extension_declaration: "class",
    },
    scala: {
      class_definition: "class", trait_definition: "trait",
      object_definition: "class", function_definition: "function",
      function_declaration: "function", val_definition: "variable",
      var_definition: "variable", type_definition: "type-alias",
    },
    objc: {
      class_interface: "class", class_implementation: "class",
      class_declaration: "class", protocol_declaration: "interface",
      method_declaration: "method", method_definition: "method",
      property_declaration: "property", function_definition: "function",
    },
    solidity: {
      contract_declaration: "class", interface_declaration: "interface",
      library_declaration: "class", struct_declaration: "struct",
      enum_declaration: "enum", function_definition: "function",
      modifier_definition: "function", event_definition: "variable",
      state_variable_declaration: "property",
    },
    arkts: {
      class_declaration: "class", interface_declaration: "interface",
      enum_declaration: "enum", function_declaration: "function",
      method_definition: "method", method_signature: "function",
      public_field_definition: "property", field_definition: "property",
      type_alias_declaration: "type-alias",
    },
    cfscript: { function_declaration: "function", variable_declarator: "variable" },
    erlang: { record_decl: "struct" },
    pascal: {
      declProp: "property", declField: "field", declConst: "const", declVar: "variable",
    },
    vbnet: {
      module_declaration: "module", class_declaration: "class",
      interface_declaration: "interface", structure_declaration: "struct",
      enum_declaration: "enum", method_declaration: "function",
      property_declaration: "property", namespace_declaration: "namespace",
    },
    luau: { type_definition: "type-alias" },
  };
  const nameFields: Record<string, string[]> = {
    swift: ["name"], kotlin: [], dart: ["name"], scala: ["name", "pattern"],
    objc: [], solidity: ["name"], arkts: ["name"], cfscript: ["name"],
    erlang: ["name"], pascal: ["name"], vbnet: ["name"], luau: ["name"],
    terraform: [], nix: [], r: [], cfml: [], cfquery: [], cobol: [],
  };

  const declTable = DECL[lang];

  switch (lang) {
    case "swift": {
      if (type === "import_declaration") {
        const id = kids(node).find((k) => k.type === "identifier");
        const spec = id !== undefined ? dottedText(id) : dottedText(node);
        const last = spec !== null ? (spec.split(".").pop() as string) : null;
        pushStmt({
          kind: "import", specifier: spec,
          bindings: last !== null ? [binding(last, last, "named")] : [],
          declaredNames: [], isNamespace: false, isSideEffect: last === null,
          partial: spec === null, targetKind: spec !== null ? "module" : "unknown",
        });
        return;
      }
      if (declTable !== undefined && declTable[type] !== undefined) {
        let kind = declTable[type] as string;
        let name = nameFrom(node, nameFields.swift as string[]);
        if (type === "class_declaration") {
          const kw = /^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:public|private|internal|fileprivate|open|final|indirect)\s+)*(struct|enum|actor|protocol|extension|class)\b/.exec(node.text);
          if (kw !== null) {
            kind = kw[1] === "struct" ? "struct" : kw[1] === "enum" ? "enum" : kw[1] === "protocol" ? "interface" : "class";
          }
        }
        if (type === "property_declaration" && ctx.enclosingKind === "type") kind = "property";
        if (type === "function_declaration" && ctx.enclosingKind === "type") kind = "method";
        // A preceding attribute (e.g. `@inlinable` on its own line) is part of
        // the modifiers node, so the declaration would start one line above
        // the `func` line gold points at; anchor the range at `func`.
        const funcKid = (type === "function_declaration" || type === "protocol_function_declaration")
          ? allKids(node).find((k) => k.type === "func")
          : undefined;
        pushDecl(name, kind, ctx, undefined, funcKid !== undefined ? { start: rangeOf(funcKid).start, end: rng.end } : undefined);
        visitKids(childCtxFor(name, kind));
        return;
      }
      if (type === "call_expression") {
        const callee = kids(node)[0];
        pushCall(callee !== undefined ? dottedText(callee) : null);
        visitKids(ctx);
        return;
      }
      break;
    }
    case "kotlin": {
      if (type === "package_header") {
        const spec = dottedText(kids(node)[0] ?? null);
        pushStmt({
          kind: "package", specifier: spec, bindings: [],
          declaredNames: spec !== null ? [spec] : [], isNamespace: false,
          isSideEffect: true, partial: spec === null, targetKind: "package",
        });
        return;
      }
      if (type === "import_header") {
        const id = kids(node).find((k) => k.type === "identifier");
        const spec = id !== undefined ? dottedText(id) : null;
        const wildcard = spec !== null && spec.endsWith(".*");
        const clean = wildcard ? spec.slice(0, -2) : spec;
        const last = clean !== null ? (clean.split(".").pop() as string) : null;
        pushStmt({
          kind: "import", specifier: clean,
          bindings: wildcard ? [binding("*", null, "namespace")] : last !== null ? [binding(last, last, "named")] : [],
          declaredNames: [], isNamespace: wildcard, isSideEffect: !wildcard && last === null,
          partial: wildcard, targetKind: "module",
        });
        return;
      }
      if (declTable !== undefined && declTable[type] !== undefined) {
        let kind = declTable[type] as string;
        // Extension declarations (`fun String.escapeIfNecessary()`) carry the
        // receiver as a user_type before the dot; the fallback in nameFrom
        // would otherwise name the declaration after the receiver type. The
        // declared name is the direct simple_identifier before the parameter
        // list (the receiver type_identifier is nested, never direct).
        let name = nameFrom(node, []);
        if (type === "function_declaration" || type === "property_declaration") {
          for (const kid of kids(node)) {
            if (kid.type === "function_value_parameters" || kid.type === "function_body") break;
            if (kid.type === "simple_identifier") name = kid.text.trim();
          }
        }
        if (type === "class_declaration" || type === "object_declaration") {
          const head = node.text.slice(0, 120);
          if (/\binterface\b/.test(head.split(name ?? "\0")[0] ?? "")) kind = "interface";
          else if (/\benum\s+class\b/.test(head)) kind = "enum";
        }
        if (type === "function_declaration" && ctx.enclosingKind === "type") kind = "method";
        if (type === "property_declaration" && ctx.enclosingKind === "type") kind = "property";
        pushDecl(name, kind, ctx);
        visitKids(childCtxFor(name, kind));
        return;
      }
      if (type === "call_expression") {
        pushCall(dottedText(kids(node)[0] ?? null));
        visitKids(ctx);
        return;
      }
      break;
    }
    case "dart": {
      if (type === "import_or_export") {
        for (const kid of kids(node)) {
          if (kid.type === "library_import" || kid.type === "library_export") {
            const str = findDescendant(kid, (k) => k.type === "string_literal");
            const spec = stringValue(str);
            const aliasKid = findDescendant(kid, (k) => k.type === "identifier");
            const isImport = kid.type === "library_import";
            pushStmt({
              kind: isImport ? "import" : "export", specifier: spec,
              bindings: isImport && spec !== null
                ? [binding(aliasKid?.text ?? (spec.split("/").pop() as string).replace(/\.[^/]+$/, ""), aliasKid?.text ?? (spec.split("/").pop() as string).replace(/\.[^/]+$/, ""), aliasKid !== undefined ? "namespace" : "namespace")]
                : [],
              declaredNames: [], isNamespace: isImport, isSideEffect: !isImport,
              partial: spec === null, targetKind: "module",
            });
          }
        }
        return;
      }
      if (type === "part_directive") {
        const uri = kids(node).find((k) => k.type === "uri");
        const spec = stringValue(uri !== undefined ? (kids(uri)[0] ?? uri) : null);
        pushStmt({
          kind: "source", specifier: spec, bindings: [], declaredNames: [],
          isNamespace: false, isSideEffect: true, partial: spec === null, targetKind: "file",
        });
        return;
      }
      if (type === "method_signature" || type === "function_signature") {
        const sig = type === "method_signature" ? (kids(node).find((k) => /signature$/.test(k.type)) ?? node) : node;
        const name = nameFrom(sig, ["name"]);
        const kind = ctx.enclosingKind === "type" ? "method" : "function";
        pushDecl(name, kind, ctx);
        const childCtx = childCtxFor(name, kind);
        let prev: WasmNodeLike | null = null;
        for (const kid of kids(node)) {
          if (type === "method_signature" && kid.type === sig.type && kid.startIndex === sig.startIndex && kid.endIndex === sig.endIndex) continue;
          visit(w, kid, childCtx, insideError, prev);
          prev = kid;
        }
        return;
      }
      if (type === "declaration") {
        const list = kids(node).find((k) => k.type === "initialized_identifier_list");
        if (list !== undefined) {
          for (const item of kids(list)) {
            if (item.type !== "initialized_identifier") continue;
            const nm = nameFrom(item, ["name"]);
            pushDecl(nm, "variable", ctx);
          }
          visitKids(ctx);
          return;
        }
        break;
      }
      if (type === "selector" && kids(node).some((k) => k.type === "argument_part")) {
        pushCall(prevNamed !== null ? dottedText(prevNamed) : null);
        visitKids(ctx);
        return;
      }
      if (declTable !== undefined && declTable[type] !== undefined) {
        const kind = declTable[type] as string;
        const name = nameFrom(node, ["name"]);
        pushDecl(name, kind, ctx);
        visitKids(childCtxFor(name, kind));
        return;
      }
      break;
    }
    case "scala": {
      if (type === "package_clause") {
        const spec = dottedText(field(node, "name") ?? kids(node)[0] ?? null);
        pushStmt({
          kind: "package", specifier: spec, bindings: [],
          declaredNames: spec !== null ? [spec] : [], isNamespace: false,
          isSideEffect: true, partial: spec === null, targetKind: "package",
        });
        return;
      }
      if (type === "import_declaration") {
        const pathNode = field(node, "path") ?? kids(node).find((k) => k.type === "stable_identifier");
        let spec = pathNode !== undefined && pathNode !== null ? dottedText(pathNode) : null;
        const binds: WasmRawBinding[] = [];
        let partial = false;
        for (const kid of kids(node)) {
          if (kid.type === "import_selectors") {
            for (const sel of kids(kid)) {
              const nm = idText(sel);
              if (nm !== null) binds.push(binding(nm, nm, "named", { start: w.utf16ByByte[sel.startIndex] ?? 0, end: w.utf16ByByte[sel.endIndex] ?? 0 }));
            }
          } else if (kid.type === "wildcard") {
            partial = true;
            const nm = spec !== null ? (spec.split(".").pop() as string) : "*";
            binds.push(binding("*", null, "namespace"));
            if (spec !== null && nm === "_") spec = spec.slice(0, -2);
          }
        }
        if (binds.length === 0 && spec !== null) {
          const last = spec.split(".").pop() as string;
          binds.push(binding(last, last, "named"));
        }
        pushStmt({
          kind: "import", specifier: spec, bindings: binds, declaredNames: [],
          isNamespace: binds.some((b) => b.kind === "namespace"), isSideEffect: binds.length === 0,
          partial, targetKind: "module",
        });
        return;
      }
      if (declTable !== undefined && declTable[type] !== undefined) {
        let kind = declTable[type] as string;
        const name = nameFrom(node, ["name", "pattern"]);
        if ((kind === "function" || kind === "function" ) && ctx.enclosingKind === "type") kind = "method";
        pushDecl(name, kind, ctx);
        visitKids(childCtxFor(name, kind));
        return;
      }
      if (type === "call_expression") {
        pushCall(dottedText(field(node, "function") ?? kids(node)[0] ?? null));
        visitKids(ctx);
        return;
      }
      if (type === "field_expression") {
        // Paren-less member access (`op.lineContents`) invokes a parameterless
        // def; emit it as a call fact (the resolver binds only unique owners).
        pushCall(dottedText(node));
        visitKids(ctx);
        return;
      }
      break;
    }
    case "objc": {
      if (type === "preproc_include" || type === "preproc_import") {
        const pathNode = field(node, "path") ?? kids(node)[0];
        const spec = pathNode !== undefined ? (stringValue(pathNode) ?? dottedText(pathNode)) : null;
        pushStmt({
          kind: "include", specifier: spec, bindings: [], declaredNames: [],
          isNamespace: false, isSideEffect: true, partial: spec === null,
          targetKind: spec !== null && (pathNode?.type === "system_lib_string") ? "package" : "file",
        });
        visitKids(ctx);
        return;
      }
      if (declTable !== undefined && declTable[type] !== undefined) {
        const kind = declTable[type] as string;
        let name: string | null;
        if (kind === "method") {
          // Selector parts are the direct identifiers before the body;
          // method_parameter kids contribute an (anonymous) colon segment.
          // Descending into compound_statement (the body) would leak body
          // identifiers such as `singleton` into the name (`null:singleton`).
          const parts: string[] = [];
          for (const kid of kids(node)) {
            if (kid.type === "compound_statement") break;
            if (kid.type === "method_type") continue;
            if (kid.type === "method_parameter") { parts.push(""); continue; }
            if (isIdentifierType(kid.type)) parts.push(kid.text.trim());
          }
          name = parts.length > 0 ? parts.join(":") : null;
        } else if (kind === "property") {
          let found: string | null = null;
          const search = (n: WasmNodeLike): void => {
            if (found !== null) return;
            if (isIdentifierType(n.type)) { found = n.text.trim(); return; }
            for (const k of kids(n)) search(k);
          };
          search(node);
          name = found;
        } else {
          name = kids(node).find((k) => isIdentifierType(k.type))?.text.trim() ?? null;
        }
        pushDecl(name, kind, ctx);
        visitKids(childCtxFor(name, kind));
        return;
      }
      if (type === "message_expression") {
        const receiver = field(node, "receiver");
        const method = field(node, "method");
        const methodText = method !== null ? idText(method) : null;
        const recvText = receiver !== null ? dottedText(receiver) : null;
        pushCall(methodText !== null ? (recvText !== null ? `${recvText}.${methodText}` : methodText) : recvText);
        visitKids(ctx);
        return;
      }
      if (type === "call_expression") {
        pushCall(dottedText(field(node, "function") ?? kids(node)[0] ?? null));
        visitKids(ctx);
        return;
      }
      break;
    }
    case "solidity": {
      if (type === "import_directive") {
        const spec = stringValue(field(node, "source"));
        const alias = idText(field(node, "alias"));
        const binds: WasmRawBinding[] = [];
        if (alias !== null) binds.push(binding("*", alias, "namespace"));
        for (const kid of kids(node)) {
          if (kid.type !== "identifier") continue;
          const nm = idText(kid);
          if (nm !== null && nm !== alias) binds.push(binding(nm, nm, "named"));
        }
        pushStmt({
          kind: "import", specifier: spec, bindings: binds, declaredNames: [],
          isNamespace: alias !== null, isSideEffect: binds.length === 0,
          partial: spec === null, targetKind: "file",
        });
        return;
      }
      if (declTable !== undefined && declTable[type] !== undefined) {
        let kind = declTable[type] as string;
        const name = nameFrom(node, ["name"]);
        if (type === "function_definition" && ctx.enclosingKind === "type") kind = "method";
        pushDecl(name, kind, ctx);
        visitKids(childCtxFor(name, kind));
        return;
      }
      if (type === "call_expression") {
        pushCall(dottedText(field(node, "function") ?? kids(node)[0] ?? null));
        visitKids(ctx);
        return;
      }
      break;
    }
    case "arkts": {
      if (type === "import_statement") {
        const spec = stringValue(field(node, "source"));
        const binds: WasmRawBinding[] = [];
        const walkBind = (n: WasmNodeLike): void => {
          if (n.type === "import_specifier") {
            const nm = idText(field(n, "name"));
            const al = idText(field(n, "alias"));
            if (nm !== null) binds.push(binding(nm, al ?? nm, "named", { start: w.utf16ByByte[n.startIndex] ?? rng.start, end: w.utf16ByByte[n.endIndex] ?? rng.end }));
            return;
          }
          if (n.type === "namespace_import") {
            const nm = idText(kids(n).find((k) => isIdentifierType(k.type)) ?? null);
            if (nm !== null) binds.push(binding(nm, nm, "namespace"));
            return;
          }
          for (const k of kids(n)) walkBind(k);
        };
        const clause = kids(node).find((k) => k.type === "import_clause");
        if (clause !== undefined) walkBind(clause);
        pushStmt({
          kind: "import", specifier: spec, bindings: binds, declaredNames: [],
          isNamespace: binds.some((b) => b.kind === "namespace"), isSideEffect: binds.length === 0,
          partial: spec === null, targetKind: "module",
        });
        visitKids(ctx);
        return;
      }
      if (type === "variable_declarator") {
        const name = nameFrom(field(node, "name") ?? node, ["name"]) ?? idText(field(node, "name"));
        pushDecl(name, "variable", ctx);
        visitKids(ctx);
        return;
      }
      if (declTable !== undefined && declTable[type] !== undefined) {
        let kind = declTable[type] as string;
        const name = nameFrom(node, ["name"]);
        if (type === "method_definition") kind = "method";
        pushDecl(name, kind, ctx);
        visitKids(childCtxFor(name, kind));
        return;
      }
      if (type === "call_expression") {
        pushCall(dottedText(field(node, "function") ?? kids(node)[0] ?? null));
        visitKids(ctx);
        return;
      }
      if (type === "new_expression") {
        pushCall(dottedText(field(node, "constructor") ?? kids(node).find((k) => isIdentifierType(k.type)) ?? null), "new");
        visitKids(ctx);
        return;
      }
      break;
    }
    case "cfml": {
      if (type === "cf_component_open_tag") {
        const name = cfAttr(node, "name");
        pushDecl(name, "class", ctx);
        visitKidsRaw(childCtxFor(name, "class"));
        return;
      }
      if (type === "cf_function_tag") {
        const name = cfAttr(node, "name");
        pushDecl(name, "function", ctx);
        visitKidsRaw(childCtxFor(name, "function"));
        return;
      }
      if (type === "cf_query_tag") {
        pushDecl(cfAttr(node, "name"), "variable", ctx);
        visitKidsRaw(ctx);
        return;
      }
      if (type === "cf_selfclose_tag" || type === "cf_open_tag" || type === "cf_tag") {
        const tagMatch = /^\s*<\s*([A-Za-z][A-Za-z0-9]*)/.exec(node.text);
        const firstAttr = tagMatch !== null ? tagMatch[1]!.toLowerCase() : "";
        if (firstAttr === "cfimport") {
          const spec = cfAttr(node, "path");
          pushStmt({
            kind: "import", specifier: spec, bindings: [], declaredNames: [],
            isNamespace: false, isSideEffect: true, partial: spec === null, targetKind: "module",
          });
          return;
        }
        if (firstAttr === "cfinclude") {
          const spec = cfAttr(node, "template");
          pushStmt({
            kind: "include", specifier: spec, bindings: [], declaredNames: [],
            isNamespace: false, isSideEffect: true, partial: spec === null, targetKind: "file",
          });
          return;
        }
        break;
      }
      if (type === "call_expression") {
        pushCall(dottedText(field(node, "function") ?? kids(node)[0] ?? null));
        visitKids(ctx);
        return;
      }
      break;
    }
    case "cfscript": {
      if (type === "component") {
        const attr = kids(node).find((k) => k.type === "component_attribute");
        const name = attr !== undefined ? idText(kids(attr)[0] ?? null) : null;
        const kind = /^\s*interface\b/.test(node.text) ? "interface" : "class";
        pushDecl(name, kind, ctx);
        visitKids(childCtxFor(name, kind));
        return;
      }
      if (type === "import_statement") {
        const srcNode = field(node, "source") ?? kids(node).find((k) => k.type === "import_path");
        const spec = srcNode !== undefined && srcNode !== null ? dottedText(srcNode) : null;
        const last = spec !== null ? (spec.split(".").pop() as string) : null;
        pushStmt({
          kind: "import", specifier: spec,
          bindings: last !== null ? [binding(last, last, "named")] : [],
          declaredNames: [], isNamespace: false, isSideEffect: last === null,
          partial: spec === null, targetKind: "module",
        });
        return;
      }
      if (declTable !== undefined && declTable[type] !== undefined) {
        let kind = declTable[type] as string;
        const name = nameFrom(node, ["name"]);
        if (type === "function_declaration" && ctx.enclosingKind === "type") kind = "method";
        pushDecl(name, kind, ctx);
        visitKids(childCtxFor(name, kind));
        return;
      }
      if (type === "call_expression") {
        pushCall(dottedText(field(node, "function") ?? kids(node)[0] ?? null));
        visitKids(ctx);
        return;
      }
      break;
    }
    case "cfquery": {
      // The installed cfquery grammar parses CFQuery expressions/SQL fragments,
      // not the <cfquery> tag wrapper (that yields ERROR nodes, handled by the
      // caller's honest lexical recovery). No declarations/calls are claimed.
      break;
    }
    case "cobol": {
      if (type === "program_name") {
        const name = node.text.trim().split(/\s+/).pop() ?? node.text.trim();
        pushDecl(name !== "" ? name : null, "module", ctx);
        return;
      }
      if (type === "entry_name") {
        pushDecl(node.text.trim() !== "" ? node.text.trim() : null, "variable", ctx);
        return;
      }
      if (type === "paragraph_header" || type === "section_header") {
        const name = node.text.trim().replace(/\.$/, "").trim();
        pushDecl(name !== "" ? name : null, type === "paragraph_header" ? "function" : "module", ctx);
        visitKids(ctx);
        return;
      }
      if (type === "copy_statement") {
        const spec = dottedText(field(node, "book") ?? kids(node).find((k) => k.type === "WORD") ?? null);
        pushStmt({
          kind: "include", specifier: spec, bindings: [], declaredNames: [],
          isNamespace: false, isSideEffect: true, partial: spec === null, targetKind: "file",
        });
        return;
      }
      if (type === "call_statement") {
        const callee = field(node, "x");
        pushCall(callee !== null ? (stringValue(callee) ?? dottedText(callee)) : null);
        visitKids(ctx);
        return;
      }
      if (type === "perform_statement_call_proc") {
        const proc = field(node, "procedure");
        pushCall(proc !== null ? dottedText(proc) : null);
        visitKids(ctx);
        return;
      }
      break;
    }
    case "erlang": {
      if (type === "module_attribute") {
        const name = idText(field(node, "name"));
        pushDecl(name, "module", ctx);
        pushStmt({
          kind: "package", specifier: name, bindings: [],
          declaredNames: name !== null ? [name] : [], isNamespace: false,
          isSideEffect: true, partial: name === null, targetKind: "package",
        });
        return;
      }
      if (type === "pp_include") {
        const spec = stringValue(field(node, "file"));
        pushStmt({
          kind: "include", specifier: spec, bindings: [], declaredNames: [],
          isNamespace: false, isSideEffect: true, partial: spec === null, targetKind: "file",
        });
        return;
      }
      if (type === "import_attribute") {
        const mod = idText(field(node, "module"));
        const binds: WasmRawBinding[] = [];
        const funs = field(node, "funs");
        if (funs !== null) {
          for (const fa of kids(funs)) {
            const nm = idText(field(fa, "fun"));
            if (nm !== null) binds.push(binding(nm, nm, "named", { start: w.utf16ByByte[fa.startIndex] ?? rng.start, end: w.utf16ByByte[fa.endIndex] ?? rng.end }));
          }
        }
        pushStmt({
          kind: "use", specifier: mod, bindings: binds, declaredNames: [],
          isNamespace: false, isSideEffect: binds.length === 0,
          partial: mod === null, targetKind: "module",
        });
        return;
      }
      if (type === "fun_decl") {
        const clause = kids(node).find((k) => k.type === "function_clause") ?? node;
        const name = idText(field(clause, "name"));
        // The clause range can start at the newline terminating the preceding
        // -spec line; the declaration line is the clause's own first line.
        const at = rangeOf(clause);
        let declStart = at.start;
        while (declStart < at.end && /\s/.test(w.source[declStart] as string)) declStart += 1;
        pushDecl(name, "function", ctx, undefined, { start: declStart, end: at.end });
        visitKids(childCtxFor(name, "function"));
        return;
      }
      if (declTable !== undefined && declTable[type] !== undefined) {
        const kind = declTable[type] as string;
        pushDecl(nameFrom(node, ["name"]), kind, ctx);
        visitKids(ctx);
        return;
      }
      if (type === "remote") {
        // Erlang remote call shape in this grammar build (probed):
        // `remote -> remote_module(atom) + call(atom, expr_args)` — the call
        // node sits INSIDE remote, so without handling `remote` here the
        // walker emitted a plain local call for the fun name and lost the
        // module. Emit `mod:fun` once and descend only into the arguments
        // (nested calls there still count), never into the fun atom call.
        const callKid = kids(node).find((k) => k.type === "call");
        const modKid = kids(node).find((k) => k.type === "remote_module");
        const mod = modKid !== undefined ? idText(kids(modKid)[0] ?? null) : null;
        const fun = callKid !== undefined ? idText(kids(callKid).find((k) => k.type === "atom") ?? null) : null;
        pushCall(mod !== null && fun !== null ? `${mod}:${fun}` : (fun ?? dottedText(node)));
        if (callKid !== undefined) {
          let prev: WasmNodeLike | null = null;
          for (const kid of kids(callKid)) {
            if (kid.type === "atom") continue;
            visit(w, kid, ctx, insideError, prev);
            prev = kid;
          }
        }
        return;
      }
      if (type === "call") {
        const expr = field(node, "expr");
        pushCall(expr !== null ? (idText(expr) ?? dottedText(expr)) : null);
        visitKids(ctx);
        return;
      }
      break;
    }
    case "luau": {
      // Luau require specifier: a string literal, or a static instance path
      // (`script.Parent.Module`, `game.Services.X`) spelled as a dotted chain.
      // Plain variables/calls stay partial (dynamic) instead of guessed.
      const luauRequireSpec = (callNode: WasmNodeLike): string | null => {
        const args = field(callNode, "arguments");
        if (args === null) return null;
        const argKids = kids(args);
        const strKid = argKids.find((k) => k.type === "string");
        if (strKid !== undefined) return stringValue(strKid);
        const first = argKids[0];
        if (first === undefined) return null;
        const text = dottedText(first);
        return text !== null && /^(script|game|workspace)(\.[A-Za-z_][A-Za-z0-9_]*)+$/.test(text) ? text : null;
      };
      const pushLuauRequire = (callNode: WasmNodeLike, names: readonly string[]): void => {
        if (w.handledRequires.has(callNode.startIndex)) return;
        w.handledRequires.add(callNode.startIndex);
        const spec = luauRequireSpec(callNode);
        pushStmt({
          kind: "require", specifier: spec,
          bindings: names.map((nm) => binding(nm, nm, "named")),
          declaredNames: [], isNamespace: false, isSideEffect: names.length === 0,
          partial: spec === null, targetKind: "module",
        });
      };
      if (type === "variable_declaration") {
        const assign = kids(node).find((k) => k.type === "assignment_statement") ?? node;
        const varList = kids(assign).find((k) => k.type === "variable_list");
        const valueList = kids(assign).find((k) => k.type === "expression_list");
        const names: string[] = [];
        if (varList !== undefined) {
          for (const kid of kids(varList)) {
            const nm = idText(kid);
            if (nm !== null) { names.push(nm); pushDecl(nm, "variable", ctx); }
          }
        }
        if (valueList !== undefined) {
          for (const kid of kids(valueList)) {
            if (kid.type === "function_call" && idText(field(kid, "name")) === "require") {
              pushLuauRequire(kid, names);
            }
          }
        }
        visitKids(ctx);
        return;
      }
      if (type === "assignment_statement") {
        // `m = require(...)` (non-local assignment): same require fact, with
        // the assigned names as bindings. Inside a variable_declaration the
        // require was already handled above (handledRequires) and is skipped.
        const varList = kids(node).find((k) => k.type === "variable_list");
        const valueList = kids(node).find((k) => k.type === "expression_list");
        if (valueList !== undefined) {
          const names: string[] = [];
          if (varList !== undefined) {
            for (const kid of kids(varList)) {
              const nm = idText(kid);
              if (nm !== null) names.push(nm);
            }
          }
          for (const kid of kids(valueList)) {
            if (kid.type === "function_call" && idText(field(kid, "name")) === "require") {
              pushLuauRequire(kid, names);
            }
          }
        }
        visitKids(ctx);
        return;
      }
      if (type === "function_declaration") {
        const nameNode = field(node, "name");
        const name = nameNode !== null ? dottedText(nameNode) : null;
        pushDecl(name, "function", ctx);
        visitKids(childCtxFor(name, "function"));
        return;
      }
      if (declTable !== undefined && declTable[type] !== undefined) {
        pushDecl(nameFrom(node, ["name"]), declTable[type] as string, ctx);
        visitKids(ctx);
        return;
      }
      if (type === "function_call") {
        const callee = dottedText(field(node, "name") ?? kids(node)[0] ?? null);
        pushCall(callee);
        // Bare/statement require (`require("./side")`, `return require(...)`):
        // a side-effect require fact unless an assignment form already owned it.
        if (callee === "require") pushLuauRequire(node, []);
        visitKids(ctx);
        return;
      }
      break;
    }
    case "nix": {
      if (type === "binding") {
        const attrpath = field(node, "attrpath") ?? kids(node).find((k) => k.type === "attrpath");
        const name = attrpath !== undefined && attrpath !== null ? dottedText(attrpath) : null;
        pushDecl(name, "variable", ctx);
        const expr = field(node, "expression");
        let prev: WasmNodeLike | null = null;
        for (const kid of kids(node)) {
          const kidCtx: WalkCtx = kid === expr && name !== null
            ? { enclosingName: name, enclosingKind: "function", visibility: ctx.visibility }
            : ctx;
          visit(w, kid, kidCtx, insideError, prev);
          prev = kid;
        }
        return;
      }
      if (type === "apply_expression") {
        const fn = field(node, "function");
        const fnText = fn !== null ? dottedText(fn) : null;
        if (fnText === "import") {
          const arg = field(node, "argument");
          const spec = arg !== null ? (stringValue(arg) ?? dottedText(arg)) : null;
          pushStmt({
            kind: "import", specifier: spec, bindings: [], declaredNames: [],
            isNamespace: false, isSideEffect: true, partial: spec === null, targetKind: "file",
          });
        } else {
          pushCall(fnText);
        }
        visitKids(ctx);
        return;
      }
      break;
    }
    case "pascal": {
      if (type === "unit" || type === "program") {
        const mod = kids(node).find((k) => k.type === "moduleName");
        const name = mod !== undefined ? idText(mod) : null;
        pushDecl(name, "module", ctx);
        pushStmt({
          kind: "package", specifier: name, bindings: [],
          declaredNames: name !== null ? [name] : [], isNamespace: false,
          isSideEffect: true, partial: name === null, targetKind: "package",
        });
        visitKids(childCtxFor(name, "module"));
        return;
      }
      if (type === "declUses") {
        for (const kid of kids(node)) {
          if (kid.type !== "moduleName") continue;
          const nm = idText(kid);
          if (nm === null) continue;
          pushStmt({
            kind: "use", specifier: nm,
            bindings: [binding(nm, nm, "named", { start: w.utf16ByByte[kid.startIndex] ?? rng.start, end: w.utf16ByByte[kid.endIndex] ?? rng.end })],
            declaredNames: [], isNamespace: false, isSideEffect: false,
            partial: false, targetKind: "module",
          });
        }
        return;
      }
      if (type === "declSection") {
        const visKid = allKids(node).find((k) => ["kPublic", "kPrivate", "kProtected", "kPublished", "kStrict"].includes(k.type));
        const vis = visKid !== undefined ? visKid.text.toLowerCase() : ctx.visibility;
        let prev: WasmNodeLike | null = null;
        for (const kid of kids(node)) { visit(w, kid, { ...ctx, visibility: vis }, insideError, prev); prev = kid; }
        return;
      }
      if (type === "declType") {
        const name = idText(field(node, "name"));
        const typeNode = field(node, "type");
        let kind = "type-alias";
        if (typeNode !== null) {
          const kw = allKids(typeNode).find((k) => /^k[A-Z]/.test(k.type));
          const kwText = (kw?.text ?? "").toLowerCase();
          kind = kwText.includes("record") ? "record"
            : kwText.includes("interface") ? "interface"
            : kwText.includes("class") || kwText.includes("object") ? "class" : "type-alias";
          if (typeNode.type === "declClass") {
            const inner = allKids(typeNode).find((k) => /^k[A-Z]/.test(k.type));
            const it = (inner?.text ?? "").toLowerCase();
            kind = it.includes("record") ? "record" : it.includes("interface") ? "interface" : it.includes("class") || it.includes("object") ? "class" : kind;
          }
        }
        pushDecl(name, kind, ctx);
        visitKids(childCtxFor(name, kind));
        return;
      }
      if (type === "declProc") {
        const nameNode = field(node, "name");
        let name: string | null = null;
        let enclosing = ctx.enclosingName;
        if (nameNode !== null) {
          if (nameNode.type === "genericDot") {
            const lhs = idText(field(nameNode, "lhs"));
            const rhs = idText(field(nameNode, "rhs"));
            name = rhs;
            if (lhs !== null) enclosing = lhs;
          } else {
            name = idText(nameNode);
          }
        }
        const procKind = /procedure/i.test(node.text.slice(0, 40)) ? "function" : "function";
        const effectiveCtx: WalkCtx = { ...ctx, enclosingName: enclosing };
        pushDecl(name, procKind, effectiveCtx);
        visitKids(childCtxFor(name, procKind));
        return;
      }
      if (declTable !== undefined && declTable[type] !== undefined) {
        const kind = declTable[type] as string;
        pushDecl(nameFrom(node, ["name"]), kind, ctx);
        visitKids(childCtxFor(nameFrom(node, ["name"]), kind));
        return;
      }
      if (type === "exprCall") {
        pushCall(dottedText(field(node, "entity") ?? kids(node)[0] ?? null));
        visitKids(ctx);
        return;
      }
      break;
    }
    case "r": {
      if (type === "binary_operator") {
        const lhs = field(node, "lhs");
        const rhs = field(node, "rhs");
        const nm = lhs !== null ? idText(lhs) : null;
        if (nm !== null && rhs !== null && rhs.type === "function_definition") {
          pushDecl(nm, "function", ctx);
          visit(w, rhs, childCtxFor(nm, "function"), insideError, lhs);
          return;
        }
        if (nm !== null && rhs !== null) pushDecl(nm, "variable", ctx);
        visitKids(ctx);
        return;
      }
      if (type === "call") {
        const fnText = dottedText(field(node, "function") ?? kids(node)[0] ?? null);
        const argsNode = field(node, "arguments");
        const firstArg = argsNode !== null ? (kids(argsNode).find((k) => k.type === "argument") ?? null) : null;
        const argValue = firstArg !== null ? (field(firstArg, "value") ?? kids(firstArg)[0] ?? null) : null;
        if (fnText === "library" || fnText === "require") {
          const spec = argValue !== null ? (stringValue(argValue) ?? idText(argValue) ?? dottedText(argValue)) : null;
          pushStmt({
            kind: "import", specifier: spec,
            bindings: spec !== null ? [binding(spec, spec, "namespace")] : [],
            declaredNames: [], isNamespace: true, isSideEffect: spec === null,
            partial: spec === null, targetKind: "package",
          });
        } else if (fnText === "source") {
          const spec = argValue !== null ? stringValue(argValue) : null;
          pushStmt({
            kind: "source", specifier: spec, bindings: [], declaredNames: [],
            isNamespace: false, isSideEffect: true, partial: spec === null, targetKind: "file",
          });
        }
        pushCall(fnText);
        visitKids(ctx);
        return;
      }
      break;
    }
    case "terraform": {
      if (type === "block") {
        const named = kids(node);
        const head = named.find((k) => k.type === "identifier");
        const headText = head !== undefined ? head.text.trim() : "";
        const labels: string[] = [];
        let sourceSpec: string | null = null;
        for (const kid of named) {
          if (kid.type === "string_lit") {
            const v = stringValue(kid);
            if (v !== null) labels.push(v);
          }
          if (kid.type === "body") {
            for (const attr of kids(kid)) {
              if (attr.type !== "attribute") continue;
              const attrName = kids(attr).find((k) => k.type === "identifier")?.text.trim();
              if (attrName !== "source") continue;
              const expr = kids(attr).find((k) => k.type === "expression");
              const lit = expr !== undefined ? kids(expr).find((k) => k.type === "literal_value") : undefined;
              if (lit !== undefined) {
                const strLit = kids(lit).find((k) => k.type === "string_lit");
                if (strLit !== undefined) sourceSpec = stringValue(strLit);
              }
            }
          }
        }
        const label0 = labels[0] ?? null;
        const label1 = labels[1] ?? null;
        switch (headText) {
          case "variable": pushDecl(label0, "variable", ctx); break;
          case "output": pushDecl(label0, "property", ctx); break;
          case "module": pushDecl(label0, "module", ctx); break;
          case "provider": pushDecl(label0, "namespace", ctx); break;
          case "locals": pushDecl("locals", "namespace", ctx); break;
          case "resource": case "data": pushDecl(label1 ?? label0, "variable", ctx); break;
          default: break;
        }
        if (headText === "module" && sourceSpec !== null) {
          pushStmt({
            kind: "source", specifier: sourceSpec, bindings: [], declaredNames: [],
            isNamespace: false, isSideEffect: true, partial: false, targetKind: "file",
          });
        }
        visitKids(ctx);
        return;
      }
      if (type === "function_call") {
        pushCall(dottedText(kids(node)[0] ?? null));
        visitKids(ctx);
        return;
      }
      {
        // Traversal reference shape (probed): `variable_expr + get_attr+`
        // as direct siblings under their parent (expression, binary_operation,
        // conditional, ...), e.g. `var.aws_region`, `var.create_bucket && x`.
        // Scanning every node's direct kids catches traversals nested inside
        // binary/conditional operations exactly once (at their parent);
        // a bare `variable_expr` with no get_attr is a plain name, not a
        // traversal, and stays unclaimed.
        const named = allKids(node).filter((k) => k.isNamed);
        for (let i = 0; i < named.length; i += 1) {
          const head = named[i] as WasmNodeLike;
          if (head.type !== "variable_expr") continue;
          const parts = [head.text.trim()];
          let j = i + 1;
          while (j < named.length && (named[j] as WasmNodeLike).type === "get_attr") {
            const ga = named[j] as WasmNodeLike;
            const tail = idText(kids(ga)[0] ?? null) ?? ga.text.replace(/^\./, "").trim();
            if (tail !== "") parts.push(tail);
            j += 1;
          }
          if (parts.length > 1) {
            const lastGa = named[j - 1] as WasmNodeLike;
            pushCall(parts.join("."), "call", { start: rangeOf(head).start, end: rangeOf(lastGa).end });
          }
          i = j - 1;
        }
        if (type === "expression" || type === "binary_operation" || type === "operation") {
          visitKids(ctx);
          return;
        }
      }
      break;
    }
    case "vbnet": {
      if (type === "imports_statement") {
        const ns = field(node, "namespace") ?? kids(node).find((k) => k.type === "simple_name");
        const spec = ns !== undefined && ns !== null ? dottedText(ns) : null;
        const last = spec !== null ? (spec.split(".").pop() as string) : null;
        pushStmt({
          kind: "import", specifier: spec,
          bindings: last !== null ? [binding(last, last, "named")] : [],
          declaredNames: [], isNamespace: false, isSideEffect: last === null,
          partial: spec === null, targetKind: "namespace",
        });
        return;
      }
      if (type === "variable_declarator") {
        pushDecl(nameFrom(node, ["name"]), "variable", ctx);
        visitKids(ctx);
        return;
      }
      if (declTable !== undefined && declTable[type] !== undefined) {
        let kind = declTable[type] as string;
        const name = nameFrom(node, ["name"]);
        if (type === "method_declaration" && ctx.enclosingKind === "type") kind = "method";
        pushDecl(name, kind, ctx);
        visitKids(childCtxFor(name, kind));
        return;
      }
      if (type === "invocation_expression") {
        pushCall(dottedText(field(node, "function") ?? kids(node)[0] ?? null));
        visitKids(ctx);
        return;
      }
      if (type === "array_access_expression") {
        // VBNet quirk (probed): EVERY parenthesized invocation parses as
        // array_access_expression in this grammar build, member calls
        // included (`calculator.Add(5, 3)` in assignment position is
        // array_access -> member_access_expression + args). A dotted
        // (member-access) array is a method invocation in value position;
        // a plain identifier array stays an index/call ambiguity handled
        // only at statement position by the shared fallthrough below.
        const arr = field(node, "array");
        if (arr !== null && arr.type === "member_access_expression") {
          pushCall(dottedText(arr));
        }
        visitKids(ctx);
        return;
      }
      break;
    }
    default:
      break;
  }

  // VBNet quirk: statement-position `Name(args)` parses as array access in
  // this grammar build; emit it as a call only directly under a statement or
  // return (real VB indexing in value position stays unclaimed).

  if (lang === "vbnet" && (type === "expression_statement" || type === "return_statement")) {
    for (const kid of kids(node)) {
      if (kid.type === "array_access_expression") {
        const arr = field(kid, "array");
        // Member-access arrays are handled in the vbnet case above; the
        // statement-position hack here covers only plain-identifier arrays.
        if (arr !== null && arr.type !== "member_access_expression" && !insideError) {
          const calleeText = dottedText(arr);
          if (calleeText !== null && w.calls.length < w.maxFacts) {
            const { base, property } = calleeParts(calleeText);
            w.calls.push({
              kind: "call", calleeText, calleeBaseName: base, calleePropertyName: property,
              enclosingName: ctx.enclosingName,
              start: w.utf16ByByte[arr.startIndex] ?? 0, end: w.utf16ByByte[arr.endIndex] ?? 0,
            });
            if (!w.limitReasons.includes("vbnet-call")) {
              w.limitReasons.push("vbnet-call: statement-position parenthesized access is parsed as array access by this grammar build and emitted as a call; genuine VB array indexing in statement position may false-positive");
            }
          }
        }
      }
    }
  }

  // Cases that consumed this node returned above; reaching here means the
  // node fell through its language case unhandled — visit children once.
  visitKids(ctx);
}

/**
 * Synchronously extracts raw AST facts for `grammar` from `source`, or null
 * when the grammar is not loaded (caller must `ensureWasmGrammar` first).
 * Results are content-cache scoped (see module header); trees are released.
 */
export function extractWasmSyntaxFacts(
  grammar: string,
  source: string,
  options: WasmExtractOptions = {},
): WasmExtractResult | null {
  const loaded = loadedGrammars.get(grammar);
  if (loaded === undefined) return null;
  const maxFacts = options.maxFactsPerKind ?? 1000;
  const scope = options.cacheScope ?? "";
  const stats = statsFor(scope);
  let cache = scopeCaches.get(scope);
  if (cache === undefined) {
    cache = new Map();
    scopeCaches.set(scope, cache);
    while (scopeCaches.size > MAX_WASM_CACHE_SCOPES) {
      const oldest = scopeCaches.keys().next().value as string;
      if (oldest === scope) break;
      scopeCaches.delete(oldest);
      scopeStatsMap.delete(oldest);
    }
  }
  const key = `${grammar}${createHash("sha256").update(source).digest("hex")}${WASM_EXTRACTOR_VERSION}${String(maxFacts)}`;
  const hit = cache.get(key);
  if (hit !== undefined) {
    stats.cacheHits++;
    return hit;
  }
  stats.cacheMisses++;
  const started = Date.now();
  let tree: { rootNode: WasmNodeLike; delete(): void } | null;
  try {
    tree = loaded.parser.parse(source);
  } catch {
    return null;
  }
  if (tree === null) return null;
  const walker: Walker = {
    grammar, source, utf16ByByte: utf16ByByteIndex(source),
    statements: [], declarations: [], calls: [], errors: [], limitReasons: [],
    truncated: false, missingNoted: false, maxFacts, handledRequires: new Set(),
  };
  try {
    visit(walker, tree.rootNode, { enclosingName: null, enclosingKind: null, visibility: null }, false, null);
  } finally {
    try { tree.delete(); } catch { /* tree already released */ }
  }
  stats.parses++;
  stats.parseMs += Date.now() - started;
  const byStart = (a: { start: number }, b: { start: number }): number => a.start - b.start;
  const result: WasmExtractResult = {
    statements: [...walker.statements].sort(byStart),
    declarations: [...walker.declarations].sort(byStart),
    calls: [...walker.calls].sort(byStart),
    errors: walker.errors,
    limitReasons: walker.limitReasons,
    truncated: walker.truncated,
  };
  cache.set(key, result);
  while (cache.size > DEFAULT_CACHE_CAP_PER_SCOPE) {
    const oldest = cache.keys().next().value as string;
    cache.delete(oldest);
  }
  stats.entries = cache.size;
  return result;
}
