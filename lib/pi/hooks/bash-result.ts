import Type from "typebox";
import Value from "typebox/value";
import type { ExtensionAPI, ToolResultEventResult } from "@earendil-works/pi-coding-agent";

import type { CaptureLevel, Completeness } from "../../../contracts/ports.ts";
import type { CaptureRequest, RecallService } from "../../context/recall/service.ts";
import { shapeBashResult } from "../../output/pipeline.ts";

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
}

export interface BashResultDeps {
  features(): { outputShaping: boolean; recall: boolean };
  /** Undefined when the recall store is not open: the result then passes through unchanged. */
  recallService(): RecallService | undefined;
  scope(): { workspaceId: string; sessionId: string; branchId: string };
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

  if (structured === undefined) {
    // Timeout, abort or an unusable payload: only the visible text exists, and it is partial.
    return {
      command,
      visibleText,
      capturedText: visibleText,
      captureLevel: visibleText === "" ? "none" : "partial",
      completeness: "partial",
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
 * Pure step behind the registered handler: returns the hook result, or `undefined` to leave the
 * tool result exactly as the host produced it. `processed` is the per-session call-id guard, so a
 * call that reaches the hook twice is stored and shaped once.
 */
export function processBashResult(
  event: unknown,
  deps: BashResultDeps | undefined,
  processed: Set<string>,
): ToolResultEventResult | undefined {
  if (deps === undefined) {
    return undefined;
  }
  try {
    const features = deps.features();
    if (!features.outputShaping && !features.recall) {
      return undefined;
    }
    const facts = readBashFacts(event);
    if (facts === undefined) {
      return undefined;
    }
    const record = event as Record<string, unknown>;
    const toolCallId = String(record["toolCallId"]);
    if (processed.has(toolCallId)) {
      return undefined;
    }
    processed.add(toolCallId);
    const nested = record["parentToolCallId"] !== undefined;

    let recallId: string | undefined;
    if (features.recall) {
      const service = deps.recallService();
      if (service === undefined) {
        // No store, no reference: the result stays exactly as the host produced it.
        return undefined;
      }
      const outcome = service.capture(captureRequest(record, facts, deps));
      if (outcome.status === "unavailable") {
        return undefined;
      }
      recallId = outcome.id;
    }

    if (nested) {
      // Nested Codemode calls are observed and stored only; their contract belongs to the host.
      return undefined;
    }

    let text = facts.visibleText;
    let changed = false;

    if (features.outputShaping) {
      const shaped = shapeBashResult({
        command: facts.command,
        outputText: facts.capturedText,
        ...(facts.exitCode === undefined ? {} : { exitCode: facts.exitCode }),
        captureLevel: facts.captureLevel,
        completeness: facts.completeness,
        isError: Boolean(record["isError"]),
        ...(recallId === undefined ? {} : { recallId }),
      });
      if (shaped.strategy === "rendered") {
        text = shaped.text;
        changed = true;
      }
    }

    if (
      recallId !== undefined &&
      facts.displayOmitted !== undefined &&
      facts.completeness === "complete"
    ) {
      text = `${text}${text.endsWith("\n") ? "" : "\n"}${recallOmittedLine(recallId, facts.displayOmitted)}`;
      changed = true;
    }

    if (!changed) {
      return undefined;
    }
    return {
      content: [{ type: "text", text }],
      // The host drops both fields unless the hook returns them, and neither may change.
      details: record["details"],
      structuredContent: record["structuredContent"] as ToolResultEventResult["structuredContent"],
    };
  } catch {
    // Never throw into the host: an unreadable result is a pass-through, not a failed call.
    return undefined;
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
  pi.on("tool_result", (event: unknown) => {
    if (processed.size > MAX_TRACKED_CALLS) {
      // The guard only needs to cover calls the host is still reporting; drop the oldest half.
      const keep = [...processed].slice(Math.floor(MAX_TRACKED_CALLS / 2));
      processed.clear();
      for (const id of keep) {
        processed.add(id);
      }
    }
    return processBashResult(event, deps, processed);
  });
  return { processed: () => processed.size };
}
