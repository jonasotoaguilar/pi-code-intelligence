/**
 * Arm I's transparent discovery interception: no new tool, no prompt and no replacement payload.
 *
 * One `tool_result` handler observes the bare native surface. Only a discovery call — the native
 * `grep`, `find` or `ls` tools, or the discovery segments of a shell command (grep/rg/find/cat/
 * sed/ls, split on unquoted shell operators; complex quoting falls back to no detection) — is
 * considered; every other call is returned untouched. For a discovery call the handler extracts
 * at most two identifier candidates from the arguments and matched lines, asks the package's
 * structural retrieval (the same providers and `retrieveExploration` pipeline `explore` uses) for
 * definition, callers and test evidence, and appends one compact delimited block after the host's
 * bytes. It never replaces, rewrites or reorders the host's content, never changes
 * details/isError, and falls back to leaving the result unchanged when no identifier is found or
 * the lookup is unavailable, fails or exceeds its hard timeout.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import type { ExploreResult } from "../../../contracts/tools.ts";
import { cwdOf } from "../../../lib/pi/tools/session-context.ts";
import type { WorkspaceResolution } from "../../../lib/workspace/identity.ts";
import {
  defaultResolveWorkspace,
  defaultSearchProviders,
  mergeExploreResults,
  openRequestContext,
  retrievalDeps,
  runRetrieval,
  structuralQueryFor,
  type RetrieveFn,
  type SearchProviders,
} from "./search-pipeline.ts";

export const INTERCEPT_TIMEOUT_MS = 2_000;
export const MAX_INTERCEPT_SYMBOLS = 2;
export const MAX_INTERCEPT_BLOCK_BYTES = 1_200;

function positiveEnvInt(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

const NATIVE_DISCOVERY_TOOLS: ReadonlySet<string> = new Set(["grep", "find", "ls"]);
const SHELL_DISCOVERY_COMMANDS: ReadonlySet<string> = new Set([
  "grep",
  "rg",
  "find",
  "cat",
  "sed",
  "ls",
]);
const SOURCE_PATH_EXTENSIONS =
  /\.(?:[cm]?[jt]sx?|pyi?|rs|go|java|kts?|rb|php|c|cc|cpp|cxx|h|hpp|cs|swift|scala|sql|vue|svelte|proto|graphql|gql|sh|bash|zsh)$/i;
const SOURCE_DIRECTORY = /(?:^|\/)(?:src|lib|app|packages|tests?|include)\//;
const MAX_SCAN_LINES = 80;
const MAX_SCAN_CHARS = 16_000;
const MAX_ITEMS_PER_GROUP = 4;

const IGNORED_TERMS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "any",
  "as",
  "async",
  "await",
  "bash",
  "boolean",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "def",
  "dist",
  "do",
  "document",
  "else",
  "enum",
  "expect",
  "export",
  "extends",
  "false",
  "file",
  "files",
  "finally",
  "find",
  "fixme",
  "for",
  "from",
  "function",
  "get",
  "git",
  "grep",
  "if",
  "implements",
  "import",
  "index",
  "instanceof",
  "interface",
  "it",
  "let",
  "lib",
  "ls",
  "main",
  "map",
  "method",
  "module",
  "new",
  "node",
  "node_modules",
  "npm",
  "null",
  "number",
  "object",
  "of",
  "package",
  "path",
  "paths",
  "private",
  "process",
  "protected",
  "public",
  "readme",
  "require",
  "return",
  "rg",
  "sed",
  "set",
  "should",
  "src",
  "static",
  "string",
  "switch",
  "test",
  "tests",
  "that",
  "this",
  "throw",
  "todo",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "unknown",
  "var",
  "void",
  "while",
  "window",
  "yaml",
  "yml",
]);

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const TOKEN_PATTERN = /[A-Za-z_$][A-Za-z0-9_$]*/g;
const DECLARATION_PATTERN =
  /\b(?:function|class|const|let|var|interface|type|enum|def|method)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;

export interface InterceptDiscoveryDeps {
  readonly resolveWorkspace?: (cwd: string) => Promise<WorkspaceResolution>;
  readonly providers?: () => SearchProviders;
  readonly retrieve?: RetrieveFn;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly maxBlockBytes?: number;
  readonly maxSymbols?: number;
}

interface ToolResultLike {
  readonly toolName: string;
  readonly toolCallId?: string;
  readonly input?: Record<string, unknown>;
  readonly content?: readonly unknown[];
  readonly structuredContent?: unknown;
}

interface WeightedTerm {
  readonly term: string;
  score: number;
  readonly order: number;
}

interface OrderRef {
  next: number;
}

interface SimpleCommand {
  readonly name: string;
  readonly args: readonly string[];
}

function basenameOf(word: string): string {
  const slash = word.lastIndexOf("/");
  return slash === -1 ? word : word.slice(slash + 1);
}

/**
 * Skip one `$(...)` command substitution safely, respecting nested quotes and parentheses.
 * `undefined` means the substitution is unbalanced or uses backticks, so the caller falls back.
 */
function skipCommandSubstitution(command: string, start: number): number | undefined {
  let index = start + 2;
  let depth = 1;
  let quote: "'" | '"' | undefined;
  let escaped = false;
  while (index < command.length) {
    const char = command[index] ?? "";
    if (escaped) {
      escaped = false;
      index += 1;
      continue;
    }
    if (quote === "'") {
      if (char === "'") {
        quote = undefined;
      }
      index += 1;
      continue;
    }
    if (quote === '"') {
      if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        quote = undefined;
      }
      index += 1;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      index += 1;
      continue;
    }
    if (char === "`") {
      return undefined;
    }
    if (char === "$" && command[index + 1] === "(") {
      depth += 1;
      index += 2;
      continue;
    }
    if (char === "(") {
      depth += 1;
      index += 1;
      continue;
    }
    if (char === ")") {
      depth -= 1;
      index += 1;
      if (depth === 0) {
        return index;
      }
      continue;
    }
    index += 1;
  }
  return undefined;
}

/**
 * Split a shell command on unquoted `&&`, `||`, `;`, `|`, `&`, newlines and grouping parentheses,
 * removing quotes and redirects. Returns `undefined` for heredocs, backticks, process substitution
 * or unbalanced quoting so callers can fall back to no detection instead of misreading a command.
 */
function parseShellSegments(command: string): readonly (readonly string[])[] | undefined {
  const segments: string[][] = [];
  let tokens: string[] = [];
  let current = "";
  let hasCurrent = false;
  let quote: "'" | '"' | undefined;
  let escaped = false;
  let dropNextToken = false;

  const pushToken = (): void => {
    if (!hasCurrent) {
      return;
    }
    if (dropNextToken) {
      dropNextToken = false;
    } else {
      tokens.push(current);
    }
    current = "";
    hasCurrent = false;
  };

  const pushSegment = (): void => {
    pushToken();
    if (tokens.length > 0) {
      segments.push(tokens);
      tokens = [];
    }
    dropNextToken = false;
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";
    if (escaped) {
      escaped = false;
      if (char === "\n" || char === "\r") {
        continue;
      }
      current += char;
      hasCurrent = true;
      continue;
    }
    if (quote === "'") {
      if (char === "'") {
        quote = undefined;
      } else {
        current += char;
        hasCurrent = true;
      }
      continue;
    }
    if (quote === '"') {
      if (char === "\\") {
        const next = command[index + 1] ?? "";
        if (next === '"' || next === "\\" || next === "$" || next === "`" || next === "\n" || next === "\r") {
          escaped = true;
        } else {
          current += char;
          hasCurrent = true;
        }
        continue;
      }
      if (char === '"') {
        quote = undefined;
        continue;
      }
      if (char === "`") {
        return undefined;
      }
      if (char === "$" && command[index + 1] === "(") {
        const next = skipCommandSubstitution(command, index);
        if (next === undefined) {
          return undefined;
        }
        current += "$()";
        hasCurrent = true;
        index = next - 1;
        continue;
      }
      current += char;
      hasCurrent = true;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      hasCurrent = true;
      continue;
    }
    if (char === "`") {
      return undefined;
    }
    if (char === "$" && command[index + 1] === "(") {
      const next = skipCommandSubstitution(command, index);
      if (next === undefined) {
        return undefined;
      }
      current += "$()";
      hasCurrent = true;
      index = next - 1;
      continue;
    }
    if (char === "\n" || char === "\r" || char === ";") {
      pushSegment();
      continue;
    }
    if (char === "|") {
      if (command[index + 1] === "|") {
        index += 1;
      }
      pushSegment();
      continue;
    }
    if (char === "&") {
      if (command[index + 1] === "&") {
        index += 1;
        pushSegment();
        continue;
      }
      if (command[index + 1] === ">") {
        pushToken();
        index += 1;
        if (command[index + 1] === ">") {
          index += 1;
        }
        dropNextToken = true;
        continue;
      }
      pushSegment();
      continue;
    }
    if (char === "(" || char === ")") {
      pushSegment();
      continue;
    }
    if (char === "<" || char === ">") {
      if (command[index + 1] === "<" || command[index + 1] === "(") {
        return undefined;
      }
      if (hasCurrent && /^\d+$/.test(current)) {
        current = "";
        hasCurrent = false;
      } else {
        pushToken();
      }
      let next = index + 1;
      while (next < command.length && (command[next] === ">" || command[next] === "<")) {
        next += 1;
      }
      if (command[next] === "&") {
        next += 1;
      }
      index = next - 1;
      dropNextToken = true;
      continue;
    }
    if (/\s/.test(char)) {
      pushToken();
      continue;
    }
    current += char;
    hasCurrent = true;
  }
  if (escaped || quote !== undefined) {
    return undefined;
  }
  pushSegment();
  return segments;
}

function isSourcePath(arg: string): boolean {
  if (arg.length === 0 || arg.startsWith("-") || arg === "$()") {
    return false;
  }
  const cleaned = arg.replace(/[),:]+$/, "");
  return SOURCE_PATH_EXTENSIONS.test(cleaned) || SOURCE_DIRECTORY.test(cleaned);
}

function discoveryCommands(command: string): readonly SimpleCommand[] {
  const segments = parseShellSegments(command);
  if (segments === undefined) {
    return [];
  }
  const commands: SimpleCommand[] = [];
  for (const tokens of segments) {
    let index = 0;
    while (index < tokens.length) {
      const raw = tokens[index] ?? "";
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(raw)) {
        index += 1;
        continue;
      }
      if (basenameOf(raw) === "command") {
        const next = tokens[index + 1];
        if (next === undefined || next.startsWith("-")) {
          index = tokens.length;
          break;
        }
        index += 1;
        continue;
      }
      break;
    }
    const raw = tokens[index];
    if (raw === undefined) {
      continue;
    }
    const name = basenameOf(raw);
    if (!SHELL_DISCOVERY_COMMANDS.has(name)) {
      continue;
    }
    const args = tokens.slice(index + 1);
    if (name === "cat" && !args.some(isSourcePath)) {
      continue;
    }
    commands.push({ name, args });
  }
  return commands;
}

/**
 * The first discovery command a shell command runs, including inside compound commands, or
 * `undefined` for builds, tests, git and commands whose quoting falls back to no detection.
 */
export function simpleDiscoveryCommand(command: string): SimpleCommand | undefined {
  return discoveryCommands(command)[0];
}

function isCandidate(term: string): boolean {
  if (term.length < 3 || term.length > 80) {
    return false;
  }
  if (!IDENTIFIER.test(term)) {
    return false;
  }
  return !IGNORED_TERMS.has(term.toLowerCase());
}

function addTerm(map: Map<string, WeightedTerm>, order: OrderRef, term: string, weight: number): void {
  if (!isCandidate(term)) {
    return;
  }
  const existing = map.get(term);
  if (existing !== undefined) {
    existing.score += weight;
    return;
  }
  map.set(term, { term, score: weight, order: order.next });
  order.next += 1;
}

function addText(map: Map<string, WeightedTerm>, order: OrderRef, text: string, weight: number): void {
  TOKEN_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    addTerm(map, order, match[0], weight);
  }
}

function addDeclarations(map: Map<string, WeightedTerm>, order: OrderRef, text: string): void {
  DECLARATION_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(DECLARATION_PATTERN)) {
    const name = match[1];
    if (name !== undefined) {
      addTerm(map, order, name, 30);
    }
  }
}

const GREP_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  "-A",
  "-B",
  "-C",
  "-D",
  "-f",
  "-g",
  "-m",
  "-t",
  "-T",
  "-j",
  "-M",
  "--after-context",
  "--before-context",
  "--color",
  "--colors",
  "--context",
  "--encoding",
  "--engine",
  "--exclude",
  "--exclude-dir",
  "--file",
  "--glob",
  "--include",
  "--max-columns",
  "--max-count",
  "--max-depth",
  "--path-separator",
  "--pre",
  "--pre-glob",
  "--regexp-size-limit",
  "--replace",
  "--threads",
  "--type",
  "--type-not",
]);

function addPattern(map: Map<string, WeightedTerm>, order: OrderRef, pattern: string, weight: number): void {
  if (IDENTIFIER.test(pattern)) {
    addTerm(map, order, pattern, weight);
  }
}

function addGrepArgs(map: Map<string, WeightedTerm>, order: OrderRef, args: readonly string[]): void {
  let pattern: string | undefined;
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--") {
      positional.push(...args.slice(index + 1));
      break;
    }
    if (arg === "-e" || arg === "--regexp") {
      pattern = args[index + 1];
      index += 1;
      continue;
    }
    if (arg.startsWith("--regexp=")) {
      pattern = arg.slice("--regexp=".length);
      continue;
    }
    if (arg.startsWith("-e") && !arg.startsWith("--") && arg.length > 2) {
      pattern = arg.slice(2);
      continue;
    }
    if (GREP_OPTIONS_WITH_VALUE.has(arg)) {
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      continue;
    }
    positional.push(arg);
  }
  if (pattern === undefined) {
    pattern = positional.shift();
  }
  if (pattern !== undefined) {
    addPattern(map, order, pattern, 100);
  }
  for (const value of positional) {
    addText(map, order, value, 5);
  }
}

function addSedArgs(map: Map<string, WeightedTerm>, order: OrderRef, args: readonly string[]): void {
  let script: string | undefined;
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--") {
      positional.push(...args.slice(index + 1));
      break;
    }
    if (arg === "-e" || arg === "--expression") {
      script = args[index + 1];
      index += 1;
      continue;
    }
    if (arg.startsWith("--expression=")) {
      script = arg.slice("--expression=".length);
      continue;
    }
    if (arg.startsWith("-e") && !arg.startsWith("--") && arg.length > 2) {
      script = arg.slice(2);
      continue;
    }
    if (arg === "-f" || arg === "--file") {
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      continue;
    }
    positional.push(arg);
  }
  if (script === undefined) {
    script = positional.shift();
  }
  if (script !== undefined) {
    addPattern(map, order, script, 100);
  }
  for (const value of positional) {
    addText(map, order, value, 5);
  }
}

function addFindArgs(map: Map<string, WeightedTerm>, order: OrderRef, args: readonly string[]): void {
  const NAMED = new Set(["-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename"]);
  let matched: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (NAMED.has(arg)) {
      matched = args[index + 1];
      index += 1;
      continue;
    }
    if (arg.startsWith("-") || arg === "!") {
      continue;
    }
    addText(map, order, arg, 5);
  }
  if (matched !== undefined) {
    addText(map, order, matched, 100);
  }
}

function addShellArgs(map: Map<string, WeightedTerm>, order: OrderRef, command: SimpleCommand): void {
  switch (command.name) {
    case "grep":
    case "rg":
      addGrepArgs(map, order, command.args);
      return;
    case "sed":
      addSedArgs(map, order, command.args);
      return;
    case "find":
      addFindArgs(map, order, command.args);
      return;
    case "cat":
      for (const arg of command.args) {
        if (isSourcePath(arg)) {
          addText(map, order, arg, 10);
        }
      }
      return;
    default:
      for (const arg of command.args) {
        if (!arg.startsWith("-")) {
          addText(map, order, arg, 10);
        }
      }
  }
}

function discoveryEvents(toolName: string, input: Record<string, unknown> | undefined): readonly SimpleCommand[] {
  if (NATIVE_DISCOVERY_TOOLS.has(toolName)) {
    return [{ name: toolName, args: [] }];
  }
  if (toolName !== "bash") {
    return [];
  }
  const command = input?.["command"];
  return typeof command === "string" ? discoveryCommands(command) : [];
}

function contentText(content: readonly unknown[] | undefined): string {
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) {
      continue;
    }
    const record = block as { type?: unknown; text?: unknown };
    if (record.type === "text" && typeof record.text === "string") {
      parts.push(record.text);
    }
  }
  let text = parts.join("");
  if (text.length > MAX_SCAN_CHARS) {
    text = text.slice(0, MAX_SCAN_CHARS);
  }
  return text;
}

/** Extract the ranked identifier candidates for one discovery tool result, top two by default. */
export function extractDiscoveryIdentifiers(
  toolName: string,
  input: Record<string, unknown> | undefined,
  content: readonly unknown[] | undefined,
  maxSymbols: number = MAX_INTERCEPT_SYMBOLS,
): readonly string[] {
  const discoveries = discoveryEvents(toolName, input);
  if (discoveries.length === 0) {
    return [];
  }
  const map = new Map<string, WeightedTerm>();
  const order: OrderRef = { next: 0 };

  if (toolName === "grep") {
    const pattern = input?.["pattern"];
    if (typeof pattern === "string") {
      addText(map, order, pattern, 100);
    }
    for (const key of ["glob", "path"] as const) {
      const value = input?.[key];
      if (typeof value === "string") {
        addText(map, order, value, 5);
      }
    }
  } else if (toolName === "find") {
    const pattern = input?.["pattern"];
    if (typeof pattern === "string") {
      addText(map, order, pattern, 100);
    }
    const path = input?.["path"];
    if (typeof path === "string") {
      addText(map, order, path, 5);
    }
  } else if (toolName === "ls") {
    const path = input?.["path"];
    if (typeof path === "string") {
      addText(map, order, path, 5);
    }
  } else {
    for (const discovery of discoveries) {
      addShellArgs(map, order, discovery);
    }
  }

  const lines = contentText(content).split(/\r?\n/).slice(0, MAX_SCAN_LINES);
  for (const line of lines) {
    addDeclarations(map, order, line);
    addText(map, order, line, 1);
  }

  return [...map.values()]
    .sort((left, right) => right.score - left.score || left.order - right.order)
    .slice(0, Math.max(0, maxSymbols))
    .map((entry) => entry.term);
}

function renderSection(symbol: string, result: ExploreResult): readonly string[] {
  const lines: string[] = [`[structural context for ${symbol}]`];
  for (const group of result.groups) {
    const label =
      group.group === "primary" || group.group === "contract"
        ? "definition"
        : group.group === "caller"
          ? "callers"
          : group.group === "test"
            ? "tests"
            : group.group;
    for (const item of group.items.slice(0, MAX_ITEMS_PER_GROUP)) {
      const parts = [`${item.relativePath}:${String(item.startLine)}-${String(item.endLine)}`];
      if (item.symbol !== undefined) {
        parts.push(item.symbol);
      }
      if (item.relatedSymbol !== undefined) {
        parts.push(`-> ${item.relatedSymbol}`);
      }
      lines.push(`  ${label}: ${parts.join(" ")}`);
    }
  }
  return lines;
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function fitBytes(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) {
    return text;
  }
  let result = "";
  for (const char of text) {
    if (byteLength(result + char) > maxBytes) {
      break;
    }
    result += char;
  }
  return result;
}

function composeBlock(sections: readonly (readonly string[])[], maxBytes: number): string | undefined {
  if (sections.length === 0) {
    return undefined;
  }
  const body = sections.flat().join("\n");
  const footer = "\n[end structural context]";
  const full = `${body}${footer}`;
  if (byteLength(full) <= maxBytes) {
    return full;
  }
  const suffix = "\n... (structural context truncated)\n[end structural context]";
  if (byteLength(suffix) >= maxBytes) {
    return fitBytes(full, maxBytes);
  }
  const prefix = fitBytes(body, maxBytes - byteLength(suffix));
  if (prefix.length === 0) {
    return fitBytes(full, maxBytes);
  }
  return `${prefix}${suffix}`;
}

async function withHardTimeout<T>(
  timeoutMs: number,
  outerSignal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T | undefined>,
): Promise<T | undefined> {
  if (outerSignal?.aborted === true) {
    return undefined;
  }
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const onOuterAbort = (): void => controller.abort();
  outerSignal?.addEventListener("abort", onOuterAbort, { once: true });
  const workPromise = work(controller.signal).then(
    (value) => ({ value }),
    () => ({ value: undefined }),
  );
  const timeoutPromise = new Promise<{ value: undefined }>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ value: undefined });
    }, Math.max(1, timeoutMs));
  });
  try {
    const raced = await Promise.race([workPromise, timeoutPromise]);
    return raced.value;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    outerSignal?.removeEventListener("abort", onOuterAbort);
  }
}

export function interceptDiscoveryExtension(
  pi: ExtensionAPI,
  deps: InterceptDiscoveryDeps = {},
): void {
  const resolveWorkspace = deps.resolveWorkspace ?? defaultResolveWorkspace;
  const retrieve = deps.retrieve;
  const timeoutMs = deps.timeoutMs ?? positiveEnvInt("PI_BENCH_INTERCEPT_TIMEOUT_MS") ?? INTERCEPT_TIMEOUT_MS;
  const maxBlockBytes = deps.maxBlockBytes ?? MAX_INTERCEPT_BLOCK_BYTES;
  const maxSymbols = deps.maxSymbols ?? positiveEnvInt("PI_BENCH_INTERCEPT_SYMBOLS") ?? MAX_INTERCEPT_SYMBOLS;

  pi.on("tool_result", async (event, ctx) => {
    try {
      const resultEvent = event as unknown as ToolResultLike;
      const input = resultEvent.input;
      const symbols = extractDiscoveryIdentifiers(resultEvent.toolName, input, resultEvent.content, maxSymbols);
      if (symbols.length === 0) {
        return undefined;
      }

      const cwd = cwdOf(ctx) ?? process.cwd();
      const outerSignal = (ctx as { signal?: AbortSignal } | undefined)?.signal;
      const block = await withHardTimeout(timeoutMs, outerSignal, async (signal) => {
        const resolution = await resolveWorkspace(cwd);
        if (resolution.status !== "resolved" || signal.aborted) {
          return undefined;
        }
        const workspace = resolution.workspace;
        const providers = deps.providers?.() ?? defaultSearchProviders();
        const sections: Array<readonly string[]> = [];

        for (const symbol of symbols) {
          if (signal.aborted) {
            break;
          }
          const opened = openRequestContext({
            workspace,
            ctx,
            toolCallId: resultEvent.toolCallId ?? "intercept-discovery",
            toolName: "intercept-discovery",
            policyVersion: "intercept-discovery:v1",
            deadlineMs: timeoutMs,
            signal,
          });
          try {
            const definition = await runRetrieval(
              retrieve,
              { query: symbol, ctx: opened.request },
              retrievalDeps(providers, deps.now),
            );
            if (signal.aborted) {
              break;
            }
            const callers = await runRetrieval(
              retrieve,
              { query: structuralQueryFor("callers", symbol), ctx: opened.request },
              retrievalDeps(providers, deps.now),
            );
            const merged = mergeExploreResults(symbol, [definition, callers]);
            const section = renderSection(symbol, merged);
            if (section.length > 1) {
              sections.push(section);
            }
          } finally {
            opened.close();
          }
        }
        return composeBlock(sections, Math.max(0, maxBlockBytes - 2));
      });

      if (block === undefined || block.length === 0) {
        return undefined;
      }

      const content = [...event.content, { type: "text" as const, text: `\n\n${block}` }];
      return {
        content,
        ...(event.structuredContent === undefined
          ? {}
          : { structuredContent: event.structuredContent }),
      };
    } catch {
      return undefined;
    }
  });
}

export default interceptDiscoveryExtension;
