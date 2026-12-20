/**
 * Opt-in deterministic run bundles for the integration host harness.
 *
 * A run bundle is one bounded NDJSON file (`run-bundle.jsonl`) a caller asks for explicitly by
 * passing a bundle directory to `runTextHost` (`bundle` in `../support/host-harness.ts`), to an
 * RPC `startHost` session, or to the compat driver (`runHost` in `../compat/host-driver.ts`).
 * Nothing is written unless the opt-in is given: default runs keep their existing artifacts and
 * API exactly.
 *
 * Layout, one JSON object per line, in this order:
 *
 * - `header` — bundle version plus caller metadata (command, mode, provider/model names, tool
 *   selection, timeout, environment variable NAMES — never values).
 * - `record` lines — the records the run already captured, in capture order, each with a
 *   sequence number and a relative millisecond offset: probe observations, RPC records and
 *   stdout/stderr for one-shot runs.
 * - `truncated` — present only when the byte/line caps dropped records; it counts the drops.
 * - `summary` — completion status (`complete` false for timeout/abort/error partials), exit
 *   code/signal, duration and the record/drop counts.
 *
 * The writer sanitizes everything before it lands on disk: values under secret-looking keys and
 * strings matching secret shapes (`sk-…`, bearer tokens, URL passwords, common cloud keys) are
 * replaced with `[redacted]`, and user-home / OS-temp path prefixes are masked. The file is
 * capped by `maxBytes` and `maxLines`; excess records are dropped from the tail and counted in
 * the marker and summary rather than silently lost.
 *
 * Writing is best-effort and non-fatal by contract: {@link writeRunBundle} returns the bundle
 * path, or `undefined` when the write failed, and never throws — a bundle problem must not mask
 * the host result that produced it. Bundles are written from records already captured in memory,
 * so a partial bundle is still produced when a run times out, is aborted, or cannot start.
 *
 * Usage from a suite:
 *
 * ```ts
 * const run = await runTextHost({ ..., bundle: { dir: scratch.path("bundle") } });
 * // or, for an RPC session / manual capture:
 * writeRunBundle({
 *   options: { dir: scratch.path("bundle") },
 *   metadata: { mode: "rpc", command: "pi" },
 *   records: session.records.map((data) => ({ source: "rpc", data })),
 *   outcome: { complete: false, status: "timeout" },
 * });
 * const bundle = readRunBundle(bundleFilePath({ dir }));
 * ```
 *
 * Bundles are diagnosis artifacts, not golden outputs: they contain no prompt text and no
 * environment values, and suites should assert on the run records themselves, not on bundle
 * bytes. See `README.md` in this directory.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const RUN_BUNDLE_FILE = "run-bundle.jsonl";
export const RUN_BUNDLE_VERSION = 1;
export const DEFAULT_BUNDLE_MAX_BYTES = 256 * 1024;
export const DEFAULT_BUNDLE_MAX_LINES = 1_000;

const REDACTED = "[redacted]";
const MIN_LINES = 3;
const SECRET_KEY = /secret|token|password|passwd|api[-_]?key|credential|authorization|cookie|private[-_]?key/i;
const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+\S+/g,
  /\bgh[pousr]_[A-Za-z0-9]{8,}/g,
  /\bAKIA[0-9A-Z]{12,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{8,}/g,
];
/** URL passwords: keep scheme/user/host, redact only the password capture. */
const URL_PASSWORD_PATTERN = /([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)[^@\s/]+(@)/gi;
const MAX_DEPTH = 8;

export interface RunBundleOptions {
  /** Directory the bundle is written into (created recursively). Caller-owned scratch. */
  readonly dir: string;
  /** File name inside `dir`; defaults to `run-bundle.jsonl`. */
  readonly fileName?: string;
  /** Hard cap on the written file size in bytes; records are dropped (and counted) past it. */
  readonly maxBytes?: number;
  /** Hard cap on NDJSON lines including header/trailer; records are dropped past it. */
  readonly maxLines?: number;
}

export interface BundleRecordInput {
  /** Where the record came from: `observation`, `rpc`, `stdout`, `stderr`, … */
  readonly source: string;
  readonly data: unknown;
  /** Relative milliseconds since the run started; defaults to the record index. */
  readonly atMs?: number;
}

export interface BundleOutcome {
  /** False for partial bundles (timeout, abort, spawn error, killed RPC session). */
  readonly complete: boolean;
  readonly status: string;
  readonly exitCode?: number | null;
  readonly signal?: string | null;
  readonly timedOut?: boolean;
  readonly aborted?: boolean;
  readonly error?: string;
  readonly durationMs?: number;
}

export interface RunBundleWriteInput {
  readonly options: RunBundleOptions;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly records: readonly BundleRecordInput[];
  readonly outcome: BundleOutcome;
  /** Epoch milliseconds the run started; the header stamps it, records stay relative. */
  readonly startedAtMs?: number;
}

/** The path {@link writeRunBundle} will write for these options. */
export function bundleFilePath(options: RunBundleOptions): string {
  return join(options.dir, options.fileName ?? RUN_BUNDLE_FILE);
}

/**
 * Replaces secret-looking values and private path prefixes everywhere in `value`.
 * Object keys matching a secret shape have their whole value redacted; strings are scrubbed for
 * known secret formats, URL passwords, the user home and the OS temp directory.
 */
export function sanitizeForBundle(value: unknown): unknown {
  const home = process.env["HOME"];
  const temp = tmpdir();
  const scrubString = (text: string): string => {
    let out = text;
    for (const pattern of SECRET_VALUE_PATTERNS) {
      out = out.replace(pattern, REDACTED);
    }
    out = out.replace(URL_PASSWORD_PATTERN, `$1${REDACTED}$2`);
    if (home !== undefined && home.length > 1) {
      out = out.split(home).join("<home>");
    }
    out = out.replace(/\/(?:home|Users)\/[^/\s"']+/g, "<user-home>");
    if (temp.length > 1) {
      out = out.split(temp).join("<tmp>");
    }
    return out;
  };

  const walk = (current: unknown, depth: number, seen: Set<object>): unknown => {
    if (typeof current === "string") return scrubString(current);
    if (current === null || typeof current !== "object") return current;
    if (current instanceof Date) return current.toISOString();
    if (current instanceof Uint8Array) return scrubString(Buffer.from(current).toString("utf8"));
    if (depth >= MAX_DEPTH) return "[truncated-depth]";
    if (seen.has(current)) return "[circular]";
    seen.add(current);
    try {
      if (Array.isArray(current)) {
        return current.map((entry) => walk(entry, depth + 1, seen));
      }
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(current as Record<string, unknown>)) {
        out[key] = SECRET_KEY.test(key) ? REDACTED : walk(entry, depth + 1, seen);
      }
      return out;
    } finally {
      seen.delete(current);
    }
  };

  return walk(value, 0, new Set());
}

function lineOf(record: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(record);
}

/**
 * Writes the NDJSON bundle for one run and returns its path, or `undefined` when the write
 * failed. Never throws: bundle writing is best-effort and must not mask the host result.
 */
export function writeRunBundle(input: RunBundleWriteInput): string | undefined {
  try {
    const maxBytes = Math.max(256, Math.floor(input.options.maxBytes ?? DEFAULT_BUNDLE_MAX_BYTES));
    const maxLines = Math.max(MIN_LINES, Math.floor(input.options.maxLines ?? DEFAULT_BUNDLE_MAX_LINES));
    const metadata = sanitizeForBundle(input.metadata) as Record<string, unknown>;
    const outcome = sanitizeForBundle(input.outcome) as Record<string, unknown>;

    let header = lineOf({
      kind: "header",
      version: RUN_BUNDLE_VERSION,
      seq: 0,
      startedAt: input.startedAtMs === undefined ? undefined : new Date(input.startedAtMs).toISOString(),
      metadata,
    });
    const minimalHeader = lineOf({ kind: "header", version: RUN_BUNDLE_VERSION, seq: 0, metadata: { truncated: true } });
    // Reserve room for the (up to) two trailer lines so the caps hold for the whole file.
    const reserveBytes = Math.min(1_024, Math.floor(maxBytes / 4));
    if (Buffer.byteLength(header, "utf8") > maxBytes - reserveBytes) {
      header = minimalHeader;
    }

    const recordLines: string[] = [];
    let usedBytes = Buffer.byteLength(header, "utf8") + 1;
    let dropped = 0;
    let dropReason: "maxBytes" | "maxLines" | undefined;
    for (const [index, record] of input.records.entries()) {
      const line = lineOf({
        kind: "record",
        seq: index + 1,
        atMs: record.atMs ?? index,
        source: record.source,
        data: sanitizeForBundle(record.data),
      });
      const lineBytes = Buffer.byteLength(line, "utf8") + 1;
      const overLines = 1 + recordLines.length + 1 + 2 > maxLines;
      const overBytes = usedBytes + lineBytes + reserveBytes > maxBytes;
      if (overLines || overBytes) {
        dropped += 1;
        dropReason ??= overLines ? "maxLines" : "maxBytes";
        continue;
      }
      recordLines.push(line);
      usedBytes += lineBytes;
    }

    const buildTrailer = (droppedCount: number): string[] => {
      const trailer: string[] = [];
      let seq = recordLines.length + 1;
      if (droppedCount > 0) {
        trailer.push(lineOf({ kind: "truncated", seq, reason: dropReason ?? "maxBytes", droppedRecords: droppedCount }));
        seq += 1;
      }
      trailer.push(
        lineOf({
          kind: "summary",
          seq,
          ...outcome,
          recordCount: recordLines.length,
          droppedRecords: droppedCount,
          truncated: droppedCount > 0,
        }),
      );
      return trailer;
    };

    let lines = [header, ...recordLines, ...buildTrailer(dropped)];
    // The reserve is an estimate; enforce the byte cap exactly by shedding tail records.
    while (Buffer.byteLength(lines.join("\n"), "utf8") + 1 > maxBytes && recordLines.length > 0) {
      recordLines.pop();
      dropped += 1;
      dropReason ??= "maxBytes";
      lines = [header, ...recordLines, ...buildTrailer(dropped)];
    }
    if (Buffer.byteLength(lines.join("\n"), "utf8") + 1 > maxBytes) {
      // Degenerate caps: fall back to the smallest well-formed bundle that fits.
      lines = [minimalHeader, ...buildTrailer(dropped)];
    }

    const path = bundleFilePath(input.options);
    mkdirSync(input.options.dir, { recursive: true });
    writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
    return path;
  } catch {
    return undefined;
  }
}

export interface ParsedRunBundle {
  readonly header: Readonly<Record<string, unknown>> | undefined;
  readonly records: readonly Readonly<Record<string, unknown>>[];
  readonly summary: Readonly<Record<string, unknown>> | undefined;
  readonly truncated: boolean;
  readonly lines: readonly Readonly<Record<string, unknown>>[];
}

/** Parses a bundle written by {@link writeRunBundle}; throws when a line is not valid JSON. */
export function readRunBundle(path: string): ParsedRunBundle {
  const lines: Readonly<Record<string, unknown>>[] = readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line, index) => {
      try {
        return JSON.parse(line) as Record<string, unknown>;
      } catch (error) {
        throw new Error(`run bundle ${path}:${String(index + 1)} is not valid JSON: ${String(error)}`);
      }
    });
  return {
    header: lines.find((line) => line["kind"] === "header"),
    records: lines.filter((line) => line["kind"] === "record"),
    summary: lines.find((line) => line["kind"] === "summary"),
    truncated: lines.some((line) => line["kind"] === "truncated") || lines.some((line) => line["truncated"] === true),
    lines,
  };
}
