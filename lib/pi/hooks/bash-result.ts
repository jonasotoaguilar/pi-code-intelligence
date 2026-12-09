import Type from "typebox";
import Value from "typebox/value";
import type { ExtensionAPI, ToolResultEventResult } from "@earendil-works/pi-coding-agent";

import type { Config } from "../../../contracts/config.ts";
import type { CaptureLevel, Completeness } from "../../../contracts/ports.ts";
import type { TelemetryOutcome, TelemetryShapingOutcome } from "../../../contracts/telemetry.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import type { CaptureLevels, CaptureRequest, RecallService } from "../../context/recall/service.ts";
import { appendAnnotation, bashSearchObservation } from "../../intelligence/augmentation/index.ts";
import {
  failureAnnotationBlock,
  isFailureReportAdapter,
  retrieveFailures,
} from "../../intelligence/failures/index.ts";
import { DEFAULT_EXPLORE_BUDGETS } from "../../intelligence/retrieval/budgets.ts";
import { selectAdapter } from "../../output/adapters/index.ts";
import { executionOutcome, shapeBashResult, type ShapeBashOutput } from "../../output/pipeline.ts";
import { classifyScript, type ScriptClassification } from "../../shell/classification.ts";
import {
  createIncrementalResults,
  type IncrementalComparisonRequest,
  type IncrementalResults,
} from "./incremental-results.ts";
import type { TelemetryRecorder, TelemetrySpan } from "../../telemetry/recorder.ts";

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
  input: Type.Object({ command: Type.Optional(Type.String()) }),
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
  };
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
   * The conservative classifier, injected only so a fixture can count parses: the arm must not
   * classify a capture the output pipeline already classified, and never classifies one twice.
   */
  classify?: (command: string) => ScriptClassification;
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
      ...(displayOmitted === undefined ? {} : { displayOmitted }),
    };
  }

  const spillFailed = structured.full_output_error !== undefined || details?.fullOutputError !== undefined;
  const complete = structured.truncated !== true && !spillFailed;
  const exitCode = typeof structured.exit_code === "number" ? structured.exit_code : undefined;
  return {
    command,
    visibleText,
    capturedText: structured.output ?? visibleText,
    ...(exitCode === undefined ? {} : { exitCode }),
    captureLevel: complete ? "host-received" : "partial",
    completeness: complete ? "complete" : "partial",
    spilled,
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
): Promise<ToolResultEventResult | undefined> {
  if (deps === undefined) {
    return undefined;
  }
  const span = beginBashSpan(telemetryRecorder(deps), event);
  const session = incremental ?? deps.incremental;
  const observed = await observeBashResult(event, deps, processed, span?.recording === true, session);
  endBashSpan(span, observed);
  return observed.result;
}

async function observeBashResult(
  event: unknown,
  deps: BashResultDeps,
  processed: Set<string>,
  recording: boolean,
  incremental: IncrementalResults | undefined,
): Promise<ObservedBashResult> {
  try {
    const features = deps.features();
    const augment = features.augmentation === true;
    const failureRetrieval = features.failureRetrieval === true;
    if (!features.outputShaping && !features.recall && !augment && !failureRetrieval && !recording) {
      // With every arm off and nothing recording, the result is not even read.
      return {};
    }
    const facts = readBashFacts(event);
    if (facts === undefined) {
      return {};
    }
    if (!features.outputShaping && !features.recall && !augment && !failureRetrieval) {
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
     * E02's search observation. A nested call is never annotated, and the capture is classified at
     * most once: when the output pipeline ran, its own verdict and report are what the observation
     * restates, so the same bytes are never parsed a second time.
     */
    let classification: ScriptClassification | undefined;
    let observation: string | undefined;
    let observed = false;
    const withAnnotation = (text: string, shape: ShapeBashOutput | undefined): string => {
      if (!augment || nested) {
        return text;
      }
      if (!observed) {
        observed = true;
        // The adapter selection is the pipeline's own rule; with no pipeline verdict it is applied to
        // this capture's single classification, and never to a second parse of the same bytes.
        let recognized: boolean;
        if (shape === undefined) {
          classification ??= (deps.classify ?? classifyScript)(facts.command);
          recognized =
            classification.shape === "simple" && selectAdapter({ words: classification.words }) === "search";
        } else {
          recognized = shape.attribution.adapter === "search";
        }
        const normalized = shape?.normalized;
        const counts =
          normalized !== undefined && normalized.kind === "search"
            ? { matches: normalized.matches.length, files: normalized.fileCount }
            : undefined;
        observation = bashSearchObservation({
          simple: classification === undefined ? true : classification.shape === "simple",
          recognized,
          ...(classification?.words[0] === undefined
            ? {}
            : { commandWord: classification.words[0].replace(/^.*\//u, "") }),
          ...(counts === undefined ? {} : counts),
        });
      }
      return appendAnnotation(text, observation);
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
        // search observation this session's augmentation arm may add.
        const annotated = withAnnotation(facts.visibleText, shape);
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
    // observation describes the result the hook is delivering.
    const annotated = withAnnotation(text, shape);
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
}

/** Registers the `tool_result` handler. Registers a handler only; no I/O here. */
export function registerBashResultHook(
  pi: Pick<ExtensionAPI, "on">,
  deps: BashResultDeps,
): BashResultRegistration {
  const processed = new Set<string>();
  // One record per registration, so the session's own renders are the only baseline it compares.
  const incremental =
    deps.incremental ??
    createIncrementalResults({
      enabled: () => deps.features().incrementalResults === true,
      workspace: () => deps.workspace?.(),
      profile: () => deps.output?.(),
      scope: deps.scope,
    });
  pi.on("tool_result", (event: unknown) => {
    if (processed.size > MAX_TRACKED_CALLS) {
      // The guard only needs to cover calls the host is still reporting; drop the oldest half.
      const keep = [...processed].slice(Math.floor(MAX_TRACKED_CALLS / 2));
      processed.clear();
      for (const id of keep) {
        processed.add(id);
      }
    }
    return processBashResult(event, deps, processed, incremental);
  });
  return { processed: () => processed.size };
}
