import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { arch, cpus, homedir, platform, release, tmpdir, totalmem } from "node:os";
import { basename, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import type { CommandRequest, CommandResult, CommandRunner } from "../../contracts/ports.ts";
import type { RequestContext } from "../../contracts/workspace.ts";
import { walkWorkspaceFiles } from "../../lib/autotest/adapters/fs.ts";
import { createCodegraphProvider } from "../../lib/providers/codegraph.ts";
import { createCommandRunner } from "../../lib/providers/exec.ts";
import {
  copyRepoTemp,
  diffKeyedSets,
  dirSize,
  formatBytes,
  round,
  summarizePackageJson,
  summarizeSamples,
  type KeyedItem,
} from "./probe-helpers.ts";
import {
  loadParserLibs,
  runOwnExtractorProbe,
  runParserPrototypes,
  type ParserLibs,
  type ParserPackageDirs,
} from "./parser-probe.ts";

const PROBE_DIR = fileURLToPath(new URL(".", import.meta.url));
const SELF_ROOT = resolve(PROBE_DIR, "../..");
const CACHE_ROOT = join(homedir(), ".cache", "pi-code-intelligence", "bench-repos");
const WORKER_PATH = fileURLToPath(new URL("./codegraph-worker.ts", import.meta.url));
const REPORT_PATH = join(PROBE_DIR, "report.json");

const CODEGRAPH_SPEC = "@colbymchenry/codegraph@1.6.7";
const BABEL_SPEC = "@babel/parser@7";
const TREE_SITTER_SPECS = ["web-tree-sitter@0.25.10", "tree-sitter-wasms@0.1.11"];
const TYPESCRIPT_SPEC = "typescript@5.9.3";

const REPO_SPECS = [
  { id: "express", cacheDirName: "github.com-expressjs-express", kind: "cached" as const },
  { id: "fastify", cacheDirName: "github.com-fastify-fastify", kind: "cached" as const },
  { id: "hono", cacheDirName: "github.com-honojs-hono", kind: "cached" as const },
  { id: "nest", cacheDirName: "github.com-nestjs-nest", kind: "cached" as const },
  { id: "vitest", cacheDirName: "github.com-vitest-dev-vitest", kind: "cached" as const },
  { id: "self", kind: "local" as const },
];

const CLI_ITERATIONS = 5;
const LIB_QUERY_ITERATIONS = 8;
const LIB_CONTEXT_ITERATIONS = 4;
const PARSER_SAMPLE_FILES = 120;

interface CliRunResult {
  readonly status?: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: string;
  readonly timedOut?: boolean;
}

function runCommand(
  command: string,
  args: readonly string[],
  options: { readonly cwd?: string; readonly timeoutMs?: number; readonly env?: NodeJS.ProcessEnv } = {},
): CliRunResult {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: "utf8",
    timeout: options.timeoutMs ?? 30_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    ...(result.status === null ? {} : { status: result.status }),
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    ...(result.error === undefined ? {} : { error: result.error.message }),
    ...(result.error?.code === "ETIMEDOUT" || result.signal === "SIGTERM" ? { timedOut: true } : {}),
  };
}

function tail(text: string, max = 600): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `...${trimmed.slice(trimmed.length - max)}`;
}

interface InstallResult {
  readonly spec: string;
  readonly command: string;
  readonly installMs: number;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly stdoutTail: string;
  readonly stderrTail: string;
  readonly error?: string;
}

function installPackages(projectDir: string, specs: readonly string[], timeoutMs = 180_000): InstallResult[] {
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, "package.json"), JSON.stringify({ name: "engine-probe-install", private: true }, null, 2));
  const results: InstallResult[] = [];
  for (const spec of specs) {
    const started = performance.now();
    const run = runCommand("npm", ["install", "--no-audit", "--no-fund", spec], {
      cwd: projectDir,
      timeoutMs,
    });
    results.push({
      spec,
      command: `npm install --no-audit --no-fund ${spec}`,
      installMs: performance.now() - started,
      exitCode: run.status ?? null,
      timedOut: run.timedOut ?? false,
      stdoutTail: tail(run.stdout, 300),
      stderrTail: tail(run.stderr, 300),
      ...(run.error === undefined ? {} : { error: run.error }),
    });
    if (run.status !== 0) break;
  }
  return results;
}

interface FileKindStats {
  readonly count: number;
  readonly bytes: number;
  readonly examples: readonly { readonly path: string; readonly bytes: number }[];
}

function scanNodeModules(projectDir: string): Record<string, unknown> {
  const nodeModules = join(projectDir, "node_modules");
  const total = dirSize(nodeModules);
  const nativeFiles: Array<{ path: string; bytes: number }> = [];
  const wasmFiles: Array<{ path: string; bytes: number }> = [];
  const nodeRuntimeFiles: Array<{ path: string; bytes: number }> = [];
  const packageJsons: Array<{ path: string; manifest: ReturnType<typeof summarizePackageJson> }> = [];
  const visit = (dir: string, relativeDir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const rel = relativeDir.length === 0 ? entry.name : `${relativeDir}/${entry.name}`;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        visit(full, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      let size = 0;
      try {
        size = statSync(full).size;
      } catch {
        size = 0;
      }
      if (entry.name.endsWith(".node")) nativeFiles.push({ path: rel, bytes: size });
      else if (entry.name.endsWith(".wasm")) wasmFiles.push({ path: rel, bytes: size });
      else if (entry.name === "node" && /(?:^|\/)codegraph-/.test(rel)) nodeRuntimeFiles.push({ path: rel, bytes: size });
      else if (entry.name === "package.json" && rel.split("/").length <= 5) {
        try {
          const manifest = summarizePackageJson(readFileSync(full, "utf8"));
          if (manifest !== undefined) packageJsons.push({ path: rel, manifest });
        } catch {
          // ignore unreadable package metadata
        }
      }
    }
  };
  visit(nodeModules, "node_modules");
  packageJsons.sort((left, right) => left.path.split("/").length - right.path.split("/").length || left.path.localeCompare(right.path));
  const packageSummaries = packageJsons
    .filter((entry) => entry.manifest?.name !== undefined && entry.manifest.version !== undefined)
    .map((entry) => ({
      name: entry.manifest?.name,
      version: entry.manifest?.version,
      license: entry.manifest?.license,
      engines: entry.manifest?.engines,
      scripts: entry.manifest?.scripts ?? {},
      dependencies: entry.manifest?.dependencies ?? {},
      optionalDependencies: entry.manifest?.optionalDependencies ?? {},
      os: entry.manifest?.os,
      cpu: entry.manifest?.cpu,
      path: entry.path,
    }));
  const packageMap = new Map<string, (typeof packageSummaries)[number]>();
  for (const entry of packageSummaries) {
    const key = `${String(entry.name)}@${String(entry.version)}`;
    if (!packageMap.has(key)) packageMap.set(key, entry);
  }
  const packages = [...packageMap.values()];
  return {
    nodeModulesBytes: total.bytes,
    nodeModulesFiles: total.files,
    packages,
    scripts: packages.flatMap((entry) => Object.entries(entry.scripts ?? {}).map(([name, command]) => ({
      package: entry.name,
      name,
      command,
    }))),
    nativeFiles: {
      count: nativeFiles.length,
      bytes: nativeFiles.reduce((sum, entry) => sum + entry.bytes, 0),
      examples: nativeFiles.sort((left, right) => right.bytes - left.bytes).slice(0, 8),
    } satisfies FileKindStats,
    wasmFiles: {
      count: wasmFiles.length,
      bytes: wasmFiles.reduce((sum, entry) => sum + entry.bytes, 0),
      examples: wasmFiles.sort((left, right) => right.bytes - left.bytes).slice(0, 5),
    } satisfies FileKindStats,
    bundledNodeRuntime: {
      count: nodeRuntimeFiles.length,
      bytes: nodeRuntimeFiles.reduce((sum, entry) => sum + entry.bytes, 0),
      examples: nodeRuntimeFiles.sort((left, right) => right.bytes - left.bytes).slice(0, 3),
    } satisfies FileKindStats,
  };
}

interface CodegraphInstallInfo {
  readonly status: "installed" | "fallback-global" | "failed";
  readonly source: string;
  readonly version: string | undefined;
  readonly packageJson: ReturnType<typeof summarizePackageJson> | undefined;
  readonly platformPackageJson: ReturnType<typeof summarizePackageJson> | undefined;
  readonly installResults: readonly InstallResult[];
  readonly installMs: number;
  readonly nodeModules: Record<string, unknown> | undefined;
  readonly esmImportCheck: Record<string, unknown>;
  readonly libEntry: string | undefined;
  readonly notes: readonly string[];
}

function readJsonFile(path: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function checkEsmImport(projectDir: string, packageName: string): Record<string, unknown> {
  const script = `
const started = performance.now();
try {
  const ns = await import(${JSON.stringify(packageName)});
  const keys = Object.keys(ns);
  const defaultExport = ns.default;
  console.log(JSON.stringify({
    ok: true,
    importMs: performance.now() - started,
    namespaceKeys: keys.slice(0, 20),
    defaultType: typeof defaultExport,
    namedCodeGraphType: typeof ns.CodeGraph,
    defaultCodeGraphType: typeof defaultExport?.CodeGraph,
    defaultKeys: defaultExport && typeof defaultExport === 'object' ? Object.keys(defaultExport).slice(0, 20) : [],
  }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
}
`;
  const run = runCommand(process.execPath, ["--input-type=module", "-e", script], {
    cwd: projectDir,
    timeoutMs: 30_000,
  });
  try {
    return { ...JSON.parse(run.stdout.trim().split("\n").pop() ?? "{}"), wallMs: undefined, stderrTail: tail(run.stderr, 300) };
  } catch {
    return { ok: false, error: `ESM import check failed: ${tail(run.stderr || run.stdout, 400)}` };
  }
}

function installCodegraph(tempRoot: string): CodegraphInstallInfo {
  const projectDir = join(tempRoot, "codegraph-install");
  const installResults = installPackages(projectDir, [CODEGRAPH_SPEC], 240_000);
  const installMs = installResults.reduce((sum, entry) => sum + entry.installMs, 0);
  const last = installResults[installResults.length - 1];
  const packageDir = join(projectDir, "node_modules", "@colbymchenry", "codegraph");
  const notes: string[] = [];
  if (last?.exitCode === 0 && existsSync(packageDir)) {
    const packageJson = summarizePackageJson(readFileSync(join(packageDir, "package.json"), "utf8"));
    const platformCandidates = [
      join(projectDir, "node_modules", "@colbymchenry", `codegraph-${platform()}-${arch()}`),
      join(packageDir, "node_modules", "@colbymchenry", `codegraph-${platform()}-${arch()}`),
    ];
    const platformDir = platformCandidates.find((candidate) => existsSync(candidate));
    const platformPackageJson = platformDir === undefined
      ? undefined
      : summarizePackageJson(readFileSync(join(platformDir, "package.json"), "utf8"));
    const esmImportCheck = checkEsmImport(projectDir, "@colbymchenry/codegraph");
    const nodeModules = scanNodeModules(projectDir);
    return {
      status: "installed",
      source: "npm registry temp project",
      version: packageJson?.version,
      packageJson,
      platformPackageJson,
      installResults,
      installMs,
      nodeModules,
      esmImportCheck,
      libEntry: existsSync(join(packageDir, "npm-sdk.js")) ? join(packageDir, "npm-sdk.js") : undefined,
      notes,
    };
  }
  notes.push(`npm install ${CODEGRAPH_SPEC} failed (exit ${String(last?.exitCode)}); attempting local cached global install fallback`);
  const globalRoot = runCommand("npm", ["root", "-g"], { timeoutMs: 10_000 }).stdout.trim();
  const fallbackDir = join(globalRoot, "@colbymchenry", "codegraph");
  const fallbackEntry = join(fallbackDir, "npm-sdk.js");
  if (existsSync(fallbackEntry)) {
    const packageJson = summarizePackageJson(readFileSync(join(fallbackDir, "package.json"), "utf8"));
    const platformDir = join(fallbackDir, "node_modules", "@colbymchenry", `codegraph-${platform()}-${arch()}`);
    const platformPackageJson = existsSync(platformDir)
      ? summarizePackageJson(readFileSync(join(platformDir, "package.json"), "utf8"))
      : undefined;
    notes.push(`using read-only global install at ${fallbackDir} (clearly labeled fallback)`);
    return {
      status: "fallback-global",
      source: `global npm install at ${fallbackDir} (read-only fallback)`,
      version: packageJson?.version,
      packageJson,
      platformPackageJson,
      installResults,
      installMs,
      nodeModules: scanNodeModules(fallbackDir),
      esmImportCheck: { skipped: true, reason: "fallback global path imported directly by worker" },
      libEntry: fallbackEntry,
      notes,
    };
  }
  return {
    status: "failed",
    source: "npm registry temp project",
    version: undefined,
    packageJson: undefined,
    platformPackageJson: undefined,
    installResults,
    installMs,
    nodeModules: undefined,
    esmImportCheck: { skipped: true, reason: "install failed" },
    libEntry: undefined,
    notes,
  };
}

interface ParserInstallInfo {
  readonly babel: Record<string, unknown>;
  readonly treeSitter: Record<string, unknown>;
  readonly typescript: Record<string, unknown>;
  readonly dirs?: ParserPackageDirs;
  readonly loadMs?: number;
  readonly loadError?: string;
  readonly goProbeScriptPath?: string;
}

function installParserPackages(tempRoot: string): ParserInstallInfo {
  const babelDir = join(tempRoot, "parser-babel");
  const treeDir = join(tempRoot, "parser-tree-sitter");
  const tsDir = join(tempRoot, "parser-typescript");
  const babelInstall = installPackages(babelDir, [BABEL_SPEC], 120_000);
  const treeInstall = installPackages(treeDir, TREE_SITTER_SPECS, 180_000);
  const tsInstall = installPackages(tsDir, [TYPESCRIPT_SPEC], 120_000);
  const describe = (dir: string, installResults: readonly InstallResult[]): Record<string, unknown> => {
    const nodeModules = scanNodeModules(dir);
    const packages = (nodeModules["packages"] ?? []) as Array<Record<string, unknown>>;
    return {
      installResults,
      installMs: installResults.reduce((sum, entry) => sum + entry.installMs, 0),
      nodeModulesBytes: nodeModules["nodeModulesBytes"],
      nodeModulesFiles: nodeModules["nodeModulesFiles"],
      packages: packages.map((entry) => ({
        name: entry["name"],
        version: entry["version"],
        license: entry["license"],
        engines: entry["engines"],
        dependencies: entry["dependencies"],
        scripts: entry["scripts"],
      })),
      scripts: nodeModules["scripts"],
      nativeFiles: nodeModules["nativeFiles"],
      wasmFiles: nodeModules["wasmFiles"],
    };
  };
  const goDir = join(tempRoot, "go-probe");
  mkdirSync(goDir, { recursive: true });
  const goScriptPath = join(goDir, "parser_probe.go");
  writeFileSync(
    goScriptPath,
    `package main

import (
	"encoding/json"
	"go/parser"
	"go/token"
	"os"
	"time"
)

type fileResult struct {
	File    string   \`json:"file"\`
	ParseMs float64  \`json:"parseMs"\`
	Error   *string  \`json:"error"\`
	Imports []string \`json:"imports"\`
}

func main() {
	root := os.Args[1]
	files := os.Args[2:]
	out := struct {
		Files []fileResult \`json:"files"\`
	}{}
	for _, rel := range files {
		src, err := os.ReadFile(root + "/" + rel)
		item := fileResult{File: rel, Imports: []string{}}
		if err != nil {
			message := err.Error()
			item.Error = &message
		} else {
			fset := token.NewFileSet()
			started := time.Now()
			parsed, parseErr := parser.ParseFile(fset, rel, src, parser.ImportsOnly)
			item.ParseMs = float64(time.Since(started).Nanoseconds()) / 1e6
			if parseErr != nil {
				message := parseErr.Error()
				item.Error = &message
			} else {
				for _, imp := range parsed.Imports {
					pathText := imp.Path.Value
					if len(pathText) >= 2 {
						pathText = pathText[1 : len(pathText)-1]
					}
					item.Imports = append(item.Imports, pathText)
				}
			}
		}
		out.Files = append(out.Files, item)
	}
	encoder := json.NewEncoder(os.Stdout)
	_ = encoder.Encode(out)
}
`,
    "utf8",
  );
  return {
    babel: describe(babelDir, babelInstall),
    treeSitter: describe(treeDir, treeInstall),
    typescript: describe(tsDir, tsInstall),
    dirs: { babelProject: babelDir, treeSitterProject: treeDir, typescriptProject: tsDir, goProbeScript: goScriptPath },
    goProbeScriptPath: goScriptPath,
  };
}

interface SpawnRecord {
  readonly args: readonly string[];
  readonly durationMs: number;
}

function createCountingRunner(inner: CommandRunner, spawns: SpawnRecord[]): CommandRunner {
  return {
    async run(command: string, request: CommandRequest): Promise<CommandResult> {
      const started = performance.now();
      const result = await inner.run(command, request);
      spawns.push({ args: [...request.args], durationMs: performance.now() - started });
      return result;
    },
  };
}

function structuralContext(root: string, deadlineMs: number): RequestContext {
  return {
    workspace: { id: `engine-probe-${basename(root)}`, root },
    sessionId: "engine-probe-session",
    branchId: "engine-probe-branch",
    callId: "engine-probe-call",
    role: "worker",
    modelProfile: "universal",
    authorizedScope: { readRoots: [root], allowedTools: ["read"], policyVersion: "engine-probe-1" },
    deadlineMs,
    signal: new AbortController().signal,
  };
}

function outcomeStatus(outcome: unknown): string {
  if (typeof outcome === "object" && outcome !== null && typeof (outcome as { status?: unknown }).status === "string") {
    return (outcome as { status: string }).status;
  }
  return "unknown";
}

function outcomeLabel(outcome: unknown): string {
  const status = outcomeStatus(outcome);
  if (typeof outcome === "object" && outcome !== null) {
    const record = outcome as { reason?: unknown; detail?: unknown };
    if (typeof record.reason === "string" && record.reason.length > 0) {
      return `${status}:${record.reason}${typeof record.detail === "string" && record.detail.length > 0 ? `:${record.detail.slice(0, 120)}` : ""}`;
    }
  }
  return status;
}

function firstItemName(outcome: unknown): string | undefined {
  if (typeof outcome !== "object" || outcome === null) return undefined;
  const value = (outcome as { value?: unknown }).value;
  if (typeof value !== "object" || value === null) return undefined;
  const items = (value as { items?: unknown }).items;
  if (!Array.isArray(items) || items.length === 0) return undefined;
  const first = items[0];
  if (typeof first !== "object" || first === null) return undefined;
  return typeof (first as { name?: unknown }).name === "string" ? ((first as { name: string }).name) : undefined;
}

function firstItemRange(outcome: unknown): { name: string; filePath: string; startLine: number; endLine: number; kind?: string } | undefined {
  if (typeof outcome !== "object" || outcome === null) return undefined;
  const value = (outcome as { value?: unknown }).value;
  if (typeof value !== "object" || value === null) return undefined;
  const items = (value as { items?: unknown }).items;
  if (!Array.isArray(items) || items.length === 0) return undefined;
  const callableKinds = new Set(["function", "method", "class", "interface", "type", "struct", "trait"]);
  const callable = items.find((item) => {
    if (typeof item !== "object" || item === null) return false;
    const kind = (item as { symbolKind?: unknown }).symbolKind;
    return typeof kind === "string" && callableKinds.has(kind);
  });
  const first = (callable ?? items[0]) as { name?: unknown; symbolKind?: unknown; refs?: Array<Record<string, unknown>> };
  const ref = first.refs?.[0];
  if (typeof first.name !== "string" || ref === undefined) return undefined;
  return {
    name: first.name,
    filePath: typeof ref["relativePath"] === "string" ? ref["relativePath"] : "",
    startLine: typeof ref["startLine"] === "number" ? ref["startLine"] : 1,
    endLine: typeof ref["endLine"] === "number" ? ref["endLine"] : 1,
    ...(typeof first.symbolKind === "string" ? { kind: first.symbolKind } : {}),
  };
}

interface CliAccuracy {
  readonly search: Record<string, unknown>;
  readonly search2: Record<string, unknown>;
  readonly callers: Record<string, unknown>;
  readonly impact: Record<string, unknown>;
  readonly symbol: string | undefined;
  readonly symbolFile: string | undefined;
}

function cliQueryNodes(root: string, term: string, limit = 5): { status: string; items: Array<Record<string, unknown>>; durationMs: number; error?: string } {
  const started = performance.now();
  const run = runCommand("codegraph", ["query", term, "-j", "-l", String(limit), "-p", root], {
    cwd: root,
    timeoutMs: 20_000,
  });
  const durationMs = performance.now() - started;
  if (run.status !== 0) {
    return { status: "failed", items: [], durationMs, error: tail(run.stderr || run.stdout, 300) };
  }
  try {
    const parsed = JSON.parse(run.stdout) as Array<{ node?: Record<string, unknown> }>;
    const items = parsed
      .map((entry) => entry.node ?? {})
      .map((node) => ({
        id: typeof node["id"] === "string" ? node["id"] : undefined,
        name: typeof node["name"] === "string" ? node["name"] : undefined,
        kind: typeof node["kind"] === "string" ? node["kind"] : undefined,
        qualifiedName: typeof node["qualifiedName"] === "string" ? node["qualifiedName"] : undefined,
        filePath: typeof node["filePath"] === "string" ? node["filePath"] : undefined,
        startLine: typeof node["startLine"] === "number" ? node["startLine"] : undefined,
        endLine: typeof node["endLine"] === "number" ? node["endLine"] : undefined,
      }));
    return { status: "ok", items, durationMs };
  } catch (error) {
    return { status: "failed", items: [], durationMs, error: error instanceof Error ? error.message : String(error) };
  }
}

function cliCallers(root: string, symbol: string, symbolFile: string | undefined): { status: string; items: Array<Record<string, unknown>>; durationMs: number; error?: string } {
  const started = performance.now();
  const args = ["callers", symbol, "-j", "-l", "20", "-p", root];
  if (symbolFile !== undefined) args.push("-f", symbolFile);
  const run = runCommand("codegraph", args, { cwd: root, timeoutMs: 20_000 });
  const durationMs = performance.now() - started;
  if (run.status !== 0) {
    return { status: "failed", items: [], durationMs, error: tail(run.stderr || run.stdout, 300) };
  }
  try {
    const payload = JSON.parse(run.stdout) as {
      callers?: Array<Record<string, unknown>>;
      definitions?: Array<{ callers?: Array<Record<string, unknown>> }>;
    };
    const entries = payload.callers ?? (payload.definitions ?? []).flatMap((definition) => definition.callers ?? []);
    const items = entries.map((entry) => {
      const lines = Array.isArray(entry["lines"]) ? (entry["lines"] as number[]) : undefined;
      return {
        id: typeof entry["id"] === "string" ? entry["id"] : undefined,
        name: typeof entry["name"] === "string" ? entry["name"] : undefined,
        kind: typeof entry["kind"] === "string" ? entry["kind"] : undefined,
        filePath: typeof entry["filePath"] === "string" ? entry["filePath"] : undefined,
        startLine: typeof entry["startLine"] === "number" ? entry["startLine"] : lines?.[0],
        relationships: entry["relationships"],
      };
    });
    return { status: "ok", items, durationMs };
  } catch (error) {
    return { status: "failed", items: [], durationMs, error: error instanceof Error ? error.message : String(error) };
  }
}

function cliImpact(root: string, symbol: string, symbolFile: string | undefined): { status: string; items: Array<Record<string, unknown>>; durationMs: number; error?: string } {
  const started = performance.now();
  const args = ["impact", symbol, "-j", "-d", "2", "-p", root];
  if (symbolFile !== undefined) args.push("-f", symbolFile);
  const run = runCommand("codegraph", args, { cwd: root, timeoutMs: 20_000 });
  const durationMs = performance.now() - started;
  if (run.status !== 0) {
    return { status: "failed", items: [], durationMs, error: tail(run.stderr || run.stdout, 300) };
  }
  try {
    const payload = JSON.parse(run.stdout) as {
      affected?: Array<Record<string, unknown>>;
      definitions?: Array<{ affected?: Array<Record<string, unknown>> }>;
    };
    const entries = payload.affected ?? (payload.definitions ?? []).flatMap((definition) => definition.affected ?? []);
    const items = entries.map((entry) => ({
      id: typeof entry["id"] === "string" ? entry["id"] : undefined,
      name: typeof entry["name"] === "string" ? entry["name"] : undefined,
      kind: typeof entry["kind"] === "string" ? entry["kind"] : undefined,
      filePath: typeof entry["filePath"] === "string" ? entry["filePath"] : undefined,
      startLine: typeof entry["startLine"] === "number" ? entry["startLine"] : undefined,
    }));
    return { status: "ok", items, durationMs };
  } catch (error) {
    return { status: "failed", items: [], durationMs, error: error instanceof Error ? error.message : String(error) };
  }
}

function normalizeKeyedNodes(nodes: ReadonlyArray<Record<string, unknown>>): KeyedItem[] {
  return nodes.map((node) => {
    const key = `${String(node["name"])}|${String(node["filePath"])}|${String(node["startLine"] ?? "")}|${String(node["endLine"] ?? "")}|${String(node["kind"])}`;
    return { key, detail: node };
  });
}

function normalizeKeyedCallers(entries: ReadonlyArray<Record<string, unknown>>): KeyedItem[] {
  return entries.map((entry) => {
    const line = entry["startLine"] ?? entry["line"] ?? entry["edgeLine"];
    const key = `${String(entry["name"])}|${String(entry["filePath"])}|${String(line ?? "")}`;
    return { key, detail: entry };
  });
}

function normalizeKeyedImpact(entries: ReadonlyArray<Record<string, unknown>>): KeyedItem[] {
  return entries.map((entry) => {
    const key = `${String(entry["name"])}|${String(entry["filePath"])}|${String(entry["startLine"] ?? "")}|${String(entry["kind"])}`;
    return { key, detail: entry };
  });
}

async function timeAsync<T>(operation: () => Promise<T>): Promise<{ value: T | undefined; durationMs: number; error?: string }> {
  const started = performance.now();
  try {
    const value = await operation();
    return { value, durationMs: performance.now() - started };
  } catch (error) {
    return {
      value: undefined,
      durationMs: performance.now() - started,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function runCliProbe(input: {
  readonly root: string;
  readonly terms: readonly [string, string];
  readonly iterations: number;
}): Promise<Record<string, unknown>> {
  const { root, terms, iterations } = input;
  const initStarted = performance.now();
  const initRun = runCommand("codegraph", ["init", "-y", root], { cwd: root, timeoutMs: 120_000 });
  const initMs = performance.now() - initStarted;
  const initStatus =
    initRun.status === 0
      ? "built"
      : initRun.timedOut === true
        ? "timeout"
        : `failed(exit=${String(initRun.status)}${initRun.error === undefined ? "" : `,${initRun.error}`})`;
  const indexDir = join(root, ".codegraph");
  const indexDirBytes = existsSync(indexDir) ? dirSize(indexDir) : { bytes: 0, files: 0 };

  const spawns: SpawnRecord[] = [];
  const runner = createCountingRunner(createCommandRunner(), spawns);
  const provider = createCodegraphProvider({
    runner,
    statusTimeoutMs: 5_000,
    queryTimeoutMs: 20_000,
    syncTimeoutMs: 60_000,
  });
  const ctx = (): RequestContext => structuralContext(root, 30_000);
  const open = await timeAsync(() => provider.open(ctx()));
  const openOutcome = open.value;
  const openSummary =
    openOutcome === undefined
      ? { error: open.error ?? "no result" }
      : {
          status: openOutcome.status,
          ...(openOutcome.status === "ready" || openOutcome.status === "dirty" || openOutcome.status === "degraded"
            ? {
                indexState: openOutcome.index.state,
                counts: openOutcome.index.counts,
                languages: openOutcome.index.languages,
                parseErrors: openOutcome.index.parseErrors,
              }
            : {}),
        };
  const statusSamples: number[] = [];
  let statusOutcome = "unknown";
  for (let index = 0; index < 3; index += 1) {
    const status = await timeAsync(() => provider.status(ctx()));
    statusSamples.push(status.durationMs);
    statusOutcome = outcomeStatus(status.value);
  }

  const callableKinds = new Set(["function", "method", "class", "interface", "type", "struct", "trait"]);
  const pickUniqueCallable = (items: ReadonlyArray<Record<string, unknown>>, term: string): { name: string; filePath: string } | undefined => {
    const counts = new Map<string, number>();
    for (const item of items) {
      if (typeof item["name"] === "string") counts.set(item["name"], (counts.get(item["name"]) ?? 0) + 1);
    }
    const exact = items.find((item) =>
      item["name"] === term &&
      typeof item["kind"] === "string" &&
      callableKinds.has(item["kind"]) &&
      counts.get(term) === 1 &&
      typeof item["filePath"] === "string",
    );
    return exact === undefined ? undefined : { name: String(exact["name"]), filePath: String(exact["filePath"]) };
  };
  const preSearch1 = cliQueryNodes(root, terms[0], 20);
  let symbolHint = pickUniqueCallable(preSearch1.items, terms[0]);
  if (symbolHint === undefined) {
    const preSearch2 = cliQueryNodes(root, terms[1], 20);
    symbolHint = pickUniqueCallable(preSearch2.items, terms[1]);
  }

  const searchSamples: number[] = [];
  const relationshipSamples: number[] = [];
  const impactSamples: number[] = [];
  const exploreLikeSamples: number[] = [];
  const providerOutcomes: string[] = [];
  let symbol: string | undefined;
  let symbolFile: string | undefined = symbolHint?.filePath;
  symbol = symbolHint?.name;
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const before = spawns.length;
    const search1 = await timeAsync(() => provider.search(ctx(), { term: terms[0], limit: 5 }));
    searchSamples.push(search1.durationMs);
    if (iteration === 0) providerOutcomes.push(`search1=${outcomeLabel(search1.value)}`);
    const range = firstItemRange(search1.value);
    const chosenName = symbolHint?.name ?? range?.name ?? firstItemName(search1.value) ?? terms[0];
    const chosenFile = symbolHint?.filePath ?? range?.filePath;
    if (iteration === 0) {
      symbol = chosenName;
      symbolFile = chosenFile;
      providerOutcomes.push(`chosen=${chosenName}@${chosenFile ?? "?"}`);
    }
    const search2 = await timeAsync(() => provider.search(ctx(), { term: terms[1], limit: 5 }));
    searchSamples.push(search2.durationMs);
    if (iteration === 0) providerOutcomes.push(`search2=${outcomeLabel(search2.value)}`);
    const relationships = await timeAsync(() =>
      provider.relationships(ctx(), { direction: "callers", symbol: chosenName, limit: 5 }),
    );
    relationshipSamples.push(relationships.durationMs);
    if (iteration === 0) providerOutcomes.push(`relationships=${outcomeLabel(relationships.value)}`);
    const impact = await timeAsync(() => provider.impact(ctx(), { symbol: chosenName, depth: 2 }));
    impactSamples.push(impact.durationMs);
    if (iteration === 0) providerOutcomes.push(`impact=${outcomeLabel(impact.value)}`);
    exploreLikeSamples.push(search1.durationMs + search2.durationMs + relationships.durationMs);
    if (iteration === 0) {
      const iterationSpawns = spawns.slice(before);
      providerOutcomes.push(
        `firstExploreSpawns=${String(iterationSpawns.length)}(${iterationSpawns.map((spawn) => spawn.args[0] ?? "?").join(",")})`,
      );
    }
  }

  const spawnSummary = {
    totalSpawns: spawns.length,
    totalMs: spawns.reduce((sum, spawn) => sum + spawn.durationMs, 0),
    byCommand: Object.fromEntries(
      [...new Set(spawns.map((spawn) => spawn.args[0] ?? "?"))]
        .sort()
        .map((command) => {
          const matches = spawns.filter((spawn) => (spawn.args[0] ?? "?") === command);
          return [command, { count: matches.length, totalMs: matches.reduce((sum, spawn) => sum + spawn.durationMs, 0) }];
        }),
    ),
  };

  const exploreStarted = performance.now();
  const exploreRun = runCommand("codegraph", ["explore", terms[0], terms[1], "-p", root], {
    cwd: root,
    timeoutMs: 20_000,
  });
  const exploreMs = performance.now() - exploreStarted;

  // Peak RSS for one CLI process (status) measured through Python getrusage.
  const rssStarted = performance.now();
  const rssRun = runCommand(
    "python3",
    [
      "-c",
      `import subprocess,sys,time,resource,json
payload=json.loads(sys.argv[1])
t=time.perf_counter()
try:
 r=subprocess.run(payload["args"],cwd=payload["cwd"],capture_output=True,text=True,timeout=payload["timeout_s"])
 out={"returncode":r.returncode,"stdout":r.stdout,"stderr":r.stderr,"timedOut":False}
except subprocess.TimeoutExpired as e:
 out={"returncode":None,"stdout":e.stdout or "","stderr":e.stderr or "","timedOut":True}
out["durationMs"]=(time.perf_counter()-t)*1000
out["maxRssKb"]=resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
print(json.dumps(out))`,
      JSON.stringify({ args: ["codegraph", "status", "--json", root], cwd: root, timeout_s: 20 }),
    ],
    { cwd: root, timeoutMs: 25_000 },
  );
  const rssWallMs = performance.now() - rssStarted;
  let statusPeakRssBytes: number | undefined;
  let statusPythonMs: number | undefined;
  try {
    const parsed = JSON.parse(rssRun.stdout.trim()) as { maxRssKb?: number; durationMs?: number };
    if (typeof parsed.maxRssKb === "number") statusPeakRssBytes = parsed.maxRssKb * 1024;
    if (typeof parsed.durationMs === "number") statusPythonMs = parsed.durationMs;
  } catch {
    // leave undefined when wrapper could not be parsed
  }

  const emitSymbol = symbol ?? terms[0];
  const limitedImpactStarted = performance.now();
  const limitedImpact = await timeAsync(() => provider.impact(ctx(), { symbol: emitSymbol, depth: 2, limit: 5 }));
  const limitedImpactMs = performance.now() - limitedImpactStarted;
  const limitedImpactOutcome = limitedImpact.value as { status?: string; reason?: string; detail?: string } | undefined;
  const impactLimitProbe = {
    durationMs: limitedImpactMs,
    status: outcomeStatus(limitedImpact.value),
    reason: limitedImpactOutcome?.reason,
    detail: limitedImpactOutcome?.detail,
  };
  const accuracySearch = cliQueryNodes(root, terms[0]);
  const accuracySearch2 = cliQueryNodes(root, terms[1]);
  const accuracyCallers = cliCallers(root, emitSymbol, symbolFile);
  const directImpactSamples: number[] = [];
  let accuracyImpact = cliImpact(root, emitSymbol, symbolFile);
  directImpactSamples.push(accuracyImpact.durationMs);
  for (let index = 0; index < 2; index += 1) {
    const sample = cliImpact(root, emitSymbol, symbolFile);
    directImpactSamples.push(sample.durationMs);
    if (accuracyImpact.status !== "ok") accuracyImpact = sample;
  }
  const accuracy: CliAccuracy = {
    search: {
      term: terms[0],
      ...accuracySearch,
    },
    search2: {
      term: terms[1],
      ...accuracySearch2,
    },
    callers: {
      symbol: emitSymbol,
      symbolFile,
      ...accuracyCallers,
    },
    impact: {
      symbol: emitSymbol,
      symbolFile,
      ...accuracyImpact,
    },
    symbol: emitSymbol,
    symbolFile,
  };

  return {
    status: initStatus === "built" ? "measured" : "init-failed",
    init: { status: initStatus, durationMs: initMs, stdoutTail: tail(initRun.stdout, 200), stderrTail: tail(initRun.stderr, 200), indexDirBytes },
    open: { durationMs: open.durationMs, summary: openSummary },
    status: { samples: statusSamples, summary: summarizeSamples(statusSamples), outcome: statusOutcome },
    search: { samples: searchSamples, summary: summarizeSamples(searchSamples) },
    relationships: {
      samples: relationshipSamples,
      summary: summarizeSamples(relationshipSamples),
    },
    impact: { samples: impactSamples, summary: summarizeSamples(impactSamples) },
    exploreLike: { samples: exploreLikeSamples, summary: summarizeSamples(exploreLikeSamples) },
    spawns: spawnSummary,
    providerOutcomes,
    impactWithLimit: impactLimitProbe,
    directCliImpact: {
      symbol: emitSymbol,
      symbolFile,
      status: accuracyImpact.status,
      samples: directImpactSamples,
      summary: summarizeSamples(directImpactSamples),
      itemCount: accuracyImpact.items.length,
      ...(accuracyImpact.error === undefined ? {} : { error: accuracyImpact.error }),
    },
    exploreDirect: {
      command: `codegraph explore ${terms[0]} ${terms[1]} -p <root>`,
      durationMs: exploreMs,
      exitCode: exploreRun.status ?? null,
      stdoutBytes: Buffer.byteLength(exploreRun.stdout, "utf8"),
      stderrTail: tail(exploreRun.stderr, 200),
    },
    statusPeakRss: {
      wallMs: rssWallMs,
      pythonDurationMs: statusPythonMs,
      peakRssBytes: statusPeakRssBytes,
    },
    accuracy,
  };
}

interface McpResponse {
  readonly id?: number | string;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code?: number; readonly message?: string };
}

class McpClient {
  private readonly child;
  private buffer = "";
  private readonly pending = new Map<number, { resolve: (value: McpResponse) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private nextId = 1;
  readonly stderrChunks: string[] = [];
  readonly spawnStartedAt = performance.now();

  constructor(root: string, extraEnv: Record<string, string>, timeoutMs = 30_000) {
    this.child = spawn("codegraph", ["serve", "--mcp", "-p", root], {
      cwd: root,
      env: {
        ...process.env,
        CODEGRAPH_TELEMETRY: "0",
        CODEGRAPH_NO_PROMPT_HOOK: "1",
        CODEGRAPH_DAEMON_IDLE_TIMEOUT_MS: "2000",
        CODEGRAPH_DAEMON_MAX_IDLE_MS: "4000",
        ...extraEnv,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      let newline = this.buffer.indexOf("\n");
      while (newline >= 0) {
        const line = this.buffer.slice(0, newline).trim();
        this.buffer = this.buffer.slice(newline + 1);
        newline = this.buffer.indexOf("\n");
        if (line.length === 0) continue;
        try {
          const message = JSON.parse(line) as McpResponse;
          if (message.id !== undefined) {
            const key = Number(message.id);
            const pending = this.pending.get(key);
            if (pending !== undefined) {
              clearTimeout(pending.timer);
              this.pending.delete(key);
              pending.resolve(message);
            }
          }
        } catch {
          // non-JSON stdout is recorded in stderr-ish diagnostics; ignore for protocol wait
        }
      }
    });
    this.child.stderr.on("data", (chunk: string) => {
      if (this.stderrChunks.length < 20) this.stderrChunks.push(chunk);
    });
    this.child.on("exit", () => {
      for (const [key, pending] of this.pending) {
        clearTimeout(pending.timer);
        this.pending.delete(key);
        pending.reject(new Error("server exited before responding"));
      }
    });
    void timeoutMs;
  }

  request(method: string, params: Record<string, unknown>, timeoutMs = 30_000): Promise<McpResponse> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${String(timeoutMs)}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) })}\n`);
  }

  async initialize(): Promise<{ initializeMs: number; serverInfo: unknown }> {
    const response = await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "pi-engine-probe", version: "0.0.0" },
    });
    const initializeMs = performance.now() - this.spawnStartedAt;
    this.notify("notifications/initialized");
    return { initializeMs, serverInfo: response.result?.["serverInfo"] };
  }

  async close(timeoutMs = 5_000): Promise<{ closed: boolean; exitMs: number }> {
    const started = performance.now();
    try {
      this.child.stdin.end();
    } catch {
      // ignore
    }
    const exited = await new Promise<boolean>((resolve) => {
      if (this.child.exitCode !== null || this.child.signalCode !== null) {
        resolve(true);
        return;
      }
      const timer = setTimeout(() => resolve(false), timeoutMs);
      this.child.once("exit", () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
    if (!exited) {
      try {
        this.child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    return { closed: exited, exitMs: performance.now() - started };
  }

  stderrTail(): string {
    return tail(this.stderrChunks.join(""), 600);
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

function readDaemonLock(root: string): { pid?: number; socketPath?: string; startedAt?: number; version?: string; raw?: string } | undefined {
  const path = join(root, ".codegraph", "daemon.pid");
  if (!existsSync(path)) return undefined;
  try {
    const raw = readFileSync(path, "utf8");
    const parsed = JSON.parse(raw) as { pid?: number; socketPath?: string; startedAt?: number; version?: string };
    return { ...parsed, raw };
  } catch {
    return undefined;
  }
}

async function stopDaemonIfAlive(root: string, waitMs = 4_000): Promise<Record<string, unknown>> {
  const started = performance.now();
  const initial = readDaemonLock(root);
  if (initial?.pid === undefined) return { present: false, waitedMs: 0 };
  let exitedAt: number | undefined;
  while (performance.now() - started < waitMs) {
    if (!processAlive(initial.pid)) {
      exitedAt = performance.now() - started;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  let forcedStop = false;
  if (exitedAt === undefined && initial.pid !== process.pid) {
    try {
      process.kill(initial.pid, "SIGTERM");
      forcedStop = true;
    } catch {
      // already gone
    }
    const forceStarted = performance.now();
    while (performance.now() - forceStarted < 3_000) {
      if (!processAlive(initial.pid)) {
        exitedAt = performance.now() - started;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  const remaining = existsSync(join(root, ".codegraph"))
    ? readdirSync(join(root, ".codegraph")).filter((name) => name.startsWith("daemon"))
    : [];
  return {
    present: true,
    pid: initial.pid,
    socketPath: initial.socketPath,
    version: initial.version,
    exitedAtMs: exitedAt === undefined ? null : round(exitedAt),
    forcedStop,
    aliveAfterWait: processAlive(initial.pid),
    remainingArtifacts: remaining.sort(),
  };
}

interface ToolCallSummary {
  readonly calls: number;
  readonly samples: readonly number[];
  readonly summary: ReturnType<typeof summarizeSamples>;
  readonly bytes: readonly number[];
  readonly contentTypes: readonly string[];
  readonly structuredContentPresent: boolean;
  readonly structuredContentNull: boolean;
  readonly structuredContentAbsent: boolean;
  readonly isErrorPresent: boolean;
  readonly jsonParseable: boolean;
  readonly firstTextSnippet: string;
}

async function runMcpToolCalls(client: McpClient, tool: string, argsList: readonly Record<string, unknown>[]): Promise<ToolCallSummary> {
  const samples: number[] = [];
  const bytes: number[] = [];
  let contentTypes: string[] = [];
  let structuredContentPresent = false;
  let structuredContentNull = false;
  let structuredContentAbsent = false;
  let isErrorPresent = false;
  let jsonParseable = true;
  let firstTextSnippet = "";
  for (const args of argsList) {
    const started = performance.now();
    const response = await client.request("tools/call", { name: tool, arguments: args });
    samples.push(performance.now() - started);
    const result = response.result ?? {};
    const content = (result["content"] ?? []) as Array<{ type?: string; text?: string }>;
    contentTypes = content.map((item) => item.type ?? "unknown");
    structuredContentAbsent = !Object.prototype.hasOwnProperty.call(result, "structuredContent");
    if (!structuredContentAbsent) {
      structuredContentPresent = result["structuredContent"] !== undefined && result["structuredContent"] !== null;
      structuredContentNull = result["structuredContent"] === null;
    }
    isErrorPresent = Object.prototype.hasOwnProperty.call(result, "isError");
    const text = content[0]?.text ?? "";
    bytes.push(Buffer.byteLength(text, "utf8"));
    if (firstTextSnippet.length === 0 && text.length > 0) firstTextSnippet = text.slice(0, 160);
    if (text.length > 0) {
      try {
        JSON.parse(text);
      } catch {
        jsonParseable = false;
      }
    }
  }
  return {
    calls: samples.length,
    samples,
    summary: summarizeSamples(samples),
    bytes,
    contentTypes,
    structuredContentPresent,
    structuredContentNull,
    structuredContentAbsent,
    isErrorPresent,
    jsonParseable,
    firstTextSnippet,
  };
}

async function runDaemonProbe(input: {
  readonly root: string;
  readonly terms: readonly [string, string];
  readonly symbol: string | undefined;
  readonly symbolFile: string | undefined;
}): Promise<Record<string, unknown>> {
  const { root, terms, symbol, symbolFile } = input;
  const allowlistEnv = {
    CODEGRAPH_MCP_TOOLS: "explore,search,node,callers,callees,impact,files,status",
  };
  const result: Record<string, unknown> = { status: "measured" };
  const client1 = new McpClient(root, allowlistEnv);
  let initialized1: { initializeMs: number; serverInfo: unknown };
  try {
    initialized1 = await client1.initialize();
    const toolsListStarted = performance.now();
    const toolsResponse = await client1.request("tools/list", {});
    const toolsListMs = performance.now() - toolsListStarted;
    const tools = ((toolsResponse.result?.["tools"] ?? []) as Array<{ name?: string }>).map((tool) => tool.name ?? "?");
    const emitSymbol = symbol ?? terms[0];
    const search = await runMcpToolCalls(
      client1,
      "codegraph_search",
      Array.from({ length: 3 }, () => ({ query: terms[0], limit: 5 })),
    );
    const callers = await runMcpToolCalls(
      client1,
      "codegraph_callers",
      Array.from({ length: 3 }, () => ({
        symbol: emitSymbol,
        limit: 20,
        ...(symbolFile === undefined ? {} : { file: symbolFile }),
      })),
    );
    const impact = await runMcpToolCalls(
      client1,
      "codegraph_impact",
      Array.from({ length: 3 }, () => ({
        symbol: emitSymbol,
        depth: 2,
        ...(symbolFile === undefined ? {} : { file: symbolFile }),
      })),
    );
    const explore = await runMcpToolCalls(client1, "codegraph_explore", [
      { query: `${terms[0]} ${terms[1]}`, maxFiles: 4 },
    ]);
    const close1 = await client1.close();
    const daemonLockAfterClose = readDaemonLock(root);
    result["firstClient"] = {
      initializeMs: initialized1.initializeMs,
      serverInfo: initialized1.serverInfo,
      toolsListMs,
      toolCount: tools.length,
      tools,
      search,
      callers,
      impact,
      explore,
      close: close1,
      stderrTail: client1.stderrTail(),
    };

    // Warm attach while the detached daemon is still idle-alive.
    const client2 = new McpClient(root, allowlistEnv);
    try {
      const initialized2 = await client2.initialize();
      const warmSearch = await runMcpToolCalls(client2, "codegraph_search", [{ query: terms[1], limit: 5 }]);
      const close2 = await client2.close();
      result["warmAttach"] = {
        initializeMs: initialized2.initializeMs,
        search: warmSearch,
        close: close2,
        stderrTail: client2.stderrTail(),
      };
    } catch (error) {
      await client2.close();
      result["warmAttach"] = { error: error instanceof Error ? error.message : String(error), stderrTail: client2.stderrTail() };
    }
    result["daemonLifecycle"] = {
      lockAfterFirstClientClose: daemonLockAfterClose ?? null,
      cleanup: await stopDaemonIfAlive(root, 5_000),
    };
    return result;
  } catch (error) {
    await client1.close();
    result["status"] = "failed";
    result["error"] = error instanceof Error ? error.message : String(error);
    result["stderrTail"] = client1.stderrTail();
    result["cleanup"] = await stopDaemonIfAlive(root, 3_000);
    return result;
  }
}

async function runDaemonDefaultToolProbe(tempRoot: string): Promise<Record<string, unknown>> {
  const fixture = join(tempRoot, "mcp-default-fixture");
  mkdirSync(fixture, { recursive: true });
  writeFileSync(join(fixture, "a.ts"), "export function hello(value: number) { return value + 1; }\n", "utf8");
  writeFileSync(join(fixture, "b.ts"), "import { hello } from './a.ts';\nexport function caller() { return hello(1); }\n", "utf8");
  const init = runCommand("codegraph", ["init", "-y", fixture], { cwd: fixture, timeoutMs: 60_000 });
  if (init.status !== 0) return { status: "skipped", skipReason: `fixture init failed: ${tail(init.stderr, 200)}` };
  const client = new McpClient(fixture, {});
  try {
    const initialized = await client.initialize();
    const toolsResponse = await client.request("tools/list", {});
    const tools = ((toolsResponse.result?.["tools"] ?? []) as Array<{ name?: string }>).map((tool) => tool.name ?? "?");
    const close = await client.close();
    const cleanup = await stopDaemonIfAlive(fixture, 3_000);
    return {
      status: "measured",
      initializeMs: initialized.initializeMs,
      toolCount: tools.length,
      tools,
      close,
      cleanup,
    };
  } catch (error) {
    await client.close();
    return {
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
      stderrTail: client.stderrTail(),
      cleanup: await stopDaemonIfAlive(fixture, 3_000),
    };
  }
}

interface FilePick {
  readonly sourceFile: string | undefined;
  readonly terms: readonly [string, string];
}

function pickSearchTerms(text: string, sourceFile: string | undefined): readonly [string, string] {
  const declarations = (pattern: RegExp): string[] => {
    const found: string[] = [];
    for (const match of text.matchAll(pattern)) {
      const identifier = match[1];
      if (identifier !== undefined && identifier.length > 2 && !found.includes(identifier)) found.push(identifier);
    }
    return found;
  };
  const callables = [
    ...declarations(/^[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm),
    ...declarations(/^[ \t]*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gm),
    ...declarations(/^[ \t]*def\s+([A-Za-z_]\w*)/gm),
    ...declarations(/^[ \t]*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/gm),
    ...declarations(/^[ \t]*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/gm),
  ];
  const others = declarations(/^[ \t]*(?:export\s+)?(?:const|let|var|type|interface|enum|struct|trait)\s+([A-Za-z_$][\w$]*)/gm);
  const identifiers = [...callables, ...others];
  const fallback =
    sourceFile === undefined
      ? undefined
      : basename(sourceFile)
          .replace(/\.[^.]+$/, "")
          .split(/[^A-Za-z0-9]+/)
          .find((segment) => segment.length > 1);
  const term1 = identifiers[0] ?? fallback ?? "test";
  const term2 = identifiers[1] ?? (term1 === "test" ? "function" : "test");
  return [term1, term2];
}
function pickSourceFile(root: string, files: readonly string[]): FilePick {
  const isSource = (file: string): boolean => /\.(?:[cm]?[jt]sx?|py|go|rs)$/i.test(file);
  const isTest = (file: string): boolean => /(?:^|\/)(?:tests?|__tests__|testdata|fixtures)\//i.test(file);
  const candidates = files
    .filter((file) => isSource(file) && !isTest(file))
    .map((file) => {
      const preferred = /^(?:lib|src)\//.test(file) ? 0 : 1;
      return { file, score: preferred * 1000 + file.split("/").length * 10 + file.length };
    })
    .sort((left, right) => left.score - right.score || left.file.localeCompare(right.file))
    .map((entry) => entry.file);
  let fallbackFile: string | undefined;
  let fallbackTerms: readonly [string, string] = ["test", "function"];
  for (const file of candidates) {
    let text = "";
    try {
      text = readFileSync(join(root, file), "utf8").slice(0, 50_000);
    } catch {
      continue;
    }
    if (text.length === 0) continue;
    const terms = pickSearchTerms(text, file);
    if (fallbackFile === undefined) {
      fallbackFile = file;
      fallbackTerms = terms;
    }
    const identifierCount = [...text.matchAll(/^[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:function|class|const|let|var|def|func|fn|type|interface|enum|struct|trait)\s*\*?\s*(?:\([^)]*\)\s*)?([A-Za-z_$][\w$]*)/gm)].length;
    if (identifierCount >= 2 && text.length >= 200) return { sourceFile: file, terms };
  }
  return { sourceFile: fallbackFile, terms: fallbackTerms };
}

interface LibraryWorkerResult {
  readonly status?: string;
  readonly error?: string;
  readonly stack?: string;
  readonly queries?: Record<string, unknown>;
  readonly lifecycle?: Record<string, unknown>;
  readonly import?: Record<string, unknown>;
  readonly sync?: Record<string, unknown>;
  readonly wallMs?: number;
  readonly workerStderrTail?: string;
  readonly immediateAnalysis?: Record<string, unknown>;
}

function runLibraryWorker(input: {
  readonly libEntry: string;
  readonly root: string;
  readonly terms: readonly [string, string];
  readonly symbol: string | undefined;
  readonly symbolFile: string | undefined;
  readonly sourceFile: string | undefined;
  readonly outFile: string;
}): LibraryWorkerResult {
  const config = {
    libEntry: input.libEntry,
    root: input.root,
    outFile: input.outFile,
    terms: input.terms,
    ...(input.symbol === undefined ? {} : { symbol: input.symbol }),
    ...(input.symbolFile === undefined ? {} : { symbolFile: input.symbolFile }),
    ...(input.sourceFile === undefined ? {} : { sourceFile: input.sourceFile }),
    queryIterations: LIB_QUERY_ITERATIONS,
    contextIterations: LIB_CONTEXT_ITERATIONS,
  };
  const started = performance.now();
  const run = spawnSync(process.execPath, ["--max-old-space-size=2048", WORKER_PATH], {
    cwd: input.root,
    env: { ...process.env, PROBE_WORKER_CONFIG: JSON.stringify(config) },
    encoding: "utf8",
    timeout: 240_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const wallMs = performance.now() - started;
  const result: LibraryWorkerResult = { wallMs, workerStderrTail: tail(run.stderr ?? "", 800) };
  if (existsSync(input.outFile)) {
    try {
      const parsed = JSON.parse(readFileSync(input.outFile, "utf8")) as LibraryWorkerResult;
      return { ...parsed, wallMs, workerStderrTail: result.workerStderrTail };
    } catch (error) {
      return { status: "failed", error: `worker result unreadable: ${error instanceof Error ? error.message : String(error)}`, wallMs, workerStderrTail: result.workerStderrTail };
    }
  }
  return {
    status: "failed",
    error: `worker produced no result (exit ${String(run.status)}, signal ${String(run.signal)}, error ${run.error?.message ?? "none"})`,
    wallMs,
    workerStderrTail: result.workerStderrTail,
  };
}

function compareCliVsLibrary(cliAccuracy: CliAccuracy, library: LibraryWorkerResult): Record<string, unknown> {
  if (library.status !== "measured" || library.queries === undefined) {
    return { status: "skipped", skipReason: library.error ?? "library result unavailable" };
  }
  const queries = library.queries;
  const search = queries["search"] as { results?: Array<Record<string, unknown>> } | undefined;
  const search2 = queries["search2"] as { results?: Array<Record<string, unknown>> } | undefined;
  const callers = queries["callers"] as { entries?: Array<Record<string, unknown>> } | undefined;
  const impact = queries["impact"] as { nodes?: Array<Record<string, unknown>> } | undefined;
  const compare = (label: string, left: Array<Record<string, unknown>>, right: Array<Record<string, unknown>>, kind: "search" | "callers" | "impact") => {
    const leftKeyed =
      kind === "search"
        ? normalizeKeyedNodes(left)
        : kind === "callers"
          ? normalizeKeyedCallers(left)
          : normalizeKeyedImpact(left);
    const rightKeyed =
      kind === "search"
        ? normalizeKeyedNodes(right)
        : kind === "callers"
          ? normalizeKeyedCallers(right)
          : normalizeKeyedImpact(right);
    const diff = diffKeyedSets(leftKeyed, rightKeyed, 8);
    return {
      label,
      cliCount: diff.leftCount,
      libraryCount: diff.rightCount,
      commonCount: diff.commonCount,
      cliOnly: diff.leftOnly,
      libraryOnly: diff.rightOnly,
      cliOnlyDetails: diff.leftOnlyDetails,
      libraryOnlyDetails: diff.rightOnlyDetails,
    };
  };
  const cliSearch = (cliAccuracy.search["items"] as Array<Record<string, unknown>> | undefined) ?? [];
  const cliSearch2 = (cliAccuracy.search2["items"] as Array<Record<string, unknown>> | undefined) ?? [];
  const cliCallersItems = (cliAccuracy.callers["items"] as Array<Record<string, unknown>> | undefined) ?? [];
  const cliImpactItems = (cliAccuracy.impact["items"] as Array<Record<string, unknown>> | undefined) ?? [];
  return {
    status: "measured",
    symbol: cliAccuracy.symbol,
    symbolFile: cliAccuracy.symbolFile,
    search: {
      term: cliAccuracy.search["term"],
      ...compare("search", cliSearch, search?.results ?? [], "search"),
    },
    search2: {
      term: cliAccuracy.search2["term"],
      ...compare("search2", cliSearch2, search2?.results ?? [], "search"),
    },
    callers: compare("callers", cliCallersItems, callers?.entries ?? [], "callers"),
    impact: compare("impact", cliImpactItems, impact?.nodes ?? [], "impact"),
  };
}

function repoSourceRoot(spec: (typeof REPO_SPECS)[number]): string | undefined {
  if (spec.kind === "local") return existsSync(SELF_ROOT) ? SELF_ROOT : undefined;
  const path = join(CACHE_ROOT, spec.cacheDirName ?? spec.id);
  return existsSync(path) ? path : undefined;
}

function environmentInfo(): Record<string, unknown> {
  const cliVersion = runCommand("codegraph", ["--version"], { timeoutMs: 15_000 });
  const which = runCommand("which", ["codegraph"], { timeoutMs: 5_000 });
  const npmVersion = runCommand("npm", ["--version"], { timeoutMs: 10_000 });
  return {
    node: process.version,
    platform: platform(),
    arch: arch(),
    osRelease: release(),
    cpus: cpus().length,
    totalMemoryBytes: totalmem(),
    npm: npmVersion.stdout.trim(),
    codegraphCliVersion: cliVersion.stdout.trim() || cliVersion.stderr.trim(),
    codegraphCliPath: which.stdout.trim(),
    probeNodeExecArgv: process.execArgv,
  };
}

interface RepoReport {
  readonly id: string;
  readonly kind: string;
  readonly status: "measured" | "skipped";
  readonly skipReason: string | null;
  readonly sourcePath?: string;
  readonly copy?: { readonly copyMs: number; readonly filesWalked: number; readonly bytes: number };
  readonly sourcePick?: { readonly sourceFile: string | undefined; readonly terms: readonly [string, string] };
  readonly cli?: Record<string, unknown>;
  readonly daemon?: Record<string, unknown>;
  readonly library?: LibraryWorkerResult;
  readonly accuracy?: Record<string, unknown>;
  readonly ownExtractors?: Record<string, unknown>;
  readonly parserPrototypes?: Record<string, unknown>;
  readonly notes: string[];
}

async function probeRepo(input: {
  readonly spec: (typeof REPO_SPECS)[number];
  readonly tempRoot: string;
  readonly install: CodegraphInstallInfo;
  readonly parserLibs: ParserLibs | undefined;
  readonly parserDirs: ParserPackageDirs | undefined;
}): Promise<RepoReport> {
  const { spec, tempRoot, install, parserLibs, parserDirs } = input;
  const sourcePath = repoSourceRoot(spec);
  if (sourcePath === undefined) {
    return {
      id: spec.id,
      kind: spec.kind,
      status: "skipped",
      skipReason: spec.kind === "local" ? `local repository source ${SELF_ROOT} is absent` : `cached repo ${spec.cacheDirName ?? spec.id} is absent under ${CACHE_ROOT}`,
      notes: [],
    };
  }
  const target = join(tempRoot, `repo-${spec.id}`);
  const notes: string[] = [];
  const copyStarted = performance.now();
  copyRepoTemp(sourcePath, target);
  const copyMs = performance.now() - copyStarted;
  const walked = walkWorkspaceFiles(target, { maxFiles: 20_000 });
  const copiedBytes = dirSize(target).bytes;
  const pick = pickSourceFile(target, walked);
  notes.push(`copy ${formatBytes(copiedBytes)}, ${String(walked.length)} files in ${round(copyMs)}ms; pick ${pick.sourceFile ?? "none"} terms=${JSON.stringify(pick.terms)}`);

  const report: RepoReport = {
    id: spec.id,
    kind: spec.kind,
    status: "measured",
    skipReason: null,
    sourcePath,
    copy: { copyMs, filesWalked: walked.length, bytes: copiedBytes },
    sourcePick: pick,
    notes,
  };

  try {
    const cli = await runCliProbe({ root: target, terms: pick.terms, iterations: CLI_ITERATIONS });
    report.cli = cli;
    const cliAccuracy = (cli["accuracy"] ?? {}) as CliAccuracy;
    notes.push(
      `CLI init=${String((cli["init"] as Record<string, unknown> | undefined)?.["status"])} ${round(Number((cli["init"] as Record<string, unknown> | undefined)?.["durationMs"] ?? 0))}ms; spawns=${String((cli["spawns"] as Record<string, unknown> | undefined)?.["totalSpawns"])}; exploreOutcome=${outcomeText(cli)}`,
    );

    if (existsSync(join(target, ".codegraph"))) {
      const daemon = await runDaemonProbe({
        root: target,
        terms: pick.terms,
        symbol: cliAccuracy.symbol,
        symbolFile: cliAccuracy.symbolFile,
      });
      report.daemon = daemon;
      notes.push(`daemon status=${String(daemon["status"])}`);
    } else {
      report.daemon = { status: "skipped", skipReason: "CLI init did not create .codegraph" };
    }

    // Fresh copy state for library indexing; CLI index and daemon are done.
    rmSync(join(target, ".codegraph"), { recursive: true, force: true });

    report.ownExtractors = runOwnExtractorProbe(target);
    if (parserLibs !== undefined && parserDirs !== undefined) {
      report.parserPrototypes = runParserPrototypes({
        root: target,
        repoId: spec.id,
        libs: parserLibs,
        sampleLimit: PARSER_SAMPLE_FILES,
        goProbeScriptPath: parserDirs.goProbeScript,
      });
    } else {
      report.parserPrototypes = { status: "skipped", skipReason: "parser libraries unavailable" };
    }

    if (install.libEntry !== undefined) {
      const library = runLibraryWorker({
        libEntry: install.libEntry,
        root: target,
        terms: pick.terms,
        symbol: cliAccuracy.symbol,
        symbolFile: cliAccuracy.symbolFile,
        sourceFile: pick.sourceFile,
        outFile: join(tempRoot, `lib-${spec.id}.json`),
      });
      report.library = library;
      report.accuracy = compareCliVsLibrary(cliAccuracy, library);
      notes.push(
        `library status=${String(library.status ?? "unknown")} indexAll=${round(Number((library.lifecycle as Record<string, unknown> | undefined)?.["indexAllMs"] ?? 0))}ms maxRss=${formatBytes(Number((library.lifecycle as Record<string, unknown> | undefined)?.["maxRssBytes"] ?? 0))}`,
      );
      if (library.status !== "measured") notes.push(`library failure: ${library.error ?? "unknown"}`);
    } else {
      report.library = { status: "failed", error: "codegraph library unavailable (install failed and no fallback)" };
      report.accuracy = { status: "skipped", skipReason: "library unavailable" };
    }
    return report;
  } catch (error) {
    report.status = "skipped";
    report.skipReason = error instanceof Error ? error.message : String(error);
    notes.push(`probe exception: ${report.skipReason}`);
    return report;
  } finally {
    // Each repository copy is disposable; remove it after all measurements are recorded.
    try {
      rmSync(target, { recursive: true, force: true });
    } catch {
      notes.push(`could not remove temp repo copy ${target}`);
    }
  }
}

function outcomeText(cli: Record<string, unknown>): string {
  const outcomes = cli["providerOutcomes"];
  return Array.isArray(outcomes) ? outcomes.join(" | ") : "";
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const repoFilterArg = args.find((arg) => arg.startsWith("--repos="));
  const repoFilter = repoFilterArg === undefined
    ? undefined
    : new Set(repoFilterArg.slice("--repos=".length).split(",").map((value) => value.trim()).filter((value) => value.length > 0));
  const tempRoot = mkdtempSync(join(tmpdir(), "pi-engine-probe-"));
  const report: Record<string, unknown> = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    environment: environmentInfo(),
    command: `node benchmarks/engine-probe/probe.ts${repoFilterArg === undefined ? "" : ` ${repoFilterArg}`}`,
    tempRoot,
  };
  let exitCode = 0;
  try {
    const install = installCodegraph(tempRoot);
    report["codegraphInstall"] = install;
    const parserInstall = installParserPackages(tempRoot);
    report["parserInstall"] = parserInstall;
    let parserLibs: ParserLibs | undefined;
    if (parserInstall.dirs !== undefined) {
      const loadStarted = performance.now();
      try {
        parserLibs = await loadParserLibs(parserInstall.dirs);
        report["parserLoad"] = { status: "loaded", loadMs: performance.now() - loadStarted };
      } catch (error) {
        report["parserLoad"] = {
          status: "failed",
          loadMs: performance.now() - loadStarted,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    report["daemonDefaultTools"] = await runDaemonDefaultToolProbe(tempRoot);
    const repos: RepoReport[] = [];
    for (const spec of REPO_SPECS) {
      if (repoFilter !== undefined && !repoFilter.has(spec.id)) continue;
      const started = performance.now();
      const repoReport = await probeRepo({
        spec,
        tempRoot,
        install,
        parserLibs,
        parserDirs: parserInstall.dirs,
      });
      repoReport.notes.push(`phase total ${round(performance.now() - started)}ms`);
      repos.push(repoReport);
      report["repos"] = repos;
      writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
      process.stderr.write(`[engine-probe] ${spec.id}: ${repoReport.status}${repoReport.skipReason === null ? "" : ` (${repoReport.skipReason})`}\n`);
    }
    report["repos"] = repos;
    report["limitations"] = [
      "CLI measurements use the installed PATH codegraph CLI (1.6.5); the temp-installed in-process library and MCP server are 1.6.7. Version skew is recorded, not hidden.",
      "Repository copies exclude VCS, node_modules, build outputs and other cache directories via the same walker/copy rules as the T8 baseline.",
      "Parser prototypes run on a deterministic evenly-spaced sample of up to 120 JS/TS files per repository; own-extractor timing runs on all walked source files.",
      "RSS for in-process library is the worker process RSS (V8 heap + WASM + native kernel); CLI peak RSS is measured for one status process via Python getrusage, not every spawn.",
      "Daemon/MCP probes use CODEGRAPH_MCP_TOOLS to expose structured-named tools, which still return prose markdown only; default tool count is probed separately on a tiny fixture.",
      "Timing numbers are observed wall-clock values and vary per run; report structure, counts, skip reasons and accuracy sets are deterministic except timing fields.",
    ];
    writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  } catch (error) {
    exitCode = 1;
    report["fatalError"] = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    report["fatalStack"] = error instanceof Error ? error.stack?.split("\n").slice(0, 10).join("\n") : undefined;
    writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
    process.stderr.write(`[engine-probe] fatal: ${String(report["fatalError"])}\n`);
  } finally {
    try {
      rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      process.stderr.write(`[engine-probe] warning: could not remove temp root ${tempRoot}\n`);
    }
  }
  process.exitCode = exitCode;
}

void main();
