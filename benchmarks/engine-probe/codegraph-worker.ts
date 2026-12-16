import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

import { summarizeSamples } from "./probe-helpers.ts";

/**
 * Isolated child process for in-process @colbymchenry/codegraph measurements.
 * Running it as its own process keeps the library's RSS/import startup separate
 * from the probe orchestrator and guarantees cleanup per repository copy.
 */

interface WorkerConfig {
  readonly libEntry: string;
  readonly root: string;
  readonly outFile: string;
  readonly terms: readonly [string, string];
  readonly symbol?: string;
  readonly symbolFile?: string;
  readonly sourceFile?: string;
  readonly queryIterations: number;
  readonly contextIterations: number;
}

function configFromEnv(): WorkerConfig {
  const raw = process.env["PROBE_WORKER_CONFIG"];
  if (raw === undefined || raw.length === 0) throw new Error("PROBE_WORKER_CONFIG is required");
  return JSON.parse(raw) as WorkerConfig;
}

function rssBytes(): number {
  return process.memoryUsage().rss;
}

function summarizeObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null) return { value: String(value) };
  const record = value as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const key of [
    "success",
    "filesIndexed",
    "filesSkipped",
    "filesErrored",
    "filesDiscovered",
    "nodesCreated",
    "edgesCreated",
    "durationMs",
    "filesAdded",
    "filesModified",
    "filesDeleted",
    "filesRemoved",
    "nodesUpdated",
    "edgesUpdated",
    "added",
    "modified",
    "removed",
    "errorCount",
  ]) {
    const field = record[key];
    if (typeof field === "number" || typeof field === "boolean" || typeof field === "string") {
      output[key] = field;
    }
  }
  if (Array.isArray(record["errors"])) output["errors"] = record["errors"].length;
  if (Object.keys(output).length === 0) output["keys"] = Object.keys(record).slice(0, 20);
  return output;
}

function normalizeNodes(nodes: readonly unknown[]): Array<Record<string, unknown>> {
  return nodes
    .map((entry) => {
      const value = entry as { node?: Record<string, unknown> };
      const node = (value.node ?? entry) as Record<string, unknown>;
      return {
        id: typeof node["id"] === "string" ? node["id"] : undefined,
        name: typeof node["name"] === "string" ? node["name"] : undefined,
        kind: typeof node["kind"] === "string" ? node["kind"] : undefined,
        filePath: typeof node["filePath"] === "string" ? node["filePath"] : undefined,
        startLine: typeof node["startLine"] === "number" ? node["startLine"] : undefined,
        endLine: typeof node["endLine"] === "number" ? node["endLine"] : undefined,
        edgeLine: typeof value.edge?.line === "number" ? value.edge.line : undefined,
        relationship: typeof value.edge?.kind === "string" ? value.edge.kind : undefined,
      };
    })
    .sort((left, right) => String(left["name"]).localeCompare(String(right["name"])) ||
      String(left["filePath"]).localeCompare(String(right["filePath"])) ||
      Number(left["startLine"] ?? 0) - Number(right["startLine"] ?? 0));
}

async function main(): Promise<void> {
  const config = configFromEnv();
  const result: Record<string, unknown> = {
    status: "measured",
    root: config.root,
    terms: config.terms,
    requestedSymbol: config.symbol ?? null,
  };
  try {
    const rssBeforeImport = rssBytes();
    const importStarted = performance.now();
    const ns = (await import(pathToFileURL(config.libEntry).href)) as Record<string, unknown>;
    const importMs = performance.now() - importStarted;
    const defaultExport = ns["default"] as Record<string, unknown> | undefined;
    const CodeGraphCandidate =
      (ns["CodeGraph"] as { init?: unknown } | undefined) ??
      (defaultExport?.["CodeGraph"] as { init?: unknown } | undefined) ??
      (defaultExport as { init?: unknown } | undefined);
    if (CodeGraphCandidate === undefined || typeof CodeGraphCandidate.init !== "function") {
      throw new Error("library does not export a CodeGraph class with init()");
    }
    if (typeof ns["setLogger"] === "function" && ns["silentLogger"] !== undefined) {
      (ns["setLogger"] as (logger: unknown) => void)(ns["silentLogger"]);
    }
    const CodeGraph = CodeGraphCandidate as {
      init(root: string, options?: { index?: boolean }): Promise<InProcessGraph>;
    };
    const rssAfterImport = rssBytes();
    result["import"] = {
      importMs,
      rssBeforeImportBytes: rssBeforeImport,
      rssAfterImportBytes: rssAfterImport,
      defaultExportType: typeof ns["default"],
      namedCodeGraphType: typeof ns["CodeGraph"],
      defaultCodeGraphType: typeof defaultExport?.["CodeGraph"],
      resolvedConstructor: typeof CodeGraph,
      namedExportKeys: Object.keys(ns).slice(0, 20),
    };

    const initStarted = performance.now();
    const graph = await CodeGraph.init(config.root, { index: false });
    const initMs = performance.now() - initStarted;
    const rssAfterInit = rssBytes();

    const indexStarted = performance.now();
    const indexResult = await graph.indexAll();
    const indexAllMs = performance.now() - indexStarted;
    const rssAfterIndex = rssBytes();
    const statsAfterIndex = graph.getStats();

    const searchSamples: number[] = [];
    let searchResults: Array<Record<string, unknown>> = [];
    for (let iteration = 0; iteration < config.queryIterations; iteration += 1) {
      const started = performance.now();
      const found = graph.searchNodes(config.terms[0], { limit: 5 });
      searchSamples.push(performance.now() - started);
      if (iteration === 0) searchResults = normalizeNodes(found);
    }
    const search2Samples: number[] = [];
    let search2Results: Array<Record<string, unknown>> = [];
    for (let iteration = 0; iteration < config.queryIterations; iteration += 1) {
      const started = performance.now();
      const found = graph.searchNodes(config.terms[1], { limit: 5 });
      search2Samples.push(performance.now() - started);
      if (iteration === 0) search2Results = normalizeNodes(found);
    }

    const targetName = config.symbol ?? config.terms[0];
    const symbolHits = graph.searchNodes(targetName, { limit: 20 });
    const exactHits = symbolHits.filter((hit) => hit.node.name === targetName);
    const fileMatched =
      config.symbolFile === undefined
        ? undefined
        : exactHits.find((hit) => hit.node.filePath === config.symbolFile);
    const chosen =
      fileMatched ??
      exactHits[0] ??
      (symbolHits[0] === undefined ? undefined : symbolHits[0]);
    const targetNode = chosen?.node;

    const callersSamples: number[] = [];
    let callersResult: Array<Record<string, unknown>> = [];
    const impactSamples: number[] = [];
    let impactResult: Record<string, unknown> = {};
    if (targetNode !== undefined) {
      for (let iteration = 0; iteration < config.queryIterations; iteration += 1) {
        const started = performance.now();
        const callers = graph.getCallers(targetNode.id, 1);
        callersSamples.push(performance.now() - started);
        if (iteration === 0) callersResult = normalizeNodes(callers);
      }
      for (let iteration = 0; iteration < config.queryIterations; iteration += 1) {
        const started = performance.now();
        const impact = graph.getImpactRadius(targetNode.id, 2);
        impactSamples.push(performance.now() - started);
        if (iteration === 0) {
          const nodes = [...impact.nodes.values()].map((node) => ({
            id: node.id,
            name: node.name,
            kind: node.kind,
            filePath: node.filePath,
            startLine: node.startLine,
          }));
          nodes.sort((left, right) =>
            String(left.name).localeCompare(String(right.name)) ||
            String(left.filePath).localeCompare(String(right.filePath)) ||
            left.startLine - right.startLine,
          );
          impactResult = {
            nodeCount: impact.nodes.size,
            edgeCount: impact.edges.length,
            roots: impact.roots,
            truncated: impact.truncated ?? false,
            nodes,
            edges: impact.edges.map((edge) => ({
              source: edge.source,
              target: edge.target,
              kind: edge.kind,
              line: edge.line,
            })),
          };
        }
      }
    }

    const contextSamples: number[] = [];
    let contextResult: Record<string, unknown> = {};
    for (let iteration = 0; iteration < config.contextIterations; iteration += 1) {
      const started = performance.now();
      const context = await graph.buildContext(`${config.terms[0]} ${config.terms[1]}`, {
        format: "json",
        maxNodes: 20,
        includeCode: false,
      });
      contextSamples.push(performance.now() - started);
      if (iteration === 0) {
        const text = typeof context === "string" ? context : JSON.stringify(context);
        let parsedKeys: string[] = [];
        let stats: unknown;
        try {
          const parsed = JSON.parse(text) as Record<string, unknown>;
          parsedKeys = Object.keys(parsed);
          stats = parsed["stats"];
        } catch {
          parsedKeys = [];
        }
        contextResult = {
          returnType: typeof context,
          bytes: Buffer.byteLength(text, "utf8"),
          parsedKeys,
          stats,
        };
      }
    }
    const rssAfterQueries = rssBytes();

    let syncResult: Record<string, unknown> = { skipped: true };
    if (config.sourceFile !== undefined) {
      appendFileSync(join(config.root, config.sourceFile), `\n// engine-probe-sync-${String(Date.now())}\n`, "utf8");
      let changedFiles: unknown;
      try {
        changedFiles =
          typeof (graph as unknown as { getChangedFiles?: () => unknown }).getChangedFiles === "function"
            ? (graph as unknown as { getChangedFiles: () => unknown }).getChangedFiles()
            : undefined;
      } catch (error) {
        changedFiles = { error: error instanceof Error ? error.message : String(error) };
      }
      const syncStarted = performance.now();
      const synced = await graph.sync();
      const syncMs = performance.now() - syncStarted;
      syncResult = {
        skipped: false,
        sourceFile: config.sourceFile,
        changedFiles,
        syncMs,
        result: summarizeObject(synced),
      };
    }
    const rssAfterSync = rssBytes();

    const closeStarted = performance.now();
    graph.close();
    const closeMs = performance.now() - closeStarted;
    const maxRssBytes = process.resourceUsage().maxRSS * 1024;

    result["lifecycle"] = {
      initMs,
      indexAllMs,
      indexResult: summarizeObject(indexResult),
      statsAfterIndex,
      closeMs,
      rssAfterInitBytes: rssAfterInit,
      rssAfterIndexBytes: rssAfterIndex,
      rssAfterQueriesBytes: rssAfterQueries,
      rssAfterSyncBytes: rssAfterSync,
      rssAfterCloseBytes: rssBytes(),
      maxRssBytes,
    };
    result["queries"] = {
      search: {
        term: config.terms[0],
        samples: searchSamples,
        summary: summarizeSamples(searchSamples),
        results: searchResults,
      },
      search2: {
        term: config.terms[1],
        samples: search2Samples,
        summary: summarizeSamples(search2Samples),
        results: search2Results,
      },
      target: targetNode === undefined
        ? null
        : {
            id: targetNode.id,
            name: targetNode.name,
            kind: targetNode.kind,
            filePath: targetNode.filePath,
            startLine: targetNode.startLine,
            endLine: targetNode.endLine,
          },
      callers: {
        depth: 1,
        samples: callersSamples,
        summary: summarizeSamples(callersSamples),
        entries: callersResult,
      },
      impact: {
        depth: 2,
        samples: impactSamples,
        summary: summarizeSamples(impactSamples),
        ...impactResult,
      },
      context: {
        samples: contextSamples,
        summary: summarizeSamples(contextSamples),
        ...contextResult,
      },
    };
    result["sync"] = syncResult;
    writeFileSync(config.outFile, JSON.stringify(result, null, 2), "utf8");
  } catch (error) {
    result["status"] = "failed";
    result["error"] = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    result["stack"] = error instanceof Error ? error.stack?.split("\n").slice(0, 8).join("\n") : undefined;
    result["maxRssBytes"] = process.resourceUsage().maxRSS * 1024;
    writeFileSync(config.outFile, JSON.stringify(result, null, 2), "utf8");
    process.exitCode = 1;
  }
}

interface InProcessGraph {
  indexAll(): Promise<unknown>;
  sync(): Promise<unknown>;
  searchNodes(query: string, options?: { limit?: number }): Array<{
    node: {
      id: string;
      name: string;
      kind: string;
      filePath: string;
      startLine: number;
      endLine: number;
    };
  }>;
  getCallers(nodeId: string, maxDepth?: number): Array<Record<string, unknown>>;
  getImpactRadius(
    nodeId: string,
    maxDepth?: number,
  ): {
    nodes: Map<string, { id: string; name: string; kind: string; filePath: string; startLine: number }>;
    edges: Array<{ source: string; target: string; kind: string; line?: number }>;
    roots: string[];
    truncated?: boolean;
  };
  buildContext(task: string, options?: Record<string, unknown>): Promise<unknown>;
  getStats(): Record<string, unknown>;
  close(): void;
}

void main();
