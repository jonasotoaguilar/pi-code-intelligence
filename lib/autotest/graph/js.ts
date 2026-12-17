import { posix } from "node:path";

import { stripSlashComments, uniqueSorted, type WorkspaceView } from "./context.ts";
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

function collectPackageEntries(value: unknown, result: string[]): void {
  if (typeof value === "string") {
    if (value.trim().length > 0) result.push(value.trim());
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectPackageEntries(entry, result);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const record = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(record, ".")) {
    collectPackageEntries(record["."], result);
    return;
  }
  for (const key of ["import", "require", "default", "node", "module"]) {
    if (Object.prototype.hasOwnProperty.call(record, key)) collectPackageEntries(record[key], result);
  }
}

function readPackageEntries(
  view: WorkspaceView,
  baseDir: string,
): { readonly entries?: readonly string[]; readonly unreadable?: boolean } {
  const packagePath = baseDir.length === 0 ? "package.json" : `${baseDir}/package.json`;
  if (!view.hasFile(packagePath)) return {};
  const loaded = view.readText(packagePath);
  if (loaded.text === undefined) return { unreadable: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(loaded.text) as unknown;
  } catch {
    return { unreadable: true };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { unreadable: true };
  const pkg = parsed as Record<string, unknown>;
  const entries: string[] = [];
  collectPackageEntries(pkg["exports"], entries);
  collectPackageEntries(pkg["main"], entries);
  collectPackageEntries(pkg["module"], entries);
  return { entries: uniqueSorted(entries) };
}

function resolveRelativeJs(view: WorkspaceView, file: string, specifier: string): string[] {
  const baseDir = posix.dirname(file);
  const joined = posix.normalize(posix.join(baseDir === "." ? "" : baseDir, specifier));
  if (joined.startsWith("../") || joined === ".." || joined.startsWith("/")) return [];
  const isRoot = joined === "." || joined === "";
  if (!isRoot) {
    const direct = resolveJsFile(view, joined);
    if (direct !== undefined) return [direct];
  }
  const directory = isRoot ? "" : joined;
  const packageEntries = readPackageEntries(view, directory);
  if (packageEntries.unreadable === true) return [];
  const entries: string[] = [];
  for (const entry of packageEntries.entries ?? []) {
    const resolved = resolveJsFile(view, workspaceJoin(directory, entry));
    if (resolved !== undefined && !entries.includes(resolved)) entries.push(resolved);
  }
  if (entries.length > 0) return uniqueSorted(entries);
  const index = resolveJsFile(view, directory.length === 0 ? "index" : `${directory}/index`);
  return index === undefined ? [] : [index];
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

interface JsToken {
  readonly kind: "ident" | "string" | "punct" | "dynamic-template";
  readonly value: string;
}

interface JsSourceScan {
  readonly specifiers: string[];
  readonly gaps: GraphGap[];
}

function tokenizeJs(source: string): JsToken[] {
  const tokens: JsToken[] = [];
  let index = 0;
  const isIdentStart = (character: string | undefined): boolean =>
    character !== undefined && /[A-Za-z_$]/.test(character);
  const isIdentPart = (character: string | undefined): boolean =>
    character !== undefined && /[A-Za-z0-9_$]/.test(character);

  function skipString(quote: "'" | '"'): string {
    let value = "";
    index += 1;
    while (index < source.length) {
      const character = source[index] as string;
      if (character === "\\") {
        const next = source[index + 1];
        if (next !== undefined) value += next;
        index += 2;
        continue;
      }
      if (character === quote) {
        index += 1;
        break;
      }
      value += character;
      index += 1;
    }
    return value;
  }

  function skipTemplate(): void {
    let value = "";
    let dynamic = false;
    index += 1;
    while (index < source.length) {
      const character = source[index] as string;
      if (character === "\\") {
        const next = source[index + 1];
        if (next !== undefined) value += next;
        index += 2;
        continue;
      }
      if (character === "`") {
        index += 1;
        if (!dynamic) tokens.push({ kind: "string", value });
        return;
      }
      if (character === "$" && source[index + 1] === "{") {
        dynamic = true;
        tokens.push({ kind: "dynamic-template", value: "" });
        index += 2;
        scanCode(true);
        continue;
      }
      value += character;
      index += 1;
    }
  }

  function scanCode(stopAtBrace: boolean): void {
    let braceDepth = 0;
    while (index < source.length) {
      const character = source[index] as string;
      const next = source[index + 1];
      if (/\s/.test(character)) {
        index += 1;
        continue;
      }
      if (character === "/" && next === "/") {
        index += 2;
        while (index < source.length && source[index] !== "\n") index += 1;
        continue;
      }
      if (character === "/" && next === "*") {
        index += 2;
        while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index += 1;
        if (index < source.length) index += 2;
        continue;
      }
      if (character === "'" || character === '"') {
        tokens.push({ kind: "string", value: skipString(character) });
        continue;
      }
      if (character === "`") {
        skipTemplate();
        continue;
      }
      if (character === "{") {
        braceDepth += 1;
        tokens.push({ kind: "punct", value: "{" });
        index += 1;
        continue;
      }
      if (character === "}") {
        if (stopAtBrace && braceDepth === 0) {
          index += 1;
          return;
        }
        if (braceDepth > 0) braceDepth -= 1;
        tokens.push({ kind: "punct", value: "}" });
        index += 1;
        continue;
      }
      if (isIdentStart(character)) {
        const start = index;
        index += 1;
        while (isIdentPart(source[index])) index += 1;
        tokens.push({ kind: "ident", value: source.slice(start, index) });
        continue;
      }
      tokens.push({ kind: "punct", value: character });
      index += 1;
    }
  }

  scanCode(false);
  return tokens;
}

function isTypeScriptFile(file: string): boolean {
  return /\.(?:ts|tsx|mts|cts)$/i.test(file);
}

function isTypeAliasRhs(tokens: readonly JsToken[], index: number): boolean {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const token = tokens[cursor] as JsToken;
    if (token.kind === "punct" && (token.value === ";" || token.value === "{" || token.value === "}")) break;
    if (token.kind !== "ident" || token.value !== "type") continue;
    const prev = tokens[cursor - 1];
    if (prev !== undefined && prev.kind === "punct" && prev.value === ".") continue;
    const boundary =
      prev === undefined ||
      (prev.kind === "punct" && (prev.value === ";" || prev.value === "{" || prev.value === "}" || prev.value === "(")) ||
      (prev.kind === "ident" && (prev.value === "export" || prev.value === "declare" || prev.value === "default"));
    const name = tokens[cursor + 1];
    const after = tokens[cursor + 2];
    if (
      boundary &&
      name?.kind === "ident" &&
      after !== undefined &&
      after.kind === "punct" &&
      (after.value === "=" || after.value === "<")
    ) {
      return true;
    }
  }
  return false;
}

function angleBracketTypePosition(tokens: readonly JsToken[], openAngleIndex: number): boolean {
  const name = tokens[openAngleIndex - 1];
  if (name === undefined) return false;
  if (name.kind !== "ident" && !(name.kind === "punct" && name.value === ">")) return false;
  const before = tokens[openAngleIndex - 2];
  if (before === undefined) return false;
  if (
    before.kind === "ident" &&
    (before.value === "extends" ||
      before.value === "implements" ||
      before.value === "as" ||
      before.value === "satisfies" ||
      before.value === "typeof" ||
      before.value === "keyof" ||
      before.value === "type")
  ) {
    return true;
  }
  if (before.kind === "punct" && [":", "<", "|", "&", "("].includes(before.value)) return true;
  if (before.kind === "punct" && before.value === "=") return isTypeAliasRhs(tokens, openAngleIndex);
  return false;
}

function insideTypeAngle(tokens: readonly JsToken[], index: number): boolean {
  let depth = 0;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const token = tokens[cursor] as JsToken;
    if (token.kind !== "punct") continue;
    if (token.value === ">") {
      depth += 1;
      continue;
    }
    if (token.value === "<") {
      if (depth > 0) {
        depth -= 1;
        continue;
      }
      return angleBracketTypePosition(tokens, cursor);
    }
    if (token.value === ";" || token.value === "{" || token.value === "}") return false;
  }
  return false;
}

function hasTypeImportSuffix(tokens: readonly JsToken[], importIndex: number): boolean {
  const close = tokens[importIndex + 3];
  if (close?.kind !== "punct" || close.value !== ")") return false;
  const dot = tokens[importIndex + 4];
  const name = tokens[importIndex + 5];
  if (dot?.kind !== "punct" || dot.value !== "." || name?.kind !== "ident") return false;
  // Runtime dynamic imports are commonly followed by .then/.catch/.finally/.default.
  return name.value !== "then" && name.value !== "catch" && name.value !== "finally" && name.value !== "default";
}

function isTypePositionImport(tokens: readonly JsToken[], index: number, file: string): boolean {
  if (!isTypeScriptFile(file)) return false;
  const prev = tokens[index - 1];
  if (prev === undefined) return false;
  if (
    prev.kind === "ident" &&
    (prev.value === "typeof" ||
      prev.value === "keyof" ||
      prev.value === "infer" ||
      prev.value === "readonly" ||
      prev.value === "extends" ||
      prev.value === "implements" ||
      prev.value === "as" ||
      prev.value === "satisfies")
  ) {
    return true;
  }
  if (prev.kind !== "punct") return false;
  if (prev.value === ":" || prev.value === "|" || prev.value === "&") {
    return hasTypeImportSuffix(tokens, index);
  }
  if (prev.value === "=") return isTypeAliasRhs(tokens, index);
  if (prev.value === "<" || prev.value === ",") return insideTypeAngle(tokens, index);
  return false;
}

function scanJsModuleReferences(source: string, file: string): JsSourceScan {
  const tokens = tokenizeJs(source);
  const specifiers: string[] = [];
  const gaps: GraphGap[] = [];
  const isPropertyAccess = (index: number): boolean => {
    const prev = tokens[index - 1];
    return prev !== undefined && prev.kind === "punct" && prev.value === ".";
  };
  const recordCall = (keyword: "import" | "require", openParenIndex: number): void => {
    const argument = tokens[openParenIndex + 1];
    const after = tokens[openParenIndex + 2];
    if (argument?.kind === "string") {
      if (after !== undefined && after.kind === "punct" && after.value === ")") {
        specifiers.push(argument.value);
        return;
      }
      gaps.push({
        code: keyword === "import" ? "dynamic-import" : "dynamic-require",
        file,
        detail: `non-literal ${keyword}() expression`,
      });
      return;
    }
    gaps.push({
      code: keyword === "import" ? "dynamic-import" : "dynamic-require",
      file,
      detail: `computed ${keyword}() specifier`,
    });
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as JsToken;
    if (token.kind !== "ident") continue;
    if (token.value === "from") {
      if (isPropertyAccess(index)) continue;
      const next = tokens[index + 1];
      if (next?.kind === "string") specifiers.push(next.value);
      continue;
    }
    if (token.value === "import") {
      if (isPropertyAccess(index)) continue;
      const next = tokens[index + 1];
      if (next === undefined) continue;
      if (next.kind === "string") {
        specifiers.push(next.value);
        index += 1;
        continue;
      }
      if (next.kind === "punct" && next.value === ".") continue;
      if (next.kind === "punct" && next.value === "(" && !isTypePositionImport(tokens, index, file)) {
        recordCall("import", index + 1);
      }
      continue;
    }
    if (token.value === "require") {
      const next = tokens[index + 1];
      if (next?.kind === "punct" && next.value === ".") continue;
      if (next?.kind === "punct" && next.value === "(") recordCall("require", index + 1);
    }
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
  const scan = scanJsModuleReferences(loaded.text, file);
  const gaps: GraphGap[] = [...scan.gaps];
  const dependencies: string[] = [];
  const externalImports: string[] = [];
  const specifiers = new Set<string>(scan.specifiers);

  const aliases = loadTsAliases(view);
  const unresolved = new Set<string>();

  for (const specifier of [...specifiers].sort((left, right) => left.localeCompare(right))) {
    if (specifier.startsWith(".")) {
      const resolved = resolveRelativeJs(view, file, specifier);
      if (resolved.length === 0) {
        gaps.push({ code: "unresolved-import", file, detail: specifier });
      } else {
        dependencies.push(...resolved);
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
