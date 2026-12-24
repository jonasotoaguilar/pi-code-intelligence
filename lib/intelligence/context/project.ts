/**
 * Project / Change Context provider (Context Engine P2 / T14, S8 with S1–S5).
 *
 * Two read-only halves:
 *
 * 1. Git change context through the injected `CommandRunner` port
 *    (`createProjectContextProvider(runner)`): recent commit log, diff summary
 *    (name-status + numstat, optional bounded patch), blame, and a co-change
 *    signal computed from bounded `git log --name-only` history. Every call uses
 *    an explicit argv array, an explicit cwd (the workspace root), a timeout and
 *    `GIT_OPTIONAL_LOCKS=0` (plus terminal-prompt/system-attr suppression); there
 *    is no shell, no network and no mutation path. Refs and paths are validated
 *    before git runs, diffs pass `--no-ext-diff --no-textconv` so repository
 *    config cannot execute an external diff driver, and pathspecs are literal.
 *    Output is capped before the call (`maxOutputBytes`) and after it (counts,
 *    files and bytes are sliced with the violated limit named). Working-tree diff
 *    with no ref is `git diff HEAD`; a single ref diffs the worktree against it;
 *    `fromRef`/`toRef` form a two-dot range.
 *
 * 2. Scoped project rules/docs discovery: root `AGENTS.md`, `CLAUDE.md`, `README.md`,
 *    `.github/muse-instructions.md` (dotfile, opt-in only), `docs/adrs/*.md`,
 *    Markdown under `docs/rules/`, `docs/skills/` and top-level `docs/*.md`,
 *    `SKILL.md` files under `skills/`, plus nested `AGENTS.md`/`CLAUDE.md` rule
 *    files found by a bounded whole-root walk (`maxNestedRuleDepth`, default 4,
 *    sharing the scan-entry budget; beyond the cap a named
 *    `max-nested-rule-depth:<n>` limit is reported). Dotfile/dot-directory entries are skipped
 *    unless `includeDotfiles` is set explicitly. Candidates must pass the shared
 *    `resolveReadablePath` scope guard inside `authorizedScope.readRoots`,
 *    symlinks are refused rather than followed, sensitive file names
 *    (`isSensitiveFile`) are skipped unread, and excerpts are byte/count capped
 *    with the SHA-256 of the full (capped-size) file attached. Nothing here
 *    scans content for secrets heuristically: refused names are never opened.
 *
 * Outcomes are a local discriminated union mirroring `contracts/evidence.ts`
 * `Outcome<T>` plus `not-a-git-repo`, `command-failure`, `invalid` and
 * `truncated`, because those distinctions are the point of this provider. No
 * method throws for an ordinary failure and none guesses at unparseable output:
 * malformed records are counted in `limits` and dropped.
 *
 * The semantic helper at the bottom only classifies `SyntaxFileFacts` pairs the
 * caller already extracted through CIE; it never parses files itself.
 */

import { lstat, readFile, readdir } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";

import type { DenialReason } from "../../../contracts/evidence.ts";
import type { CommandRunner } from "../../../contracts/ports.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import { isTestPath } from "../../code-intelligence/query.ts";
import type { SyntaxFileFacts } from "../../code-intelligence/syntax.ts";
import { sha256Hex } from "../../storage/hash.ts";
import { comparePaths, isIgnoredDirectory } from "../../providers/knowledge/policy.ts";
import { resolveReadablePath } from "../../workspace/scope.ts";
import { isSensitiveFile } from "../../workspace/sensitive.ts";
import { isDecodableText } from "../../workspace/source.ts";

// ---------------------------------------------------------------------------
// Outcomes and limits
// ---------------------------------------------------------------------------

export type ProjectFailureOutcome =
  | { readonly status: "not-a-git-repo"; readonly detail: string }
  | { readonly status: "command-failure"; readonly detail: string; readonly exitCode: number | null; readonly stderr: string }
  | { readonly status: "invalid"; readonly detail: string }
  | { readonly status: "denied"; readonly reason: DenialReason; readonly detail: string }
  | { readonly status: "timeout"; readonly deadlineMs: number }
  | { readonly status: "cancelled" };

export type ProjectContextOutcome<T> =
  | { readonly status: "ok"; readonly value: T }
  | { readonly status: "partial"; readonly value: T; readonly limits: readonly string[] }
  | { readonly status: "truncated"; readonly value: T; readonly limits: readonly string[] }
  | { readonly status: "no-matches"; readonly value: T }
  | ProjectFailureOutcome;

const GIT_ENV: Readonly<Record<string, string>> = {
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  GIT_ATTR_NOSYSTEM: "1",
};

const DEFAULT_TIMEOUT_MS = 5_000;
const HARD_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1_048_576;
const HARD_MAX_OUTPUT_BYTES = 8_388_608;

/** Validate a caller count: non-positive/non-integer is invalid; over-cap clamps with a named limit. */
function boundedCount(
  requested: number | undefined,
  fallback: number,
  hardMax: number,
  name: string,
  limits: string[],
): number | undefined {
  if (requested === undefined) return fallback;
  if (!Number.isInteger(requested) || requested < 1) return undefined;
  if (requested > hardMax) {
    limits.push(`${name}:${hardMax}`);
    return hardMax;
  }
  return requested;
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** Cut text at a byte cap; a character split by the cut loses its U+FFFD tail. */
function capTextBytes(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) return text;
  const cut = Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8");
  return cut.endsWith("\uFFFD") ? cut.slice(0, -1) : cut;
}

function isInsideDir(parent: string, target: string): boolean {
  const candidate = relative(parent, target);
  return candidate === "" || (!candidate.startsWith("..") && !isAbsolute(candidate));
}

// ---------------------------------------------------------------------------
// Git path quoting (git C-style quoting, incl. octal UTF-8 bytes)
// ---------------------------------------------------------------------------

/**
 * Undo git's path quoting. Unquoted text returns as-is (a trailing quote is
 * malformed). Quoted text decodes `\"`, `\\`, `\t`, `\n`, `\a`, `\b`, `\f`,
 * `\r`, `\v` and octal byte escapes (the mechanism `core.quotePath` uses for
 * non-ASCII), then decodes the byte string as UTF-8. Anything else is refused
 * (`undefined`), never guessed.
 */
export function unquoteGitPath(raw: string): string | undefined {
  if (!raw.startsWith('"')) {
    return raw.endsWith('"') ? undefined : raw;
  }
  if (raw.length < 2 || !raw.endsWith('"')) return undefined;
  const body = raw.slice(1, -1);
  const bytes: number[] = [];
  const pushText = (value: string): void => {
    for (const byte of Buffer.from(value, "utf8")) bytes.push(byte);
  };
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index] as string;
    if (char !== "\\") {
      pushText(char);
      continue;
    }
    const escape = body[index + 1];
    if (escape === undefined) return undefined;
    if (escape >= "0" && escape <= "7") {
      let digits = escape;
      let next = index + 2;
      while (digits.length < 3 && next < body.length) {
        const digit = body[next] as string;
        if (digit < "0" || digit > "7") break;
        digits += digit;
        next += 1;
      }
      const value = Number.parseInt(digits, 8);
      if (value > 255) return undefined;
      bytes.push(value);
      index = next - 1;
      continue;
    }
    index += 1;
    switch (escape) {
      case '"': pushText('"'); break;
      case "\\": pushText("\\"); break;
      case "t": pushText("\t"); break;
      case "n": pushText("\n"); break;
      case "a": pushText("\a"); break;
      case "b": pushText("\b"); break;
      case "f": pushText("\f"); break;
      case "r": pushText("\r"); break;
      case "v": pushText("\v"); break;
      default: return undefined;
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

// ---------------------------------------------------------------------------
// Shared git runner plumbing
// ---------------------------------------------------------------------------

interface GitRunOptions {
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
}

type GitRun =
  | {
      readonly state: "ok";
      readonly stdout: string;
      readonly truncated: boolean;
      readonly limits: readonly string[];
      readonly maxOutputBytes: number;
    }
  | { readonly state: "failed"; readonly failure: ProjectFailureOutcome; readonly stderr: string };

function effectiveTimeoutMs(ctx: RequestContext, requested: number | undefined): number | undefined {
  if (requested !== undefined && (!Number.isFinite(requested) || requested < 1)) return undefined;
  const cap = Math.min(ctx.deadlineMs, HARD_TIMEOUT_MS);
  return Math.min(requested ?? DEFAULT_TIMEOUT_MS, cap);
}

class GitRunner {
  private readonly runner: CommandRunner;
  private readonly ctx: RequestContext;

  constructor(runner: CommandRunner, ctx: RequestContext) {
    this.runner = runner;
    this.ctx = ctx;
  }

  private async scopeCheck(): Promise<ProjectFailureOutcome | undefined> {
    if (this.ctx.signal.aborted) return { status: "cancelled" };
    if (this.ctx.authorizedScope.readRoots.length === 0) {
      return { status: "denied", reason: "unknown-scope", detail: "no authorized read roots for this call" };
    }
    const guarded = await resolveReadablePath(this.ctx.authorizedScope, this.ctx.workspace, ".");
    if (guarded.status === "allowed") return undefined;
    // A read root nested inside the workspace still scopes the checkout's git
    // metadata read; the git cwd remains the workspace root either way.
    const root = resolve(this.ctx.workspace.root);
    const nested = this.ctx.authorizedScope.readRoots.some((candidate) =>
      isInsideDir(root, resolve(root, candidate)),
    );
    if (nested) return undefined;
    return { status: "denied", reason: guarded.reason, detail: guarded.detail };
  }

  async run(args: readonly string[], options: GitRunOptions = {}): Promise<GitRun> {
    const denied = await this.scopeCheck();
    if (denied !== undefined) {
      return { state: "failed", failure: denied, stderr: "" };
    }
    const signal = options.signal ?? this.ctx.signal;
    if (signal.aborted) {
      return { state: "failed", failure: { status: "cancelled" }, stderr: "" };
    }
    const timeoutMs = effectiveTimeoutMs(this.ctx, options.timeoutMs);
    if (timeoutMs === undefined) {
      return {
        state: "failed",
        failure: { status: "invalid", detail: "timeoutMs must be a positive number" },
        stderr: "",
      };
    }
    const limits: string[] = [];
    let maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    if (maxOutputBytes > HARD_MAX_OUTPUT_BYTES) {
      limits.push(`max-output-bytes:${HARD_MAX_OUTPUT_BYTES}`);
      maxOutputBytes = HARD_MAX_OUTPUT_BYTES;
    }
    if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1) {
      return { state: "failed", failure: { status: "invalid", detail: "maxOutputBytes must be a positive integer" }, stderr: "" };
    }

    const result = await this.runner.run("git", {
      args: [...args],
      cwd: this.ctx.workspace.root,
      timeoutMs,
      maxOutputBytes,
      env: GIT_ENV,
      signal,
    });

    if (result.cancelled) {
      return { state: "failed", failure: { status: "cancelled" }, stderr: result.stderr };
    }
    if (result.timedOut) {
      return { state: "failed", failure: { status: "timeout", deadlineMs: timeoutMs }, stderr: result.stderr };
    }
    if (result.spawnErrorCode !== undefined) {
      return {
        state: "failed",
        failure: {
          status: "command-failure",
          detail: `git could not be started (${result.spawnErrorCode})`,
          exitCode: result.exitCode,
          stderr: capTextBytes(result.stderr, 500),
        },
        stderr: result.stderr,
      };
    }
    if (result.exitCode !== 0) {
      const stderr = capTextBytes(result.stderr, 500);
      if (/not a git repository/i.test(result.stderr)) {
        return {
          state: "failed",
          failure: { status: "not-a-git-repo", detail: capTextBytes(result.stderr.trim(), 500) },
          stderr: result.stderr,
        };
      }
      return {
        state: "failed",
        failure: {
          status: "command-failure",
          detail: capTextBytes(result.stderr.trim(), 500) || `git exited with code ${result.exitCode}`,
          exitCode: result.exitCode,
          stderr,
        },
        stderr: result.stderr,
      };
    }
    let truncated = result.truncated;
    let stdout = result.stdout;
    if (byteLength(stdout) > maxOutputBytes) {
      truncated = true;
      stdout = capTextBytes(stdout, maxOutputBytes);
    }
    return { state: "ok", stdout, truncated, limits, maxOutputBytes };
  }
}

/** Ref whitelist: the characters git revision syntax needs, nothing shell-shaped. */
export function isSafeRef(ref: string): boolean {
  if (ref.length === 0 || ref.length > 200) return false;
  if (ref.startsWith("-") || ref.includes("..") || ref.includes("//")) return false;
  if (ref.endsWith("/") || ref.endsWith(".")) return false;
  return /^[A-Za-z0-9._\-/@{}^~]+$/.test(ref);
}

/** Repo-relative literal path: no escape, no absolute/drive form, no leading dash or pathspec magic. */
export function validateRepoPath(path: string): string | undefined {
  if (path.length === 0 || path.length > 4096) return undefined;
  if (/[\u0000-\u001f\u007f]/.test(path)) return undefined;
  if (isAbsolute(path) || path.startsWith("\\") || /^[A-Za-z]:/.test(path)) return undefined;
  if (path.startsWith("-") || path.startsWith(":")) return undefined;
  const normalized = path.startsWith("./") ? path.slice(2) : path;
  if (normalized === "" || normalized.split("/").includes("..")) return undefined;
  return normalized;
}

/** Aliases for the change-context comparison engine (T4); same validators, no second copy. */
export const isSafeRefForChangeContext = isSafeRef;
export const validateRepoPathForChangeContext = validateRepoPath;

function invalid(detail: string): ProjectFailureOutcome {
  return { status: "invalid", detail };
}

// ---------------------------------------------------------------------------
// Recent commit log
// ---------------------------------------------------------------------------

export interface CommitSummary {
  readonly hash: string;
  readonly shortHash: string;
  readonly authorName: string;
  readonly authorDate: string;
  readonly subject: string;
  /** Present only when `includeFiles` was requested. */
  readonly files?: readonly string[];
}

export interface RecentCommitsValue {
  readonly commits: readonly CommitSummary[];
}

export interface GitLogOptions {
  readonly maxCommits?: number;
  readonly maxFilesPerCommit?: number;
  readonly includeFiles?: boolean;
  readonly ref?: string;
  readonly paths?: readonly string[];
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
}

const LOG_FORMAT = "%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1e";
const HASH_RE = /^[0-9a-f]{7,64}$/i;

export interface ParsedLog {
  readonly commits: readonly CommitSummary[];
  readonly limits: readonly string[];
}

/**
 * Parse `git log --format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1e --name-only` output:
 * records split on `\x1e`, the first line of each record is the five
 * `\x1f`-separated header fields, remaining non-blank lines are the files.
 * Malformed records/files are dropped and counted, never guessed.
 */
export function parseGitLogOutput(
  text: string,
  options: {
    readonly includeFiles?: boolean;
    readonly maxCommits?: number;
    readonly maxFilesPerCommit?: number;
  } = {},
): ParsedLog {
  const limits: string[] = [];
  const includeFiles = options.includeFiles ?? true;
  const maxCommits = options.maxCommits ?? 20;
  const maxFilesPerCommit = options.maxFilesPerCommit ?? 50;
  let malformed = 0;
  const commits: CommitSummary[] = [];
  // The format's trailing %x1e precedes the --name-only file list, so each
  // segment between separators is: [previous commit's files..., next header].
  // The final segment holds only the last commit's files.
  interface Pending {
    fields: string[];
    files: string[];
  }
  let pending: Pending | undefined;
  const flush = (): void => {
    if (pending === undefined) return;
    let { files } = pending;
    if (files.length > maxFilesPerCommit) {
      limits.push(`max-files-per-commit:${maxFilesPerCommit}`);
      files = files.slice(0, maxFilesPerCommit);
    }
    const fields = pending.fields;
    commits.push({
      hash: fields[0] as string,
      shortHash: fields[1] as string,
      authorName: fields[2] as string,
      authorDate: fields[3] as string,
      subject: fields[4] as string,
      ...(includeFiles ? { files } : {}),
    });
    pending = undefined;
  };
  const isHeaderLine = (line: string): boolean => {
    const fields = line.split("\x1f");
    return fields.length === 5 && HASH_RE.test(fields[0] ?? "");
  };
  for (const segment of text.split("\x1e")) {
    for (const line of segment.split("\n")) {
      if (line === "") continue;
      if (isHeaderLine(line)) {
        flush();
        pending = { fields: line.split("\x1f"), files: [] };
        continue;
      }
      if (line.includes("\x1f")) {
        malformed += 1;
        continue;
      }
      if (pending === undefined) {
        malformed += 1;
        continue;
      }
      if (!includeFiles) continue;
      const path = unquoteGitPath(line);
      if (path === undefined) {
        malformed += 1;
        continue;
      }
      pending.files.push(path);
    }
  }
  flush();
  if (commits.length > maxCommits) {
    limits.push(`max-commits:${maxCommits}`);
    commits.length = maxCommits;
  }
  if (malformed > 0) limits.push(`malformed-records:${malformed}`);
  return { commits, limits };
}

// ---------------------------------------------------------------------------
// Diff summary
// ---------------------------------------------------------------------------

export type ChangedFileStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "copied"
  | "typechange"
  | "unmerged"
  | "unknown";

export interface ChangedFile {
  readonly path: string;
  readonly status: ChangedFileStatus;
  readonly rawStatus: string;
  readonly previousPath?: string;
  readonly additions?: number;
  readonly deletions?: number;
  /** True when numstat reported `-`/`-` (binary); absent when numstat unknown. */
  readonly binary?: boolean;
}

export interface DiffSummaryValue {
  readonly files: readonly ChangedFile[];
  readonly patch?: string;
  readonly patchTruncated: boolean;
}

export interface GitDiffOptions {
  /** Single ref to diff the worktree against; defaults to `HEAD` (worktree). */
  readonly ref?: string;
  readonly fromRef?: string;
  readonly toRef?: string;
  /** Accepted alias for the single-ref/worktree form. */
  readonly worktree?: boolean;
  readonly paths?: readonly string[];
  readonly includeNumstat?: boolean;
  readonly includePatch?: boolean;
  readonly maxPatchBytes?: number;
  readonly maxFiles?: number;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
}

const STATUS_BY_CHAR: Readonly<Record<string, ChangedFileStatus>> = {
  A: "added",
  M: "modified",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "typechange",
  U: "unmerged",
};

/** Parse `git diff --name-status -z`: status token, then path (two path tokens for R/C). */
export function parseNameStatusZ(text: string): { readonly files: readonly ChangedFile[]; readonly malformed: number } {
  const tokens = text.split("\x00");
  const files: ChangedFile[] = [];
  let malformed = 0;
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    index += 1;
    if (token === "") continue;
    const match = /^([A-Z])(\d*)$/.exec(token);
    if (match === null) {
      malformed += 1;
      continue;
    }
    const rawStatus = token;
    const code = match[1] as string;
    const status = STATUS_BY_CHAR[code] ?? "unknown";
    if (code === "R" || code === "C") {
      const previousRaw = tokens[index];
      const currentRaw = tokens[index + 1];
      index += 2;
      const previousPath = previousRaw === undefined ? undefined : unquoteGitPath(previousRaw);
      const path = currentRaw === undefined ? undefined : unquoteGitPath(currentRaw);
      if (previousPath === undefined || path === undefined) {
        malformed += 1;
        continue;
      }
      files.push({ path, status, rawStatus, previousPath });
      continue;
    }
    const rawPath = tokens[index];
    index += 1;
    const path = rawPath === undefined ? undefined : unquoteGitPath(rawPath);
    if (path === undefined) {
      malformed += 1;
      continue;
    }
    files.push({ path, status, rawStatus });
  }
  return { files, malformed };
}

interface NumstatEntry {
  readonly additions?: number;
  readonly deletions?: number;
  readonly binary?: boolean;
}

/** Parse `git diff --numstat -z` keyed by (new) path; renames carry an empty path field then old,new tokens. */
export function parseNumstatZ(text: string): { readonly byPath: ReadonlyMap<string, NumstatEntry>; readonly malformed: number } {
  const tokens = text.split("\x00");
  const byPath = new Map<string, NumstatEntry>();
  let malformed = 0;
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    index += 1;
    if (token === "") continue;
    const parts = token.split("\t");
    if (parts.length !== 3) {
      malformed += 1;
      continue;
    }
    const [addRaw, delRaw, pathRaw] = parts as [string, string, string];
    const binary = addRaw === "-" && delRaw === "-";
    const additions = binary ? undefined : Number.parseInt(addRaw, 10);
    const deletions = binary ? undefined : Number.parseInt(delRaw, 10);
    if (!binary && (!Number.isSafeInteger(additions) || !Number.isSafeInteger(deletions))) {
      malformed += 1;
      continue;
    }
    let path = unquoteGitPath(pathRaw);
    if (pathRaw === "") {
      const previousRaw = tokens[index];
      const currentRaw = tokens[index + 1];
      index += 2;
      void previousRaw;
      path = currentRaw === undefined ? undefined : unquoteGitPath(currentRaw);
    }
    if (path === undefined) {
      malformed += 1;
      continue;
    }
    byPath.set(path, {
      ...(binary ? { binary: true } : { additions, deletions }),
    });
  }
  return { byPath, malformed };
}

// ---------------------------------------------------------------------------
// Blame
// ---------------------------------------------------------------------------

export interface BlameLine {
  readonly line: number;
  readonly commit: string;
  readonly author?: string;
  /** ISO-8601 derived from porcelain `author-time`; absent when unparseable. */
  readonly authorDate?: string;
  readonly summary?: string;
  readonly content: string;
  readonly boundary?: boolean;
}

export interface BlameValue {
  readonly path: string;
  readonly lines: readonly BlameLine[];
}

export interface GitBlameOptions {
  readonly path: string;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly maxLines?: number;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
}

/** Parse `git blame --line-porcelain` defensively; incomplete trailing blocks are dropped. */
export function parseBlamePorcelain(text: string, maxLines: number): { readonly lines: readonly BlameLine[]; readonly limits: readonly string[] } {
  const limits: string[] = [];
  const lines: BlameLine[] = [];
  let current:
    | {
        commit: string;
        finalLine: number;
        remaining: number;
        author?: string;
        authorTime?: number;
        summary?: string;
        boundary?: boolean;
      }
    | undefined;
  let nextFinalLine: number | undefined;
  for (const rawLine of text.split("\n")) {
    if (rawLine.startsWith("\t")) {
      if (current !== undefined) {
        lines.push({
          line: nextFinalLine ?? current.finalLine,
          commit: current.commit,
          ...(current.author === undefined ? {} : { author: current.author }),
          ...(current.authorTime === undefined
            ? {}
            : { authorDate: new Date(current.authorTime * 1000).toISOString() }),
          ...(current.summary === undefined ? {} : { summary: current.summary }),
          content: rawLine.slice(1),
          ...(current.boundary === true ? { boundary: true } : {}),
        });
        nextFinalLine = (nextFinalLine ?? current.finalLine) + 1;
        current = current.remaining > 1 ? { ...current, remaining: current.remaining - 1 } : undefined;
        if (current === undefined) nextFinalLine = undefined;
      }
      continue;
    }
    nextFinalLine = undefined;
    const header = /^(\^?)([0-9a-f]{7,64}) (\d+) (\d+) (\d+)$/.exec(rawLine);
    if (header !== null) {
      current = {
        commit: header[2] as string,
        finalLine: Number.parseInt(header[4] as string, 10),
        remaining: Math.max(1, Number.parseInt(header[5] as string, 10)),
        ...(header[1] === "^" ? { boundary: true } : {}),
      };
      continue;
    }
    if (rawLine === "boundary") {
      if (current !== undefined) current = { ...current, boundary: true };
      continue;
    }
    const space = rawLine.indexOf(" ");
    if (space === -1 || current === undefined) continue;
    const key = rawLine.slice(0, space);
    const value = rawLine.slice(space + 1);
    if (key === "author") current = { ...current, author: value };
    else if (key === "author-time") {
      const parsed = Number.parseInt(value, 10);
      if (Number.isSafeInteger(parsed)) current = { ...current, authorTime: parsed };
    } else if (key === "summary") current = { ...current, summary: value };
  }
  if (lines.length > maxLines) {
    limits.push(`max-blame-lines:${maxLines}`);
    lines.length = maxLines;
  }
  return { lines, limits };
}

// ---------------------------------------------------------------------------
// Co-change
// ---------------------------------------------------------------------------

export interface CoChangePartner {
  readonly path: string;
  readonly count: number;
  readonly lastSeenCommit: string;
}

export interface CoChangePair {
  readonly path: string;
  readonly partner: string;
  readonly count: number;
  readonly lastSeenCommit: string;
}

export interface CoChangeValue {
  readonly targetPath?: string;
  readonly commitsScanned: number;
  readonly targetCommits: number;
  readonly partners: readonly CoChangePartner[];
  /** Present only when no target was given (top pairs instead of partners). */
  readonly pairs?: readonly CoChangePair[];
}

export interface GitCoChangeOptions {
  readonly targetPath?: string;
  readonly maxCommits?: number;
  readonly maxPartners?: number;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
}

interface ParsedHistoryCommit {
  readonly hash: string;
  readonly files: readonly string[];
}

/** Parse `git log -z --format=%x1e%H --name-only`: NUL tokens, commit markers start with `\x1e`. */
export function parseNameOnlyZLog(text: string): { readonly commits: readonly ParsedHistoryCommit[]; readonly limits: readonly string[] } {
  const limits: string[] = [];
  const commits: ParsedHistoryCommit[] = [];
  let malformed = 0;
  let current: { hash: string; files: string[] } | undefined;
  const flush = (): void => {
    if (current !== undefined) commits.push({ hash: current.hash, files: current.files });
    current = undefined;
  };
  for (const rawToken of text.split("\x00")) {
    if (rawToken.startsWith("\x1e")) {
      flush();
      const hash = rawToken.slice(1).trim();
      if (!HASH_RE.test(hash)) {
        malformed += 1;
        current = undefined;
        continue;
      }
      current = { hash, files: [] };
      continue;
    }
    if (current === undefined) continue;
    const file = rawToken.startsWith("\n") ? rawToken.slice(1) : rawToken;
    if (file === "") continue;
    const path = unquoteGitPath(file);
    if (path === undefined) {
      malformed += 1;
      continue;
    }
    current.files.push(path);
  }
  flush();
  if (malformed > 0) limits.push(`malformed-records:${malformed}`);
  return { commits, limits };
}

// ---------------------------------------------------------------------------
// Project rules / docs discovery
// ---------------------------------------------------------------------------

export type ProjectDocKind = "project-rules" | "adr" | "readme" | "skill" | "docs";

export interface ProjectDoc {
  readonly relativePath: string;
  readonly kind: ProjectDocKind;
  readonly sizeBytes: number;
  /** SHA-256 of the full file bytes (files over the size cap are skipped, not hashed). */
  readonly contentHash: string;
  readonly excerpt: string;
  readonly excerptTruncated: boolean;
}

export interface ProjectRulesValue {
  readonly items: readonly ProjectDoc[];
  readonly unresolved: readonly string[];
}

export interface ProjectRulesOptions {
  /** Dotfile entries (e.g. `.github/muse-instructions.md`) load only when true. */
  readonly includeDotfiles?: boolean;
  /**
   * Bounded depth (directory levels below a read root) for nested rule-file
   * discovery (`AGENTS.md`/`CLAUDE.md` outside the root). Beyond the cap the
   * walk stops with a named `max-nested-rule-depth:<n>` limit. Default 4, hard cap 8.
   */
  readonly maxNestedRuleDepth?: number;
  readonly maxFiles?: number;
  readonly maxScanEntries?: number;
  readonly maxFileBytes?: number;
  readonly maxExcerptBytes?: number;
  readonly maxTotalExcerptBytes?: number;
}

const DOC_EXT = ".md";

export interface ProjectContextProvider {
  recentCommits(ctx: RequestContext, options?: GitLogOptions): Promise<ProjectContextOutcome<RecentCommitsValue>>;
  diffSummary(ctx: RequestContext, options?: GitDiffOptions): Promise<ProjectContextOutcome<DiffSummaryValue>>;
  blame(ctx: RequestContext, options: GitBlameOptions): Promise<ProjectContextOutcome<BlameValue>>;
  coChange(ctx: RequestContext, options?: GitCoChangeOptions): Promise<ProjectContextOutcome<CoChangeValue>>;
  discoverProjectRules(ctx: RequestContext, options?: ProjectRulesOptions): Promise<ProjectContextOutcome<ProjectRulesValue>>;
}

export function createProjectContextProvider(runner: CommandRunner): ProjectContextProvider {
  return {
    async recentCommits(ctx, options = {}) {
      const limits: string[] = [];
      const maxCommits = boundedCount(options.maxCommits, 20, 500, "max-commits", limits);
      const maxFilesPerCommit = boundedCount(options.maxFilesPerCommit, 50, 1000, "max-files-per-commit", limits);
      if (maxCommits === undefined || maxFilesPerCommit === undefined) {
        return invalid("maxCommits and maxFilesPerCommit must be positive integers");
      }
      const ref = options.ref ?? "HEAD";
      if (!isSafeRef(ref)) return invalid(`unsafe ref: ${JSON.stringify(ref)}`);
      const paths: string[] = [];
      for (const candidate of options.paths ?? []) {
        const path = validateRepoPath(candidate);
        if (path === undefined) return invalid(`unsafe path: ${JSON.stringify(candidate)}`);
        paths.push(path);
      }
      const includeFiles = options.includeFiles ?? true;
      const args: string[] = ["log", `--max-count=${maxCommits}`, `--format=${LOG_FORMAT}`];
      if (includeFiles) args.push("--name-only");
      args.push(ref);
      if (paths.length > 0) args.push("--", ...paths);

      const git = new GitRunner(runner, ctx);
      const run = await git.run(args, options);
      if (run.state === "failed") {
        // An unborn HEAD is an empty history, not a failure to guess around.
        if (
          run.failure.status === "command-failure" &&
          /does not have any commits yet|ambiguous argument 'HEAD'|unknown revision or path/i.test(run.failure.detail)
        ) {
          return { status: "no-matches", value: { commits: [] } };
        }
        return run.failure;
      }
      const parsed = parseGitLogOutput(run.stdout, { includeFiles, maxCommits, maxFilesPerCommit });
      const allLimits = [...limits, ...parsed.limits, ...run.limits];
      const value: RecentCommitsValue = { commits: parsed.commits };
      if (run.truncated) return { status: "truncated", value, limits: [...allLimits, `max-output-bytes:${run.maxOutputBytes}`, "truncated:max-output-bytes"] };
      if (parsed.commits.length === 0) return { status: "no-matches", value };
      if (allLimits.length > 0) return { status: "partial", value, limits: allLimits };
      return { status: "ok", value };
    },

    async diffSummary(ctx, options = {}) {
      const limits: string[] = [];
      const maxFiles = boundedCount(options.maxFiles, 200, 2000, "max-files", limits);
      const maxPatchBytes = boundedCount(options.maxPatchBytes, 8192, 65536, "max-patch-bytes", limits);
      if (maxFiles === undefined || maxPatchBytes === undefined) {
        return invalid("maxFiles and maxPatchBytes must be positive integers");
      }
      let refArg = "HEAD";
      if (options.fromRef !== undefined || options.toRef !== undefined) {
        if (options.fromRef === undefined || options.toRef === undefined) {
          return invalid("fromRef and toRef must be given together");
        }
        if (!isSafeRef(options.fromRef) || !isSafeRef(options.toRef)) return invalid("unsafe fromRef/toRef");
        refArg = `${options.fromRef}..${options.toRef}`;
      } else if (options.ref !== undefined) {
        if (!isSafeRef(options.ref)) return invalid(`unsafe ref: ${JSON.stringify(options.ref)}`);
        refArg = options.ref;
      }
      // `worktree: true` (and the no-ref default) is exactly refArg "HEAD" above.
      void options.worktree;
      const paths: string[] = [];
      for (const candidate of options.paths ?? []) {
        const path = validateRepoPath(candidate);
        if (path === undefined) return invalid(`unsafe path: ${JSON.stringify(candidate)}`);
        paths.push(path);
      }
      const tail: string[] = paths.length > 0 ? ["--", ...paths] : [];
      const baseFlags = ["--no-ext-diff", "--no-textconv", "-M"];
      const git = new GitRunner(runner, ctx);

      const nameRun = await git.run(
        ["--literal-pathspecs", "diff", ...baseFlags, "--name-status", "-z", refArg, ...tail],
        options,
      );
      if (nameRun.state === "failed") return nameRun.failure;

      const parsedStatus = parseNameStatusZ(nameRun.stdout);
      let files: ChangedFile[] = [...parsedStatus.files];
      if (parsedStatus.malformed > 0) limits.push(`malformed-records:${parsedStatus.malformed}`);

      let numstatLimit: string | undefined;
      if (options.includeNumstat ?? true) {
        const numRun = await git.run(
          ["--literal-pathspecs", "diff", ...baseFlags, "--numstat", "-z", refArg, ...tail],
          options,
        );
        if (numRun.state === "ok") {
          const parsedNum = parseNumstatZ(numRun.stdout);
          if (parsedNum.malformed > 0) limits.push(`malformed-records:${parsedNum.malformed}`);
          files = files.map((file) => {
            const entry = parsedNum.byPath.get(file.path);
            if (entry === undefined) return file;
            return {
              ...file,
              ...(entry.binary === true ? { binary: true } : { additions: entry.additions, deletions: entry.deletions }),
            };
          });
          const known = new Set(files.map((file) => file.path));
          for (const [path, entry] of parsedNum.byPath) {
            if (!known.has(path)) {
              files.push({
                path,
                status: "unknown",
                rawStatus: "?",
                ...(entry.binary === true ? { binary: true } : { additions: entry.additions, deletions: entry.deletions }),
              });
            }
          }
          if (numRun.truncated) limits.push("truncated:numstat-max-output-bytes");
        } else {
          numstatLimit = "numstat-unavailable";
        }
      }

      let patch: string | undefined;
      let patchTruncated = false;
      if (options.includePatch === true) {
        const patchRun = await git.run(
          ["--literal-pathspecs", "diff", ...baseFlags, "--patch", refArg, ...tail],
          { ...options, maxOutputBytes: Math.max(maxPatchBytes, HARD_MAX_OUTPUT_BYTES - 1) },
        );
        if (patchRun.state === "ok") {
          patchTruncated = patchRun.truncated || byteLength(patchRun.stdout) > maxPatchBytes;
          patch = capTextBytes(patchRun.stdout, maxPatchBytes);
          if (patchTruncated) limits.push(`max-patch-bytes:${maxPatchBytes}`);
        } else {
          limits.push("patch-unavailable");
        }
      }
      if (numstatLimit !== undefined) limits.push(numstatLimit);

      if (files.length > maxFiles) {
        limits.push(`max-files:${maxFiles}`);
        files = files.slice(0, maxFiles);
      }
      const value: DiffSummaryValue = {
        files,
        ...(patch === undefined ? {} : { patch }),
        patchTruncated,
      };
      const truncated = nameRun.truncated;
      if (files.length === 0 && patch === undefined) return { status: "no-matches", value };
      if (truncated) return { status: "truncated", value, limits: [...limits, `max-output-bytes:${nameRun.maxOutputBytes}`, "truncated:max-output-bytes"] };
      if (limits.length > 0) return { status: "partial", value, limits };
      return { status: "ok", value };
    },

    async blame(ctx, options) {
      const limits: string[] = [];
      const path = validateRepoPath(options.path);
      if (path === undefined) return invalid(`unsafe path: ${JSON.stringify(options.path)}`);
      const maxLines = boundedCount(options.maxLines, 200, 1000, "max-blame-lines", limits);
      if (maxLines === undefined) return invalid("maxLines must be a positive integer");
      const startLine = options.startLine ?? 1;
      if (!Number.isInteger(startLine) || startLine < 1) return invalid("startLine must be a positive integer");
      let endLine = options.endLine ?? startLine + maxLines - 1;
      if (!Number.isInteger(endLine) || endLine < startLine) return invalid("endLine must be >= startLine");
      if (endLine - startLine + 1 > maxLines) {
        limits.push(`max-blame-lines:${maxLines}`);
        endLine = startLine + maxLines - 1;
      }

      const git = new GitRunner(runner, ctx);
      const run = await git.run(
        ["--literal-pathspecs", "blame", "--line-porcelain", "-L", `${startLine},${endLine}`, "--", path],
        options,
      );
      if (run.state === "failed") return run.failure;
      const parsed = parseBlamePorcelain(run.stdout, maxLines);
      const allLimits = [...limits, ...parsed.limits];
      const value: BlameValue = { path, lines: parsed.lines };
      if (run.truncated) return { status: "truncated", value, limits: [...allLimits, `max-output-bytes:${run.maxOutputBytes}`, "truncated:max-output-bytes"] };
      if (parsed.lines.length === 0) return { status: "no-matches", value };
      if (allLimits.length > 0) return { status: "partial", value, limits: allLimits };
      return { status: "ok", value };
    },

    async coChange(ctx, options = {}) {
      const limits: string[] = [];
      const maxCommits = boundedCount(options.maxCommits, 100, 500, "max-commits", limits);
      const maxPartners = boundedCount(options.maxPartners, 10, 50, "max-partners", limits);
      if (maxCommits === undefined || maxPartners === undefined) {
        return invalid("maxCommits and maxPartners must be positive integers");
      }
      let target: string | undefined;
      if (options.targetPath !== undefined) {
        target = validateRepoPath(options.targetPath);
        if (target === undefined) return invalid(`unsafe targetPath: ${JSON.stringify(options.targetPath)}`);
      }
      const git = new GitRunner(runner, ctx);
      const run = await git.run(
        ["log", `--max-count=${maxCommits}`, "-z", "--format=%x1e%H", "--name-only", "HEAD"],
        options,
      );
      if (run.state === "failed") {
        if (
          run.failure.status === "command-failure" &&
          /does not have any commits yet|ambiguous argument 'HEAD'|unknown revision or path/i.test(run.failure.detail)
        ) {
          return {
            status: "no-matches",
            value: { ...(target === undefined ? {} : { targetPath: target }), commitsScanned: 0, targetCommits: 0, partners: [] },
          };
        }
        return run.failure;
      }
      const parsed = parseNameOnlyZLog(run.stdout);
      const allLimits = [...limits, ...parsed.limits];
      const commits = parsed.commits;

      if (target !== undefined) {
        const counts = new Map<string, { count: number; firstIndex: number; lastSeenCommit: string }>();
        let targetCommits = 0;
        commits.forEach((commit, commitIndex) => {
          if (!commit.files.includes(target)) return;
          targetCommits += 1;
          for (const file of commit.files) {
            if (file === target) continue;
            const existing = counts.get(file);
            if (existing === undefined) {
              counts.set(file, { count: 1, firstIndex: commitIndex, lastSeenCommit: commit.hash });
            } else {
              // Log order is newest first, so the first sighting already
              // names the most recent commit containing this partner.
              existing.count += 1;
            }
          }
        });
        const partners: CoChangePartner[] = [...counts.entries()]
          .map(([path, entry]) => ({ path, count: entry.count, lastSeenCommit: entry.lastSeenCommit, firstIndex: entry.firstIndex }))
          .sort((a, b) => b.count - a.count || a.firstIndex - b.firstIndex || comparePaths(a.path, b.path))
          .slice(0, maxPartners)
          .map(({ path, count, lastSeenCommit }) => ({ path, count, lastSeenCommit }));
        if (counts.size > maxPartners) allLimits.push(`max-partners:${maxPartners}`);
        const value: CoChangeValue = { targetPath: target, commitsScanned: commits.length, targetCommits, partners };
        if (run.truncated) return { status: "truncated", value, limits: [...allLimits, `max-output-bytes:${run.maxOutputBytes}`, "truncated:max-output-bytes"] };
        if (targetCommits === 0) return { status: "no-matches", value };
        if (allLimits.length > 0) return { status: "partial", value, limits: allLimits };
        return { status: "ok", value };
      }

      // No target: top co-changing pairs. Commits with very many files are
      // skipped for pairing (quadratic blow-up guard) and the skip is named.
      const pairCounts = new Map<string, { path: string; partner: string; count: number; firstIndex: number; lastSeenCommit: string }>();
      let skippedWide = 0;
      const PAIR_FILE_CAP = 25;
      commits.forEach((commit, commitIndex) => {
        const files = [...new Set(commit.files)].sort(comparePaths);
        if (files.length > PAIR_FILE_CAP) {
          skippedWide += 1;
          return;
        }
        for (let i = 0; i < files.length; i += 1) {
          for (let j = i + 1; j < files.length; j += 1) {
            const path = files[i] as string;
            const partner = files[j] as string;
            const key = `${path}\u0000${partner}`;
            const existing = pairCounts.get(key);
            if (existing === undefined) {
              pairCounts.set(key, { path, partner, count: 1, firstIndex: commitIndex, lastSeenCommit: commit.hash });
            } else {
              // Log order is newest first, so the first sighting already
              // names the most recent commit containing this partner.
              existing.count += 1;
            }
          }
        }
      });
      if (skippedWide > 0) allLimits.push(`pair-file-cap:${PAIR_FILE_CAP}`);
      const pairs: CoChangePair[] = [...pairCounts.values()]
        .sort((a, b) => b.count - a.count || a.firstIndex - b.firstIndex || comparePaths(a.path, b.path) || comparePaths(a.partner, b.partner))
        .slice(0, maxPartners)
        .map(({ path, partner, count, lastSeenCommit }) => ({ path, partner, count, lastSeenCommit }));
      if (pairCounts.size > maxPartners) allLimits.push(`max-partners:${maxPartners}`);
      const value: CoChangeValue = {
        commitsScanned: commits.length,
        targetCommits: 0,
        partners: [],
        pairs,
      };
      if (run.truncated) return { status: "truncated", value, limits: [...allLimits, `max-output-bytes:${run.maxOutputBytes}`, "truncated:max-output-bytes"] };
      if (pairs.length === 0) return { status: "no-matches", value };
      if (allLimits.length > 0) return { status: "partial", value, limits: allLimits };
      return { status: "ok", value };
    },

    async discoverProjectRules(ctx, options = {}) {
      return discoverProjectRulesImpl(ctx, options);
    },
  };
}

// ---------------------------------------------------------------------------
// Project rules discovery implementation
// ---------------------------------------------------------------------------

interface RuleCandidate {
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly kind: ProjectDocKind;
}

const NESTED_RULE_NAMES: ReadonlySet<string> = new Set(["AGENTS.md", "CLAUDE.md"]);

function kindForRelativePath(relativePath: string): ProjectDocKind {
  const segments = relativePath.split("/");
  const name = segments[segments.length - 1] ?? "";
  if (name === "AGENTS.md" || name === "CLAUDE.md") return "project-rules";
  if (segments.length === 1 && name === "README.md") return "readme";
  if (segments[0] === "docs" && segments[1] === "adrs") return "adr";
  if (segments[0] === "docs" && segments[1] === "rules") return "project-rules";
  if (name === "SKILL.md" || segments.includes("skills")) return "skill";
  return "docs";
}

function workspaceRelative(ctx: RequestContext, absolutePath: string, readRootReal: string): string {
  const candidate = relative(ctx.workspace.root, absolutePath).split("\\").join("/");
  if (candidate !== "" && !candidate.startsWith("..") && !isAbsolute(candidate)) return candidate;
  return relative(readRootReal, absolutePath).split("\\").join("/");
}

async function discoverProjectRulesImpl(
  ctx: RequestContext,
  options: ProjectRulesOptions,
): Promise<ProjectContextOutcome<ProjectRulesValue>> {
  if (ctx.signal.aborted) return { status: "cancelled" };
  const limits: string[] = [];
  const unresolved: string[] = [];
  const pushLimitOnce = (limit: string): void => {
    if (!limits.includes(limit)) limits.push(limit);
  };

  const maxFiles = boundedCount(options.maxFiles, 20, 100, "max-files", limits);
  const maxNestedRuleDepth = boundedCount(options.maxNestedRuleDepth, 4, 8, "max-nested-rule-depth", limits);
  const maxScanEntries = boundedCount(options.maxScanEntries, 2000, 10000, "max-scan-entries", limits);
  const maxFileBytes = boundedCount(options.maxFileBytes, 262144, 1048576, "max-file-bytes", limits);
  const maxExcerptBytes = boundedCount(options.maxExcerptBytes, 8192, 65536, "max-excerpt-bytes", limits);
  const maxTotalExcerptBytes = boundedCount(options.maxTotalExcerptBytes, 32768, 262144, "max-total-excerpt-bytes", limits);
  if (
    maxFiles === undefined ||
    maxNestedRuleDepth === undefined ||
    maxScanEntries === undefined ||
    maxFileBytes === undefined ||
    maxExcerptBytes === undefined ||
    maxTotalExcerptBytes === undefined
  ) {
    return invalid("discovery caps must be positive integers");
  }
  const includeDotfiles = options.includeDotfiles ?? false;
  const startedAt = Date.now();
  const expired = (): boolean => ctx.signal.aborted || Date.now() - startedAt > ctx.deadlineMs;

  if (ctx.authorizedScope.readRoots.length === 0) {
    return { status: "denied", reason: "unknown-scope", detail: "no authorized read roots for this call" };
  }
  const readRoots: Array<{ declared: string; real: string }> = [];
  let firstDenial: { readonly reason: DenialReason; readonly detail: string } | undefined;
  for (const declared of ctx.authorizedScope.readRoots) {
    const guarded = await resolveReadablePath(ctx.authorizedScope, ctx.workspace, declared);
    if (guarded.status === "allowed") {
      readRoots.push({ declared, real: guarded.realPath });
    } else {
      firstDenial ??= guarded;
      unresolved.push(`${declared}: ${guarded.reason}`);
    }
  }
  if (readRoots.length === 0) {
    return {
      status: "denied",
      reason: firstDenial?.reason ?? "unknown-scope",
      detail: firstDenial?.detail ?? "no authorized read root could be resolved",
    };
  }

  const candidates = new Map<string, RuleCandidate>();
  let scanned = 0;
  let scanCapped = false;

  const hasDotSegment = (relativePath: string): boolean =>
    relativePath.split("/").some((segment) => segment.startsWith("."));

  const noteSymlinkOrSensitive = (relativePath: string, name: string): boolean => {
    if (isSensitiveFile(name)) {
      unresolved.push(`sensitive-skipped:${relativePath}`);
      return true;
    }
    if (!includeDotfiles && hasDotSegment(relativePath)) return true;
    return false;
  };

  /** Collect Markdown files directly under a directory (adr/docs top level). */
  const collectDirect = async (absoluteDir: string, relativeDir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(absoluteDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => comparePaths(a.name, b.name));
    for (const entry of entries) {
      if (scanCapped || expired()) return;
      scanned += 1;
      if (scanned > maxScanEntries) {
        pushLimitOnce(`max-scan-entries:${maxScanEntries}`);
        scanCapped = true;
        return;
      }
      const relativePath = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        unresolved.push(`symlink-skipped:${relativePath}`);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!entry.name.toLowerCase().endsWith(DOC_EXT)) continue;
      if (noteSymlinkOrSensitive(relativePath, entry.name)) continue;
      if (!candidates.has(relativePath)) {
        candidates.set(relativePath, {
          relativePath,
          absolutePath: join(absoluteDir, entry.name),
          kind: kindForRelativePath(relativePath),
        });
      }
    }
  };

  /** Collect Markdown recursively to a bounded depth (docs/rules, docs/skills, skills SKILL.md files). */
  const collectRecursive = async (
    absoluteDir: string,
    relativeDir: string,
    depth: number,
    skillOnly: boolean,
  ): Promise<void> => {
    if (depth > 3 || scanCapped || expired()) return;
    let entries;
    try {
      entries = await readdir(absoluteDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => comparePaths(a.name, b.name));
    for (const entry of entries) {
      if (scanCapped || expired()) return;
      scanned += 1;
      if (scanned > maxScanEntries) {
        pushLimitOnce(`max-scan-entries:${maxScanEntries}`);
        scanCapped = true;
        return;
      }
      const relativePath = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        unresolved.push(`symlink-skipped:${relativePath}`);
        continue;
      }
      if (entry.isDirectory()) {
        if (isIgnoredDirectory(entry.name)) continue;
        if (!includeDotfiles && entry.name.startsWith(".")) continue;
        await collectRecursive(join(absoluteDir, entry.name), relativePath, depth + 1, skillOnly);
        continue;
      }
      if (!entry.isFile()) continue;
      if (skillOnly ? entry.name !== "SKILL.md" : !entry.name.toLowerCase().endsWith(DOC_EXT)) continue;
      if (noteSymlinkOrSensitive(relativePath, entry.name)) continue;
      if (!candidates.has(relativePath)) {
        candidates.set(relativePath, {
          relativePath,
          absolutePath: join(absoluteDir, entry.name),
          kind: kindForRelativePath(relativePath),
        });
      }
    }
  };

  /**
   * Bounded nested rule discovery: `AGENTS.md`/`CLAUDE.md` anywhere under a read
   * root, not just the root itself. The walk shares the `maxScanEntries` budget
   * with the scoped collections above (run after them, so docs/ADRs win the
   * budget first), never descends ignored/dot/sensitive directories, never
   * follows symlinks, stops at `maxNestedRuleDepth` with a named limit, and
   * enumerates entries in deterministic (sorted) order.
   */
  const collectNestedRules = async (absoluteDir: string, relativeDir: string, depth: number): Promise<void> => {
    if (scanCapped || expired()) return;
    let entries;
    try {
      entries = await readdir(absoluteDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => comparePaths(a.name, b.name));
    for (const entry of entries) {
      if (scanCapped || expired()) return;
      scanned += 1;
      if (scanned > maxScanEntries) {
        pushLimitOnce(`max-scan-entries:${maxScanEntries}`);
        scanCapped = true;
        return;
      }
      const relativePath = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        unresolved.push(`symlink-skipped:${relativePath}`);
        continue;
      }
      if (entry.isDirectory()) {
        if (isIgnoredDirectory(entry.name)) continue;
        if (!includeDotfiles && entry.name.startsWith(".")) continue;
        if (isSensitiveFile(entry.name)) {
          unresolved.push(`sensitive-skipped:${relativePath}`);
          continue;
        }
        if (depth >= maxNestedRuleDepth) {
          pushLimitOnce(`max-nested-rule-depth:${maxNestedRuleDepth}`);
          continue;
        }
        await collectNestedRules(join(absoluteDir, entry.name), relativePath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!NESTED_RULE_NAMES.has(entry.name)) continue;
      if (noteSymlinkOrSensitive(relativePath, entry.name)) continue;
      if (!candidates.has(relativePath)) {
        candidates.set(relativePath, {
          relativePath,
          absolutePath: join(absoluteDir, entry.name),
          kind: kindForRelativePath(relativePath),
        });
      }
    }
  };

  const rootFiles = ["AGENTS.md", "CLAUDE.md", "README.md"];
  if (includeDotfiles) rootFiles.push(".github/muse-instructions.md");

  for (const readRoot of readRoots) {
    if (expired()) break;
    for (const name of rootFiles) {
      const relativePath = workspaceRelative(ctx, join(readRoot.real, name), readRoot.real);
      if (candidates.has(relativePath)) continue;
      candidates.set(relativePath, {
        relativePath,
        absolutePath: join(readRoot.real, name),
        kind: kindForRelativePath(relativePath.split("/").slice(-3).join("/")),
      });
    }
    await collectDirect(
      join(readRoot.real, "docs", "adrs"),
      workspaceRelative(ctx, join(readRoot.real, "docs", "adrs"), readRoot.real),
    );
    await collectRecursive(
      join(readRoot.real, "docs", "rules"),
      workspaceRelative(ctx, join(readRoot.real, "docs", "rules"), readRoot.real),
      0,
      false,
    );
    await collectRecursive(
      join(readRoot.real, "docs", "skills"),
      workspaceRelative(ctx, join(readRoot.real, "docs", "skills"), readRoot.real),
      0,
      false,
    );
    await collectRecursive(
      join(readRoot.real, "skills"),
      workspaceRelative(ctx, join(readRoot.real, "skills"), readRoot.real),
      0,
      true,
    );
    await collectDirect(
      join(readRoot.real, "docs"),
      workspaceRelative(ctx, join(readRoot.real, "docs"), readRoot.real),
    );
    await collectNestedRules(
      readRoot.real,
      workspaceRelative(ctx, readRoot.real, readRoot.real),
      0,
    );
  }

  if (ctx.signal.aborted) return { status: "cancelled" };
  if (expired()) return { status: "timeout", deadlineMs: ctx.deadlineMs };

  // Priority order: root rules first, then ADRs, nested rules/skills, docs.
  const priority = (candidate: RuleCandidate): number => {
    if (candidate.relativePath === "AGENTS.md" || candidate.relativePath.endsWith("/AGENTS.md")) return 0;
    if (candidate.relativePath === "CLAUDE.md" || candidate.relativePath.endsWith("/CLAUDE.md")) return 1;
    if (candidate.kind === "readme" && !candidate.relativePath.includes("/")) return 2;
    if (candidate.kind === "adr") return 3;
    if (candidate.kind === "project-rules") return 4;
    if (candidate.kind === "skill") return 5;
    return 6;
  };
  const ordered = [...candidates.values()].sort(
    (a, b) => priority(a) - priority(b) || comparePaths(a.relativePath, b.relativePath),
  );

  const items: ProjectDoc[] = [];
  let totalExcerptBytes = 0;
  for (const candidate of ordered) {
    if (items.length >= maxFiles) {
      pushLimitOnce(`max-files:${maxFiles}`);
      break;
    }
    if (expired()) {
      if (ctx.signal.aborted) return { status: "cancelled" };
      return { status: "timeout", deadlineMs: ctx.deadlineMs };
    }
    const guarded = await resolveReadablePath(ctx.authorizedScope, ctx.workspace, candidate.relativePath);
    if (guarded.status === "denied" && !candidate.relativePath.startsWith(".")) {
      // Explicit candidates were enumerated under a resolved read root; a denial
      // here means the path moved outside scope (or a symlink) since enumeration.
      // Dotfile candidates are excluded below by their own rule instead.
      if (guarded.reason === "symlink-escape" || guarded.reason === "outside-scope" || guarded.reason === "path-escape") {
        unresolved.push(`${candidate.relativePath}: ${guarded.reason}`);
        continue;
      }
    }
    if (!includeDotfiles && hasDotSegment(candidate.relativePath)) continue;
    if (isSensitiveFile(basename(candidate.relativePath))) {
      unresolved.push(`sensitive-skipped:${candidate.relativePath}`);
      continue;
    }
    let info;
    try {
      info = await lstat(candidate.absolutePath);
    } catch {
      continue; // absent optional file (AGENTS.md etc. are optional by design)
    }
    if (info.isSymbolicLink()) {
      unresolved.push(`symlink-skipped:${candidate.relativePath}`);
      continue;
    }
    if (!info.isFile()) continue;
    if (info.size > maxFileBytes) {
      unresolved.push(`oversized:${candidate.relativePath}`);
      continue;
    }
    let bytes: Buffer;
    try {
      bytes = await readFile(candidate.absolutePath);
    } catch {
      unresolved.push(`unreadable:${candidate.relativePath}`);
      continue;
    }
    const text = bytes.toString("utf8");
    if (!isDecodableText(text)) {
      unresolved.push(`binary:${candidate.relativePath}`);
      continue;
    }
    const remainingTotal = maxTotalExcerptBytes - totalExcerptBytes;
    if (remainingTotal <= 0) {
      pushLimitOnce(`max-total-excerpt-bytes:${maxTotalExcerptBytes}`);
      break;
    }
    const excerptCap = Math.min(maxExcerptBytes, remainingTotal);
    const excerpt = capTextBytes(excerptCap >= bytes.length ? text : bytes.subarray(0, excerptCap).toString("utf8"), excerptCap);
    const excerptTruncated = byteLength(excerpt) < bytes.length;
    if (excerptTruncated) pushLimitOnce(`max-excerpt-bytes:${maxExcerptBytes}`);
    totalExcerptBytes += byteLength(excerpt);
    items.push({
      relativePath: candidate.relativePath,
      kind: candidate.kind,
      sizeBytes: info.size,
      contentHash: sha256Hex(bytes),
      excerpt,
      excerptTruncated,
    });
  }

  const value: ProjectRulesValue = { items, unresolved };
  if (limits.length > 0) return { status: "partial", value, limits };
  if (items.length === 0) return { status: "no-matches", value };
  return { status: "ok", value };
}

// ---------------------------------------------------------------------------
// Semantic change classification over CIE syntax facts
// ---------------------------------------------------------------------------

export type SemanticChangeCategory = "code" | "test" | "docs" | "config" | "other";

export interface SemanticFileChangeInput {
  readonly path: string;
  readonly status?: ChangedFileStatus;
  readonly previousPath?: string;
  /** CIE facts for the after state; absent/undefined means metadata-only for that side. */
  readonly after?: SyntaxFileFacts | null;
  readonly before?: SyntaxFileFacts | null;
}

export interface SemanticFileChange {
  readonly path: string;
  readonly category: SemanticChangeCategory;
  readonly isTest: boolean;
  readonly coverage: "before+after" | "after-only" | "before-only" | "metadata-only";
  readonly addedDeclarations: readonly string[];
  readonly removedDeclarations: readonly string[];
  readonly keptDeclarations: readonly string[];
  readonly addedImports: readonly string[];
  readonly removedImports: readonly string[];
  readonly declarationsTruncated: boolean;
}

export interface SemanticChangeSummary {
  readonly files: readonly SemanticFileChange[];
  readonly limits: readonly string[];
}

function categoryForPath(path: string): SemanticChangeCategory {
  if (isTestPath(path)) return "test";
  const name = basename(path).toLowerCase();
  if (name.endsWith(".md") || name.endsWith(".mdx") || name.endsWith(".txt") || name.endsWith(".rst")) return "docs";
  if (
    /\.(json|yaml|yml|toml|xml|ini|cfg|conf|properties)$/.test(name) ||
    name.startsWith(".") ||
    ["dockerfile", "makefile"].includes(name)
  ) {
    return "config";
  }
  if (/\.(ts|tsx|js|jsx|mts|cts|mjs|cjs|py|rb|go|rs|java|c|cpp|h|hpp|cs|php|sh|bash|zsh|lua|pl|swift|kt|scala)$/.test(name)) {
    return "code";
  }
  return "other";
}

function declarationKeys(facts: SyntaxFileFacts | null | undefined): Set<string> {
  const keys = new Set<string>();
  if (facts === null || facts === undefined) return keys;
  for (const declaration of facts.declarations) {
    if (declaration.name !== null) keys.add(`${declaration.kind}:${declaration.name}`);
  }
  return keys;
}

function importKeys(facts: SyntaxFileFacts | null | undefined): Set<string> {
  const keys = new Set<string>();
  if (facts === null || facts === undefined) return keys;
  for (const statement of facts.imports) {
    keys.add(statement.specifier ?? statement.text.trim().slice(0, 120));
  }
  return keys;
}

/**
 * Classify changed files from CIE syntax facts the caller supplies. With only
 * after-facts the added sets are reported against an empty before set and the
 * coverage says `after-only` — never a claim about what the diff removed.
 * Name lists are bounded; the raw `ChangedFile` metadata from `diffSummary`
 * remains the CIE-ready fallback when no facts are supplied.
 */
export function semanticChangeSummary(
  changes: readonly SemanticFileChangeInput[],
  options: { readonly maxNamesPerFile?: number } = {},
): SemanticChangeSummary {
  const limits: string[] = [];
  const maxNames = options.maxNamesPerFile ?? 50;
  if (!Number.isInteger(maxNames) || maxNames < 1) {
    return { files: [], limits: [`invalid:max-names-per-file`] };
  }
  const files: SemanticFileChange[] = changes.map((change) => {
    const beforeDecls = declarationKeys(change.before);
    const afterDecls = declarationKeys(change.after);
    const beforeImports = importKeys(change.before);
    const afterImports = importKeys(change.after);
    let truncated = false;
    const bound = (values: string[]): readonly string[] => {
      if (values.length > maxNames) {
        truncated = true;
        return values.slice(0, maxNames);
      }
      return values;
    };
    const sorted = (values: Iterable<string>): string[] => [...values].sort(comparePaths);
    const coverage: SemanticFileChange["coverage"] =
      change.before != null && change.after != null
        ? "before+after"
        : change.after != null
          ? "after-only"
          : change.before != null
            ? "before-only"
            : "metadata-only";
    return {
      path: change.path,
      category: categoryForPath(change.path),
      isTest: isTestPath(change.path),
      coverage,
      addedDeclarations: bound(sorted(afterDecls).filter((key) => !beforeDecls.has(key))),
      removedDeclarations: bound(sorted(beforeDecls).filter((key) => !afterDecls.has(key))),
      keptDeclarations: bound(sorted(afterDecls).filter((key) => beforeDecls.has(key))),
      addedImports: bound(sorted(afterImports).filter((key) => !beforeImports.has(key))),
      removedImports: bound(sorted(beforeImports).filter((key) => !afterImports.has(key))),
      declarationsTruncated: truncated,
    };
  });
  if (files.some((file) => file.declarationsTruncated)) limits.push(`max-names-per-file:${maxNames}`);
  return { files, limits };
}

/** Convenience mapper: raw diff entries plus optional CIE fact maps keyed by path. */
export function summarizeChangedFiles(
  changed: readonly ChangedFile[],
  facts: {
    readonly afterByPath?: ReadonlyMap<string, SyntaxFileFacts>;
    readonly beforeByPath?: ReadonlyMap<string, SyntaxFileFacts>;
    readonly maxNamesPerFile?: number;
  } = {},
): SemanticChangeSummary {
  return semanticChangeSummary(
    changed.map((file) => ({
      path: file.path,
      status: file.status,
      ...(file.previousPath === undefined ? {} : { previousPath: file.previousPath }),
      after: facts.afterByPath?.get(file.path) ?? null,
      before: facts.beforeByPath?.get(file.previousPath ?? file.path) ?? null,
    })),
    facts.maxNamesPerFile === undefined ? {} : { maxNamesPerFile: facts.maxNamesPerFile },
  );
}
