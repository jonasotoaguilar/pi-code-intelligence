/**
 * Context-visibility probe (SPIKE-04). Loaded by the installed Pi host with `-e`.
 *
 * It registers a credential-free local provider whose transport records, per model request, the
 * exact transcript Pi hands a provider (`TranscriptContext.messages`), the message list a
 * transport without mid-conversation system messages would send (`collapseSystemMessages`), and
 * the rendered leading prompt. It also records the request-time extension events (`context`,
 * `context_with_system`, `before_provider_request`, `before_agent_start`), the delivered tool
 * results and the session-lifecycle events a visibility registry would invalidate on.
 *
 * Nothing here opens a socket, reads a credential or calls a model: every response is scripted and
 * the transport resolves in-process.
 *
 * Environment:
 * - `PI_VIS_PLAN`: absolute path of the scripted plan JSON (`VisibilityProbePlan`).
 * - `PI_VIS_OUT`: absolute path of the JSONL observation file.
 * - `PI_VIS_SECTION`: `<name>=<text>` adds that additive system section in `before_agent_start`.
 * - `PI_VIS_CUSTOM_MESSAGE`: text of a task-level custom message returned from `before_agent_start`.
 * - `PI_VIS_FORCE_PROMPT`: forces this extension's own prompt fallback with that exact text.
 * - `PI_VIS_ON_PAYLOAD`: `0` makes the transport ignore `options.onPayload`, so the host never
 *   emits `before_provider_request` (the shape of Pi's own test faux transport).
 * - `PI_VIS_REWRITE_PAYLOAD`: `1` makes the `before_provider_request` handler return a replacement
 *   payload, to observe whether the host applies a rewritten payload.
 */

import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  collapseSystemMessages,
  createFauxCore,
  createProvider,
  getCurrentTools,
  getSystemMessageText,
  fauxAssistantMessage,
  fauxToolCall,
  type AssistantMessage,
  type Message,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";

export const PROBE_PROVIDER = "visibility-probe";
export const PROBE_MODEL = "visibility-probe-1";
export const PROBE_API = "visibility-probe-api";

export const PLAN_ENV = "PI_VIS_PLAN";
export const OUT_ENV = "PI_VIS_OUT";
export const SECTION_ENV = "PI_VIS_SECTION";
export const CUSTOM_MESSAGE_ENV = "PI_VIS_CUSTOM_MESSAGE";
export const FORCE_PROMPT_ENV = "PI_VIS_FORCE_PROMPT";
export const ON_PAYLOAD_ENV = "PI_VIS_ON_PAYLOAD";
export const REWRITE_PAYLOAD_ENV = "PI_VIS_REWRITE_PAYLOAD";

/** Marker a rewritten payload carries, so the transport can report that the chain ran. */
const PAYLOAD_REWRITE_MARKER = "probe-rewritten";

export interface ProbeCall {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly callId?: string;
}

export interface ProbeResponse {
  readonly calls?: readonly ProbeCall[];
  readonly text?: string;
}

export interface VisibilityProbePlan {
  readonly responses: readonly ProbeResponse[];
  readonly finalText?: string;
}

/** One tool declaration a request carried, as the model sees it. */
export interface DeclaredTool {
  readonly name: string;
  readonly description: string;
  /** Sorted property names of the declared parameter schema. */
  readonly parameterKeys: readonly string[];
  /** UTF-8 byte length of the captured declaration's serialized `parameters`; absent when the declaration carried none (never 0 for unobserved). */
  readonly parametersBytes?: number;
  /** sha256 hex of the same serialized `parameters`; absent under the same condition as `parametersBytes`. */
  readonly parametersHash?: string;
  /** UTF-8 byte length of the captured declaration's serialized `outputSchema`; absent when the declaration carried none (never 0 for unobserved). */
  readonly outputSchemaBytes?: number;
  /** sha256 hex of the same serialized `outputSchema`; absent under the same condition as `outputSchemaBytes`. */
  readonly outputSchemaHash?: string;
}

/** One message as the probe records it: bounded text plus a digest of the whole message. */
export interface VisibilityMessage {
  readonly role: string;
  readonly toolCallId?: string;
  readonly text?: string;
  /** sha256 of the serialized message, for exact prefix comparison across requests. */
  readonly hash: string;
  /** Section names carried by a system message. */
  readonly sections?: readonly string[];
  /** Tool names declared by a system message. */
  readonly tools?: readonly string[];
}

export type ProbeEvent =
  | "provider_request"
  | "before_provider_request"
  | "context"
  | "context_with_system"
  | "before_agent_start"
  | "tool_result"
  | "session_start"
  | "session_compact"
  | "session_before_fork"
  | "session_before_switch"
  | "session_shutdown";

export interface ProbeRecord {
  readonly event: ProbeEvent;
  readonly at: number;
  readonly seq: number;
  /** 1-based model request the record belongs to (request-time events only). */
  readonly requestIndex?: number;
  readonly messages?: readonly VisibilityMessage[];
  /** The tool declarations the request carried, derived from its system messages. */
  readonly declaredTools?: readonly DeclaredTool[];
  readonly systemPrompt?: string;
  readonly systemPromptHash?: string;
  /** UTF-8 byte length of the full leading system prompt (the recorded `systemPrompt` text stays truncated). */
  readonly systemPromptBytes?: number;
  readonly payloadKeys?: readonly string[];
  /** UTF-8 byte length of the final mock-capture payload object this recorder saw; absent when it could not be serialized. This is a faux-provider capture, never a real provider's wire bytes. */
  readonly payloadBytes?: number;
  /** True when the `before_provider_request` handler returned a replacement payload. */
  readonly payloadReplacementReturned?: boolean;
  /** True when the transport received a payload carrying `PAYLOAD_REWRITE_MARKER`. */
  readonly payloadReplacementObserved?: boolean;
  readonly forcedPrompt?: boolean;
  /** True when this handler left the prompt alone because a forced prompt was already set. */
  readonly sectionSkipped?: boolean;
  readonly sectionNames?: readonly string[];
  readonly messageType?: string;
  readonly reason?: string;
  readonly previousSessionFile?: string;
  readonly fromExtension?: boolean;
  /** Tool call ids of the tool results on the active session branch. */
  readonly branchToolCallIds?: readonly string[];
  /** Tool call ids of every stored session entry, including abandoned branches. */
  readonly storedToolCallIds?: readonly string[];
  readonly toolName?: string;
  readonly toolCallId?: string;
  readonly isError?: boolean;
  readonly text?: string;
}

const MAX_TEXT = 8 * 1024;

function mustEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is not set`);
  }
  return value;
}

function readPlan(): VisibilityProbePlan {
  const plan = JSON.parse(readFileSync(mustEnv(PLAN_ENV), "utf8")) as VisibilityProbePlan;
  if (!Array.isArray(plan.responses)) {
    throw new Error("the visibility probe plan has no responses");
  }
  return plan;
}

/** The sections argument of `PI_VIS_SECTION`, split at the first `=`. */
function sectionSetting(): { name: string; text: string } | undefined {
  const raw = process.env[SECTION_ENV];
  if (raw === undefined || raw.length === 0) return undefined;
  const index = raw.indexOf("=");
  if (index <= 0) {
    throw new Error(`${SECTION_ENV} must be <name>=<text>`);
  }
  return { name: raw.slice(0, index), text: raw.slice(index + 1) };
}

function hashOf(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (typeof block !== "object" || block === null) return "";
      const text = (block as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("\n");
}

/** The fields a model can see, in a fixed order, so equal content hashes equally everywhere. */
function canonicalMessage(message: unknown): Record<string, unknown> {
  const candidate = (typeof message === "object" && message !== null ? message : {}) as {
    role?: unknown;
    toolCallId?: unknown;
    content?: unknown;
    sections?: unknown;
    toolsAdded?: unknown;
    toolsRemoved?: unknown;
  };
  return {
    role: typeof candidate.role === "string" ? candidate.role : "unknown",
    toolCallId: candidate.toolCallId ?? null,
    text: textOfContent(candidate.content),
    sections: candidate.sections ?? null,
    toolsAdded: candidate.toolsAdded ?? null,
    toolsRemoved: candidate.toolsRemoved ?? null,
  };
}

/** A bounded, comparable record of one message. */
function describeMessage(message: unknown): VisibilityMessage {
  const candidate = (typeof message === "object" && message !== null ? message : {}) as {
    role?: unknown;
    toolCallId?: unknown;
    content?: unknown;
    sections?: unknown;
    toolsAdded?: unknown;
  };
  const role = typeof candidate.role === "string" ? candidate.role : "unknown";
  const text = textOfContent(candidate.content);
  const sections =
    typeof candidate.sections === "object" && candidate.sections !== null && !Array.isArray(candidate.sections)
      ? Object.keys(candidate.sections as Record<string, unknown>)
      : undefined;
  const tools = Array.isArray(candidate.toolsAdded)
    ? candidate.toolsAdded.flatMap((tool) => {
        const name = typeof tool === "object" && tool !== null ? (tool as { name?: unknown }).name : undefined;
        return typeof name === "string" ? [name] : [];
      })
    : undefined;
  return {
    role,
    ...(typeof candidate.toolCallId === "string" ? { toolCallId: candidate.toolCallId } : {}),
    ...(text.length > 0 ? { text: text.slice(0, MAX_TEXT) } : {}),
    hash: hashOf(JSON.stringify(canonicalMessage(message))),
    ...(sections === undefined ? {} : { sections }),
    ...(tools === undefined ? {} : { tools }),
  };
}

/** The tool call ids of the tool results in a list of session entries. */
function storedToolResultIds(entries: readonly unknown[]): string[] {
  return entries.flatMap((entry) => {
    const message =
      typeof entry === "object" && entry !== null ? (entry as { message?: unknown }).message : undefined;
    if (typeof message !== "object" || message === null) return [];
    const candidate = message as { role?: unknown; toolCallId?: unknown };
    if (candidate.role !== "toolResult" || typeof candidate.toolCallId !== "string") return [];
    return [candidate.toolCallId];
  });
}

function describeMessages(messages: readonly unknown[]): VisibilityMessage[] {
  return messages.map((message) => describeMessage(message));
}

/** Sorted property names of a declared parameter schema. */
function parameterKeysOf(schema: unknown): string[] {
  const properties =
    typeof schema === "object" && schema !== null ? (schema as { properties?: unknown }).properties : undefined;
  return typeof properties === "object" && properties !== null
    ? Object.keys(properties as Record<string, unknown>).sort()
    : [];
}

/**
 * Serialized size and digest of a captured declaration field, or `undefined` when the field is
 * absent or cannot be serialized. Sizes and digests only — raw schemas never enter the record.
 */
function serializedSize(value: unknown): { readonly bytes: number; readonly hash: string } | undefined {
  if (value === undefined) return undefined;
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    return undefined;
  }
  if (typeof json !== "string") return undefined;
  return { bytes: Buffer.byteLength(json, "utf8"), hash: hashOf(json) };
}

/** UTF-8 byte length only, for values whose digest is not recorded (the mock-capture payload). */
function serializedBytes(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    return undefined;
  }
  return typeof json === "string" ? Buffer.byteLength(json, "utf8") : undefined;
}

/**
 * The tool declarations a request carries, resolved exactly as Pi's own transports resolve them,
 * so a `prepareLoadout` change to a declaration is what this record reports.
 */
function describeDeclaredTools(messages: readonly unknown[]): DeclaredTool[] {
  return getCurrentTools(messages as unknown as Message[]).map((tool) => {
    const parameters = serializedSize(tool.parameters);
    const outputSchema = serializedSize((tool as { readonly outputSchema?: unknown }).outputSchema);
    return {
      name: tool.name,
      description: tool.description.slice(0, MAX_TEXT),
      parameterKeys: parameterKeysOf(tool.parameters),
      ...(parameters === undefined ? {} : { parametersBytes: parameters.bytes, parametersHash: parameters.hash }),
      ...(outputSchema === undefined ? {} : { outputSchemaBytes: outputSchema.bytes, outputSchemaHash: outputSchema.hash }),
    };
  });
}

/** The leading prompt a transport without mid-conversation system messages sends. */
function leadingPrompt(messages: readonly unknown[]): { text: string; hash: string; bytes: number } {
  const first = messages[0];
  if (typeof first !== "object" || first === null || (first as { role?: unknown }).role !== "system") {
    return { text: "", hash: hashOf(""), bytes: 0 };
  }
  const text = getSystemMessageText(first as Parameters<typeof getSystemMessageText>[0]);
  return { text: text.slice(0, MAX_TEXT), hash: hashOf(text), bytes: Buffer.byteLength(text, "utf8") };
}

export default function visibilityProbeExtension(pi: ExtensionAPI): void {
  const plan = readPlan();
  const target = mustEnv(OUT_ENV);
  const section = sectionSetting();
  const onPayloadEnabled = process.env[ON_PAYLOAD_ENV] !== "0";
  const rewritePayload = process.env[REWRITE_PAYLOAD_ENV] === "1";
  const customMessageText = process.env[CUSTOM_MESSAGE_ENV];
  const forcePrompt = process.env[FORCE_PROMPT_ENV];

  let seq = 0;
  let requestIndex = 0;

  const record = (line: Omit<ProbeRecord, "at" | "seq">): void => {
    seq += 1;
    appendFileSync(target, `${JSON.stringify({ ...line, at: Date.now(), seq })}\n`);
  };

  // The scripted transport: Pi calls it once per model request with the transcript it would send.
  const core = createFauxCore({
    api: PROBE_API,
    provider: PROBE_PROVIDER,
    models: [
      {
        id: PROBE_MODEL,
        name: "Visibility probe model",
        reasoning: false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 8_192,
      },
    ],
  });

  const recordPayload = (
    request: number,
    payload: unknown,
    replacement: unknown,
  ): void => {
    // Pi's `before_provider_request` emit returns the payload it ends with, so an unchanged
    // payload comes back by identity; a rewrite is a different object.
    const rewritten = replacement !== undefined && replacement !== payload;
    const finalPayload = rewritten ? replacement : payload;
    const keys =
      typeof finalPayload === "object" && finalPayload !== null && !Array.isArray(finalPayload)
        ? Object.keys(finalPayload as Record<string, unknown>)
        : [];
    const payloadBytes = serializedBytes(finalPayload);
    record({
      event: "before_provider_request",
      requestIndex: request,
      payloadKeys: keys,
      ...(payloadBytes === undefined ? {} : { payloadBytes }),
      payloadReplacementReturned: rewritten,
      payloadReplacementObserved:
        typeof finalPayload === "object" &&
        finalPayload !== null &&
        (finalPayload as Record<string, unknown>)["probe"] === PAYLOAD_REWRITE_MARKER,
    });
  };

  const stream = (model: Model<string>, context: TranscriptContext, options?: SimpleStreamOptions) => {
    requestIndex += 1;
    const request = requestIndex;
    const collapsed = collapseSystemMessages(context) as unknown as { messages: readonly unknown[] };
    const prompt = leadingPrompt(collapsed.messages);
    record({
      event: "provider_request",
      requestIndex: request,
      messages: describeMessages(collapsed.messages),
      declaredTools: describeDeclaredTools(collapsed.messages),
      systemPrompt: prompt.text,
      systemPromptHash: prompt.hash,
      systemPromptBytes: prompt.bytes,
    });
    if (onPayloadEnabled && options?.onPayload !== undefined) {
      // Mirrors Pi's own transports: build the request body, then let the host transform it.
      const payload = { model: model.id, context };
      void Promise.resolve(options.onPayload(payload, model))
        .then((replacement) => {
          recordPayload(request, payload, replacement);
        })
        .catch(() => {
          record({
            event: "before_provider_request",
            requestIndex: request,
            payloadKeys: [],
            payloadReplacementReturned: false,
          });
        });
    }
    return core.stream(model, context, options);
  };

  const streamSimple = (model: Model<string>, context: TranscriptContext, options?: SimpleStreamOptions) => {
    return stream(model, context, options);
  };

  pi.registerProvider(
    createProvider({
      id: PROBE_PROVIDER,
      name: "Context visibility probe",
      auth: { apiKey: { name: "Probe", resolve: async () => ({ auth: {} }) } },
      models: core.models,
      api: { stream, streamSimple },
    }),
  );

  core.setResponses([
    ...plan.responses.map((response) => () => {
      const calls = (response.calls ?? []).map((call, index) =>
        fauxToolCall(call.tool, call.args as Parameters<typeof fauxToolCall>[1], {
          id: call.callId ?? `${call.tool}-${String(index)}`,
        }),
      );
      const content = [
        ...(response.text === undefined ? [] : [{ type: "text" as const, text: response.text }]),
        ...calls,
      ];
      return fauxAssistantMessage(content, { stopReason: calls.length > 0 ? "toolUse" : "stop" });
    }),
    fauxAssistantMessage(plan.finalText ?? "visibility probe complete", { stopReason: "stop" }),
  ] as AssistantMessage[]);

  pi.on("session_start", (event) => {
    record({
      event: "session_start",
      reason: event.reason,
      ...(event.previousSessionFile === undefined ? {} : { previousSessionFile: event.previousSessionFile }),
    });
    return undefined;
  });

  pi.on("before_agent_start", (event) => {
    const forced = event.systemPromptOptions.forceSystemPrompt !== undefined;
    const skipSection = forced && section !== undefined;
    record({
      event: "before_agent_start",
      messageType: event.messageType,
      forcedPrompt: forced,
      sectionSkipped: skipSection,
      sectionNames: Object.keys(event.systemPromptOptions.sections),
    });
    if (forcePrompt !== undefined && forcePrompt.length > 0) {
      return { systemPrompt: forcePrompt };
    }
    if (section !== undefined && !skipSection) {
      // Additive section only: never replace the prompt another extension or the user configured.
      event.systemPromptOptions.sections[section.name] = section.text;
    }
    if (customMessageText === undefined || customMessageText.length === 0) {
      return undefined;
    }
    return {
      message: {
        customType: "pi-code-intelligence-probe",
        content: customMessageText,
        display: false,
      },
    };
  });

  pi.on("context", (event) => {
    record({
      event: "context",
      requestIndex: requestIndex + 1,
      messages: describeMessages(event.messages as unknown as readonly unknown[]),
    });
    return undefined;
  });

  pi.on("context_with_system", (event, ctx) => {
    record({
      event: "context_with_system",
      requestIndex: requestIndex + 1,
      messages: describeMessages(event.messages as unknown as readonly unknown[]),
      branchToolCallIds: storedToolResultIds(ctx.sessionManager.getBranch()),
      storedToolCallIds: storedToolResultIds(ctx.sessionManager.getEntries()),
    });
    return undefined;
  });

  pi.on("before_provider_request", (event: { payload: unknown }) => {
    if (!rewritePayload) {
      return undefined;
    }
    const payload =
      typeof event.payload === "object" && event.payload !== null && !Array.isArray(event.payload)
        ? (event.payload as Record<string, unknown>)
        : {};
    return { ...payload, probe: PAYLOAD_REWRITE_MARKER };
  });

  pi.on("tool_result", (event) => {
    record({
      event: "tool_result",
      toolName: event.toolName,
      toolCallId: event.toolCallId,
      isError: event.isError,
      text: textOfContent((event as { content?: unknown }).content).slice(0, MAX_TEXT),
    });
    return undefined;
  });

  pi.on("session_compact", (event) => {
    record({ event: "session_compact", reason: event.reason, fromExtension: event.fromExtension });
    return undefined;
  });

  pi.on("session_before_fork", (event) => {
    record({ event: "session_before_fork", reason: event.entryId });
    return undefined;
  });

  pi.on("session_before_switch", (event) => {
    record({
      event: "session_before_switch",
      reason: event.reason,
      ...(event.targetSessionFile === undefined ? {} : { previousSessionFile: event.targetSessionFile }),
    });
    return undefined;
  });

  pi.on("session_shutdown", (event) => {
    record({ event: "session_shutdown", reason: event.reason });
    return undefined;
  });
}
