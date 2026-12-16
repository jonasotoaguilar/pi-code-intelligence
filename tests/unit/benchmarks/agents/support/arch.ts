import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";

import { defaultCacheRoot, repositorySlug } from "../../../../../benchmarks/repos/cache.ts";
import type { RepositorySource } from "../../../../../benchmarks/agents/types.ts";

/**
 * Test-only static re-derivation of the architecture corpus gold from the cached pinned clones.
 *
 * The clones live outside the package, so every re-derivation case skips with a plain message when
 * the cache is cold. Nothing here writes or starts a process: it reads source files and resolves
 * specifiers the way the package's own questions require, so a gold that drifted from the pinned
 * bytes fails the test instead of silently grading itself.
 */

export function cachedRepo(repo: RepositorySource): string | undefined {
  const path = join(defaultCacheRoot(), repositorySlug(repo.url));
  if (!existsSync(join(path, ".git"))) {
    return undefined;
  }
  try {
    const head = readFileSync(join(path, ".git", "HEAD"), "utf8").trim();
    if (head.startsWith("ref: ") || head !== repo.commit) {
      return undefined;
    }
    return path;
  } catch {
    return undefined;
  }
}

export function readRepo(root: string, relativePath: string): string {
  return readFileSync(join(root, relativePath), "utf8");
}

const SKIPPED_DIRS = new Set(["node_modules", "dist", ".git", ".codegraph"]);

export function repoFiles(root: string, prefix: string, extensions: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (relativeDir: string): void => {
    for (const entry of readdirSync(join(root, relativeDir), { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) {
          continue;
        }
        walk(`${relativeDir}/${entry.name}`);
        continue;
      }
      if (entry.isFile() && extensions.some((extension) => entry.name.endsWith(extension))) {
        out.push(`${relativeDir}/${entry.name}`);
      }
    }
  };
  walk(prefix);
  return out.sort();
}

export function nestNonTestFiles(root: string): string[] {
  return repoFiles(root, "packages", [".ts", ".tsx"]).filter(
    (file) => !file.endsWith(".spec.ts") && !file.includes("/test/"),
  );
}

function posixExists(root: string, relativePath: string): boolean {
  return existsSync(join(root, relativePath));
}

function posixFile(root: string, relativePath: string): boolean {
  try {
    return statSync(join(root, relativePath)).isFile();
  } catch {
    return false;
  }
}

function resolveRelative(root: string, fromFile: string, specifier: string): string | undefined {
  const base = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  const candidates = base.endsWith(".js")
    ? [base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx")]
    : [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`];
  return candidates.find((candidate) => posixFile(root, candidate));
}

function resolveNestCore(root: string, specifier: string): string | undefined {
  if (specifier !== "@nestjs/core" && !specifier.startsWith("@nestjs/core/")) {
    return undefined;
  }
  const manifestPath = join(root, "packages/core/package.json");
  if (!existsSync(manifestPath)) {
    return undefined;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    exports?: Record<string, string>;
  };
  const exportsMap = manifest.exports ?? {};
  const rest = specifier === "@nestjs/core" ? "" : specifier.slice("@nestjs/core/".length);
  const key = rest.length === 0 ? "." : `./${rest}`;
  const target =
    exportsMap[key] ??
    exportsMap["./*.js"]?.replace("*", rest) ??
    exportsMap["./*"]?.replace("*", rest);
  if (target === undefined) {
    return undefined;
  }
  const base = posix.normalize(posix.join("packages/core", target));
  const candidates = [base.replace(/\.js$/, ".ts"), `${base}.ts`, `${base}/index.ts`];
  return candidates.find((candidate) => posixExists(root, candidate));
}

export function resolveImport(root: string, fromFile: string, specifier: string): string | undefined {
  if (specifier.startsWith(".")) {
    return resolveRelative(root, fromFile, specifier);
  }
  return resolveNestCore(root, specifier);
}

interface ImportedBinding {
  readonly imported: string;
  readonly module: string;
}

function namedImportBindings(source: string): ImportedBinding[] {
  const out: ImportedBinding[] = [];
  const pattern = /\bimport\s+(?:type\s+)?\{([^{}]*)\}\s+from\s+["']([^"']+)["']/g;
  for (const match of source.matchAll(pattern)) {
    const module = match[2] ?? "";
    for (const part of (match[1] ?? "").split(",")) {
      const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]?.trim() ?? "";
      if (name.length > 0) {
        out.push({ imported: name, module });
      }
    }
  }
  return out;
}

function escapes(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when `file` declares `symbol` or re-exports it through a star or named export sleeve. */
export function exportsSymbol(root: string, file: string, symbol: string, seen = new Set<string>()): boolean {
  if (seen.has(file)) {
    return false;
  }
  seen.add(file);
  const source = readRepo(root, file);
  if (new RegExp(`\\bexport\\s+(?:declare\\s+)?(?:class|const|function|interface|type|enum)\\s+${escapes(symbol)}\\b`).test(source)) {
    return true;
  }
  for (const match of source.matchAll(/\bexport\s+\*\s+from\s+["']([^"']+)["']/g)) {
    const target = resolveImport(root, file, match[1] ?? "");
    if (target !== undefined && exportsSymbol(root, target, symbol, seen)) {
      return true;
    }
  }
  const named = /\bexport\s+(?:type\s+)?\{([^{}]*)\}\s+from\s+["']([^"']+)["']/g;
  for (const match of source.matchAll(named)) {
    const names = (match[1] ?? "")
      .split(",")
      .map((part) => part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]?.trim() ?? "")
      .filter((name) => name.length > 0);
    if (!names.includes(symbol)) {
      continue;
    }
    const target = resolveImport(root, file, match[2] ?? "");
    if (target !== undefined && exportsSymbol(root, target, symbol, seen)) {
      return true;
    }
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* Fastify request flow                                                       */
/* -------------------------------------------------------------------------- */

const FASTIFY_FLOW_STEPS = [
  { file: "lib/route.js", symbol: "routeHandler", declaration: /^function routeHandler\s*\(/ },
  { file: "lib/route.js", symbol: "runPreParsing", declaration: /^function runPreParsing\s*\(/ },
  { file: "lib/handle-request.js", symbol: "handleRequest", declaration: /^function handleRequest\s*\(/ },
  { file: "lib/handle-request.js", symbol: "handler", declaration: /^function handler\s*\(/ },
  { file: "lib/handle-request.js", symbol: "preValidationCallback", declaration: /^function preValidationCallback\s*\(/ },
  { file: "lib/handle-request.js", symbol: "validationCompleted", declaration: /^function validationCompleted\s*\(/ },
  { file: "lib/handle-request.js", symbol: "preHandlerCallback", declaration: /^function preHandlerCallback\s*\(/ },
  { file: "lib/handle-request.js", symbol: "preHandlerCallbackInner", declaration: /^function preHandlerCallbackInner\s*\(/ },
  { file: "lib/reply.js", symbol: "Reply.prototype.send", declaration: /^Reply\.prototype\.send\s*=\s*function\s*\(/ },
] as const;

export function deriveFastifyFlow(root: string): string[] {
  return FASTIFY_FLOW_STEPS.map((step) => {
    const lines = readRepo(root, step.file).split("\n");
    const index = lines.findIndex((line) => step.declaration.test(line.trim()));
    if (index < 0) {
      throw new Error(`${step.symbol} is not declared in ${step.file}`);
    }
    return `${step.file}:${String(index + 1)}:${step.symbol}`;
  });
}

export function fastifyFlowCallEdges(root: string): Array<{ from: string; to: string; calls: boolean }> {
  const edges: Array<{ from: string; to: string; calls: boolean }> = [];
  for (let index = 0; index < FASTIFY_FLOW_STEPS.length - 1; index += 1) {
    const from = FASTIFY_FLOW_STEPS[index];
    const to = FASTIFY_FLOW_STEPS[index + 1];
    if (from === undefined || to === undefined) {
      continue;
    }
    const source = readRepo(root, from.file);
    const calls =
      to.symbol === "Reply.prototype.send"
        ? source.includes(".send(")
        : new RegExp(`\\b${escapes(to.symbol)}\\b`).test(source);
    edges.push({ from: `${from.file}:${from.symbol}`, to: `${to.file}:${to.symbol}`, calls });
  }
  return edges;
}

/* -------------------------------------------------------------------------- */
/* Nest helpers barrel impact partition                                       */
/* -------------------------------------------------------------------------- */

export function deriveNestHelpersImpact(root: string): { affected: string[]; unaffected: string[] } {
  const files = nestNonTestFiles(root);
  const symbols = ["ContextIdFactory", "HttpAdapterHost"] as const;
  const declarations = new Map<string, string>();
  for (const symbol of symbols) {
    const declaration = files.find((file) =>
      new RegExp(`\\bexport\\s+class\\s+${escapes(symbol)}\\b`).test(readRepo(root, file)),
    );
    if (declaration === undefined) {
      throw new Error(`no declaration for ${symbol}`);
    }
    declarations.set(symbol, declaration);
  }

  const affected: string[] = [];
  const unaffected: string[] = [];
  for (const file of files) {
    const source = readRepo(root, file);
    const imports = namedImportBindings(source).filter((entry) =>
      (symbols as readonly string[]).includes(entry.imported),
    );
    for (const entry of imports) {
      const target = resolveImport(root, file, entry.module);
      if (target === undefined || !exportsSymbol(root, target, entry.imported)) {
        continue;
      }
      if (target === declarations.get(entry.imported)) {
        unaffected.push(file);
      } else {
        affected.push(file);
      }
    }
  }
  return {
    affected: [...new Set(affected)].sort(),
    unaffected: [...new Set(unaffected)].sort(),
  };
}

/* -------------------------------------------------------------------------- */
/* Nest ExecutionContextHost callers                                          */
/* -------------------------------------------------------------------------- */

export function deriveNestExecutionContextHostCallers(root: string): string[] {
  return nestNonTestFiles(root)
    .filter((file) => /\bnew\s+ExecutionContextHost\s*\(/.test(readRepo(root, file)))
    .sort();
}

export function importModulesFor(root: string, file: string, symbol: string): string[] {
  return namedImportBindings(readRepo(root, file))
    .filter((entry) => entry.imported === symbol)
    .map((entry) => entry.module)
    .sort();
}

/* -------------------------------------------------------------------------- */
/* Hono middleware re-exported factories                                      */
/* -------------------------------------------------------------------------- */

function declaredValueNames(source: string): Set<string> {
  const names = new Set<string>();
  for (const match of source.matchAll(/\bexport\s+(?:const|let|var|function|class)\s+([A-Za-z0-9_$]+)/g)) {
    const name = match[1];
    if (name !== undefined) {
      names.add(name);
    }
  }
  return names;
}

export function deriveHonoReexportedMiddleware(root: string): string[] {
  const base = "src/middleware";
  const result: string[] = [];
  for (const entry of readdirSync(join(root, base), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) {
      continue;
    }
    const indexFile = `${base}/${entry.name}/index.ts`;
    if (!posixExists(root, indexFile)) {
      continue;
    }
    const indexSource = readRepo(root, indexFile);
    let matched = false;
    const pattern = /\bexport\s+(?:(type)\s+)?\{([^{}]*)\}\s+from\s+["']([^"']+)["']/g;
    for (const match of indexSource.matchAll(pattern)) {
      if (match[1] === "type") {
        continue;
      }
      const names = (match[2] ?? "")
        .split(",")
        .map((part) => part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]?.trim() ?? "")
        .filter((name) => name.length > 0);
      const specifier = match[3] ?? "";
      if (!specifier.startsWith("./")) {
        continue;
      }
      const targetBase = posix.normalize(posix.join(posix.dirname(indexFile), specifier));
      const target = targetBase.endsWith(".ts") ? targetBase : `${targetBase}.ts`;
      if (posix.dirname(target) !== posix.dirname(indexFile) || !posixExists(root, target)) {
        continue;
      }
      const values = declaredValueNames(readRepo(root, target));
      if (names.some((name) => values.has(name))) {
        matched = true;
        break;
      }
    }
    if (matched) {
      result.push(`${base}/${entry.name}`);
    }
  }
  return result.sort();
}

/* -------------------------------------------------------------------------- */
/* Vitest start flow across workspace packages                                */
/* -------------------------------------------------------------------------- */

const VITEST_FLOW_STEPS = [
  {
    file: "packages/vitest/src/node/cli/cli-api.ts",
    symbol: "startVitest",
    declaration: /^export async function startVitest\s*\(/,
  },
  {
    file: "packages/vitest/src/node/cli/cli-api.ts",
    symbol: "prepareVitest",
    declaration: /^export async function prepareVitest\s*\(/,
  },
  {
    file: "packages/vitest/src/node/create.ts",
    symbol: "createVitest",
    declaration: /^export async function createVitest\s*\(/,
  },
  {
    file: "packages/vitest/src/node/config/resolveConfig.ts",
    symbol: "resolveConfig",
    declaration: /^export async function resolveConfig\s*\(/,
  },
  {
    file: "packages/utils/src/helpers.ts",
    symbol: "deepMerge",
    declaration: /^export function deepMerge\b/,
  },
] as const;

export function deriveVitestFlow(root: string): string[] {
  return VITEST_FLOW_STEPS.map((step) => {
    const lines = readRepo(root, step.file).split("\n");
    // Overloaded functions repeat the declaration header; the last one is the implementation.
    const index = lines.findLastIndex((line) => step.declaration.test(line.trim()));
    if (index < 0) {
      throw new Error(`${step.symbol} is not declared in ${step.file}`);
    }
    return `${step.file}:${String(index + 1)}:${step.symbol}`;
  });
}

export function vitestFlowCallEdges(root: string): Array<{ from: string; to: string; calls: boolean }> {
  const edges: Array<{ from: string; to: string; calls: boolean }> = [];
  for (let index = 0; index < VITEST_FLOW_STEPS.length - 1; index += 1) {
    const from = VITEST_FLOW_STEPS[index];
    const to = VITEST_FLOW_STEPS[index + 1];
    if (from === undefined || to === undefined) {
      continue;
    }
    const source = readRepo(root, from.file);
    const calls = new RegExp(`\\b${escapes(to.symbol)}\\b`).test(source);
    edges.push({ from: `${from.file}:${from.symbol}`, to: `${to.file}:${to.symbol}`, calls });
  }
  return edges;
}

/* -------------------------------------------------------------------------- */
/* Vitest stringify callers through workspace re-exports                      */
/* -------------------------------------------------------------------------- */

interface VitestWorkspace {
  readonly packages: Map<string, string>;
}

function vitestWorkspace(root: string): VitestWorkspace {
  const packages = new Map<string, string>();
  const packagesDir = join(root, "packages");
  if (!existsSync(packagesDir)) {
    return { packages };
  }
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const dir = `packages/${entry.name}`;
    if (!posixExists(root, `${dir}/package.json`)) {
      continue;
    }
    const manifest = JSON.parse(readRepo(root, `${dir}/package.json`)) as { name?: string };
    if (typeof manifest.name === "string") {
      packages.set(manifest.name, dir);
    }
  }
  return { packages };
}

function vitestExportSource(value: unknown): string | undefined {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (typeof record["__vitest_source__"] === "string") {
    return record["__vitest_source__"];
  }
  for (const key of ["import", "default", "node", "require"]) {
    const nested = vitestExportSource(record[key]);
    if (nested !== undefined) {
      return nested;
    }
  }
  return undefined;
}

function resolveVitestPackage(
  root: string,
  workspace: VitestWorkspace,
  specifier: string,
): string | undefined {
  let packageName: string;
  let subpath: string;
  if (specifier.startsWith("@vitest/")) {
    const parts = specifier.split("/");
    packageName = parts.slice(0, 2).join("/");
    subpath = parts.slice(2).join("/");
  } else if (specifier === "vitest" || specifier.startsWith("vitest/")) {
    packageName = "vitest";
    subpath = specifier.slice("vitest".length).replace(/^\//, "");
  } else {
    return undefined;
  }
  const dir = workspace.packages.get(packageName);
  if (dir === undefined) {
    return undefined;
  }
  const manifest = JSON.parse(readRepo(root, `${dir}/package.json`)) as {
    exports?: Record<string, unknown>;
  };
  const key = subpath.length === 0 ? "." : `./${subpath}`;
  const entry = manifest.exports?.[key];
  const source = vitestExportSource(entry);
  if (source === undefined) {
    return undefined;
  }
  const target = posix.normalize(posix.join(dir, source));
  return posixExists(root, target) ? target : undefined;
}

function resolveVitestImport(
  root: string,
  workspace: VitestWorkspace,
  fromFile: string,
  specifier: string,
): string | undefined {
  if (specifier.startsWith(".")) {
    return resolveRelative(root, fromFile, specifier);
  }
  return resolveVitestPackage(root, workspace, specifier);
}

interface VitestNamedImport {
  readonly imported: string;
  readonly local: string;
  readonly module: string;
  readonly typeOnly: boolean;
}

function vitestNamedImports(source: string): VitestNamedImport[] {
  const out: VitestNamedImport[] = [];
  const pattern = /\bimport\s+(?:(type)\s+)?\{([^{}]*)\}\s+from\s+["']([^"']+)["']/g;
  for (const match of source.matchAll(pattern)) {
    const wholeType = match[1] === "type";
    const module = match[3] ?? "";
    for (const part of (match[2] ?? "").split(",")) {
      const trimmed = part.trim();
      if (trimmed.length === 0) {
        continue;
      }
      const partType = /^type\s+/.test(trimmed);
      const cleaned = trimmed.replace(/^type\s+/, "");
      const names = cleaned.split(/\s+as\s+/);
      const imported = names[0]?.trim() ?? "";
      const local = names[1]?.trim() ?? imported;
      if (imported.length > 0) {
        out.push({ imported, local, module, typeOnly: wholeType || partType });
      }
    }
  }
  return out;
}

function vitestExportedLocally(source: string, symbol: string): boolean {
  const pattern = /\bexport\s+(?:(type)\s+)?\{([^{}]*)\}(?!\s+from\b)/g;
  for (const match of source.matchAll(pattern)) {
    if (match[1] === "type") {
      continue;
    }
    for (const part of (match[2] ?? "").split(",")) {
      const cleaned = part.trim().replace(/^type\s+/, "");
      const exported = cleaned.split(/\s+as\s+/)[1]?.trim() ?? cleaned.split(/\s+as\s+/)[0]?.trim() ?? "";
      if (exported === symbol) {
        return true;
      }
    }
  }
  return false;
}

function resolveVitestExportOrigin(
  root: string,
  workspace: VitestWorkspace,
  file: string,
  symbol: string,
  seen = new Set<string>(),
): string | undefined {
  if (seen.has(file)) {
    return undefined;
  }
  seen.add(file);
  const source = readRepo(root, file);
  if (
    new RegExp(
      `\\bexport\\s+(?:declare\\s+)?(?:class|const|let|var|function|interface|type|enum)\\s+${escapes(symbol)}\\b`,
    ).test(source)
  ) {
    return file;
  }
  for (const match of source.matchAll(/\bexport\s+\*\s+from\s+["']([^"']+)["']/g)) {
    const target = resolveVitestImport(root, workspace, file, match[1] ?? "");
    if (target === undefined) {
      continue;
    }
    const origin = resolveVitestExportOrigin(root, workspace, target, symbol, new Set(seen));
    if (origin !== undefined) {
      return origin;
    }
  }
  const reexportPattern = /\bexport\s+(?:(type)\s+)?\{([^{}]*)\}\s+from\s+["']([^"']+)["']/g;
  for (const match of source.matchAll(reexportPattern)) {
    if (match[1] === "type") {
      continue;
    }
    const names = (match[2] ?? "")
      .split(",")
      .map((part) => part.trim().replace(/^type\s+/, ""))
      .filter((part) => part.length > 0);
    const exported = names.map((part) => part.split(/\s+as\s+/)[1]?.trim() ?? part.split(/\s+as\s+/)[0]?.trim() ?? "");
    if (!exported.includes(symbol)) {
      continue;
    }
    const target = resolveVitestImport(root, workspace, file, match[3] ?? "");
    if (target === undefined) {
      continue;
    }
    const origin = resolveVitestExportOrigin(root, workspace, target, symbol, new Set(seen));
    if (origin !== undefined) {
      return origin;
    }
  }
  if (vitestExportedLocally(source, symbol)) {
    if (
      new RegExp(
        `\\b(?:class|const|let|var|function|interface|type|enum)\\s+${escapes(symbol)}\\b`,
      ).test(source)
    ) {
      return file;
    }
    for (const binding of vitestNamedImports(source)) {
      if (binding.typeOnly || binding.imported !== symbol) {
        continue;
      }
      const target = resolveVitestImport(root, workspace, file, binding.module);
      if (target === undefined) {
        continue;
      }
      const origin = resolveVitestExportOrigin(root, workspace, target, symbol, new Set(seen));
      if (origin !== undefined) {
        return origin;
      }
    }
  }
  return undefined;
}

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function vitestCallsBinding(source: string, name: string): boolean {
  const code = withoutComments(source);
  const pattern = new RegExp(`(?<![\\w$])${escapes(name)}\\s*\\(`, "g");
  for (const match of code.matchAll(pattern)) {
    const index = match.index ?? 0;
    const lineStart = code.lastIndexOf("\n", index - 1) + 1;
    const lineEnd = code.indexOf("\n", index);
    const line = code.slice(lineStart, lineEnd === -1 ? code.length : lineEnd);
    const trimmed = line.trim();
    if (/^(?:import|export)\b/.test(trimmed) || /\bfunction\s+$/.test(code.slice(Math.max(0, index - 20), index))) {
      continue;
    }
    return true;
  }
  return false;
}

function vitestNonTestFiles(root: string): string[] {
  return repoFiles(root, "packages", [".ts", ".tsx"]).filter(
    (file) =>
      !/\.(?:test|spec)\.tsx?$/.test(file) &&
      !file.includes("/__tests__/") &&
      !file.includes("/test/"),
  );
}

export function deriveVitestStringifyCallers(root: string): string[] {
  const workspace = vitestWorkspace(root);
  const declaration = "packages/utils/src/display.ts";
  const callers: string[] = [];
  for (const file of vitestNonTestFiles(root)) {
    const source = readRepo(root, file);
    if (!vitestCallsBinding(source, "stringify")) {
      continue;
    }
    for (const binding of vitestNamedImports(source)) {
      if (binding.typeOnly || binding.imported !== "stringify") {
        continue;
      }
      const target = resolveVitestImport(root, workspace, file, binding.module);
      if (target === undefined) {
        continue;
      }
      const origin = resolveVitestExportOrigin(root, workspace, target, "stringify");
      if (origin === declaration) {
        callers.push(file);
        break;
      }
    }
  }
  return [...new Set(callers)].sort();
}

/* -------------------------------------------------------------------------- */
/* Composite relation gold: Vitest stringify + display test consumers          */
/* -------------------------------------------------------------------------- */

const VITEST_STRINGIFY_DECLARATION = "packages/utils/src/display.ts";
const VITEST_STRINGIFY_FLOW_STEPS = [
  {
    file: "packages/utils/src/error.ts",
    symbol: "processError",
    declaration: /^export function processError\s*\(/,
  },
  {
    file: "packages/utils/src/diff/index.ts",
    symbol: "printDiffOrStringify",
    declaration: /^export function printDiffOrStringify\s*\(/,
  },
  {
    file: "packages/utils/src/diff/index.ts",
    symbol: "printReceived",
    declaration: /^function printReceived\s*\(/,
  },
  {
    file: "packages/utils/src/display.ts",
    symbol: "stringify",
    declaration: /^export function stringify\s*\(/,
  },
] as const;

export function deriveVitestStringifyDefinition(root: string): string {
  const declaration = VITEST_STRINGIFY_FLOW_STEPS[3];
  const lines = readRepo(root, VITEST_STRINGIFY_DECLARATION).split("\n");
  const index = lines.findLastIndex((line) => declaration.declaration.test(line.trim()));
  if (index < 0) {
    throw new Error(`${declaration.symbol} is not declared in ${VITEST_STRINGIFY_DECLARATION}`);
  }
  return `${VITEST_STRINGIFY_DECLARATION}:${String(index + 1)}:${declaration.symbol}`;
}

export function deriveVitestStringifyFlow(root: string): string[] {
  return VITEST_STRINGIFY_FLOW_STEPS.map((step) => {
    const lines = readRepo(root, step.file).split("\n");
    const index = lines.findLastIndex((line) => step.declaration.test(line.trim()));
    if (index < 0) {
      throw new Error(`${step.symbol} is not declared in ${step.file}`);
    }
    return `${step.file}:${String(index + 1)}:${step.symbol}`;
  });
}

export function vitestStringifyFlowCallEdges(root: string): Array<{ from: string; to: string; calls: boolean }> {
  const edges: Array<{ from: string; to: string; calls: boolean }> = [];
  for (let index = 0; index < VITEST_STRINGIFY_FLOW_STEPS.length - 1; index += 1) {
    const from = VITEST_STRINGIFY_FLOW_STEPS[index];
    const to = VITEST_STRINGIFY_FLOW_STEPS[index + 1];
    if (from === undefined || to === undefined) {
      continue;
    }
    const source = readRepo(root, from.file);
    const calls = new RegExp(`\\b${escapes(to.symbol)}\\s*\\(`).test(source);
    edges.push({ from: `${from.file}:${from.symbol}`, to: `${to.file}:${to.symbol}`, calls });
  }
  return edges;
}

export function deriveVitestDisplayTestConsumers(root: string): string[] {
  const workspace = vitestWorkspace(root);
  const declaration = VITEST_STRINGIFY_DECLARATION;
  const tests: string[] = [];
  const files = repoFiles(root, "test/unit/test", [".ts", ".tsx"]).filter((file) =>
    /\.(?:test|spec)\.tsx?$/.test(file),
  );
  for (const file of files) {
    const source = readRepo(root, file);
    for (const binding of vitestNamedImports(source)) {
      if (binding.typeOnly) {
        continue;
      }
      const target = resolveVitestImport(root, workspace, file, binding.module);
      if (target === undefined) {
        continue;
      }
      const origin = resolveVitestExportOrigin(root, workspace, target, binding.imported);
      if (origin === declaration && vitestCallsBinding(source, binding.local)) {
        tests.push(file);
        break;
      }
    }
  }
  return [...new Set(tests)].sort();
}

export function deriveVitestStringifyRelations(root: string): {
  definition: string;
  callers: string[];
  flow: string[];
  tests: string[];
} {
  return {
    definition: deriveVitestStringifyDefinition(root),
    callers: deriveVitestStringifyCallers(root),
    flow: deriveVitestStringifyFlow(root),
    tests: deriveVitestDisplayTestConsumers(root),
  };
}

/* -------------------------------------------------------------------------- */
/* Composite relation gold: Nest ExecutionContextHost + import partition      */
/* -------------------------------------------------------------------------- */

const NEST_EXECUTION_CONTEXT_DECLARATION = "packages/core/helpers/execution-context-host.ts";

export function deriveNestExecutionContextRelations(root: string): {
  definition: string;
  callers: string[];
  impact: { via_reexport: string[]; direct: string[] };
  test_consumers: string[];
} {
  const lines = readRepo(root, NEST_EXECUTION_CONTEXT_DECLARATION).split("\n");
  const declarationLine = lines.findIndex((line) => /^export class ExecutionContextHost\b/.test(line.trim()));
  if (declarationLine < 0) {
    throw new Error("ExecutionContextHost is not declared");
  }
  const viaReexport = new Set<string>();
  const direct = new Set<string>();
  for (const file of nestNonTestFiles(root)) {
    for (const binding of namedImportBindings(readRepo(root, file))) {
      if (binding.imported !== "ExecutionContextHost") {
        continue;
      }
      const target = resolveImport(root, file, binding.module);
      if (target === undefined || !exportsSymbol(root, target, "ExecutionContextHost")) {
        continue;
      }
      if (target === NEST_EXECUTION_CONTEXT_DECLARATION) {
        direct.add(file);
      } else {
        viaReexport.add(file);
      }
    }
  }
  const testConsumers = repoFiles(root, "packages", [".ts", ".tsx"])
    .filter((file) => file.endsWith(".spec.ts"))
    .filter((file) =>
      namedImportBindings(readRepo(root, file)).some((binding) => binding.imported === "ExecutionContextHost"),
    )
    .sort();
  return {
    definition: `${NEST_EXECUTION_CONTEXT_DECLARATION}:${String(declarationLine + 1)}:ExecutionContextHost`,
    callers: deriveNestExecutionContextHostCallers(root),
    impact: {
      via_reexport: [...viaReexport].sort(),
      direct: [...direct].sort(),
    },
    test_consumers: testConsumers,
  };
}
