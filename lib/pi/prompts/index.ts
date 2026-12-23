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
  /** Slice 2 project-rules decision; present only when the project-context dep exists. */
  readonly projectContext?: { readonly status: "applied" | "omitted" | "unavailable"; readonly bytes: number };
}

/** Input handed to the slice-2 project-rules gather (bounded, fail-soft). */
export interface ProjectRulesGatherInput {
  readonly cwd: string;
  readonly role: string;
  readonly modelProfile: string;
  readonly sessionId?: string;
  readonly branchId?: string;
  readonly tools: readonly string[];
  readonly signal: AbortSignal;
  readonly deadlineMs: number;
}

export const PROJECT_RULES_DEADLINE_MS = 5_000;
export const PROJECT_RULES_MAX_BYTES = 8192;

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
  /**
   * Slice 2 (gate `features.projectContext`): absent or disabled means the gather never runs
   * and composition is byte-identical to the shipped behavior. When enabled, its bounded
   * stable-prefix text is prepended inside the same section key, ahead of guidance.
   */
  projectContext?: {
    enabled(): boolean;
    gather(input: ProjectRulesGatherInput): Promise<string | undefined>;
  };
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
  projectContext?: PromptHookDiagnostics["projectContext"],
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
    ...(projectContext === undefined ? {} : { projectContext }),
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
    promptsEnabled: boolean,
  ): Promise<PrefetchOutcome | undefined> => {
    if (prefetch === undefined) {
      return undefined;
    }
    // Prefetch belongs to the prompts arm: a project-context-only registration never runs it.
    if (!promptsEnabled) {
      return prefetch.skipped("feature-off");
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
    const promptsEnabled = options.enabled();
    let projectEnabled = false;
    try {
      projectEnabled = options.projectContext?.enabled() === true;
    } catch {
      projectEnabled = false;
    }
    if (!promptsEnabled && !projectEnabled) {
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
      // Prompts off + project-context on: guidance assets are never read; only rules deliver.
      const sections: Record<"global" | "role" | "model", SectionAsset> = !promptsEnabled
        ? {
            global: { status: "skipped", reason: SKIPPED_GLOBAL },
            role: { status: "skipped", reason: SKIPPED_ROLE },
            model: { status: "skipped", reason: SKIPPED_UNIVERSAL },
          }
        : {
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

      // Slice 2: bounded stable-prefix project rules, gathered only while its gate is on.
      // Any failure degrades to "unavailable" diagnostics and leaves guidance untouched.
      let projectText: string | undefined;
      let projectReport: PromptHookDiagnostics["projectContext"];
      if (options.projectContext !== undefined) {
        if (!projectEnabled) {
          projectReport = { status: "omitted", bytes: 0 };
        } else {
          try {
            const ids = sessionIdsOf(ctx);
            const gathered = await options.projectContext.gather({
              cwd: cwdOf(ctx) ?? "",
              role: role.role,
              modelProfile: profile.profile,
              ...(ids.sessionId === undefined ? {} : { sessionId: ids.sessionId }),
              ...(ids.branchId === undefined ? {} : { branchId: ids.branchId }),
              tools,
              signal: AbortSignal.timeout(PROJECT_RULES_DEADLINE_MS),
              deadlineMs: PROJECT_RULES_DEADLINE_MS,
            });
            const bounded = gathered === undefined ? undefined : gathered.slice(0, PROJECT_RULES_MAX_BYTES);
            if (bounded !== undefined && bounded.trim() !== "") {
              projectText = bounded;
              projectReport = { status: "applied", bytes: Buffer.byteLength(bounded, "utf8") };
            } else {
              projectReport = { status: "omitted", bytes: 0 };
            }
          } catch {
            projectReport = { status: "unavailable", bytes: 0 };
          }
        }
      }

      const prefetchOutcome = await decidePrefetch(event, ctx, role, profile, features, promptsEnabled);
      const composition = composePromptSections({
        sections,
        ...(prefetchOutcome?.decision.status === "injected"
          ? { evidence: { status: "loaded" as const, text: prefetchOutcome.decision.text } }
          : {}),
        capabilities: { features, tools },
      });
      const reported = reconcilePrefetch(prefetchOutcome, composition);

      // Rules slot into the stable prefix ahead of every other section in this same key;
      // with no rules text the composed bytes are exactly the shipped composition.
      const finalContent =
        projectText === undefined
          ? composition.content
          : composition.applied
            ? `${projectText}\n\n${composition.content}`
            : projectText;
      const applied = composition.applied || projectText !== undefined;
      const finalComposition: PromptComposition = applied && finalContent !== composition.content
        ? { ...composition, content: finalContent, totalBytes: Buffer.byteLength(finalContent, "utf8"), applied: true }
        : composition;

      if (!applied) {
        options.onDiagnostics?.(diagnosticsOf(finalComposition, false, role, profile, reported, undefined, projectReport));
        return undefined;
      }

      const promptSections = event.systemPromptOptions.sections;
      if (promptSections[PROMPT_SECTION_ID] === finalContent) {
        options.onDiagnostics?.(diagnosticsOf(finalComposition, false, role, profile, reported, undefined, projectReport));
        return undefined;
      }

      // Mutate in place so a handler that already read the section map still observes the change.
      promptSections[PROMPT_SECTION_ID] = finalContent;
      options.onDiagnostics?.(diagnosticsOf(finalComposition, true, role, profile, reported, undefined, projectReport));
      return undefined;
    } catch {
      // Prompt guidance is optional: a failure before the section is set leaves the event untouched.
      return undefined;
    }
  };

  const unsubscribe = pi.on("before_agent_start", handler);
  return { registered: true, unsubscribe };
}
