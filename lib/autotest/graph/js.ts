import { posix } from "node:path";

import { resolveRelativeSpecifier, stripSlashComments, uniqueSorted, type WorkspaceView } from "./context.ts";
import type { FileDependencyResult, GraphGap } from "./types.ts";

const JS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"] as const;
const TS_REPLACEMENTS: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx", ".mts", ".cts"],
  ".jsx": [".tsx", ".ts"],
  ".mjs": [".mts", ".ts"],
  ".cjs": [".cts", ".ts"],
};

interface TsPathAlias {
  readonly pattern: string;
  readonly targets: readonly string[];
}

interface TsAliasConfig {
  readonly baseUrl: string;
  readonly paths: readonly TsPathAlias[];
  readonly parseError?: string;
}

const aliasCache = new WeakMap<WorkspaceView, TsAliasConfig>();

function stripJsonc(source: string): string {
  const withoutComments = stripSlashComments(source);
  return withoutComments.replace(/,(\s*[}\]])/g, "$1");
}

function loadTsAliases(view: WorkspaceView): TsAliasConfig {
  const cached = aliasCache.get(view);
  if (cached !== undefined) return cached;
  if (!view.hasFile("tsconfig.json")) {
    const empty: TsAliasConfig = { baseUrl: ".", paths: [] };
    aliasCache.set(view, empty);
    return empty;
  }
  const loaded = view.readText("tsconfig.json");
  if (loaded.text === undefined) {
    const failed: TsAliasConfig = { baseUrl: ".", paths: [], parseError: loaded.gap?.detail ?? "tsconfig unreadable" };
    aliasCache.set(view, failed);
    return failed;
  }
  try {
    const parsed = JSON.parse(stripJsonc(loaded.text)) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("tsconfig root is not an object");
    }
    const compilerOptions = (parsed as Record<string, unknown>)["compilerOptions"];
    const options =
      typeof compilerOptions === "object" && compilerOptions !== null && !Array.isArray(compilerOptions)
        ? (compilerOptions as Record<string, unknown>)
        : {};
    const rawBaseUrl = options["baseUrl"];
    const baseUrl = typeof rawBaseUrl === "string" && rawBaseUrl.trim().length > 0 ? rawBaseUrl.trim() : ".";
    const rawPaths = options["paths"];
    const paths: TsPathAlias[] = [];
    if (typeof rawPaths === "object" && rawPaths !== null && !Array.isArray(rawPaths)) {
      for (const [pattern, value] of Object.entries(rawPaths as Record<string, unknown>)) {
        if (!Array.isArray(value)) continue;
        const targets = value.filter((entry): entry is string => typeof entry === "string");
        if (targets.length > 0) paths.push({ pattern, targets });
      }
    }
    paths.sort((left, right) => left.pattern.localeCompare(right.pattern));
    const config: TsAliasConfig = { baseUrl, paths };
    aliasCache.set(view, config);
    return config;
  } catch (error) {
    const failed: TsAliasConfig = {
      baseUrl: ".",
      paths: [],
      parseError: error instanceof Error ? error.message : String(error),
    };
    aliasCache.set(view, failed);
    return failed;
  }
}

function resolveJsFile(view: WorkspaceView, base: string): string | undefined {
  if (base.length === 0 || base.startsWith("../") || base.startsWith("/")) return undefined;
  if (view.hasFile(base)) return base;
  for (const extension of JS_EXTENSIONS) {
    const candidate = `${base}${extension}`;
    if (view.hasFile(candidate)) return candidate;
  }
  for (const extension of JS_EXTENSIONS) {
    const candidate = posix.join(base, `index${extension}`);
    if (view.hasFile(candidate)) return candidate;
  }
  const extension = posix.extname(base);
  const replacements = TS_REPLACEMENTS[extension];
  if (replacements !== undefined) {
    const stem = base.slice(0, -extension.length);
    for (const replacement of replacements) {
      const candidate = `${stem}${replacement}`;
      if (view.hasFile(candidate)) return candidate;
    }
  }
  return undefined;
}

function workspaceJoin(base: string, target: string): string {
  const normalizedTarget = target.replace(/^\.\//, "");
  return posix.normalize(posix.join(base === "." ? "" : base, normalizedTarget));
}

function resolveAlias(view: WorkspaceView, specifier: string, aliases: TsAliasConfig): { resolved?: string; matched: boolean } {
  for (const alias of aliases.paths) {
    const star = alias.pattern.indexOf("*");
    let capture: string | undefined;
    if (star === -1) {
      if (specifier === alias.pattern) capture = "";
    } else {
      const prefix = alias.pattern.slice(0, star);
      const suffix = alias.pattern.slice(star + 1);
      if (
        specifier.startsWith(prefix) &&
        specifier.endsWith(suffix) &&
        specifier.length >= prefix.length + suffix.length
      ) {
        capture = specifier.slice(prefix.length, specifier.length - suffix.length);
      }
    }
    if (capture === undefined) continue;
    for (const target of alias.targets) {
      const replaced = target.includes("*") ? target.replaceAll("*", capture) : target;
      const base = workspaceJoin(aliases.baseUrl, replaced.replace(/^\/+/, ""));
      const resolved = resolveJsFile(view, base);
      if (resolved !== undefined) return { resolved, matched: true };
    }
    return { matched: true };
  }
  return { matched: false };
}

interface JsCallScan {
  readonly specifiers: string[];
  readonly gaps: GraphGap[];
}

function scanJsCalls(source: string, file: string): JsCallScan {
  const specifiers: string[] = [];
  const gaps: GraphGap[] = [];
  const isIdentifierChar = (character: string | undefined): boolean =>
    character !== undefined && /[A-Za-z0-9_$]/.test(character);

  let index = 0;
  let state: "normal" | "single" | "double" | "backtick" = "normal";
  const readStaticLiteral = (start: number): { end: number; value: string; dynamic?: boolean } | undefined => {
    const quote = source[start];
    if (quote !== '"' && quote !== "'" && quote !== "`") return undefined;
    let cursor = start + 1;
    let value = "";
    while (cursor < source.length) {
      const character = source[cursor] as string;
      if (character === "\\") {
        const next = source[cursor + 1];
        if (next !== undefined) value += next;
        cursor += 2;
        continue;
      }
      if (quote === "`" && character === "$" && source[cursor + 1] === "{") {
        return { end: cursor, value, dynamic: true };
      }
      if (character === quote) return { end: cursor + 1, value };
      value += character;
      cursor += 1;
    }
    return { end: cursor, value, dynamic: true };
  };

  const skipWhitespace = (start: number): number => {
    let cursor = start;
    while (cursor < source.length && /\s/.test(source[cursor] as string)) cursor += 1;
    return cursor;
  };

  while (index < source.length) {
    const character = source[index] as string;
    if (state === "normal") {
      if (character === '"') state = "double";
      else if (character === "'") state = "single";
      else if (character === "`") state = "backtick";
      if (character === '"' || character === "'" || character === "`") {
        const literal = readStaticLiteral(index);
        if (literal !== undefined) {
          index = literal.end;
          state = "normal";
          continue;
        }
      }
    } else {
      if (character === "\\") {
        index += 2;
        continue;
      }
      if (
        (state === "double" && character === '"') ||
        (state === "single" && character === "'") ||
        (state === "backtick" && character === "`")
      ) {
        state = "normal";
      }
      index += 1;
      continue;
    }

    const keyword =
      source.startsWith("import", index) && !isIdentifierChar(source[index - 1]) && !isIdentifierChar(source[index + 6])
        ? { name: "import", length: 6 }
        : source.startsWith("require", index) && !isIdentifierChar(source[index - 1]) && !isIdentifierChar(source[index + 7])
          ? { name: "require", length: 7 }
          : undefined;
    if (keyword === undefined) {
      index += 1;
      continue;
    }
    let cursor = skipWhitespace(index + keyword.length);
    if (source[cursor] !== "(" && source[cursor] !== ".") {
      index += keyword.length;
      continue;
    }
    if (source[cursor] === ".") {
      // import.meta / require.resolve are not module-loading calls here.
      index = cursor + 1;
      continue;
    }
    cursor = skipWhitespace(cursor + 1);
    const literal = readStaticLiteral(cursor);
    if (literal === undefined || literal.dynamic === true) {
      gaps.push({
        code: keyword.name === "import" ? "dynamic-import" : "dynamic-require",
        file,
        detail: `computed ${keyword.name}() specifier`,
      });
      index = cursor + 1;
      continue;
    }
    const afterLiteral = skipWhitespace(literal.end);
    if (source[afterLiteral] === ")") {
      specifiers.push(literal.value);
      index = afterLiteral + 1;
      continue;
    }
    gaps.push({
      code: keyword.name === "import" ? "dynamic-import" : "dynamic-require",
      file,
      detail: `non-literal ${keyword.name}() expression`,
    });
    index = afterLiteral;
  }
  return { specifiers, gaps };
}

export function extractJsFromView(view: WorkspaceView, file: string): FileDependencyResult {
  const loaded = view.readText(file);
  if (loaded.text === undefined) {
    return {
      file,
      language: "js",
      supported: true,
      dependencies: [],
      gaps: loaded.gap === undefined ? [] : [loaded.gap],
    };
  }
  const stripped = stripSlashComments(loaded.text);
  const gaps: GraphGap[] = [];
  const dependencies: string[] = [];
  const externalImports: string[] = [];
  const specifiers = new Set<string>();

  const fromPattern = /\bfrom\s*(?:"([^"\n]+)"|'([^'\n]+)')/g;
  for (const match of stripped.matchAll(fromPattern)) {
    const value = match[1] ?? match[2];
    if (value !== undefined) specifiers.add(value);
  }
  const sideEffectPattern = /\bimport\s+(?:"([^"\n]+)"|'([^'\n]+)')/g;
  for (const match of stripped.matchAll(sideEffectPattern)) {
    const value = match[1] ?? match[2];
    if (value !== undefined) specifiers.add(value);
  }
  const callScan = scanJsCalls(stripped, file);
  for (const specifier of callScan.specifiers) specifiers.add(specifier);
  gaps.push(...callScan.gaps);

  const aliases = loadTsAliases(view);
  const unresolved = new Set<string>();

  for (const specifier of [...specifiers].sort((left, right) => left.localeCompare(right))) {
    if (specifier.startsWith(".")) {
      const base = resolveRelativeSpecifier(file, specifier);
      const resolved = base === undefined ? undefined : resolveJsFile(view, base);
      if (resolved === undefined) {
        gaps.push({ code: "unresolved-import", file, detail: specifier });
      } else {
        dependencies.push(resolved);
      }
      continue;
    }
    if (specifier.startsWith("/")) {
      gaps.push({ code: "unresolved-import", file, detail: specifier });
      continue;
    }
    if (aliases.parseError !== undefined) {
      gaps.push({
        code: "tsconfig-unparseable",
        file: "tsconfig.json",
        detail: `cannot resolve "${specifier}": ${aliases.parseError}`,
      });
      externalImports.push(specifier);
      continue;
    }
    const alias = resolveAlias(view, specifier, aliases);
    if (alias.matched) {
      if (alias.resolved === undefined && !unresolved.has(specifier)) {
        unresolved.add(specifier);
        gaps.push({ code: "unresolved-path-alias", file, detail: specifier });
      } else if (alias.resolved !== undefined) {
        dependencies.push(alias.resolved);
      }
      continue;
    }
    const baseUrlCandidate = resolveJsFile(view, workspaceJoin(aliases.baseUrl, specifier));
    if (baseUrlCandidate !== undefined) {
      dependencies.push(baseUrlCandidate);
      continue;
    }
    externalImports.push(specifier);
  }

  return {
    file,
    language: "js",
    supported: true,
    dependencies: uniqueSorted(dependencies),
    gaps,
    externalImports: uniqueSorted(externalImports),
  };
}
