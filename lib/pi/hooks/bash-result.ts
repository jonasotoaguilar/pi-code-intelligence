import { isAbsolute, resolve } from "node:path";

import Type from "typebox";
import Value from "typebox/value";
import type { ExtensionAPI, ToolResultEventResult } from "@earendil-works/pi-coding-agent";

import type { Config } from "../../../contracts/config.ts";
import type { CaptureLevel, Completeness } from "../../../contracts/ports.ts";
import type { TelemetryOutcome, TelemetryShapingOutcome } from "../../../contracts/telemetry.ts";
import type { ExploreResult } from "../../../contracts/tools.ts";
import {
  BASH_ANNOTATION_DEADLINE_MS,
  BASH_ANNOTATION_MAX_BYTES,
  BASH_ANNOTATION_MAX_LINES,
  BASH_PATH_SEARCH_ALTERNATIVE,
  BASH_PATH_SEARCH_COMMANDS,
  BASH_RANGED_READ_ALTERNATIVE,
  BASH_RANGED_READ_COMMAND,
  BASH_READ_ALTERNATIVE,
  BASH_READ_COMMAND,
  BASH_SEARCH_ALTERNATIVE,
  BASH_SEARCH_COMMANDS,
  bashDefinitionLine,
  bashGraphSkippedLine,
} from "../../../contracts/tools.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import type { CaptureLevels, CaptureRequest, RecallService } from "../../context/recall/service.ts";
import {
  AUGMENTATION_ANNOTATION_CLOSE,
  AUGMENTATION_ANNOTATION_OPEN,
  annotationBlock,
  appendAnnotation,
  bashSearchObservation,
} from "../../intelligence/augmentation/index.ts";
import {
  failureAnnotationBlock,
  isFailureReportAdapter,
  retrieveFailures,
} from "../../intelligence/failures/index.ts";
import { DEFAULT_EXPLORE_BUDGETS } from "../../intelligence/retrieval/budgets.ts";
import { retrieveExploration } from "../../intelligence/retrieval/retrieve.ts";
import { selectAdapter } from "../../output/adapters/index.ts";
import { executionOutcome, shapeBashResult, type ShapeBashOutput } from "../../output/pipeline.ts";
import { classifyScript, type ScriptClassification } from "../../shell/classification.ts";
import type { ExplorePlan } from "../tools/explore.ts";
import {
  createGuidanceLatch,
  rearmLatchForResultEvent,
  type GuidanceLatch,
} from "./guidance-latch.ts";
import {
  createIncrementalResults,
  type IncrementalComparisonRequest,
  type IncrementalResults,
} from "./incremental-results.ts";
import type { TelemetryRecorder, TelemetrySpan } from "../../telemetry/recorder.ts";
import {
  produceFromCaptured,
  renderStaticEvidenceLines,
  type StaticProducerResult,
} from "../../intelligence/context/static-wiring.ts";

/**
 * Bash result hook: the native tool executed the command; this observer stores what it captured
 * and may re-render the model-facing text ([ADR-0004](../../../docs/adrs/0004-bash-capture.md)).
 *
 * What it never does: change `isError`, change `details`, replace `structuredContent`, execute
 * anything, read a path a command printed, or modify a nested call made by another tool. A
 * result it cannot read, or any failure at all, is passed through unchanged.
 */

/** Everything the hook reads is validated as plain data first, because the host shape is external. */
const StructuredContentSchema = Type.Object({
  output: Type.Optional(Type.String()),
  exit_code: Type.Optional(Type.Number()),
  truncated: Type.Optional(Type.Boolean()),
  full_output_path: Type.Optional(Type.String()),
  full_output_error: Type.Optional(Type.String()),
});

const TruncationSchema = Type.Object({
  truncated: Type.Optional(Type.Boolean()),
  totalLines: Type.Optional(Type.Integer({ minimum: 0 })),
  totalBytes: Type.Optional(Type.Integer({ minimum: 0 })),
  outputLines: Type.Optional(Type.Integer({ minimum: 0 })),
  outputBytes: Type.Optional(Type.Integer({ minimum: 0 })),
});

const DetailsSchema = Type.Object({
  truncation: Type.Optional(TruncationSchema),
  fullOutputPath: Type.Optional(Type.String()),
  fullOutputError: Type.Optional(Type.String()),
});

const TextBlockSchema = Type.Object({ type: Type.Literal("text"), text: Type.String() });
const ContentSchema = Type.Array(TextBlockSchema);

const BashResultEventSchema = Type.Object({
  toolName: Type.Literal("bash"),
  toolCallId: Type.String({ minLength: 1 }),
  parentToolCallId: Type.Optional(Type.String()),
  input: Type.Object({ command: Type.Optional(Type.String()), workdir: Type.Optional(Type.String()) }),
  content: ContentSchema,
  isError: Type.Boolean(),
});

/** What the host reported about one bash call, in the vocabulary the store and renderer use. */
export interface BashFacts {
  command: string;
  /** The model-facing text as delivered, before any shaping. */
  visibleText: string;
  /** The complete output this side holds; equal to `visibleText` when there is no structured one. */
  capturedText: string;
  /** Absent when the host reported no exit status: it stays unknown. */
  exitCode?: number;
  captureLevel: CaptureLevel;
  completeness: Completeness;
  /** Lines and bytes the display cut, and the totals it cut them from. */
  displayOmitted?: { lines: number; bytes: number; totalLines: number; totalBytes: number };
  /** True when the host reported the capture itself truncated (`structuredContent.truncated` or `details.truncation.truncated`): counts from it are partial, never clean. */
  truncated?: boolean;
  /** True when the host moved the complete output to a file instead of the visible text. */
  spilled: boolean;
}

export interface BashResultDeps {
  features(): {
    outputShaping: boolean;
    recall: boolean;
    incrementalResults?: boolean;
    /** E02: annotate a capture the pipeline already recognizes as a literal search. */
    augmentation?: boolean;
    /** E04: retrieve the exact current source of the new and modified failures of a capture. */
    failureRetrieval?: boolean;
    /** Slice 3: produce normalized static/test evidence from this capture. Absent/false: no parse, no record, result untouched. */
    staticAnalysis?: boolean;
  };
  /** Slice 3: receives each recognized producer result (composition records it for the claim gate). Never called while the gate is off. */
  onStaticEvidence?: (evidence: StaticProducerResult, facts: BashFacts) => void;
  /** Undefined when the recall store is not open: the result then passes through unchanged. */
  recallService(): RecallService | undefined;
  scope(): { workspaceId: string; sessionId: string; branchId: string };
  /** Injected by the composition root; absent, nothing is measured. */
  telemetry?: () => TelemetryRecorder | undefined;
  /**
   * Workspace root and the call's cwd, for the operation fingerprint. Absent, no fingerprint
   * exists and every result is rendered in full.
   */
  workspace?: () => { root: string; cwd: string } | undefined;
  /**
   * The resolved `output` profile. Its mode and retention bounds decide what may be rendered
   * incrementally (O06); absent, no delta is emitted.
   */
  output?: () => Config["output"] | undefined;
  /** The session's incremental record; injected in tests, created by the registration otherwise. */
  incremental?: IncrementalResults;
  /**
   * The composed plan for the annotation's one graph query (T10), exactly as `grep` and `read` take
   * it. Absent or denied, the block states the alternative and never a range.
   */
  authorization?: () => ExplorePlan;
  /**
   * The one-shot guidance latch (T1). Absent, the registration creates its own; a failure-shaped
   * caller may inject one to share the slice state. A latch is set only when an annotation is
   * actually appended, and cleared only as `guidance-latch.ts` states.
   */
  guidanceLatch?: GuidanceLatch;
  /**
   * The conservative classifier, injected only so a fixture can count parses: the arm must not
   * classify a capture the output pipeline already classified, and never classifies one twice.
   */
  classify?: (command: string) => ScriptClassification;
  /**
   * Called with the resolved target workdir when a proven successful
   * possible-mutation `bash` result is observed (exit code 0, or no reported
   * exit code and no error flag). Provably read-only single commands are
   * skipped. The composition forwards it to the CIE manager as a
   * possible-mutation signal for the workspace containing that workdir.
   * A throwing callback is swallowed and never changes the result.
   */
  onSuccessfulBash?: (cwd: string | undefined) => void;
  /**
   * Verification Context observer (ADR-0021): receives the facts of every bash
   * result the host reports, before any shaping. The composition decides
   * whether the `features.verificationContext` gate records anything; this
   * hook never records, executes or rewrites on its own. A throwing callback
   * is swallowed and never changes the result.
   */
  onBashResult?: (facts: BashFacts) => void;
}

function bashCwdOf(value: unknown): string | undefined {
  const cwd = (value as { cwd?: unknown } | undefined)?.cwd;
  return typeof cwd === "string" && cwd.length > 0 ? cwd : undefined;
}

/**
 * The bash call's resolved target workdir: `event.input.workdir` when present
 * (absolute as-is; relative resolved against the call cwd), else the call cwd
 * (`ctx.cwd`, then `event.cwd`). The result event retains the call args even
 * though the host passes the workdir into its execution ctx only.
 */
function bashTargetWorkdirOf(event: unknown, ctx: unknown): string | undefined {
  const callCwd = bashCwdOf(ctx) ?? bashCwdOf(event);
  const input = (event as { input?: unknown } | undefined)?.input;
  const workdir = (input as { workdir?: unknown } | undefined)?.workdir;
  if (typeof workdir !== "string" || workdir.trim().length === 0) return callCwd;
  if (isAbsolute(workdir)) return resolve(workdir);
  return callCwd !== undefined ? resolve(callCwd, workdir) : resolve(workdir);
}

/**
 * Per-command option allowlists for the read-only predicate. Every option
 * letter/name not listed here counts as a possible mutation: a false-positive
 * freshness note is cheap, a missed write is a stale index. Options taking a
 * value may carry it attached (`-n5`, `--lines=5`) or as the next word.
 */
interface OptionSpec {
  readonly shortSafe?: string;
  readonly shortValue?: string;
  readonly longSafe?: ReadonlySet<string>;
  readonly longValue?: ReadonlySet<string>;
  /** Long options whose value is only accepted attached via `=` (never consume the next word). */
  readonly longOptional?: ReadonlySet<string>;
  readonly allowNumericShort?: boolean;
}

function longSet(...names: string[]): ReadonlySet<string> {
  return new Set(names);
}

const READ_ONLY_OPTION_SPECS: Readonly<Record<string, OptionSpec>> = {
  pwd: { shortSafe: "LP", longSafe: longSet("help", "version", "logical", "physical") },
  ls: {
    shortSafe: "1aAbBcCdFfgGhHiklLmnopqrRsStUuvxXZ", shortValue: "ITw",
    longSafe: longSet("all", "almost-all", "author", "directory", "dired", "escape", "file-type", "full-time", "group-directories-first", "help", "human-readable", "ignore-backups", "inode", "kibibytes", "literal", "numeric-uid-gid", "quote-name", "recursive", "reverse", "size", "version"),
    longValue: longSet("block-size", "format", "ignore", "indicator-style", "quoting-style", "sort", "time", "time-style", "tabsize", "width"),
    longOptional: longSet("color", "classify", "hyperlink"),
  },
  cat: { shortSafe: "AbenstTuv", longSafe: longSet("show-all", "show-ends", "number", "show-line-numbers", "number-nonblank", "squeeze-blank", "show-nonprinting", "show-tabs", "help", "version") },
  head: { shortSafe: "qv", shortValue: "nc", allowNumericShort: true, longSafe: longSet("quiet", "silent", "verbose", "help", "version"), longValue: longSet("lines", "bytes") },
  tail: { shortSafe: "qvFf", shortValue: "nc", allowNumericShort: true, longSafe: longSet("quiet", "silent", "verbose", "follow", "retry", "help", "version"), longValue: longSet("lines", "bytes", "sleep-interval", "pid") },
  wc: { shortSafe: "clmwL", longSafe: longSet("bytes", "chars", "lines", "words", "max-line-length", "help", "version"), longValue: longSet("files0-from") },
  grep: {
    shortSafe: "FGHLhinoqPRrsStUuvwxl", shortValue: "ABCdefmy",
    longSafe: longSet("help", "version", "extended-regexp", "fixed-strings", "basic-regexp", "perl-regexp", "ignore-case", "no-ignore-case", "invert-match", "line-number", "no-line-number", "with-filename", "no-filename", "no-messages", "quiet", "silent", "count", "only-matching", "files-with-matches", "files-without-match", "byte-offset", "line-buffered", "no-link", "recursive", "text", "binary", "word-regexp", "line-regexp"),
    longValue: longSet("regexp", "file", "max-count", "context", "after-context", "before-context", "exclude", "exclude-from", "exclude-dir", "include", "directories", "devices", "binary-files", "label", "group-separator"),
    longOptional: longSet("color"),
  },
  rg: {
    shortSafe: "FHhiIlNnoqsSUuvwxacz", shortValue: "ABCdefgjMmrTt",
    longSafe: longSet("help", "version", "files", "hidden", "no-hidden", "ignore", "no-ignore", "line-number", "no-line-number", "column", "no-column", "heading", "no-heading", "with-filename", "no-filename", "files-with-matches", "files-without-match", "count", "only-matching", "invert-match", "word-regexp", "line-regexp", "fixed-strings", "case-sensitive", "ignore-case", "smart-case", "text", "multiline", "no-multiline", "search-zip", "no-search-zip", "follow", "no-follow", "unrestricted", "vimgrep", "json", "stats", "no-stats", "pcre2", "no-pcre2", "text"),
    longValue: longSet("regexp", "file", "max-count", "max-depth", "max-columns", "context", "after-context", "before-context", "glob", "ignore-file", "type", "type-not", "replace", "threads", "sort", "max-filesize", "encoding", "context-separator", "field-context-separator", "field-match-separator", "hyperlink-format", "colors"),
  },
  stat: { shortSafe: "lt", shortValue: "cf", longSafe: longSet("dereference", "help", "version", "terse"), longValue: longSet("format", "printf") },
  file: { shortSafe: "bikLlzZ", shortValue: "fm", longSafe: longSet("brief", "continue", "mime", "mime-type", "mime-encoding", "help", "version", "no-dereference", "dereference"), longValue: longSet("files-from", "magic-file") },
  du: { shortSafe: "acdHhklLmPSstxX", shortValue: "B", longSafe: longSet("all", "apparent-size", "summarize", "one-file-system", "separate-dirs", "dereference", "human-readable", "si", "help", "version", "total"), longValue: longSet("block-size", "exclude", "threshold", "max-depth") },
  df: { shortSafe: "ahHikPlmT", longSafe: longSet("all", "human-readable", "si", "inodes", "print-type", "total", "help", "version"), longValue: longSet("block-size", "type", "exclude-type") },
  ps: { shortSafe: "AdefghHjlLmNorsSTuUvwxXy", shortValue: "op", allowNumericShort: true, longSafe: longSet("help", "version", "no-headers", "headers", "ax", "aux", "ef", "forest") },
  date: { shortSafe: "IuR", shortValue: "dr", longSafe: longSet("help", "version", "iso-8601", "rfc-2822", "rfc-3339", "universal", "utc"), longValue: longSet("date", "reference", "file") },
  whoami: { longSafe: longSet("help", "version") },
  id: { shortSafe: "agnpru", longSafe: longSet("help", "version", "all", "groups", "only", "name", "real", "context") },
  uname: { shortSafe: "snrmvpaio", longSafe: longSet("help", "version", "kernel-name", "nodename", "kernel-release", "kernel-version", "machine", "processor", "hardware-platform", "operating-system", "all"), longOptional: longSet("iso-8601") },
  echo: { shortSafe: "neE", longSafe: longSet("help", "version") },
  printf: { longSafe: longSet("help", "version") },
  which: { shortSafe: "a", longSafe: longSet("help", "version", "all") },
  basename: { shortSafe: "a", shortValue: "s", longSafe: longSet("help", "version", "multiple", "suffix"), longValue: longSet("suffix") },
  dirname: { shortSafe: "z", longSafe: longSet("help", "version", "zero-terminated") },
  readlink: { shortSafe: "efmnqsv", longSafe: longSet("help", "version", "canonicalize", "canonicalize-existing", "canonicalize-missing", "no-newline", "quiet", "silent", "verbose") },
  realpath: { shortSafe: "eqs", longSafe: longSet("help", "version", "canonicalize-existing", "canonicalize-missing", "missing", "no-symlinks", "relative-to", "relative-base", "strip", "zero-terminated"), longValue: longSet("relative-to", "relative-base") },
};

/** True when every option word in `args` is recognised by `spec`; `--` ends option parsing. */
function optionsAreRecognised(args: readonly string[], spec: OptionSpec): boolean {
  // A value-taking option written without `=` consumes the next word only
  // when that word is not itself option-like: otherwise a following write
  // option (`--output=...`, `--ext-diff`, anything unrecognised) could hide
  // as the previous option's "value" and escape detection. The rare exotic
  // value that genuinely starts with `-` then costs one false-positive
  // freshness note, never a missed write.
  const nextIsOptionLike = (index: number): boolean => {
    const next = args[index];
    return next !== undefined && next.length > 1 && next.startsWith("-");
  };
  let optionsEnded = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (optionsEnded || arg === "-" || !arg.startsWith("-") || arg === "") continue;
    if (arg === "--") { optionsEnded = true; continue; }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      if (spec.longSafe?.has(name) === true || spec.longOptional?.has(name) === true) continue;
      if (spec.longValue?.has(name) === true) { if (eq < 0 && !nextIsOptionLike(i + 1)) i += 1; continue; }
      return false;
    }
    if (spec.allowNumericShort === true && /^-\d+$/u.test(arg)) continue;
    const chars = arg.slice(1);
    for (let j = 0; j < chars.length; j += 1) {
      const ch = chars[j] ?? "";
      if (spec.shortValue?.includes(ch) === true) {
        // The rest of the word is the value; with nothing attached, the next
        // word is — unless it is option-like (see above).
        if (j === chars.length - 1 && !nextIsOptionLike(i + 1)) i += 1;
        break;
      }
      if (spec.shortSafe?.includes(ch) !== true) return false;
    }
  }
  return true;
}

const FIND_VALUE_PREDICATES: ReadonlySet<string> = new Set([
  "-amin", "-anewer", "-atime", "-cmin", "-cnewer", "-context", "-ctime", "-fstype", "-gid", "-group", "-ilname", "-iname", "-inum", "-ipath", "-iregex", "-iwholename", "-links", "-lname", "-maxdepth", "-mindepth", "-mmin", "-mtime", "-name", "-newer", "-path", "-perm", "-printf", "-regex", "-samefile", "-size", "-type", "-uid", "-used", "-user", "-wholename", "-D",
]);
const FIND_BOOL_PREDICATES: ReadonlySet<string> = new Set([
  "-a", "-and", "-depth", "-empty", "-executable", "-false", "-follow", "-help", "-ignore_readdir_race", "-ls", "-mount", "-nogroup", "-noignore_readdir_race", "-noleaf", "-not", "-nouser", "-o", "-or", "-print", "-print0", "-prune", "-quit", "-readable", "-true", "-version", "-writable", "-xdev",
]);

/** `find` is read-only only with recognised predicates: write predicates (`-delete`/`-exec*`/`-ok*`/`-fprint*`/`-fprintf`/`-fls`) and any unknown predicate refuse. */
function findIsReadOnly(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (!arg.startsWith("-")) continue;
    if (FIND_BOOL_PREDICATES.has(arg)) continue;
    if (FIND_VALUE_PREDICATES.has(arg) || /^-newer[acmy][acmt]$/u.test(arg)) { i += 1; continue; }
    return false;
  }
  return true;
}

/**
 * The provably read-only Git surface is deliberately minimal. Only
 * `git status` in recognised forms (below) and the exact
 * `git branch --show-current` count as read-only; every other git command
 * counts as a possible mutation. Proving `git diff`/`git show`/`git log`
 * forms safe is unsound: repo config (`diff.external`,
 * `diff.<driver>.textconv`) and gitattributes can make the diff machinery
 * execute configured external diff/textconv drivers that may write files,
 * and Git's option surface (required-value options hiding following
 * options, diff-producing forms such as `--check`, pickaxe `-S`/`-G`,
 * line history `-L`, `--binary`, …) is too large to prove soundly. A
 * false-positive freshness note is cheap (debounced); a missed write is a
 * stale index, so the allowlist stays tiny on purpose. Only safe
 * non-verbose `git status` forms stay read-only: verbose status
 * (`-v`/`--verbose`, including combined short forms) can emit patch
 * output (`diff --git ...` for a staged file), so it counts as a
 * possible mutation.
 *
 * Short letters also cover the attached values of `-u[=<mode>]`
 * (`-uno`, `-uall`, `-unormal`).
 */
const GIT_STATUS_OPTION_SPEC: OptionSpec = {
  // No `v`: verbose status (`-v`/`--verbose`) can emit patch output and is a possible mutation.
  shortSafe: "sbznoualrm",
  longSafe: longSet("short", "branch", "show-stash", "ahead-behind", "no-ahead-behind", "long", "no-renames", "no-column"),
  longOptional: longSet("porcelain", "ignored", "untracked-files", "find-renames", "renames", "color", "column"),
};

/**
 * True only for a single simple command that provably cannot mutate files:
 * the conservative classifier must see one plain command (any pipe, list,
 * redirection, expansion, glob or unknown wrapper is not simple, hence never
 * read-only here), its basename must be a known read-only/trivial command,
 * and every option must be recognised by that command's allowlist (so
 * write-capable forms such as `git diff --output=patch`, `rg --pre-glob`,
 * `find -fprint out` and `sed -i` — `sed` is not allowlisted at all — are
 * refused). `test`/`true` expressions themselves cannot write files.
 * Everything else counts as a possible mutation; the watcher and mutation
 * hooks catch actual edits.
 */
export function isProvablyReadOnlyBashCommand(command: string): boolean {
  let classification: ScriptClassification;
  try {
    classification = classifyScript(command);
  } catch {
    return false;
  }
  if (classification.shape !== "simple") return false;
  const [rawCommand = "", ...args] = classification.words;
  const commandWord = rawCommand.replace(/^.*\//u, "").toLowerCase();
  if (commandWord === "true" || commandWord === "test") return true;
  if (commandWord === "find") return findIsReadOnly(args);
  if (commandWord === "git") {
    // Conservative allowlist only (see GIT_STATUS_OPTION_SPEC): `git status`
    // in recognised non-verbose forms (= safe non-verbose status arguments; the simple-command
    // shape above already refuses redirections, pipes and other shell
    // constructs) and the exact `git branch --show-current`. Everything else
    // — every `git diff`, `git show` and `git log` form, with or without
    // `--no-ext-diff`/`--no-textconv`, `--check`, `--output` tricks, pickaxe
    // or line-history options — is a possible mutation.
    let i = 0;
    while (i < args.length) {
      const arg = args[i] ?? "";
      if (arg === "-C") { i += 2; continue; }
      if (arg === "--no-pager") { i += 1; continue; }
      break;
    }
    const sub = args[i];
    const subArgs = args.slice(i + 1);
    if (sub === "status") return optionsAreRecognised(subArgs, GIT_STATUS_OPTION_SPEC);
    if (sub === "branch") return subArgs.length === 1 && subArgs[0] === "--show-current";
    return false;
  }
  if (commandWord === "node") {
    return args.length === 1 && (args[0] === "-v" || args[0] === "--version" || args[0] === "-version");
  }
  if (commandWord === "rg") return optionsAreRecognised(args, READ_ONLY_OPTION_SPECS["rg"] as OptionSpec);
  const spec = READ_ONLY_OPTION_SPECS[commandWord];
  if (spec === undefined) return false;
  return optionsAreRecognised(args, spec);
}

export const RECALL_OMITTED_LABEL = "Recall: ";

/** Validated reading of one `tool_result` payload; `undefined` means "not a shape we handle". */
export function readBashFacts(event: unknown): BashFacts | undefined {
  if (!Value.Check(BashResultEventSchema, event)) {
    return undefined;
  }
  const record = event as Record<string, unknown>;
  const command = (record["input"] as { command?: string }).command;
  if (command === undefined) {
    return undefined;
  }
  const visibleText = (record["content"] as Array<{ text: string }>).map((block) => block.text).join("\n");

  const detailsValue = record["details"];
  const details = Value.Check(DetailsSchema, detailsValue) ? (detailsValue as Details) : undefined;
  const structuredValue = record["structuredContent"];
  const structured =
    structuredValue !== undefined && Value.Check(StructuredContentSchema, structuredValue)
      ? (structuredValue as Structured)
      : undefined;

  const displayOmitted = omittedByDisplay(details);
  const spilled =
    structured?.full_output_path !== undefined || details?.fullOutputPath !== undefined;

  if (structured === undefined) {
    // Timeout, abort or an unusable payload: only the visible text exists, and it is partial.
    return {
      command,
      visibleText,
      capturedText: visibleText,
      captureLevel: visibleText === "" ? "none" : "partial",
      completeness: "partial",
      spilled,
      ...(details?.truncation?.truncated === true ? { truncated: true } : {}),
      ...(displayOmitted === undefined ? {} : { displayOmitted }),
    };
  }

  const spillFailed = structured.full_output_error !== undefined || details?.fullOutputError !== undefined;
  const complete = structured.truncated !== true && !spillFailed;
  // Native truncation flag: structuredContent wins, details.truncation corroborates.
  // Display-only omission (details totals with truncated unset) does not set this.
  const captureTruncated = structured.truncated === true || details?.truncation?.truncated === true;
  const exitCode = typeof structured.exit_code === "number" ? structured.exit_code : undefined;
  return {
    command,
    visibleText,
    capturedText: structured.output ?? visibleText,
    ...(exitCode === undefined ? {} : { exitCode }),
    captureLevel: complete ? "host-received" : "partial",
    completeness: complete ? "complete" : "partial",
    spilled,
    ...(captureTruncated ? { truncated: true } : {}),
    ...(displayOmitted === undefined ? {} : { displayOmitted }),
  };
}

interface Structured {
  output?: string;
  exit_code?: number;
  truncated?: boolean;
  full_output_path?: string;
  full_output_error?: string;
}

interface Details {
  truncation?: {
    truncated?: boolean;
    totalLines?: number;
    totalBytes?: number;
    outputLines?: number;
    outputBytes?: number;
  };
  fullOutputPath?: string;
  fullOutputError?: string;
}

function omittedByDisplay(
  details: Details | undefined,
): { lines: number; bytes: number; totalLines: number; totalBytes: number } | undefined {
  const truncation = details?.truncation;
  if (truncation === undefined) {
    return undefined;
  }
  const totalLines = truncation.totalLines ?? 0;
  const totalBytes = truncation.totalBytes ?? 0;
  const shownLines = truncation.outputLines ?? 0;
  const shownBytes = truncation.outputBytes ?? 0;
  const lines = Math.max(0, totalLines - shownLines);
  const bytes = Math.max(0, totalBytes - shownBytes);
  if (totalLines === 0 && totalBytes === 0) {
    return undefined;
  }
  return { lines, bytes, totalLines, totalBytes };
}

/** The one factual line that makes an omitted suffix recoverable without re-running anything. */
export function recallOmittedLine(
  id: string,
  omitted: { lines: number; bytes: number; totalLines: number; totalBytes: number },
): string {
  return (
    `${RECALL_OMITTED_LABEL}${id} — display omitted ${omitted.lines} of ${omitted.totalLines} lines ` +
    `(${omitted.bytes} of ${omitted.totalBytes} bytes); the complete output was captured and not re-executed. ` +
    `Use the recall tool with id "${id}" to read it.`
  );
}

/* -------------------------------------------------------------------------- */
/* T10: one bounded annotation for a literal search or read                   */
/* -------------------------------------------------------------------------- */

/** The literal jobs a `bash` capture may be annotated for, one per tool that answers them. */
export type LiteralKind = "search" | "path-search" | "read" | "ranged-read";

/** A literal capture, read from the classifier's own verdict and nothing else. */
export interface LiteralCapture {
  readonly kind: LiteralKind;
  /** The command word the classifier read, basename only: `/usr/bin/cat` is `cat`. */
  readonly commandWord: string;
  /** The one identifier a text search names; absent unless the pattern is exactly one. */
  readonly symbol?: string;
}

/** One identifier and nothing else: only then is a pattern a name a graph can resolve. */
const IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** The only `sed` form that is a plain read: `-n`, one explicit range, one path. */
const SED_RANGE_PATTERN = /^[0-9]+(?:,[0-9]+)?p$/;

const SEARCH_COMMANDS: ReadonlySet<string> = new Set(BASH_SEARCH_COMMANDS);
const PATH_SEARCH_COMMANDS: ReadonlySet<string> = new Set(BASH_PATH_SEARCH_COMMANDS);

/**
 * What a capture is, if it is a literal search or read, from the conservative classifier's own
 * verdict: `words` exists only for a script that is one plain command, so a pipeline, a list, a
 * redirection, a background job, a glob, an expansion or an unknown wrapper is refused here without
 * anything being parsed a second time.
 */
export function literalCaptureOf(classification: ScriptClassification): LiteralCapture | undefined {
  if (classification.shape !== "simple") {
    return undefined;
  }
  const [command = "", ...args] = classification.words;
  const commandWord = command.replace(/^.*\//u, "");
  if (SEARCH_COMMANDS.has(commandWord)) {
    const pattern = args.find((arg) => !arg.startsWith("-"));
    return {
      kind: "search",
      commandWord,
      // A regex, a `-A 3` argument or a path is not one symbol: no name, and so no graph query.
      ...(pattern !== undefined && IDENTIFIER_PATTERN.test(pattern) ? { symbol: pattern } : {}),
    };
  }
  if (PATH_SEARCH_COMMANDS.has(commandWord)) {
    return { kind: "path-search", commandWord };
  }
  if (commandWord === BASH_READ_COMMAND) {
    // Every argument of a plain read is a path, so any flag refuses the block instead of guessing.
    if (args.length === 0 || args.some((arg) => arg.startsWith("-"))) {
      return undefined;
    }
    return { kind: "read", commandWord };
  }
  if (
    commandWord === BASH_RANGED_READ_COMMAND &&
    args.length === 3 &&
    args[0] === "-n" &&
    SED_RANGE_PATTERN.test(args[1] ?? "") &&
    !(args[2] ?? "").startsWith("-")
  ) {
    return { kind: "ranged-read", commandWord };
  }
  return undefined;
}

/**
 * One block, or `undefined`. Lines are given up from the end until the block fits the published cap,
 * so a claim is either printed whole or not at all: nothing is ever cut mid-sentence, and the naming
 * line is the last thing to go.
 */
export function boundedAnnotationBlock(lines: readonly string[]): string | undefined {
  const kept = lines.slice(0, BASH_ANNOTATION_MAX_LINES);
  for (let count = kept.length; count > 0; count -= 1) {
    const block = annotationBlock(kept.slice(0, count));
    if (block !== undefined && Buffer.byteLength(block, "utf8") <= BASH_ANNOTATION_MAX_BYTES) {
      return block;
    }
  }
  return undefined;
}

/** What the one graph query answered, or the state that keeps the block to the alternative. */
type BashDefinition =
  | {
      readonly status: "answered";
      readonly relativePath: string;
      readonly startLine: number;
      readonly endLine: number;
      readonly symbol?: string;
    }
  | { readonly status: "skipped"; readonly detail: string };

/** The published alternative sentence for each lane, unconditional under the single base-surface design. */
const LITERAL_ALTERNATIVES: Readonly<Record<LiteralKind, string>> = {
  search: BASH_SEARCH_ALTERNATIVE,
  "path-search": BASH_PATH_SEARCH_ALTERNATIVE,
  read: BASH_READ_ALTERNATIVE,
  "ranged-read": BASH_RANGED_READ_ALTERNATIVE,
};

/**
 * The one block a literal capture gains: the tool that does this job with structure, then the graph's
 * verified range when there is one, then the statement the output pipeline already established. It is
 * appended after the host's bytes, never in front of them, and it is never a second result.
 */
export function bashLiteralAnnotation(input: {
  readonly kind: LiteralKind;
  /** Absent when the pipeline's own verdict was reused and the command word was never read. */
  readonly commandWord?: string;
  readonly definition?: BashDefinition;
  readonly statement?: readonly string[];
}): string | undefined {
  const subject = input.commandWord === undefined ? "Search" : `\`${input.commandWord}\``;
  const lines = [`${subject}: ${LITERAL_ALTERNATIVES[input.kind]}`];
  if (input.definition?.status === "answered") {
    lines.push(
      bashDefinitionLine({
        relativePath: input.definition.relativePath,
        startLine: input.definition.startLine,
        endLine: input.definition.endLine,
        ...(input.definition.symbol === undefined ? {} : { symbol: input.definition.symbol }),
      }),
    );
  } else if (input.definition !== undefined) {
    lines.push(bashGraphSkippedLine(input.definition.detail));
  }
  if (input.statement !== undefined) {
    lines.push(...input.statement);
  }
  return boundedAnnotationBlock(lines);
}

/**
 * The verified definition of the one identifier a literal search names: the same structural port,
 * the same retrieval pipeline and the same request context shape the failure arm builds.
 *
 * `lazyIndex` is false exactly as `grep` passes it, so a `bash` call reads an index that already
 * exists or reports it missing and never pays a hidden build, and no textual provider is composed: a
 * graph that cannot answer is stated as such instead of being papered over with the text search the
 * capture already performed.
 */
async function structuralDefinition(
  deps: BashResultDeps,
  toolCallId: string,
  symbol: string,
): Promise<BashDefinition> {
  try {
    const plan = deps.authorization?.();
    if (plan === undefined) {
      return { status: "skipped", detail: "is not composed for this session" };
    }
    if (plan.status !== "authorized") {
      return { status: "skipped", detail: `was not authorized (${plan.denial.code})` };
    }
    const workspace = deps.workspace?.();
    if (workspace === undefined) {
      return { status: "skipped", detail: "has no workspace to query" };
    }
    const structural = plan.providers.structural;
    if (structural === undefined) {
      return { status: "skipped", detail: "is not composed for this workspace" };
    }
    const scope = deps.scope();
    const result = await retrieveExploration(
      {
        query: symbol,
        ctx: {
          workspace: { id: scope.workspaceId, root: workspace.root },
          sessionId: scope.sessionId,
          branchId: scope.branchId,
          callId: toolCallId,
          role: "unattributed",
          modelProfile: "unattributed",
          authorizedScope: {
            readRoots: [workspace.root],
            // Tool permissions are not read grants: the workspace root and nothing else.
            allowedTools: [],
            policyVersion: "bash-capture:annotation",
          },
          deadlineMs: BASH_ANNOTATION_DEADLINE_MS,
          // A `tool_result` handler receives no cancellation; the deadline is what bounds the call.
          signal: new AbortController().signal,
        },
      },
      {
        structural,
        lazyIndex: false,
        // One location, no source text, no expansion: the block carries a range, not an answer.
        budgets: {
          deadlineMs: BASH_ANNOTATION_DEADLINE_MS,
          maxItems: 3,
          snippetMaxItems: 0,
          expansionTargets: 0,
        },
      },
    );
    return definitionOf(result, symbol);
  } catch {
    // An annotation never costs the result the rest of this hook produced.
    return { status: "skipped", detail: "failed" };
  }
}

/**
 * The definition the graph actually verified, or the provider's own state. A missing, unready,
 * denied or failed provider is not an empty answer: it is reported with the provider's state,
 * naming no optional tool.
 */
function definitionOf(result: ExploreResult, symbol: string): BashDefinition {
  const provider = result.coverage.providers.find((entry) => entry.role === "structural");
  if (provider === undefined) {
    return { status: "skipped", detail: "was not asked" };
  }
  if (provider.status !== "answered") {
    const detail = provider.detail === undefined ? provider.status : `${provider.status}: ${provider.detail}`;
    return { status: "skipped", detail };
  }
  const primary = result.groups.find((group) => group.group === "primary")?.items ?? [];
  // Only a range the pipeline checked against current bytes is printed; a stale one is no range.
  const item = primary.find((entry) => entry.kind === "symbol" && entry.freshness === "current");
  if (item === undefined) {
    return { status: "skipped", detail: "answered without a verified definition for that name" };
  }
  return {
    status: "answered",
    relativePath: item.relativePath,
    startLine: item.startLine,
    endLine: item.endLine,
    symbol: item.symbol ?? symbol,
  };
}

/** One annotation block and the lane it belongs to; a latched lane yields no block at all. */
interface BashAnnotation {
  readonly block: string | undefined;
  readonly lane: LiteralKind | undefined;
}

/**
 * What the annotation arm says about one capture. The classifier is asked at most once, and not at
 * all when the output pipeline already classified the same bytes. A lane the guidance latch has
 * already annotated in this task/session slice yields no block — checked before the one graph
 * query is spent — and the caller sets the latch only once the block is actually appended.
 */
async function bashAnnotation(input: {
  readonly deps: BashResultDeps;
  readonly toolCallId: string;
  readonly classify: () => ScriptClassification;
  readonly shape: ShapeBashOutput | undefined;
  readonly latch?: GuidanceLatch;
}): Promise<BashAnnotation> {
  if (input.shape === undefined) {
    const classification = input.classify();
    const capture = literalCaptureOf(classification);
    if (capture === undefined) {
      return { block: undefined, lane: undefined };
    }
    if (input.latch?.isLatched(capture.kind) === true) {
      return { block: undefined, lane: capture.kind };
    }
    const definition =
      capture.symbol === undefined ? undefined : await structuralDefinition(input.deps, input.toolCallId, capture.symbol);
    const statement = bashSearchObservation({
      simple: classification.shape === "simple",
      recognized: classification.shape === "simple" && selectAdapter({ words: classification.words }) === "search",
      ...(classification.words[0] === undefined
        ? {}
        : { commandWord: classification.words[0].replace(/^.*\//u, "") }),
    });
    return {
      block: bashLiteralAnnotation({
        kind: capture.kind,
        commandWord: capture.commandWord,
        ...(definition === undefined ? {} : { definition }),
        ...(statement === undefined ? {} : { statement: blockLines(statement) }),
      }),
      lane: capture.kind,
    };
  }
  // The pipeline already classified the capture, so no command word and no pattern exist here and
  // the arm never parses the same bytes twice; a recognised search report is still named.
  if (input.shape.attribution.adapter !== "search") {
    return { block: undefined, lane: undefined };
  }
  if (input.latch?.isLatched("search") === true) {
    return { block: undefined, lane: "search" };
  }
  const normalized = input.shape.normalized;
  const counts =
    normalized !== undefined && normalized.kind === "search"
      ? { matches: normalized.matches.length, files: normalized.fileCount }
      : undefined;
  const statement = bashSearchObservation({ simple: true, recognized: true, ...(counts ?? {}) });
  return {
    block: bashLiteralAnnotation({
      kind: "search",
      ...(statement === undefined ? {} : { statement: blockLines(statement) }),
    }),
    lane: "search",
  };
}

/**
 * The statement lines of a block the augmentation module already owns, so that wording has one source
 * of truth. A block whose delimiters are not the published ones contributes nothing.
 */
function blockLines(block: string): string[] {
  const lines = block.split("\n");
  if (lines.length < 3 || lines[0] !== AUGMENTATION_ANNOTATION_OPEN) {
    return [];
  }
  if (lines[lines.length - 1] !== AUGMENTATION_ANNOTATION_CLOSE) {
    return [];
  }
  return lines.slice(1, -1);
}

function captureRequest(event: Record<string, unknown>, facts: BashFacts, deps: BashResultDeps): CaptureRequest {
  const scope = deps.scope();
  return {
    branchId: scope.branchId,
    callId: String(event["toolCallId"]),
    toolName: "bash",
    command: facts.command,
    outputText: facts.capturedText,
    ...(facts.exitCode === undefined ? {} : { exitCode: facts.exitCode }),
    captureLevel: facts.captureLevel,
    completeness: facts.completeness,
  };
}

/**
 * The two derived snapshots of a shaped result: the serialized normalized record and the rendered
 * text this hook delivers. A form the pipeline did not produce stays absent, never empty.
 */
function captureLevels(shape: ShapeBashOutput): CaptureLevels {
  return {
    ...(shape.normalized === undefined ? {} : { normalized: JSON.stringify(shape.normalized) }),
    ...(shape.rendered === undefined ? {} : { rendered: shape.rendered.text }),
  };
}

/** What the observer learned from one result, for the result itself and for telemetry. */
interface ObservedBashResult {
  result?: ToolResultEventResult;
  facts?: BashFacts;
  /** Present only when the shaping engine actually ran. */
  shape?: ShapeBashOutput;
}

/**
 * The capture E04 may compare: only a report the output pipeline already parsed and attributed to a
 * failure adapter. `flag` is the arm's own gate, so a flag-off call builds nothing at all.
 */
function failureCaptureRequest(
  facts: BashFacts,
  shape: ShapeBashOutput | undefined,
  flag: boolean,
  recallId: string | undefined,
): IncrementalComparisonRequest | undefined {
  const record = shape?.normalized;
  if (!flag || record === undefined || !isFailureReportAdapter(shape?.attribution.adapter)) {
    return undefined;
  }
  return {
    command: facts.command,
    record,
    execution: executionOutcome(facts.exitCode),
    completeness: facts.completeness,
    exhaustive: shape?.exhaustive === true,
    ...(recallId === undefined ? {} : { recall: { id: recallId } }),
  };
}

/**
 * The request context of one failure read. A `tool_result` handler receives no deadline and no
 * cancellation, so the call takes the same per-call bound `explore` uses and a signal nothing can
 * abort; the bound is what limits it. Role and profile are recorded as unattributed because a Bash
 * capture runs outside the role routing, and the verified reader never reads either field.
 */
function failureContext(deps: BashResultDeps, toolCallId: string): RequestContext | undefined {
  const workspace = deps.workspace?.();
  if (workspace === undefined) {
    return undefined;
  }
  const scope = deps.scope();
  return {
    workspace: { id: scope.workspaceId, root: workspace.root },
    sessionId: scope.sessionId,
    branchId: scope.branchId,
    callId: toolCallId,
    role: "unattributed",
    modelProfile: "unattributed",
    authorizedScope: {
      readRoots: [workspace.root],
      // Tool permissions are not read grants: this arm grants the workspace root and nothing else.
      allowedTools: [],
      policyVersion: "bash-capture:failure-retrieval",
    },
    deadlineMs: DEFAULT_EXPLORE_BUDGETS.deadlineMs,
    signal: new AbortController().signal,
  };
}

/**
 * Pure step behind the registered handler: returns the hook result, or `undefined` to leave the
 * tool result exactly as the host produced it. `processed` is the per-session call-id guard, so a
 * call that reaches the hook twice is stored and shaped once.
 *
 * The measurement is a side channel: it observes the same facts the hook already read and never
 * contributes to the returned result.
 */
export async function processBashResult(
  event: unknown,
  deps: BashResultDeps | undefined,
  processed: Set<string>,
  incremental?: IncrementalResults,
  latch?: GuidanceLatch,
): Promise<ToolResultEventResult | undefined> {
  if (deps === undefined) {
    return undefined;
  }
  const guidance = latch ?? deps.guidanceLatch;
  if (guidance !== undefined) {
    // A successful direct result of a lane's own tool re-arms that lane. Every other result
    // (failed, cancelled, nested, malformed, unrelated, and `bash` itself) clears nothing.
    rearmLatchForResultEvent(guidance, event);
  }
  const span = beginBashSpan(telemetryRecorder(deps), event);
  const session = incremental ?? deps.incremental;
  const observed = await observeBashResult(event, deps, processed, span?.recording === true, session, guidance);
  endBashSpan(span, observed);
  return observed.result;
}

async function observeBashResult(
  event: unknown,
  deps: BashResultDeps,
  processed: Set<string>,
  recording: boolean,
  incremental: IncrementalResults | undefined,
  latch?: GuidanceLatch,
): Promise<ObservedBashResult> {
  try {
    const features = deps.features();
    const augment = features.augmentation === true;
    const failureRetrieval = features.failureRetrieval === true;
    const staticAnalysis = features.staticAnalysis === true;
    if (!features.outputShaping && !features.recall && !augment && !failureRetrieval && !staticAnalysis && !recording) {
      // With every arm off and nothing recording, the result is not even read.
      return {};
    }
    const facts = readBashFacts(event);
    if (facts === undefined) {
      return {};
    }
    if (!features.outputShaping && !features.recall && !augment && !failureRetrieval && !staticAnalysis) {
      // Nothing to store, shape or annotate; the call is still counted.
      return { facts };
    }
    const record = event as Record<string, unknown>;
    const toolCallId = String(record["toolCallId"]);
    if (processed.has(toolCallId)) {
      return { facts };
    }
    processed.add(toolCallId);
    const nested = record["parentToolCallId"] !== undefined;

    // A nested Codemode call is stored, never shaped: its contract belongs to the host.
    const shapes = features.outputShaping && !nested;
    /**
     * E02's observation for this capture. A nested call is never annotated, and the capture is
     * classified at most once: when the output pipeline ran, its own verdict and report are what the
     * observation restates, so the same bytes are never parsed a second time (T10).
     */
    let classification: ScriptClassification | undefined;
    let observation: string | undefined;
    let annotationLane: LiteralKind | undefined;
    let observed = false;
    const withAnnotation = async (text: string, shape: ShapeBashOutput | undefined): Promise<string> => {
      if (!augment || nested) {
        return text;
      }
      if (!observed) {
        observed = true;
        const annotation = await bashAnnotation({
          deps,
          toolCallId,
          classify: () => (classification ??= (deps.classify ?? classifyScript)(facts.command)),
          shape,
          ...(latch === undefined ? {} : { latch }),
        });
        observation = annotation.block;
        annotationLane = annotation.lane;
      }
      const appended = appendAnnotation(text, observation);
      if (appended !== text && observation !== undefined && annotationLane !== undefined) {
        // The latch is set only here: a block was computed for a lane and is actually appended.
        latch?.acquire(annotationLane);
      }
      return appended;
    };
    const shapeFor = (recallId?: string): ShapeBashOutput =>
      shapeBashResult({
        command: facts.command,
        outputText: facts.capturedText,
        ...(facts.exitCode === undefined ? {} : { exitCode: facts.exitCode }),
        captureLevel: facts.captureLevel,
        completeness: facts.completeness,
        isError: Boolean(record["isError"]),
        ...(recallId === undefined ? {} : { recallId }),
      });

    let shape: ShapeBashOutput | undefined;
    let recallId: string | undefined;
    if (features.recall) {
      const service = deps.recallService();
      if (service === undefined) {
        // No store, no reference: the result stays exactly as the host produced it, apart from the
        // annotation this session's augmentation arm may add.
        const annotated = await withAnnotation(facts.visibleText, shape);
        if (annotated === facts.visibleText) {
          return { facts };
        }
        return {
          facts,
          result: {
            content: [{ type: "text", text: annotated }],
            details: record["details"],
            structuredContent: record["structuredContent"] as ToolResultEventResult["structuredContent"],
          },
        };
      }
      const outcome = service.capture({
        ...captureRequest(record, facts, deps),
        // The snapshots are named after the record id, so they are produced once it exists.
        ...(shapes
          ? {
              levels: (id: string): CaptureLevels => {
                shape = shapeFor(id);
                return captureLevels(shape);
              },
            }
          : {}),
      });
      if (outcome.status === "unavailable") {
        return { facts };
      }
      recallId = outcome.id;
    }

    if (nested) {
      return { facts };
    }

    // A replayed capture stores nothing new, so its snapshots are produced here instead.
    if (shapes && shape === undefined) {
      shape = shapeFor(recallId);
    }

    // E04 failure-aware retrieval: only a capture the output pipeline already parsed as a failure
    // report can be one, so the arm reads the pipeline's own attribution and never parses again. The
    // comparison is taken from this session's record of the same operation before the incremental
    // arm records this capture, so both arms of one call compare against the same previous capture.
    const failureRequest = failureCaptureRequest(facts, shape, failureRetrieval && shapes, recallId);
    const failureComparison =
      failureRequest === undefined ? undefined : incremental?.comparison(failureRequest);

    let text = facts.visibleText;
    let changed = false;

    if (shape?.strategy === "rendered") {
      text = shape.text;
      changed = true;
    }

    // Incremental rendering (O06): only a normalized capture with a recovery reference can be a
    // delta, and only while `features.incrementalResults` is on. The delta replaces the
    // presentation; the stored rendered snapshot stays the complete full rendering, so recovery is
    // never a delta. The cost bound is the text this call would otherwise deliver, so a capture
    // whose full rendering was rejected is compared against its own bytes.
    const incrementalText =
      shapes &&
      shape?.normalized !== undefined &&
      recallId !== undefined &&
      features.incrementalResults === true
        ? incremental?.render({
            command: facts.command,
            record: shape.normalized,
            execution: executionOutcome(facts.exitCode),
            completeness: facts.completeness,
            exhaustive: shape.exhaustive,
            fullText: shape.strategy === "rendered" ? shape.text : facts.visibleText,
            recall: { id: recallId },
          }).text
        : undefined;
    if (incrementalText !== undefined) {
      text = incrementalText;
      changed = true;
    }

    if (
      recallId !== undefined &&
      facts.displayOmitted !== undefined &&
      facts.completeness === "complete"
    ) {
      text = `${text}${text.endsWith("\n") ? "" : "\n"}${recallOmittedLine(recallId, facts.displayOmitted)}`;
      changed = true;
    }

    // The augmentation arm comes last, so the recovery line stays the final instruction and the
    // annotation describes the result the hook is delivering.
    const annotated = await withAnnotation(text, shape);
    if (annotated !== text) {
      text = annotated;
      changed = true;
    }

    // The failure statement is its own delimited block after the augmentation block: when both arms
    // are on, the search observation keeps its exact bytes and neither claim is folded into the
    // other. Nothing above is reordered or rewritten, so this stays an append-only addition.
    if (failureRequest !== undefined && incremental !== undefined) {
      // The record is advanced for every failure capture, so the next call of the same operation has
      // a baseline to compare against even when this one had none.
      incremental.remember(failureRequest);
      const ctx = failureComparison === undefined ? undefined : failureContext(deps, toolCallId);
      if (failureComparison !== undefined && ctx !== undefined) {
        try {
          const failures = await retrieveFailures(
            { comparison: failureComparison, record: failureRequest.record, ctx },
            { enabled: () => failureRetrieval },
          );
          const block = failureAnnotationBlock(failures);
          if (block !== undefined) {
            text = appendAnnotation(text, block);
            changed = true;
          }
        } catch {
          // A failed annotation never costs the result the rest of this hook already produced.
        }
      }
    }

    // Slice 3: static/test evidence from this capture, only while its gate is on. The
    // producer parses already-captured bytes (never executes); unrecognized output
    // appends nothing and records nothing, and a producer failure never costs the result.
    if (staticAnalysis) {
      try {
        const evidence = produceFromCaptured({
          text: facts.capturedText,
          ...(facts.truncated === true ? { truncated: true } : {}),
          ...(facts.exitCode === undefined ? {} : { exitCode: facts.exitCode }),
          ...(deps.workspace?.() === undefined ? {} : { workspaceRoot: deps.workspace?.()?.root }),
        });
        if (evidence.recognized) {
          try {
            deps.onStaticEvidence?.(evidence, facts);
          } catch {
            // Recording never changes the delivered result.
          }
          const block = boundedAnnotationBlock([...renderStaticEvidenceLines(evidence)]);
          if (block !== undefined) {
            const appended = appendAnnotation(text, block);
            if (appended !== text) {
              text = appended;
              changed = true;
            }
          }
        }
      } catch {
        // A producer failure never costs the result the rest of this hook produced.
      }
    }

    if (!changed) {
      return { facts, ...(shape === undefined ? {} : { shape }) };
    }
    return {
      facts,
      ...(shape === undefined ? {} : { shape }),
      result: {
        content: [{ type: "text", text }],
        // The host drops both fields unless the hook returns them, and neither may change.
        details: record["details"],
        structuredContent: record["structuredContent"] as ToolResultEventResult["structuredContent"],
      },
    };
  } catch {
    // Never throw into the host: an unreadable result is a pass-through, not a failed call.
    return {};
  }
}

function telemetryRecorder(deps: BashResultDeps): TelemetryRecorder | undefined {
  try {
    return deps.telemetry?.();
  } catch {
    return undefined;
  }
}

function beginBashSpan(recorder: TelemetryRecorder | undefined, event: unknown): TelemetrySpan | undefined {
  if (recorder === undefined) {
    return undefined;
  }
  try {
    const record = typeof event === "object" && event !== null ? (event as Record<string, unknown>) : {};
    const callId = record["toolCallId"];
    const parentCallId = record["parentToolCallId"];
    return recorder.begin({
      operation: "bash-shaping",
      ...(typeof callId === "string" && callId.length > 0 ? { callId } : {}),
      ...(typeof parentCallId === "string" && parentCallId.length > 0 ? { parentCallId } : {}),
    });
  } catch {
    return undefined;
  }
}

function bashOutcome(facts: BashFacts): TelemetryOutcome {
  if (facts.completeness !== "complete") {
    return "partial";
  }
  if (facts.exitCode === undefined) {
    return "ok";
  }
  return facts.exitCode === 0 ? "ok" : "error";
}

/** A host spill explains the result first; otherwise the shaping strategy is the outcome. */
function shapingOutcome(observed: ObservedBashResult): TelemetryShapingOutcome | undefined {
  if (observed.facts?.spilled === true) {
    return "spilled";
  }
  if (observed.shape === undefined) {
    return undefined;
  }
  return observed.shape.strategy === "rendered" ? "shaped" : "raw-fallback";
}

function resultText(result: ToolResultEventResult): string {
  const content = result.content as Array<{ type?: string; text?: string }> | undefined;
  if (!Array.isArray(content)) {
    return "";
  }
  return content.map((block) => (typeof block.text === "string" ? block.text : "")).join("\n");
}

function endBashSpan(span: TelemetrySpan | undefined, observed: ObservedBashResult): void {
  if (span === undefined) {
    return;
  }
  try {
    const facts = observed.facts;
    if (facts === undefined) {
      span.discard();
      return;
    }
    const shaping = shapingOutcome(observed);
    const text = observed.result === undefined ? facts.visibleText : resultText(observed.result);
    span.end({
      outcome: bashOutcome(facts),
      outputBytes: Buffer.byteLength(text, "utf8"),
      command: facts.command,
      ...(shaping === undefined ? {} : { shaping }),
      ...(shaping === "raw-fallback" ? { fallbacks: ["raw-fallback"] } : {}),
    });
  } catch {
    // A measurement never changes the result the host already has.
  }
}

const MAX_TRACKED_CALLS = 1_000;

export interface BashResultRegistration {
  /** Kept for `doctor`: how many results the hook has processed this session. */
  processed(): number;
  /** Clears every guidance lane. Called by the composition's own `session_start` handler. */
  resetGuidance(): void;
  /**
   * Lazily registers the one `before_agent_start` turn-reset handler, only when the
   * composition enables the augmentation arm. Registration itself adds no reset handler:
   * factory load stays hook-neutral for this arm, and a second call registers nothing.
   */
  enableTurnReset(): { registered: boolean };
}

/** Registers the `tool_result` handler. Registers a handler only; no I/O here. */
export function registerBashResultHook(
  pi: Pick<ExtensionAPI, "on">,
  deps: BashResultDeps,
): BashResultRegistration {
  const processed = new Set<string>();
  // One guidance latch per registration. A successful direct result of a lane's own tool
  // re-arms that lane (handled in `processBashResult`); the turn/session resets are exposed
  // on the handle instead of registered here, so loading the hook adds no lifecycle handler.
  const guidance = deps.guidanceLatch ?? createGuidanceLatch();
  let turnResetRegistered = false;
  // One record per registration, so the session's own renders are the only baseline it compares.
  const incremental =
    deps.incremental ??
    createIncrementalResults({
      enabled: () => deps.features().incrementalResults === true,
      workspace: () => deps.workspace?.(),
      profile: () => deps.output?.(),
      scope: deps.scope,
    });
  pi.on("tool_result", (event: unknown, ctx?: unknown) => {
    try {
      const facts = readBashFacts(event);
      const record = event as Record<string, unknown> | undefined;
      if (facts !== undefined && (facts.exitCode === 0 || (facts.exitCode === undefined && record?.["isError"] === false))) {
        if (!isProvablyReadOnlyBashCommand(facts.command)) {
          deps.onSuccessfulBash?.(bashTargetWorkdirOf(event, ctx));
        }
      }
      try {
        if (facts !== undefined) deps.onBashResult?.(facts);
      } catch {
        // A verification-capture failure never changes the result the host already has.
      }
    } catch {
      // A CIE invalidation failure never changes the result the host already has.
    }
    if (processed.size > MAX_TRACKED_CALLS) {
      // The guard only needs to cover calls the host is still reporting; drop the oldest half.
      const keep = [...processed].slice(Math.floor(MAX_TRACKED_CALLS / 2));
      processed.clear();
      for (const id of keep) {
        processed.add(id);
      }
    }
    return processBashResult(event, deps, processed, incremental, guidance);
  });
  return {
    processed: () => processed.size,
    resetGuidance: () => {
      guidance.reset();
    },
    enableTurnReset: () => {
      if (turnResetRegistered) {
        return { registered: false };
      }
      turnResetRegistered = true;
      pi.on("before_agent_start", (event: unknown) => {
        void event;
        try {
          if (deps.features().augmentation === true) {
            guidance.reset();
          }
        } catch {
          // A failed feature read resets nothing; the result stream is unaffected.
        }
        return undefined;
      });
      return { registered: true };
    },
  };
}
