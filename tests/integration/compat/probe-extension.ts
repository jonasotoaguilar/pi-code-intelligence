/**
 * Real-host compatibility probe (SPIKE-05).
 *
 * Loaded by the installed Pi host with `-e`. Registers the credential-free faux provider that
 * issues the tool calls the plan names, optionally wires this package
 * (`PI_COMPAT_WIRING=1`), and records one JSON line per event:
 *
 * - `session_start`: every configured tool with its owning source path and declared parameter
 *   names, plus the active set;
 * - `tool_call`: the arguments a handler was handed, before execution;
 * - `tool_result`: the delivered text, structured content, details keys and error flag;
 * - `session_shutdown`.
 *
 * Environment:
 * - `PI_COMPAT_PLAN`: absolute path of the plan JSON (`CompatProbePlan`).
 * - `PI_COMPAT_OUT`: absolute path of the JSONL observation file.
 * - `PI_COMPAT_WIRING`: `1` registers `lib/pi` in this host.
 */

import { appendFileSync, readFileSync } from "node:fs";

import Type from "typebox";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  collapseSystemMessages,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  getCurrentTools,
  type TranscriptContext,
} from "@earendil-works/pi-ai";

import type { Config } from "../../../contracts/config.ts";
import {
  planReplacementRegistration,
  replacementGateReport,
  type ReplacementRegistrationPlan,
} from "../../../lib/pi/compat/replacement-gate.ts";
import {
  readCompatibilityReport,
  type CompatibilityReport,
} from "../../../lib/pi/compat/session.ts";
import { loadConfig } from "../../../lib/pi/config/load.ts";
import { registerCodeIntelligence } from "../../../lib/pi/index.ts";

export const PROBE_PROVIDER = "faux";
export const PROBE_MODEL = "faux-1";
export const PROBE_API = "faux";

export const PLAN_ENV = "PI_COMPAT_PLAN";
export const OUT_ENV = "PI_COMPAT_OUT";
export const WIRING_ENV = "PI_COMPAT_WIRING";
/** When set, registers a stand-in tool with that name from `session_start`. */
export const LATE_TOOL_ENV = "PI_COMPAT_LATE_TOOL";

/** The id of the recall record the previous bash result produced. */
export const LAST_RECALL_ID = "$last";

export interface ProbeCall {
  tool: string;
  args: Record<string, unknown>;
  callId?: string;
}

export interface CompatProbePlan {
  steps: Array<{ calls: ProbeCall[] }>;
  finalText?: string;
}

export interface ToolInventoryEntry {
  name: string;
  path?: string;
  source?: string;
  exposure?: string;
  /** Sorted property names of the registered parameter schema. */
  parameterKeys?: string[];
}

export interface ProbeRecord {
  event: "session_start" | "provider_request" | "tool_call" | "tool_result" | "session_shutdown";
  at: number;
  /** 1 for the first request the transport served, in order. */
  requestIndex?: number;
  /** Every tool the request declared, with the sorted root keys of its parameter schema. */
  declaredTools?: Array<{ name: string; parameterRootKeys: string[] }>;
  tools?: ToolInventoryEntry[];
  activeTools?: string[];
  /** The compatibility adapter's read of this host, from the same loader and adapter `doctor` uses. */
  compat?: CompatibilityReport;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  text?: string;
  structuredStatus?: string;
  /** Sorted keys of the delivered `structuredContent`, when the host delivered an object. */
  structuredKeys?: string[];
  /** Sorted keys of the delivered `details`, when the host delivered an object. */
  detailsKeys?: string[];
  /** The arguments a `tool_call` handler was handed, as bounded JSON. */
  input?: string;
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

function readPlan(): CompatProbePlan {
  const plan = JSON.parse(readFileSync(mustEnv(PLAN_ENV), "utf8")) as CompatProbePlan;
  if (!Array.isArray(plan.steps)) {
    throw new Error("the compat probe plan has no steps");
  }
  return plan;
}

/** Sorted property names of a registered parameter schema. */
function parameterKeysOf(parameters: unknown): string[] {
  const properties =
    typeof parameters === "object" && parameters !== null
      ? (parameters as { properties?: unknown }).properties
      : undefined;
  return typeof properties === "object" && properties !== null
    ? Object.keys(properties as Record<string, unknown>).sort()
    : [];
}

/** Sorted keys of a delivered `details` value, or an empty list when it is not an object. */
function detailsKeysOf(details: unknown): string[] {
  return typeof details === "object" && details !== null && !Array.isArray(details)
    ? Object.keys(details as Record<string, unknown>).sort()
    : [];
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

/** The recall id a bash result announced after the store captured a complete output. */
export function recallIdOf(text: string): string | undefined {
  return /Recall: (R[a-z0-9]{6}-[0-9]{3,9})/.exec(text)?.[1];
}

/**
 * The replacement plan this child process would decide, from the same loaded configuration and its
 * own environment.
 *
 * The probe reports it so a case can assert *why* a configured replacement was or was not claimed:
 * the decision itself is pure over configuration and environment, while the registration it allows
 * is proven separately by who owns the name in the tool inventory. Without this, a `replacement`
 * mode report can only say "no same-name tool was registered", not which gate reason produced that.
 */
function replacementPlanOf(config: Pick<Config, "integration">): ReplacementRegistrationPlan {
  return planReplacementRegistration(config.integration, process.env);
}

/**
 * Reads the compatibility report exactly as the extension composition does: the effective
 * configuration from the host's own agent home, and the role/model signals the host reports.
 */
function compatOf(
  pi: ExtensionAPI,
  ctx: { cwd: string; model?: { provider?: string; id?: string }; isProjectTrusted?: () => boolean },
): CompatibilityReport | undefined {
  try {
    const agentDir = getAgentDir();
    const loaded = loadConfig({ agentDir, cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted?.() === true });
    const provider = typeof ctx.model?.provider === "string" ? ctx.model.provider : undefined;
    const modelId = typeof ctx.model?.id === "string" ? ctx.model.id : undefined;
    const signal =
      provider === undefined && modelId === undefined
        ? undefined
        : {
            model: {
              ...(provider === undefined ? {} : { provider }),
              ...(modelId === undefined ? {} : { modelId }),
            },
          };
    const gate = replacementGateReport(replacementPlanOf(loaded.config));
    return readCompatibilityReport({
      host: pi,
      config: loaded.config,
      cwd: ctx.cwd,
      home: agentDir,
      ...(gate === undefined ? {} : { replacement: gate }),
      ...(signal === undefined ? {} : { signal }),
    });
  } catch {
    return undefined;
  }
}

export default function compatProbeExtension(pi: ExtensionAPI): void {
  const plan = readPlan();
  const target = mustEnv(OUT_ENV);
  const record = (line: ProbeRecord): void => {
    appendFileSync(target, `${JSON.stringify(line)}\n`);
  };

  // Wired first, so its session_start handler registers its tools before this probe observes
  // them, and its bash hook runs before this probe records the delivered result.
  if (process.env[WIRING_ENV] === "1") {
    registerCodeIntelligence(pi);
  }

  let lastRecallId: string | undefined;

  // What a request actually declares, read the way Pi's own transports read it: the tool list is
  // resolved from the transcript's system messages (`collapseSystemMessages` then `getCurrentTools`),
  // not from the registered definitions. That is the stock declaration path, and it is where the
  // root keys live — the keys a provider parses before it runs anything, so a composed root keyword
  // is visible here and nowhere else. What it does not cover: a transcript mode that keeps several
  // system messages and replays them additively per request (mid-conversation tool changes), where
  // this collapsed view reports the set the last message resolves to rather than each request's own
  // intermediate set; and any transport other than the scripted provider used here.
  let requestIndex = 0;
  const recordRequest = (context: TranscriptContext): void => {
    requestIndex += 1;
    const collapsed = collapseSystemMessages(context);
    record({
      event: "provider_request",
      at: Date.now(),
      requestIndex,
      declaredTools: getCurrentTools(collapsed.messages).map((tool) => ({
        name: tool.name,
        parameterRootKeys: Object.keys((tool.parameters ?? {}) as Record<string, unknown>).sort(),
      })),
    });
  };

  const faux = fauxProvider({ api: PROBE_API, provider: PROBE_PROVIDER });
  pi.registerProvider(faux.provider);
  faux.setResponses([
    ...plan.steps.map((step, stepIndex) => (context: TranscriptContext) => {
      recordRequest(context);
      const calls = step.calls.map((call, callIndex) => {
        const id = `probe-${call.callId ?? `${call.tool}-${String(stepIndex)}-${String(callIndex)}`}`;
        const args =
          call.tool === "recall" && call.args["id"] === LAST_RECALL_ID
            ? { ...call.args, id: lastRecallId ?? "$missing" }
            : call.args;
        return fauxToolCall(call.tool, args as Parameters<typeof fauxToolCall>[1], { id });
      });
      return fauxAssistantMessage(calls, { stopReason: "toolUse" });
    }),
    (context: TranscriptContext) => {
      recordRequest(context);
      return fauxAssistantMessage(plan.finalText ?? "compat probe complete", { stopReason: "stop" });
    },
  ]);

  const lateTool = process.env[LATE_TOOL_ENV];
  if (lateTool !== undefined && lateTool.length > 0) {
    pi.on("session_start", () => {
      pi.registerTool({
        name: lateTool,
        label: "Late stand-in",
        description: "Same-name tool registered after every extension finished loading.",
        parameters: Type.Object({ path: Type.String() }),
        async execute() {
          return { content: [{ type: "text", text: "LATE_READ" }], details: {} };
        },
      });
      return undefined;
    });
  }

  pi.on("session_start", (_event, ctx) => {
    const compat = compatOf(pi, ctx);
    record({
      event: "session_start",
      at: Date.now(),
      ...(compat === undefined ? {} : { compat }),
      tools: pi.getAllTools().map((tool) => {
        const sourceInfo = (tool as { sourceInfo?: { path?: unknown; source?: unknown } }).sourceInfo;
        const parameterKeys = parameterKeysOf((tool as { parameters?: unknown }).parameters);
        return {
          name: tool.name,
          ...(typeof sourceInfo?.path === "string" ? { path: sourceInfo.path } : {}),
          ...(typeof sourceInfo?.source === "string" ? { source: sourceInfo.source } : {}),
          ...(typeof tool.exposure === "string" ? { exposure: tool.exposure } : {}),
          ...(parameterKeys.length === 0 ? {} : { parameterKeys }),
        };
      }),
      activeTools: pi.getActiveTools(),
      note: ctx.cwd,
    });
    return undefined;
  });

  pi.on("tool_call", (event) => {
    const input = JSON.stringify((event as { input?: unknown }).input ?? {});
    record({
      event: "tool_call",
      at: Date.now(),
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      input: input.length <= MAX_RECORDED_TEXT ? input : input.slice(0, MAX_RECORDED_TEXT),
    });
    return undefined;
  });

  pi.on("tool_result", (event) => {
    const text = textOf((event as { content?: unknown }).content);
    const detailsKeys = detailsKeysOf((event as { details?: unknown }).details);
    if (event.toolName === "bash" && lastRecallId === undefined) {
      lastRecallId = recallIdOf(text);
    }
    const structured = (event as { structuredContent?: unknown }).structuredContent;
    const structuredKeys =
      typeof structured === "object" && structured !== null && !Array.isArray(structured)
        ? Object.keys(structured as Record<string, unknown>).sort()
        : [];
    record({
      event: "tool_result",
      at: Date.now(),
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      isError: event.isError,
      text: text.length <= MAX_RECORDED_TEXT ? text : text.slice(0, MAX_RECORDED_TEXT),
      ...(detailsKeys.length === 0 ? {} : { detailsKeys }),
      ...(structuredKeys.length === 0 ? {} : { structuredKeys }),
      ...(typeof structured === "object" && structured !== null && !Array.isArray(structured)
        ? {
            structuredStatus:
              typeof (structured as { status?: unknown }).status === "string"
                ? ((structured as { status: string }).status as string)
                : undefined,
          }
        : {}),
    });
    return undefined;
  });

  pi.on("session_shutdown", () => {
    record({ event: "session_shutdown", at: Date.now() });
    return undefined;
  });
}
