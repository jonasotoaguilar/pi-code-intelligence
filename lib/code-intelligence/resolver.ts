/**
 * CIE JS/TS module + binding resolver (T4, S2-S3): first pure syntactic/config slice.
 *
 * Resolves import/export specifiers and binding origins over a SUPPLIED in-memory
 * workspace snapshot (path -> content) plus syntax facts from `syntax.ts`. There is
 * no filesystem, shell, network, or Node/TypeScript-compiler module resolution here:
 * `typescript` 7.0.2 ships no classic compiler API and must not be imported at
 * runtime for this slice, so every edge is labelled honestly:
 * - files reached through config (relative probing, package.json exports/main/module,
 *   `__vitest_source__`, simple tsconfig paths/baseUrl) carry `resolved-config`;
 * - origins proven inside one file by syntax facts alone carry `verified-syntax`;
 * - anything missing, ambiguous, cyclic, unsupported or outside the snapshot is a
 *   typed `unresolved`/`ambiguous`/`invalid`/`external` result with a stable reason
 *   and limits — this module never throws for resolution conditions and never
 *   guesses between two plausible targets.
 *
 * Known limits (also surfaced via `graph.limits`): dynamic `import()` specifiers are
 * not resolved; tsconfig `extends` is not followed and only simple single-wildcard
 * `paths`/`baseUrl` from the nearest applicable config are honoured; package
 * conditions default to `import`/`default`/`require` (`types` is a last resort);
 * external packages absent from the snapshot are `package-not-found`, never fetched.
 */

import {
  extractSyntaxFactsFromSource,
  loadDefaultSyntaxBackend,
  syntaxGrammarForPath,
  type SyntaxAstBackend,
  type SyntaxBackendLoader,
  type SyntaxBinding,
  type SyntaxDeclaration,
  type SyntaxFileFacts,
  type SyntaxRange,
  type SyntaxStatementFact,
} from "./syntax.ts";

/** Confidence labels emitted by this slice, most- to least-proven. */
export type ResolverConfidence = "verified-syntax" | "resolved-config" | "textual-candidate" | "unresolved";

/** Extensions probed, in preference order, for extensionless specifiers. */
export const RESOLVER_SOURCE_EXTENSIONS: readonly string[] = Object.freeze([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json",
]);

/** Package-export conditions active by default (`types` handled as last resort). */
export const DEFAULT_RESOLVER_CONDITIONS: readonly string[] = Object.freeze(["import", "default", "require"]);

export const RESOLVER_DYNAMIC_IMPORT_LIMIT =
  "dynamic import() specifiers are not resolved in this slice";
export const RESOLVER_TSCONFIG_LIMIT =
  "tsconfig/jsconfig: only simple paths/baseUrl from the nearest applicable config are honoured; extends is not followed";

const JS_FAMILY_EXTENSIONS: ReadonlySet<string> = new Set([".js", ".jsx", ".mjs", ".cjs"]);
const TS_SWAP_EXTENSIONS: readonly string[] = [".ts", ".tsx", ".mts", ".cts"];
const CONDITION_VITEST_SOURCE = "__vitest_source__";
const MAX_PATH_LENGTH = 4096;

const NODE_BUILTINS: ReadonlySet<string> = new Set([
  "assert", "buffer", "child_process", "crypto", "events", "fs", "http", "https",
  "module", "net", "os", "path", "perf_hooks", "process", "readline", "stream",
  "test", "timers", "url", "util", "worker_threads", "zlib",
]);

export interface ResolverFileInput {
  readonly path: string;
  readonly content: string;
}

export type ResolverSnapshot =
  | ReadonlyMap<string, string>
  | readonly ResolverFileInput[];

export interface ResolverFactInput {
  /** Per-file precomputed syntax facts, keyed by (normalizable) workspace path. */
  readonly syntaxFacts?: ReadonlyMap<string, SyntaxFileFacts> | readonly SyntaxFileFacts[];
  readonly backend?: SyntaxAstBackend;
  readonly loadBackend?: SyntaxBackendLoader;
}

export interface ResolverOptions {
  /** Active package-export conditions. Defaults to import/default/require. */
  readonly conditions?: readonly string[];
  /** Prefer `__vitest_source__` targets over dist/exports targets. Defaults to true. */
  readonly preferVitestSource?: boolean;
  /** Max re-export/star chain hops before a typed `chain-too-deep` result. */
  readonly maxChainDepth?: number;
  /** Snapshot files processed (sorted order) before a truncation limit is recorded. */
  readonly maxFiles?: number;
}

export type ModuleResolutionStatus = "resolved" | "unresolved" | "ambiguous" | "invalid" | "external";

export interface ModuleResolution {
  readonly specifier: string;
  readonly fromFile: string | null;
  readonly status: ModuleResolutionStatus;
  /** Stable machine reason for non-resolved results (and some resolved paths). */
  readonly reason?: string;
  readonly confidence: ResolverConfidence;
  readonly via?:
    | "relative"
    | "package"
    | "package-self-reference"
    | "vitest-source"
    | "tsconfig-paths"
    | "base-url"
    | "builtin"
    | "external";
  readonly targetFile?: string;
  readonly packageName?: string;
  readonly subpath?: string;
  readonly packageJsonPath?: string;
  readonly matchedExportKey?: string;
  readonly matchedCondition?: string;
  /** Existing candidate files when ambiguous (or probed preference order otherwise). */
  readonly candidates?: readonly string[];
  readonly limits: readonly string[];
}

export interface DeclarationRef {
  readonly file: string;
  readonly name: string | null;
  readonly kind: SyntaxDeclaration["kind"];
  readonly range: SyntaxRange;
  readonly signature: string;
  readonly exported: boolean;
  readonly isDefault: boolean;
}

export type BindingOriginKind = "named" | "default" | "namespace" | "declaration" | "json";

export interface BindingOrigin {
  readonly file: string;
  /** Original declaration/exported name at the origin file; null for anonymous defaults, "*" for namespaces. */
  readonly name: string | null;
  /** Exported name under which the origin file exposes this binding, when known. */
  readonly exportedName?: string;
  readonly kind: BindingOriginKind;
}

export interface ProvenanceStep {
  readonly file: string;
  readonly via:
    | "declaration"
    | "local-export"
    | "default-export"
    | "import"
    | "re-export"
    | "star-re-export"
    | "namespace-re-export"
    | "json-module";
  readonly specifier?: string;
  readonly targetFile?: string;
  readonly sourceName?: string | null;
  readonly localName?: string | null;
  readonly exportedName?: string | null;
  readonly isTypeOnly: boolean;
  readonly statementText?: string;
  readonly statementRange?: SyntaxRange;
}

export type BindingTraceStatus = "resolved" | "unresolved" | "ambiguous";

export interface BindingResolution {
  readonly status: BindingTraceStatus;
  readonly confidence: ResolverConfidence;
  readonly reason?: string;
  /** File the query started from (importing file for resolveBinding, exporting file for traceExport). */
  readonly file: string;
  /** Local name (resolveBinding) or exported name (traceExport) queried. */
  readonly name: string;
  readonly origin?: BindingOrigin;
  readonly declaration?: DeclarationRef;
  readonly chain: readonly ProvenanceStep[];
  readonly isTypeOnly: boolean;
  readonly limits: readonly string[];
}

export interface ImporterEntry {
  readonly importerFile: string;
  readonly localName: string | null;
  readonly sourceName: string | null;
  readonly specifier: string;
  readonly via: "direct" | "re-export";
  readonly isTypeOnly: boolean;
  readonly confidence: ResolverConfidence;
  readonly resolution: ModuleResolution;
  readonly statementText?: string;
  readonly statementRange?: SyntaxRange;
  readonly chain: readonly ProvenanceStep[];
}

export interface CallerEntry {
  readonly file: string;
  readonly localName: string;
  readonly calleeText: string;
  readonly calleeKind: "call" | "new" | "tagged-template";
  readonly enclosingName: string | null;
  readonly range: SyntaxRange;
  readonly via: "direct" | "re-export";
  readonly confidence: ResolverConfidence;
  readonly specifier: string;
  readonly chain: readonly ProvenanceStep[];
}

export interface ExportEntry {
  readonly file: string;
  readonly exportedName: string;
  readonly sourceName: string | null;
  readonly localName: string | null;
  readonly isTypeOnly: boolean;
  readonly isReExport: boolean;
  readonly status: BindingTraceStatus;
  readonly confidence: ResolverConfidence;
  readonly reason?: string;
  readonly origin?: BindingOrigin;
  readonly declaration?: DeclarationRef;
  readonly chain: readonly ProvenanceStep[];
  readonly statementText?: string;
  readonly statementRange?: SyntaxRange;
}

export interface UnresolvedEntry {
  readonly file: string;
  readonly kind: "import" | "export" | "re-export" | "star" | "package-json" | "binding";
  readonly specifier: string | null;
  readonly sourceName: string | null;
  readonly localName: string | null;
  readonly exportedName: string | null;
  readonly status: "unresolved" | "ambiguous";
  readonly reason: string;
  readonly confidence: "unresolved";
  readonly statementText?: string;
  readonly statementRange?: SyntaxRange;
}

export interface ImporterQueryOptions {
  /** Type-only imports are excluded unless this is true. Defaults to false. */
  readonly includeTypeOnly?: boolean;
}

export interface ResolverGraph {
  /** Normalized workspace paths present in the snapshot, sorted. */
  readonly files: readonly string[];
  /** Snapshot entries refused or de-duplicated during normalization. */
  readonly invalidPaths: readonly { readonly path: string; readonly reason: string }[];
  /** Explicit slice limits (dynamic imports, tsconfig scope, parse gaps, ...). */
  readonly limits: readonly string[];
  /** Every import/export whose module or binding could not be resolved, sorted. */
  readonly unresolved: readonly UnresolvedEntry[];
  resolveModule(fromFile: string | null, specifier: string): ModuleResolution;
  /** Package-specifier lookup (workspace or node_modules package in the snapshot). */
  lookupPackageExport(specifier: string, fromFile?: string | null): ModuleResolution;
  packages(): readonly { readonly name: string; readonly packageJsonPath: string; readonly directory: string }[];
  fileInfo(file: string): { readonly path: string; readonly parseStatus: SyntaxFileFacts["parseStatus"]; readonly grammar: string | null } | undefined;
  resolveBinding(file: string, localName: string): BindingResolution;
  traceExport(file: string, exportedName: string): BindingResolution;
  listExports(file: string): ExportEntry[];
  importersOfFile(targetFile: string, options?: ImporterQueryOptions): { readonly direct: ImporterEntry[]; readonly viaReexport: ImporterEntry[] };
  importersOfBinding(targetFile: string, exportedName: string, options?: ImporterQueryOptions): { readonly direct: ImporterEntry[]; readonly viaReexport: ImporterEntry[] };
  callersOfBinding(targetFile: string, exportedName: string, options?: ImporterQueryOptions): CallerEntry[];
  findExporters(targetFile: string, exportedName?: string): ExportEntry[];
}

/** Normalizes a workspace-relative POSIX path; null forabsolute/drive/backslash/escaping/empty input. */
export function normalizeWorkspacePath(path: string): string | null {
  return normalizePosixPath(path);
}

function normalizePosixPath(path: string): string | null {
  if (typeof path !== "string" || path.length === 0 || path.length > MAX_PATH_LENGTH) return null;
  if (path.startsWith("/") || path.startsWith("\\") || /^[a-zA-Z]:/.test(path)) return null;
  for (const ch of path) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || ch === "\\") return null;
  }
  if (path.endsWith("/")) return null;
  const out: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return out.length === 0 ? null : out.join("/");
}

/** Join + normalize without rejecting a resulting empty (root) path; null on workspace escape. */
function joinPosix(base: string, rel: string): string | null {
  const combined = base === "" ? rel : `${base}/${rel}`;
  if (combined === "" || combined === ".") return "";
  let normalized = "";
  {
    const out: string[] = [];
    for (const seg of combined.split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") {
        if (out.length === 0) return null;
        out.pop();
        continue;
      }
      out.push(seg);
    }
    normalized = out.join("/");
  }
  return normalized;
}

function dirnamePosix(path: string): string {
  const at = path.lastIndexOf("/");
  return at === -1 ? "" : path.slice(0, at);
}

function basenamePosix(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function extensionOf(path: string): string {
  const base = basenamePosix(path);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot).toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Minimal JSONC tolerance for tsconfig: strip // and block comments plus trailing commas outside strings. */
function parseJsonc(content: string): unknown {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i] as string;
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === "/" && content[i + 1] === "/") {
      while (i < content.length && content[i] !== "\n") i += 1;
      out += "\n";
      continue;
    }
    if (ch === "/" && content[i + 1] === "*") {
      i += 2;
      while (i < content.length && !(content[i] === "*" && content[i + 1] === "/")) i += 1;
      i += 1;
      out += " ";
      continue;
    }
    out += ch;
  }
  // Trailing commas before } or ] outside strings.
  let cleaned = "";
  inString = false; escaped = false;
  for (let i = 0; i < out.length; i += 1) {
    const ch = out[i] as string;
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; cleaned += ch; continue; }
    if (ch === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j] as string)) j += 1;
      if (out[j] === "}" || out[j] === "]") continue;
    }
    cleaned += ch;
  }
  return JSON.parse(cleaned) as unknown;
}

interface PkgRecord {
  readonly dir: string;
  readonly packageJsonPath: string;
  readonly manifest: Record<string, unknown> | null; // null when unparseable
  readonly name: string | null;
}

interface TsconfigRecord {
  readonly dir: string;
  readonly path: string;
  readonly paths: Readonly<Record<string, readonly string[]>>;
  /** Directory that `paths`/bare specifiers resolve against (baseUrl-resolved), or null. */
  readonly baseDir: string | null;
  readonly hasBaseUrl: boolean;
}

interface ExportRecord {
  readonly exportedName: string | null;
  readonly kind: "local" | "declaration" | "default-declaration" | "re-export" | "star" | "namespace-re-export";
  readonly sourceName: string | null;
  readonly localName: string | null;
  readonly specifier: string | null;
  readonly stmt: SyntaxStatementFact;
  readonly binding?: SyntaxBinding;
  readonly isTypeOnly: boolean;
}

interface FileGraph {
  readonly path: string;
  readonly content: string;
  readonly facts: SyntaxFileFacts;
  readonly declsByName: Map<string, SyntaxDeclaration[]>;
  readonly importBindingsByLocal: Map<string, readonly (SyntaxBinding & { readonly stmt: SyntaxStatementFact })[]>;
  readonly exportsByName: Map<string, ExportRecord[]>;
  readonly starExports: ExportRecord[];
}

interface TraceInternal {
  readonly status: BindingTraceStatus;
  readonly reason?: string;
  readonly origin?: BindingOrigin;
  readonly declaration?: DeclarationRef;
  readonly chain: ProvenanceStep[];
  readonly limits: readonly string[];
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

function declarationRef(file: string, decl: SyntaxDeclaration): DeclarationRef {
  return {
    file,
    name: decl.name,
    kind: decl.kind,
    range: decl.range,
    signature: decl.signature,
    exported: decl.exported,
    isDefault: decl.isDefault,
  };
}

function stepFrom(
  file: string,
  via: ProvenanceStep["via"],
  extra: Partial<ProvenanceStep> = {},
): ProvenanceStep {
  return { file, via, isTypeOnly: false, ...extra };
}

function stmtStep(file: string, via: ProvenanceStep["via"], stmt: SyntaxStatementFact, extra: Partial<ProvenanceStep> = {}): ProvenanceStep {
  return stepFrom(file, via, {
    statementText: stmt.text,
    statementRange: stmt.range,
    specifier: stmt.specifier ?? undefined,
    isTypeOnly: stmt.isTypeOnly,
    ...extra,
  });
}

/**
 * Builds a resolver graph synchronously from a snapshot plus precomputed syntax
 * facts. Files without supplied facts get an explicit `grammar-unavailable` record
 * (their imports simply stay unresolved with that limit noted).
 */
export function createResolverGraph(
  snapshot: ResolverSnapshot,
  syntaxFacts?: ReadonlyMap<string, SyntaxFileFacts> | readonly SyntaxFileFacts[],
  options: ResolverOptions = {},
): ResolverGraph {
  const conditions = options.conditions ?? DEFAULT_RESOLVER_CONDITIONS;
  const activeConditions: ReadonlySet<string> = new Set(conditions);
  const preferVitestSource = options.preferVitestSource ?? true;
  const maxChainDepth = Math.max(1, Math.floor(options.maxChainDepth ?? 32));
  const maxFiles = Math.max(0, Math.floor(options.maxFiles ?? 5000));

  const limits: string[] = [RESOLVER_DYNAMIC_IMPORT_LIMIT];
  const noteLimit = (limit: string): void => {
    if (!limits.includes(limit)) limits.push(limit);
  };

  // ---- snapshot normalization -------------------------------------------------
  const inputs: ResolverFileInput[] =
    snapshot instanceof Map
      ? [...(snapshot as ReadonlyMap<string, string>).entries()].map(([path, content]) => ({ path, content }))
      : [...(snapshot as readonly ResolverFileInput[])];
  const invalidPaths: { path: string; reason: string }[] = [];
  const contentByPath = new Map<string, string>();
  for (const input of inputs) {
    const normalized = normalizeWorkspacePath(input.path);
    if (normalized === null) {
      invalidPaths.push({ path: input.path, reason: "invalid-path" });
      continue;
    }
    if (typeof input.content !== "string") {
      invalidPaths.push({ path: input.path, reason: "invalid-content" });
      continue;
    }
    if (contentByPath.has(normalized)) {
      invalidPaths.push({ path: input.path, reason: `duplicate-path: ${normalized}` });
      continue;
    }
    contentByPath.set(normalized, input.content);
  }
  const sortedPaths = [...contentByPath.keys()].sort();
  const keptPaths = sortedPaths.slice(0, maxFiles);
  if (sortedPaths.length > keptPaths.length) {
    noteLimit(`snapshot truncated to ${maxFiles} files (of ${sortedPaths.length}) by maxFiles`);
  }
  const fileSet: ReadonlySet<string> = new Set(keptPaths);

  // ---- syntax facts ------------------------------------------------------------
  const factsByPath = new Map<string, SyntaxFileFacts>();
  if (syntaxFacts !== undefined) {
    const list: readonly SyntaxFileFacts[] =
      syntaxFacts instanceof Map
        ? [...(syntaxFacts as ReadonlyMap<string, SyntaxFileFacts>).values()]
        : (syntaxFacts as readonly SyntaxFileFacts[]);
    for (const facts of list) {
      const key = normalizeWorkspacePath(facts.path) ?? facts.path;
      if (!factsByPath.has(key)) factsByPath.set(key, facts);
    }
  }

  // ---- package.json index -------------------------------------------------------
  const pkgByDir = new Map<string, PkgRecord>();
  const pkgsByName = new Map<string, PkgRecord[]>();
  const invalidPackageJsonPaths: string[] = [];
  for (const path of keptPaths) {
    if (basenamePosix(path) !== "package.json") continue;
    const dir = dirnamePosix(path);
    let manifest: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(contentByPath.get(path) as string) as unknown;
      if (isRecord(parsed)) manifest = parsed;
    } catch { /* recorded below */ }
    const name = manifest !== null && typeof manifest["name"] === "string" && (manifest["name"] as string).length > 0
      ? (manifest["name"] as string)
      : null;
    const record: PkgRecord = { dir, packageJsonPath: path, manifest, name };
    if (!pkgByDir.has(dir)) pkgByDir.set(dir, record);
    if (manifest === null) {
      invalidPackageJsonPaths.push(path);
      noteLimit(`invalid package.json at ${path}; its declarations are unavailable`);
    } else if (name !== null) {
      const bucket = pkgsByName.get(name) ?? [];
      bucket.push(record);
      pkgsByName.set(name, bucket);
    }
  }
  for (const bucket of pkgsByName.values()) bucket.sort((a, b) => a.packageJsonPath.localeCompare(b.packageJsonPath));

  // ---- tsconfig/jsconfig index --------------------------------------------------
  const tsconfigs: TsconfigRecord[] = [];
  let sawTsconfigPaths = false;
  for (const path of keptPaths) {
    const base = basenamePosix(path);
    if (base !== "tsconfig.json" && base !== "jsconfig.json") continue;
    const dir = dirnamePosix(path);
    let parsed: unknown;
    try {
      parsed = parseJsonc(contentByPath.get(path) as string);
    } catch {
      noteLimit(`unparseable ${path}; its paths/baseUrl are ignored`);
      continue;
    }
    const compilerOptions = isRecord(parsed) && isRecord(parsed["compilerOptions"]) ? parsed["compilerOptions"] : {};
    const paths: Record<string, readonly string[]> = {};
    if (isRecord(compilerOptions["paths"])) {
      for (const [pattern, targets] of Object.entries(compilerOptions["paths"] as Record<string, unknown>)) {
        const list = typeof targets === "string" ? [targets] : targets;
        if (Array.isArray(list) && list.every((t) => typeof t === "string")) {
          paths[pattern] = list as string[];
          sawTsconfigPaths = true;
        } else {
          noteLimit(`tsconfig paths pattern "${pattern}" in ${path} is not a string array; ignored`);
        }
      }
    }
    let baseDir: string | null = null;
    let hasBaseUrl = false;
    if (typeof compilerOptions["baseUrl"] === "string" && (compilerOptions["baseUrl"] as string).length > 0) {
      hasBaseUrl = true;
      baseDir = joinPosix(dir, compilerOptions["baseUrl"] as string);
      if (baseDir === null) noteLimit(`baseUrl in ${path} escapes the workspace; ignored`);
    }
    tsconfigs.push({ dir, path, paths, baseDir, hasBaseUrl });
  }
  tsconfigs.sort((a, b) => a.path.localeCompare(b.path));
  if (tsconfigs.length > 0 || sawTsconfigPaths) noteLimit(RESOLVER_TSCONFIG_LIMIT);

  // ---- file graphs ---------------------------------------------------------------
  const fileGraphs = new Map<string, FileGraph>();
  for (const path of keptPaths) {
    const content = contentByPath.get(path) as string;
    const facts = factsByPath.get(path) ?? emptyFacts(path, "grammar-unavailable", `grammar-unavailable: no syntax facts supplied for "${path}"`);
    if (facts.parseStatus !== "ok" && syntaxGrammarForPath(path) !== null) {
      noteLimit(`syntax facts for ${path} are ${facts.parseStatus}; its statements may be partial`);
    }
    const declsByName = new Map<string, SyntaxDeclaration[]>();
    for (const decl of facts.declarations) {
      if (decl.name === null) continue;
      const bucket = declsByName.get(decl.name) ?? [];
      bucket.push(decl);
      declsByName.set(decl.name, bucket);
    }
    const importBindingsByLocal = new Map<string, (SyntaxBinding & { stmt: SyntaxStatementFact })[]>();
    for (const stmt of facts.imports) {
      for (const binding of stmt.bindings) {
        if (binding.localName === null) continue;
        const bucket = importBindingsByLocal.get(binding.localName) ?? [];
        bucket.push({ ...binding, stmt });
        importBindingsByLocal.set(binding.localName, bucket);
      }
    }
    const exportsByName = new Map<string, ExportRecord[]>();
    const starExports: ExportRecord[] = [];
    const addExport = (record: ExportRecord): void => {
      if (record.exportedName === null) {
        starExports.push(record);
        return;
      }
      const bucket = exportsByName.get(record.exportedName) ?? [];
      bucket.push(record);
      exportsByName.set(record.exportedName, bucket);
    };
    // Recovery for a syntax-tier gap: the JavaScript grammar reports class names
    // as plain identifiers, so `export class Hono {}` in .js facts carries no
    // declared name and a null-named declaration. The name is recovered from the
    // complete statement text (never line fragments) and flagged in limits.
    const recoverDeclaredName = (text: string): string | null => {
      const match = /^\s*export\s+(?:default\s+)?(?:abstract\s+)?(?:class|function)\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)/.exec(text);
      return match?.[1] ?? null;
    };
    for (const stmt of facts.exports) {
      const typeOnly = stmt.isTypeOnly;
      if (stmt.isReExport && stmt.specifier !== null) {
        for (const binding of stmt.bindings) {
          if (binding.sourceName === "*" && binding.exportedName === null) {
            addExport({ exportedName: null, kind: "star", sourceName: "*", localName: null, specifier: stmt.specifier, stmt, binding, isTypeOnly: binding.isTypeOnly || typeOnly });
          } else if (binding.kind === "namespace" && binding.exportedName !== null) {
            addExport({ exportedName: binding.exportedName, kind: "namespace-re-export", sourceName: "*", localName: null, specifier: stmt.specifier, stmt, binding, isTypeOnly: binding.isTypeOnly || typeOnly });
          } else {
            addExport({ exportedName: binding.exportedName ?? binding.sourceName, kind: "re-export", sourceName: binding.sourceName, localName: null, specifier: stmt.specifier, stmt, binding, isTypeOnly: binding.isTypeOnly || typeOnly });
          }
        }
        if (stmt.bindings.length === 0) {
          addExport({ exportedName: null, kind: "star", sourceName: "*", localName: null, specifier: stmt.specifier, stmt, isTypeOnly: typeOnly });
        }
        continue;
      }
      if (!stmt.isReExport && stmt.specifier === null && !stmt.isDefault && stmt.bindings.length > 0 && stmt.targetKind === "identifier") {
        // Local export list (`export { x }`, `export { Hono as HonoBase }`):
        // syntax records the local names as declaredNames, but the binding may
        // be an imported name (the jest-matcher-utils shape) — trace it as a
        // local export so the import chain is followed, never as a declaration.
        for (const binding of stmt.bindings) {
          addExport({ exportedName: binding.exportedName ?? binding.sourceName, kind: "local", sourceName: binding.sourceName, localName: binding.localName ?? binding.sourceName, specifier: null, stmt, binding, isTypeOnly: binding.isTypeOnly || typeOnly });
        }
        continue;
      }
      if (stmt.bindings.length > 0 && stmt.declaredNames.length === 0 && !stmt.isDefault) {
        // Local export list: export { X as Y };
        for (const binding of stmt.bindings) {
          addExport({ exportedName: binding.exportedName ?? binding.sourceName, kind: "local", sourceName: binding.sourceName, localName: binding.localName ?? binding.sourceName, specifier: null, stmt, binding, isTypeOnly: binding.isTypeOnly || typeOnly });
        }
        continue;
      }
      if (stmt.isDefault) {
        const defaultBinding = stmt.bindings.find((b) => b.kind === "default");
        const recovered = stmt.declaredNames[0] ?? defaultBinding?.localName ?? recoverDeclaredName(stmt.text);
        if (recovered !== null && stmt.declaredNames[0] === undefined && defaultBinding?.localName === undefined) {
          noteLimit("some exported class/function names are recovered textually from complete statement text because syntax facts omit them (JavaScript grammar)");
        }
        const localName = recovered;
        addExport({ exportedName: "default", kind: "default-declaration", sourceName: "default", localName, specifier: null, stmt, binding: defaultBinding, isTypeOnly: typeOnly });
        continue;
      }
      if (stmt.declaredNames.length > 0) {
        for (const name of stmt.declaredNames) {
          addExport({ exportedName: name, kind: "declaration", sourceName: name, localName: name, specifier: null, stmt, isTypeOnly: typeOnly });
        }
        continue;
      }
      if (stmt.bindings.length === 0 && (stmt.targetKind === "class" || stmt.targetKind === "function")) {
        const recovered = recoverDeclaredName(stmt.text);
        if (recovered !== null) {
          noteLimit("some exported class/function names are recovered textually from complete statement text because syntax facts omit them (JavaScript grammar)");
          addExport({ exportedName: recovered, kind: "declaration", sourceName: recovered, localName: recovered, specifier: null, stmt, isTypeOnly: typeOnly });
          continue;
        }
      }
      // Remaining export bindings (e.g. local lists with declaredNames populated).
      for (const binding of stmt.bindings) {
        addExport({ exportedName: binding.exportedName ?? binding.sourceName, kind: "local", sourceName: binding.sourceName, localName: binding.localName ?? binding.sourceName, specifier: null, stmt, binding, isTypeOnly: binding.isTypeOnly || typeOnly });
      }
    }
    // Fallback: declarations syntax marked exported but no statement record above.
    for (const decl of facts.declarations) {
      if (!decl.exported || decl.name === null) continue;
      const exportedName = decl.isDefault ? "default" : decl.name;
      if (exportsByName.has(exportedName)) continue;
      const holder = facts.exports.find((s) => s.declaredNames.includes(decl.name as string)) ?? facts.exports[0];
      if (holder === undefined) continue;
      addExport({ exportedName, kind: decl.isDefault ? "default-declaration" : "declaration", sourceName: decl.name, localName: decl.name, specifier: null, stmt: holder, isTypeOnly: false });
    }
    fileGraphs.set(path, { path, content, facts, declsByName, importBindingsByLocal, exportsByName, starExports });
  }

  // ---- probing -------------------------------------------------------------------
  type Probe =
    | { readonly status: "resolved"; readonly targetFile: string; readonly candidates: readonly string[] }
    | { readonly status: "ambiguous"; readonly candidates: readonly string[] }
    | { readonly status: "missing"; readonly candidates: readonly string[] };

  function probeFileCandidates(base: string): Probe {
    const ext = extensionOf(base);
    if (ext !== "") {
      if (!RESOLVER_SOURCE_EXTENSIONS.includes(ext)) {
        return fileSet.has(base)
          ? { status: "resolved", targetFile: base, candidates: [base] }
          : { status: "missing", candidates: [] };
      }
      const stem = base.slice(0, base.length - ext.length);
      const preference: string[] = [];
      const push = (candidate: string): void => {
        if (!preference.includes(candidate)) preference.push(candidate);
      };
      if (JS_FAMILY_EXTENSIONS.has(ext)) {
        for (const swap of TS_SWAP_EXTENSIONS) push(stem + swap);
        push(base);
      } else {
        push(base);
        for (const swap of TS_SWAP_EXTENSIONS) push(stem + swap);
      }
      for (const candidateExt of RESOLVER_SOURCE_EXTENSIONS) push(stem + candidateExt);
      const existing = preference.filter((candidate) => fileSet.has(candidate));
      if (existing.length === 0) return { status: "missing", candidates: [] };
      return { status: "resolved", targetFile: existing[0] as string, candidates: existing };
    }
    const candidates: string[] = [];
    if (base !== "" && fileSet.has(base)) candidates.push(base);
    for (const candidateExt of RESOLVER_SOURCE_EXTENSIONS) {
      if (fileSet.has(base + candidateExt)) candidates.push(base + candidateExt);
    }
    if (candidates.length === 1) return { status: "resolved", targetFile: candidates[0] as string, candidates };
    if (candidates.length > 1) return { status: "ambiguous", candidates };
    return { status: "missing", candidates: [] };
  }

  function probeBase(base: string, depth: number): Probe {
    const fileProbe = probeFileCandidates(base);
    if (fileProbe.status !== "missing") return fileProbe;
    // Directory: package.json main/module/exports "." first, then index.* probing.
    const pkgPath = base === "" ? "package.json" : `${base}/package.json`;
    if (fileSet.has(pkgPath)) {
      const record = pkgByDir.get(base);
      if (record !== undefined && record.manifest !== null) {
        const target = resolvePackageEntry(record, ".");
        if (target.status === "target" && target.targetBase !== base && depth < 4) {
          const inner = probeBase(target.targetBase, depth + 1);
          if (inner.status !== "missing") return inner;
        }
      }
    }
    const indexCandidates: string[] = [];
    for (const candidateExt of RESOLVER_SOURCE_EXTENSIONS) {
      const candidate = base === "" ? `index${candidateExt}` : `${base}/index${candidateExt}`;
      if (fileSet.has(candidate)) indexCandidates.push(candidate);
    }
    if (indexCandidates.length === 1) return { status: "resolved", targetFile: indexCandidates[0] as string, candidates: indexCandidates };
    if (indexCandidates.length > 1) return { status: "ambiguous", candidates: indexCandidates };
    return { status: "missing", candidates: [] };
  }

  // ---- package.json exports --------------------------------------------------------
  interface ExportValueResult {
    readonly target?: string;
    readonly matchedCondition?: string;
    readonly unsupported?: boolean;
    readonly invalid?: boolean;
    readonly blocked?: boolean;
  }

  function resolveExportValue(value: unknown, capture: string | null): ExportValueResult {
    if (typeof value === "string") {
      return { target: capture !== null && value.includes("*") ? value.replace("*", capture) : value };
    }
    if (value === null) return { blocked: true };
    if (Array.isArray(value)) {
      let lastInvalid: ExportValueResult = {};
      for (const item of value) {
        const result = resolveExportValue(item, capture);
        if (result.target !== undefined) return result;
        if (result.invalid === true) lastInvalid = result;
      }
      return lastInvalid.invalid === true ? lastInvalid : { unsupported: true };
    }
    if (isRecord(value)) {
      if (preferVitestSource && CONDITION_VITEST_SOURCE in value) {
        const inner = resolveExportValue(value[CONDITION_VITEST_SOURCE], capture);
        if (inner.target !== undefined) return { target: inner.target, matchedCondition: CONDITION_VITEST_SOURCE };
        if (inner.invalid === true) return inner;
      }
      for (const key of Object.keys(value)) {
        if (key === CONDITION_VITEST_SOURCE || key === "types") continue;
        if (!activeConditions.has(key)) continue;
        const inner = resolveExportValue(value[key], capture);
        if (inner.target !== undefined) return { target: inner.target, matchedCondition: inner.matchedCondition ?? key };
        if (inner.invalid === true) return inner;
        if (inner.blocked === true) return { blocked: true };
      }
      if ("types" in value) {
        const inner = resolveExportValue(value["types"], capture);
        if (inner.target !== undefined) return { target: inner.target, matchedCondition: inner.matchedCondition ?? "types" };
        if (inner.invalid === true) return inner;
      }
      return { unsupported: true };
    }
    return { invalid: true };
  }

  type PackageEntry =
    | { readonly status: "target"; readonly targetBase: string; readonly matchedExportKey?: string; readonly matchedCondition?: string; readonly viaVitest?: boolean }
    | { readonly status: "unresolved"; readonly reason: string };

  function lookupSubpathMap(
    map: Record<string, unknown>,
    subpath: string,
  ): { readonly value: unknown; readonly key: string; readonly capture: string | null } | undefined {
    if (subpath in map) return { value: map[subpath], key: subpath, capture: null };
    const patterns = Object.keys(map)
      .filter((key) => key.includes("*"))
      .sort((a, b) => b.indexOf("*") - a.indexOf("*") || a.localeCompare(b));
    for (const key of patterns) {
      const star = key.indexOf("*");
      const prefix = key.slice(0, star);
      const suffix = key.slice(star + 1);
      if (subpath.startsWith(prefix) && subpath.endsWith(suffix) && subpath.length >= prefix.length + suffix.length) {
        return { value: map[key], key, capture: subpath.slice(prefix.length, subpath.length - suffix.length) };
      }
    }
    return undefined;
  }

  function resolvePackageEntry(record: PkgRecord, subpath: string): PackageEntry {
    const manifest = record.manifest;
    if (manifest === null) return { status: "unresolved", reason: "invalid-package-json" };
    const invalidPkg = (): PackageEntry => {
      noteLimit(`invalid package.json at ${record.packageJsonPath}: unsupported exports/name shape`);
      return { status: "unresolved", reason: "invalid-package-json" };
    };
    const finish = (
      target: string,
      matchedExportKey?: string,
      matchedCondition?: string,
      viaVitest?: boolean,
    ): PackageEntry => {
      if (target !== "." && !target.startsWith("./")) {
        return invalidPkg();
      }
      const joined = target === "." ? record.dir : joinPosix(record.dir, target.slice(2));
      if (joined === null) return { status: "unresolved", reason: "exports-target-outside-package" };
      if (record.dir !== "" && joined !== record.dir && !joined.startsWith(`${record.dir}/`)) {
        return { status: "unresolved", reason: "exports-target-outside-package" };
      }
      return { status: "target", targetBase: joined, matchedExportKey, matchedCondition, viaVitest };
    };

    // Custom top-level __vitest_source__ map (preferred when enabled).
    if (preferVitestSource && CONDITION_VITEST_SOURCE in manifest) {
      const custom = manifest[CONDITION_VITEST_SOURCE];
      if (typeof custom === "string" && subpath === ".") return finish(custom, ".", CONDITION_VITEST_SOURCE, true);
      if (isRecord(custom)) {
        const hit = lookupSubpathMap(custom, subpath);
        if (hit !== undefined) {
          const resolved = resolveExportValue(hit.value, hit.capture);
          if (resolved.target !== undefined) return finish(resolved.target, hit.key, CONDITION_VITEST_SOURCE, true);
          if (resolved.invalid === true) return invalidPkg();
          if (resolved.blocked === true) return { status: "unresolved", reason: "exports-target-null" };
        }
      }
    }

    if ("exports" in manifest) {
      const exportsField = manifest["exports"];
      if (typeof exportsField === "string" || Array.isArray(exportsField) || (isRecord(exportsField) && !Object.keys(exportsField).some((k) => k.startsWith(".")))) {
        if (subpath !== ".") return { status: "unresolved", reason: "exports-not-found" };
        const resolved = resolveExportValue(exportsField, null);
        if (resolved.target !== undefined) return finish(resolved.target, ".", resolved.matchedCondition, resolved.matchedCondition === CONDITION_VITEST_SOURCE);
        if (resolved.invalid === true) return invalidPkg();
        if (resolved.blocked === true) return { status: "unresolved", reason: "exports-target-null" };
        return { status: "unresolved", reason: "exports-condition-unsupported" };
      }
      if (isRecord(exportsField)) {
        const hit = lookupSubpathMap(exportsField, subpath);
        if (hit === undefined) return { status: "unresolved", reason: "exports-not-found" };
        const resolved = resolveExportValue(hit.value, hit.capture);
        if (resolved.target !== undefined) return finish(resolved.target, hit.key, resolved.matchedCondition, resolved.matchedCondition === CONDITION_VITEST_SOURCE);
        if (resolved.invalid === true) return invalidPkg();
        if (resolved.blocked === true) return { status: "unresolved", reason: "exports-target-null" };
        return { status: "unresolved", reason: "exports-condition-unsupported" };
      }
      return invalidPkg();
    }

    // Legacy: module preferred over main for "."; deep paths probe inside the package.
    if (subpath === ".") {
      const moduleField = manifest["module"];
      const mainField = manifest["main"];
      const chosen = typeof moduleField === "string" ? moduleField : typeof mainField === "string" ? mainField : null;
      if (chosen === null) return { status: "target", targetBase: record.dir };
      return finish(chosen.startsWith("./") || chosen === "." ? chosen : `./${chosen}`);
    }
    return finish(subpath.startsWith("./") ? subpath : `./${subpath}`);
  }

  function parsePackageSpecifier(specifier: string): { name: string; subpath: string } | null {
    if (specifier.startsWith("@")) {
      const parts = specifier.split("/");
      if (parts.length < 2 || (parts[0] as string).length <= 1 || (parts[1] as string) === "") return null;
      const name = `${parts[0]}/${parts[1]}`;
      const rest = parts.slice(2).join("/");
      return { name, subpath: rest === "" ? "." : `./${rest}` };
    }
    const slash = specifier.indexOf("/");
    if (slash === -1) return { name: specifier, subpath: "." };
    return { name: specifier.slice(0, slash), subpath: `./${specifier.slice(slash + 1)}` };
  }

  function nearestPackageForFile(file: string): PkgRecord | null {
    let dir = dirnamePosix(file);
    for (;;) {
      const record = pkgByDir.get(dir);
      if (record !== undefined) return record;
      if (dir === "") return null;
      dir = dirnamePosix(dir);
    }
  }

  function resolvePackage(parsed: { name: string; subpath: string }, fromFile: string | null, specifier: string): ModuleResolution {
    const baseUnresolved = (reason: string, extra: Partial<ModuleResolution> = {}): ModuleResolution => ({
      specifier,
      fromFile,
      status: "unresolved",
      reason,
      confidence: "unresolved",
      packageName: parsed.name,
      subpath: parsed.subpath,
      limits: [`package "${parsed.name}" was resolved only against the supplied snapshot; no external lookup is performed`],
      ...extra,
    });
    let record: PkgRecord | undefined;
    let selfReference = false;
    if (fromFile !== null) {
      const nearest = nearestPackageForFile(fromFile);
      if (nearest !== null && nearest.name === parsed.name) {
        record = nearest;
        selfReference = true;
      }
    }
    if (record === undefined) {
      const bucket = pkgsByName.get(parsed.name) ?? [];
      if (bucket.length > 1) {
        // Multiple packages share the name (e.g. a test-fixture fake `vitest`):
        // resolve only when exactly one candidate actually provides this
        // subpath in the snapshot; otherwise stay honestly ambiguous.
        const viable: PkgRecord[] = [];
        for (const candidate of bucket) {
          const entry = resolvePackageEntry(candidate, parsed.subpath);
          if (entry.status !== "target") continue;
          if (probeBase(entry.targetBase, 0).status === "resolved") viable.push(candidate);
        }
        if (viable.length === 1) {
          record = viable[0];
        } else {
          return {
            ...baseUnresolved("ambiguous-package"),
            status: "ambiguous",
            candidates: bucket.map((r) => r.packageJsonPath),
            limits: [`multiple workspace packages are named "${parsed.name}"; refusing to guess`],
          };
        }
      } else {
        record = bucket[0];
      }
    }
    if (record === undefined) {
      if (invalidPackageJsonPaths.length > 0) {
        return baseUnresolved("package-not-found", {
          limits: [
            `package "${parsed.name}" is not in the supplied snapshot`,
            `unparseable package.json files exist (${invalidPackageJsonPaths.join(", ")}); the package may be among them but cannot be named`,
          ],
        });
      }
      return baseUnresolved("package-not-found");
    }
    const entry = resolvePackageEntry(record, parsed.subpath);
    if (entry.status === "unresolved") {
      return baseUnresolved(entry.reason, { packageJsonPath: record.packageJsonPath });
    }
    const probe = probeBase(entry.targetBase, 0);
    const shared = {
      packageName: parsed.name,
      subpath: parsed.subpath,
      packageJsonPath: record.packageJsonPath,
      matchedExportKey: entry.matchedExportKey,
      matchedCondition: entry.matchedCondition,
      via: (entry.viaVitest === true ? "vitest-source" : selfReference ? "package-self-reference" : "package") as ModuleResolution["via"],
    };
    if (probe.status === "resolved") {
      return {
        specifier, fromFile, status: "resolved", confidence: "resolved-config",
        targetFile: probe.targetFile, candidates: probe.candidates, limits: [], ...shared,
      };
    }
    if (probe.status === "ambiguous") {
      return {
        specifier, fromFile, status: "ambiguous", reason: "ambiguous-target", confidence: "unresolved",
        candidates: probe.candidates, limits: ["multiple files match the package target; refusing to guess"], ...shared,
      };
    }
    return baseUnresolved("missing-file", { ...shared, candidates: [entry.targetBase] });
  }

  // ---- tsconfig paths ---------------------------------------------------------------
  const ancestorConfigsCache = new Map<string, TsconfigRecord[]>();
  function ancestorConfigs(fromFile: string): TsconfigRecord[] {
    const dirOfFile = dirnamePosix(fromFile);
    const hit = ancestorConfigsCache.get(dirOfFile);
    if (hit !== undefined) return hit;
    const computed = tsconfigs
      .filter((config) => config.dir === "" || dirOfFile === config.dir || dirOfFile.startsWith(`${config.dir}/`))
      .sort((a, b) => b.dir.length - a.dir.length || a.path.localeCompare(b.path));
    ancestorConfigsCache.set(dirOfFile, computed);
    return computed;
  }

  function matchTsconfigPattern(pattern: string, specifier: string): string | null {
    const star = pattern.indexOf("*");
    if (star === -1) return pattern === specifier ? "" : null;
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) return null;
    if (specifier.length < prefix.length + suffix.length) return null;
    return specifier.slice(prefix.length, specifier.length - suffix.length);
  }

  type TsconfigAttempt =
    | { readonly kind: "none" }
    | { readonly kind: "matched-missing"; readonly resolution: ModuleResolution }
    | { readonly kind: "result"; readonly resolution: ModuleResolution };

  function attemptTsconfigPaths(fromFile: string, specifier: string): TsconfigAttempt {
    let matchedMissing: ModuleResolution | undefined;
    for (const config of ancestorConfigs(fromFile)) {
      const patterns = Object.keys(config.paths).sort((a, b) => {
        const aExact = a.includes("*") ? 0 : 1;
        const bExact = b.includes("*") ? 0 : 1;
        if (aExact !== bExact) return bExact - aExact;
        const aPrefix = a.indexOf("*") === -1 ? a.length : a.indexOf("*");
        const bPrefix = b.indexOf("*") === -1 ? b.length : b.indexOf("*");
        return bPrefix - aPrefix || a.localeCompare(b);
      });
      for (const pattern of patterns) {
        const capture = matchTsconfigPattern(pattern, specifier);
        if (capture === null) continue;
        const anchor = config.baseDir ?? config.dir;
        const tried: string[] = [];
        for (const target of config.paths[pattern] as readonly string[]) {
          const substituted = target.includes("*") ? target.replace("*", capture) : target;
          const joined = joinPosix(anchor, substituted.replace(/^\.\//, ""));
          if (joined === null) continue;
          tried.push(joined);
          const probe = probeBase(joined, 0);
          if (probe.status === "resolved") {
            return { kind: "result", resolution: { specifier, fromFile, status: "resolved", confidence: "resolved-config", via: "tsconfig-paths", targetFile: probe.targetFile, candidates: probe.candidates, limits: [] } };
          }
          if (probe.status === "ambiguous") {
            return { kind: "result", resolution: { specifier, fromFile, status: "ambiguous", reason: "ambiguous-target", confidence: "unresolved", via: "tsconfig-paths", candidates: probe.candidates, limits: ["multiple files match the tsconfig paths target; refusing to guess"] } };
          }
        }
        matchedMissing = {
          specifier, fromFile, status: "unresolved", reason: "missing-file", confidence: "unresolved",
          via: "tsconfig-paths", candidates: tried,
          limits: [`tsconfig paths pattern "${pattern}" matched but no target exists in the snapshot`],
        };
      }
      // Nearest applicable config wins for paths; do not fall through to outer ones
      // once a pattern in this config matched (handled) — but a config with no
      // matching pattern defers to outer configs/baseUrl below.
      if (matchedMissing !== undefined) return { kind: "matched-missing", resolution: matchedMissing };
    }
    return { kind: "none" };
  }

  function attemptBaseUrl(fromFile: string, specifier: string): ModuleResolution | undefined {
    for (const config of ancestorConfigs(fromFile)) {
      if (!config.hasBaseUrl || config.baseDir === null) continue;
      const joined = joinPosix(config.baseDir, specifier);
      if (joined === null) continue;
      const probe = probeBase(joined, 0);
      if (probe.status === "resolved") {
        return { specifier, fromFile, status: "resolved", confidence: "resolved-config", via: "base-url", targetFile: probe.targetFile, candidates: probe.candidates, limits: [] };
      }
      if (probe.status === "ambiguous") {
        return { specifier, fromFile, status: "ambiguous", reason: "ambiguous-target", confidence: "unresolved", via: "base-url", candidates: probe.candidates, limits: ["multiple files match the baseUrl candidate; refusing to guess"] };
      }
      return undefined; // nearest baseUrl wins; missing there falls through to packages
    }
    return undefined;
  }

  // ---- module resolution -------------------------------------------------------------
  // Module resolution is pure over the snapshot, so it is memoized per
  // (fromFile, specifier): relational queries otherwise re-resolve every
  // import in the workspace (the Nest ~8s/query hotspot).
  const moduleResolutionCache = new Map<string, ModuleResolution>();
  function resolveModuleImpl(fromFile: string | null, specifier: string): ModuleResolution {
    const key = `${fromFile ?? ""}\u0000${specifier}`;
    const hit = moduleResolutionCache.get(key);
    if (hit !== undefined) return hit;
    const resolved = resolveModuleUncached(fromFile, specifier);
    moduleResolutionCache.set(key, resolved);
    return resolved;
  }

  function resolveModuleUncached(fromFile: string | null, specifier: string): ModuleResolution {
    const invalid = (reason: string, limit: string): ModuleResolution => ({
      specifier, fromFile, status: "invalid", reason, confidence: "unresolved", limits: [limit],
    });
    if (typeof specifier !== "string" || specifier.length === 0) return invalid("empty-specifier", "empty module specifier");
    if (/[\u0000-\u001f\u007f\\]/.test(specifier)) return invalid("unsupported-specifier", "specifiers with controls or backslashes are refused");
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(specifier) || specifier.startsWith("//")) {
      return {
        specifier, fromFile, status: "external", reason: "external-specifier", confidence: "unresolved", via: "external",
        limits: ["URL/scheme specifiers are outside the supplied snapshot and are not fetched"],
      };
    }
    if (specifier.startsWith("/") || /^[a-zA-Z]:/.test(specifier)) {
      return invalid("absolute-specifier", "absolute specifiers are refused; paths must be workspace-relative");
    }
    if (specifier === "." || specifier === ".." || specifier.startsWith("./") || specifier.startsWith("../")) {
      if (fromFile === null) return invalid("missing-importer", "relative specifiers need an importing file");
      const normalizedFrom = normalizeWorkspacePath(fromFile);
      if (normalizedFrom === null) return invalid("invalid-importer", `importing file "${fromFile}" is not a valid workspace-relative path`);
      const joined = joinPosix(dirnamePosix(normalizedFrom), specifier === "." ? "." : specifier);
      if (joined === null) return invalid("outside-workspace", "relative specifier escapes the workspace root");
      const probe = probeBase(joined, 0);
      if (probe.status === "resolved") {
        return { specifier, fromFile: normalizedFrom, status: "resolved", confidence: "resolved-config", via: "relative", targetFile: probe.targetFile, candidates: probe.candidates, limits: [] };
      }
      if (probe.status === "ambiguous") {
        return { specifier, fromFile: normalizedFrom, status: "ambiguous", reason: "ambiguous-target", confidence: "unresolved", via: "relative", candidates: probe.candidates, limits: ["multiple files match this specifier; refusing to guess"] };
      }
      return { specifier, fromFile: normalizedFrom, status: "unresolved", reason: "missing-file", confidence: "unresolved", via: "relative", candidates: [joined], limits: [`no file in the snapshot matches "${joined}" (exact, extension, or index probing)`] };
    }

    const bareHead = specifier.split("/")[0] as string;
    if (NODE_BUILTINS.has(bareHead)) {
      return {
        specifier, fromFile, status: "external", reason: "builtin-module", confidence: "unresolved", via: "builtin",
        limits: ["Node builtins are outside the supplied snapshot"],
      };
    }

    if (fromFile !== null) {
      const normalizedFrom = normalizeWorkspacePath(fromFile);
      if (normalizedFrom !== null) {
        const pathsAttempt = attemptTsconfigPaths(normalizedFrom, specifier);
        if (pathsAttempt.kind !== "none") return pathsAttempt.resolution;
        const baseAttempt = attemptBaseUrl(normalizedFrom, specifier);
        if (baseAttempt !== undefined) return baseAttempt;
      }
    }

    const parsed = parsePackageSpecifier(specifier);
    if (parsed === null) return invalid("invalid-package-specifier", `malformed package specifier "${specifier}"`);
    const normalizedFrom = fromFile === null ? null : normalizeWorkspacePath(fromFile);
    return resolvePackage(parsed, normalizedFrom, specifier);
  }

  // ---- binding traces ------------------------------------------------------------------
  function matchesOrigin(origin: BindingOrigin | undefined, targetFile: string, exportedName: string): boolean {
    if (origin === undefined || origin.file !== targetFile) return false;
    if (origin.exportedName !== undefined && origin.exportedName === exportedName) return true;
    if (origin.name === exportedName) return true;
    return exportedName === "default" && origin.kind === "default";
  }

  // Top-level (empty-stack) traces are deterministic per (file, name) and are
  // reused across every site that reaches the same binding; internal
  // recursive traces stay uncached so cycle semantics are preserved.
  const traceExportCache = new Map<string, TraceInternal>();
  function traceExportTop(file: string, exportedName: string): TraceInternal {
    const key = `${file}\u0000${exportedName}`;
    const hit = traceExportCache.get(key);
    if (hit !== undefined) return hit;
    const traced = traceExportInternal(file, exportedName, new Set(), 0);
    traceExportCache.set(key, traced);
    return traced;
  }

  const resolveLocalCache = new Map<string, TraceInternal>();
  function resolveLocalTop(file: string, localName: string): TraceInternal {
    const key = `${file}\u0000${localName}`;
    const hit = resolveLocalCache.get(key);
    if (hit !== undefined) return hit;
    const traced = resolveLocalInternal(file, localName, new Set(), 0);
    resolveLocalCache.set(key, traced);
    return traced;
  }

  function finalize(trace: TraceInternal, file: string, name: string): BindingResolution {
    const isTypeOnly = trace.chain.some((step) => step.isTypeOnly);
    let confidence: ResolverConfidence = "unresolved";
    if (trace.status === "resolved") {
      confidence = trace.chain.some((step) => step.specifier !== undefined) ? "resolved-config" : "verified-syntax";
    }
    return {
      status: trace.status,
      confidence,
      ...(trace.reason !== undefined ? { reason: trace.reason } : {}),
      file,
      name,
      ...(trace.origin !== undefined ? { origin: trace.origin } : {}),
      ...(trace.declaration !== undefined ? { declaration: trace.declaration } : {}),
      chain: trace.chain,
      isTypeOnly,
      limits: trace.limits,
    };
  }

  function traceExportInternal(
    file: string,
    exportedName: string,
    stack: ReadonlySet<string>,
    depth: number,
  ): TraceInternal {
    const key = `${file}#${exportedName}`;
    if (stack.has(key)) {
      return {
        status: "unresolved", reason: "export-cycle",
        chain: [stepFrom(file, "star-re-export", { exportedName })],
        limits: ["re-export cycle detected; chain truncated at the repeated binding"],
      };
    }
    if (depth > maxChainDepth) {
      return { status: "unresolved", reason: "chain-too-deep", chain: [], limits: [`re-export chain exceeded ${maxChainDepth} hops`] };
    }
    const nextStack = new Set(stack);
    nextStack.add(key);
    const normalizedFile = normalizeWorkspacePath(file) ?? file;
    const graph = fileGraphs.get(normalizedFile);
    if (graph === undefined) {
      return { status: "unresolved", reason: "file-not-in-snapshot", chain: [], limits: [`"${normalizedFile}" is not in the supplied snapshot`] };
    }
    if (exportedName === "default" && extensionOf(normalizedFile) === ".json") {
      return {
        status: "resolved",
        origin: { file: normalizedFile, name: "default", exportedName: "default", kind: "json" },
        chain: [stepFrom(normalizedFile, "json-module", { exportedName: "default" })],
        limits: [],
      };
    }
    const records = graph.exportsByName.get(exportedName) ?? [];
    if (records.length > 1) {
      return {
        status: "ambiguous", reason: "ambiguous-export",
        chain: records.map((record) => stmtStep(normalizedFile, record.kind === "re-export" ? "re-export" : "local-export", record.stmt, { exportedName, sourceName: record.sourceName, localName: record.localName })),
        limits: [`"${exportedName}" is exported ${records.length} times from ${normalizedFile}; refusing to guess`],
      };
    }
    if (records.length === 1) {
      const record = records[0] as ExportRecord;
      if (record.kind === "declaration" || record.kind === "default-declaration") {
        if (record.localName === null) {
          // Anonymous default export: origin is the statement itself.
          const kind: BindingOriginKind = exportedName === "default" ? "default" : "named";
          return {
            status: "resolved",
            origin: { file: normalizedFile, name: null, exportedName, kind },
            chain: [stmtStep(normalizedFile, "declaration", record.stmt, { exportedName, sourceName: record.sourceName })],
            limits: [],
          };
        }
        if (record.kind === "default-declaration") {
          const inner = resolveLocalInternal(normalizedFile, record.localName, nextStack, depth + 1);
          const step = stmtStep(normalizedFile, "default-export", record.stmt, { exportedName, localName: record.localName, sourceName: record.sourceName });
          const origin = inner.origin !== undefined ? { ...inner.origin, exportedName: inner.origin.exportedName ?? "default", kind: inner.origin.kind === "named" ? ("default" as const) : inner.origin.kind } : undefined;
          return { ...inner, ...(origin !== undefined ? { origin } : {}), chain: [step, ...inner.chain] };
        }
        const decls = graph.declsByName.get(record.localName) ?? [];
        if (decls.length > 1) {
          return {
            status: "ambiguous", reason: "duplicate-declaration",
            chain: [stmtStep(normalizedFile, "declaration", record.stmt, { exportedName, localName: record.localName })],
            limits: [`"${record.localName}" is declared ${decls.length} times in ${normalizedFile}; refusing to guess`],
          };
        }
        if (decls.length === 0) {
          // Misclassified local export: the name is bound by an import, not a
          // declaration here — follow the import instead of inventing a local
          // declaration origin.
          const localImports = graph.importBindingsByLocal.get(record.localName) ?? [];
          if (localImports.length > 0) {
            const inner = resolveLocalInternal(normalizedFile, record.localName, nextStack, depth + 1);
            const origin = inner.origin !== undefined && inner.origin.file === normalizedFile
              ? { ...inner.origin, exportedName: inner.origin.exportedName ?? exportedName }
              : inner.origin;
            return {
              ...inner,
              ...(origin !== undefined ? { origin } : {}),
              chain: [stmtStep(normalizedFile, "local-export", record.stmt, { exportedName, localName: record.localName, sourceName: record.sourceName }), ...inner.chain],
            };
          }
        }
        const decl = decls[0];
        return {
          status: "resolved",
          origin: { file: normalizedFile, name: record.localName, exportedName, kind: exportedName === "default" ? "default" : "declaration" },
          ...(decl !== undefined ? { declaration: declarationRef(normalizedFile, decl) } : {}),
          chain: [stmtStep(normalizedFile, "declaration", record.stmt, { exportedName, localName: record.localName, sourceName: record.sourceName })],
          limits: [],
        };
      }
      if (record.kind === "local") {
        const localName = record.localName ?? record.sourceName ?? "";
        const inner = resolveLocalInternal(normalizedFile, localName, nextStack, depth + 1);
        const origin = inner.origin !== undefined && inner.origin.file === normalizedFile
          ? { ...inner.origin, exportedName: inner.origin.exportedName ?? exportedName }
          : inner.origin;
        return {
          ...inner,
          ...(origin !== undefined ? { origin } : {}),
          chain: [stmtStep(normalizedFile, "local-export", record.stmt, { exportedName, localName, sourceName: record.sourceName }), ...inner.chain],
        };
      }
      // Re-export kinds need module resolution.
      const specifier = record.specifier ?? "";
      const resolution = resolveModuleImpl(normalizedFile, specifier);
      const via: ProvenanceStep["via"] = record.kind === "namespace-re-export" ? "namespace-re-export" : "re-export";
      const step = stmtStep(normalizedFile, via, record.stmt, {
        specifier, targetFile: resolution.targetFile, sourceName: record.sourceName,
        exportedName, localName: record.localName, isTypeOnly: record.isTypeOnly,
      });
      if (resolution.status !== "resolved" || resolution.targetFile === undefined) {
        return {
          status: resolution.status === "ambiguous" ? "ambiguous" : "unresolved",
          reason: resolution.reason ?? "module-unresolved",
          chain: [step],
          limits: resolution.limits,
        };
      }
      if (record.kind === "namespace-re-export") {
        return {
          status: "resolved",
          origin: { file: resolution.targetFile, name: "*", exportedName, kind: "namespace" },
          chain: [step],
          limits: [],
        };
      }
      const inner = traceExportInternal(resolution.targetFile, record.sourceName ?? exportedName, nextStack, depth + 1);
      return { ...inner, chain: [step, ...inner.chain] };
    }

    // No direct record: star legs (never for default).
    if (exportedName === "default" || graph.starExports.length === 0) {
      return {
        status: "unresolved", reason: "export-not-found", chain: [],
        limits: [`${normalizedFile} does not export "${exportedName}" in the supplied facts`],
      };
    }
    const successes: { record: ExportRecord; resolution: ModuleResolution; trace: TraceInternal }[] = [];
    const failures: { record: ExportRecord; trace: TraceInternal }[] = [];
    for (const record of graph.starExports) {
      const specifier = record.specifier ?? "";
      const resolution = resolveModuleImpl(normalizedFile, specifier);
      const step = stmtStep(normalizedFile, "star-re-export", record.stmt, {
        specifier, targetFile: resolution.targetFile, sourceName: "*", exportedName, isTypeOnly: record.isTypeOnly,
      });
      if (resolution.status !== "resolved" || resolution.targetFile === undefined) {
        failures.push({ record, trace: { status: resolution.status === "ambiguous" ? "ambiguous" : "unresolved", reason: resolution.reason ?? "module-unresolved", chain: [step], limits: resolution.limits } });
        continue;
      }
      const inner = traceExportInternal(resolution.targetFile, exportedName, nextStack, depth + 1);
      if (inner.status === "resolved") successes.push({ record, resolution, trace: { ...inner, chain: [step, ...inner.chain] } });
      else failures.push({ record, trace: { ...inner, chain: [step, ...inner.chain] } });
    }
    const distinct = new Map<string, { record: ExportRecord; resolution: ModuleResolution; trace: TraceInternal }>();
    for (const success of successes) {
      const originKey = `${success.trace.origin?.file}#${success.trace.origin?.name}#${success.trace.origin?.kind}`;
      if (!distinct.has(originKey)) distinct.set(originKey, success);
    }
    if (distinct.size === 1) {
      const only = [...distinct.values()][0] as { trace: TraceInternal };
      return only.trace;
    }
    if (distinct.size > 1) {
      return {
        status: "ambiguous", reason: "ambiguous-star-export",
        chain: successes.map((s) => s.trace.chain[0] as ProvenanceStep),
        limits: ["multiple star re-exports provide different bindings for this name; refusing to guess"],
      };
    }
    const cycleFailure = failures.find((f) => f.trace.reason === "export-cycle");
    const firstFailure = failures[0];
    return {
      status: firstFailure?.trace.status === "ambiguous" ? "ambiguous" : "unresolved",
      reason: cycleFailure !== undefined && failures.every((f) => f.trace.reason === "export-cycle" || f.trace.reason === "export-not-found")
        ? "export-cycle"
        : firstFailure?.trace.reason ?? "export-not-found",
      chain: firstFailure?.trace.chain ?? [],
      limits: firstFailure?.trace.limits ?? ["no star leg provides this export"],
    };
  }

  function resolveLocalInternal(
    file: string,
    localName: string,
    stack: ReadonlySet<string>,
    depth: number,
  ): TraceInternal {
    const key = `${file}#local:${localName}`;
    if (stack.has(key)) {
      return { status: "unresolved", reason: "binding-cycle", chain: [], limits: ["local binding cycle detected"] };
    }
    if (depth > maxChainDepth) {
      return { status: "unresolved", reason: "chain-too-deep", chain: [], limits: [`binding chain exceeded ${maxChainDepth} hops`] };
    }
    const nextStack = new Set(stack);
    nextStack.add(key);
    const normalizedFile = normalizeWorkspacePath(file) ?? file;
    const graph = fileGraphs.get(normalizedFile);
    if (graph === undefined) {
      return { status: "unresolved", reason: "file-not-in-snapshot", chain: [], limits: [`"${normalizedFile}" is not in the supplied snapshot`] };
    }
    const imports = graph.importBindingsByLocal.get(localName) ?? [];
    let decls = graph.declsByName.get(localName) ?? [];
    // A CJS `const x = require(...)` import fact and its variable declaration
    // describe the same binding; the declaration must not shadow the import.
    if (imports.length === 1 && (imports[0] as SyntaxBinding & { stmt: SyntaxStatementFact }).stmt.cjs === true) {
      decls = decls.filter((d) => d.kind !== "variable");
    }
    if (imports.length > 1 || (imports.length === 1 && decls.length > 0)) {
      return {
        status: "ambiguous", reason: "duplicate-local-binding", chain: [],
        limits: [`local name "${localName}" is bound more than once in ${normalizedFile}; refusing to guess`],
      };
    }
    if (decls.length > 1) {
      return {
        status: "ambiguous", reason: "duplicate-local-binding", chain: [],
        limits: [`local name "${localName}" is declared ${decls.length} times in ${normalizedFile}; refusing to guess`],
      };
    }
    if (imports.length === 1) {
      const binding = imports[0] as SyntaxBinding & { stmt: SyntaxStatementFact };
      const specifier = binding.stmt.specifier ?? "";
      const isTypeOnly = binding.isTypeOnly || binding.stmt.isTypeOnly;
      const step = stmtStep(normalizedFile, "import", binding.stmt, {
        specifier, sourceName: binding.sourceName, localName, exportedName: binding.sourceName, isTypeOnly,
      });
      if (binding.stmt.specifier === null) {
        return { status: "unresolved", reason: "missing-specifier", chain: [step], limits: ["import statement has no module specifier in the supplied facts"] };
      }
      const resolution = resolveModuleImpl(normalizedFile, specifier);
      const withTarget: ProvenanceStep = resolution.targetFile !== undefined ? { ...step, targetFile: resolution.targetFile } : step;
      if (resolution.status !== "resolved" || resolution.targetFile === undefined) {
        return {
          status: resolution.status === "ambiguous" ? "ambiguous" : "unresolved",
          reason: resolution.reason ?? "module-unresolved",
          chain: [withTarget],
          limits: resolution.limits,
        };
      }
      if (binding.kind === "namespace") {
        return {
          status: "resolved",
          origin: { file: resolution.targetFile, name: "*", kind: "namespace" },
          chain: [withTarget],
          limits: [],
        };
      }
      const wanted = binding.kind === "default" ? "default" : (binding.sourceName ?? "");
      const inner = traceExportInternal(resolution.targetFile, wanted, nextStack, depth + 1);
      return { ...inner, chain: [withTarget, ...inner.chain] };
    }
    if (decls.length === 1) {
      const decl = decls[0] as SyntaxDeclaration;
      return {
        status: "resolved",
        origin: { file: normalizedFile, name: localName, kind: decl.isDefault ? "default" : "declaration" },
        declaration: declarationRef(normalizedFile, decl),
        chain: [stepFrom(normalizedFile, "declaration", { localName, sourceName: localName, exportedName: decl.isDefault ? "default" : localName })],
        limits: [],
      };
    }
    return {
      status: "unresolved", reason: "binding-not-found", chain: [],
      limits: [`no import or declaration binds "${localName}" in ${normalizedFile}`],
    };
  }

  // ---- importers / callers ---------------------------------------------------------------
  interface ImportBindingSite {
    readonly file: string;
    readonly stmt: SyntaxStatementFact;
    readonly binding: SyntaxBinding;
    readonly resolution: ModuleResolution;
  }

  let importSitesCache: ImportBindingSite[] | undefined;
  function importSites(): ImportBindingSite[] {
    if (importSitesCache !== undefined) return importSitesCache;
    const sites: ImportBindingSite[] = [];
    for (const path of keptPaths) {
      const graph = fileGraphs.get(path) as FileGraph;
      for (const stmt of graph.facts.imports) {
        if (stmt.specifier === null) continue;
        const resolution = resolveModuleImpl(path, stmt.specifier);
        for (const binding of stmt.bindings) {
          sites.push({ file: path, stmt, binding, resolution });
        }
        if (stmt.bindings.length === 0) {
          sites.push({ file: path, stmt, binding: { kind: "named", sourceName: null, localName: null, exportedName: null, isTypeOnly: stmt.isTypeOnly, text: "", range: stmt.range }, resolution });
        }
      }
    }
    importSitesCache = sites;
    return sites;
  }

  // Reverse re-export adjacency (target file -> files whose exports depend on
  // it), built once: an importer can only reach the queried target through
  // re-export/local-export-of-import hops, so collectImporters traces only
  // sites whose resolved file is an ancestor of the target instead of every
  // import in the workspace (the Nest relational-query hotspot).
  let reverseReexportEdges: Map<string, Set<string>> | undefined;
  function reexportAncestorsOf(targetFile: string): ReadonlySet<string> {
    if (reverseReexportEdges === undefined) {
      const edges = new Map<string, Set<string>>();
      const addEdge = (fromFile: string, toFile: string): void => {
        const bucket = edges.get(toFile) ?? new Set<string>();
        bucket.add(fromFile);
        edges.set(toFile, bucket);
      };
      for (const path of keptPaths) {
        const graph = fileGraphs.get(path) as FileGraph;
        const records: ExportRecord[] = [...graph.starExports];
        for (const bucket of graph.exportsByName.values()) records.push(...bucket);
        for (const record of records) {
          let specifier: string | null = record.specifier;
          if (specifier === null && record.localName !== null) {
            const localImports = graph.importBindingsByLocal.get(record.localName) ?? [];
            if (localImports.length === 1) specifier = (localImports[0] as SyntaxBinding & { stmt: SyntaxStatementFact }).stmt.specifier;
          }
          if (specifier === null) continue;
          const resolution = resolveModuleImpl(path, specifier);
          if (resolution.status === "resolved" && resolution.targetFile !== undefined) addEdge(path, resolution.targetFile);
        }
      }
      reverseReexportEdges = edges;
    }
    const visited = new Set<string>();
    const stack = [targetFile];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      for (const fromFile of reverseReexportEdges.get(current) ?? []) {
        if (!visited.has(fromFile)) {
          visited.add(fromFile);
          stack.push(fromFile);
        }
      }
    }
    return visited;
  }

  function collectImporters(
    targetFile: string,
    exportedName: string | null,
    options: ImporterQueryOptions,
  ): { direct: ImporterEntry[]; viaReexport: ImporterEntry[] } {
    const normalizedTarget = normalizeWorkspacePath(targetFile) ?? targetFile;
    const includeTypeOnly = options.includeTypeOnly ?? false;
    const ancestors = reexportAncestorsOf(normalizedTarget);
    const direct: ImporterEntry[] = [];
    const viaReexport: ImporterEntry[] = [];
    for (const site of importSites()) {
      if (site.resolution.status !== "resolved" || site.resolution.targetFile === undefined) continue;
      const isTypeOnly = site.binding.isTypeOnly || site.stmt.isTypeOnly;
      if (isTypeOnly && !includeTypeOnly) continue;
      const importStep = stmtStep(site.file, "import", site.stmt, {
        specifier: site.stmt.specifier ?? "", targetFile: site.resolution.targetFile,
        sourceName: site.binding.sourceName, localName: site.binding.localName, exportedName: site.binding.sourceName, isTypeOnly,
      });
      const entry = (via: "direct" | "re-export", chain: ProvenanceStep[]): ImporterEntry => ({
        importerFile: site.file,
        localName: site.binding.localName,
        sourceName: site.binding.sourceName,
        specifier: site.stmt.specifier as string,
        via,
        isTypeOnly,
        confidence: "resolved-config",
        resolution: site.resolution,
        statementText: site.stmt.text,
        statementRange: site.stmt.range,
        chain,
      });
      if (site.resolution.targetFile === normalizedTarget) {
        if (exportedName === null) {
          direct.push(entry("direct", [importStep]));
        } else if (site.binding.kind !== "namespace" && site.binding.sourceName === exportedName) {
          direct.push(entry("direct", [importStep]));
        }
        continue;
      }
      // Via a re-exporting intermediate file.
      if (site.binding.kind === "namespace" || site.binding.sourceName === null) continue;
      if (!ancestors.has(site.resolution.targetFile)) continue;
      const trace = finalize(traceExportTop(site.resolution.targetFile, site.binding.sourceName), site.file, site.binding.localName ?? "");
      if (trace.status !== "resolved") continue;
      if (exportedName === null) {
        if (trace.origin?.file === normalizedTarget) viaReexport.push(entry("re-export", [importStep, ...trace.chain]));
      } else if (matchesOrigin(trace.origin, normalizedTarget, exportedName)) {
        viaReexport.push(entry("re-export", [importStep, ...trace.chain]));
      }
    }
    const byEntry = (a: ImporterEntry, b: ImporterEntry): number =>
      a.importerFile.localeCompare(b.importerFile) ||
      (a.statementRange?.startUtf16 ?? 0) - (b.statementRange?.startUtf16 ?? 0) ||
      (a.localName ?? "").localeCompare(b.localName ?? "");
    direct.sort(byEntry);
    viaReexport.sort(byEntry);
    return { direct, viaReexport };
  }

  const callersCache = new Map<string, CallerEntry[]>();
  function callersOfBindingImpl(targetFile: string, exportedName: string, options: ImporterQueryOptions): CallerEntry[] {
    const key = `${targetFile}\u0000${exportedName}\u0000${options.includeTypeOnly === true ? "1" : "0"}`;
    const hit = callersCache.get(key);
    if (hit !== undefined) return [...hit];
    const computed = callersOfBindingUncached(targetFile, exportedName, options);
    callersCache.set(key, computed);
    return [...computed];
  }

  function callersOfBindingUncached(targetFile: string, exportedName: string, options: ImporterQueryOptions): CallerEntry[] {
    const normalizedTarget = normalizeWorkspacePath(targetFile) ?? targetFile;
    const includeTypeOnly = options.includeTypeOnly ?? false;
    const out: CallerEntry[] = [];
    for (const path of keptPaths) {
      const graph = fileGraphs.get(path) as FileGraph;
      for (const call of graph.facts.calls) {
        if (call.calleeBaseName === null) continue;
        const localName = call.calleeBaseName;
        const imports = graph.importBindingsByLocal.get(localName) ?? [];
        let decls = graph.declsByName.get(localName) ?? [];
        if (imports.length === 1 && (imports[0] as SyntaxBinding & { stmt: SyntaxStatementFact }).stmt.cjs === true) {
          decls = decls.filter((d) => d.kind !== "variable");
        }
        if (decls.length > 0 || imports.length !== 1) continue; // shadowed/duplicate/unbound: no proof
        const binding = imports[0] as SyntaxBinding & { stmt: SyntaxStatementFact };
        const isTypeOnly = binding.isTypeOnly || binding.stmt.isTypeOnly;
        if (isTypeOnly && !includeTypeOnly) continue;
        if (binding.stmt.specifier === null) continue;
        const resolution = resolveModuleImpl(path, binding.stmt.specifier);
        if (resolution.status !== "resolved" || resolution.targetFile === undefined) continue;
        const via: CallerEntry["via"] = resolution.targetFile === normalizedTarget ? "direct" : "re-export";
        const importStep = stmtStep(path, "import", binding.stmt, {
          specifier: binding.stmt.specifier, targetFile: resolution.targetFile,
          sourceName: binding.sourceName, localName, exportedName: binding.sourceName, isTypeOnly,
        });
        if (binding.kind === "namespace") {
          if (call.calleePropertyName === null || call.calleeText === localName) continue;
          const trace = finalize(traceExportTop(resolution.targetFile, call.calleePropertyName), path, call.calleePropertyName);
          if (trace.status !== "resolved" || !matchesOrigin(trace.origin, normalizedTarget, exportedName)) continue;
          out.push({
            file: path, localName, calleeText: call.calleeText, calleeKind: call.kind,
            enclosingName: call.enclosingName, range: call.range, via, confidence: trace.confidence,
            specifier: binding.stmt.specifier, chain: [importStep, ...trace.chain],
          });
          continue;
        }
        // Plain identifier call only: member calls on a binding are not calls of it.
        if (call.calleeText !== localName || call.calleePropertyName !== null) continue;
        const trace = resolveBindingImpl(path, localName);
        if (trace.status !== "resolved" || !matchesOrigin(trace.origin, normalizedTarget, exportedName)) continue;
        out.push({
          file: path, localName, calleeText: call.calleeText, calleeKind: call.kind,
          enclosingName: call.enclosingName, range: call.range, via, confidence: trace.confidence,
          specifier: binding.stmt.specifier, chain: trace.chain,
        });
      }
    }
    out.sort((a, b) => a.file.localeCompare(b.file) || a.range.startUtf16 - b.range.startUtf16 || a.calleeText.localeCompare(b.calleeText));
    return out;
  }

  function resolveBindingImpl(file: string, localName: string): BindingResolution {
    const normalizedFile = normalizeWorkspacePath(file) ?? file;
    return finalize(resolveLocalTop(normalizedFile, localName), normalizedFile, localName);
  }

  function traceExportImpl(file: string, exportedName: string): BindingResolution {
    const normalizedFile = normalizeWorkspacePath(file) ?? file;
    return finalize(traceExportTop(normalizedFile, exportedName), normalizedFile, exportedName);
  }

  const listExportsCache = new Map<string, ExportEntry[]>();
  function listExportsImpl(file: string, visitedFiles: ReadonlySet<string> = new Set()): ExportEntry[] {
    const key = `${file}\u0000${[...visitedFiles].sort().join("\u0000")}`;
    const hit = listExportsCache.get(key);
    if (hit !== undefined) return hit;
    const computed = listExportsUncached(file, visitedFiles);
    listExportsCache.set(key, computed);
    return computed;
  }

  function listExportsUncached(file: string, visitedFiles: ReadonlySet<string> = new Set()): ExportEntry[] {
    const normalizedFile = normalizeWorkspacePath(file) ?? file;
    if (visitedFiles.has(normalizedFile)) return [];
    const graph = fileGraphs.get(normalizedFile);
    if (graph === undefined) return [];
    const nextVisited = new Set(visitedFiles);
    nextVisited.add(normalizedFile);
    const names: string[] = [];
    const pushName = (name: string): void => {
      if (!names.includes(name)) names.push(name);
    };
    for (const stmt of graph.facts.exports) {
      if (stmt.isReExport && stmt.isNamespace && stmt.bindings.some((b) => b.sourceName === "*" && b.exportedName === null)) continue; // star handled below
      for (const binding of stmt.bindings) {
        const exportedName = binding.exportedName ?? binding.sourceName;
        if (exportedName !== null) pushName(exportedName);
      }
      if (stmt.isDefault && !stmt.bindings.some((b) => (b.exportedName ?? b.sourceName) === "default")) pushName("default");
      for (const declared of stmt.declaredNames) {
        if (!stmt.isReExport && stmt.specifier === null && stmt.bindings.length === 0) pushName(declared);
        else if (stmt.isDefault) pushName("default");
      }
    }
    // Declarations marked exported without an export-statement name above.
    for (const name of graph.exportsByName.keys()) pushName(name);
    for (const record of graph.starExports) {
      if (record.specifier === null) continue;
      const resolution = resolveModuleImpl(normalizedFile, record.specifier);
      if (resolution.status !== "resolved" || resolution.targetFile === undefined) continue;
      for (const inner of listExportsImpl(resolution.targetFile, nextVisited)) {
        if (inner.exportedName !== "default") pushName(inner.exportedName);
      }
    }
    if (extensionOf(normalizedFile) === ".json") pushName("default");
    return names.map((exportedName) => {
      const trace = traceExportImpl(normalizedFile, exportedName);
      const records = graph.exportsByName.get(exportedName) ?? [];
      const record = records[0];
      const isStarOnly = records.length === 0;
      return {
        file: normalizedFile,
        exportedName,
        sourceName: record?.sourceName ?? (isStarOnly ? exportedName : null),
        localName: record?.localName ?? null,
        isTypeOnly: trace.isTypeOnly,
        isReExport: record?.kind === "re-export" || record?.kind === "star" || record?.kind === "namespace-re-export" || isStarOnly,
        status: trace.status,
        confidence: trace.confidence,
        ...(trace.reason !== undefined ? { reason: trace.reason } : {}),
        ...(trace.origin !== undefined ? { origin: trace.origin } : {}),
        ...(trace.declaration !== undefined ? { declaration: trace.declaration } : {}),
        chain: trace.chain,
        ...(record?.stmt !== undefined ? { statementText: record.stmt.text, statementRange: record.stmt.range } : {}),
      } satisfies ExportEntry;
    });
  }

  // ---- unresolved inventory --------------------------------------------------------------
  function buildUnresolved(): UnresolvedEntry[] {
    const entries: UnresolvedEntry[] = [];
    const seen = new Set<string>();
    const push = (entry: UnresolvedEntry): void => {
      const key = [entry.file, entry.kind, entry.specifier, entry.sourceName, entry.localName, entry.exportedName, entry.reason].join("\u0000");
      if (seen.has(key)) return;
      seen.add(key);
      entries.push(entry);
    };
    for (const pkgPath of invalidPackageJsonPaths) {
      push({ file: pkgPath, kind: "package-json", specifier: null, sourceName: null, localName: null, exportedName: null, status: "unresolved", reason: "invalid-package-json", confidence: "unresolved" });
    }
    for (const path of keptPaths) {
      const graph = fileGraphs.get(path) as FileGraph;
      for (const stmt of graph.facts.imports) {
        if (stmt.specifier === null) continue;
        const resolution = resolveModuleImpl(path, stmt.specifier);
        const bindings = stmt.bindings.length > 0 ? stmt.bindings : [null];
        for (const binding of bindings) {
          if (resolution.status !== "resolved") {
            push({
              file: path, kind: "import", specifier: stmt.specifier,
              sourceName: binding?.sourceName ?? null, localName: binding?.localName ?? null, exportedName: null,
              status: resolution.status === "ambiguous" ? "ambiguous" : "unresolved",
              reason: resolution.reason ?? "module-unresolved", confidence: "unresolved",
              statementText: stmt.text, statementRange: stmt.range,
            });
            continue;
          }
          if (binding === null || binding.kind === "namespace") continue;
          const wanted = binding.kind === "default" ? "default" : (binding.sourceName ?? "");
          const trace = traceExportImpl(resolution.targetFile as string, wanted);
          if (trace.status !== "resolved") {
            push({
              file: path, kind: "binding", specifier: stmt.specifier,
              sourceName: binding.sourceName, localName: binding.localName, exportedName: null,
              status: trace.status === "ambiguous" ? "ambiguous" : "unresolved",
              reason: trace.reason ?? "export-not-found", confidence: "unresolved",
              statementText: stmt.text, statementRange: stmt.range,
            });
          }
        }
      }
      for (const stmt of graph.facts.exports) {
        if (!stmt.isReExport || stmt.specifier === null) continue;
        const resolution = resolveModuleImpl(path, stmt.specifier);
        const traceNameFor = (binding: SyntaxBinding): string | null => binding.exportedName ?? binding.sourceName;
        if (stmt.bindings.length === 0 || stmt.bindings.some((b) => b.sourceName === "*" && b.exportedName === null)) {
          if (resolution.status !== "resolved") {
            push({
              file: path, kind: "star", specifier: stmt.specifier, sourceName: "*", localName: null, exportedName: null,
              status: resolution.status === "ambiguous" ? "ambiguous" : "unresolved",
              reason: resolution.reason ?? "module-unresolved", confidence: "unresolved",
              statementText: stmt.text, statementRange: stmt.range,
            });
          }
          continue;
        }
        for (const binding of stmt.bindings) {
          const exportedName = traceNameFor(binding);
          if (resolution.status !== "resolved") {
            push({
              file: path, kind: "re-export", specifier: stmt.specifier,
              sourceName: binding.sourceName, localName: null, exportedName,
              status: resolution.status === "ambiguous" ? "ambiguous" : "unresolved",
              reason: resolution.reason ?? "module-unresolved", confidence: "unresolved",
              statementText: stmt.text, statementRange: stmt.range,
            });
            continue;
          }
          if (binding.kind === "namespace") continue;
          const trace = traceExportImpl(resolution.targetFile as string, binding.sourceName ?? "");
          if (trace.status !== "resolved") {
            push({
              file: path, kind: "re-export", specifier: stmt.specifier,
              sourceName: binding.sourceName, localName: null, exportedName,
              status: trace.status === "ambiguous" ? "ambiguous" : "unresolved",
              reason: trace.reason ?? "export-not-found", confidence: "unresolved",
              statementText: stmt.text, statementRange: stmt.range,
            });
          }
        }
      }
    }
    entries.sort((a, b) =>
      a.file.localeCompare(b.file) ||
      (a.statementRange?.startUtf16 ?? 0) - (b.statementRange?.startUtf16 ?? 0) ||
      (a.sourceName ?? "").localeCompare(b.sourceName ?? "") ||
      (a.localName ?? "").localeCompare(b.localName ?? ""),
    );
    return entries;
  }

  const unresolved = buildUnresolved();

  const graph: ResolverGraph = {
    files: keptPaths,
    invalidPaths,
    limits,
    unresolved,
    resolveModule(fromFile, specifier) {
      return resolveModuleImpl(fromFile, specifier);
    },
    lookupPackageExport(specifier, fromFile = null) {
      // Package lookup only: no relative/tsconfig fallbacks.
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        return { specifier, fromFile, status: "invalid", reason: "invalid-package-specifier", confidence: "unresolved", limits: ["lookupPackageExport expects a bare package specifier"] };
      }
      const parsed = parsePackageSpecifier(specifier);
      if (parsed === null) {
        return { specifier, fromFile, status: "invalid", reason: "invalid-package-specifier", confidence: "unresolved", limits: [`malformed package specifier "${specifier}"`] };
      }
      return resolvePackage(parsed, fromFile === null ? null : (normalizeWorkspacePath(fromFile) ?? fromFile), specifier);
    },
    packages() {
      const out: { name: string; packageJsonPath: string; directory: string }[] = [];
      for (const bucket of pkgsByName.values()) {
        for (const record of bucket) out.push({ name: record.name as string, packageJsonPath: record.packageJsonPath, directory: record.dir });
      }
      out.sort((a, b) => a.name.localeCompare(b.name) || a.packageJsonPath.localeCompare(b.packageJsonPath));
      return out;
    },
    fileInfo(file) {
      const normalized = normalizeWorkspacePath(file) ?? file;
      const entry = fileGraphs.get(normalized);
      if (entry === undefined) return undefined;
      return { path: normalized, parseStatus: entry.facts.parseStatus, grammar: entry.facts.grammar };
    },
    resolveBinding(file, localName) {
      return resolveBindingImpl(file, localName);
    },
    traceExport(file, exportedName) {
      return traceExportImpl(file, exportedName);
    },
    listExports(file) {
      return listExportsImpl(file);
    },
    importersOfFile(targetFile, options = {}) {
      return collectImporters(targetFile, null, options);
    },
    importersOfBinding(targetFile, exportedName, options = {}) {
      return collectImporters(targetFile, exportedName, options);
    },
    callersOfBinding(targetFile, exportedName, options = {}) {
      return callersOfBindingImpl(targetFile, exportedName, options);
    },
    findExporters(targetFile, exportedName) {
      const normalizedTarget = normalizeWorkspacePath(targetFile) ?? targetFile;
      const out: ExportEntry[] = [];
      for (const path of keptPaths) {
        for (const entry of listExportsImpl(path)) {
          if (entry.status !== "resolved" || entry.origin?.file !== normalizedTarget) continue;
          if (exportedName !== undefined && !matchesOrigin(entry.origin, normalizedTarget, exportedName)) continue;
          if (!out.some((e) => e.file === entry.file && e.exportedName === entry.exportedName)) out.push(entry);
        }
      }
      out.sort((a, b) => a.file.localeCompare(b.file) || a.exportedName.localeCompare(b.exportedName));
      return out;
    },
  };
  return graph;
}

/**
 * Builds a resolver graph from a snapshot, extracting syntax facts itself when no
 * precomputed facts are supplied. Parser backends are caller-supplied (same seam as
 * `syntax.ts`); parsed roots are never retained — only plain fact objects are kept.
 */
export async function buildResolverGraph(
  snapshot: ResolverSnapshot,
  options: ResolverFactInput & ResolverOptions = {},
): Promise<ResolverGraph> {
  const { syntaxFacts, backend, loadBackend, ...resolverOptions } = options;
  if (syntaxFacts !== undefined) {
    return createResolverGraph(snapshot, syntaxFacts, resolverOptions);
  }
  const resolvedBackend = backend ?? (await (loadBackend ?? loadDefaultSyntaxBackend)().catch(() => null));
  const inputs: ResolverFileInput[] =
    snapshot instanceof Map
      ? [...(snapshot as ReadonlyMap<string, string>).entries()].map(([path, content]) => ({ path, content }))
      : [...(snapshot as readonly ResolverFileInput[])];
  const grammarAvailable = new Map<string, boolean>();
  const facts: SyntaxFileFacts[] = [];
  for (const input of inputs) {
    const normalized = normalizeWorkspacePath(input.path);
    const path = normalized ?? input.path;
    const grammar = syntaxGrammarForPath(path);
    if (grammar === null) {
      facts.push(emptyFacts(path, "unsupported-extension", `unsupported-extension: no syntax grammar for path "${path}"; handled by caller`));
      continue;
    }
    if (resolvedBackend === null) {
      facts.push(emptyFacts(path, "grammar-unavailable", "grammar-unavailable: optional @ast-grep/napi backend could not be loaded"));
      continue;
    }
    let available = grammarAvailable.get(grammar);
    if (available === undefined) {
      available = resolvedBackend.ensureLanguage !== undefined
        ? await resolvedBackend.ensureLanguage(grammar).catch(() => false)
        : true;
      grammarAvailable.set(grammar, available);
    }
    if (!available) {
      facts.push(emptyFacts(path, "grammar-unavailable", `grammar-unavailable: grammar "${grammar}" is not available in the supplied backend`));
      continue;
    }
    facts.push(extractSyntaxFactsFromSource(input.content, { path, backend: resolvedBackend, grammar }));
  }
  return createResolverGraph(snapshot, facts, resolverOptions);
}
