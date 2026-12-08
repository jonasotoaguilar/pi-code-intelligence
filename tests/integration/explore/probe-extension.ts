/**
 * Real-host `explore` probe: a scripted model plus the package extension under test.
 *
 * Loaded by the installed Pi host (`pi -e <this file>`). It registers the credential-free faux
 * provider whose responses issue the tool calls the plan names, and records what the host
 * delivered after every one of them, one JSON line per event. Nothing here calls a model or a
 * network.
 *
 * Environment:
 * - `PI_EXPLORE_PLAN`: absolute path of the plan JSON (`ExploreProbePlan`).
 * - `PI_EXPLORE_OUT`: absolute path of the JSONL observation file.
 * - `PI_EXPLORE_WIRING`: `1` registers `lib/pi` in this host.
 */

import { appendFileSync, readFileSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";

import { registerCodeIntelligence } from "../../../lib/pi/index.ts";

export const PROBE_PROVIDER = "faux";
export const PROBE_MODEL = "faux-1";
export const PROBE_API = "faux";

export const PLAN_ENV = "PI_EXPLORE_PLAN";
export const OUT_ENV = "PI_EXPLORE_OUT";
export const WIRING_ENV = "PI_EXPLORE_WIRING";

export type ProbeCall =
  | { tool: "explore"; query: string; scope?: string; callId?: string }
  | { tool: "bash"; command: string; timeout?: number; callId?: string };

export interface ProbeStep {
  calls: ProbeCall[];
}

export interface ExploreProbePlan {
  steps: ProbeStep[];
  finalText?: string;
}

export interface ProbeRecord {
  event: string;
  at: number;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  content?: { blocks: number; text?: string; bytes: number };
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

function readPlan(): ExploreProbePlan {
  const plan = JSON.parse(readFileSync(mustEnv(PLAN_ENV), "utf8")) as ExploreProbePlan;
  if (!Array.isArray(plan.steps)) {
    throw new Error("the probe plan has no steps");
  }
  return plan;
}

export default function exploreProbeExtension(pi: ExtensionAPI): void {
  const plan = readPlan();
  const target = mustEnv(OUT_ENV);
  const record = (line: ProbeRecord): void => {
    appendFileSync(target, `${JSON.stringify(line)}\n`);
  };

  if (process.env[WIRING_ENV] === "1") {
    registerCodeIntelligence(pi);
  }

  const faux = fauxProvider({ api: PROBE_API, provider: PROBE_PROVIDER });
  pi.registerProvider(faux.provider);
  faux.setResponses([
    ...plan.steps.map((step, stepIndex) => () => {
      const calls = step.calls.map((call, callIndex) => {
        const id = `probe-${call.callId ?? `${call.tool}-${String(stepIndex)}-${String(callIndex)}`}`;
        if (call.tool === "bash") {
          const args: { command: string; timeout?: number } = { command: call.command };
          if (call.timeout !== undefined) args.timeout = call.timeout;
          return fauxToolCall("bash", args, { id });
        }
        const args: { query: string; scope?: string } = { query: call.query };
        if (call.scope !== undefined) args.scope = call.scope;
        return fauxToolCall("explore", args, { id });
      });
      return fauxAssistantMessage(calls, { stopReason: "toolUse" });
    }),
    fauxAssistantMessage(plan.finalText ?? "explore probe complete", { stopReason: "stop" }),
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
    const structured = (event as { structuredContent?: unknown }).structuredContent;
    const details = (event as { details?: unknown }).details;
    record({
      event: "tool_result",
      at: Date.now(),
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      isError: event.isError,
      content: {
        blocks: Array.isArray((event as { content?: unknown[] }).content)
          ? ((event as { content: unknown[] }).content.length as number)
          : 0,
        text: text.length <= MAX_RECORDED_TEXT ? text : text.slice(0, MAX_RECORDED_TEXT),
        bytes: Buffer.byteLength(text, "utf8"),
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
