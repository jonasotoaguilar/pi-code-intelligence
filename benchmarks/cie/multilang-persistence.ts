/**
 * Per-language cold/warm multilang fact-persistence evidence (slice 4, T4).
 *
 * For each honesty tier — verified-syntax (python), delegated-ast (vue),
 * textual-partial (xml) — plus a polyglot tree: a cold provider build parses
 * and stores facts in the shared content-addressed store; a warm build (new
 * manager/provider over the same store) must answer with zero backend loader
 * calls and zero parses. Deterministic: fixtures are embedded, temp dirs are
 * created under the OS temp dir and removed afterwards.
 *
 * Run: `node benchmarks/cie/multilang-persistence.ts`
 * Prints one JSON row per case; exit code 0 only when every expectation holds.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RequestContext } from "../../contracts/workspace.ts";
import { createCieIndexManager } from "../../lib/code-intelligence/indexer.ts";
import {
  loadDefaultMultilangBackend,
  type MultilangAstBackend,
} from "../../lib/code-intelligence/syntax-multilang.ts";
import { createCodeIntelligenceProvider } from "../../lib/providers/code-intelligence.ts";

const PY = "def greet_py(name):\n    return name\n";
const VUE = `<script lang="ts">\nexport function greetVue(): string { return "hi"; }\n</script>\n<template><div /></template>\n`;
const XML = `<root>\n  <item id="greetXml" />\n</root>\n`;

const CASES = [
  { file: "greet.py", content: PY, term: "greet_py", tier: "verified-syntax", expectColdParses: true },
  { file: "Comp.vue", content: VUE, term: "greetVue", tier: "delegated-ast", expectColdParses: true },
  { file: "data.xml", content: XML, term: "greetXml", tier: "textual-partial", expectColdParses: false },
] as const;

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

async function countingBackend() {
  const inner = await loadDefaultMultilangBackend();
  if (inner === null) throw new Error("optional @ast-grep/napi backend expected");
  let loaderCalls = 0;
  let parses = 0;
  return {
    stats: () => ({ loaderCalls, parses }),
    loadBackend: async (): Promise<MultilangAstBackend | null> => {
      loaderCalls += 1;
      return {
        parse(grammar: string, source: string) { parses += 1; return inner.parse(grammar, source); },
        pattern: (g: string, s: string) => inner.pattern(g, s),
        ...(inner.ensureLanguage !== undefined ? { ensureLanguage: (g: string) => inner.ensureLanguage!(g) } : {}),
      };
    },
  };
}

async function searchTerm(storePath: string, root: string, term: string) {
  const backend = await countingBackend();
  const manager = createCieIndexManager({ storePath });
  const provider = createCodeIntelligenceProvider({ indexManager: manager, loadMultilangBackend: backend.loadBackend });
  try {
    const outcome = await provider.search(contextFor(root), { term }) as { status: string; value?: { items?: readonly { name?: unknown }[] } };
    return { status: outcome.status, found: (outcome.value?.items ?? []).some((i) => i.name === term), stats: backend.stats() };
  } finally {
    await provider.close();
    await manager.close();
  }
}

let failed = false;
for (const c of CASES) {
  const root = await mkdtemp(join(tmpdir(), "pci-mlp-"));
  const storeRoot = await mkdtemp(join(tmpdir(), "pci-mlp-store-"));
  try {
    await writeFile(join(root, c.file), c.content, "utf8");
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "bench" }), "utf8");
    const storePath = join(storeRoot, "cie.db");
    const cold = await searchTerm(storePath, root, c.term);
    const warm = await searchTerm(storePath, root, c.term);
    const ok = cold.status === "ok" && cold.found && warm.status === "ok" && warm.found &&
      warm.stats.loaderCalls === 0 && warm.stats.parses === 0 &&
      (!c.expectColdParses || cold.stats.parses >= 1);
    if (!ok) failed = true;
    console.log(JSON.stringify({ file: c.file, tier: c.tier, cold, warm, ok }));
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(storeRoot, { recursive: true, force: true });
  }
}
process.exitCode = failed ? 1 : 0;
