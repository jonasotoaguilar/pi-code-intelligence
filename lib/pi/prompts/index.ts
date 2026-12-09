/**
 * Pi host adapter for prompt composition.
 *
 * The handler mutates only `event.systemPromptOptions.sections`, under one stable key, and never
 * returns a complete forced prompt. It is registered only when `prompts.enabled` is true; when a
 * later configuration turns prompts off it reads no asset and leaves the event untouched.
 *
 * The optional prefetch arm (E03) runs before the sections are composed and can only append a
 * trailing evidence block after them. It gathers at most once per task, never rewrites a guidance
 * section, and reports its decision — injected or the reason it was skipped — in diagnostics. With
 * the arm absent, or its flag off, the composed bytes are exactly what they were without it.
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
import type { PrefetchOutcome } from "../../intelligence/prefetch/index.ts";
import { skippedPrefetch } from "../../intelligence/prefetch/index.ts";
import {
  buildPromptDiagnostics,
  composePromptSections,
  EVIDENCE_SECTION_NAME,
  PROMPT_SECTION_ID,
  type PromptComposition,
  type PromptDiagnostics,
  type SectionAsset,
} from "../../policy/compose.ts";
import { resolveModelProfile, type ModelProfileResolution, type ModelSignal } from "../../policy/models.ts";
import { resolveRole, type RoleResolution } from "../../policy/roles.ts";
import { cwdOf, sessionIdsOf } from "../tools/session-context.ts";
import { createPromptAssetReader, type PromptAssetReader } from "./assets.ts";
import { createPromptPrefetch, type PromptPrefetch, type PromptPrefetchDeps } from "./prefetch.ts";

/** Prompt diagnostics plus the prefetch arm's decision for this turn. */
export interface PromptHookDiagnostics extends PromptDiagnostics {
  readonly prefetch?: PrefetchOutcome;
}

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
  /**
   * The prefetch arm (E03). Absent means the arm does not exist for this registration, so the
   * diagnostics carry no prefetch decision and the composed prompt has no evidence block.
   */
  prefetch?: PromptPrefetchDeps;
  /** Receives effective-prompt diagnostics; never receives prompt text. */
  onDiagnostics?(diagnostics: PromptHookDiagnostics): void;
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

/** The user prompt that starts this run, or `undefined` for a run a custom message started. */
function userTaskText(event: BeforeAgentStartEvent): string | undefined {
  return event.messageType === "user" ? event.prompt : undefined;
}

function emptyComposition(): PromptComposition {
  return { content: "", sections: [], totalBytes: 0, applied: false };
}

/** Diagnostics for one handler pass, with the prefetch decision when the arm exists. */
function diagnosticsOf(
  composition: PromptComposition,
  changed: boolean,
  role: RoleResolution,
  modelProfile: ModelProfileResolution,
  prefetch: PrefetchOutcome | undefined,
  skipped?: "forced-prompt",
): PromptHookDiagnostics {
  return {
    ...buildPromptDiagnostics({
      composition,
      changed,
      role,
      modelProfile,
      ...(skipped === undefined ? {} : { skipped }),
    }),
    ...(prefetch === undefined ? {} : { prefetch }),
  };
}

/**
 * A prefetch that believed it injected but whose block the composer omitted would be a diagnostic
 * that claims an injection which never reached the prompt. The report is corrected to the reason
 * the block was dropped, so the two surfaces can never disagree.
 */
function reconcilePrefetch(
  outcome: PrefetchOutcome | undefined,
  composition: PromptComposition,
): PrefetchOutcome | undefined {
  if (outcome === undefined || outcome.decision.status !== "injected") {
    return outcome;
  }
  const report = composition.sections.find((section) => section.name === EVIDENCE_SECTION_NAME);
  if (report?.status === "applied") {
    return outcome;
  }
  return {
    ...outcome,
    decision: {
      status: "skipped",
      reason: "over-bound",
      ...(report?.reason === undefined ? {} : { detail: report.reason }),
    },
  };
}

export function registerPromptHook(pi: ExtensionAPI, options: PromptHookOptions): RegisteredPromptHook {
  const prefetch: PromptPrefetch | undefined =
    options.prefetch === undefined ? undefined : createPromptPrefetch(options.prefetch);

  /** The arm's decision for this pass, without failing the pass when it cannot decide. */
  const decidePrefetch = async (
    event: BeforeAgentStartEvent,
    ctx: ExtensionContext,
    role: RoleResolution,
    profile: ModelProfileResolution,
    features: Readonly<Record<string, boolean>>,
  ): Promise<PrefetchOutcome | undefined> => {
    if (prefetch === undefined) {
      return undefined;
    }
    if (features.prefetch !== true) {
      return prefetch.skipped("feature-off");
    }
    try {
      return await prefetch.run({
        taskText: userTaskText(event),
        role: role.role,
        modelProfile: profile.profile,
        features,
        tools: options.activeTools(),
        cwd: cwdOf(ctx),
        ...sessionIdsOf(ctx),
      });
    } catch (error) {
      // The arm is an optimisation: a decision it cannot make is reported, never raised.
      const detail = error instanceof Error ? error.message : String(error);
      return skippedPrefetch("failed", `the prefetch failed: ${detail}`);
    }
  };

  const handler = async (
    event: BeforeAgentStartEvent,
    ctx: ExtensionContext,
  ): Promise<BeforeAgentStartEventResult | undefined> => {
    if (!options.enabled()) {
      return undefined;
    }
    try {
      const config = options.config();
      const role = resolveRole(roleSignal(options), config.roles);
      const profile = resolveModelProfile(modelSignal(ctx), config.modelProfiles);
      const features = options.features();
      const tools = options.activeTools();

      // An opaque forced prompt belongs to another extension; do not inject or read assets into it.
      const forced =
        typeof event.systemPromptOptions.forceSystemPrompt === "string" &&
        event.systemPromptOptions.forceSystemPrompt.length > 0;
      if (forced) {
        options.onDiagnostics?.(
          diagnosticsOf(
            emptyComposition(),
            false,
            role,
            profile,
            prefetch?.skipped("prompt-forced"),
            "forced-prompt",
          ),
        );
        return undefined;
      }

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

      const prefetchOutcome = await decidePrefetch(event, ctx, role, profile, features);
      const composition = composePromptSections({
        sections,
        ...(prefetchOutcome?.decision.status === "injected"
          ? { evidence: { status: "loaded" as const, text: prefetchOutcome.decision.text } }
          : {}),
        capabilities: { features, tools },
      });
      const reported = reconcilePrefetch(prefetchOutcome, composition);

      if (!composition.applied) {
        options.onDiagnostics?.(diagnosticsOf(composition, false, role, profile, reported));
        return undefined;
      }

      const promptSections = event.systemPromptOptions.sections;
      if (promptSections[PROMPT_SECTION_ID] === composition.content) {
        options.onDiagnostics?.(diagnosticsOf(composition, false, role, profile, reported));
        return undefined;
      }

      // Mutate in place so a handler that already read the section map still observes the change.
      promptSections[PROMPT_SECTION_ID] = composition.content;
      options.onDiagnostics?.(diagnosticsOf(composition, true, role, profile, reported));
      return undefined;
    } catch {
      // Prompt guidance is optional: a failure before the section is set leaves the event untouched.
      return undefined;
    }
  };

  const unsubscribe = pi.on("before_agent_start", handler);
  return { registered: true, unsubscribe };
}
