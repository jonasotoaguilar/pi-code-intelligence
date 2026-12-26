/**
 * Offline CIE vs Bash-equivalent vs CodeGraph comparison harness (T7, S2-S3/S5/S7).
 *
 * Repeatable, local-only measurement on real public projects and fixtures:
 * - CIE: committed syntax/multilang extractors + snapshot/query layer
 *   (`lib/code-intelligence/{syntax,syntax-multilang,snapshot,query}.ts`), read-only.
 * - Bash equivalent: bounded `rg` (else `grep`, else node fs) child processes with
 *   argv arrays (never a shell), corresponding to the same questions.
 * - CodeGraph: only on disposable temp copies (synthetic fixture + optionally the
 *   small express cache) with bounded timeouts; never installed, downloaded, or
 *   indexed in place. Unavailable/oversized cases degrade to a recorded skip.
 *
 * No network, no paid/model runs, no private material, no production changes.
 * External inputs are optional: missing caches/Serena fixtures fall back to the
 * self-contained embedded fixtures below, so the run never fails on absence.
 *
 * Run: `node benchmarks/cie/compare.ts [--help]`
 * Outputs: `benchmarks/reports/cie-offline-compare.md` +
 *          `benchmarks/cie/cie-offline-compare.json` by default `--out-md`/
 *          `--out-json` override both; the rendered report names the actual
 *          JSON twin path used for the run.
 */

import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  HONO_SPLIT_MIDDLEWARE,
  NEST_EXECUTION_CONTEXT_DIRECT_IMPORTERS,
  NEST_EXECUTION_CONTEXT_HOST_CALLERS,
  NEST_EXECUTION_CONTEXT_VIA_REEXPORT_IMPORTERS,
  NEST_HELPERS_AFFECTED,
  NEST_HELPERS_UNAFFECTED,
  VITEST_FLOW,
  VITEST_STRINGIFY_CALLERS,
  FASTIFY_REQUEST_FLOW,
} from "../agents/corpus/arch/tasks.ts";
import { loadWorkspaceSnapshot } from "../../lib/code-intelligence/snapshot.ts";
import {
  buildQueryWorkspace,
  isTestPath,
  queryCallers,
  queryExportChain,
  queryImpact,
  queryImporters,
  queryStatements,
  queryTests,
  type CieQueryWorkspace,
} from "../../lib/code-intelligence/query.ts";
import {
  extractSyntaxFactsFromFile,
  syntaxGrammarForPath,
  type SyntaxFileFacts,
} from "../../lib/code-intelligence/syntax.ts";
import {
  extractMultilangSyntaxFactsFromFile,
  extractMultilangSyntaxFactsFromSourceAsync,
  multilangGrammarForPath,
  loadDefaultMultilangBackend,
  preloadWasmGrammars,
  wasmSyntaxStats,
  type MultilangSyntaxFileFacts,
} from "../../lib/code-intelligence/syntax-multilang.ts";
import { WASM_GRAMMARS } from "../../lib/code-intelligence/wasm-syntax.ts";
import { REAL_REPO_GAPS, REAL_REPO_GOLD_CASES, type RealRepoGap } from "./real-repo-matrix.ts";

export { REAL_REPO_GAPS, REAL_REPO_GOLD_CASES, type RealRepoGap };

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested; no I/O)
// ---------------------------------------------------------------------------

/** UTF-8 byte length of a string — the harness's primary size metric. */
export function byteLen(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** Token proxy used across this repo's probes: bytes / 4, rounded up. */
export function tokenProxy(bytes: number): number {
  return Math.ceil(Math.max(0, bytes) / 4);
}

export interface SetMetrics {
  readonly expectedCount: number;
  readonly actualCount: number;
  readonly hits: number;
  readonly recall: number;
  readonly precision: number;
  readonly jaccard: number;
  readonly missed: readonly string[];
  readonly extra: readonly string[];
}

/**
 * Empty-expected recall convention for THIS harness: 1 (vacuous set equality — nothing expected,
 * nothing missed). Deliberately NOT the retrieval harness convention
 * (`benchmarks/retrieval/metrics.ts` `EMPTY_GOLD_RECALL` = 0, where a no-gold query is scored by
 * abstention instead): never compare a raw recall across the two harnesses on an empty set.
 */
export const EMPTY_EXPECTED_RECALL = 1;

/** Exact-set comparison of expected (gold) vs actual values. */
export function setMetrics(expected: readonly string[], actual: readonly string[]): SetMetrics {
  const exp = new Set(expected);
  const act = new Set(actual);
  const missed = [...exp].filter((v) => !act.has(v)).sort();
  const extra = [...act].filter((v) => !exp.has(v)).sort();
  const hits = exp.size - missed.length;
  return {
    expectedCount: exp.size,
    actualCount: act.size,
    hits,
    recall: exp.size === 0 ? EMPTY_EXPECTED_RECALL : hits / exp.size,
    precision: act.size === 0 ? 1 : hits / act.size,
    jaccard: exp.size + act.size - hits === 0 ? 1 : hits / (exp.size + act.size - hits),
    missed,
    extra,
  };
}

export function dedupeSorted(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort();
}

export interface FileCandidate {
  readonly path: string;
  readonly bytes: number;
}

/**
 * Deterministic bounded file selection: sort by path, take files until either
 * the file-count cap or the total-bytes cap would be exceeded.
 */
export function selectBoundedFiles(
  files: readonly FileCandidate[],
  maxFiles: number,
  maxBytes: number,
): { readonly selected: readonly FileCandidate[]; readonly truncated: boolean; readonly totalBytes: number } {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const selected: FileCandidate[] = [];
  let totalBytes = 0;
  let truncated = sorted.length > 0 && maxFiles <= 0;
  for (const file of sorted) {
    if (selected.length >= maxFiles) {
      truncated = true;
      break;
    }
    if (totalBytes + file.bytes > maxBytes) {
      truncated = true;
      continue;
    }
    selected.push(file);
    totalBytes += file.bytes;
  }
  if (selected.length < sorted.length && totalBytes >= 0 && maxBytes <= 0) truncated = true;
  return { selected, truncated: truncated || selected.length < sorted.length, totalBytes };
}

/** Language label for a path, via the committed CIE grammar maps; null outside CIE grammars. */
export function languageForPath(path: string): string | null {
  if (syntaxGrammarForPath(path) !== null) return "typescript";
  return multilangGrammarForPath(path);
}

/**
 * argv safety for execFile (no shell is ever used): every arg must be a
 * non-empty string without NUL/control characters. Pattern values that could
 * look like flags are protected by a `--` separator at build time (buildRgArgs).
 */
export function isSafeExecArgv(file: string, args: readonly string[]): boolean {
  if (file.length === 0 || /[\u0000-\u001f\u007f]/.test(file)) return false;
  return args.every((a) => typeof a === "string" && !/[\u0000-\u001f\u007f]/.test(a));
}

/** Builds the bounded ripgrep argv for one word/alternation content search. */
export function buildRgArgs(pattern: string, scopePath: string, maxCountPerFile: number): readonly string[] {
  return ["-n", "--no-heading", "--max-count", String(Math.max(1, Math.floor(maxCountPerFile))), pattern, "--", scopePath];
}

/** Builds the bounded grep argv (fallback when rg is absent). */
export function buildGrepArgs(pattern: string, scopePath: string): readonly string[] {
  return ["-rnw", "--exclude-dir=node_modules", "--exclude-dir=.git", "--exclude-dir=.codegraph", "--exclude-dir=dist", "--exclude-dir=build", pattern, "--", scopePath];
}

/** Parses file paths out of `rg -n` / `grep -n` output lines (`path:line:text`). */
export function extractMatchFiles(stdout: string): readonly string[] {
  const files: string[] = [];
  for (const line of stdout.split("\n")) {
    const match = /^(.+?):\d+:(?:.*)$/.exec(line);
    if (match?.[1] !== undefined) files.push(match[1].replace(/^\.\//, ""));
  }
  return dedupeSorted(files);
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface CompareOptions {
  readonly repos: readonly string[] | null;
  readonly realReposRoot: string;
  readonly includeRealRepos: boolean;
  readonly maxFiles: number;
  readonly maxBytes: number;
  readonly langMaxFiles: number;
  readonly timeoutMs: number;
  readonly bashTimeoutMs: number;
  readonly maxBufferBytes: number;
  readonly codegraph: "auto" | "off";
  readonly includeSerena: boolean;
  readonly outMd: string;
  readonly outJson: string;
  readonly help: boolean;
}

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function defaultRealReposRoot(repoRoot: string = REPO_ROOT): string {
  return join(repoRoot, "benchmarks", ".real-repos");
}

/**
 * Resolve the real-repos base root, clamped inside the project: relative
 * inputs resolve against the repo root; absolute inputs must already be
 * inside it. Anything escaping the project clamps to the default
 * benchmarks/.real-repos (never a path outside the project).
 */
export function resolveRealReposRoot(input: string | undefined, repoRoot: string = REPO_ROOT): string {
  const fallback = defaultRealReposRoot(repoRoot);
  if (input === undefined || input === "") return fallback;
  const resolved = resolve(repoRoot, input);
  if (resolved === repoRoot || resolved.startsWith(repoRoot + sep)) return resolved;
  return fallback;
}

/**
 * Resolve one real repo dir under the base root. Returns null for empty,
 * absolute, or traversal inputs that would escape the base root.
 */
export function resolveRealRepoDir(baseRoot: string, realRepoDir: string): string | null {
  if (realRepoDir === "" || realRepoDir.startsWith("/") || /^[A-Za-z]:/.test(realRepoDir)) return null;
  const resolved = resolve(baseRoot, realRepoDir);
  if (resolved !== baseRoot && !resolved.startsWith(resolve(baseRoot) + sep)) return null;
  if (resolved === resolve(baseRoot)) return null;
  return resolved;
}

/** Short commit for a copied real repo, read from its .git without running git; null when unavailable. */
export function readGitCommitShort(root: string): string | null {
  try {
    let gitDir = join(root, ".git");
    const headPath = join(gitDir, "HEAD");
    if (!existsSync(headPath)) return null;
    let head = readFileSync(headPath, "utf8").trim();
    if (head.startsWith("gitdir:")) {
      gitDir = resolve(root, head.slice("gitdir:".length).trim());
      head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    }
    if (!head.startsWith("ref:")) return head.length > 0 ? head.slice(0, 12) : null;
    const ref = head.slice("ref:".length).trim();
    const refPath = join(gitDir, ref);
    if (existsSync(refPath)) {
      const sha = readFileSync(refPath, "utf8").trim();
      return sha.length > 0 ? sha.slice(0, 12) : null;
    }
    const packed = join(gitDir, "packed-refs");
    if (existsSync(packed)) {
      for (const line of readFileSync(packed, "utf8").split("\n")) {
        if (line.endsWith(` ${ref}`)) return line.slice(0, 12);
      }
    }
    return null;
  } catch {
    return null;
  }
}
const DEFAULT_CACHE = join(process.env["HOME"] ?? tmpdir(), ".cache", "pi-code-intelligence", "bench-repos");
const DEFAULT_SERENA = "/home/sv-home/dev/upstream/serena/test/resources/repos";

export const KNOWN_REPOS: Readonly<Record<string, string>> = Object.freeze({
  express: join(DEFAULT_CACHE, "github.com-expressjs-express"),
  fastify: join(DEFAULT_CACHE, "github.com-fastify-fastify"),
  hono: join(DEFAULT_CACHE, "github.com-honojs-hono"),
  nest: join(DEFAULT_CACHE, "github.com-nestjs-nest"),
  vitest: join(DEFAULT_CACHE, "github.com-vitest-dev-vitest"),
});

const KNOWN_LANGUAGES: readonly string[] = [
  "python", "rust", "go", "java", "cpp", "csharp", "ruby", "lua", "bash", "json", "yaml", "php", "typescript",
  "vue", "svelte", "astro", "xml", "properties", "liquid", "twig",
  "arkts", "razor", "swift", "kotlin", "dart", "pascal", "scala", "luau", "objc", "r", "solidity", "nix",
  "cfml", "cfscript", "cfquery", "cobol", "vbnet", "erlang", "terraform",
];

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function parseCompareArgs(argv: readonly string[]): CompareOptions {
  const value = (name: string): string | undefined => {
    const prefix = `--${name}=`;
    const hit = argv.find((a) => a.startsWith(prefix));
    return hit === undefined ? undefined : hit.slice(prefix.length);
  };
  const flag = (name: string): boolean => argv.includes(`--${name}`);
  const reposRaw = value("repos");
  return {
    repos: reposRaw === undefined || reposRaw === "" ? null : reposRaw.split(",").map((s) => s.trim()).filter((s) => s.length > 0),
    realReposRoot: resolveRealReposRoot(value("real-repos-root")),
    includeRealRepos: !flag("no-real-repos"),
    maxFiles: clampInt(value("max-files"), 6000, 1, 10_000),
    maxBytes: clampInt(value("max-bytes"), 128 * 1024 * 1024, 1024, 512 * 1024 * 1024),
    langMaxFiles: clampInt(value("lang-max-files"), 60, 1, 500),
    timeoutMs: clampInt(value("timeout-ms"), 180_000, 1_000, 600_000),
    bashTimeoutMs: clampInt(value("bash-timeout-ms"), 30_000, 100, 300_000),
    maxBufferBytes: clampInt(value("max-buffer-bytes"), 4 * 1024 * 1024, 4096, 64 * 1024 * 1024),
    codegraph: flag("no-codegraph") ? "off" : "auto",
    includeSerena: !flag("no-serena"),
    outMd: value("out-md") ?? join(REPO_ROOT, "benchmarks", "reports", "cie-offline-compare.md"),
    outJson: value("out-json") ?? join(REPO_ROOT, "benchmarks", "cie", "cie-offline-compare.json"),
    help: flag("help") || argv.includes("-h"),
  };
}

export const HELP_TEXT = [
  "CIE vs Bash vs CodeGraph — offline comparison harness (T7)",
  "",
  "Usage: node benchmarks/cie/compare.ts [options]",
  "  --repos=express,fastify,hono,nest,vitest  cached JS/TS repos to include (default: all present)",
  "  --max-files=N        snapshot file cap per repo (default 6000, max 10000)",
  "  --max-bytes=N        snapshot total-bytes cap per repo (default 134217728)",
  "  --lang-max-files=N   files per multi-language fixture (default 60)",
  "  --timeout-ms=N       per-phase timeout (default 180000)",
  "  --bash-timeout-ms=N  per bash-command timeout (default 30000)",
  "  --max-buffer-bytes=N output cap per child command (default 4194304)",
  "  --no-codegraph       skip CodeGraph probes entirely",
  "  --no-serena          skip the upstream Serena multi-language fixtures",
  "  --real-repos-root=PATH  base root for real repos (default benchmarks/.real-repos, clamped inside the project)",
  "  --no-real-repos      skip the real-repo gold matrix (benchmarks/.real-repos)",
  "  --out-md=PATH        markdown report path (default benchmarks/reports/cie-offline-compare.md)",
  "  --out-json=PATH      JSON report path (default benchmarks/cie/cie-offline-compare.json); the markdown twin line names the path actually used",
  "",
  "Safety: read-only on caches/fixtures; CodeGraph indexes only temp copies;",
  "no network, no installs, no model runs, argv-only child processes (no shell).",
].join("\n");

// ---------------------------------------------------------------------------
// Bounded child process runner (execFile, no shell)
// ---------------------------------------------------------------------------

export interface BoundedRunResult {
  readonly status: "ok" | "exit-nonzero" | "timeout" | "unavailable" | "rejected-argv" | "output-truncated";
  readonly stdout: string;
  readonly stderr: string;
  readonly ms: number;
  readonly bytes: number;
  readonly exitCode: number | null;
}

export async function runBounded(
  file: string,
  args: readonly string[],
  opts: { readonly cwd?: string; readonly timeoutMs: number; readonly maxBufferBytes: number },
): Promise<BoundedRunResult> {
  const started = Date.now();
  if (!isSafeExecArgv(file, args)) {
    return { status: "rejected-argv", stdout: "", stderr: "unsafe argv rejected", ms: 0, bytes: 0, exitCode: null };
  }
  return await new Promise<BoundedRunResult>((resolveRun) => {
    execFile(
      file,
      [...args],
      { cwd: opts.cwd, timeout: opts.timeoutMs, maxBuffer: opts.maxBufferBytes, shell: false, encoding: "utf8" },
      (error, stdout, stderr) => {
        const out = typeof stdout === "string" ? stdout : "";
        const err = typeof stderr === "string" ? stderr : "";
        const ms = Date.now() - started;
        if (error !== null && error !== undefined) {
          const code = (error as NodeJS.ErrnoException).code;
          const killed = (error as { killed?: boolean }).killed === true;
          if (code === "ENOENT") {
            resolveRun({ status: "unavailable", stdout: out, stderr: err, ms, bytes: byteLen(out), exitCode: null });
          } else if (killed || (error as { signal?: string }).signal !== undefined) {
            resolveRun({ status: "timeout", stdout: out, stderr: err, ms, bytes: byteLen(out), exitCode: null });
          } else if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || /maxBuffer/i.test(error.message)) {
            resolveRun({ status: "output-truncated", stdout: out, stderr: err, ms, bytes: byteLen(out), exitCode: null });
          } else {
            resolveRun({ status: "exit-nonzero", stdout: out, stderr: err, ms, bytes: byteLen(out), exitCode: typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : null });
          }
          return;
        }
        resolveRun({ status: "ok", stdout: out, stderr: err, ms, bytes: byteLen(out), exitCode: 0 });
      },
    );
  });
}

async function probeTool(file: string, versionArgs: readonly string[], opts: CompareOptions): Promise<{ readonly available: boolean; readonly version: string | null }> {
  const run = await runBounded(file, versionArgs, { timeoutMs: Math.min(5000, opts.bashTimeoutMs), maxBufferBytes: 64 * 1024 });
  if (run.status !== "ok") return { available: false, version: null };
  const first = (run.stdout.trim().split("\n")[0] ?? "").trim();
  return { available: true, version: first === "" ? null : first.slice(0, 120) };
}

// ---------------------------------------------------------------------------
// Report types
// ---------------------------------------------------------------------------

export interface ApproachResult {
  readonly status: string;
  readonly ms: number;
  readonly outputBytes: number;
  readonly tokensProxy: number;
  readonly calls: number;
  readonly answerFiles: readonly string[];
  readonly answerLines: readonly string[];
  readonly metrics?: SetMetrics;
  readonly detail: string;
}

export interface CodegraphRelationOutcome {
  readonly relation: "query" | "callers" | "impact" | "importers";
  readonly status: string;
  readonly files: readonly string[];
  readonly bytes: number;
  readonly ms: number;
  readonly detail?: string;
  readonly metrics?: SetMetrics;
}

export interface CieRelationMetrics {
  readonly definitions?: SetMetrics;
  readonly callers?: SetMetrics;
  readonly importers?: SetMetrics;
  readonly impact?: SetMetrics;
  readonly tests?: SetMetrics;
}

export interface CaseProvenance {
  readonly repoDir: string;
  readonly repoLabel?: string;
  readonly commit: string | null;
  readonly realReposRoot: string;
}

export interface CaseResult {
  readonly id: string;
  readonly kind: "gold-js" | "real-js" | "multilang" | "gold-multilang" | "gold-real-repo" | "fallback";
  readonly language: string;
  readonly project: string;
  readonly rootKind: string;
  readonly filesScanned: number;
  readonly sourceBytes: number;
  readonly truncatedScope: boolean;
  readonly cie: ApproachResult;
  readonly cieRelations?: CieRelationMetrics;
  readonly provenance?: CaseProvenance;
  readonly bash: ApproachResult;
  readonly codegraph: {
    readonly status: string;
    readonly available: boolean;
    readonly initMs: number | null;
    readonly queryMs: number | null;
    readonly outputBytes: number;
    readonly tokensProxy: number;
    readonly answerFiles: readonly string[];
    readonly detail: string;
    readonly metrics?: SetMetrics;
    /** Per-relation CodeGraph evidence (query/callers/impact measured; importers not-available when the CLI has no command). */
    readonly relations?: readonly CodegraphRelationOutcome[];
  };
  readonly notes: readonly string[];
}

export interface CompareReport {
  readonly generatedAt: string;
  readonly nodeVersion: string;
  readonly options: {
    readonly maxFiles: number;
    readonly maxBytes: number;
    readonly langMaxFiles: number;
    readonly codegraph: string;
    readonly includeSerena: boolean;
    readonly realReposRoot?: string;
    readonly includeRealRepos?: boolean;
    /** Actual JSON twin path for this run (`--out-json` override or the default); rendered verbatim in the report footer. */
    readonly outJson?: string;
  };
  /** Real-repo languages with no source-derived gold (honest gaps, never silent skips). */
  readonly realRepoGaps?: readonly RealRepoGap[];
  readonly tools: {
    readonly rg: { readonly available: boolean; readonly version: string | null };
    readonly grep: { readonly available: boolean; readonly version: string | null };
    readonly codegraph: { readonly available: boolean; readonly version: string | null };
  };
  readonly reposPresent: Readonly<Record<string, boolean>>;
  readonly serenaPresent: boolean;
  /** Exact CodeGraph-vs-CIE language coverage matrix (T22); see codegraphLanguageMatrix(). */
  readonly codegraphLanguageGap?: readonly CodegraphLanguageRow[];
  /** Measured WASM runtime evidence (lazy loads, parse ms, cache per scope) + RSS at report time. */
  readonly wasmRuntime?: {
    readonly loadedGrammars: readonly string[];
    readonly loadedGrammarPaths?: Readonly<Record<string, string>>;
    readonly scopes: Readonly<Record<string, { readonly parses: number; readonly cacheHits: number; readonly cacheMisses: number; readonly parseMs: number; readonly entries: number }>>;
    readonly rssBytes: number;
    /** Cold WASM init+grammar-load ms, measured before per-case warm timers; never billed inside a case's ms. */
    readonly coldStartMs?: number;
    readonly preloadMs?: number;
    readonly initMs?: number | null;
    readonly grammarLoadMs?: number;
    readonly grammarLoadMsByGrammar?: Readonly<Record<string, number>>;
    readonly maxCacheScopes?: number;
  };
  readonly cases: readonly CaseResult[];
  readonly summary: {
    readonly totalCases: number;
    readonly goldCases: number;
    readonly cieWinsBytes: number;
    readonly bashWinsBytes: number;
    readonly defects: readonly string[];
  };
}

// ---------------------------------------------------------------------------
// Small filesystem helpers (read-only walks; writes only under temp dirs)
// ---------------------------------------------------------------------------

function toPosix(p: string): string {
  return p.split(sep).join("/");
}

function walkFilesBounded(root: string, opts: { readonly maxFiles: number; readonly maxFileBytes: number; readonly accept: (rel: string) => boolean }): { readonly files: readonly string[]; readonly truncated: boolean } {
  const out: string[] = [];
  let truncated = false;
  const queue: string[] = [root];
  const skipDirs = new Set([".git", "node_modules", ".codegraph", "dist", "build", "coverage", "target", ".cache"]);
  while (queue.length > 0) {
    const dir = queue.shift() as string;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) queue.push(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = toPosix(relative(root, abs));
      if (!opts.accept(rel)) continue;
      let size = 0;
      try {
        size = statSync(abs).size;
      } catch {
        continue;
      }
      if (size > opts.maxFileBytes) continue;
      if (out.length >= opts.maxFiles) {
        truncated = true;
        continue;
      }
      out.push(abs);
    }
  }
  out.sort();
  return { files: out, truncated };
}

function renderLines(lines: readonly string[]): { readonly outputBytes: number; readonly tokensProxy: number } {
  const text = lines.join("\n") + (lines.length > 0 ? "\n" : "");
  const bytes = byteLen(text);
  return { outputBytes: bytes, tokensProxy: tokenProxy(bytes) };
}

function failedApproach(status: string, detail: string, ms = 0): ApproachResult {
  return { status, ms, outputBytes: 0, tokensProxy: 0, calls: 0, answerFiles: [], answerLines: [], detail };
}

// ---------------------------------------------------------------------------
// Bash-equivalent search
// ---------------------------------------------------------------------------

interface BashSearchOutcome {
  readonly result: ApproachResult;
  readonly files: readonly string[];
}

async function bashSearch(
  root: string,
  pattern: string,
  opts: CompareOptions & { readonly tools: CompareReport["tools"]; readonly scopePath?: string; readonly word?: boolean; readonly goldFiles?: readonly string[] },
): Promise<BashSearchOutcome> {
  const scope = opts.scopePath ?? ".";
  const started = Date.now();
  let run: BoundedRunResult;
  let toolName: string;
  if (opts.tools.rg.available) {
    toolName = "rg";
    const args = opts.word === false
      ? ["-n", "--no-heading", "--max-count", "200", pattern, "--", scope]
      : buildRgArgs(pattern, scope, 200);
    run = await runBounded("rg", args, { cwd: root, timeoutMs: opts.bashTimeoutMs, maxBufferBytes: opts.maxBufferBytes });
  } else if (opts.tools.grep.available) {
    toolName = "grep";
    run = await runBounded("grep", buildGrepArgs(pattern, scope), { cwd: root, timeoutMs: opts.bashTimeoutMs, maxBufferBytes: opts.maxBufferBytes });
  } else {
    // Node-fs fallback: same word/alternation semantics over bounded files.
    toolName = "node-fs";
    const regex = new RegExp(pattern.split("|").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
    const walk = walkFilesBounded(root, {
      maxFiles: opts.maxFiles,
      maxFileBytes: 1024 * 1024,
      accept: (rel) => languageForPath(rel) !== null,
    });
    const lines: string[] = [];
    let bytes = 0;
    for (const abs of walk.files) {
      if (bytes > opts.maxBufferBytes) break;
      let content: string;
      try {
        content = readFileSync(abs, "utf8");
      } catch {
        continue;
      }
      const rel = toPosix(relative(root, abs));
      content.split("\n").forEach((line, i) => {
        regex.lastIndex = 0;
        if (regex.test(line)) lines.push(`${rel}:${String(i + 1)}:${line.slice(0, 300)}`);
      });
      bytes += byteLen(content);
    }
    const stdout = lines.join("\n");
    const files = extractMatchFiles(stdout);
    const result: ApproachResult = {
      status: "ok",
      ms: Date.now() - started,
      outputBytes: byteLen(stdout),
      tokensProxy: tokenProxy(byteLen(stdout)),
      calls: 1,
      answerFiles: files,
      answerLines: lines,
      ...(opts.goldFiles !== undefined ? { metrics: setMetrics(opts.goldFiles, files) } : {}),
      detail: `${toolName} word search for ${JSON.stringify(pattern)} in ${scope}`,
    };
    return { result, files };
  }
  const files = extractMatchFiles(run.stdout);
  const result: ApproachResult = {
    status: run.status === "ok" || run.status === "output-truncated" ? "ok" : run.status,
    ms: run.ms,
    outputBytes: run.bytes,
    tokensProxy: tokenProxy(run.bytes),
    calls: 1,
    answerFiles: files,
    answerLines: run.stdout.split("\n").filter((l) => l.length > 0),
    ...(opts.goldFiles !== undefined ? { metrics: setMetrics(opts.goldFiles, files) } : {}),
    detail: `${toolName} search ${JSON.stringify(pattern)} in ${scope}; exit=${String(run.exitCode)}${run.status === "output-truncated" ? "; output truncated at cap" : ""}`,
  };
  return { result, files };
}

// ---------------------------------------------------------------------------
// CIE workspace (JS/TS snapshot + query layer)
// ---------------------------------------------------------------------------

interface CieWorkspaceOutcome {
  readonly ws: CieQueryWorkspace | null;
  readonly filesScanned: number;
  readonly sourceBytes: number;
  readonly truncatedScope: boolean;
  readonly buildMs: number;
  readonly snapshotMs: number;
  readonly detail: string;
}

async function buildCieWorkspace(root: string, opts: CompareOptions): Promise<CieWorkspaceOutcome> {
  const t0 = Date.now();
  const snapStart = Date.now();
  const outcome = await loadWorkspaceSnapshot({ root, maxFiles: opts.maxFiles, maxBytes: opts.maxBytes, deadlineMs: opts.timeoutMs });
  const snapshotMs = Date.now() - snapStart;
  if (outcome.status !== "loaded") {
    return { ws: null, filesScanned: 0, sourceBytes: 0, truncatedScope: false, buildMs: Date.now() - t0, snapshotMs, detail: `snapshot ${outcome.status}` };
  }
  const snap = outcome.snapshot;
  const ws = await buildQueryWorkspace(snap.files);
  return {
    ws,
    filesScanned: snap.stats.files,
    sourceBytes: snap.stats.bytes,
    truncatedScope: snap.truncated,
    buildMs: Date.now() - t0,
    snapshotMs,
    detail: `snapshot ${snap.stats.files} files/${snap.stats.bytes} B in ${String(snapshotMs)} ms; truncated=${String(snap.truncated)}`,
  };
}

function goldFlowDeclarationMetrics(ws: CieQueryWorkspace, flow: readonly string[]): { readonly hits: number; readonly total: number; readonly lines: readonly string[] } {
  let hits = 0;
  const lines: string[] = [];
  for (const entry of flow) {
    const parts = entry.split(":");
    const name = parts[parts.length - 1] as string;
    const line = Number(parts[parts.length - 2]);
    const file = parts.slice(0, -2).join(":");
    const facts = ws.factsByPath.get(file);
    const hit = facts !== undefined && facts.declarations.some((d) => d.name === name && d.range.startLine === line);
    if (hit) hits += 1;
    lines.push(`${hit ? "hit" : "miss"} ${entry}`);
  }
  return { hits, total: flow.length, lines };
}

// ---------------------------------------------------------------------------
// Embedded fallback fixtures (always available, no external input)
// ---------------------------------------------------------------------------

const FALLBACK_FILES: Readonly<Record<string, string>> = Object.freeze({
  "package.json": JSON.stringify({ name: "cie-fallback", type: "module", exports: { "./display": "./src/display.ts", "./barrel": "./src/barrel.ts" } }, null, 2) + "\n",
  "src/display.ts": "export function stringify(value: unknown): string {\n  return JSON.stringify(value);\n}\n",
  "src/barrel.ts": "export { stringify } from \"./display\";\n",
  "src/user.ts": "import { stringify as s } from \"./display\";\nexport function show(v: unknown) {\n  const a = s(v);\n  const b = JSON.stringify(v);\n  return a + b;\n}\n",
  "src/host.ts": "import { stringify } from \"./display\";\nexport function render(v: unknown) {\n  return stringify(v);\n}\n",
  "src/barrel-user.ts": "import { stringify } from \"./barrel\";\nexport const viaBarrel = stringify({});\n",
  "src/import-only.ts": "import { stringify } from \"./display\";\nexport const alias = stringify;\n",
  "src/show.test.ts": "import { stringify as ts } from \"./display\";\nexport function check(v: unknown) {\n  return ts(v);\n}\n",
  "sample.py": "import os\nfrom collections import OrderedDict\n\ndef helper(x):\n    return str(x)\n\ndef greet(name):\n    return helper(name)\n",
  "main.go": "package main\n\nimport \"fmt\"\n\nfunc Greet() string { return fmt.Sprint(\"hi\") }\n\nfunc main() { fmt.Println(Greet()) }\n",
  "lib.rs": "use std::fmt;\n\npub fn greet() -> String { fmt::format(format_args!(\"hi\")) }\n\nfn main() { let _ = greet(); }\n",
  "Main.java": "import java.util.List;\n\npublic class Main {\n    public static String greet() { return \"hi\"; }\n    public static void main(String[] args) { List.of(greet()); }\n}\n",
  "Program.cs": "using System;\n\npublic class Program {\n    public static string Greet() { return \"hi\"; }\n    public static void Main() { Console.WriteLine(Greet()); }\n}\n",
  "main.rb": "require_relative 'lib'\n\ndef greet(name)\n  helper(name)\nend\n",
  "main.lua": "local mod = require(\"mod\")\n\nlocal function greet()\n  return mod.help()\nend\n\nreturn greet\n",
  "run.sh": "#!/usr/bin/env bash\nsource ./utils.sh\nexport GREETING=hi\n\ngreet() {\n  echo \"$GREETING\"\n}\n\ngreet\n",
  "demo.cpp": "#include <string>\n\nstd::string greet() { return \"hi\"; }\n\nint main() { return greet().empty() ? 1 : 0; }\n",
  "data.json": "{\n  \"name\": \"cie-fallback\",\n  \"version\": \"0.1.0\",\n  \"private\": true\n}\n",
  "config.yaml": "name: cie-fallback\nversion: 0.1.0\nfeatures:\n  cie: true\n",
  "Greeter.swift": "import Foundation\nclass Greeter {\n  func greet() { helper() }\n}\nfunc helper() {}\n",
  "greeter.dart": "import 'src/helper.dart';\nclass Greeter {\n  String greet() { return helper(); }\n}\nString helper() => 'x';\n",
  "main.tf": "variable \"region\" {}\nmodule \"vpc\" { source = \"./vpc\" }\n",
});

const FALLBACK_GOLD_CALLERS: readonly string[] = ["src/barrel-user.ts", "src/host.ts", "src/user.ts"];
const FALLBACK_GOLD_TESTS: readonly string[] = ["src/show.test.ts"];

// ---------------------------------------------------------------------------
// Per-language gold cases (T21, S2/S8/S10): hand-derived from the Serena
// test_repo fixtures. Definitions are exact file:line:name facts read from
// the fixture sources; callers/importers/tests are the files that visibly
// import or call the target in those sources. Scopes are bounded and
// documented per case (whitelists/exclusions below are part of the gold:
// the gitignored duplicate Python tree, intentionally broken diagnostics
// samples, and the C++ subtrees outside the top-level pair are excluded so
// CIE, Bash and CodeGraph are compared on the identical file set via a
// scoped temp copy).
// ---------------------------------------------------------------------------

export interface GoldDefinition {
  readonly file: string;
  readonly line: number;
  readonly name: string;
}

export interface MultilangGoldCase {
  readonly id: string;
  readonly language: string;
  readonly serenaLanguage: string;
  readonly subpath: string;
  /** Real-repo case: directory under the real-repos base root (benchmarks/.real-repos by default). Resolved read-only; never mutated/indexed in place. */
  readonly realRepoDir?: string;
  /** Human-readable upstream repo label for provenance (e.g. apple/swift-log). */
  readonly repoLabel?: string;
  /** Gold files affected by changing the target (callers ∪ importers ∪ tests within scope). */
  readonly goldImpactFiles?: readonly string[];
  /** Root relative to the Serena language dir (e.g. scala's real sources live outside test_repo). */
  readonly rootFromLanguageDir?: string;
  /** Self-contained synthetic fixture (languages with no Serena fixture); written to a temp root, never read from disk inputs. */
  readonly embeddedFiles?: Readonly<Record<string, string>>;
  readonly targetFile: string;
  readonly exportedName: string;
  readonly definitions: readonly GoldDefinition[];
  readonly goldCallers: readonly string[];
  readonly goldImporters: readonly string[];
  readonly goldTests: readonly string[];
  readonly structural?: boolean;
  readonly includeFiles?: readonly string[];
  readonly excludePrefixes?: readonly string[];
  readonly excludeFiles?: readonly string[];
  readonly limitNote?: string;
}

export function goldDefinitionKey(def: GoldDefinition): string {
  return `${def.file}:${String(def.line)}:${def.name}`;
}

/** True when `rel` (workspace-relative to the gold root) is inside the gold scope. */
export function multilangGoldScopeIncludes(gold: MultilangGoldCase, rel: string): boolean {
  if (gold.includeFiles !== undefined) return gold.includeFiles.includes(rel);
  if (gold.excludeFiles?.includes(rel) === true) return false;
  if (gold.excludePrefixes?.some((p) => rel.startsWith(p)) === true) return false;
  return true;
}

export interface GoldDefinitionHits {
  readonly hits: number;
  readonly total: number;
  readonly missed: readonly string[];
  readonly actual: readonly string[];
  readonly lines: readonly string[];
}

/** Exact file:line:name hits of gold definitions against CIE multilang facts (declarations + structural keys). */
export function goldDefinitionHits(
  factsByPath: ReadonlyMap<string, { readonly declarations: readonly { readonly name: string | null; readonly range: { readonly startLine: number } }[]; readonly topLevelKeys: readonly { readonly name: string; readonly range: { readonly startLine: number } }[] }>,
  definitions: readonly GoldDefinition[],
): GoldDefinitionHits {
  const actualSet = new Set<string>();
  for (const [path, facts] of factsByPath) {
    for (const d of facts.declarations) {
      if (d.name !== null) actualSet.add(`${path}:${String(d.range.startLine)}:${d.name}`);
    }
    for (const k of facts.topLevelKeys) actualSet.add(`${path}:${String(k.range.startLine)}:${k.name}`);
  }
  const missed: string[] = [];
  const lines: string[] = [];
  for (const def of definitions) {
    const key = goldDefinitionKey(def);
    const hit = actualSet.has(key);
    if (!hit) missed.push(key);
    lines.push(`${hit ? "hit" : "miss"} ${key}`);
  }
  return { hits: definitions.length - missed.length, total: definitions.length, missed, actual: [...actualSet].sort(), lines };
}

/**
 * Definition keys that count as answers for one gold target: declarations in
 * the target's origin files (the target file plus every gold definition
 * file, e.g. C++ `b.hpp`+`b.cpp`) whose name is the queried export, a dotted
 * member of it (`calculator.add` for export `add`), or a gold definition
 * name (SFC components export `default` but are defined under their file-stem
 * name, e.g. `CalculatorButton`). Same-named declarations in other origin
 * files (a C# interface method, a Dart abstract-interface method) are real
 * declarations of a DIFFERENT origin symbol, not answers for this target.
 */
export function goldDefinitionActuals(
  actual: readonly string[],
  gold: Pick<MultilangGoldCase, "targetFile" | "exportedName" | "definitions">,
): readonly string[] {
  const originFiles = new Set<string>([gold.targetFile, ...gold.definitions.map((d) => d.file)]);
  const goldNames = new Set<string>(gold.definitions.map((d) => d.name));
  return actual.filter((key) => {
    const parts = key.split(":");
    const name = parts.slice(2).join(":");
    const file = parts.slice(0, -2).join(":");
    return (
      originFiles.has(file) &&
      (name === gold.exportedName || name.endsWith(`.${gold.exportedName}`) || goldNames.has(name))
    );
  });
}

/**
 * CIE impact files for gold comparison: downstream importers/tests/callers
 * plus re-exporters, EXCEPT the target file contributed only as an exporter
 * (being the definition origin is not being impacted by it). A self-reference
 * in the target file still counts, via the caller/importer/test sets.
 */
export function goldImpactActualFiles(parts: {
  readonly targetFile: string;
  readonly importerFiles: readonly string[];
  readonly testFiles: readonly string[];
  readonly callerFiles: readonly string[];
  readonly exporterFiles: readonly string[];
}): readonly string[] {
  return dedupeSorted([
    ...parts.importerFiles,
    ...parts.testFiles,
    ...parts.callerFiles,
    ...parts.exporterFiles.filter((f) => f !== parts.targetFile),
  ]);
}

/**
 * CodeGraph impact files for gold comparison, same rule as the CIE arm: the
 * definition-origin file (the target node itself in the impact payload) is
 * not counted as impacted unless the gold impact set includes it (a genuine
 * self-referential gold case, e.g. COBOL PERFORM in the same program).
 * The raw extracted file list is preserved in the relation outcome; only
 * the metric actual set applies this origin-artifact exclusion.
 */
export function codegraphImpactMetricFiles(
  files: readonly string[],
  targetFile: string | undefined,
  goldImpactFiles: readonly string[] | undefined,
): readonly string[] {
  if (targetFile === undefined || goldImpactFiles === undefined) return files;
  if (goldImpactFiles.includes(targetFile)) return files;
  return files.filter((f) => f !== targetFile);
}

/** Caller files from a CodeGraph `callers -j` payload (calls relationships only; imports-only file entries excluded). */
export function extractCodegraphCallerFiles(stdout: string, root: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(stdout) as unknown;
    const files = new Set<string>();
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }
      if (value !== null && typeof value === "object") {
        const rec = value as Record<string, unknown>;
        const rels = rec["relationships"];
        const fp = rec["filePath"];
        if (typeof fp === "string" && Array.isArray(rels) && (rels as unknown[]).includes("calls")) {
          files.add(fp.startsWith(root) ? toPosix(relative(root, fp)) : fp.replace(/^\.\//, ""));
        }
        for (const v of Object.values(rec)) visit(v);
      }
    };
    visit(parsed);
    if (files.size > 0) return dedupeSorted([...files]);
  } catch {
    // Non-JSON payload: fall through to the generic file extractor.
  }
  return extractCodegraphFiles(stdout, root);
}

export const MULTILANG_GOLD_CASES: readonly MultilangGoldCase[] = Object.freeze([
  {
    id: "gold-multilang-python", language: "python", serenaLanguage: "python", subpath: "",
    targetFile: "test_repo/models.py", exportedName: "create_user_object",
    definitions: [{ file: "test_repo/models.py", line: 88, name: "create_user_object" }],
    goldCallers: ["examples/user_management.py"], goldImporters: ["examples/user_management.py"], goldTests: [],
    excludePrefixes: ["ignore_this_dir_with_postfix/"],
  },
  {
    id: "gold-multilang-rust", language: "rust", serenaLanguage: "rust", subpath: "",
    targetFile: "src/lib.rs", exportedName: "add",
    definitions: [{ file: "src/lib.rs", line: 4, name: "add" }],
    goldCallers: ["src/main.rs"], goldImporters: ["src/main.rs"], goldTests: [],
    excludeFiles: ["Cargo.lock"],
    limitNote: "CIE callers miss calls nested inside macro invocations (println!(... add() ...)): syntax-multilang does not extract calls from macro arguments; importers/definitions are measured separately",
  },
  {
    id: "gold-multilang-go", language: "go", serenaLanguage: "go", subpath: "",
    targetFile: "main.go", exportedName: "Helper",
    definitions: [{ file: "main.go", line: 12, name: "Helper" }],
    goldCallers: ["main.go"], goldImporters: [], goldTests: [],
  },
  {
    id: "gold-multilang-java", language: "java", serenaLanguage: "java", subpath: "",
    targetFile: "src/main/java/test_repo/Utils.java", exportedName: "printHello",
    definitions: [{ file: "src/main/java/test_repo/Utils.java", line: 4, name: "printHello" }],
    goldCallers: ["src/main/java/test_repo/Main.java"], goldImporters: [], goldTests: [],
  },
  {
    id: "gold-multilang-c", language: "c", serenaLanguage: "cpp", subpath: "C",
    targetFile: "b.h", exportedName: "add",
    definitions: [{ file: "b.h", line: 3, name: "add" }],
    goldCallers: ["a.c"], goldImporters: ["a.c"], goldTests: [],
  },
  {
    id: "gold-multilang-cpp", language: "cpp", serenaLanguage: "cpp", subpath: "",
    targetFile: "b.hpp", exportedName: "add",
    definitions: [
      { file: "b.hpp", line: 3, name: "add" },
      { file: "b.cpp", line: 3, name: "add" },
    ],
    goldCallers: ["a.cpp"], goldImporters: ["a.cpp", "b.cpp"], goldTests: [],
    includeFiles: ["a.cpp", "b.cpp", "b.hpp"],
  },
  {
    id: "gold-multilang-csharp", language: "csharp", serenaLanguage: "csharp", subpath: "",
    targetFile: "Services/ConsoleGreeter.cs", exportedName: "FormatGreeting",
    definitions: [{ file: "Services/ConsoleGreeter.cs", line: 5, name: "FormatGreeting" }],
    goldCallers: ["Program.cs"], goldImporters: ["Program.cs"], goldTests: [],
  },
  {
    id: "gold-multilang-ruby", language: "ruby", serenaLanguage: "ruby", subpath: "",
    targetFile: "lib.rb", exportedName: "add",
    definitions: [{ file: "lib.rb", line: 2, name: "add" }],
    goldCallers: ["main.rb"], goldImporters: ["main.rb", "services.rb"], goldTests: [],
  },
  {
    id: "gold-multilang-lua", language: "lua", serenaLanguage: "lua", subpath: "",
    targetFile: "src/calculator.lua", exportedName: "add",
    definitions: [{ file: "src/calculator.lua", line: 6, name: "calculator.add" }],
    goldCallers: ["main.lua", "tests/test_calculator.lua"], goldImporters: ["main.lua", "tests/test_calculator.lua"], goldTests: ["tests/test_calculator.lua"],
    limitNote: "both main.lua and tests/test_calculator.lua require(\"src.calculator\") at source (main.lua:5, tests/test_calculator.lua:3), so both are importer gold; CIE surfaces the test file as a test importer",
  },
  {
    id: "gold-multilang-bash", language: "bash", serenaLanguage: "bash", subpath: "",
    targetFile: "main.sh", exportedName: "greet_user",
    definitions: [{ file: "main.sh", line: 11, name: "greet_user" }],
    goldCallers: ["main.sh"], goldImporters: [], goldTests: [],
    excludeFiles: ["diagnostics_sample.sh"],
  },
  {
    id: "gold-multilang-json", language: "json", serenaLanguage: "json", subpath: "", structural: true,
    targetFile: "config.json", exportedName: "app",
    definitions: [
      { file: "config.json", line: 2, name: "app" },
      { file: "config.json", line: 8, name: "database" },
      { file: "config.json", line: 14, name: "logging" },
      { file: "config.json", line: 19, name: "features" },
      { file: "data.json", line: 2, name: "users" },
      { file: "data.json", line: 16, name: "projects" },
    ],
    goldCallers: [], goldImporters: [], goldTests: [],
    excludeFiles: ["diagnostics_sample.json"],
  },
  {
    id: "gold-multilang-yaml", language: "yaml", serenaLanguage: "yaml", subpath: "", structural: true,
    targetFile: "config.yaml", exportedName: "app",
    definitions: [
      { file: "config.yaml", line: 2, name: "app" },
      { file: "config.yaml", line: 8, name: "database" },
      { file: "config.yaml", line: 15, name: "logging" },
      { file: "config.yaml", line: 22, name: "features" },
      { file: "data.yaml", line: 2, name: "users" },
      { file: "data.yaml", line: 25, name: "projects" },
      { file: "services.yml", line: 2, name: "version" },
      { file: "services.yml", line: 4, name: "services" },
      { file: "services.yml", line: 44, name: "networks" },
      { file: "services.yml", line: 50, name: "volumes" },
    ],
    goldCallers: [], goldImporters: [], goldTests: [],
    excludeFiles: ["diagnostics_sample.yaml"],
  },
  {
    id: "gold-multilang-php", language: "php", serenaLanguage: "php", subpath: "",
    targetFile: "helper.php", exportedName: "helperFunction",
    definitions: [{ file: "helper.php", line: 3, name: "helperFunction" }],
    goldCallers: ["index.php"], goldImporters: ["index.php"], goldTests: [],
    excludeFiles: ["diagnostics_sample.php", "drupal_module.module"],
    limitNote: "CIE resolves the require_once edge and the plain helperFunction() calls in index.php; PHP dynamic includes, inherited/trait method dispatch, and autoload-only (composer PSR-4 without a require) visibility are partial (see MULTILANG_RESOLVER_LIMITS.php)",
  },
  {
    id: "gold-multilang-vue", language: "vue", serenaLanguage: "vue", subpath: "",
    targetFile: "src/components/CalculatorButton.vue", exportedName: "default",
    definitions: [{ file: "src/components/CalculatorButton.vue", line: 1, name: "CalculatorButton" }],
    goldCallers: ["src/components/CalculatorInput.vue"], goldImporters: ["src/components/CalculatorInput.vue"], goldTests: [],
    excludeFiles: ["src/DiagnosticsSample.vue"],
    limitNote: "CIE resolves the default component import and the PascalCase <CalculatorButton> template usages in CalculatorInput.vue; template expressions (@click handlers, {{ }}) are not parsed as code, and calls from SFC scripts to TS/JS targets trace only within the multilang (SFC) graph",
  },
  {
    id: "gold-multilang-svelte", language: "svelte", serenaLanguage: "svelte", subpath: "",
    targetFile: "src/lib/components/Header.svelte", exportedName: "default",
    definitions: [{ file: "src/lib/components/Header.svelte", line: 1, name: "Header" }],
    goldCallers: ["src/routes/+layout.svelte"], goldImporters: ["src/routes/+layout.svelte"], goldTests: [],
    excludeFiles: ["src/lib/diagnostics_sample.svelte"],
    limitNote: "CIE resolves the $lib-aliased default import and the <Header /> template usage in +layout.svelte; Svelte template expressions are not parsed as code (runes like $derived are script facts only) and TS importers of Svelte module exports are outside the multilang graph",
  },
  {
    id: "gold-multilang-astro", language: "astro", serenaLanguage: "astro", subpath: "",
    targetFile: "src/components/Card.astro", exportedName: "default",
    definitions: [{ file: "src/components/Card.astro", line: 1, name: "Card" }],
    goldCallers: ["src/pages/index.astro"], goldImporters: ["src/pages/index.astro"], goldTests: [],
    limitNote: "CIE resolves the relative default import and the <Card /> template usage in index.astro; Astro template expressions ({formatTitle(title)}) are not parsed as code, so frontmatter functions used only in markup have no caller facts",
  },
  // --- T22 verifier parity extension (D): WASM-language gold on the pinned
  // Serena fixtures (definitions/callers read from the fixture sources;
  // CIE relationship resolution for member-call languages is name/file-based
  // within the snapshot, so several caller recalls below are honestly <1
  // and recorded as defects, not hidden) plus synthetic embedded fixtures
  // for languages with no Serena fixture (arkts/razor/cfml/cfscript/cfquery/
  // cobol/objc/vbnet). CodeGraph is attempted on a scoped temp copy for
  // every gold case; init/query outcomes are recorded exactly.
  {
    id: "gold-multilang-swift", language: "swift", serenaLanguage: "swift", subpath: "",
    targetFile: "src/utils.swift", exportedName: "calculateArea",
    definitions: [{ file: "src/utils.swift", line: 10, name: "calculateArea" }],
    goldCallers: ["src/main.swift"], goldImporters: [], goldTests: [],
    includeFiles: ["src/utils.swift", "src/main.swift"],
    limitNote: "CIE swift same-module member calls (Utils.calculateArea) resolve via unique type-owner matching within the snapshot; definitions are exact and CodeGraph parity is measured on the identical scoped copy",
  },
  {
    id: "gold-multilang-kotlin", language: "kotlin", serenaLanguage: "kotlin", subpath: "",
    targetFile: "src/main/kotlin/test_repo/Utils.kt", exportedName: "printHello",
    definitions: [{ file: "src/main/kotlin/test_repo/Utils.kt", line: 4, name: "printHello" }],
    goldCallers: ["src/main/kotlin/test_repo/Main.kt"], goldImporters: [], goldTests: [],
    includeFiles: ["src/main/kotlin/test_repo/Utils.kt", "src/main/kotlin/test_repo/Main.kt", "src/main/kotlin/test_repo/Model.kt", "src/main/kotlin/test_repo/ModelUser.kt"],
    limitNote: "CIE kotlin same-package object member calls (Utils.printHello) resolve via the package peer group and unique owner; definitions are exact",
  },
  {
    id: "gold-multilang-dart", language: "dart", serenaLanguage: "dart", subpath: "",
    targetFile: "lib/helper.dart", exportedName: "subtract",
    definitions: [{ file: "lib/helper.dart", line: 5, name: "subtract" }],
    goldCallers: ["lib/main.dart"], goldImporters: ["lib/main.dart"], goldTests: [],
    includeFiles: ["lib/helper.dart", "lib/main.dart"],
    limitNote: "CIE dart plain calls resolve through the library import when the name is unshadowed at top level; definitions/import statement are exact",
  },
  {
    id: "gold-multilang-pascal", language: "pascal", serenaLanguage: "pascal", subpath: "",
    targetFile: "lib/helper.pas", exportedName: "GetHelperMessage",
    definitions: [
      { file: "lib/helper.pas", line: 19, name: "GetHelperMessage" },
      { file: "lib/helper.pas", line: 39, name: "GetHelperMessage" },
    ],
    goldCallers: [], goldImporters: ["main.pas"], goldTests: [],
    includeFiles: ["lib/helper.pas", "main.pas"],
    limitNote: "the fixture's main.pas `uses Helper` (importer gold above) but contains no call site for GetHelperMessage, so caller gold is empty where applicable; interface+implementation definitions are exact",
  },
  {
    id: "gold-multilang-scala", language: "scala", serenaLanguage: "scala", subpath: "", rootFromLanguageDir: "src/main/scala/com/example",
    targetFile: "Utils.scala", exportedName: "multiply",
    definitions: [{ file: "Utils.scala", line: 8, name: "multiply" }],
    goldCallers: ["Main.scala"], goldImporters: [], goldTests: [],
    limitNote: "CIE scala same-package object member calls (Utils.multiply) resolve via the package peer group and unique owner; definitions are exact",
  },
  {
    id: "gold-multilang-luau", language: "luau", serenaLanguage: "luau", subpath: "",
    targetFile: "src/module.luau", exportedName: "process",
    definitions: [{ file: "src/module.luau", line: 1, name: "process" }],
    goldCallers: ["src/init.luau"], goldImporters: ["src/init.luau"], goldTests: [],
  },
  {
    id: "gold-multilang-r", language: "r", serenaLanguage: "r", subpath: "",
    targetFile: "R/utils.R", exportedName: "create_data_frame",
    definitions: [{ file: "R/utils.R", line: 37, name: "create_data_frame" }],
    goldCallers: ["examples/analysis.R"], goldImporters: [], goldTests: [],
    includeFiles: ["DESCRIPTION", "R/utils.R", "R/models.R", "examples/analysis.R"],
    limitNote: "the fixture script has no source() edge; CIE binds the unique snapshot function only because the file loads the DESCRIPTION-declared workspace package (library(testpackage)) as an honest textual candidate — a library() of any other package would not bind; definitions are exact WASM facts",
  },
  {
    id: "gold-multilang-solidity", language: "solidity", serenaLanguage: "solidity", subpath: "",
    targetFile: "contracts/lib/SafeMath.sol", exportedName: "add",
    definitions: [{ file: "contracts/lib/SafeMath.sol", line: 8, name: "add" }],
    goldCallers: ["contracts/Token.sol"], goldImporters: ["contracts/Token.sol"], goldTests: [],
    excludeFiles: ["contracts/DiagnosticsSample.sol"],
  },
  {
    id: "gold-multilang-nix", language: "nix", serenaLanguage: "nix", subpath: "",
    targetFile: "lib/utils.nix", exportedName: "factorial",
    definitions: [{ file: "lib/utils.nix", line: 8, name: "factorial" }],
    goldCallers: ["lib/utils.nix"], goldImporters: [], goldTests: [],
    includeFiles: ["lib/utils.nix", "default.nix"],
    limitNote: "nix exports are attribute-set paths (lists.unique etc.); the measured gold is the same-file recursive factorial call, cross-file attr access stays a CIE relationship gap",
  },
  {
    id: "gold-multilang-vbnet", language: "vbnet", serenaLanguage: "vbnet", subpath: "",
    targetFile: "Module1.vb", exportedName: "Add",
    definitions: [{ file: "Module1.vb", line: 15, name: "Add" }],
    goldCallers: ["Module1.vb"], goldImporters: [], goldTests: [],
    includeFiles: ["Module1.vb", "Models/Person.vb"],
    limitNote: "CIE vbnet member-call resolution (calculator.Add in the same file) matches the unique method in the visibility group; definitions are exact WASM facts",
  },
  {
    id: "gold-multilang-erlang", language: "erlang", serenaLanguage: "erlang", subpath: "",
    targetFile: "src/utils.erl", exportedName: "capitalize",
    definitions: [
      { file: "src/utils.erl", line: 41, name: "capitalize" },
      { file: "src/utils.erl", line: 42, name: "capitalize" },
    ],
    goldCallers: ["test/utils_tests.erl"], goldImporters: [], goldTests: ["test/utils_tests.erl"],
    excludePrefixes: ["ignored_dir/"],
    excludeFiles: ["src/diagnostics_sample.erl", "include/types.hrl"],
    limitNote: "CIE erlang remote-call resolution (utils:capitalize) matches the owning module by -module name; definitions are exact per clause. Eunit test files exercise the module via remote calls with no import edge, so queryTests surfaces them as verified test-classified callers (importer sections stay empty, never fabricated)",
  },
  {
    id: "gold-multilang-terraform", language: "terraform", serenaLanguage: "terraform", subpath: "",
    targetFile: "variables.tf", exportedName: "aws_region",
    definitions: [{ file: "variables.tf", line: 3, name: "aws_region" }],
    goldCallers: ["main.tf"], goldImporters: [], goldTests: [],
    excludeFiles: ["diagnostics_sample.tf"],
    limitNote: "terraform traversals (var.aws_region in main.tf) are emitted as reference facts and resolve to the variable declaration in the same directory (root module); definitions are exact",
  },
  {
    id: "gold-multilang-arkts", language: "arkts", serenaLanguage: "arkts", subpath: "",
    targetFile: "src/helper.ets", exportedName: "helper",
    definitions: [{ file: "src/helper.ets", line: 1, name: "helper" }],
    goldCallers: ["src/main.ets"], goldImporters: ["src/main.ets"], goldTests: [],
    embeddedFiles: {
      "src/helper.ets": "export function helper() { return 1 }\n",
      "src/main.ets": "import { helper } from './helper';\nexport function main() { return helper(); }\n",
    },
    limitNote: "no Serena arkts fixture exists; synthetic embedded fixture. CIE arkts cross-file calls trace the relative .ets import (extensionless probing included)",
  },
  {
    id: "gold-multilang-razor", language: "razor", serenaLanguage: "razor", subpath: "",
    targetFile: "Greeter.cshtml", exportedName: "Greet",
    definitions: [{ file: "Greeter.cshtml", line: 2, name: "Greet" }],
    goldCallers: ["Index.cshtml"], goldImporters: [], goldTests: [],
    embeddedFiles: {
      "Greeter.cshtml": "@code {\n  public string Greet() { return \"x\"; }\n}\n",
      "Index.cshtml": "@using Lib\n<p>@Greeter.Greet()</p>\n",
    },
    limitNote: "no Serena razor fixture exists; synthetic embedded fixture. CIE razor delegates @code blocks to C# and resolves @Greeter.Greet() markup calls by component file stem; CodeGraph parity is attempted on the same copy",
  },
  {
    id: "gold-multilang-cfml", language: "cfml", serenaLanguage: "cfml", subpath: "",
    targetFile: "Greeter.cfm", exportedName: "helper",
    definitions: [{ file: "Greeter.cfm", line: 3, name: "helper" }],
    goldCallers: ["Greeter.cfm"], goldImporters: [], goldTests: [],
    embeddedFiles: {
      "Greeter.cfm": "<cfcomponent name=\"Greeter\">\n<cffunction name=\"greet\"><cfset x = helper()></cffunction>\n<cffunction name=\"helper\"><cfreturn 1></cffunction>\n</cfcomponent>\n",
    },
    limitNote: "no Serena cfml fixture exists; synthetic embedded fixture (same-file cffunction call)",
  },
  {
    id: "gold-multilang-cfscript", language: "cfscript", serenaLanguage: "cfscript", subpath: "",
    targetFile: "Helper.cfs", exportedName: "helper",
    definitions: [{ file: "Helper.cfs", line: 3, name: "helper" }],
    goldCallers: ["Helper.cfs"], goldImporters: [], goldTests: [],
    embeddedFiles: {
      "Helper.cfs": "component Helper {\n  public function greet() { return helper(); }\n  private function helper() { return 1; }\n}\n",
    },
    limitNote: "no Serena cfscript fixture exists; synthetic embedded fixture (same-component call)",
  },
  {
    id: "gold-multilang-cfquery", language: "cfquery", serenaLanguage: "cfquery", subpath: "", structural: true,
    targetFile: "query.cfquery", exportedName: "getUsers",
    definitions: [{ file: "query.cfquery", line: 1, name: "getUsers" }],
    goldCallers: [], goldImporters: [], goldTests: [],
    embeddedFiles: {
      "query.cfquery": "<cfquery name=\"getUsers\" datasource=\"appdb\">SELECT * FROM users</cfquery>\n",
    },
    limitNote: "no Serena cfquery fixture exists; synthetic embedded fixture measured as structural keys: the installed cfquery grammar cannot represent the <cfquery> tag wrapper, so CIE recovers getUsers lexically (textual-candidate tier) — recorded honestly, never claimed verified-syntax",
  },
  {
    id: "gold-multilang-cobol", language: "cobol", serenaLanguage: "cobol", subpath: "",
    targetFile: "HELPER.cbl", exportedName: "HELPER",
    definitions: [{ file: "HELPER.cbl", line: 2, name: "HELPER" }],
    goldCallers: ["MAIN.cbl"], goldImporters: [], goldTests: [],
    embeddedFiles: {
      "HELPER.cbl": "       IDENTIFICATION DIVISION.\n       PROGRAM-ID. HELPER.\n       PROCEDURE DIVISION.\n       RUN-PARA.\n           DISPLAY \"hi\".\n",
      "MAIN.cbl": "       IDENTIFICATION DIVISION.\n       PROGRAM-ID. GREETER.\n       PROCEDURE DIVISION.\n       MAIN-PARA.\n           CALL \"HELPER\".\n",
    },
    limitNote: "no Serena cobol fixture exists; synthetic embedded fixed-format fixture. CIE cobol CALL resolution matches the unique PROGRAM-ID declaration",
  },
  {
    id: "gold-multilang-objc", language: "objc", serenaLanguage: "objc", subpath: "",
    targetFile: "Helper.m", exportedName: "greetHelper",
    definitions: [{ file: "Helper.m", line: 3, name: "greetHelper" }],
    goldCallers: ["Main.m"], goldImporters: ["Main.m"], goldTests: [],
    embeddedFiles: {
      "Helper.h": "#import <Foundation/Foundation.h>\n@interface Helper : NSObject\n- (NSInteger)greetHelper;\n@end\n",
      "Helper.m": "#import \"Helper.h\"\n@implementation Helper\n- (NSInteger)greetHelper { return 1; }\n@end\n",
      "Main.m": "#import \"Helper.h\"\n@implementation Main\n- (void)run { Helper *h = [[Helper alloc] init]; [h greetHelper]; }\n@end\n",
    },
    limitNote: "no Serena objc fixture exists; synthetic embedded fixture. CIE objc message-send resolution ([h greetHelper]) matches via the imported sibling header (Helper.h/Helper.m)",
  },
] as MultilangGoldCase[]);

export function multilangGoldCaseForLanguage(language: string): MultilangGoldCase | undefined {
  return MULTILANG_GOLD_CASES.find((g) => g.language === language);
}

// ---------------------------------------------------------------------------
// CodeGraph-vs-CIE language gap matrix (T22 audit, S2/S8/S10)
//
// Source of truth read read-only from upstream codegraph
// (`src/types.ts` LANGUAGES = 42 entries incl. `unknown`, and
// `src/extraction/languages/index.ts` EXTRACTORS = 31 keys). CIE coverage is
// the builtin JS/TS grammars in `lib/code-intelligence/syntax.ts`
// (typescript/tsx/javascript incl. .jsx) plus the 13 optional
// `@ast-grep/lang-*` grammars in `syntax-multilang.ts`, SFC delegation
// (vue/svelte/astro via TS/JS blocks) and custom file-level extractors
// (xml/properties/liquid/twig). `optionalPackage` names only installed
// `@ast-grep/lang-*` packages; SFC/custom rows install nothing.
// ---------------------------------------------------------------------------

export interface CodegraphLanguageRow {
  readonly language: string;
  /** Upstream CodeGraph ships a dedicated extractor for this language. */
  readonly codegraphExtractor: boolean;
  /** CIE grammar id covering it today, or null when missing from CIE. */
  readonly cieGrammar: string | null;
  /** Installed `@ast-grep/lang-*` package, or null (builtin / not installed). */
  readonly installedOptionalPackage: string | null;
  /** CIE confidence tier: verified-syntax (native AST), delegated-ast (ArkTS/Razor/SFC blocks), textual-partial (bounded lexical/custom scans). */
  readonly confidenceTier: "verified-syntax" | "delegated-ast" | "textual-partial" | "missing";
}

const CODEGRAPH_EXTRACTOR_LANGUAGES: ReadonlySet<string> = new Set([
  "typescript", "tsx", "javascript", "jsx", "python", "go", "rust", "java", "c", "cpp", "csharp", "php", "ruby",
  "swift", "kotlin", "dart", "pascal", "scala", "lua", "r", "luau", "objc", "cfscript", "cfquery", "cobol",
  "vbnet", "erlang", "solidity", "terraform", "arkts", "nix",
]);

/** Upstream `LANGUAGES` order (types.ts), excluding the `unknown` sentinel. */
export const CODEGRAPH_LANGUAGES: readonly string[] = Object.freeze([
  "typescript", "javascript", "tsx", "jsx", "arkts", "python", "go", "rust", "java", "c", "cpp", "csharp", "razor",
  "php", "ruby", "swift", "kotlin", "dart", "svelte", "vue", "astro", "liquid", "pascal", "scala", "lua", "luau",
  "objc", "r", "solidity", "nix", "yaml", "twig", "xml", "properties", "cfml", "cfscript", "cfquery", "cobol",
  "vbnet", "erlang", "terraform",
]);

/** CIE grammar per CodeGraph language (null = missing from CIE today). */
const CIE_GRAMMAR_BY_CODEGRAPH_LANGUAGE: Readonly<Record<string, string>> = Object.freeze({
  typescript: "typescript", javascript: "javascript", tsx: "tsx", jsx: "javascript",
  python: "python", go: "go", rust: "rust", java: "java", c: "c", cpp: "cpp", csharp: "csharp",
  php: "php", ruby: "ruby", lua: "lua", yaml: "yaml",
  // T22: SFC grammars delegate script/frontmatter blocks to the builtin TS/JS
  // extractor (no package); file-level grammars use custom textual extractors.
  vue: "vue", svelte: "svelte", astro: "astro",
  xml: "xml", properties: "properties", liquid: "liquid", twig: "twig",
  // T22c: Razor delegates C#/JS blocks; the 18 WASM languages (incl. ArkTS)
  // parse with real tree-sitter WASM grammars (web-tree-sitter).
  arkts: "arkts", razor: "razor", swift: "swift", kotlin: "kotlin", dart: "dart", pascal: "pascal",
  scala: "scala", luau: "luau", objc: "objc", r: "r", solidity: "solidity", nix: "nix", cfml: "cfml",
  cfscript: "cfscript", cfquery: "cfquery", cobol: "cobol", vbnet: "vbnet", erlang: "erlang", terraform: "terraform",
});

/** CIE grammars backed by an installed `@ast-grep/lang-*` package. */
const CIE_DYNAMIC_PACKAGE_GRAMMARS: ReadonlySet<string> = new Set([
  "python", "rust", "go", "java", "c", "cpp", "csharp", "ruby", "lua", "bash", "json", "yaml", "php",
]);

/** CIE grammars backed by real tree-sitter WASM builds via `web-tree-sitter` (assets/grammars or tree-sitter-wasms). */
const CIE_WASM_AST_GRAMMARS: ReadonlySet<string> = new Set([
  "arkts", "swift", "kotlin", "dart", "pascal", "scala", "luau", "objc", "r", "solidity", "nix",
  "cfml", "cfscript", "cfquery", "cobol", "vbnet", "erlang", "terraform",
]);

/** Exact per-language matrix: every CodeGraph-supported language (41 excl. `unknown`) vs CIE coverage + installed optional deps. */
const CIE_TEXTUAL_PARTIAL_GRAMMARS: ReadonlySet<string> = new Set([
  "xml", "properties", "liquid", "twig",
]);
const CIE_DELEGATED_AST_GRAMMARS: ReadonlySet<string> = new Set(["vue", "svelte", "astro", "razor"]);

export function codegraphLanguageMatrix(): readonly CodegraphLanguageRow[] {
  return CODEGRAPH_LANGUAGES.map((language) => {
    const cieGrammar = CIE_GRAMMAR_BY_CODEGRAPH_LANGUAGE[language] ?? null;
    return {
      language,
      codegraphExtractor: CODEGRAPH_EXTRACTOR_LANGUAGES.has(language),
      cieGrammar,
      installedOptionalPackage: cieGrammar !== null && CIE_DYNAMIC_PACKAGE_GRAMMARS.has(cieGrammar) ? `@ast-grep/lang-${cieGrammar}`
        : cieGrammar !== null && CIE_WASM_AST_GRAMMARS.has(cieGrammar) ? "web-tree-sitter WASM"
        : null,
      confidenceTier: cieGrammar === null ? "missing"
        : CIE_TEXTUAL_PARTIAL_GRAMMARS.has(cieGrammar) ? "textual-partial"
        : CIE_DELEGATED_AST_GRAMMARS.has(cieGrammar) ? "delegated-ast"
        : "verified-syntax",
    };
  });
}

/** CIE grammars with no CodeGraph language counterpart (documented asymmetry). */
export const CIE_ONLY_GRAMMARS: readonly string[] = Object.freeze(["bash", "json"]);

interface TempFixture {
  readonly root: string;
}

function writeFallbackFixture(): TempFixture {
  const root = mkdtempSync(join(tmpdir(), "cie-compare-fallback-"));
  for (const [rel, content] of Object.entries(FALLBACK_FILES)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return { root };
}

function cleanupTemp(root: string): void {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    // Temp dir leftovers are named in the report notes by the caller when known.
  }
}

// ---------------------------------------------------------------------------
// CodeGraph probe (temp copies only)
// ---------------------------------------------------------------------------

interface CodegraphOutcome {
  readonly status: string;
  readonly available: boolean;
  readonly initMs: number | null;
  readonly queryMs: number | null;
  readonly outputBytes: number;
  readonly tokensProxy: number;
  readonly answerFiles: readonly string[];
  readonly detail: string;
  readonly metrics?: SetMetrics;
  readonly relations?: readonly CodegraphRelationOutcome[];
}

/** CodeGraph CLI has no importers command (verified against `codegraph --help`); recorded honestly, never invented. */
export const CODEGRAPH_IMPORTERS_UNAVAILABLE = "codegraph CLI has no importers command (checked `codegraph --help`): importers are CIE-only";

function relativizeCodegraphPath(file: string, root: string): string {
  return file.startsWith(root) ? toPosix(relative(root, file)) : file.replace(/^\.\//, "");
}

/**
 * Definition keys (`file:line:name`) from a CodeGraph `query -j` payload:
 * nodes carrying filePath+name+startLine, excluding import/file nodes
 * (query hits for the search string that are not definitions).
 */
export function extractCodegraphDefinitions(stdout: string, root: string): readonly string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout) as unknown;
  } catch {
    return [];
  }
  const keys = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value !== null && typeof value === "object") {
      const rec = value as Record<string, unknown>;
      const node = (rec["node"] !== null && typeof rec["node"] === "object" ? rec["node"] : rec) as Record<string, unknown>;
      const fp = node["filePath"] ?? node["file"];
      const name = node["name"];
      const line = node["startLine"] ?? node["line"];
      const kind = node["kind"];
      if (typeof fp === "string" && typeof name === "string" && typeof line === "number" && kind !== "import" && kind !== "file") {
        keys.add(`${relativizeCodegraphPath(fp, root)}:${String(line)}:${name}`);
      }
      for (const v of Object.values(rec)) visit(v);
    }
  };
  visit(parsed);
  return dedupeSorted([...keys]);
}

/** Files from a CodeGraph `impact -j` payload (affected nodes' filePaths). */
export function extractCodegraphImpactFiles(stdout: string, root: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(stdout) as unknown;
    const files = new Set<string>();
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }
      if (value !== null && typeof value === "object") {
        const rec = value as Record<string, unknown>;
        const fp = rec["filePath"];
        if (typeof fp === "string") files.add(relativizeCodegraphPath(fp, root));
        for (const v of Object.values(rec)) visit(v);
      }
    };
    visit(parsed);
    if (files.size > 0) return dedupeSorted([...files]);
  } catch {
    // fall through
  }
  return extractCodegraphFiles(stdout, root);
}

function codegraphDefinitionMetrics(goldDefinitions: readonly GoldDefinition[], cgKeys: readonly string[], exportedName: string): SetMetrics {
  const expected = goldDefinitions.map(goldDefinitionKey);
  const actual = cgKeys.filter((k) => {
    const name = k.split(":").slice(2).join(":");
    return name === exportedName || name.endsWith(`.${exportedName}`) || name.endsWith(`:${exportedName}`);
  });
  return setMetrics(expected, actual);
}

const CODEGRAPH_SKIP: CodegraphOutcome = {
  status: "skipped", available: false, initMs: null, queryMs: null, outputBytes: 0, tokensProxy: 0,
  answerFiles: [], detail: "codegraph unavailable or disabled",
};

function extractCodegraphFiles(stdout: string, root: string): readonly string[] {
  const files = new Set<string>();
  const quoted = /"file(?:Path)?"\s*:\s*"([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = quoted.exec(stdout)) !== null) {
    if (match[1] !== undefined) files.add(match[1].replace(/^\.\//, ""));
  }
  if (files.size === 0) {
    for (const f of extractMatchFiles(stdout)) files.add(f);
  }
  // Some payloads carry absolute temp paths; relativize when possible.
  const rel = [...files].map((f) => (f.startsWith(root) ? toPosix(relative(root, f)) : f.replace(/^\.\//, "")));
  return dedupeSorted(rel);
}

export interface CodegraphGoldRelations {
  readonly definitions?: readonly GoldDefinition[];
  readonly goldCallers?: readonly string[];
  readonly goldImpactFiles?: readonly string[];
  /** Definition-origin file, excluded from the impact metric actual set (origin artifact; see codegraphImpactMetricFiles). */
  readonly targetFile?: string;
}

async function codegraphOnTempCopy(
  sourceRoot: string,
  symbol: string,
  opts: CompareOptions,
  tools: CompareReport["tools"],
  fileFilter: ((rel: string) => boolean) | null,
  goldCallers?: readonly string[],
  goldRelations?: CodegraphGoldRelations,
): Promise<CodegraphOutcome> {
  if (opts.codegraph === "off") return { ...CODEGRAPH_SKIP, detail: "codegraph disabled by --no-codegraph" };
  if (!tools.codegraph.available) return { ...CODEGRAPH_SKIP, detail: "codegraph CLI not on PATH (install is out of scope for this offline harness)" };
  const tempRoot = mkdtempSync(join(tmpdir(), "cie-compare-codegraph-"));
  try {
    const skipDirs = new Set([".git", "node_modules", ".codegraph", "dist", "build", "coverage", "target", ".cache"]);
    cpSync(sourceRoot, tempRoot, {
      recursive: true,
      filter: (src) => {
        const rel = toPosix(relative(sourceRoot, src));
        if (rel === "") return true;
        const parts = rel.split("/");
        if (parts.some((p) => skipDirs.has(p))) return false;
        return fileFilter === null || fileFilter(rel);
      },
    });
    const init = await runBounded("codegraph", ["init", "-y", tempRoot], { timeoutMs: opts.timeoutMs, maxBufferBytes: opts.maxBufferBytes });
    if (init.status !== "ok") {
      return {
        status: `init-${init.status}`, available: true, initMs: init.ms, queryMs: null,
        outputBytes: init.bytes, tokensProxy: tokenProxy(init.bytes), answerFiles: [],
        detail: `codegraph init on temp copy failed (${init.status}); no repo was indexed in place`,
      };
    }
    const commands: readonly (readonly string[])[] = [
      ["query", symbol, "-j", "-l", "10"],
      ["callers", symbol, "-j", "-l", "20"],
      ["impact", symbol, "-j", "-d", "2"],
    ];
    let totalMs = 0;
    let totalBytes = 0;
    const allFiles = new Set<string>();
    const callerFiles = new Set<string>();
    const relations: CodegraphRelationOutcome[] = [];
    const details: string[] = [];
    for (const argv of commands) {
      const command = argv[0] as string;
      const run = await runBounded("codegraph", [...argv, "-p", tempRoot], { timeoutMs: opts.bashTimeoutMs, maxBufferBytes: opts.maxBufferBytes });
      totalMs += run.ms;
      totalBytes += run.bytes;
      details.push(`${command}:${run.status}`);
      let files: readonly string[] = [];
      let metrics: SetMetrics | undefined;
      if (run.stdout.length > 0) {
        for (const f of extractCodegraphFiles(run.stdout, tempRoot)) allFiles.add(f);
        if (command === "callers") {
          files = extractCodegraphCallerFiles(run.stdout, tempRoot);
          for (const f of files) callerFiles.add(f);
          const gold = goldRelations?.goldCallers ?? goldCallers;
          if (gold !== undefined) metrics = setMetrics(gold, files);
        } else if (command === "query") {
          const defKeys = extractCodegraphDefinitions(run.stdout, tempRoot);
          files = dedupeSorted(defKeys.map((k) => k.split(":").slice(0, -2).join(":")));
          if (goldRelations?.definitions !== undefined) metrics = codegraphDefinitionMetrics(goldRelations.definitions, defKeys, symbol);
        } else if (command === "impact") {
          files = extractCodegraphImpactFiles(run.stdout, tempRoot);
          if (goldRelations?.goldImpactFiles !== undefined) {
            metrics = setMetrics(goldRelations.goldImpactFiles, codegraphImpactMetricFiles(files, goldRelations.targetFile, goldRelations.goldImpactFiles));
          }
        }
      }
      relations.push({
        relation: command === "query" ? "query" : command === "callers" ? "callers" : "impact",
        status: run.status, files, bytes: run.bytes, ms: run.ms,
        ...(metrics !== undefined ? { metrics } : {}),
      });
    }
    // Importers: the CodeGraph CLI exposes no importers command (checked
    // against `codegraph --help`); record not-available explicitly instead
    // of fabricating an importer set. Importer gold is CIE-only evidence.
    relations.push({ relation: "importers", status: "not-available", files: [], bytes: 0, ms: 0, detail: CODEGRAPH_IMPORTERS_UNAVAILABLE });
    details.push("importers:not-available");
    const callerGold = goldRelations?.goldCallers ?? goldCallers;
    return {
      status: "ok", available: true, initMs: init.ms, queryMs: totalMs,
      outputBytes: totalBytes, tokensProxy: tokenProxy(totalBytes),
      answerFiles: dedupeSorted([...allFiles]),
      detail: `temp-copy index (init ${String(init.ms)} ms); ${details.join(", ")}; importers not-available (no CLI command)`,
      relations,
      ...(callerGold !== undefined ? { metrics: setMetrics(callerGold, dedupeSorted([...callerFiles])) } : {}),
    };
  } finally {
    cleanupTemp(tempRoot);
  }
}

function skippedCodegraph(reason: string): CodegraphOutcome {
  return { ...CODEGRAPH_SKIP, detail: reason };
}

// ---------------------------------------------------------------------------
// Case builders
// ---------------------------------------------------------------------------

function isGoldNonTestVitest(file: string): boolean {
  if (isTestPath(file)) return false;
  const segments = file.split("/");
  if (segments.includes("test") || segments.includes("__tests__")) return false;
  return true;
}

async function runGoldVitestStringify(root: string, opts: CompareOptions, tools: CompareReport["tools"]): Promise<CaseResult> {
  const cieWs = await buildCieWorkspace(root, opts);
  const notes: string[] = [`CIE ${cieWs.detail}`];
  let cie: ApproachResult;
  if (cieWs.ws === null) {
    cie = failedApproach("snapshot-failed", cieWs.detail, cieWs.buildMs);
  } else {
    const t0 = Date.now();
    const callers = queryCallers(cieWs.ws, { targetFile: "packages/utils/src/display.ts", exportedName: "stringify", limit: 1000 });
    const importers = queryImporters(cieWs.ws, { targetFile: "packages/utils/src/display.ts", exportedName: "stringify", limit: 1000 });
    const ms = Date.now() - t0;
    const files = dedupeSorted(callers.items.map((c) => c.file).filter(isGoldNonTestVitest));
    const lines = callers.items.map((c) => `${c.file}:${String(c.range.startLine)} call ${c.calleeText} via=${c.via}`);
    const rendered = renderLines(lines);
    const metrics = setMetrics(VITEST_STRINGIFY_CALLERS, files);
    cie = {
      status: callers.coverage, ms, outputBytes: rendered.outputBytes, tokensProxy: rendered.tokensProxy, calls: 1,
      answerFiles: files, answerLines: lines, metrics,
      detail: `queryCallers(stringify) direct+via=${String(importers.direct.total + importers.viaReexport.total)} importers; coverage=${callers.coverage}; unresolvedTotal=${String(callers.unresolvedTotal)}`,
    };
    if (metrics.missed.length > 0) notes.push(`CIE missed gold callers: ${metrics.missed.join(", ")}`);
    if (metrics.extra.length > 0) notes.push(`CIE extra caller files vs gold: ${metrics.extra.join(", ")}`);
  }
  const bash = await bashSearch(root, "stringify", { ...opts, tools, scopePath: "packages", goldFiles: VITEST_STRINGIFY_CALLERS });
  return {
    id: "gold-vitest-stringify-callers", kind: "gold-js", language: "typescript", project: "vitest",
    rootKind: "pinned-cache (read-only snapshot)", filesScanned: cieWs.filesScanned, sourceBytes: cieWs.sourceBytes,
    truncatedScope: cieWs.truncatedScope, cie, bash: bash.result,
    codegraph: skippedCodegraph("bounded budget: vitest cache too large for temp-copy indexing here; CodeGraph measured on fallback + express temp copies (see those cases)"),
    notes,
  };
}

async function runGoldNestExecutionContext(root: string, opts: CompareOptions, tools: CompareReport["tools"]): Promise<CaseResult> {
  const cieWs = await buildCieWorkspace(root, opts);
  const notes: string[] = [`CIE ${cieWs.detail}`];
  let cie: ApproachResult;
  if (cieWs.ws === null) {
    cie = failedApproach("snapshot-failed", cieWs.detail, cieWs.buildMs);
  } else {
    const t0 = Date.now();
    const target = "packages/core/helpers/execution-context-host.ts";
    const callers = queryCallers(cieWs.ws, { targetFile: target, exportedName: "ExecutionContextHost", limit: 1000 });
    const importers = queryImporters(cieWs.ws, { targetFile: target, exportedName: "ExecutionContextHost", typeOnly: "include", limit: 1000 });
    const ms = Date.now() - t0;
    const nonTest = (f: string): boolean => !f.includes(".spec.") && !f.split("/").includes("test");
    const callerFiles = dedupeSorted(callers.items.map((c) => c.file).filter(nonTest).filter((f) => f.startsWith("packages/")));
    const directFiles = dedupeSorted(importers.direct.items.map((e) => e.file).filter(nonTest).filter((f) => f.startsWith("packages/")));
    const viaFiles = dedupeSorted(importers.viaReexport.items.map((e) => e.file).filter(nonTest).filter((f) => f.startsWith("packages/")));
    const callerMetrics = setMetrics(NEST_EXECUTION_CONTEXT_HOST_CALLERS, callerFiles);
    const lines = [
      ...callerFiles.map((f) => `caller ${f}`),
      ...viaFiles.map((f) => `importer via-reexport ${f}`),
      ...directFiles.map((f) => `importer direct ${f}`),
    ].sort();
    const rendered = renderLines(lines);
    cie = {
      status: callers.coverage, ms, outputBytes: rendered.outputBytes, tokensProxy: rendered.tokensProxy, calls: 1,
      answerFiles: callerFiles, answerLines: lines, metrics: callerMetrics,
      detail: `queryCallers+queryImporters(typeOnly=include) callers=${String(callerFiles.length)} directImporters=${String(directFiles.length)} viaReexportImporters=${String(viaFiles.length)}; coverage=${callers.coverage}`,
    };
    const directMetrics = setMetrics(NEST_EXECUTION_CONTEXT_DIRECT_IMPORTERS, directFiles);
    const viaMetrics = setMetrics(NEST_EXECUTION_CONTEXT_VIA_REEXPORT_IMPORTERS, viaFiles);
    notes.push(`import partition vs gold: direct recall=${directMetrics.recall.toFixed(2)} via recall=${viaMetrics.recall.toFixed(2)}`);
    if (callerMetrics.missed.length > 0) notes.push(`CIE missed gold callers: ${callerMetrics.missed.join(", ")}`);
    if (callerMetrics.extra.length > 0) notes.push(`CIE extra caller files vs gold: ${callerMetrics.extra.join(", ")}`);
  }
  const bash = await bashSearch(root, "ExecutionContextHost", { ...opts, tools, scopePath: "packages", goldFiles: NEST_EXECUTION_CONTEXT_HOST_CALLERS });
  return {
    id: "gold-nest-execution-context", kind: "gold-js", language: "typescript", project: "nest",
    rootKind: "pinned-cache (read-only snapshot)", filesScanned: cieWs.filesScanned, sourceBytes: cieWs.sourceBytes,
    truncatedScope: cieWs.truncatedScope, cie, bash: bash.result,
    codegraph: skippedCodegraph("bounded budget: nest cache too large for temp-copy indexing here; CodeGraph measured on fallback + express temp copies (see those cases)"),
    notes,
  };
}

async function runGoldNestHelpers(root: string, opts: CompareOptions, tools: CompareReport["tools"]): Promise<CaseResult> {
  const cieWs = await buildCieWorkspace(root, opts);
  const notes: string[] = [`CIE ${cieWs.detail}`];
  let cie: ApproachResult;
  if (cieWs.ws === null) {
    cie = failedApproach("snapshot-failed", cieWs.detail, cieWs.buildMs);
  } else {
    const t0 = Date.now();
    const symbols: readonly (readonly [string, string])[] = [
      ["packages/core/helpers/context-id-factory.ts", "ContextIdFactory"],
      ["packages/core/helpers/http-adapter-host.ts", "HttpAdapterHost"],
    ];
    const affected = new Set<string>();
    const unaffected = new Set<string>();
    for (const [target, name] of symbols) {
      const importers = queryImporters(cieWs.ws, { targetFile: target, exportedName: name, typeOnly: "include", limit: 1000 });
      const nonTest = (f: string): boolean => !f.includes(".spec.") && !f.split("/").includes("test") && f.startsWith("packages/");
      for (const e of importers.viaReexport.items) if (nonTest(e.file)) affected.add(e.file);
      for (const e of importers.direct.items) if (nonTest(e.file)) unaffected.add(e.file);
    }
    affected.delete("packages/core/helpers/index.ts");
    unaffected.delete("packages/core/helpers/index.ts");
    const ms = Date.now() - t0;
    const affectedFiles = dedupeSorted([...affected]);
    const unaffectedFiles = dedupeSorted([...unaffected].filter((f) => !affected.has(f)));
    const metrics = setMetrics(NEST_HELPERS_AFFECTED, affectedFiles);
    const lines = [...affectedFiles.map((f) => `affected ${f}`), ...unaffectedFiles.map((f) => `unaffected ${f}`)].sort();
    const rendered = renderLines(lines);
    cie = {
      status: "partial-or-complete", ms, outputBytes: rendered.outputBytes, tokensProxy: rendered.tokensProxy, calls: 1,
      answerFiles: affectedFiles, answerLines: lines, metrics,
      detail: `helpers impact: affected=${String(affectedFiles.length)} unaffected=${String(unaffectedFiles.length)} (gold affected=${String(NEST_HELPERS_AFFECTED.length)} unaffected=${String(NEST_HELPERS_UNAFFECTED.length)})`,
    };
    const unaffMetrics = setMetrics(NEST_HELPERS_UNAFFECTED, unaffectedFiles);
    notes.push(`unaffected partition recall=${unaffMetrics.recall.toFixed(2)}`);
  }
  const bash = await bashSearch(root, "ContextIdFactory|HttpAdapterHost", { ...opts, tools, scopePath: "packages", word: false, goldFiles: NEST_HELPERS_AFFECTED });
  return {
    id: "gold-nest-helpers-impact", kind: "gold-js", language: "typescript", project: "nest",
    rootKind: "pinned-cache (read-only snapshot)", filesScanned: cieWs.filesScanned, sourceBytes: cieWs.sourceBytes,
    truncatedScope: cieWs.truncatedScope, cie, bash: bash.result,
    codegraph: skippedCodegraph("bounded budget: same large-cache reason as gold-nest-execution-context"),
    notes,
  };
}

async function runGoldFlowCase(
  id: string,
  project: string,
  root: string,
  flow: readonly string[],
  bashPattern: string,
  bashScope: string,
  opts: CompareOptions,
  tools: CompareReport["tools"],
): Promise<CaseResult> {
  const cieWs = await buildCieWorkspace(root, opts);
  const notes: string[] = [`CIE ${cieWs.detail}`];
  let cie: ApproachResult;
  if (cieWs.ws === null) {
    cie = failedApproach("snapshot-failed", cieWs.detail, cieWs.buildMs);
  } else {
    const t0 = Date.now();
    const stmts = queryStatements(cieWs.ws, { kind: "declaration", includeDeclarations: true, limit: 1000 });
    const flowResult = goldFlowDeclarationMetrics(cieWs.ws, flow);
    const ms = Date.now() - t0;
    const answerFiles = dedupeSorted(flow.map((e) => e.split(":").slice(0, -2).join(":")));
    const metrics = setMetrics(answerFiles, dedupeSorted(flowResult.lines.filter((l) => l.startsWith("hit")).map((l) => l.slice(4).split(":").slice(0, -2).join(":"))));
    const rendered = renderLines(flowResult.lines);
    cie = {
      status: stmts.coverage, ms, outputBytes: rendered.outputBytes, tokensProxy: rendered.tokensProxy, calls: 1,
      answerFiles, answerLines: flowResult.lines, metrics,
      detail: `declaration lookup hits=${String(flowResult.hits)}/${String(flowResult.total)} exact file:line:name; statement coverage=${stmts.coverage}`,
    };
    if (flowResult.hits < flowResult.total) {
      notes.push(`CIE declaration misses: ${flowResult.lines.filter((l) => l.startsWith("miss")).map((l) => l.slice(5)).join(", ")}`);
    }
  }
  const bash = await bashSearch(root, bashPattern, { ...opts, tools, scopePath: bashScope, word: false });
  return {
    id, kind: "gold-js", language: project === "fastify" ? "javascript" : "typescript", project,
    rootKind: "pinned-cache (read-only snapshot)", filesScanned: cieWs.filesScanned, sourceBytes: cieWs.sourceBytes,
    truncatedScope: cieWs.truncatedScope, cie, bash: bash.result,
    codegraph: skippedCodegraph("bounded budget: large-cache temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies"),
    notes,
  };
}

async function runGoldHonoMiddleware(root: string, opts: CompareOptions, tools: CompareReport["tools"]): Promise<CaseResult> {
  const cieWs = await buildCieWorkspace(root, opts);
  const notes: string[] = [`CIE ${cieWs.detail}`];
  let cie: ApproachResult;
  if (cieWs.ws === null) {
    cie = failedApproach("snapshot-failed", cieWs.detail, cieWs.buildMs);
  } else {
    const t0 = Date.now();
    const dirs = new Set<string>();
    const reexports = queryStatements(cieWs.ws, { kind: "re-export", scope: "src/middleware", limit: 1000 });
    for (const item of reexports.items) {
      if (!item.file.endsWith("/index.ts")) continue;
      if (item.specifier === null || !item.specifier.startsWith("./")) continue;
      const resolution = cieWs.ws.graph.resolveModule(item.file, item.specifier);
      if (resolution.status !== "resolved" || resolution.targetFile === undefined) continue;
      const targetFacts = cieWs.ws.factsByPath.get(resolution.targetFile);
      if (targetFacts === undefined) continue;
      const dir = item.file.slice(0, -"/index.ts".length);
      const targetDir = resolution.targetFile.slice(0, resolution.targetFile.lastIndexOf("/"));
      if (targetDir !== dir) continue;
      const isFactory = item.bindings.some((b) => {
        const name = b.sourceName;
        if (name === null) return false;
        return targetFacts.declarations.some(
          (d) =>
            d.exported &&
            d.name === name &&
            (d.kind === "function" ||
              (d.kind === "variable" &&
                (d.initializerKind === "call" || d.initializerKind === "arrow_function" || d.initializerKind === "function_expression"))),
        );
      });
      if (isFactory) dirs.add(dir);
    }
    const ms = Date.now() - t0;
    const answerFiles = dedupeSorted([...dirs]);
    const metrics = setMetrics(HONO_SPLIT_MIDDLEWARE, answerFiles);
    const rendered = renderLines(answerFiles);
    cie = {
      status: reexports.coverage, ms, outputBytes: rendered.outputBytes, tokensProxy: rendered.tokensProxy, calls: 1,
      answerFiles, answerLines: answerFiles, metrics,
      detail: `re-export statements resolved over src/middleware; coverage=${reexports.coverage}`,
    };
    if (metrics.missed.length > 0) notes.push(`CIE missed gold middleware dirs: ${metrics.missed.join(", ")}`);
    if (metrics.extra.length > 0) notes.push(`CIE extra middleware dirs vs gold: ${metrics.extra.join(", ")}`);
  }
  const bash = await bashSearch(root, "export\\s+\\{", { ...opts, tools, scopePath: "src/middleware", word: false, goldFiles: HONO_SPLIT_MIDDLEWARE.map((d) => `${d}/index.ts`) });
  return {
    id: "gold-hono-middleware-reexports", kind: "gold-js", language: "typescript", project: "hono",
    rootKind: "pinned-cache (read-only snapshot)", filesScanned: cieWs.filesScanned, sourceBytes: cieWs.sourceBytes,
    truncatedScope: cieWs.truncatedScope, cie, bash: bash.result,
    codegraph: skippedCodegraph("bounded budget: temp-copy indexing skipped here; CodeGraph measured on fallback + express temp copies"),
    notes,
  };
}

async function runRealSymbolCase(
  id: string,
  project: string,
  root: string,
  targetFile: string,
  symbol: string,
  bashScope: string,
  opts: CompareOptions,
  tools: CompareReport["tools"],
  withCodegraph: boolean,
): Promise<CaseResult> {
  const cieWs = await buildCieWorkspace(root, opts);
  const notes: string[] = [`CIE ${cieWs.detail}`, "no full gold for this repo: sets compare CIE vs Bash agreement (Jaccard), not recall"];
  let cie: ApproachResult;
  let cieFiles: readonly string[] = [];
  if (cieWs.ws === null) {
    cie = failedApproach("snapshot-failed", cieWs.detail, cieWs.buildMs);
  } else {
    const t0 = Date.now();
    const decls = queryStatements(cieWs.ws, { kind: "declaration", includeDeclarations: true, name: symbol, limit: 1000 });
    const callers = queryCallers(cieWs.ws, { targetFile, exportedName: symbol, limit: 1000 });
    const ms = Date.now() - t0;
    cieFiles = dedupeSorted(decls.items.map((i) => i.file));
    const lines = [
      ...decls.items.map((i) => `${i.file}:${String(i.range.startLine)} declaration ${symbol}`),
      ...callers.items.map((c) => `${c.file}:${String(c.range.startLine)} caller ${c.calleeText}`),
    ];
    const rendered = renderLines(lines);
    cie = {
      status: decls.coverage, ms, outputBytes: rendered.outputBytes, tokensProxy: rendered.tokensProxy, calls: 1,
      answerFiles: cieFiles, answerLines: lines,
      detail: `declarations=${String(decls.total)} verifiedCallers=${String(callers.total)} unverified=${String(callers.unverified.length)}; coverage=${decls.coverage}`,
    };
    if (callers.total === 0 && decls.total > 0) {
      notes.push(`CIE found declarations of ${symbol} but no verified callers (possible CJS/dynamic/export-shape limit; see query limits)`);
    }
  }
  const bash = await bashSearch(root, symbol, { ...opts, tools, scopePath: bashScope });
  const agreement = setMetrics(cieFiles, bash.files);
  notes.push(`CIE-declaration files vs Bash match files Jaccard=${agreement.jaccard.toFixed(2)} (CIE ${String(cieFiles.length)} files, Bash ${String(bash.files.length)} files)`);
  const cg = withCodegraph
    ? await codegraphOnTempCopy(root, symbol, opts, tools, null)
    : skippedCodegraph("bounded budget: large-cache temp-copy indexing skipped in this harness run");
  return {
    id, kind: "real-js", language: "javascript", project,
    rootKind: "pinned-cache (read-only snapshot; CodeGraph on temp copy when run)", filesScanned: cieWs.filesScanned, sourceBytes: cieWs.sourceBytes,
    truncatedScope: cieWs.truncatedScope, cie, bash: bash.result,
    codegraph: { status: cg.status, available: cg.available, initMs: cg.initMs, queryMs: cg.queryMs, outputBytes: cg.outputBytes, tokensProxy: cg.tokensProxy, answerFiles: cg.answerFiles, detail: cg.detail },
    notes,
  };
}

// ---------------------------------------------------------------------------
// Multi-language (Serena) cases
// ---------------------------------------------------------------------------

function serenaLanguageRoot(base: string, language: string): string | null {
  const langDir = join(base, language);
  if (!existsSync(langDir)) return null;
  const preferred = join(langDir, "test_repo");
  if (existsSync(preferred)) return preferred;
  const entries = readdirSync(langDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  for (const name of entries) {
    const candidate = join(langDir, name);
    const walk = walkFilesBounded(candidate, { maxFiles: 1, maxFileBytes: 1024 * 1024, accept: () => true });
    if (walk.files.length > 0) return candidate;
  }
  return null;
}

async function runMultilangCase(language: string, root: string, opts: CompareOptions, tools: CompareReport["tools"]): Promise<CaseResult> {
  const notes: string[] = ["no full gold: CIE declaration set vs Bash word-search agreement; parse-status counts are the primary evidence"];
  const isTs = language === "typescript";
  const walk = walkFilesBounded(root, {
    maxFiles: opts.langMaxFiles,
    maxFileBytes: 512 * 1024,
    accept: (rel) => (isTs ? syntaxGrammarForPath(rel) !== null : multilangGrammarForPath(rel) === language),
  });
  // Cold start (backend dynamic import + WASM grammar init) is warmed BEFORE
  // t0 and reported separately at report level: per-case ms below is warm
  // extraction only, never first-init cost (the old Swift 11.9s artifact).
  let multilangBackend: Awaited<ReturnType<typeof loadDefaultMultilangBackend>> = null;
  if (!isTs) {
    multilangBackend = await loadDefaultMultilangBackend();
    if (WASM_GRAMMARS.includes(language)) {
      await preloadWasmGrammars([language], { rootHint: root });
    }
  }
  const t0 = Date.now();
  const statusCounts: Record<string, number> = {};
  let declCount = 0;
  let stmtCount = 0;
  let callCount = 0;
  let keyCount = 0;
  let sourceBytes = 0;
  const declLinesByName = new Map<string, string[]>();
  const keyLinesByName = new Map<string, string[]>();
  const filesByName = new Map<string, Set<string>>();
  const noteFile = (name: string, rel: string): void => {
    const set = filesByName.get(name) ?? new Set<string>();
    set.add(rel);
    filesByName.set(name, set);
  };
  if (isTs) {
    for (const abs of walk.files) {
      let facts: SyntaxFileFacts;
      try {
        facts = await extractSyntaxFactsFromFile(abs);
      } catch {
        continue;
      }
      statusCounts[facts.parseStatus] = (statusCounts[facts.parseStatus] ?? 0) + 1;
      sourceBytes += facts.source.byteLength;
      stmtCount += facts.statements.length;
      callCount += facts.calls.length;
      declCount += facts.declarations.length;
      const rel = toPosix(relative(root, abs));
      for (const d of facts.declarations) {
        if (d.name === null) continue;
        const arr = declLinesByName.get(d.name) ?? [];
        arr.push(`${rel}:${String(d.range.startLine)}:${d.kind}:${d.name}`);
        declLinesByName.set(d.name, arr);
        noteFile(d.name, rel);
      }
    }
  } else {
    const backend = multilangBackend;
    for (const abs of walk.files) {
      let facts: MultilangSyntaxFileFacts;
      try {
        facts = backend === null
          ? await extractMultilangSyntaxFactsFromFile(abs, { loadBackend: async () => null, cacheScope: root })
          : await extractMultilangSyntaxFactsFromFile(abs, { loadBackend: async () => backend, cacheScope: root });
      } catch {
        continue;
      }
      statusCounts[facts.parseStatus] = (statusCounts[facts.parseStatus] ?? 0) + 1;
      sourceBytes += facts.source.byteLength;
      stmtCount += facts.statements.length;
      callCount += facts.calls.length;
      declCount += facts.declarations.length;
      keyCount += facts.topLevelKeys.length;
      const rel = toPosix(relative(root, abs));
      for (const d of facts.declarations) {
        if (d.name === null) continue;
        const arr = declLinesByName.get(d.name) ?? [];
        arr.push(`${rel}:${String(d.range.startLine)}:${d.kind}:${d.name}`);
        declLinesByName.set(d.name, arr);
        noteFile(d.name, rel);
      }
      for (const k of facts.topLevelKeys) {
        const arr = keyLinesByName.get(k.name) ?? [];
        arr.push(`${rel}:${String(k.range.startLine)}:key:${k.name}`);
        keyLinesByName.set(k.name, arr);
        noteFile(k.name, rel);
      }
    }
  }
  const buildMs = Date.now() - t0;
  const isData = language === "json" || language === "yaml";
  const byName = isData ? keyLinesByName : declLinesByName;
  const minLen = isData ? 2 : 3;
  // Deterministic representative target: most frequently declared name
  // (tie-break alphabetical), so the lookup is a real symbol, not `ALL`/`add`.
  const names = [...byName.keys()].filter((n) => n.length >= minLen).sort();
  let target: string | null = null;
  let targetCount = 0;
  for (const name of names) {
    const count = (byName.get(name) ?? []).length;
    if (count > targetCount) {
      target = name;
      targetCount = count;
    }
  }
  const answerLines = target === null ? [] : (byName.get(target) ?? []);
  const answerFiles = target === null ? [] : dedupeSorted([...(filesByName.get(target) ?? [])]);
  const rendered = renderLines(answerLines);
  const statusDetail = Object.entries(statusCounts).map(([k, v]) => `${k}=${String(v)}`).join(" ");
  const cie: ApproachResult = {
    status: target === null ? "no-declarations" : "ok",
    ms: buildMs, outputBytes: rendered.outputBytes, tokensProxy: rendered.tokensProxy, calls: 1,
    answerFiles, answerLines,
    detail: `MultilangFacts ${statusDetail}; declarations=${String(declCount)} statements=${String(stmtCount)} calls=${String(callCount)} topLevelKeys=${String(keyCount)}; target=${target ?? "(none)"}`,
  };
  if ((statusCounts["grammar-unavailable"] ?? 0) > 0) notes.push(`grammar-unavailable on ${String(statusCounts["grammar-unavailable"])} file(s) (optional @ast-grep/lang-* package missing/broken)`);
  if ((statusCounts["parser-failure"] ?? 0) > 0) notes.push(`parser-failure on ${String(statusCounts["parser-failure"])} file(s)`);
  let bashResult: ApproachResult = failedApproach("no-target", "no CIE declaration/key name to search for");
  if (target !== null) {
    const bash = await bashSearch(root, target, { ...opts, tools, scopePath: "." });
    bashResult = bash.result;
    const scannedRel = new Set(walk.files.map((abs) => toPosix(relative(root, abs))));
    const bashInScope = bash.files.filter((f) => scannedRel.has(f));
    const agreement = setMetrics(answerFiles, bashInScope);
    notes.push(`target=${target} (${String(targetCount)} declarations); CIE decl files=${String(answerFiles.length)} Bash files(in scanned scope)=${String(bashInScope.length)}/${String(bash.files.length)} total Jaccard=${agreement.jaccard.toFixed(2)}`);
  }
  return {
    id: `multilang-${language}`, kind: "multilang", language, project: `serena/${language}`,
    rootKind: "upstream serena fixture (read-only)", filesScanned: walk.files.length, sourceBytes,
    truncatedScope: walk.truncated, cie, bash: bashResult,
    codegraph: skippedCodegraph("CodeGraph probed on JS/TS temp copies only in this harness; multi-language CodeGraph indexing is out of bounded scope"),
    notes,
  };
}

// ---------------------------------------------------------------------------
// Per-language gold cases (T21): CIE via the multilang resolver graph
// (queryCallers/queryImporters/queryTests/queryImpact), Bash via one bounded
// rg search, CodeGraph via temp-copy init+query/callers/impact — all three
// on the identical scoped file set (Bash/CodeGraph on a scoped temp copy).
// ---------------------------------------------------------------------------

let multilangBackendCache: Awaited<ReturnType<typeof loadDefaultMultilangBackend>> | undefined;

async function buildMultilangGoldWorkspace(root: string, gold: MultilangGoldCase, opts: CompareOptions) {
  // Backend cold load (first dynamic import) happens before the workspace
  // timer so buildMs stays a warm-build measurement.
  multilangBackendCache ??= await loadDefaultMultilangBackend();
  const t0 = Date.now();
  const walk = walkFilesBounded(root, {
    maxFiles: opts.langMaxFiles,
    maxFileBytes: 512 * 1024,
    accept: (rel) => multilangGoldScopeIncludes(gold, rel),
  });
  const snapshot: { path: string; content: string }[] = [];
  let sourceBytes = 0;
  for (const abs of walk.files) {
    try {
      const content = readFileSync(abs, "utf8");
      snapshot.push({ path: toPosix(relative(root, abs)), content });
      sourceBytes += byteLen(content);
    } catch {
      continue;
    }
  }
  const backend = multilangBackendCache;
  const facts: MultilangSyntaxFileFacts[] = [];
  for (const entry of snapshot) {
    const grammar = multilangGrammarForPath(entry.path);
    if (grammar === null) continue;
    if (backend !== null && backend.ensureLanguage !== undefined) await backend.ensureLanguage(grammar).catch(() => undefined);
    try {
      facts.push(backend === null
        ? await extractMultilangSyntaxFactsFromFile(join(root, entry.path), { loadBackend: async () => null })
        : await extractMultilangSyntaxFactsFromSourceAsync(entry.content, { path: entry.path, backend, cacheScope: root }));
    } catch {
      continue;
    }
  }
  const ws = await buildQueryWorkspace(snapshot, { multilangFacts: facts });
  const statusCounts: Record<string, number> = {};
  for (const f of facts) statusCounts[f.parseStatus] = (statusCounts[f.parseStatus] ?? 0) + 1;
  const statusDetail = Object.entries(statusCounts).map(([k, v]) => `${k}=${String(v)}`).join(" ");
  return {
    ws,
    relFiles: snapshot.map((s) => s.path),
    filesScanned: snapshot.length,
    sourceBytes,
    truncatedScope: walk.truncated,
    buildMs: Date.now() - t0,
    detail: `multilang workspace ${snapshot.length} files/${String(sourceBytes)} B in ${String(Date.now() - t0)} ms (${statusDetail}); truncated=${String(walk.truncated)}`,
  };
}

function writeScopedTempCopy(root: string, relFiles: readonly string[]): string {
  const tempRoot = mkdtempSync(join(tmpdir(), "cie-compare-gold-"));
  for (const rel of relFiles) {
    const abs = join(tempRoot, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, readFileSync(join(root, rel)));
  }
  return tempRoot;
}

async function runMultilangGoldCase(gold: MultilangGoldCase, opts: CompareOptions, tools: CompareReport["tools"]): Promise<CaseResult> {
  // Embedded synthetic fixtures (no Serena fixture for the language) live in
  // a disposable temp root; Serena cases resolve read-only from the pinned
  // fixture tree (scala sources sit outside its test_repo).
  let embeddedRoot: string | null = null;
  let root: string;
  let provenance: CaseProvenance | undefined;
  let realRepoMissing: string | null = null;
  if (gold.realRepoDir !== undefined) {
    // Real-repo cases (T22): resolve under the clamped base root and read
    // read-only. Never init/index/mutate in place; CodeGraph below runs
    // only on the scoped temp copy of the whitelist files.
    const resolved = resolveRealRepoDir(opts.realReposRoot, gold.realRepoDir);
    if (resolved === null) {
      realRepoMissing = `real repo dir ${JSON.stringify(gold.realRepoDir)} escapes the real-repos base root ${opts.realReposRoot} (clamped resolution refused)`;
      root = opts.realReposRoot;
    } else if (!existsSync(resolved)) {
      realRepoMissing = `real repo not present at ${resolved} (copy the repo under benchmarks/.real-repos or pass --real-repos-root)`;
      root = resolved;
    } else {
      root = resolved;
    }
    provenance = {
      repoDir: gold.realRepoDir,
      ...(gold.repoLabel !== undefined ? { repoLabel: gold.repoLabel } : {}),
      commit: existsSync(root) ? readGitCommitShort(root) : null,
      realReposRoot: opts.realReposRoot,
    };
  } else if (gold.embeddedFiles !== undefined) {
    embeddedRoot = mkdtempSync(join(tmpdir(), "cie-compare-gold-fixture-"));
    for (const [rel, content] of Object.entries(gold.embeddedFiles)) {
      const abs = join(embeddedRoot, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }
    root = embeddedRoot;
  } else if (gold.rootFromLanguageDir !== undefined) {
    root = join(DEFAULT_SERENA, gold.serenaLanguage, gold.rootFromLanguageDir);
  } else {
    const langRoot = serenaLanguageRoot(DEFAULT_SERENA, gold.serenaLanguage) as string;
    root = gold.subpath === "" ? langRoot : join(langRoot, gold.subpath);
  }
  const notes: string[] = [];
  const isRealRepo = gold.realRepoDir !== undefined;
  if (realRepoMissing !== null) {
    notes.push(`real-repo gold case unavailable: ${realRepoMissing}; recorded as a gap, never a silent skip`);
    notes.push(`provenance: repoDir=${gold.realRepoDir ?? "?"} label=${gold.repoLabel ?? "(unlabeled)"} commit=${provenance?.commit ?? "unknown"}`);
    return {
      id: gold.id, kind: "gold-real-repo", language: gold.language, project: gold.repoLabel ?? `real/${gold.realRepoDir ?? "?"}`,
      rootKind: `real repo ${gold.realRepoDir ?? "?"} under ${opts.realReposRoot} (missing; read-only, nothing indexed in place)`,
      filesScanned: 0, sourceBytes: 0, truncatedScope: false,
      cie: failedApproach("real-repo-unavailable", realRepoMissing),
      ...(provenance !== undefined ? { provenance } : {}),
      bash: failedApproach("real-repo-unavailable", realRepoMissing),
      codegraph: { status: "skipped", available: false, initMs: null, queryMs: null, outputBytes: 0, tokensProxy: 0, answerFiles: [], detail: `CodeGraph not attempted: ${realRepoMissing}; importers ${CODEGRAPH_IMPORTERS_UNAVAILABLE}` },
      notes,
    };
  }
  if (embeddedRoot !== null) notes.push(`synthetic embedded fixture for ${gold.language} (no Serena fixture; temp root removed after run)`);
  const built = await buildMultilangGoldWorkspace(root, gold, opts);
  notes.push(`CIE ${built.detail}`);
  if (gold.includeFiles !== undefined) notes.push(`gold scope whitelist: ${gold.includeFiles.join(", ")}`);
  if (gold.excludePrefixes !== undefined) notes.push(`gold scope excludes gitignored duplicate tree(s): ${gold.excludePrefixes.join(", ")}`);
  if (gold.excludeFiles !== undefined) notes.push(`gold scope excludes intentionally broken/lock fixture(s): ${gold.excludeFiles.join(", ")}`);
  const factsByPath = built.ws.multilangFactsByPath ?? new Map();
  const defHits = goldDefinitionHits(factsByPath, gold.definitions);
  const tempRoot = writeScopedTempCopy(root, built.relFiles);
  notes.push(`Bash/CodeGraph measured on scoped temp copy of the same ${String(built.relFiles.length)} files (removed after run)`);
  try {
    let cie: ApproachResult;
    let cieRelations: CieRelationMetrics | undefined;
    const t0 = Date.now();
    if (gold.structural === true) {
      const chain = queryExportChain(built.ws, gold.targetFile, gold.exportedName, { limit: 1000 });
      const metrics = setMetrics(gold.definitions.map(goldDefinitionKey), defHits.actual);
      const rendered = renderLines(defHits.lines);
      cie = {
        status: metrics.recall === 1 && metrics.precision === 1 ? "complete-within-scope" : "partial",
        ms: Date.now() - t0, outputBytes: rendered.outputBytes, tokensProxy: rendered.tokensProxy, calls: 1,
        answerFiles: dedupeSorted(defHits.actual.map((k) => k.split(":").slice(0, -2).join(":"))),
        answerLines: defHits.lines, metrics,
        detail: `structural keys definitions hits=${String(defHits.hits)}/${String(defHits.total)} exact file:line:name (actual=${String(defHits.actual.length)}); exportChain(${gold.exportedName})=${chain.status} coverage=${chain.coverage}`,
      };
      if (metrics.missed.length > 0) notes.push(`CIE missed gold definitions: ${metrics.missed.join(", ")}`);
      if (metrics.extra.length > 0) notes.push(`CIE extra structural keys vs gold: ${metrics.extra.join(", ")}`);
    } else {
      const callers = queryCallers(built.ws, { targetFile: gold.targetFile, exportedName: gold.exportedName, limit: 1000 });
      const importers = queryImporters(built.ws, { targetFile: gold.targetFile, exportedName: gold.exportedName, typeOnly: "include", limit: 1000 });
      const tests = queryTests(built.ws, { targetFile: gold.targetFile, exportedName: gold.exportedName, typeOnly: "include", limit: 1000 });
      const impact = queryImpact(built.ws, { targetFile: gold.targetFile, exportedName: gold.exportedName, typeOnly: "include", limit: 1000 });
      const chain = queryExportChain(built.ws, gold.targetFile, gold.exportedName, { limit: 1000 });
      const callerFiles = dedupeSorted(callers.items.map((c) => c.file));
      const importerFiles = dedupeSorted([...importers.direct.items, ...importers.viaReexport.items].map((e) => e.file));
      const testFiles = dedupeSorted([...tests.direct.items, ...tests.viaReexport.items].map((e) => e.file));
      const metrics = setMetrics(gold.goldCallers, callerFiles);
      const importerMetrics = setMetrics(gold.goldImporters, importerFiles);
      const testMetrics = setMetrics(gold.goldTests, testFiles);
      const impactFiles = goldImpactActualFiles({
        targetFile: gold.targetFile,
        importerFiles,
        testFiles,
        callerFiles,
        exporterFiles: impact.exporters.items.map((e) => e.file),
      });
      const impactMetrics = gold.goldImpactFiles !== undefined ? setMetrics(gold.goldImpactFiles, impactFiles) : undefined;
      const defActualForName = goldDefinitionActuals(defHits.actual, gold);
      cieRelations = {
        definitions: setMetrics(gold.definitions.map(goldDefinitionKey), defActualForName),
        callers: metrics,
        importers: importerMetrics,
        ...(impactMetrics !== undefined ? { impact: impactMetrics } : {}),
        tests: testMetrics,
      };
      if (impactMetrics !== undefined && impactMetrics.missed.length > 0) notes.push(`CIE missed gold impact files: ${impactMetrics.missed.join(", ")}`);
      if (impactMetrics !== undefined && impactMetrics.extra.length > 0) notes.push(`CIE extra impact files vs gold: ${impactMetrics.extra.join(", ")}`);
      const lines = [
        ...defHits.lines,
        ...callers.items.map((c) => `${c.file}:${String(c.range.startLine)} call ${c.calleeText} via=${c.via}`),
        ...importerFiles.map((f) => `importer ${f}`),
        ...testFiles.filter((f) => !importerFiles.includes(f)).map((f) => `test-importer ${f}`),
      ];
      const rendered = renderLines(lines);
      cie = {
        status: callers.coverage, ms: Date.now() - t0, outputBytes: rendered.outputBytes, tokensProxy: rendered.tokensProxy, calls: 1,
        answerFiles: callerFiles, answerLines: lines, metrics,
        detail: `queryCallers/importers/tests/impact on multilang resolver: definitions ${String(defHits.hits)}/${String(defHits.total)}; callers=${String(callerFiles.length)} coverage=${callers.coverage} unresolved=${String(callers.unresolvedTotal)} unverified=${String(callers.unverified.length)}; importers direct=${String(importers.direct.total)} viaReexport=${String(importers.viaReexport.total)} (gold recall=${importerMetrics.recall.toFixed(2)}); tests=${String(testFiles.length)} (gold recall=${testMetrics.recall.toFixed(2)}); impact importers=${String(impact.importers.direct.total + impact.importers.viaReexport.total)}; exportChain origin=${chain.origin !== undefined ? `${chain.origin.file}#${chain.origin.name ?? ""}` : chain.status}`,
      };
      if (defHits.missed.length > 0) notes.push(`CIE missed gold definitions: ${defHits.missed.join(", ")}`);
      if (metrics.missed.length > 0) notes.push(`CIE missed gold callers: ${metrics.missed.join(", ")}`);
      if (metrics.extra.length > 0) notes.push(`CIE extra caller files vs gold: ${metrics.extra.join(", ")}`);
      if (importerMetrics.missed.length > 0) notes.push(`CIE missed gold importers: ${importerMetrics.missed.join(", ")}`);
      if (importerMetrics.extra.length > 0) notes.push(`CIE extra importer files vs gold: ${importerMetrics.extra.join(", ")}`);
      if (testMetrics.missed.length > 0) notes.push(`CIE missed gold test importers: ${testMetrics.missed.join(", ")}`);
      if (gold.limitNote !== undefined && (metrics.missed.length > 0 || testMetrics.missed.length > 0 || importerMetrics.missed.length > 0)) {
        notes.push(`known limit: ${gold.limitNote}`);
      }
      if (callers.coverage === "partial") notes.push(`CIE callers coverage=partial (limits: ${callers.limits.join("; ") || "none"})`);
    }
    const bashGoldFiles = gold.structural === true ? dedupeSorted(gold.definitions.map((d) => d.file)) : gold.goldCallers;
    const bash = await bashSearch(tempRoot, gold.exportedName, { ...opts, tools, scopePath: ".", goldFiles: bashGoldFiles });
    const cgOpts: CompareOptions = { ...opts, timeoutMs: Math.min(opts.timeoutMs, 30_000), bashTimeoutMs: Math.min(opts.bashTimeoutMs, 15_000) };
    const cg = await codegraphOnTempCopy(tempRoot, gold.exportedName, cgOpts, tools, null, gold.structural === true ? undefined : gold.goldCallers, {
      definitions: gold.definitions,
      goldCallers: gold.structural === true ? undefined : gold.goldCallers,
      goldImpactFiles: gold.goldImpactFiles,
      targetFile: gold.targetFile,
    });
    if (gold.structural === true) notes.push("structural JSON/YAML: CodeGraph probed for availability/query only (no caller gold; CIE/Bash measured on top-level keys)");
    if (gold.structural === true) notes.push(`Bash baseline is one bounded rg search for ${JSON.stringify(gold.exportedName)} (a single key), not a per-key sweep of all gold structural files`);
    if (cg.metrics !== undefined && cg.metrics.missed.length > 0) notes.push(`CodeGraph missed gold callers: ${cg.metrics.missed.join(", ")} (caller files from its callers command; see bytes/status)`);
    if (cg.metrics !== undefined && cg.metrics.extra.length > 0) notes.push(`CodeGraph extra caller files vs gold: ${cg.metrics.extra.join(", ")}`);
    if (isRealRepo) {
      notes.push(`real repo provenance: ${gold.repoLabel ?? gold.realRepoDir} at benchmarks/.real-repos/${gold.realRepoDir} commit=${provenance?.commit ?? "unknown"} (gitignored; never staged/committed; read-only CIE, CodeGraph only on scoped temp copy)`);
      notes.push(`CodeGraph importers: ${CODEGRAPH_IMPORTERS_UNAVAILABLE}; importer gold is CIE-only evidence`);
    }
    return {
      id: gold.id, kind: isRealRepo ? "gold-real-repo" : "gold-multilang", language: gold.language, project: isRealRepo ? (gold.repoLabel ?? `real/${gold.realRepoDir}`) : gold.embeddedFiles !== undefined ? `synthetic-embedded/${gold.language}` : `serena/${gold.serenaLanguage}`,
      rootKind: isRealRepo
        ? `real repo ${gold.realRepoDir} under ${opts.realReposRoot} (read-only CIE; scoped temp copy for Bash/CodeGraph; never indexed in place)`
        : gold.embeddedFiles !== undefined
          ? "synthetic embedded fixture in temp root (scoped temp copy for Bash/CodeGraph)"
          : `upstream serena fixture${gold.rootFromLanguageDir !== undefined ? `/${gold.rootFromLanguageDir}` : gold.subpath === "" ? "" : `/${gold.subpath}`} (read-only CIE; scoped temp copy for Bash/CodeGraph)`,
      filesScanned: built.filesScanned, sourceBytes: built.sourceBytes, truncatedScope: built.truncatedScope,
      cie, ...(cieRelations !== undefined ? { cieRelations } : {}), ...(provenance !== undefined ? { provenance } : {}), bash: bash.result,
      codegraph: { status: cg.status, available: cg.available, initMs: cg.initMs, queryMs: cg.queryMs, outputBytes: cg.outputBytes, tokensProxy: cg.tokensProxy, answerFiles: cg.answerFiles, detail: cg.detail, ...(cg.metrics !== undefined ? { metrics: cg.metrics } : {}), ...(cg.relations !== undefined ? { relations: cg.relations } : {}) },
      notes,
    };
  } finally {
    cleanupTemp(tempRoot);
    if (embeddedRoot !== null) cleanupTemp(embeddedRoot);
  }
}

// ---------------------------------------------------------------------------
// Fallback case (temp fixture; always runs)
// ---------------------------------------------------------------------------

async function runFallbackCase(opts: CompareOptions, tools: CompareReport["tools"]): Promise<CaseResult> {
  const fixture = writeFallbackFixture();
  const notes: string[] = [`temp fixture at ${fixture.root} (removed after run)`];
  try {
    const cieWs = await buildCieWorkspace(fixture.root, opts);
    let cie: ApproachResult;
    if (cieWs.ws === null) {
      cie = failedApproach("snapshot-failed", cieWs.detail, cieWs.buildMs);
    } else {
      const t0 = Date.now();
      const callers = queryCallers(cieWs.ws, { targetFile: "src/display.ts", exportedName: "stringify", limit: 1000 });
      const tests = queryImporters(cieWs.ws, { targetFile: "src/display.ts", exportedName: "stringify", typeOnly: "include", limit: 1000 });
      const ms = Date.now() - t0;
      const files = dedupeSorted(callers.items.map((c) => c.file).filter((f) => !isTestPath(f)));
      const testFiles = dedupeSorted([...tests.direct.items, ...tests.viaReexport.items].map((e) => e.file).filter((f) => isTestPath(f)));
      const metrics = setMetrics(FALLBACK_GOLD_CALLERS, files);
      const testMetrics = setMetrics(FALLBACK_GOLD_TESTS, testFiles);
      const lines = [...callers.items.map((c) => `${c.file}:${String(c.range.startLine)} call ${c.calleeText} via=${c.via}`), ...testFiles.map((f) => `test-importer ${f}`)];
      const rendered = renderLines(lines);
      cie = {
        status: callers.coverage, ms, outputBytes: rendered.outputBytes, tokensProxy: rendered.tokensProxy, calls: 1,
        answerFiles: files, answerLines: lines, metrics,
        detail: `queryCallers(stringify) caller files=${String(files.length)}; test importers=${String(testFiles.length)} (gold ${String(FALLBACK_GOLD_TESTS.length)}, recall=${testMetrics.recall.toFixed(2)})`,
      };
      if (metrics.missed.length > 0) notes.push(`CIE missed fallback gold callers: ${metrics.missed.join(", ")}`);
    }
    const bash = await bashSearch(fixture.root, "stringify", { ...opts, tools, scopePath: ".", goldFiles: FALLBACK_GOLD_CALLERS });
    const cg = await codegraphOnTempCopy(fixture.root, "stringify", opts, tools, null);
    return {
      id: "fallback-synthetic-js-ts", kind: "fallback", language: "typescript", project: "embedded-fallback",
      rootKind: "self-contained temp fixture (embedded in compare.ts)", filesScanned: cieWs.filesScanned, sourceBytes: cieWs.sourceBytes,
      truncatedScope: cieWs.truncatedScope, cie, bash: bash.result,
      codegraph: { status: cg.status, available: cg.available, initMs: cg.initMs, queryMs: cg.queryMs, outputBytes: cg.outputBytes, tokensProxy: cg.tokensProxy, answerFiles: cg.answerFiles, detail: cg.detail },
      notes,
    };
  } finally {
    cleanupTemp(fixture.root);
  }
}

// ---------------------------------------------------------------------------
// Markdown rendering (pure over the report object)
// ---------------------------------------------------------------------------

function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${String(Math.round(ms))}ms`;
}

export function renderMarkdown(report: CompareReport): string {
  const lines: string[] = [];
  lines.push("# CIE vs Bash-equivalent vs CodeGraph — offline comparison");
  lines.push("");
  lines.push(`Generated ${report.generatedAt} by \`node benchmarks/cie/compare.ts\` on Node ${report.nodeVersion}.`);
  lines.push("Offline/local only: no network, no installs, no paid/model runs, no private material.");
  lines.push("Token figures are the bytes/4 proxy. Latencies are single-run (n=1, non-statistical); cold");
  lines.push("CIE build time is reported separately from warm query time where applicable. CodeGraph runs");
  lines.push("only on disposable temp copies; large caches are skipped with a recorded reason.");
  lines.push("");
  lines.push("## Tools");
  lines.push("");
  lines.push(`- rg: ${report.tools.rg.available ? `available (${report.tools.rg.version ?? "version unknown"})` : "unavailable (grep/node-fs fallback used)"}`);
  lines.push(`- grep: ${report.tools.grep.available ? `available (${report.tools.grep.version ?? "version unknown"})` : "unavailable"}`);
  lines.push(`- codegraph: ${report.tools.codegraph.available ? `available (${report.tools.codegraph.version ?? "version unknown"})` : "unavailable (recorded skip, never installed)"}`);
  lines.push(`- repos present: ${Object.entries(report.reposPresent).map(([k, v]) => `${k}=${v ? "yes" : "no"}`).join(", ")}`);
  lines.push(`- serena fixtures present: ${report.serenaPresent ? "yes" : "no (fallback fixtures used)"}`);
  lines.push(`- bounds: maxFiles=${String(report.options.maxFiles)} maxBytes=${String(report.options.maxBytes)} langMaxFiles=${String(report.options.langMaxFiles)} codegraph=${report.options.codegraph} realRepos=${report.options.includeRealRepos === false ? "off" : `on (${report.options.realReposRoot ?? defaultRealReposRoot()})`}`);
  lines.push("");
  lines.push("## Per-case metrics");
  lines.push("");
  lines.push("| Case | Lang/Project | Files | CIE status · ms · bytes (~tok) | Bash status · ms · bytes (~tok) | CodeGraph | Gold/CIE recall |");
  lines.push("|---|---|---:|---|---|---|---|");
  for (const c of report.cases) {
    const recall = c.cie.metrics !== undefined ? c.cie.metrics.recall.toFixed(2) : "—";
    const cg = c.codegraph.available ? `${c.codegraph.status} · ${c.codegraph.queryMs === null ? "—" : fmtMs(c.codegraph.queryMs)} · ${String(c.codegraph.outputBytes)} B` : `skipped`;
    lines.push(`| ${c.id} | ${c.language} / ${c.project} | ${String(c.filesScanned)} | ${c.cie.status} · ${fmtMs(c.cie.ms)} · ${String(c.cie.outputBytes)} (~${String(c.cie.tokensProxy)}) | ${c.bash.status} · ${fmtMs(c.bash.ms)} · ${String(c.bash.outputBytes)} (~${String(c.bash.tokensProxy)}) | ${cg} | ${recall} |`);
  }
  lines.push("");
  lines.push("## Case details");
  for (const c of report.cases) {
    lines.push("");
    lines.push(`### ${c.id} — ${c.language} / ${c.project}`);
    lines.push("");
    lines.push(`- Root: ${c.rootKind}; files scanned: ${String(c.filesScanned)} (${String(c.sourceBytes)} source bytes); scope truncated: ${c.truncatedScope ? "yes" : "no"}`);
    lines.push(`- CIE: ${c.cie.detail}`);
    lines.push(`- Bash: ${c.bash.detail}`);
    lines.push(`- CodeGraph: ${c.codegraph.detail}`);
    if (c.cie.metrics !== undefined) {
      lines.push(`- CIE vs gold: recall=${c.cie.metrics.recall.toFixed(2)} precision=${c.cie.metrics.precision.toFixed(2)} hits=${String(c.cie.metrics.hits)}/${String(c.cie.metrics.expectedCount)}`);
    }
    if (c.bash.metrics !== undefined) {
      lines.push(`- Bash vs gold: recall=${c.bash.metrics.recall.toFixed(2)} precision=${c.bash.metrics.precision.toFixed(2)} hits=${String(c.bash.metrics.hits)}/${String(c.bash.metrics.expectedCount)}`);
    }
    if (c.codegraph.metrics !== undefined) {
      lines.push(`- CodeGraph vs gold: recall=${c.codegraph.metrics.recall.toFixed(2)} precision=${c.codegraph.metrics.precision.toFixed(2)} hits=${String(c.codegraph.metrics.hits)}/${String(c.codegraph.metrics.expectedCount)} (caller files from the callers command)`);
    }
    if (c.cieRelations !== undefined) {
      const rel = (name: string, m?: SetMetrics): string => (m === undefined ? `${name}=n/a` : `${name} recall=${m.recall.toFixed(2)} precision=${m.precision.toFixed(2)} hits=${String(m.hits)}/${String(m.expectedCount)}`);
      lines.push(`- CIE per-relation vs gold: ${rel("definitions", c.cieRelations.definitions)}; ${rel("callers", c.cieRelations.callers)}; ${rel("importers", c.cieRelations.importers)}; ${rel("impact", c.cieRelations.impact)}; ${rel("tests", c.cieRelations.tests)}`);
    }
    if (c.codegraph.relations !== undefined) {
      for (const r of c.codegraph.relations) {
        const m = r.metrics !== undefined ? ` recall=${r.metrics.recall.toFixed(2)} precision=${r.metrics.precision.toFixed(2)} hits=${String(r.metrics.hits)}/${String(r.metrics.expectedCount)}` : "";
        lines.push(`- CodeGraph ${r.relation}: status=${r.status} files=${String(r.files.length)} bytes=${String(r.bytes)} ms=${String(r.ms)}${m}${r.detail !== undefined ? ` (${r.detail})` : ""}`);
      }
    }
    for (const note of c.notes) lines.push(`- Note: ${note}`);
  }
  lines.push("");
  lines.push("## Real-repo parity matrix (T22)");
  lines.push("");
  {
    const realCases = report.cases.filter((c) => c.kind === "gold-real-repo");
    const gaps = report.realRepoGaps ?? [];
    lines.push(`Real repos are read-only copies under \`benchmarks/.real-repos\` (gitignored, never staged/committed, never indexed in place; CodeGraph runs only on scoped temp copies). CodeGraph importers are not-available on every row (the CLI has no importers command, checked against \`codegraph --help\`); importer gold is CIE-only evidence. Tests are likewise CIE-only (no CodeGraph tests command is probed).`);
    lines.push("");
    lines.push("| Case | Lang/Repo | Commit | CIE def/caller/importer/impact/test recall | CodeGraph def/caller/impact recall · importers | CG status · bytes · ms | CIE bytes · ms | Bash bytes · ms |");
    lines.push("|---|---|---|---|---|---|---|---|");
    for (const c of realCases) {
      const r = (m?: SetMetrics): string => (m === undefined ? "n/a" : m.recall.toFixed(2));
      const cgRel = (name: "query" | "callers" | "impact"): string => {
        const rel = c.codegraph.relations?.find((x) => x.relation === name);
        return rel === undefined ? "n/a" : `${rel.status} ${r(rel.metrics)}`;
      };
      const cgImp = c.codegraph.relations?.find((x) => x.relation === "importers")?.status ?? "n/a";
      lines.push(`| ${c.id} | ${c.language} / ${c.project} | ${c.provenance?.commit ?? "unknown"} | ${r(c.cieRelations?.definitions)}/${r(c.cieRelations?.callers)}/${r(c.cieRelations?.importers)}/${r(c.cieRelations?.impact)}/${r(c.cieRelations?.tests)} | ${cgRel("query")}/${cgRel("callers")}/${cgRel("impact")} · ${cgImp} | ${c.codegraph.status} · ${String(c.codegraph.outputBytes)} B · ${c.codegraph.queryMs === null ? "—" : fmtMs(c.codegraph.queryMs)} | ${String(c.cie.outputBytes)} B · ${fmtMs(c.cie.ms)} | ${String(c.bash.outputBytes)} B · ${fmtMs(c.bash.ms)} |`);
    }
    if (realCases.length === 0) lines.push("| (no real-repo cases run) | — | — | — | — | — | — | — |");
    lines.push("");
    lines.push(`Real-repo gold cases: ${String(realCases.length)}. Gaps (recorded, never silent):`);
    for (const g of gaps) lines.push(`  - ${g.language} (${g.repo}): ${g.reason}`);
    if (gaps.length === 0) lines.push("  - none recorded");
    lines.push("");
  }
  lines.push("## Summary");
  lines.push("");
  lines.push(`- Cases: ${String(report.summary.totalCases)} (${String(report.summary.goldCases)} with exact gold)`);
  {
    const golds = report.cases.filter((c) => c.kind === "gold-multilang" || c.kind === "gold-js" || c.kind === "fallback" || c.kind === "gold-real-repo");
    const attempted = golds.filter((c) => c.codegraph.available);
    const cgRecalls = golds.flatMap((c) => {
      const m = c.codegraph.metrics;
      return m === undefined ? [] : [`${c.id}: CG recall=${m.recall.toFixed(2)} vs CIE recall=${c.cie.metrics !== undefined ? c.cie.metrics.recall.toFixed(2) : "—"}`];
    });
    lines.push(`- CodeGraph parity attempts: ${String(attempted.length)}/${String(golds.length)} gold cases attempted on temp copies (available=true; skips carry an exact recorded reason, never a silent pass).`);
    if (cgRecalls.length > 0) lines.push(`- CodeGraph vs CIE caller recall on gold: ${cgRecalls.join("; ")}.`);
  }
  lines.push(`- CIE delivered fewer output bytes than Bash in ${String(report.summary.cieWinsBytes)} case(s); Bash fewer in ${String(report.summary.bashWinsBytes)} case(s).`);
  lines.push("- Attempts/calls per answer: CIE 1 query (plus a separately timed cold snapshot/build), Bash 1 search command, CodeGraph 3 commands after a separately timed temp-copy init. These are call counts, not measured model turns.");
  if (report.summary.defects.length === 0) {
    lines.push("- Defects/limitations surfaced: none recorded by the harness checks.");
  } else {
    lines.push("- Defects/limitations surfaced:");
    for (const d of report.summary.defects) lines.push(`  - ${d}`);
  }
  lines.push("");
  lines.push("## CodeGraph language gap matrix (T22)");
  lines.push("");
  {
    const rows = report.codegraphLanguageGap ?? codegraphLanguageMatrix();
    const covered = rows.filter((r) => r.cieGrammar !== null);
    const missing = rows.filter((r) => r.cieGrammar === null);
    lines.push(`Upstream CodeGraph declares 42 languages incl. the \`unknown\` sentinel (41 real, below); ${String(CODEGRAPH_EXTRACTOR_LANGUAGES.size)} ship a dedicated extractor. CIE covers ${String(covered.length)} of 41 (builtin JS/TS grammars and 13 optional \`@ast-grep/lang-*\` grammars incl. php = verified-syntax for 15 CodeGraph languages; the 18 tree-sitter WASM grammars arkts/swift/kotlin/dart/pascal/scala/luau/objc/r/solidity/nix/cfml/cfscript/cfquery/cobol/vbnet/erlang/terraform also = verified-syntax, for 33 verified total; SFC vue/svelte/astro and Razor (C#/JS blocks) = delegated-ast (4); xml/properties/liquid/twig custom scans = textual-partial (4)); ${String(missing.length)} are missing from CIE: ${missing.map((r) => r.language).join(", ") || "none"}. CIE-only grammars with no CodeGraph counterpart: ${CIE_ONLY_GRAMMARS.join(", ")} (upstream list has no bash/json language). Grammar-format limits stay honest: cfquery's grammar cannot represent the <cfquery> tag wrapper (parser-failure + lexical recovery on those files), COBOL requires fixed format, VBNet declarations expect colon termination in places — affected files report parser-failure/partial, never a fabricated ok.`);
    lines.push("");
    lines.push("| CodeGraph language | CodeGraph extractor | CIE grammar | CIE confidence tier | Installed optional package |");
    lines.push("|---|---|---|---|---|");
    for (const r of rows) {
      lines.push(`| ${r.language} | ${r.codegraphExtractor ? "yes" : "no (listed only)"} | ${r.cieGrammar ?? "missing"} | ${r.confidenceTier} | ${r.cieGrammar === null ? "none installed" : r.installedOptionalPackage ?? "builtin / TS-JS delegation / custom-lexical (no package)"} |`);
    }
    lines.push("");
  }
  lines.push("## Caveats");
  lines.push("");
  lines.push("- n=1 per measurement: latencies are descriptive, not statistical; re-run for variance.");
  lines.push("- CIE cold snapshot/build cost is amortizable by a background indexer (not measured here); warm query ms is the marginal cost.");
  lines.push("- Bash rows measure one bounded search command, not a full multi-turn agent exploration (which historically needs grep+read+classify loops).");
  lines.push("- CIE bytes are rendered minimal-evidence lines; Bash/CodeGraph bytes are raw stdout. The contrast measures delivered evidence volume per question (the S2 question), not rendering-equivalent output.");
  lines.push("- CodeGraph was not indexed on large caches in place; temp-copy/skip reasons are recorded per case.");
  lines.push("- Real-repo rows without gold measure CIE-vs-Bash agreement and absolute bytes/latency, not correctness recall.");
  lines.push("- Per-language gold rows (gold-multilang-*) measure exact definition/caller/importer/test files on bounded Serena scopes; JSON/YAML rows are structural top-level keys (relationships are fallback-only in CIE).");
  lines.push("- Coverage is now 41/41 by registry, with tiers: verified-syntax (33 = JS/TS/tsx/jsx + 11 @ast-grep-backed CodeGraph languages + 18 tree-sitter WASM grammars), delegated-ast (vue/svelte/astro/razor blocks, 4), textual-partial (xml/properties/liquid/twig custom scans, 4). Delegated/textual rows are NOT parity evidence at verified-syntax strength. Config contract (`contracts/config.ts`): `providers.structural` accepts only `cie` or `none` and defaults to `cie`; there is no `codegraph` config value — the CodeGraph arm here is the external CodeGraph CLI used as a benchmark-only probe on temp copies (skip it with `--no-codegraph`), never a provider setting.");
  if (report.wasmRuntime !== undefined) {
    const scope = Object.entries(report.wasmRuntime.scopes).map(([k, v]) => `${k || "(default)"}: parses=${String(v.parses)} cacheHits=${String(v.cacheHits)} parseMs=${String(v.parseMs)} entries=${String(v.entries)}`).join("; ") || "none";
    lines.push(`- WASM runtime (measured this run): loaded grammars=${report.wasmRuntime.loadedGrammars.join(", ") || "none"}; RSS=${String(Math.round(report.wasmRuntime.rssBytes / 1024))} KiB; scopes: ${scope}. Grammars lazy-load once per process and parse results are cached per worktree scope (max scopes=${String(report.wasmRuntime.maxCacheScopes ?? "?")}, oldest-first eviction).`);
    if (report.wasmRuntime.coldStartMs !== undefined || report.wasmRuntime.preloadMs !== undefined) {
      lines.push(`- WASM cold-start (measured once before per-case warm timers, never billed inside a case ms): cold-start=${fmtMs(report.wasmRuntime.coldStartMs ?? report.wasmRuntime.preloadMs ?? 0)}; preload=${fmtMs(report.wasmRuntime.preloadMs ?? 0)}; init=${fmtMs(report.wasmRuntime.initMs ?? 0)}; grammarLoad=${fmtMs(report.wasmRuntime.grammarLoadMs ?? 0)}.`);
    }
  }
  lines.push("");
  lines.push(`Machine-readable twin: \`${report.options.outJson ?? join(REPO_ROOT, "benchmarks", "cie", "cie-offline-compare.json")}\` (same run).`);
  lines.push("");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function deriveDefects(cases: readonly CaseResult[]): readonly string[] {
  const defects: string[] = [];
  for (const c of cases) {
    if (c.cie.metrics !== undefined && c.cie.metrics.recall < 1) {
      defects.push(`${c.id}: CIE gold recall ${c.cie.metrics.recall.toFixed(2)} (missed: ${c.cie.metrics.missed.join(", ") || "none"})`);
    }
    for (const note of c.notes) {
      if (/CIE missed|grammar-unavailable on|parser-failure on|no verified callers/.test(note)) {
        defects.push(`${c.id}: ${note}`);
      }
    }
    if (c.codegraph.status.startsWith("init-")) {
      defects.push(`${c.id}: CodeGraph temp-copy init did not complete (${c.codegraph.detail})`);
    }
    if ((c.kind === "gold-multilang" || c.kind === "gold-real-repo") && c.codegraph.status === "skipped") {
      defects.push(`${c.id}: CodeGraph parity not attempted for this gold case (${c.codegraph.detail})`);
    }
  }
  return dedupeSorted(defects);
}

export async function runCompare(opts: CompareOptions): Promise<CompareReport> {
  const tools = {
    rg: await probeTool("rg", ["--version"], opts),
    grep: await probeTool("grep", ["--version"], opts),
    codegraph: await probeTool("codegraph", ["--version"], opts),
  };
  const reposPresent: Record<string, boolean> = {};
  for (const name of Object.keys(KNOWN_REPOS)) {
    const root = KNOWN_REPOS[name] as string;
    reposPresent[name] = existsSync(root);
  }
  const selectedRepos = opts.repos ?? Object.keys(KNOWN_REPOS);
  const cases: CaseResult[] = [];

  const has = (name: string): boolean => selectedRepos.includes(name) && reposPresent[name] === true;

  if (has("vitest")) cases.push(await runGoldVitestStringify(KNOWN_REPOS["vitest"] as string, opts, tools));
  if (has("nest")) cases.push(await runGoldNestExecutionContext(KNOWN_REPOS["nest"] as string, opts, tools));
  if (has("nest")) cases.push(await runGoldNestHelpers(KNOWN_REPOS["nest"] as string, opts, tools));
  if (has("vitest")) {
    cases.push(await runGoldFlowCase("gold-vitest-start-flow", "vitest", KNOWN_REPOS["vitest"] as string, VITEST_FLOW, "startVitest|prepareVitest|createVitest|resolveConfig|deepMerge", "packages", opts, tools));
  }
  if (has("fastify")) {
    cases.push(await runGoldFlowCase("gold-fastify-request-flow", "fastify", KNOWN_REPOS["fastify"] as string, FASTIFY_REQUEST_FLOW, "routeHandler|runPreParsing|handleRequest|preValidationCallback|validationCompleted|preHandlerCallback|Reply\\.prototype\\.send", "lib", opts, tools));
  }
  if (has("hono")) cases.push(await runGoldHonoMiddleware(KNOWN_REPOS["hono"] as string, opts, tools));
  if (has("hono")) {
    cases.push(await runRealSymbolCase("real-hono-class", "hono", KNOWN_REPOS["hono"] as string, "src/hono-base.ts", "Hono", "src", opts, tools, false));
  }
  if (has("express")) {
    cases.push(await runRealSymbolCase("real-express-createApplication", "express", KNOWN_REPOS["express"] as string, "lib/express.js", "createApplication", "lib", opts, tools, true));
  }

  const serenaPresent = existsSync(DEFAULT_SERENA);
  // Warm the WASM runtime once, before any per-case timer, and bill its cost
  // as report-level cold-start data (not inside any case's CIE ms).
  let wasmPreloadMs = 0;
  if ((opts.includeSerena && serenaPresent) || opts.includeRealRepos) {
    const preloadStarted = Date.now();
    await preloadWasmGrammars([...WASM_GRAMMARS]);
    wasmPreloadMs = Date.now() - preloadStarted;
  }
  if (opts.includeSerena && serenaPresent) {
    for (const language of KNOWN_LANGUAGES) {
      const root = serenaLanguageRoot(DEFAULT_SERENA, language);
      if (root === null) continue;
      cases.push(await runMultilangCase(language, root, opts, tools));
    }
    for (const gold of MULTILANG_GOLD_CASES) {
      if (gold.embeddedFiles === undefined) {
        const goldRoot = gold.rootFromLanguageDir !== undefined
          ? join(DEFAULT_SERENA, gold.serenaLanguage, gold.rootFromLanguageDir)
          : serenaLanguageRoot(DEFAULT_SERENA, gold.serenaLanguage);
        if (goldRoot === null || !existsSync(goldRoot)) continue;
      }
      cases.push(await runMultilangGoldCase(gold, opts, tools));
    }
  }
  if (opts.includeRealRepos) {
    for (const gold of REAL_REPO_GOLD_CASES) {
      cases.push(await runMultilangGoldCase(gold, opts, tools));
    }
  }

  cases.push(await runFallbackCase(opts, tools));

  let cieWins = 0;
  let bashWins = 0;
  for (const c of cases) {
    if (c.cie.outputBytes > 0 && c.bash.outputBytes > 0) {
      if (c.cie.outputBytes < c.bash.outputBytes) cieWins += 1;
      else if (c.bash.outputBytes < c.cie.outputBytes) bashWins += 1;
    }
  }

  const wasmStats = wasmSyntaxStats();
  return {
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    options: {
      maxFiles: opts.maxFiles,
      maxBytes: opts.maxBytes,
      langMaxFiles: opts.langMaxFiles,
      codegraph: opts.codegraph,
      includeSerena: opts.includeSerena,
      realReposRoot: opts.realReposRoot,
      includeRealRepos: opts.includeRealRepos,
      outJson: opts.outJson,
    },
    tools,
    reposPresent,
    serenaPresent,
    realRepoGaps: opts.includeRealRepos ? REAL_REPO_GAPS : [],
    codegraphLanguageGap: codegraphLanguageMatrix(),
    // Cold-start reported as the measured preload wall time when larger than
    // the sum of instrumented segments (import+init+Language.load), so the
    // report never understates first-use cost.
    wasmRuntime: { ...wasmStats, rssBytes: process.memoryUsage().rss, preloadMs: wasmPreloadMs, coldStartMs: Math.max(wasmStats.coldStartMs, wasmPreloadMs) },
    cases,
    summary: {
      totalCases: cases.length,
      goldCases: cases.filter((c) => c.kind === "gold-js" || c.kind === "fallback" || c.kind === "gold-multilang" || c.kind === "gold-real-repo").length,
      cieWinsBytes: cieWins,
      bashWinsBytes: bashWins,
      defects: deriveDefects(cases),
    },
  };
}

async function main(argv: readonly string[]): Promise<number> {
  const opts = parseCompareArgs(argv);
  if (opts.help) {
    console.log(HELP_TEXT);
    return 0;
  }
  const report = await runCompare(opts);
  const md = renderMarkdown(report);
  mkdirSync(dirname(opts.outMd), { recursive: true });
  mkdirSync(dirname(opts.outJson), { recursive: true });
  writeFileSync(opts.outMd, md);
  writeFileSync(opts.outJson, JSON.stringify(report, null, 2) + "\n");
  console.log(`cie-compare: ${String(report.summary.totalCases)} cases (${String(report.summary.goldCases)} gold)`);
  console.log(`CIE fewer bytes in ${String(report.summary.cieWinsBytes)} case(s), Bash fewer in ${String(report.summary.bashWinsBytes)} case(s)`);
  for (const c of report.cases) {
    console.log(`- ${c.id}: CIE ${c.cie.status} ${String(c.cie.outputBytes)}B/${fmtMs(c.cie.ms)} | Bash ${c.bash.status} ${String(c.bash.outputBytes)}B/${fmtMs(c.bash.ms)} | CG ${c.codegraph.status}`);
  }
  if (report.summary.defects.length > 0) {
    console.log(`defects/limits: ${String(report.summary.defects.length)} (see report)`);
  }
  console.log(`report: ${opts.outMd}`);
  console.log(`json: ${opts.outJson}`);
  return 0;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
