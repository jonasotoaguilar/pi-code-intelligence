import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

import {
  RECALL_TOOL_DESCRIPTION,
  RECALL_TOOL_NAME,
  RecallInputSchema,
  RecallResultSchema,
  type RecallInput,
  type RecallResult,
} from "../../../contracts/tools.ts";
import type { TelemetryOutcome } from "../../../contracts/telemetry.ts";
import type { RecallService, RecallRead } from "../../context/recall/service.ts";
import { formatRecallResult } from "../../context/recall/render.ts";
import type { TelemetryRecorder, TelemetrySpan } from "../../telemetry/recorder.ts";

/**
 * The `recall` tool: a read-only lookup of an already captured result. It never executes the
 * original command, never leaves its session's scope and never reports a state it cannot prove.
 * `tools/../index.ts` registers it only when the recall feature is on and the store opened.
 */

export interface RecallToolDeps {
  /** Re-read on every call, so a store that closed mid-session answers `unavailable`. */
  recallService(): RecallService | undefined;
  /** Injected by the composition root; absent, nothing is measured. */
  telemetry?: () => TelemetryRecorder | undefined;
}

/** Failure states the model must see as errors, not as an empty successful result. */
const ERROR_STATES: ReadonlySet<RecallResult["status"]> = new Set(["not-found", "expired", "denied", "unavailable"]);

export const RECALL_TOOL_LABEL = "Recall";

export function createRecallTool(deps: RecallToolDeps): ToolDefinition<typeof RecallInputSchema, { status: string }> {
  return {
    name: RECALL_TOOL_NAME,
    label: RECALL_TOOL_LABEL,
    description: RECALL_TOOL_DESCRIPTION,
    parameters: RecallInputSchema,
    outputSchema: RecallResultSchema,
    async execute(toolCallId, params) {
      const span = beginRecallSpan(telemetryRecorder(deps), toolCallId);
      const read = recallOutcome(deps, params);
      const text = formatRecallResult(read, read.servedLevel);
      endRecallSpan(span, read, text);
      // Which snapshot answered is stated in the text only: the contract result has no level field.
      const { servedLevel: _servedLevel, ...result } = read;
      return {
        content: [{ type: "text", text }],
        details: { status: result.status },
        structuredContent: result,
        ...(ERROR_STATES.has(result.status) ? { isError: true } : {}),
      };
    },
  };
}

function telemetryRecorder(deps: RecallToolDeps): TelemetryRecorder | undefined {
  try {
    return deps.telemetry?.();
  } catch {
    return undefined;
  }
}

function beginRecallSpan(recorder: TelemetryRecorder | undefined, toolCallId: string): TelemetrySpan | undefined {
  if (recorder === undefined) {
    return undefined;
  }
  try {
    return recorder.begin({ operation: "recall", callId: toolCallId });
  } catch {
    return undefined;
  }
}

function recallTelemetryOutcome(status: RecallResult["status"]): TelemetryOutcome {
  switch (status) {
    case "found":
    case "not-found":
    case "expired":
      return "ok";
    case "partial":
      return "partial";
    case "denied":
      return "denied";
    case "unavailable":
      return "error";
  }
}

function endRecallSpan(span: TelemetrySpan | undefined, result: RecallResult, text: string): void {
  if (span === undefined) {
    return;
  }
  try {
    span.end({
      outcome: recallTelemetryOutcome(result.status),
      recall: result.status,
      outputBytes: Buffer.byteLength(text, "utf8"),
    });
  } catch {
    // A measurement never changes the tool result the host already has.
  }
}

/** A closed or failing store is an explicit state, never an exception in the host loop. */
function recallOutcome(deps: RecallToolDeps, params: RecallInput): RecallRead {
  try {
    const service = deps.recallService();
    return service === undefined ? unavailableResult(params.id) : service.recall(params);
  } catch {
    return unavailableResult(params.id);
  }
}

function unavailableResult(id: string): RecallResult {
  return {
    status: "unavailable",
    id,
    message: "the recall store is not open in this session; the captured output cannot be read",
    note: "A recall read is not evidence that the current filesystem, files or test results are unchanged; nothing was re-executed.",
  };
}

/** Registers the tool when a recall service exists; returns whether it did. */
export function registerRecallTool(
  pi: Pick<ExtensionAPI, "registerTool">,
  deps: RecallToolDeps,
): { registered: boolean } {
  if (deps.recallService() === undefined) {
    return { registered: false };
  }
  pi.registerTool(createRecallTool(deps));
  return { registered: true };
}
