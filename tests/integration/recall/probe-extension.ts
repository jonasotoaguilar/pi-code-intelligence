/**
 * Real-host recall probe: a scripted model plus the package extension under test.
 *
 * Loaded by the installed Pi host (`pi -e <this file>`). It registers the faux provider
 * (credential-free, no network) whose responses issue the tool calls the plan names, and it
 * records what the host delivered after every hook, one JSON line per event.
 *
 * The package extension is registered only when `PI_RECALL_WIRING=1`, so one probe binary can
 * produce both the native run and the wired run that the tests compare.
 *
 * Environment:
 * - `PI_RECALL_PLAN`: absolute path of the plan JSON (`RecallProbePlan`).
 * - `PI_RECALL_OUT`: absolute path of the JSONL observation file.
 * - `PI_RECALL_WIRING`: `1` registers `lib/pi` in this host.
 */

import { appendFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";

import { registerCodeIntelligence } from "../../../lib/pi/index.ts";

export const PROBE_PROVIDER = "faux";
export const PROBE_MODEL = "faux-1";
export const PROBE_API = "faux";

export const PLAN_ENV = "PI_RECALL_PLAN";
export const OUT_ENV = "PI_RECALL_OUT";
export const WIRING_ENV = "PI_RECALL_WIRING";

/** Stands for "the recall id the previous bash result showed"; resolved when the turn is built. */
export const LAST_RECALL_ID = "$last";

export type ProbeCall =
  | { tool: "bash"; command: string; timeout?: number; callId?: string }
  | {
      tool: "recall";
      /** A literal id, or `$last` for the id of the previous bash result. */
      id: string;
      query?: string;
      offset?: number;
      limit?: number;
      callId?: string;
    };

export interface ProbeStep {
  calls: ProbeCall[];
}

export interface RecallProbePlan {
  steps: ProbeStep[];
  finalText?: string;
}

export interface ProbeRecord {
  event: string;
  at: number;
  toolName?: string;
  toolCallId?: string;
  parentToolCallId?: string;
  isError?: boolean;
  content?: { blocks: number; text?: string; bytes: number; sha256: string };
  structuredContent?: Record<string, unknown>;
  details?: Record<string, unknown>;
  tools?: string[];
  note?: string;
}

const MAX_RECORDED_TEXT = 256 * 1024;

function mustEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is not set`);
  }
  return value;
}

function readPlan(): RecallProbePlan {
  const plan = JSON.parse(readFileSync(mustEnv(PLAN_ENV), "utf8")) as RecallProbePlan;
  if (!Array.isArray(plan.steps)) {
    throw new Error("the probe plan has no steps");
  }
  return plan;
}

/** The recall id the host showed in a bash result, if it showed one. */
export function recallIdOf(content: string): string | undefined {
  return /Recall: (R[a-z0-9]{6}-[0-9]{3,9})/.exec(content)?.[1];
}

export default function recallProbeExtension(pi: ExtensionAPI): void {
  const plan = readPlan();
  const target = mustEnv(OUT_ENV);
  const record = (line: ProbeRecord): void => {
    appendFileSync(target, `${JSON.stringify(line)}\n`);
  };

  // Wired first, so its hook runs before this probe observes the delivered result.
  if (process.env[WIRING_ENV] === "1") {
    registerCodeIntelligence(pi);
  }

  let lastRecallId: string | undefined;

  const faux = fauxProvider({ api: PROBE_API, provider: PROBE_PROVIDER });
  pi.registerProvider(faux.provider);
  faux.setResponses([
    ...plan.steps.map((step) => () => {
      const calls = step.calls.map((call) => {
        const id = `probe-${call.callId ?? `${call.tool}-${String(step.calls.indexOf(call))}`}`;
        if (call.tool === "bash") {
          const args: { command: string; timeout?: number } = { command: call.command };
          if (call.timeout !== undefined) args.timeout = call.timeout;
          return fauxToolCall("bash", args, { id });
        }
        const id_ = call.id === LAST_RECALL_ID ? (lastRecallId ?? "$missing") : call.id;
        const args: { id: string; query?: string; offset?: number; limit?: number } = { id: id_ };
        if (call.query !== undefined) args.query = call.query;
        if (call.offset !== undefined) args.offset = call.offset;
        if (call.limit !== undefined) args.limit = call.limit;
        return fauxToolCall("recall", args, { id });
      });
      return fauxAssistantMessage(calls, { stopReason: "toolUse" });
    }),
    fauxAssistantMessage(plan.finalText ?? "recall probe complete", { stopReason: "stop" }),
  ]);

  const textOf = (content: unknown): string => {
    if (!Array.isArray(content)) return "";
    return content
      .map((block) => {
        if (typeof block !== "object" || block === null) return "";
        const text = (block as { text?: unknown }).text;
        return typeof text === "string" ? text : "";
      })
      .join("\n");
  };

  pi.on("session_start", (_event, ctx) => {
    record({
      event: "session_start",
      at: Date.now(),
      tools: pi.getAllTools().map((tool) => tool.name),
      note: `${ctx.cwd}`,
    });
    return undefined;
  });

  pi.on("tool_result", (event) => {
    const text = textOf((event as { content?: unknown }).content);
    if (event.toolName === "bash" && lastRecallId === undefined) {
      lastRecallId = recallIdOf(text);
    }
    const structured = (event as { structuredContent?: unknown }).structuredContent;
    const details = (event as { details?: unknown }).details;
    record({
      event: "tool_result",
      at: Date.now(),
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      ...((event as { parentToolCallId?: string }).parentToolCallId === undefined
        ? {}
        : { parentToolCallId: (event as { parentToolCallId?: string }).parentToolCallId as string }),
      isError: event.isError,
      content: {
        blocks: Array.isArray((event as { content?: unknown[] }).content)
          ? ((event as { content: unknown[] }).content.length as number)
          : 0,
        text: text.length <= MAX_RECORDED_TEXT ? text : text.slice(0, MAX_RECORDED_TEXT),
        bytes: Buffer.byteLength(text, "utf8"),
        sha256: createHash("sha256").update(text, "utf8").digest("hex"),
      },
      ...(typeof structured === "object" && structured !== null && !Array.isArray(structured)
        ? { structuredContent: structured as Record<string, unknown> }
        : {}),
      ...(typeof details === "object" && details !== null && !Array.isArray(details)
        ? { details: details as Record<string, unknown> }
        : {}),
    });
    return undefined;
  });

  pi.on("session_shutdown", () => {
    record({ event: "session_shutdown", at: Date.now() });
    return undefined;
  });
}
