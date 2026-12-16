import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { posix } from "node:path";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { walkWorkspaceFiles } from "../../lib/autotest/adapters/fs.ts";
import { extractFileFromView, languageForFile, WorkspaceView } from "../../lib/autotest/graph/index.ts";
import { sampleEvenly, summarizeSamples } from "./probe-helpers.ts";

const JS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"] as const;
const TS_REPLACEMENTS: Record<string, readonly string[]> = {
  ".js": [".ts", ".tsx", ".mts", ".cts"],
  ".jsx": [".tsx", ".ts"],
  ".mjs": [".mts", ".ts"],
  ".cjs": [".cts", ".ts"],
};

export interface ParserPackageDirs {
  readonly babelProject: string;
  readonly treeSitterProject: string;
  readonly typescriptProject: string;
  readonly goProbeScript?: string;
}

interface BabelParser {
  parse(source: string, options: Record<string, unknown>): unknown;
}

interface TreeSitterLanguage {
  load(path: string): Promise<unknown>;
}

interface TreeSitterParserInstance {
  setLanguage(language: unknown): void;
  parse(source: string): {
    rootNode: TreeSitterNode;
  };
}

interface TreeSitterNode {
  type: string;
  text: string;
  namedChildren: readonly TreeSitterNode[];
  childForFieldName(name: string): TreeSitterNode | null;
  hasError: boolean | (() => boolean);
}

export interface ParserLibs {
  readonly babel: BabelParser;
  readonly treeSitter: {
    readonly Parser: {
      init(): Promise<void>;
      new (): TreeSitterParserInstance;
    };
    readonly Language: TreeSitterLanguage;
    readonly languages: ReadonlyMap<string, unknown>;
  };
  readonly typescript: Record<string, unknown>;
  readonly treeSitterProject: string;
}

function requireFrom(projectDir: string, specifier: string): unknown {
  const req = createRequire(join(projectDir, "package.json"));
  return req(specifier);
}

function requireResolveFrom(projectDir: string, specifier: string): string {
  const req = createRequire(join(projectDir, "package.json"));
  return req.resolve(specifier);
}

export async function loadParserLibs(dirs: ParserPackageDirs): Promise<ParserLibs> {
  const babel = requireFrom(dirs.babelProject, "@babel/parser") as BabelParser;
  const ts = requireFrom(dirs.typescriptProject, "typescript") as Record<string, unknown>;
  const treeModule = requireFrom(dirs.treeSitterProject, "web-tree-sitter") as {
    Parser: ParserLibs["treeSitter"]["Parser"];
    Language: TreeSitterLanguage;
  };
  await treeModule.Parser.init();
  const wasmDir = posix.join(dirs.treeSitterProject, "node_modules", "tree-sitter-wasms", "out");
  const languages = new Map<string, unknown>();
  for (const [key, file] of [
    ["typescript", "tree-sitter-typescript.wasm"],
    ["tsx", "tree-sitter-tsx.wasm"],
    ["javascript", "tree-sitter-javascript.wasm"],
    ["rust", "tree-sitter-rust.wasm"],
  ] as const) {
    const wasmPath = join(wasmDir, file);
    if (existsSync(wasmPath)) {
      languages.set(key, await treeModule.Language.load(wasmPath));
    }
  }
  return { babel, treeSitter: { ...treeModule, languages }, typescript: ts, treeSitterProject: dirs.treeSitterProject };
}

function stripJsonComments(source: string): string {
  let output = "";
  let index = 0;
  let state: "normal" | "string" | "line" | "block" = "normal";
  while (index < source.length) {
    const char = source[index] as string;
    const next = source[index + 1];
    if (state === "normal") {
      if (char === '"') state = "string";
      if (char === "/" && next === "/") {
        state = "line";
        index += 2;
        continue;
      }
      if (char === "/" && next === "*") {
        state = "block";
        index += 2;
        continue;
      }
      output += char;
      index += 1;
      continue;
    }
    if (state === "string") {
      output += char;
      if (char === "\\" && next !== undefined) {
        output += next;
        index += 2;
        continue;
      }
      if (char === '"') state = "normal";
      index += 1;
      continue;
    }
    if (state === "line") {
      if (char === "\n") {
        state = "normal";
        output += char;
      }
      index += 1;
      continue;
    }
    if (char === "*" && next === "/") {
      state = "normal";
      index += 2;
      continue;
    }
    index += 1;
  }
  return output.replace(/,(\s*[}\]])/g, "$1");
}

interface AliasConfig {
  readonly baseUrl: string;
  readonly paths: ReadonlyArray<{ pattern: string; targets: readonly string[] }>;
}

function loadAliases(root: string): AliasConfig {
  const tsconfig = join(root, "tsconfig.json");
  if (!existsSync(tsconfig)) return { baseUrl: ".", paths: [] };
  try {
    const parsed = JSON.parse(stripJsonComments(readFileSync(tsconfig, "utf8"))) as Record<string, unknown>;
    const options = (parsed["compilerOptions"] ?? {}) as Record<string, unknown>;
    const baseUrl = typeof options["baseUrl"] === "string" && options["baseUrl"].trim() !== "" ? options["baseUrl"].trim() : ".";
    const rawPaths = options["paths"];
    const paths: Array<{ pattern: string; targets: readonly string[] }> = [];
    if (typeof rawPaths === "object" && rawPaths !== null && !Array.isArray(rawPaths)) {
      for (const [pattern, value] of Object.entries(rawPaths as Record<string, unknown>)) {
        if (Array.isArray(value)) {
          const targets = value.filter((entry): entry is string => typeof entry === "string");
          if (targets.length > 0) paths.push({ pattern, targets });
        }
      }
    }
    return { baseUrl, paths };
  } catch {
    return { baseUrl: ".", paths: [] };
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

function resolveJsSpecifier(
  view: WorkspaceView,
  file: string,
  specifier: string,
  aliases: AliasConfig,
): string | undefined {
  if (specifier.startsWith(".")) {
    const dir = posix.dirname(file);
    const base = posix.normalize(posix.join(dir === "." ? "" : dir, specifier));
    if (base === "." || base === ".." || base.startsWith("../") || base.startsWith("/")) return undefined;
    return resolveJsFile(view, base);
  }
  if (specifier.startsWith("/")) return undefined;
  for (const alias of aliases.paths) {
    const star = alias.pattern.indexOf("*");
    let capture: string | undefined;
    if (star === -1) {
      if (specifier === alias.pattern) capture = "";
    } else {
      const prefix = alias.pattern.slice(0, star);
      const suffix = alias.pattern.slice(star + 1);
      if (specifier.startsWith(prefix) && specifier.endsWith(suffix) && specifier.length >= prefix.length + suffix.length) {
        capture = specifier.slice(prefix.length, specifier.length - suffix.length);
      }
    }
    if (capture === undefined) continue;
    for (const target of alias.targets) {
      const replaced = target.includes("*") ? target.replaceAll("*", capture) : target;
      const base = posix.normalize(posix.join(aliases.baseUrl === "." ? "" : aliases.baseUrl, replaced.replace(/^\/+/, "")));
      const resolved = resolveJsFile(view, base);
      if (resolved !== undefined) return resolved;
    }
    return undefined;
  }
  const baseUrlCandidate = resolveJsFile(
    view,
    posix.normalize(posix.join(aliases.baseUrl === "." ? "" : aliases.baseUrl, specifier)),
  );
  return baseUrlCandidate;
}

function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' || first === "'" || first === "`") && last === first) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function babelPlugins(file: string): string[] {
  const lower = file.toLowerCase();
  const isTs = /\.(?:ts|tsx|mts|cts)$/.test(lower);
  const isJsx = /\.(?:tsx|jsx)$/.test(lower) || lower.endsWith(".js");
  return [
    "decorators-legacy",
    "classProperties",
    "importAttributes",
    "explicitResourceManagement",
    ...(isTs ? ["typescript"] : []),
    ...(isJsx ? ["jsx"] : []),
  ];
}

interface RawSpecifiers {
  readonly specifiers: Set<string>;
  readonly dynamicGaps: Set<string>;
}

function collectBabelSpecifiers(ast: unknown, output: RawSpecifiers): void {
  if (Array.isArray(ast)) {
    for (const entry of ast) collectBabelSpecifiers(entry, output);
    return;
  }
  if (typeof ast !== "object" || ast === null) return;
  const node = ast as Record<string, unknown>;
  const type = node["type"];
  const addLiteral = (value: unknown): void => {
    if (typeof value === "string" && value.length > 0) output.specifiers.add(value);
  };
  const handleCallArgument = (argument: unknown, kind: string): void => {
    if (typeof argument !== "object" || argument === null) {
      output.dynamicGaps.add(kind);
      return;
    }
    const arg = argument as Record<string, unknown>;
    if (arg["type"] === "StringLiteral" && typeof arg["value"] === "string") {
      addLiteral(arg["value"]);
    } else if (arg["type"] === "TemplateLiteral") {
      const expressions = arg["expressions"];
      const quasis = arg["quasis"];
      if (Array.isArray(expressions) && expressions.length === 0 && Array.isArray(quasis) && quasis.length === 1) {
        const quasi = quasis[0] as { value?: { cooked?: unknown; raw?: unknown } };
        addLiteral(quasi.value?.cooked ?? quasi.value?.raw);
      } else {
        output.dynamicGaps.add(kind);
      }
    } else {
      output.dynamicGaps.add(kind);
    }
  };
  if (type === "ImportDeclaration" || type === "ExportNamedDeclaration" || type === "ExportAllDeclaration") {
    const source = node["source"];
    if (source !== null && typeof source === "object") {
      const value = (source as Record<string, unknown>)["value"];
      addLiteral(value);
    }
  } else if (type === "TSImportEqualsDeclaration") {
    const reference = node["moduleReference"] as Record<string, unknown> | undefined;
    if (reference?.["type"] === "TSExternalModuleReference") {
      const expression = reference["expression"] as Record<string, unknown> | undefined;
      addLiteral(expression?.["value"]);
    }
  } else if (type === "ImportExpression") {
    handleCallArgument(node["source"], "dynamic-import");
  } else if (type === "CallExpression") {
    const callee = node["callee"] as Record<string, unknown> | undefined;
    const args = node["arguments"];
    let kind: string | undefined;
    if (callee?.["type"] === "Import") kind = "dynamic-import";
    else if (callee?.["type"] === "Identifier" && callee["name"] === "require") kind = "dynamic-require";
    if (kind !== undefined && Array.isArray(args) && args.length >= 1) {
      handleCallArgument(args[0], kind);
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === "loc" || key === "start" || key === "end" || key === "leadingComments" || key === "trailingComments") continue;
    if (typeof value === "object" && value !== null) collectBabelSpecifiers(value, output);
  }
}

function collectTreeSitterSpecifiers(root: TreeSitterNode, output: RawSpecifiers): void {
  const visit = (node: TreeSitterNode): void => {
    if (node.type === "import_statement" || node.type === "export_statement") {
      const source = node.childForFieldName("source");
      if (source !== null) {
        if (source.type === "string") output.specifiers.add(unquote(source.text));
        else if (source.type === "template_string" && !source.text.includes("${")) {
          output.specifiers.add(unquote(source.text));
        }
      }
    } else if (node.type === "call_expression") {
      const fn = node.childForFieldName("function")?.text?.trim();
      if (fn === "import" || fn === "require") {
        const args = node.childForFieldName("arguments");
        const first = args?.namedChildren[0];
        const kind = fn === "import" ? "dynamic-import" : "dynamic-require";
        if (first === undefined) {
          output.dynamicGaps.add(kind);
        } else if (first.type === "string") {
          output.specifiers.add(unquote(first.text));
        } else if (first.type === "template_string" && !first.text.includes("${")) {
          output.specifiers.add(unquote(first.text));
        } else {
          output.dynamicGaps.add(kind);
        }
      }
    }
    for (const child of node.namedChildren) visit(child);
  };
  visit(root);
}

function collectTypeScriptSpecifiers(
  ts: Record<string, unknown>,
  sourceFile: Record<string, unknown>,
  output: RawSpecifiers,
): void {
  const syntaxKind = ts["SyntaxKind"] as Record<string, number>;
  const isStringLiteral = ts["isStringLiteral"] as (node: unknown) => boolean;
  const isNoSubstitutionTemplateLiteral = ts["isNoSubstitutionTemplateLiteral"] as (node: unknown) => boolean;
  const forEachChild = ts["forEachChild"] as (
    node: unknown,
    callback: (child: unknown) => void,
  ) => void;
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const record = node as Record<string, unknown>;
    const kind = record["kind"] as number;
    const addText = (expression: unknown): void => {
      if (typeof expression !== "object" || expression === null) return;
      const expressionRecord = expression as Record<string, unknown>;
      if (isStringLiteral(expression) || isNoSubstitutionTemplateLiteral(expression)) {
        const text = expressionRecord["text"];
        if (typeof text === "string" && text.length > 0) output.specifiers.add(text);
      }
    };
    if (kind === syntaxKind["ImportDeclaration"] || kind === syntaxKind["ExportDeclaration"]) {
      addText(record["moduleSpecifier"]);
    } else if (kind === syntaxKind["ImportEqualsDeclaration"]) {
      const moduleReference = record["moduleReference"] as Record<string, unknown> | undefined;
      if (moduleReference?.["expression"] !== undefined) addText(moduleReference["expression"]);
    } else if (kind === syntaxKind["CallExpression"]) {
      const expression = record["expression"] as Record<string, unknown> | undefined;
      const expressionKind = expression?.["kind"] as number | undefined;
      const expressionText = expression?.["text"] as string | undefined;
      let gapKind: string | undefined;
      if (expressionKind === syntaxKind["ImportKeyword"]) gapKind = "dynamic-import";
      else if (expressionKind === syntaxKind["Identifier"] && expressionText === "require") {
        gapKind = "dynamic-require";
      }
      if (gapKind !== undefined) {
        const args = record["arguments"] as unknown[] | undefined;
        const first = args?.[0];
        if (first === undefined) {
          output.dynamicGaps.add(gapKind);
        } else {
          const before = output.specifiers.size;
          addText(first);
          if (output.specifiers.size === before) {
            const firstRecord = first as Record<string, unknown>;
            if (
              firstRecord["kind"] === syntaxKind["NoSubstitutionTemplateLiteral"] ||
              firstRecord["kind"] === syntaxKind["StringLiteral"]
            ) {
              // Handled by addText; empty literal adds nothing and is not a dynamic gap.
            } else {
              output.dynamicGaps.add(gapKind);
            }
          }
        }
      }
    }
    forEachChild(node, visit);
  };
  visit(sourceFile);
}

function resolveJsSpecifiers(
  view: WorkspaceView,
  file: string,
  specifiers: Iterable<string>,
  aliases: AliasConfig,
): string[] {
  const resolved = new Set<string>();
  for (const specifier of specifiers) {
    const target = resolveJsSpecifier(view, file, specifier, aliases);
    if (target !== undefined) resolved.add(target);
  }
  return [...resolved].sort();
}

function scriptKindForTs(ts: Record<string, unknown>, file: string): number {
  const scriptKind = ts["ScriptKind"] as Record<string, number>;
  const lower = file.toLowerCase();
  if (lower.endsWith(".tsx")) return scriptKind["TSX"] as number;
  if (lower.endsWith(".jsx")) return scriptKind["JSX"] as number;
  if (/\.(?:js|mjs|cjs)$/.test(lower)) return scriptKind["JS"] as number;
  return scriptKind["TS"] as number;
}

interface ParserFileResult {
  readonly file: string;
  readonly specifiers: readonly string[];
  readonly dynamicGaps: readonly string[];
  readonly resolved: readonly string[];
}

interface ParserAccuracy {
  readonly filesCompared: number;
  readonly mismatchFiles: number;
  readonly missingEdges: number;
  readonly extraEdges: number;
  readonly dynamicGapMismatchFiles: number;
  readonly examples: readonly Record<string, unknown>[];
}

interface ParserRun {
  readonly status: "measured" | "skipped";
  readonly skipReason?: string;
  readonly sampleFiles: number;
  readonly parseMs: ReturnType<typeof summarizeSamples>;
  readonly extractMs: ReturnType<typeof summarizeSamples>;
  readonly parseErrors: number;
  readonly errorExamples: readonly string[];
  readonly accuracy: ParserAccuracy;
}

function summarizeAccuracy(
  files: readonly string[],
  ownDependencies: ReadonlyMap<string, readonly string[]>,
  ownGaps: ReadonlyMap<string, readonly string[]>,
  parserResults: ReadonlyMap<string, ParserFileResult>,
  option: { readonly limit?: number; readonly dynamicCodes?: readonly string[] } = {},
): ParserAccuracy {
  const limit = option.limit ?? 6;
  const dynamicCodes = option.dynamicCodes ?? ["dynamic-import", "dynamic-require"];
  let mismatchFiles = 0;
  let missingEdges = 0;
  let extraEdges = 0;
  let dynamicGapMismatchFiles = 0;
  const examples: Record<string, unknown>[] = [];
  for (const file of files) {
    const own = new Set(ownDependencies.get(file) ?? []);
    const parsed = new Set(parserResults.get(file)?.resolved ?? []);
    const missing = [...own].filter((dep) => !parsed.has(dep)).sort();
    const extra = [...parsed].filter((dep) => !own.has(dep)).sort();
    if (missing.length > 0 || extra.length > 0) {
      mismatchFiles += 1;
      missingEdges += missing.length;
      extraEdges += extra.length;
      if (examples.length < limit) examples.push({ file, missing, extra });
    }
    const ownDynamic = (ownGaps.get(file) ?? []).some((code) => dynamicCodes.includes(code));
    const parserDynamic = (parserResults.get(file)?.dynamicGaps.length ?? 0) > 0;
    if (ownDynamic !== parserDynamic) {
      dynamicGapMismatchFiles += 1;
      if (examples.length < limit) {
        examples.push({ file, dynamicGapMismatch: { own: ownDynamic, parser: parserDynamic } });
      }
    }
  }
  return { filesCompared: files.length, mismatchFiles, missingEdges, extraEdges, dynamicGapMismatchFiles, examples };
}

export function runOwnExtractorProbe(root: string, maxFiles = 10_000): Record<string, unknown> {
  const walkStarted = performance.now();
  const walked = walkWorkspaceFiles(root, { maxFiles });
  const walkMs = performance.now() - walkStarted;
  const viewStarted = performance.now();
  const view = new WorkspaceView(root, { files: walked, maxFiles });
  const viewMs = performance.now() - viewStarted;
  const sourceFiles = view.files.filter((file) => languageForFile(file) !== "unknown");
  const languages = new Map<string, number>();
  const gapsByCode = new Map<string, number>();
  const gapExamples: Array<{ file: string; code: string; detail: string }> = [];
  let dependencies = 0;
  let externalImports = 0;
  let supportedFiles = 0;
  const extractStarted = performance.now();
  for (const file of sourceFiles) {
    const result = extractFileFromView(view, file);
    const language = languageForFile(file);
    languages.set(language, (languages.get(language) ?? 0) + 1);
    if (result.supported) supportedFiles += 1;
    dependencies += result.dependencies.length;
    externalImports += result.externalImports?.length ?? 0;
    for (const gap of result.gaps) {
      gapsByCode.set(gap.code, (gapsByCode.get(gap.code) ?? 0) + 1);
      if (gapExamples.length < 12) gapExamples.push({ file, code: gap.code, detail: gap.detail });
    }
  }
  const extractMs = performance.now() - extractStarted;
  return {
    status: "measured",
    filesWalked: walked.length,
    sourceFiles: sourceFiles.length,
    supportedFiles,
    languages: Object.fromEntries([...languages.entries()].sort()),
    walkMs,
    viewConstructionMs: viewMs,
    extractMs,
    totalMs: walkMs + viewMs + extractMs,
    filesPerSecond: extractMs > 0 ? (sourceFiles.length / extractMs) * 1000 : 0,
    dependencies,
    externalImports,
    gapsTotal: [...gapsByCode.values()].reduce((sum, value) => sum + value, 0),
    gapsByCode: Object.fromEntries([...gapsByCode.entries()].sort()),
    gapExamples,
  };
}

export function runParserPrototypes(input: {
  readonly root: string;
  readonly repoId: string;
  readonly libs: ParserLibs;
  readonly sampleLimit?: number;
  readonly goProbeScriptPath?: string;
}): Record<string, unknown> {
  const { root, repoId, libs } = input;
  const sampleLimit = input.sampleLimit ?? 120;
  const walked = walkWorkspaceFiles(root, { maxFiles: 10_000 });
  const view = new WorkspaceView(root, { files: walked, maxFiles: 10_000 });
  const aliases = loadAliases(root);
  const jsFiles = walked.filter((file) => /\.(?:[cm]?[jt]sx?)$/i.test(file));
  const sampleFiles = sampleEvenly(jsFiles, sampleLimit);
  const result: Record<string, unknown> = { repoId, jsFilesTotal: jsFiles.length, sampleRequested: sampleLimit, sampleFiles: sampleFiles.length };

  if (sampleFiles.length === 0) {
    result["status"] = "skipped";
    result["skipReason"] = "no JS/TS source files in repository";
    return result;
  }

  const ownDependencies = new Map<string, readonly string[]>();
  const ownGaps = new Map<string, readonly string[]>();
  for (const file of sampleFiles) {
    const extracted = extractFileFromView(view, file);
    ownDependencies.set(file, extracted.dependencies);
    ownGaps.set(file, extracted.gaps.map((gap) => gap.code));
  }

  const runParser = (label: string, parseFile: (file: string, text: string) => RawSpecifiers): ParserRun => {
    const parseDurations: number[] = [];
    const extractDurations: number[] = [];
    const results = new Map<string, ParserFileResult>();
    const errorExamples: string[] = [];
    let parseErrors = 0;
    for (const file of sampleFiles) {
      let text = "";
      try {
        text = readFileSync(join(root, file), "utf8");
      } catch {
        text = "";
      }
      try {
        const parseStarted = performance.now();
        const raw = parseFile(file, text);
        const parseMs = performance.now() - parseStarted;
        const extractStarted = performance.now();
        const resolved = resolveJsSpecifiers(view, file, raw.specifiers, aliases);
        const extractMs = performance.now() - extractStarted;
        parseDurations.push(parseMs);
        extractDurations.push(extractMs);
        results.set(file, {
          file,
          specifiers: [...raw.specifiers].sort(),
          dynamicGaps: [...raw.dynamicGaps].sort(),
          resolved,
        });
      } catch (error) {
        parseErrors += 1;
        if (errorExamples.length < 5) {
          errorExamples.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
        }
        results.set(file, { file, specifiers: [], dynamicGaps: [], resolved: [] });
      }
    }
    return {
      status: "measured",
      sampleFiles: sampleFiles.length,
      parseMs: summarizeSamples(parseDurations),
      extractMs: summarizeSamples(extractDurations),
      parseErrors,
      errorExamples,
      accuracy: summarizeAccuracy(sampleFiles, ownDependencies, ownGaps, results),
    };
  };

  // Babel parser
  try {
    const babelRun = runParser("babel", (file, text) => {
      const ast = libs.babel.parse(text, {
        sourceType: "unambiguous",
        plugins: babelPlugins(file),
        errorRecovery: false,
      });
      const output: RawSpecifiers = { specifiers: new Set(), dynamicGaps: new Set() };
      collectBabelSpecifiers(ast, output);
      return output;
    });
    result["babel"] = { ...babelRun, version: "7.x", label: "Babel parser" };
  } catch (error) {
    result["babel"] = { status: "skipped", skipReason: error instanceof Error ? error.message : String(error) };
  }

  // Tree-sitter (web-tree-sitter WASM)
  try {
    const parser = new libs.treeSitter.Parser();
    const treeRun = runParser("tree-sitter", (file, text) => {
      const lower = file.toLowerCase();
      const languageKey = lower.endsWith(".tsx")
        ? "tsx"
        : lower.endsWith(".jsx") || /\.(?:js|mjs|cjs)$/.test(lower)
          ? "javascript"
          : "typescript";
      const language = libs.treeSitter.languages.get(languageKey);
      if (language === undefined) throw new Error(`tree-sitter grammar ${languageKey} unavailable`);
      parser.setLanguage(language);
      const tree = parser.parse(text);
      const output: RawSpecifiers = { specifiers: new Set(), dynamicGaps: new Set() };
      collectTreeSitterSpecifiers(tree.rootNode, output);
      const hasError = typeof tree.rootNode.hasError === "function" ? tree.rootNode.hasError() : tree.rootNode.hasError === true;
      if (hasError) {
        throw new Error("tree-sitter reported parse errors");
      }
      return output;
    });
    result["treeSitter"] = { ...treeRun, label: "web-tree-sitter + tree-sitter-wasms" };
  } catch (error) {
    result["treeSitter"] = { status: "skipped", skipReason: error instanceof Error ? error.message : String(error) };
  }

  // TypeScript classic compiler API (temp install typescript@5)
  try {
    const ts = libs.typescript;
    const createSourceFile = ts["createSourceFile"] as (
      fileName: string,
      sourceText: string,
      languageVersion: number,
      setParentNodes?: boolean,
      scriptKind?: number,
    ) => Record<string, unknown>;
    const scriptTarget = ts["ScriptTarget"] as Record<string, number>;
    const tsRun = runParser("typescript", (file, text) => {
      const sourceFile = createSourceFile(
        file,
        text,
        scriptTarget["Latest"] as number,
        true,
        scriptKindForTs(ts, file),
      );
      const output: RawSpecifiers = { specifiers: new Set(), dynamicGaps: new Set() };
      collectTypeScriptSpecifiers(ts, sourceFile, output);
      return output;
    });
    result["typescript"] = { ...tsRun, version: ts["version"], label: "TypeScript 5 compiler API" };
  } catch (error) {
    result["typescript"] = { status: "skipped", skipReason: error instanceof Error ? error.message : String(error) };
  }

  // Rust parse speed via the already-loaded tree-sitter Rust grammar.
  const rustFiles = walked.filter((file) => file.endsWith(".rs"));
  if (rustFiles.length > 0 && libs.treeSitter.languages.has("rust")) {
    const rustParser = new libs.treeSitter.Parser();
    rustParser.setLanguage(libs.treeSitter.languages.get("rust"));
    const parseDurations: number[] = [];
    let parseErrors = 0;
    let useNodes = 0;
    let modNodes = 0;
    for (const file of rustFiles) {
      const text = readFileSync(join(root, file), "utf8");
      const started = performance.now();
      const tree = rustParser.parse(text);
      parseDurations.push(performance.now() - started);
      const hasError = typeof tree.rootNode.hasError === "function" ? tree.rootNode.hasError() : tree.rootNode.hasError === true;
      if (hasError) parseErrors += 1;
      const visit = (node: TreeSitterNode): void => {
        if (node.type === "use_declaration") useNodes += 1;
        if (node.type === "mod_item") modNodes += 1;
        for (const child of node.namedChildren) visit(child);
      };
      visit(tree.rootNode);
    }
    result["rustTreeSitter"] = {
      status: "measured",
      files: rustFiles.length,
      parseMs: summarizeSamples(parseDurations),
      parseErrors,
      useDeclarations: useNodes,
      modItems: modNodes,
      note: "raw parse/use/mod counts; mapping to test-map edges not automated",
    };
  } else {
    result["rustTreeSitter"] = { status: "skipped", skipReason: "no Rust files or grammar unavailable" };
  }

  // Python ast (stdlib) via python3, only when Python files exist.
  const pythonFiles = walked.filter((file) => file.endsWith(".py"));
  if (pythonFiles.length === 0) {
    result["pythonAst"] = { status: "skipped", skipReason: "no Python files in repository" };
  } else {
    result["pythonAst"] = runPythonAstProbe(root, pythonFiles, view);
  }

  // Go parser (stdlib go/parser) via the Go toolchain, only when Go files exist.
  const goFiles = walked.filter((file) => file.endsWith(".go"));
  if (goFiles.length === 0) {
    result["goParser"] = { status: "skipped", skipReason: "no Go files in repository" };
  } else if (input.goProbeScriptPath === undefined) {
    result["goParser"] = { status: "skipped", skipReason: "go probe script not available" };
  } else {
    result["goParser"] = runGoParserProbe(root, goFiles, view, input.goProbeScriptPath);
  }

  result["status"] = "measured";
  return result;
}

const PYTHON_PROBE = `
import ast, json, sys, time
payload = json.load(sys.stdin)
files = payload["files"]
root = payload["root"]
results = []
for rel in files:
    try:
        with open(root + "/" + rel, "r", encoding="utf-8", errors="replace") as handle:
            text = handle.read()
    except OSError:
        text = ""
    started = time.perf_counter()
    error = None
    imports = []
    dynamic = False
    try:
        tree = ast.parse(text, filename=rel)
        parse_ms = (time.perf_counter() - started) * 1000.0
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    imports.append({"kind": "import", "module": alias.name, "names": []})
            elif isinstance(node, ast.ImportFrom):
                imports.append({"kind": "from", "module": node.module or "", "level": node.level or 0, "names": [a.name for a in node.names]})
            elif isinstance(node, ast.Call):
                func = node.func
                if isinstance(func, ast.Name) and func.id == "__import__":
                    dynamic = True
                elif isinstance(func, ast.Attribute) and func.attr == "import_module":
                    dynamic = True
    except SyntaxError as exc:
        parse_ms = (time.perf_counter() - started) * 1000.0
        error = str(exc)
    results.append({"file": rel, "parseMs": parse_ms, "error": error, "imports": imports, "dynamic": dynamic})
print(json.dumps({"files": results}))
`;

function resolvePythonSpecifiers(
  view: WorkspaceView,
  file: string,
  imports: ReadonlyArray<{ kind: string; module: string; level?: number; names?: readonly string[] }>,
): string[] {
  const resolved = new Set<string>();
  const resolveModule = (baseDir: string, moduleName: string): string | undefined => {
    const relative = moduleName.split(".").filter((part) => part.length > 0).join("/");
    if (relative.length === 0) return undefined;
    const base = baseDir === "." || baseDir.length === 0 ? relative : posix.join(baseDir, relative);
    if (view.hasFile(`${base}.py`)) return `${base}.py`;
    const packageFile = posix.join(base, "__init__.py");
    if (view.hasFile(packageFile)) return packageFile;
    return undefined;
  };
  for (const entry of imports) {
    if (entry.kind === "import") {
      const target = resolveModule("", entry.module);
      if (target !== undefined) resolved.add(target);
      continue;
    }
    const level = entry.level ?? 0;
    if (level > 0) {
      let baseDir = posix.dirname(file);
      if (baseDir === ".") baseDir = "";
      for (let step = 1; step < level; step += 1) {
        if (baseDir.length === 0) break;
        const parent = posix.dirname(baseDir);
        baseDir = parent === "." ? "" : parent;
      }
      if (entry.module.length > 0) {
        const target = resolveModule(baseDir, entry.module);
        if (target !== undefined) resolved.add(target);
        for (const name of entry.names ?? []) {
          if (name === "*") continue;
          const submodule = resolveModule(baseDir, `${entry.module}.${name}`);
          if (submodule !== undefined) resolved.add(submodule);
        }
      } else {
        for (const name of entry.names ?? []) {
          if (name === "*") continue;
          const submodule = resolveModule(baseDir, name);
          if (submodule !== undefined) resolved.add(submodule);
        }
        const initFile = baseDir.length === 0 ? "__init__.py" : posix.join(baseDir, "__init__.py");
        if (view.hasFile(initFile)) resolved.add(initFile);
      }
      continue;
    }
    const target = resolveModule("", entry.module);
    if (target !== undefined) resolved.add(target);
    for (const name of entry.names ?? []) {
      if (name === "*") continue;
      const submodule = resolveModule("", `${entry.module}.${name}`);
      if (submodule !== undefined) resolved.add(submodule);
    }
  }
  return [...resolved].sort();
}

function runPythonAstProbe(root: string, files: readonly string[], view: WorkspaceView): Record<string, unknown> {
  const started = performance.now();
  const execution = spawnSync("python3", ["-c", PYTHON_PROBE], {
    input: JSON.stringify({ root, files }),
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const wallMs = performance.now() - started;
  if (execution.error !== undefined || execution.status !== 0) {
    return {
      status: "skipped",
      skipReason: `python3 probe failed: ${execution.error?.message ?? execution.stderr.split("\n")[0] ?? `exit ${String(execution.status)}`}`,
    };
  }
  const parsed = JSON.parse(execution.stdout) as {
    files: Array<{
      file: string;
      parseMs: number;
      error: string | null;
      imports: Array<{ kind: string; module: string; level?: number; names?: string[] }>;
      dynamic: boolean;
    }>;
  };
  const parseSamples = parsed.files.map((entry) => entry.parseMs);
  const results = new Map<string, ParserFileResult>();
  for (const entry of parsed.files) {
    results.set(entry.file, {
      file: entry.file,
      specifiers: entry.imports.map((item) => item.module),
      dynamicGaps: entry.dynamic ? ["dynamic-python-import"] : [],
      resolved: resolvePythonSpecifiers(view, entry.file, entry.imports),
    });
  }
  const ownDependencies = new Map<string, readonly string[]>();
  const ownGaps = new Map<string, readonly string[]>();
  for (const file of files) {
    const extracted = extractFileFromView(view, file);
    ownDependencies.set(file, extracted.dependencies);
    ownGaps.set(file, extracted.gaps.map((gap) => gap.code));
  }
  const accuracy = summarizeAccuracy(files, ownDependencies, ownGaps, results, {
    dynamicCodes: ["dynamic-python-import"],
  });
  return {
    status: "measured",
    files: files.length,
    wallMs,
    parseMs: summarizeSamples(parseSamples),
    parseErrors: parsed.files.filter((entry) => entry.error !== null).length,
    accuracy,
    note: "Python ast via python3; dynamic import gap detection compared as part of accuracy examples",
  };
}

function runGoParserProbe(
  root: string,
  files: readonly string[],
  view: WorkspaceView,
  scriptPath: string,
): Record<string, unknown> {
  const started = performance.now();
  const execution = spawnSync("go", ["run", scriptPath, root, ...files], {
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const wallMs = performance.now() - started;
  if (execution.error !== undefined || execution.status !== 0) {
    return {
      status: "skipped",
      skipReason: `go probe failed: ${execution.error?.message ?? execution.stderr.split("\n")[0] ?? `exit ${String(execution.status)}`}`,
    };
  }
  const parsed = JSON.parse(execution.stdout) as {
    files: Array<{ file: string; parseMs: number; error: string | null; imports: string[] }>;
  };
  const goModPath = join(root, "go.mod");
  let modulePath: string | undefined;
  if (existsSync(goModPath)) {
    const match = /^\s*module\s+(?:"([^"]+)"|([^\s]+))/m.exec(readFileSync(goModPath, "utf8"));
    if (match !== null) modulePath = (match[1] ?? match[2] ?? "").trim();
  }
  const resolveGoImport = (file: string, importPath: string): string[] => {
    if (modulePath === undefined) return [];
    let suffix: string | undefined;
    if (importPath === modulePath) suffix = "";
    else if (importPath.startsWith(`${modulePath}/`)) suffix = importPath.slice(modulePath.length + 1);
    if (suffix === undefined) return [];
    const dir = suffix;
    return view.files.filter((candidate) => {
      if (!candidate.endsWith(".go") || candidate.endsWith("_test.go")) return false;
      const candidateDir = posix.dirname(candidate) === "." ? "" : posix.dirname(candidate);
      return candidateDir === dir;
    });
  };
  const results = new Map<string, ParserFileResult>();
  for (const entry of parsed.files) {
    const resolved = new Set<string>();
    for (const importPath of entry.imports) {
      for (const target of resolveGoImport(entry.file, importPath)) resolved.add(target);
    }
    if (entry.file.endsWith("_test.go")) {
      const ownDir = posix.dirname(entry.file) === "." ? "" : posix.dirname(entry.file);
      for (const candidate of view.files) {
        if (!candidate.endsWith(".go") || candidate.endsWith("_test.go")) continue;
        const candidateDir = posix.dirname(candidate) === "." ? "" : posix.dirname(candidate);
        if (candidateDir === ownDir) resolved.add(candidate);
      }
    }
    results.set(entry.file, {
      file: entry.file,
      specifiers: entry.imports,
      dynamicGaps: [],
      resolved: [...resolved].sort(),
    });
  }
  const ownDependencies = new Map<string, readonly string[]>();
  const ownGaps = new Map<string, readonly string[]>();
  for (const file of files) {
    const extracted = extractFileFromView(view, file);
    ownDependencies.set(file, extracted.dependencies);
    ownGaps.set(file, extracted.gaps.map((gap) => gap.code));
  }
  return {
    status: "measured",
    files: files.length,
    wallMs,
    parseMs: summarizeSamples(parsed.files.map((entry) => entry.parseMs)),
    parseErrors: parsed.files.filter((entry) => entry.error !== null).length,
    accuracy: summarizeAccuracy(files, ownDependencies, ownGaps, results),
    note: "Go parser (go/parser, ImportsOnly) via go run; wallMs includes Go toolchain startup",
  };
}
