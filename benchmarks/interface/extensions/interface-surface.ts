/**
 * A benchmark-only Pi extension that records the **request** the model would receive, at zero cost.
 *
 * The recorded run's failure came from reading the wrong place: the transcript's system message
 * still lists a declaration a variant hides (`ToolLoadoutChanges.hiddenDeclarations`: "the
 * transcript still declares them"), so an instrument that verifies from the transcript refuses a
 * variant the host did deliver. This extension registers a credential-free scripted provider and
 * records, per request, the tool declarations the host really sent — the same list the model's
 * provider receives — plus the leading system prompt where a `promptGuidelines` bullet lands.
 *
 * It also registers one small tool of its own so it can observe the loadout: `prepareLoadout` is
 * the only place that resolves each tool's `promptGuidelines` (`ToolLoadout.getPromptGuidelines`),
 * and it is the same hook the description variant uses. That tool declares itself hidden, and the
 * recorded request is what proves it never reached the model.
 *
 * Nothing here opens a socket, reads a credential or calls a model: the transport is in-process and
 * every response is scripted.
 *
 * Environment:
 * - `PI_INTERFACE_SURFACE_OUT`: absolute path of the JSONL observation file.
 */

import { appendFileSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  collapseSystemMessages,
  createFauxCore,
  createProvider,
  fauxAssistantMessage,
  getCurrentTools,
  getSystemMessageText,
  type AssistantMessage,
  type Message,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import Type from "typebox";

export const SURFACE_PROVIDER = "interface-surface-probe";
export const SURFACE_MODEL = "interface-surface-1";
export const SURFACE_API = "interface-surface-probe-api";
export const SURFACE_OUT_ENV = "PI_INTERFACE_SURFACE_OUT";

/** The tool this extension owns; active so its hook runs, hidden so the model never sees it. */
export const SURFACE_OBSERVER_TOOL = "interface_surface_observer";

/** One tool declaration the request carried. */
export interface RecordedDeclaration {
  readonly name: string;
  readonly description: string;
}

/** One JSONL observation, read back by `capture.ts`. */
export type SurfaceObservation =
  | {
      readonly event: "loadout";
      /** Per declared tool, the `promptGuidelines` the host resolved for it. */
      readonly guidelines: Readonly<Record<string, readonly string[]>>;
    }
  | {
      readonly event: "request";
      readonly tools: readonly RecordedDeclaration[];
      readonly systemPrompt: string;
    };

function mustOut(): string {
  const target = process.env[SURFACE_OUT_ENV];
  if (target === undefined || target.length === 0) {
    throw new Error(`${SURFACE_OUT_ENV} is not set`);
  }
  return target;
}

/** The tool declarations a request carries, resolved the way Pi's own transports resolve them. */
function recordable(messages: readonly unknown[]): RecordedDeclaration[] {
  return getCurrentTools(messages as unknown as Message[]).map((tool) => ({
    name: tool.name,
    description: tool.description,
  }));
}

export default function interfaceSurface(pi: ExtensionAPI): void {
  const target = mustOut();
  const record = (observation: SurfaceObservation): void => {
    appendFileSync(target, `${JSON.stringify(observation)}\n`);
  };

  const core = createFauxCore({
    api: SURFACE_API,
    provider: SURFACE_PROVIDER,
    models: [
      {
        id: SURFACE_MODEL,
        name: "Interface surface probe model",
        reasoning: false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 8_192,
      },
    ],
  });

  const stream = (model: Model<string>, context: TranscriptContext, options?: SimpleStreamOptions) => {
    const collapsed = collapseSystemMessages(context) as unknown as { messages: readonly unknown[] };
    const leading = collapsed.messages[0];
    const systemPrompt =
      typeof leading === "object" && leading !== null && (leading as { role?: unknown }).role === "system"
        ? getSystemMessageText(leading as Parameters<typeof getSystemMessageText>[0])
        : "";
    record({ event: "request", tools: recordable(collapsed.messages), systemPrompt });
    return core.stream(model, context, options);
  };

  pi.registerProvider(
    createProvider({
      id: SURFACE_PROVIDER,
      name: "Interface surface probe",
      auth: { apiKey: { name: "Surface probe", resolve: async () => ({ auth: {} }) } },
      models: core.models,
      api: { stream, streamSimple: stream },
    }),
  );

  core.setResponses([fauxAssistantMessage("surface probe complete", { stopReason: "stop" }) as AssistantMessage]);

  pi.registerTool({
    name: SURFACE_OBSERVER_TOOL,
    label: "Interface surface observer",
    description:
      "Owns no native name; it exists so its prepareLoadout hook can record the resolved guidelines, and it declares itself hidden.",
    parameters: Type.Object({}),
    prepareLoadout(loadout) {
      const guidelines: Record<string, readonly string[]> = {};
      for (const tool of loadout.declared) {
        guidelines[tool.name] = [...loadout.getPromptGuidelines(tool.name)];
      }
      record({ event: "loadout", guidelines });
      return { hiddenDeclarations: [SURFACE_OBSERVER_TOOL] };
    },
    async execute() {
      return { content: [{ type: "text" as const, text: "interface surface observer" }], details: {} };
    },
  });
}
