/**
 * Arm G's session-level cross-tool context guard.
 *
 * It registers a same-name `read` wrapper (delegating to the host's own read definition for every
 * non-elided call) and observes `search`, `edit`, `write` and simple `bash` results through one
 * `tool_result` hook. Per session it tracks, for each absolute path, the content version (sha256 of
 * the current bytes) and the line ranges delivered by read/search/cat/sed. A repeat read whose file
 * version is unchanged and whose requested lines are all covered returns a compact stub instead of
 * bytes; partial, uncovered, truncated or mutated ranges always return fresh host content.
 * The observer never changes a tool result, the system prompt or any tool schema.
 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve as resolvePath } from "node:path";

import {
  createReadToolDefinition,
  type ExtensionAPI,
  type ReadToolDetails,
} from "@earendil-works/pi-coding-agent";

import { cwdOf } from "../../../lib/pi/tools/session-context.ts";

export const CONTEXT_GUARD_TOOL_NAME = "read";

export interface LineRange {
  readonly startLine: number;
  readonly endLine: number;
}

export type CoverageSource = "read" | "search" | "bash";

export interface CoveredRange extends LineRange {
  readonly source: CoverageSource;
}

export interface ParsedSearchRange extends LineRange {
  readonly path: string;
}

export interface FileSnapshot {
  readonly version: string;
  readonly totalLines: number;
}

interface PathRecord {
  readonly version: string;
  readonly ranges: CoveredRange[];
}

/**
 * Per-session provenance map: absolute path -> content version plus the ranges delivered in this
 * session. Nothing is persisted across extension instances, so a new session starts empty.
 */
export class SessionProvenance {
  private readonly records = new Map<string, PathRecord>();

  snapshot(absPath: string): { readonly version: string; readonly ranges: readonly CoveredRange[] } | undefined {
    const record = this.records.get(absPath);
    if (record === undefined) {
      return undefined;
    }
    return { version: record.version, ranges: record.ranges.map((range) => ({ ...range })) };
  }

  /** Create an empty record for a version, or reset the ranges when the file changed on disk. */
  ensureVersion(absPath: string, version: string): void {
    const existing = this.records.get(absPath);
    if (existing === undefined || existing.version !== version) {
      this.records.set(absPath, { version, ranges: [] });
    }
  }

  record(absPath: string, version: string, range: LineRange, source: CoverageSource): void {
    if (range.startLine < 1 || range.endLine < range.startLine) {
      return;
    }
    this.ensureVersion(absPath, version);
    const record = this.records.get(absPath);
    if (record === undefined) {
      return;
    }
    record.ranges.push({ startLine: range.startLine, endLine: range.endLine, source });
  }

  invalidate(absPath: string): void {
    this.records.delete(absPath);
  }

  /** The source of the latest range covering the requested span, or undefined when it is not covered. */
  sourceCovering(absPath: string, version: string, range: LineRange): CoverageSource | undefined {
    const record = this.records.get(absPath);
    if (record === undefined || record.version !== version) {
      return undefined;
    }
    const overlapping = record.ranges.filter(
      (candidate) => candidate.endLine >= range.startLine && candidate.startLine <= range.endLine,
    );
    if (overlapping.length === 0) {
      return undefined;
    }
    const sorted = [...overlapping].sort(
      (left, right) => left.startLine - right.startLine || left.endLine - right.endLine,
    );
    let cursor = range.startLine;
    for (const candidate of sorted) {
      if (candidate.startLine > cursor) {
        return undefined;
      }
      if (candidate.endLine >= cursor) {
        cursor = candidate.endLine + 1;
      }
      if (cursor > range.endLine) {
        break;
      }
    }
    if (cursor <= range.endLine) {
      return undefined;
    }
    let source: CoverageSource | undefined;
    for (const candidate of overlapping) {
      if (candidate.startLine <= range.endLine && candidate.endLine >= range.endLine) {
        source = candidate.source;
      }
    }
    return source ?? overlapping[overlapping.length - 1]?.source;
  }
}

export function contentVersionOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function lineCountOf(text: string): number {
  const lines = text.split("\n");
  return text.endsWith("\n") && lines.length > 1 ? lines.length - 1 : lines.length;
}

async function snapshotOf(absPath: string): Promise<FileSnapshot | undefined> {
  try {
    const bytes = await readFile(absPath);
    return {
      version: contentVersionOf(bytes),
      totalLines: lineCountOf(bytes.toString("utf8")),
    };
  } catch {
    return undefined;
  }
}

/** The 1-indexed requested range for a plain host read, or undefined for unusual/erroring shapes. */
export function requestedReadRange(
  offset: unknown,
  limit: unknown,
  totalLines: number,
): LineRange | undefined {
  const offsetValid =
    offset === undefined || (typeof offset === "number" && Number.isInteger(offset) && offset >= 1);
  const limitValid =
    limit === undefined || (typeof limit === "number" && Number.isInteger(limit) && limit >= 1);
  if (!offsetValid || !limitValid || totalLines < 1) {
    return undefined;
  }
  const startLine = offset === undefined ? 1 : offset;
  if (startLine > totalLines) {
    return undefined;
  }
  const endLine = limit === undefined ? totalLines : Math.min(startLine + limit - 1, totalLines);
  return endLine < startLine ? undefined : { startLine, endLine };
}

function clampRange(startLine: number, endLine: number, totalLines: number): LineRange | undefined {
  if (
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine ||
    totalLines < 1 ||
    startLine > totalLines
  ) {
    return undefined;
  }
  return { startLine, endLine: Math.min(endLine, totalLines) };
}

export function contextGuardStubText(
  displayPath: string,
  range: LineRange,
  source: CoverageSource,
  version: string,
): string {
  return (
    `read: ${displayPath}:${String(range.startLine)}-${String(range.endLine)} is already in this ` +
    `session's context (unchanged since ${source}; version ${version.slice(0, 8)}); request a ` +
    "different range to see bytes again."
  );
}

const SEARCH_RANGE_PATTERN = /([A-Za-z0-9_.$@+\-/]+):(\d+)-(\d+)/g;
const SEARCH_LINE_PATTERN = /([A-Za-z0-9_.$@+\-/]+):(\d+):/g;

/** Parse rendered search lines: `path:start-end` items and text-mode `path:line:` matches. */
export function parseSearchCoverage(text: string): readonly ParsedSearchRange[] {
  const found: ParsedSearchRange[] = [];
  const seen = new Set<string>();
  const add = (path: string, startLine: number, endLine: number): void => {
    if (path.length === 0 || !Number.isInteger(startLine) || !Number.isInteger(endLine)) {
      return;
    }
    if (startLine < 1 || endLine < startLine) {
      return;
    }
    const key = `${path}\u0000${String(startLine)}\u0000${String(endLine)}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    found.push({ path, startLine, endLine });
  };
  for (const line of text.split(/\r?\n/)) {
    for (const match of line.matchAll(SEARCH_RANGE_PATTERN)) {
      add(match[1] ?? "", Number(match[2]), Number(match[3]));
    }
    for (const match of line.matchAll(SEARCH_LINE_PATTERN)) {
      const lineNumber = Number(match[2]);
      add(match[1] ?? "", lineNumber, lineNumber);
    }
  }
  return found;
}

function basenameOf(word: string): string {
  const slash = word.lastIndexOf("/");
  return slash === -1 ? word : word.slice(slash + 1);
}

/** Tokenize one simple shell command; compound commands, pipes, substitutions and quoting fallbacks yield undefined. */
function tokenizeSimpleCommand(command: string): readonly string[] | undefined {
  const tokens: string[] = [];
  let current = "";
  let hasCurrent = false;
  let quote: "'" | '"' | undefined;
  let escaped = false;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";
    if (escaped) {
      escaped = false;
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
        escaped = true;
      } else if (char === '"') {
        quote = undefined;
      } else {
        current += char;
        hasCurrent = true;
      }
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
    if (
      char === "`" ||
      char === "\n" ||
      char === "\r" ||
      char === ";" ||
      char === "|" ||
      char === "&" ||
      char === "(" ||
      char === ")"
    ) {
      return undefined;
    }
    if (char === "$" && command[index + 1] === "(") {
      return undefined;
    }
    if (/\s/.test(char)) {
      if (hasCurrent) {
        tokens.push(current);
        current = "";
        hasCurrent = false;
      }
      continue;
    }
    current += char;
    hasCurrent = true;
  }
  if (escaped || quote !== undefined) {
    return undefined;
  }
  if (hasCurrent) {
    tokens.push(current);
  }
  return tokens;
}

function positionalArgs(args: readonly string[], withValue: ReadonlySet<string> = new Set()): readonly string[] {
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--") {
      positional.push(...args.slice(index + 1));
      break;
    }
    if (withValue.has(arg)) {
      index += 1;
      continue;
    }
    if (arg.startsWith("-") && arg !== "-") {
      continue;
    }
    positional.push(arg);
  }
  return positional;
}

interface ParsedSed {
  readonly inPlace: boolean;
  readonly file?: string;
  readonly range?: LineRange;
}

function parseSedArgs(args: readonly string[]): ParsedSed {
  let inPlace = false;
  let script: string | undefined;
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--") {
      positional.push(...args.slice(index + 1));
      break;
    }
    if (arg === "--in-place" || arg === "-i" || (arg.startsWith("-i") && !arg.startsWith("--"))) {
      inPlace = true;
      continue;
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
  const file = positional[0];
  let range: LineRange | undefined;
  if (script !== undefined) {
    const match = script.trim().match(/^(\d+)(?:,(\d+))?p$/);
    if (match !== null) {
      const startLine = Number(match[1]);
      const endLine = match[2] === undefined ? startLine : Number(match[2]);
      if (startLine >= 1 && endLine >= startLine) {
        range = { startLine, endLine };
      }
    }
  }
  return {
    inPlace,
    ...(file === undefined ? {} : { file }),
    ...(range === undefined ? {} : { range }),
  };
}

export interface BashReadRange {
  readonly path: string;
  readonly range?: LineRange;
}

export interface BashGuardCommand {
  readonly reads: readonly BashReadRange[];
  readonly writes: readonly string[];
}

/** Parse the simple bash shapes the guard can attribute: cat, non-in-place sed -n, and file writes. */
export function parseBashGuardCommand(command: string): BashGuardCommand | undefined {
  const tokens = tokenizeSimpleCommand(command);
  if (tokens === undefined || tokens.length === 0) {
    return undefined;
  }
  const writes: string[] = [];
  const plain: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    const redirect = token.match(/^(?:\d*)?(>>?)(.*)$/);
    if (redirect !== null) {
      const attached = redirect[2] ?? "";
      const target = attached.length > 0 ? attached : (tokens[index + 1] ?? "");
      if (attached.length === 0) {
        index += 1;
      }
      if (target.length > 0) {
        writes.push(target);
      }
      continue;
    }
    if (token.startsWith("<")) {
      if (token === "<") {
        index += 1;
      }
      continue;
    }
    plain.push(token);
  }
  let index = 0;
  while (index < plain.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(plain[index] ?? "")) {
    index += 1;
  }
  let name = plain[index] === undefined ? undefined : basenameOf(plain[index] ?? "");
  if (name === "command") {
    index += 1;
    while ((plain[index] ?? "").startsWith("-")) {
      index += 1;
    }
    name = plain[index] === undefined ? undefined : basenameOf(plain[index] ?? "");
  }
  if (name === undefined) {
    return writes.length > 0 ? { reads: [], writes } : undefined;
  }
  const args = plain.slice(index + 1);
  const reads: BashReadRange[] = [];
  switch (name) {
    case "cat": {
      const files = positionalArgs(args);
      if (files.length === 1 && files[0] !== undefined) {
        reads.push({ path: files[0] });
      }
      break;
    }
    case "sed": {
      const sed = parseSedArgs(args);
      if (sed.inPlace) {
        if (sed.file !== undefined) {
          writes.push(sed.file);
        }
      } else if (sed.file !== undefined && sed.range !== undefined) {
        reads.push({ path: sed.file, range: sed.range });
      }
      break;
    }
    case "tee": {
      for (const file of positionalArgs(args)) {
        writes.push(file);
      }
      break;
    }
    case "cp":
    case "mv": {
      const files = positionalArgs(args, new Set(["-t", "--target-directory"]));
      if (files.length >= 2) {
        writes.push(files[files.length - 1] ?? "");
      }
      if (name === "mv" && files.length >= 1 && files[0] !== undefined) {
        writes.push(files[0]);
      }
      break;
    }
    case "rm": {
      for (const file of positionalArgs(args)) {
        writes.push(file);
      }
      break;
    }
    case "touch": {
      for (const file of positionalArgs(args, new Set(["-d", "--date", "-r", "--reference", "-t"]))) {
        writes.push(file);
      }
      break;
    }
    default:
      break;
  }
  return { reads, writes: writes.filter((path) => path.length > 0) };
}

function resultContentText(content: readonly unknown[] | undefined): string {
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((block) => {
      const record = block as { type?: unknown; text?: unknown };
      return record.type === "text" && typeof record.text === "string" ? record.text : "";
    })
    .join("");
}

interface ToolResultEventLike {
  readonly toolName: string;
  readonly input?: Record<string, unknown>;
  readonly content?: readonly unknown[];
  readonly details?: unknown;
  readonly isError?: boolean;
}

function eventIsError(event: ToolResultEventLike): boolean {
  return event.isError === true;
}

function bashTruncated(event: ToolResultEventLike): boolean {
  const details = event.details as { truncation?: { truncated?: boolean } } | undefined;
  return details?.truncation?.truncated === true;
}

function hasImageBlock(content: readonly unknown[] | undefined): boolean {
  if (!Array.isArray(content)) {
    return false;
  }
  return content.some((block) => (block as { type?: unknown }).type === "image");
}

async function observeBash(
  provenance: SessionProvenance,
  command: string,
  event: ToolResultEventLike,
  cwd: string,
): Promise<void> {
  const parsed = parseBashGuardCommand(command);
  if (parsed === undefined) {
    return;
  }
  for (const writePath of parsed.writes) {
    const absolute = isAbsolute(writePath) ? resolvePath(writePath) : resolvePath(cwd, writePath);
    provenance.invalidate(absolute);
  }
  if (bashTruncated(event)) {
    return;
  }
  for (const read of parsed.reads) {
    const absolute = isAbsolute(read.path) ? resolvePath(read.path) : resolvePath(cwd, read.path);
    const snapshot = await snapshotOf(absolute);
    if (snapshot === undefined) {
      continue;
    }
    const range =
      read.range === undefined
        ? (clampRange(1, snapshot.totalLines, snapshot.totalLines) ?? undefined)
        : clampRange(read.range.startLine, read.range.endLine, snapshot.totalLines);
    if (range === undefined) {
      continue;
    }
    provenance.record(absolute, snapshot.version, range, "bash");
  }
}

async function observeToolResult(
  provenance: SessionProvenance,
  event: ToolResultEventLike,
  ctx: unknown,
): Promise<void> {
  const cwd = cwdOf(ctx) ?? process.cwd();
  if (event.toolName === "search") {
    if (eventIsError(event)) {
      return;
    }
    const text = resultContentText(event.content);
    for (const match of parseSearchCoverage(text)) {
      const absolute = isAbsolute(match.path) ? resolvePath(match.path) : resolvePath(cwd, match.path);
      const snapshot = await snapshotOf(absolute);
      if (snapshot === undefined) {
        continue;
      }
      const range = clampRange(match.startLine, match.endLine, snapshot.totalLines);
      if (range === undefined) {
        continue;
      }
      provenance.record(absolute, snapshot.version, range, "search");
    }
    return;
  }
  if (event.toolName === "edit" || event.toolName === "write") {
    if (eventIsError(event)) {
      return;
    }
    const path = event.input?.["path"];
    if (typeof path === "string" && path.length > 0) {
      provenance.invalidate(isAbsolute(path) ? resolvePath(path) : resolvePath(cwd, path));
    }
    return;
  }
  if (event.toolName === "bash") {
    if (eventIsError(event)) {
      return;
    }
    const command = event.input?.["command"];
    if (typeof command === "string" && command.length > 0) {
      await observeBash(provenance, command, event, cwd);
    }
  }
}

const HOST_READ_DEFINITION = createReadToolDefinition(process.cwd());
type NativeReadDefinition = ReturnType<typeof createReadToolDefinition>;

/**
 * The same-name `read` wrapper. Every non-elided call delegates to the host's read definition at
 * the call cwd and returns its result unchanged (content, details, structuredContent, errors); only
 * a fully covered unchanged repeat returns the compact stub with a host-compatible text output.
 */
export function createContextGuardReadTool(
  provenance: SessionProvenance = new SessionProvenance(),
): NativeReadDefinition {
  return {
    ...HOST_READ_DEFINITION,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const cwd = cwdOf(ctx) ?? process.cwd();
      const rawPath = params.path;
      const absolute =
        typeof rawPath === "string" && rawPath.length > 0
          ? isAbsolute(rawPath)
            ? resolvePath(rawPath)
            : resolvePath(cwd, rawPath)
          : undefined;
      if (absolute !== undefined && signal?.aborted !== true) {
        const snapshot = await snapshotOf(absolute);
        if (snapshot !== undefined) {
          const record = provenance.snapshot(absolute);
          if (record !== undefined && record.version === snapshot.version) {
            const range = requestedReadRange(params.offset, params.limit, snapshot.totalLines);
            if (range !== undefined) {
              const source = provenance.sourceCovering(absolute, snapshot.version, range);
              if (source !== undefined) {
                const stub = contextGuardStubText(rawPath, range, source, snapshot.version);
                return {
                  content: [{ type: "text" as const, text: stub }],
                  structuredContent: stub,
                } as Awaited<ReturnType<NativeReadDefinition["execute"]>>;
              }
            }
          }
        }
      }
      const native = await createReadToolDefinition(cwd).execute(
        toolCallId,
        params,
        signal,
        onUpdate,
        ctx,
      );
      try {
        if (absolute !== undefined && signal?.aborted !== true && !hasImageBlock(native.content)) {
          const snapshot = await snapshotOf(absolute);
          if (snapshot !== undefined) {
            provenance.ensureVersion(absolute, snapshot.version);
            const range = requestedReadRange(params.offset, params.limit, snapshot.totalLines);
            const details = native.details as ReadToolDetails | undefined;
            const truncated =
              details?.truncation?.truncated === true || details?.truncation?.firstLineExceedsLimit === true;
            if (range !== undefined && !truncated) {
              provenance.record(absolute, snapshot.version, range, "read");
            }
          }
        }
      } catch {
        // Recording is bookkeeping only; a failure there never changes the host read result.
      }
      return native;
    },
  } as NativeReadDefinition;
}

export function contextGuardExtension(pi: ExtensionAPI): void {
  const provenance = new SessionProvenance();
  pi.registerTool(createContextGuardReadTool(provenance));
  pi.on("tool_result", async (event, ctx) => {
    try {
      await observeToolResult(provenance, event as unknown as ToolResultEventLike, ctx);
    } catch {
      // The observer is strictly side-channel: it never alters or errors a tool result.
    }
    return undefined;
  });
}

export default contextGuardExtension;
