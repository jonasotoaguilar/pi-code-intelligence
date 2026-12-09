/**
 * Pi host adapter for prompt composition.
 *
 * The handler mutates only `event.systemPromptOptions.sections`, under one stable key, and never
 * returns a complete forced prompt. It is registered only when `prompts.enabled` is true; when a
 * later configuration turns prompts off it reads no asset and leaves the event untouched.
 *
 * Role identity comes from an explicit signal or exact agent-name routing only. This event exposes
 * no agent identity on the pinned host (ADR-0009), so an injected adapter may supply one; without
 * one the resolver reports the configured default as unresolved rather than guessing.
 */

import type {
  BeforeAgentStartEvent,
  BeforeAgentStartEventResult,
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import type { Config } from "../../../contracts/config.ts";
import {
  buildPromptDiagnostics,
  composePromptSections,
  PROMPT_SECTION_ID,
  type PromptComposition,
  type PromptDiagnostics,
  type SectionAsset,
} from "../../policy/compose.ts";
import { resolveModelProfile, type ModelProfileResolution, type ModelSignal } from "../../policy/models.ts";
import { resolveRole, type RoleResolution } from "../../policy/roles.ts";
import { createPromptAssetReader, type PromptAssetReader } from "./assets.ts";

export interface PromptHookOptions {
  /** `prompts.enabled`, read live so a configuration change takes effect without re-registration. */
  enabled(): boolean;
  config(): Pick<Config, "prompts" | "roles" | "modelProfiles">;
  /** Enabled feature flags used to keep guidance conditional. */
  features(): Readonly<Record<string, boolean>>;
  /** Tool names the host declares active for this session. */
  activeTools(): readonly string[];
  /** Explicit role signal from a launcher adapter; absent on the pinned host. */
  roleHint?(): string | undefined;
  /** Exact agent name from a launcher adapter; mapped through `roles.routing`. */
  agentName?(): string | undefined;
  /** Injected in tests; defaults to reading this package's own `assets/prompts/`. */
  readAsset?: PromptAssetReader;
  /** Receives effective-prompt diagnostics; never receives prompt text. */
  onDiagnostics?(diagnostics: PromptDiagnostics): void;
}

export interface RegisteredPromptHook {
  registered: boolean;
  unsubscribe(): void;
}

const SKIPPED_GLOBAL = "prompts.globalGuidelines is off";
const SKIPPED_ROLE = "prompts.roleGuidelines is off";
const SKIPPED_UNIVERSAL = "universal profile adds no model section";

function readSafely(
  reader: PromptAssetReader,
  section: "global" | "role" | "model",
  name: string,
): SectionAsset {
  try {
    return reader(section, name);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { status: "unreadable", reason: `asset read failed: ${detail}` };
  }
}

function roleSignal(options: PromptHookOptions): { explicitRole?: string; agentName?: string } {
  const explicitRole = options.roleHint?.();
  const agentName = options.agentName?.();
  return {
    ...(explicitRole === undefined ? {} : { explicitRole }),
    ...(agentName === undefined ? {} : { agentName }),
  };
}

function modelSignal(ctx: ExtensionContext): ModelSignal {
  const model = ctx.model;
  if (model === undefined) {
    return {};
  }
  return { provider: model.provider, modelId: model.id };
}

interface Composed {
  composition: PromptComposition;
  role: RoleResolution;
  profile: ModelProfileResolution;
}

function compose(options: PromptHookOptions, ctx: ExtensionContext): Composed {
  const config = options.config();
  const role = resolveRole(roleSignal(options), config.roles);
  const profile = resolveModelProfile(modelSignal(ctx), config.modelProfiles);
  const reader = options.readAsset ?? createPromptAssetReader();

  const sections: Record<"global" | "role" | "model", SectionAsset> = {
    global: config.prompts.globalGuidelines
      ? readSafely(reader, "global", "global")
      : { status: "skipped", reason: SKIPPED_GLOBAL },
    role: config.prompts.roleGuidelines
      ? readSafely(reader, "role", role.role)
      : { status: "skipped", reason: SKIPPED_ROLE },
    model:
      profile.profile === "universal"
        ? { status: "skipped", reason: SKIPPED_UNIVERSAL }
        : readSafely(reader, "model", profile.profile),
  };

  const composition = composePromptSections({
    sections,
    capabilities: { features: options.features(), tools: options.activeTools() },
  });
  return { composition, role, profile };
}

function emptyComposition(): PromptComposition {
  return { content: "", sections: [], totalBytes: 0, applied: false };
}

export function registerPromptHook(pi: ExtensionAPI, options: PromptHookOptions): RegisteredPromptHook {
  const handler = (event: BeforeAgentStartEvent, ctx: ExtensionContext): BeforeAgentStartEventResult | undefined => {
    if (!options.enabled()) {
      return undefined;
    }
    try {
      // An opaque forced prompt belongs to another extension; do not inject or read assets into it.
      const forced =
        typeof event.systemPromptOptions.forceSystemPrompt === "string" &&
        event.systemPromptOptions.forceSystemPrompt.length > 0;
      if (forced) {
        const role = resolveRole(roleSignal(options), options.config().roles);
        const modelProfile = resolveModelProfile(modelSignal(ctx), options.config().modelProfiles);
        options.onDiagnostics?.(
          buildPromptDiagnostics({
            composition: emptyComposition(),
            changed: false,
            role,
            modelProfile,
            skipped: "forced-prompt",
          }),
        );
        return undefined;
      }

      const { composition, role, profile } = compose(options, ctx);
      if (!composition.applied) {
        options.onDiagnostics?.(buildPromptDiagnostics({ composition, changed: false, role, modelProfile: profile }));
        return undefined;
      }

      const sections = event.systemPromptOptions.sections;
      if (sections[PROMPT_SECTION_ID] === composition.content) {
        options.onDiagnostics?.(buildPromptDiagnostics({ composition, changed: false, role, modelProfile: profile }));
        return undefined;
      }

      // Mutate in place so a handler that already read the section map still observes the change.
      sections[PROMPT_SECTION_ID] = composition.content;
      options.onDiagnostics?.(buildPromptDiagnostics({ composition, changed: true, role, modelProfile: profile }));
      return undefined;
    } catch {
      // Prompt guidance is optional: a failure before the section is set leaves the event untouched.
      return undefined;
    }
  };

  const unsubscribe = pi.on("before_agent_start", handler);
  return { registered: true, unsubscribe };
}
