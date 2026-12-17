import Type from "typebox";
import Value from "typebox/value";
import type { ExtensionAPI, ToolResultEventResult } from "@earendil-works/pi-coding-agent";

import type { CommandRunner } from "../../../contracts/ports.ts";
import { createDefaultAdapters } from "../../autotest/adapters/index.ts";
import type { Adapter } from "../../autotest/adapters/types.ts";
import { observeBashTestRun } from "../../autotest/bash-observe.ts";
import {
  activeTestAdapters,
  runAffectedAutoTests,
  workspaceForCwd,
  type AutoTestExecutionOutcome,
  type AutoTestFailureReason,
  type AutoTestPolicy,
  type AutoTestTrigger,
} from "../../autotest/execution.ts";
import { captureEnvFingerprint } from "../../autotest/fingerprints.ts";
import { ensureTestMap } from "../../autotest/graph/map.ts";
import type { AutotestStore } from "../../autotest/store.ts";
import { readBashFacts } from "./bash-result.ts";

/**
 * Pi-side wiring of the auto-test hook (T4, D5).
 *
 * The owned `edit` replacement asks this controller for a summary after a successful edit; the
 * native `write` tool is observed through `tool_result`, because this package does not own it.
 * Every gate is checked at call time: feature off, an untrusted workspace, a closed store or a
 * missing workspace leaves the host result byte-identical. Runs are serialized so two edits cannot
 * race the map/store updates, and each run has its own bounded internal deadline.
 */

export interface AutoTestControllerDeps {
  enabled(): boolean;
  trusted(): boolean;
  store(): AutotestStore | undefined;
  cwd?(): string | undefined;
  adapters?: readonly Adapter[];
  runner?: CommandRunner;
  now?: () => number;
  env?: Readonly<Record<string, string | undefined>>;
  selectionTimeoutMs?: number;
  mapTimeoutMs?: number;
  timeoutMs?: number;
  maxOutputBytes?: number;
  detailMaxBytes?: number;
  policy?: () => Partial<AutoTestPolicy> | undefined;
  ensureMap?: Parameters<typeof runAffectedAutoTests>[0]["ensureMap"];
}

export interface AutoTestMutationRequest {
  readonly changedFiles: readonly string[];
  readonly trigger: AutoTestTrigger;
  readonly toolCallId: string;
  readonly cwd?: string;
  readonly signal?: AbortSignal;
}

export interface AutoTestMutationResult {
  /** Present only when a run completed with parseable results. */
  readonly summary?: string;
  readonly outcome: AutoTestExecutionOutcome;
}

export interface AutoTestBashRequest {
  readonly command: string;
  readonly output: string;
  readonly outputComplete: boolean;
  readonly exitCode?: number | null;
  readonly cwd?: string;
  readonly toolCallId: string;
}

export interface AutoTestBashObservationResult {
  readonly status: "recorded" | "skipped";
  readonly reason?: string;
  readonly runId?: number;
}

export interface AutoTestController {
  runMutation(request: AutoTestMutationRequest): Promise<AutoTestMutationResult>;
  /** Observes a bash test command/result pair; never executes a test or edits the host result. */
  observeBash(request: AutoTestBashRequest): Promise<AutoTestBashObservationResult>;
  /** The workspace id the retrieval tool should read; undefined when no workspace is explicit. */
  workspaceId(): string | undefined;
}

function skip(reason: AutoTestFailureReason): AutoTestMutationResult {
  return { outcome: { status: "unchanged", reason } };
}

export function createAutoTestController(deps: AutoTestControllerDeps): AutoTestController {
  let queue: Promise<void> = Promise.resolve();
  const sharedAdapters = deps.adapters ?? createDefaultAdapters();

  function serialized<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task, task);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function execute(request: AutoTestMutationRequest): Promise<AutoTestMutationResult> {
    try {
      if (!deps.enabled()) return skip("disabled");
      if (!deps.trusted()) return skip("untrusted");
      const store = deps.store();
      if (store === undefined) return skip("store-unavailable");
      const cwd = request.cwd ?? deps.cwd?.();
      const workspace = workspaceForCwd(cwd);
      if (workspace === undefined) return skip("no-workspace");
      const policy = deps.policy?.();
      const outcome = await runAffectedAutoTests({
        store,
        workspace,
        changedFiles: request.changedFiles,
        trigger: request.trigger,
        toolCallId: request.toolCallId,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
        adapters: sharedAdapters,
        ...(deps.runner === undefined ? {} : { runner: deps.runner }),
        ...(deps.now === undefined ? {} : { now: deps.now }),
        ...(deps.env === undefined ? {} : { env: deps.env }),
        ...(deps.selectionTimeoutMs === undefined ? {} : { selectionTimeoutMs: deps.selectionTimeoutMs }),
        ...(deps.mapTimeoutMs === undefined ? {} : { mapTimeoutMs: deps.mapTimeoutMs }),
        ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
        ...(deps.maxOutputBytes === undefined ? {} : { maxOutputBytes: deps.maxOutputBytes }),
        ...(deps.detailMaxBytes === undefined ? {} : { detailMaxBytes: deps.detailMaxBytes }),
        ...(policy === undefined ? {} : { policy }),
        ...(deps.ensureMap === undefined ? {} : { ensureMap: deps.ensureMap }),
      });
      return outcome.status === "completed" ? { summary: outcome.summary, outcome } : { outcome };
    } catch (error) {
      return {
        outcome: {
          status: "unchanged",
          reason: "unexpected-error",
          detail: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  async function executeBash(request: AutoTestBashRequest): Promise<AutoTestBashObservationResult> {
    try {
      if (!deps.enabled()) return { status: "skipped", reason: "disabled" };
      if (!deps.trusted()) return { status: "skipped", reason: "untrusted" };
      const store = deps.store();
      if (store === undefined) return { status: "skipped", reason: "store-unavailable" };
      const cwd = request.cwd ?? deps.cwd?.();
      const workspace = workspaceForCwd(cwd);
      if (workspace === undefined) return { status: "skipped", reason: "no-workspace" };
      // A complete bash run can only seed recyclable passes against a complete map. Build the
      // map once when it is missing (bounded); direct observation without a map stays non-seeding.
      const metadata = store.readTestMapMetadata({ workspaceId: workspace.id });
      if (metadata.status !== "found" || metadata.value === undefined) {
        try {
          const adapters = sharedAdapters;
          const active = activeTestAdapters(workspace.root, adapters);
          if (active.length > 0) {
            const ensureMap = deps.ensureMap ?? ensureTestMap;
            const envFingerprint = captureEnvFingerprint(deps.env === undefined ? {} : { env: deps.env });
            ensureMap(workspace, active, {
              store,
              envFingerprint,
              timeoutMs: deps.mapTimeoutMs ?? 5_000,
              ...(deps.now === undefined ? {} : { now: deps.now }),
            });
          }
        } catch {
          // A failed map build leaves the observation non-recyclable, never fails the bash result.
        }
      }
      const outcome = observeBashTestRun({
        store,
        workspace,
        command: request.command,
        output: request.output,
        outputComplete: request.outputComplete,
        ...(request.exitCode === undefined ? {} : { exitCode: request.exitCode }),
        adapters: sharedAdapters,
        ...(deps.now === undefined ? {} : { now: deps.now }),
        ...(deps.env === undefined ? {} : { env: deps.env }),
      });
      if (outcome.status === "recorded") return { status: "recorded", runId: outcome.runId };
      return { status: "skipped", reason: outcome.reason };
    } catch {
      return { status: "skipped", reason: "unexpected-error" };
    }
  }

  return {
    runMutation(request: AutoTestMutationRequest): Promise<AutoTestMutationResult> {
      return serialized(() => execute(request));
    },
    observeBash(request: AutoTestBashRequest): Promise<AutoTestBashObservationResult> {
      return serialized(() => executeBash(request));
    },
    workspaceId(): string | undefined {
      return workspaceForCwd(deps.cwd?.())?.id;
    },
  };
}

/** Appends one summary line after the host's own text, keeping the host bytes as an exact prefix. */
export function appendSummaryText(text: string, summary: string): string {
  if (text.length === 0) return summary;
  return `${text}${text.endsWith("\n") ? "" : "\n"}${summary}`;
}

export function appendSummaryToContent(content: unknown, summary: string): unknown[] {
  if (!Array.isArray(content)) {
    return [{ type: "text", text: summary }];
  }
  const blocks = content.map((block) => (typeof block === "object" && block !== null ? { ...block } : block));
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index] as { type?: unknown; text?: unknown } | undefined;
    if (block !== undefined && block.type === "text" && typeof block.text === "string") {
      blocks[index] = { ...block, text: appendSummaryText(block.text, summary) };
      return blocks;
    }
  }
  blocks.push({ type: "text", text: summary });
  return blocks;
}

/** Adds one summary line to a tool result while preserving content blocks and every other field. */
export function appendSummaryToResult<T extends Record<string, unknown>>(result: T, summary: string): T {
  return {
    ...result,
    content: appendSummaryToContent(result["content"], summary),
  };
}

const WriteEventSchema = Type.Object({
  toolName: Type.Literal("write"),
  toolCallId: Type.String({ minLength: 1 }),
  input: Type.Object({ path: Type.Optional(Type.String()) }),
  content: Type.Array(Type.Object({ type: Type.Literal("text"), text: Type.String() })),
  isError: Type.Boolean(),
});

const WriteDetailsSchema = Type.Object({
  path: Type.Optional(Type.String()),
  changed: Type.Optional(Type.Boolean()),
});

export interface WriteFacts {
  readonly toolCallId: string;
  readonly path: string;
}

/** Reads a successful, changed native write; anything unreadable or no-op is ignored. */
export function readWriteFacts(event: unknown): WriteFacts | undefined {
  try {
    if (!Value.Check(WriteEventSchema, event)) return undefined;
    const record = event as Record<string, unknown>;
    if (record["isError"] === true) return undefined;
    const detailsValue = record["details"];
    if (detailsValue !== undefined && Value.Check(WriteDetailsSchema, detailsValue)) {
      const details = detailsValue as { path?: string; changed?: boolean };
      if (details.changed === false) return undefined;
      const detailPath = typeof details.path === "string" && details.path.trim().length > 0 ? details.path : undefined;
      const inputPath = (record["input"] as { path?: string }).path;
      const path = detailPath ?? (typeof inputPath === "string" && inputPath.trim().length > 0 ? inputPath : undefined);
      if (path !== undefined) return { toolCallId: record["toolCallId"] as string, path };
    }
    const inputPath = (record["input"] as { path?: string }).path;
    if (typeof inputPath !== "string" || inputPath.trim().length === 0) return undefined;
    return { toolCallId: record["toolCallId"] as string, path: inputPath };
  } catch {
    return undefined;
  }
}

const MAX_TRACKED_CALLS = 1_000;

export async function processWriteAutoTestResult(
  event: unknown,
  controller: AutoTestController,
  processed: Set<string>,
): Promise<ToolResultEventResult | undefined> {
  try {
    const facts = readWriteFacts(event);
    if (facts === undefined) return undefined;
    if (processed.has(facts.toolCallId)) return undefined;
    processed.add(facts.toolCallId);
    const result = await controller.runMutation({
      changedFiles: [facts.path],
      trigger: "write",
      toolCallId: facts.toolCallId,
    });
    if (result.summary === undefined) return undefined;
    const record = event as Record<string, unknown>;
    return {
      content: appendSummaryToContent(record["content"], result.summary) as ToolResultEventResult["content"],
      // The host drops both fields unless the hook returns them; neither may change.
      details: record["details"],
      structuredContent: record["structuredContent"] as ToolResultEventResult["structuredContent"],
      isError: record["isError"] as boolean,
    };
  } catch {
    return undefined;
  }
}

async function processBashAutoTestResult(
  event: unknown,
  controller: AutoTestController,
  processed: Set<string>,
): Promise<undefined> {
  try {
    if (typeof event !== "object" || event === null) return undefined;
    const record = event as Record<string, unknown>;
    if (record["toolName"] !== "bash") return undefined;
    const facts = readBashFacts(event);
    if (facts === undefined) return undefined;
    const callId = record["toolCallId"];
    if (typeof callId !== "string" || callId.length === 0) return undefined;
    if (processed.has(callId)) return undefined;
    processed.add(callId);
    await controller.observeBash({
      command: facts.command,
      output: facts.capturedText,
      outputComplete: facts.completeness === "complete",
      ...(facts.exitCode === undefined ? {} : { exitCode: facts.exitCode }),
      toolCallId: callId,
    });
  } catch {
    // Observation never throws into the host and never rewrites the bash result.
  }
  return undefined;
}

/** Stable section key and fixed bytes for the opt-in no-rerun guideline (<= 200 bytes). */
export const AUTOTEST_GUIDANCE_SECTION_ID = "pi_code_intelligence_autotest";
export const AUTOTEST_NO_RERUN_GUIDANCE =
  "When the auto-test summary reports the tests for edited files, do not re-run the same tests unless the summary is FAILED or scope changed.";

/**
 * Opt-in model guidance (T12): emits one compact fixed section through the existing
 * `before_agent_start`/`systemPromptOptions.sections` seam, without touching other sections or a
 * forced prompt. With the flag off the handler is not registered, so prompt bytes are unchanged.
 */
export function registerAutoTestGuidanceHook(
  pi: Pick<ExtensionAPI, "on">,
  options: { enabled(): boolean },
): { registered: boolean } {
  pi.on("before_agent_start", (event: unknown) => {
    try {
      if (!options.enabled()) return undefined;
      if (typeof event !== "object" || event === null) return undefined;
      const record = event as Record<string, unknown>;
      const optionsValue = record["systemPromptOptions"];
      if (typeof optionsValue !== "object" || optionsValue === null) return undefined;
      const promptOptions = optionsValue as Record<string, unknown>;
      const forced = promptOptions["forceSystemPrompt"];
      if (typeof forced === "string" && forced.length > 0) return undefined;
      const sections = promptOptions["sections"];
      if (typeof sections !== "object" || sections === null) return undefined;
      const sectionMap = sections as Record<string, unknown>;
      if (sectionMap[AUTOTEST_GUIDANCE_SECTION_ID] === AUTOTEST_NO_RERUN_GUIDANCE) return undefined;
      sectionMap[AUTOTEST_GUIDANCE_SECTION_ID] = AUTOTEST_NO_RERUN_GUIDANCE;
    } catch {
      // Guidance is optional: a malformed event is left untouched.
    }
    return undefined;
  });
  return { registered: true };
}

export function registerWriteAutoTestHook(
  pi: Pick<ExtensionAPI, "on">,
  controller: AutoTestController,
): { registered: boolean } {
  const processed = new Set<string>();
  const bashProcessed = new Set<string>();
  pi.on("tool_result", async (event: unknown) => {
    if (processed.size > MAX_TRACKED_CALLS) {
      const keep = [...processed].slice(Math.floor(MAX_TRACKED_CALLS / 2));
      processed.clear();
      for (const id of keep) processed.add(id);
    }
    if (bashProcessed.size > MAX_TRACKED_CALLS) {
      const keep = [...bashProcessed].slice(Math.floor(MAX_TRACKED_CALLS / 2));
      bashProcessed.clear();
      for (const id of keep) bashProcessed.add(id);
    }
    const record = typeof event === "object" && event !== null ? (event as Record<string, unknown>) : undefined;
    if (record !== undefined && record["toolName"] === "bash") {
      await processBashAutoTestResult(event, controller, bashProcessed);
      return undefined;
    }
    return processWriteAutoTestResult(event, controller, processed);
  });
  return { registered: true };
}
