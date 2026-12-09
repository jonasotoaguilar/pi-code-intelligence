import type { RpcRecord } from "./rpc.ts";

/**
 * Shared types for the Stage B pilot: arms, tasks, the run plan and one run's result.
 * Nothing here reads a file or starts a process.
 */

export type ArmId = "A" | "B" | "C" | "D";

/**
 * Outcome of preparing the CodeGraph index an arm's tools answer from.
 * A failure is reported, never thrown, so its cost stays visible in the cell result.
 */
export interface IndexPreparation {
  /** Time the preparation took, including a timeout or a failed start. */
  readonly ms: number;
  /** Why no usable index was created; absent when preparation succeeded. */
  readonly failure?: string;
}

/** The three gate-slice features. Each arm turns on exactly the ones it measures. */
export interface ArmFeatures {
  readonly explore: boolean;
  readonly recall: boolean;
  readonly outputShaping: boolean;
}

/**
 * A tool set the pilot does not provide itself. The runner refuses to start the arm until the
 * environment variable names an extension that supplies those tools; nothing is installed here.
 */
export interface ExternalToolProvider {
  readonly envVar: string;
  readonly toolNames: readonly string[];
  readonly requirement: string;
}

export interface ArmDefinition {
  readonly id: ArmId;
  readonly label: string;
  readonly summary: string;
  readonly features: ArmFeatures;
  /** Repository-relative extension entry points loaded with `-e`; empty for native Pi. */
  readonly extensions: readonly string[];
  /** Tool allowlist passed to `--tools`. */
  readonly tools: readonly string[];
  /** Tools whose calls reach a retrieval backend; used for the backend-call count. */
  readonly backendTools: readonly string[];
  readonly externalProvider?: ExternalToolProvider;
}

export type TaskClass =
  | "structural-edit"
  | "caller-impact"
  | "literal"
  | "unindexed"
  | "no-result"
  | "test-failure"
  | "git-history"
  | "multi-file-refactor";

export interface TaskLimits {
  readonly maxTurns: number;
  readonly wallTimeMs: number;
}

export interface TaskVerifier {
  /** Probe under `corpus/probes`, copied into the worktree and run with `node --test`. */
  readonly probe: string;
  /** Fixture paths compared byte for byte before the probe runs. */
  readonly protectedPaths: readonly string[];
}

export interface AgentTask {
  readonly id: string;
  readonly taskClass: TaskClass;
  readonly title: string;
  readonly prompt: string;
  readonly limits: TaskLimits;
  readonly verifier: TaskVerifier;
}

export interface PlannedCell {
  readonly taskId: string;
  readonly armId: ArmId;
  /** Position inside the task's rotated arm order, 0 through 3. */
  readonly order: number;
}

export interface RunPlan {
  readonly model: string;
  readonly provider?: string;
  readonly thinking?: string;
  readonly arms: readonly ArmDefinition[];
  readonly tasks: readonly AgentTask[];
  readonly cells: readonly PlannedCell[];
}

export interface TokenUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** Subset of `output`; undefined when the provider reports no breakdown. */
  readonly reasoning: number | undefined;
  readonly total: number;
  readonly costUsd: number | undefined;
}

export type UsageSource = "message-usage" | "session-stats" | "unreported";
export type CostSource = "provider-billed" | "catalog-estimate" | "session-total" | "unreported";

export interface CellMetrics {
  readonly turns: number;
  readonly directToolCalls: number;
  readonly nestedToolCalls: number;
  readonly backendCalls: number;
  readonly commandExecutions: number;
  readonly timeToFirstEditMs: number | undefined;
  /** Prompt accepted through the final settle, plus index preparation. */
  readonly wallTimeMs: number;
  /**
   * Time the runner spent building the arm's CodeGraph index before the prompt was accepted.
   * Always present; zero for every arm that needs no index (A, C and D).
   */
  readonly indexPrepMs: number;
  readonly toolCallsByName: Readonly<Record<string, number>>;
  readonly usage: TokenUsage;
  readonly usageSource: UsageSource;
  readonly costSource: CostSource;
}

/** One record as the runner observed it: the protocol record plus its arrival time. */
export interface ObservedRecord {
  readonly record: RpcRecord;
  readonly atMs: number;
}

export interface VerifierResult {
  readonly passed: boolean;
  readonly probe: string;
  readonly exitCode: number | null;
  readonly failures: readonly string[];
  readonly output: string;
}

export type CellOutcome =
  | "verified-pass"
  | "verified-fail"
  | "turn-limit"
  | "wall-clock-limit"
  | "aborted"
  | "error";

export interface CellResult {
  readonly runId: string;
  readonly taskId: string;
  readonly taskClass: TaskClass;
  readonly armId: ArmId;
  readonly armFeatures: ArmFeatures;
  readonly model: string;
  readonly provider: string | undefined;
  readonly thinking: string | undefined;
  readonly hostVersion: string;
  readonly fixtureCommit: string;
  readonly prompt: string;
  readonly limits: TaskLimits;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly outcome: CellOutcome;
  readonly metrics: CellMetrics;
  readonly verifier: VerifierResult;
  readonly errors: readonly string[];
}

export type PilotStop = "completed" | "budget" | "attempts";

export interface PilotAggregate {
  readonly generatedAt: string;
  readonly hostVersion: string;
  readonly model: string;
  readonly provider: string | undefined;
  readonly thinking: string | undefined;
  readonly caps: {
    readonly maxAttempts: number;
    readonly budgetUsd: number | undefined;
    readonly budgetTokens: number | undefined;
  };
  readonly stopped: PilotStop;
  readonly cells: readonly CellResult[];
}
