/**
 * Scripted provider extension for the pilot runner's real-host tests.
 *
 * Loaded by the installed Pi host with `-e`. It registers a credential-free local provider that
 * replays one scripted response per turn, and records the tool set the host activated plus every
 * delivered tool result. Nothing here opens a socket, reads a credential or calls a model: the
 * provider resolves entirely in-process, so a host run cannot reach a paid provider.
 *
 * Environment:
 * - `PI_BENCH_FAUX_PLAN`: absolute path of the scripted plan JSON (`FauxPlan`).
 * - `PI_BENCH_FAUX_OUT`: absolute path of the JSONL observation file.
 */

import { appendFileSync, readFileSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";

export const FAUX_PROVIDER = "faux";
export const FAUX_MODEL = "faux-1";
export const FAUX_API = "faux";

export const FAUX_PLAN_ENV = "PI_BENCH_FAUX_PLAN";
export const FAUX_OUT_ENV = "PI_BENCH_FAUX_OUT";

/** One tool call the scripted model issues. `args` is passed through unchanged. */
export interface FauxCall {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly callId?: string;
}

export interface FauxStep {
  readonly calls: readonly FauxCall[];
}

export interface FauxPlan {
  readonly steps: readonly FauxStep[];
  readonly finalText?: string;
}

export type FauxEvent = "session_start" | "before_agent_start" | "tool_result" | "session_shutdown";

export interface FauxObservation {
  readonly event: FauxEvent;
  readonly at: number;
  /**
   * Names the host declared active. `session_start` runs before the package extension's own
   * handler registers `explore`/`recall`, so `before_agent_start` is the final set.
   */
  readonly activeTools?: readonly string[];
  /** Every registered tool, active or not. */
  readonly registeredTools?: readonly string[];
  readonly toolName?: string;
  readonly toolCallId?: string;
  readonly isError?: boolean;
  readonly text?: string;
}

const MAX_RECORDED_TEXT = 64 * 1024;

function mustEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is not set`);
  }
  return value;
}

function readPlan(): FauxPlan {
  const plan = JSON.parse(readFileSync(mustEnv(FAUX_PLAN_ENV), "utf8")) as FauxPlan;
  if (!Array.isArray(plan.steps)) {
    throw new Error("the faux plan has no steps");
  }
  return plan;
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (typeof block !== "object" || block === null) return "";
      const text = (block as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("\n");
}

export default function fauxExtension(pi: ExtensionAPI): void {
  const plan = readPlan();
  const target = mustEnv(FAUX_OUT_ENV);
  const record = (line: FauxObservation): void => {
    appendFileSync(target, `${JSON.stringify(line)}\n`);
  };

  const faux = fauxProvider({
    api: FAUX_API,
    provider: FAUX_PROVIDER,
    models: [
      {
        id: FAUX_MODEL,
        name: "Scripted model",
        reasoning: true,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 8_192,
      },
    ],
  });
  pi.registerProvider(faux.provider);
  faux.setResponses([
    ...plan.steps.map((step, stepIndex) => () => {
      const calls = step.calls.map((call, callIndex) => {
        const id = `faux-${call.callId ?? `${call.tool}-${String(stepIndex)}-${String(callIndex)}`}`;
        return fauxToolCall(call.tool, call.args as Parameters<typeof fauxToolCall>[1], { id });
      });
      return fauxAssistantMessage(calls, { stopReason: "toolUse" });
    }),
    fauxAssistantMessage(plan.finalText ?? "scripted run complete", { stopReason: "stop" }),
  ]);

  pi.on("session_start", () => {
    record({
      event: "session_start",
      at: Date.now(),
      activeTools: pi.getActiveTools(),
      registeredTools: pi.getAllTools().map((tool) => tool.name),
    });
    return undefined;
  });

  pi.on("before_agent_start", () => {
    record({
      event: "before_agent_start",
      at: Date.now(),
      activeTools: pi.getActiveTools(),
      registeredTools: pi.getAllTools().map((tool) => tool.name),
    });
    return undefined;
  });

  pi.on("tool_result", (event) => {
    const text = textOf((event as { content?: unknown }).content);
    record({
      event: "tool_result",
      at: Date.now(),
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      isError: event.isError,
      text: text.length <= MAX_RECORDED_TEXT ? text : text.slice(0, MAX_RECORDED_TEXT),
    });
    return undefined;
  });

  pi.on("session_shutdown", () => {
    record({ event: "session_shutdown", at: Date.now() });
    return undefined;
  });
}
