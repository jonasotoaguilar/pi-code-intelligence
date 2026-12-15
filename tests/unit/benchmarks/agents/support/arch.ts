import { existsSync, readdirSync, readFileSync } from "node:fs";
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

function resolveRelative(root: string, fromFile: string, specifier: string): string | undefined {
  const base = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  const candidates = base.endsWith(".js")
    ? [base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx")]
    : [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`];
  return candidates.find((candidate) => posixExists(root, candidate));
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
