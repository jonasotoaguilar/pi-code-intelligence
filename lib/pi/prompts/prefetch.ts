/**
 * The prompt hook's prefetch arm: the gates, the wall clock and the once-per-task rule.
 *
 * Everything the arm contributes is decided here, before a provider is reached: the flag, the
 * user-prompt task, the tracker, and the resolved role's own policy. The gather itself is injected
 * by the composition (`lib/pi/index.ts`), which owns the providers, the workspace resolution and
 * the request context, so this module never reads a file or starts a process.
 *
 * Two bounds are enforced here rather than trusted: the arm's wall clock (`caps.deadlineMs`) races
 * the gather and aborts it, and a gather that throws is a reported failure. A prefetch is an
 * optimisation: it may never fail a turn, never widen what a role may read, and never gather twice
 * for one task.
 */

import {
  createPrefetchTracker,
  mergePrefetchCaps,
  outcomeOfGather,
  prefetchFailure,
  skippedPrefetch,
  type PrefetchCaps,
  type PrefetchGatherResult,
  type PrefetchOutcome,
  type PrefetchTracker,
} from "../../intelligence/prefetch/index.ts";
import { resolveRolePolicy } from "../../policy/policies.ts";

/** What the hook knows and the composition needs to build one request context. */
export interface PrefetchTaskRequest {
  /** The user prompt that started the task, bounded by the extractor's own cap. */
  readonly taskText: string;
  /** The resolved role; recorded on the request and never inferred from the text. */
  readonly role: string;
  /** The resolved model profile; recorded on the request. */
  readonly modelProfile: string;
  /** Active tools of the role's own policy, never the host's full set. */
  readonly tools: readonly string[];
  readonly cwd: string;
  readonly sessionId: string;
  readonly branchId: string;
  /** The arm's remaining wall clock, in milliseconds. */
  readonly deadlineMs: number;
  /** Aborted when the arm's wall clock elapses. */
  readonly signal: AbortSignal;
}

/** The composition supplies the gather; the caps and the clock are the arm's own. */
export interface PromptPrefetchDeps {
  gather(request: PrefetchTaskRequest): Promise<PrefetchGatherResult>;
  caps?: Partial<PrefetchCaps>;
  now?(): number;
}

/** What one hook invocation supplies: the task text and the resolved policy of the session. */
export interface PrefetchRunContext {
  /** `undefined` when the run did not start from a user prompt. */
  readonly taskText: string | undefined;
  readonly role: string;
  readonly modelProfile: string;
  readonly features: Readonly<Record<string, boolean>>;
  readonly tools: readonly string[];
  readonly cwd: string | undefined;
  readonly sessionId: string;
  readonly branchId: string;
}

export interface PromptPrefetch {
  /** The decision for this turn, reusing the task's earlier one when there is one. */
  run(context: PrefetchRunContext): Promise<PrefetchOutcome>;
  /** A resumed decision that spent nothing, for a turn the arm deliberately did not reach. */
  skipped(reason: "feature-off" | "prompt-forced"): PrefetchOutcome;
}

type Raced<T> = { readonly status: "done"; readonly value: T } | { readonly status: "timeout" };

/** Bounds one promise by a wall clock; the timeout callback runs before the race resolves. */
async function withinDeadline<T>(work: Promise<T>, ms: number, onTimeout: () => void): Promise<Raced<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race<Raced<T>>([
      work.then((value) => ({ status: "done", value })),
      new Promise<Raced<T>>((resolve) => {
        timer = setTimeout(() => {
          onTimeout();
          resolve({ status: "timeout" });
        }, ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function createPromptPrefetch(
  deps: PromptPrefetchDeps,
  tracker: PrefetchTracker = createPrefetchTracker(),
): PromptPrefetch {
  const caps = mergePrefetchCaps(deps.caps);

  const remember = (context: PrefetchRunContext, taskText: string, outcome: PrefetchOutcome): PrefetchOutcome => {
    tracker.record(context.sessionId, taskText, outcome);
    return outcome;
  };

  return {
    skipped: (reason) => skippedPrefetch(reason),

    async run(context: PrefetchRunContext): Promise<PrefetchOutcome> {
      const taskText = context.taskText;
      if (taskText === undefined) {
        return skippedPrefetch("not-a-user-task");
      }
      const reused = tracker.reuse(context.sessionId, taskText);
      if (reused !== undefined) {
        return reused;
      }

      // Role-aware and narrowing only: the policy intersects the role's documented focus with the
      // features and tools this session actually has, so the arm can never hand a role evidence it
      // was not granted, and a role that does not focus prefetch is not asked at all.
      const policy = resolveRolePolicy({
        role: context.role,
        features: context.features,
        tools: context.tools,
      });
      if (!policy.features.includes("prefetch")) {
        return remember(
          context,
          taskText,
          skippedPrefetch("role-excluded", `role "${context.role}" does not focus prefetch`),
        );
      }
      if (policy.tools.length === 0) {
        return remember(
          context,
          taskText,
          skippedPrefetch("role-excluded", `role "${context.role}" has no active tool to read evidence with`),
        );
      }
      if (context.cwd === undefined) {
        return remember(context, taskText, skippedPrefetch("failed", "the host reported no working directory"));
      }

      const controller = new AbortController();
      const request: PrefetchTaskRequest = {
        taskText,
        role: context.role,
        modelProfile: context.modelProfile,
        tools: [...policy.tools],
        cwd: context.cwd,
        sessionId: context.sessionId,
        branchId: context.branchId,
        deadlineMs: caps.deadlineMs,
        signal: controller.signal,
      };
      const reason = `the prefetch did not finish inside ${String(caps.deadlineMs)} ms`;
      try {
        const raced = await withinDeadline(
          deps.gather(request),
          caps.deadlineMs,
          () => controller.abort(),
        );
        const gathered = raced.status === "timeout" ? prefetchFailure(reason) : raced.value;
        return remember(context, taskText, outcomeOfGather(gathered, 1));
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return remember(context, taskText, outcomeOfGather(prefetchFailure(`the prefetch failed: ${detail}`), 1));
      }
    },
  };
}
