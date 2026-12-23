/**
 * Per-language cold/warm multilang fact-persistence evidence (slice 4, T4).
 *
 * For each honesty tier — verified-syntax (python), delegated-ast (vue),
 * textual-partial (xml) — plus a real polyglot case (one workspace holding
 * all three tiers at once): a cold provider build parses and stores facts
 * in the shared content-addressed store; a warm build (new manager/provider
 * over the same store, i.e. a new session) must answer with zero injected
 * backend-loader calls, zero backend inits, and zero parses.
 *
 * Instrumentation honesty: the counting loader wraps
 * `loadDefaultMultilangBackend` lazily — constructing it loads nothing.
 * Every injected load increments `loaderCalls` (and `backendInits` when a
 * non-null backend is returned/wrapped); every wrapper `parse`/`pattern`/
 * `ensureLanguage` call is counted separately. Note the scope limits: the
 * default loader memoizes `@ast-grep/napi` initialization process-wide, so
 * later cold cases in this process count injected calls/inits returned to
 * the provider, not a fresh napi import; and the default backend's internal
 * `ensureLanguage` probe parse (`parse(grammar, "")`) is counted as an
 * `ensureLanguageCalls`, not a wrapper parse. A warm all-zero row therefore
 * means: that build never invoked the injected loader, obtained no backend
 * through it, and ran no wrapper parses — not a claim about other processes.
 * Deterministic: fixtures are embedded, temp dirs live under the OS temp
 * dir and are removed afterwards.
 *
 * Run: `node benchmarks/cie/multilang-persistence.ts [--out=PATH] [--no-write]`
 * Prints one JSON row per case, (re)writes
 * `benchmarks/reports/multilang-persistence.md` unless `--no-write` is given,
 * and exits 0 only when every expectation holds.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { platform, arch } from "node:os";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { RequestContext } from "../../contracts/workspace.ts";
import { createCieIndexManager } from "../../lib/code-intelligence/indexer.ts";
import {
  loadDefaultMultilangBackend,
  type MultilangBackendLoader,
} from "../../lib/code-intelligence/syntax-multilang.ts";
import { createCodeIntelligenceProvider } from "../../lib/providers/code-intelligence.ts";

export const PY = "def greet_py(name):\n    return name\n";
export const VUE = `<script lang="ts">\nexport function greetVue(): string { return "hi"; }\n</script>\n<template><div /></template>\n`;
export const XML = `<root>\n  <item id="greetXml" />\n</root>\n`;

export interface PersistenceFile {
  readonly file: string;
  readonly content: string;
  readonly term: string;
  readonly tier: string;
}

/** Isolated per-tier cases (one file each). */
export const PERSISTENCE_CASES: readonly PersistenceFile[] = [
  { file: "greet.py", content: PY, term: "greet_py", tier: "verified-syntax" },
  { file: "Comp.vue", content: VUE, term: "greetVue", tier: "delegated-ast" },
  { file: "data.xml", content: XML, term: "greetXml", tier: "textual-partial" },
];

/** Real polyglot case: all three tiers in ONE workspace/store, cold then warm across sessions. */
export const POLYGLOT_CASE = {
  id: "polyglot",
  files: PERSISTENCE_CASES,
} as const;

export interface CountingBackendStats {
  readonly loaderCalls: number;
  readonly backendInits: number;
  readonly parses: number;
  readonly ensureLanguageCalls: number;
  readonly patternCalls: number;
}

export const ZERO_STATS: CountingBackendStats = {
  loaderCalls: 0, backendInits: 0, parses: 0, ensureLanguageCalls: 0, patternCalls: 0,
};

/**
 * Faithful counting wrapper around a real backend loader. Construction is
 * lazy: the real loader is invoked only when the provider asks for a backend
 * (once per counted load), never pre-loaded uncounted.
 */
export function createCountingBackend(loadReal: MultilangBackendLoader = loadDefaultMultilangBackend): {
  readonly loadBackend: MultilangBackendLoader;
  readonly stats: () => CountingBackendStats;
} {
  let loaderCalls = 0;
  let backendInits = 0;
  let parses = 0;
  let ensureLanguageCalls = 0;
  let patternCalls = 0;
  const loadBackend: MultilangBackendLoader = async () => {
    loaderCalls += 1;
    const inner = await loadReal();
    if (inner === null) return null;
    backendInits += 1;
    return {
      parse(grammar: string, source: string) { parses += 1; return inner.parse(grammar, source); },
      pattern(grammar: string, source: string) { patternCalls += 1; return inner.pattern(grammar, source); },
      ...(inner.ensureLanguage !== undefined
        ? { ensureLanguage: async (g: string) => { ensureLanguageCalls += 1; return inner.ensureLanguage!(g); } }
        : {}),
    };
  };
  return {
    loadBackend,
    stats: () => ({ loaderCalls, backendInits, parses, ensureLanguageCalls, patternCalls }),
  };
}

function contextFor(root: string): RequestContext {
  return {
    workspace: { id: "ws-bench", root },
    sessionId: "bench",
    branchId: "main",
    callId: "bench",
    role: "worker",
    modelProfile: "universal",
    authorizedScope: { readRoots: [root], allowedTools: ["read"], policyVersion: "bench" },
    deadlineMs: 30_000,
    signal: new AbortController().signal,
  };
}

export interface PhaseResult {
  readonly found: Readonly<Record<string, boolean>>;
  readonly statuses: Readonly<Record<string, string>>;
  readonly stats: CountingBackendStats;
}

export interface ColdWarmResult {
  readonly id: string;
  readonly files: readonly { readonly file: string; readonly term: string; readonly tier: string }[];
  readonly cold: PhaseResult;
  readonly warm: PhaseResult;
  readonly ok: boolean;
}

async function searchAllTerms(
  storePath: string,
  root: string,
  files: readonly PersistenceFile[],
): Promise<PhaseResult> {
  const counting = createCountingBackend();
  const manager = createCieIndexManager({ storePath });
  const provider = createCodeIntelligenceProvider({ indexManager: manager, loadMultilangBackend: counting.loadBackend });
  const found: Record<string, boolean> = {};
  const statuses: Record<string, string> = {};
  try {
    for (const f of files) {
      const outcome = await provider.search(contextFor(root), { term: f.term }) as { status: string; value?: { items?: readonly { name?: unknown }[] } };
      statuses[f.term] = outcome.status;
      found[f.term] = (outcome.value?.items ?? []).some((i) => i.name === f.term);
    }
    return { found, statuses, stats: counting.stats() };
  } finally {
    await provider.close();
    await manager.close();
  }
}

/**
 * One persistence case: write the fixture workspace, cold-build over an
 * empty store, then warm-build with a NEW manager/provider (new session)
 * over the same store, and apply the expectations. Temp dirs are created
 * under the OS temp dir and removed afterwards.
 */
export async function runColdWarmCase(caseDef: {
  readonly id?: string;
  readonly files: readonly PersistenceFile[];
}): Promise<ColdWarmResult> {
  const files = caseDef.files;
  const id = caseDef.id ?? files.map((f) => f.file).join("+");
  const root = await mkdtemp(join(tmpdir(), "pci-mlp-"));
  const storeRoot = await mkdtemp(join(tmpdir(), "pci-mlp-store-"));
  try {
    for (const f of files) await writeFile(join(root, f.file), f.content, "utf8");
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "bench" }), "utf8");
    const storePath = join(storeRoot, "cie.db");
    const cold = await searchAllTerms(storePath, root, files);
    const warm = await searchAllTerms(storePath, root, files);
    const astFiles = files.filter((f) => f.tier !== "textual-partial").length;
    const allFound = (phase: PhaseResult): boolean => files.every((f) => phase.found[f.term] === true);
    const allOk = (phase: PhaseResult): boolean => files.every((f) => phase.statuses[f.term] === "ok");
    const warmZero = Object.entries(warm.stats).every(([, v]) => v === 0);
    const ok = allOk(cold) && allFound(cold) && allOk(warm) && allFound(warm) && warmZero &&
      cold.stats.parses >= astFiles &&
      (astFiles === 0 || (cold.stats.loaderCalls >= 1 && cold.stats.backendInits >= 1));
    return {
      id,
      files: files.map((f) => ({ file: f.file, term: f.term, tier: f.tier })),
      cold,
      warm,
      ok,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(storeRoot, { recursive: true, force: true });
  }
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEFAULT_REPORT_PATH = join(REPO_ROOT, "benchmarks", "reports", "multilang-persistence.md");

function fmtRow(r: ColdWarmResult): string {
  const files = r.files.map((f) => `\`${f.file}\``).join(", ");
  const tiers = [...new Set(r.files.map((f) => f.tier))].join(", ");
  const found = (phase: PhaseResult): string => r.files.map((f) => `${f.term}=${phase.found[f.term] === true ? "found" : "missing"}`).join(", ");
  const c = r.cold.stats;
  const w = r.warm.stats;
  return `| ${r.id} | ${files} | ${tiers} | ${found(r.cold)} | ${c.loaderCalls} | ${c.backendInits} | ${c.parses} | ${found(r.warm)} | ${w.loaderCalls} | ${w.backendInits} | ${w.parses} | ${r.ok ? "yes" : "NO"} |`;
}

export function renderReport(rows: readonly ColdWarmResult[], generatedAt: string): string {
  const lines: string[] = [
    "# Multilang fact persistence — per-language cold/warm evidence (slice 4, T4)",
    "",
    `- Generated: ${generatedAt}`,
    "- Harness: `node benchmarks/cie/multilang-persistence.ts` (embedded fixtures, temp dirs under the OS temp dir, deterministic; exit 0 only when every row is `ok`).",
    `- Environment: Node ${process.version}, ${platform()}/${arch()}, one process, n=1 per case (descriptive, not statistical).`,
    "- Durable pin: `tests/unit/providers/code-intelligence-multilang-persist.test.ts`; counting/polyglot unit tests: `tests/unit/benchmarks/cie/multilang-persistence.test.ts`.",
    "- Store: the existing content-addressed `blob_facts` store, keyed by content hash + parser + parser version + kind `multilang:<grammar>:<tier>`.",
    "",
    "## Observed results",
    "",
    "| Case | File(s) | Tier(s) | Cold found | Cold loaderCalls | Cold backendInits | Cold parses | Warm found | Warm loaderCalls | Warm backendInits | Warm parses | ok |",
    "|---|---|---|---|---:|---:|---:|---|---:|---:|---:|---|",
    ...rows.map(fmtRow),
    "",
    "Cold parses once per AST-backed file and stores the fact; warm builds (new manager/provider — a new session — over the same store) serve the stored fact with zero injected loader calls, zero backend inits, and zero parses. The `polyglot` row is one workspace containing verified-syntax (`greet.py`), delegated-ast (`Comp.vue`), and textual-partial (`data.xml`) files together, cold then warm across sessions (managers/providers).",
    "",
    "## Counting scope (read before citing warm zeros)",
    "",
    "- Each phase injects a FRESH counting loader as the provider's `loadMultilangBackend`; it wraps `loadDefaultMultilangBackend` lazily — construction pre-loads nothing. `loaderCalls` counts every invocation of the injected loader, `backendInits` counts each non-null backend returned/wrapped, and `parses` counts wrapper `parse()` calls on real sources (`ensureLanguageCalls`/`patternCalls` are counted separately and are also zero when warm — see the JSON rows).",
    "- Parser/loader scope, honestly: `loadDefaultMultilangBackend` memoizes `@ast-grep/napi` import + grammar registration process-wide, so cold cases after the first in this process count injected calls/inits returned to the provider, not a fresh napi initialization. The default backend's internal `ensureLanguage` probe (`parse(grammar, \"\")`) is an internal probe, counted as an `ensureLanguageCall`, not a wrapper parse. A warm all-zero row therefore proves: that warm build never invoked the injected loader, obtained no backend through it, and ran no wrapper parses in that build. It makes no claim about other processes or about memoized module state from earlier cold runs in the same process.",
    "- `data.xml` (textual-partial) uses a custom file-level extractor that never uses the AST backend by design, so its cold loader/parses counts are honestly 0; it is still stored and served warm. In the polyglot workspace the AST-backed tiers drive the loader.",
    "- Fixtures are embedded and minimal, so counts are per-fixture evidence (one parse per AST-backed file, cold), not a throughput or latency benchmark.",
    "",
    "## Honesty preserved",
    "",
    "- Parser failures persist as parser failures and are never served as `ok` warm.",
    "- Grammar-unavailable outcomes are never persisted (a later working backend parses).",
    "- Stored payloads are deep-validated (ranges, declaration/statement/call shapes) before serving; an invalid payload is named `multilang-fact-unusable:<path>`, reparsed, and overwritten — never served as a backend failure.",
    "- Oversized payloads are named `multilang-fact-not-cached:<path>:payload-too-large` and reparsed next build.",
    "- Tier labels are static per grammar and never upgraded on restore.",
    "",
  ];
  return lines.join("\n");
}

async function main(argv: readonly string[]): Promise<number> {
  const outArg = argv.find((a) => a.startsWith("--out="))?.slice("--out=".length);
  const noWrite = argv.includes("--no-write");
  const rows: ColdWarmResult[] = [];
  for (const f of PERSISTENCE_CASES) {
    rows.push(await runColdWarmCase({ id: f.file, files: [f] }));
  }
  rows.push(await runColdWarmCase(POLYGLOT_CASE));
  for (const r of rows) console.log(JSON.stringify(r));
  const failed = rows.some((r) => !r.ok);
  if (!noWrite) {
    const outPath = outArg !== undefined && outArg !== "" ? resolve(REPO_ROOT, outArg) : DEFAULT_REPORT_PATH;
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, renderReport(rows, new Date().toISOString()), "utf8");
  }
  return failed ? 1 : 0;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
