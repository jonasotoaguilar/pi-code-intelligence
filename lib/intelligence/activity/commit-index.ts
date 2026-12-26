/**
 * Local commit index (ADR-0019 P5a): bounded `git log` through the injected
 * `CommandRunner` port — argv arrays only, no shell, explicit cwd, timeout
 * and output caps, `GIT_OPTIONAL_LOCKS=0` so reads never take repo locks.
 *
 * Two bounded calls build the index: the message log (`%x1e` record
 * separator, `%x1f` field separator, body last because it is free text),
 * and a `-z --name-only` log for touched paths (reusing the project
 * context parser). A best-effort `rev-parse --is-shallow-repository` call
 * labels shallow history. Changed symbols come only from an injected
 * extractor the host supplies from CIE facts; without one the field stays
 * empty — never guessed from file names.
 *
 * Honesty: no history is `unknown`, thin history (< 3 commits) and shallow
 * history are `partial`, a missing repo or binary is `unavailable`, and a
 * failed paths call degrades to `partial` with empty paths (named), never
 * fabricated paths. Co-change is computed from commit path sets and is a
 * similarity signal only — never a dependency or stated intent.
 */

import type { CommandRunner } from "../../../contracts/ports.ts";
import { parseNameOnlyZLog } from "../context/project.ts";
import type { ActivityTrailer } from "./types.ts";

export const COMMIT_INDEX_ENV: Readonly<Record<string, string>> = {
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  GIT_ATTR_NOSYSTEM: "1",
};

export const DEFAULT_MAX_COMMITS = 200;
export const HARD_MAX_COMMITS = 1000;
export const DEFAULT_INDEX_TIMEOUT_MS = 10_000;
export const DEFAULT_INDEX_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
export const HARD_INDEX_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
/** Below this many commits the history is labelled low-history partial. */
export const LOW_HISTORY_THRESHOLD = 3;

export interface CommitRecord {
  readonly sha: string;
  readonly shortSha: string;
  readonly authorName: string;
  readonly authorDate: string;
  readonly timestampMs: number;
  readonly subject: string;
  readonly body: string;
  readonly trailers: readonly ActivityTrailer[];
  readonly parents: readonly string[];
  readonly files: readonly string[];
  readonly changedSymbols: readonly string[];
  readonly explicitRefs: readonly string[];
}

/** Commit without path/symbol enrichment; what the injected extractor sees. */
export type CommitRecordDraft = Omit<CommitRecord, "files" | "changedSymbols">;

export type CommitIndexStatus = "ok" | "partial" | "unknown" | "unavailable";

export interface CommitIndex {
  readonly workdir: string;
  readonly status: CommitIndexStatus;
  readonly commits: readonly CommitRecord[];
  readonly shallow?: boolean;
  readonly detail?: string;
  readonly limits: readonly string[];
}

export interface CoChangeEntry {
  readonly a: string;
  readonly b: string;
  readonly count: number;
}

/** Injected by the host from CIE facts; returns changed symbols per commit. */
export type ChangedSymbolsExtractor =
  | ((commit: CommitRecordDraft) => readonly string[] | Promise<readonly string[]>);

export interface BuildCommitIndexOptions {
  readonly workdir: string;
  readonly maxCommits?: number;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
  readonly changedSymbols?: ChangedSymbolsExtractor;
}

const HASH_RE = /^[0-9a-f]{7,64}$/i;
const LOG_FORMAT = "%x1e%H%x1f%h%x1f%an%x1f%aI%x1f%ct%x1f%s%x1f%P%x1f%b";

/**
 * Parse `git log --format=%x1e%H%x1f%h%x1f%an%x1f%aI%x1f%ct%x1f%s%x1f%P%x1f%b`
 * output. The body is free text and may contain `%x1f`, so a record keeps its
 * first seven fields fixed and rejoins the remainder as the body. Malformed
 * records are dropped and counted, never guessed.
 */
export function parseCommitLogOutput(
  text: string,
  options: { readonly maxCommits?: number } = {},
): { readonly commits: readonly CommitRecordDraft[]; readonly limits: readonly string[] } {
  const limits: string[] = [];
  const maxCommits = options.maxCommits ?? HARD_MAX_COMMITS;
  let malformed = 0;
  const commits: CommitRecordDraft[] = [];
  for (const record of text.split("\x1e")) {
    if (record.trim() === "") continue;
    const fields = record.split("\x1f");
    if (fields.length < 8) {
      malformed += 1;
      continue;
    }
    const [sha = "", shortSha = "", authorName = "", authorDate = "", epoch = "", subject = "", parentsRaw = ""] = fields;
    if (!HASH_RE.test(sha) || !HASH_RE.test(shortSha) || !Number.isFinite(Number(epoch))) {
      malformed += 1;
      continue;
    }
    const body = fields.slice(7).join("\x1f").replace(/^\n+/, "").trim();
    commits.push({
      sha,
      shortSha,
      authorName,
      authorDate,
      timestampMs: Number(epoch) * 1000,
      subject,
      body,
      trailers: parseTrailers(body),
      parents: parentsRaw.trim() === "" ? [] : parentsRaw.trim().split(/\s+/),
      explicitRefs: extractExplicitRefs(`${subject}\n${body}`),
    });
  }
  if (commits.length > maxCommits) {
    limits.push(`max-commits:${maxCommits}`);
    commits.length = maxCommits;
  }
  if (malformed > 0) limits.push(`malformed-records:${malformed}`);
  return { commits, limits };
}

const TRAILER_RE = /^([A-Za-z0-9][A-Za-z0-9-]*):[ \t]+(\S.*)$/;

/**
 * Trailers are `Key: value` lines in the final paragraph of the body. A
 * `Key: value` line followed by prose is not a trailer.
 */
export function parseTrailers(body: string): readonly ActivityTrailer[] {
  const lines = body.split("\n");
  const trailers: ActivityTrailer[] = [];
  let inTrailerBlock = false;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = (lines[i] ?? "").trimEnd();
    if (line.trim() === "") {
      if (inTrailerBlock) break;
      if (trailers.length > 0) break;
      continue;
    }
    const match = TRAILER_RE.exec(line);
    if (match === null) {
      if (trailers.length > 0) break;
      return [];
    }
    inTrailerBlock = true;
    trailers.unshift({ key: match[1] as string, value: (match[2] as string).trim() });
  }
  return trailers;
}

/**
 * References explicitly stated in text: `#123` shorthand and
 * `…/issues/123` / `…/pull/123` URLs, normalized to `#123`, deduped in
 * first-seen order. Inferred links are never produced here.
 */
export function extractExplicitRefs(text: string): readonly string[] {
  const refs: string[] = [];
  const seen = new Set<string>();
  const push = (digits: string): void => {
    const ref = `#${digits}`;
    if (!seen.has(ref)) {
      seen.add(ref);
      refs.push(ref);
    }
  };
  const pattern = /(?:^|[\s(\[])#(\d{1,9})\b|\/(?:issues|pull)\/(\d{1,9})\b/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    push((match[1] ?? match[2]) as string);
  }
  return refs;
}

/**
 * Path pairs changed together in the same commit, counted over the bounded
 * history. A similarity signal only.
 */
export function computeCoChange(
  commits: readonly { readonly files: readonly string[] }[],
  options: { readonly limit?: number } = {},
): readonly CoChangeEntry[] {
  const counts = new Map<string, CoChangeEntry>();
  const limit = Math.max(1, Math.min(options.limit ?? 50, 500));
  for (const commit of commits) {
    const files = [...new Set(commit.files)].sort();
    for (let i = 0; i < files.length; i += 1) {
      for (let j = i + 1; j < files.length; j += 1) {
        const a = files[i] as string;
        const b = files[j] as string;
        const key = `${a}\x00${b}`;
        const existing = counts.get(key);
        counts.set(key, { a, b, count: (existing?.count ?? 0) + 1 });
      }
    }
  }
  return [...counts.values()]
    .sort((x, y) => y.count - x.count || x.a.localeCompare(y.a) || x.b.localeCompare(y.b))
    .slice(0, limit);
}

/** Paths that co-change with the given commit's paths, as an inferred signal. */
export function coChangeFor(
  commit: { readonly files: readonly string[] },
  all: readonly { readonly files: readonly string[] }[],
  options: { readonly limit?: number } = {},
): readonly { readonly path: string; readonly count: number }[] {
  const own = new Set(commit.files);
  const counts = new Map<string, number>();
  for (const other of all) {
    if (other === commit) continue;
    if (!other.files.some((f) => own.has(f))) continue;
    for (const file of new Set(other.files)) {
      if (own.has(file)) continue;
      counts.set(file, (counts.get(file) ?? 0) + 1);
    }
  }
  const limit = Math.max(1, Math.min(options.limit ?? 10, 100));
  return [...counts.entries()]
    .map(([path, count]) => ({ path, count }))
    .sort((x, y) => y.count - x.count || x.path.localeCompare(y.path))
    .slice(0, limit);
}

interface GitOutcome {
  readonly ok: boolean;
  readonly stdout: string;
  readonly detail?: string;
  readonly stderr: string;
}

async function runGit(
  runner: CommandRunner,
  workdir: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly maxOutputBytes: number; readonly signal?: AbortSignal },
): Promise<GitOutcome> {
  const result = await runner.run("git", {
    args: [...args],
    cwd: workdir,
    timeoutMs: options.timeoutMs,
    maxOutputBytes: options.maxOutputBytes,
    env: COMMIT_INDEX_ENV,
    signal: options.signal,
  });
  if (result.cancelled) return { ok: false, stdout: result.stdout, stderr: result.stderr, detail: "cancelled" };
  if (result.timedOut) {
    return { ok: false, stdout: result.stdout, stderr: result.stderr, detail: `git timed out after ${options.timeoutMs}ms` };
  }
  if (result.spawnErrorCode !== undefined) {
    return {
      ok: false,
      stdout: result.stdout,
      stderr: result.stderr,
      detail: `git could not be started (${result.spawnErrorCode})`,
    };
  }
  if (result.exitCode !== 0) {
    return {
      ok: false,
      stdout: result.stdout,
      stderr: result.stderr,
      detail: (result.stderr.trim().split("\n")[0] ?? "").slice(0, 300) || `git exited with code ${result.exitCode}`,
    };
  }
  return { ok: true, stdout: result.stdout, stderr: result.stderr };
}

/**
 * Cheap freshness fingerprint for a workdir's history: current branch plus
 * HEAD sha (`branch\0sha`, branch empty when detached). `undefined` when
 * HEAD cannot be resolved (missing repo, unborn branch, git failure) so
 * callers treat the index as unfresh and rebuild instead of serving a
 * possibly stale or transiently-failed entry. Two bounded calls, no polling.
 */
export async function commitIndexFingerprint(
  runner: CommandRunner,
  workdir: string,
  options: { readonly timeoutMs?: number; readonly maxOutputBytes?: number; readonly signal?: AbortSignal } = {},
): Promise<string | undefined> {
  const runOptions = {
    timeoutMs: options.timeoutMs ?? DEFAULT_INDEX_TIMEOUT_MS,
    maxOutputBytes: options.maxOutputBytes ?? HARD_INDEX_MAX_OUTPUT_BYTES,
    signal: options.signal,
  };
  const head = await runGit(runner, workdir, ["rev-parse", "--verify", "-q", "HEAD"], runOptions);
  if (!head.ok) return undefined;
  const sha = head.stdout.trim();
  if (!HASH_RE.test(sha)) return undefined;
  const branchRun = await runGit(runner, workdir, ["symbolic-ref", "-q", "--short", "HEAD"], runOptions);
  const branch = branchRun.ok ? branchRun.stdout.trim() : "";
  return `${branch}\x00${sha}`;
}

export async function buildCommitIndex(
  runner: CommandRunner,
  options: BuildCommitIndexOptions,
): Promise<CommitIndex> {
  const limits: string[] = [];
  let maxCommits = options.maxCommits ?? DEFAULT_MAX_COMMITS;
  if (!Number.isInteger(maxCommits) || maxCommits < 1) maxCommits = DEFAULT_MAX_COMMITS;
  if (maxCommits > HARD_MAX_COMMITS) {
    limits.push(`max-commits:${HARD_MAX_COMMITS}`);
    maxCommits = HARD_MAX_COMMITS;
  }
  let maxOutputBytes = options.maxOutputBytes ?? DEFAULT_INDEX_MAX_OUTPUT_BYTES;
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1) maxOutputBytes = DEFAULT_INDEX_MAX_OUTPUT_BYTES;
  if (maxOutputBytes > HARD_INDEX_MAX_OUTPUT_BYTES) {
    limits.push(`max-output-bytes:${HARD_INDEX_MAX_OUTPUT_BYTES}`);
    maxOutputBytes = HARD_INDEX_MAX_OUTPUT_BYTES;
  }
  const timeoutMs =
    options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs >= 1
      ? Math.min(options.timeoutMs, 60_000)
      : DEFAULT_INDEX_TIMEOUT_MS;
  const runOptions = { timeoutMs, maxOutputBytes, signal: options.signal };

  const log = await runGit(runner, options.workdir, ["log", `--max-count=${maxCommits}`, `--format=${LOG_FORMAT}`, "HEAD"], runOptions);
  if (!log.ok) {
    const detail = log.detail ?? "git log failed";
    if (/not a git repository/i.test(detail) || /not a git repository/i.test(log.stderr)) {
      return { workdir: options.workdir, status: "unavailable", commits: [], detail: detail || "not a git repository", limits };
    }
    if (/does not have any commits yet|unknown revision|ambiguous argument 'HEAD'|bad default revision/i.test(`${detail} ${log.stderr}`)) {
      return { workdir: options.workdir, status: "unknown", commits: [], detail: "empty history: HEAD has no commits yet", limits };
    }
    return { workdir: options.workdir, status: "unavailable", commits: [], detail, limits };
  }

  const parsed = parseCommitLogOutput(log.stdout, { maxCommits });
  limits.push(...parsed.limits);
  if (parsed.commits.length === 0) {
    return { workdir: options.workdir, status: "unknown", commits: [], detail: "empty history: no commits parsed", limits };
  }

  const names = await runGit(
    runner,
    options.workdir,
    ["log", `--max-count=${maxCommits}`, "-z", "--format=%x1e%H", "--name-only", "HEAD"],
    runOptions,
  );
  const filesBySha = new Map<string, readonly string[]>();
  let pathsUnavailable = false;
  if (names.ok) {
    const parsedNames = parseNameOnlyZLog(names.stdout);
    limits.push(...parsedNames.limits);
    for (const entry of parsedNames.commits) filesBySha.set(entry.hash, entry.files);
  } else {
    pathsUnavailable = true;
    limits.push("paths-unavailable:git-log-name-only-failed");
  }

  const shallowRun = await runGit(runner, options.workdir, ["rev-parse", "--is-shallow-repository"], runOptions);
  const shallow = shallowRun.ok ? shallowRun.stdout.trim() === "true" : undefined;
  if (shallow === true) limits.push("shallow-history");

  const commits: CommitRecord[] = [];
  let symbolFailures = 0;
  for (const draft of parsed.commits) {
    let changedSymbols: readonly string[] = [];
    if (options.changedSymbols !== undefined) {
      try {
        const produced = await options.changedSymbols(draft);
        changedSymbols = [...new Set((produced ?? []).filter((s) => typeof s === "string" && s.length > 0))].slice(0, 100);
      } catch {
        symbolFailures += 1;
        changedSymbols = [];
      }
    }
    commits.push({
      ...draft,
      files: filesBySha.get(draft.sha) ?? [],
      changedSymbols,
    });
  }
  if (symbolFailures > 0) limits.push(`changed-symbols-unavailable:${symbolFailures}`);
  if (commits.length < LOW_HISTORY_THRESHOLD) limits.push(`low-history:${commits.length}`);

  const partial = pathsUnavailable || shallow === true || commits.length < LOW_HISTORY_THRESHOLD || symbolFailures > 0;
  return {
    workdir: options.workdir,
    status: partial ? "partial" : "ok",
    commits,
    ...(shallow === undefined ? {} : { shallow }),
    limits,
  };
}
