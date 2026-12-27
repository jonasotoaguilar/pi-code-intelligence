import type { SetScore } from "./score.ts";
import type { RepetitionRollup, RollupEntry } from "./rollup.ts";
import type { Config } from "../../contracts/config.ts";
import type { ExploreContent } from "../../contracts/tools.ts";
import type { RpcRecord } from "./rpc.ts";

/**
 * Shared types for the Stage B pilot: arms, tasks, the run plan and one run's result.
 * Nothing here reads a file or starts a process.
 */

/** One pilot: `agents` is the 16 x A-D screen, `non-code` the 12 x K0-K3 pilot. */
export type SuiteName =
  | "agents"
  | "non-code"
  | "repos"
  | "headroom"
  | "scale"
  | "arch"
  | "hard"
  | "autotest"
  | "autotest-tdd"
  | "workflow"
  | "tooling"
  | "choice-v1"
  | "large-v1";

export type ArmId =
  | "A"
  | "A-CM"
  | "BV"
  | "B"
  | "C"
  | "D"
  | "P"
  | "R"
  | "K0"
  | "K1"
  | "K2"
  | "K3"
  | "U"
  | "F"
  | "W"
  | "UW"
  | "N"
  | "I"
  | "DS"
  | "EX"
  | "G"
  | "AR"
  | "S"
  | "Q"
  | "V"
  | "AT"
  | "ATG"
  | "ATD"
  | "ATC"
  | "SB"
  | "SG"
  | "SX"
  | "SI"
  | "SC"
  | "S0"
  | "CE"
  | "CF"
  | "GPB"
  | "GPC"
  | "GSA"
  | "GCR"
  | "GFL"
  | "GRA"
  | "GTI"
  | "GVC"
  | "GSI"
  | "CPR"
  | "CTE"
  | "CCE"
  | "QB"
  | "TG"
  | "CFB"
  | "CFQ"
  | "CFTG"
  | "CN"
  | "CO"
  | "SCG"
  | "COG"
  | "SOP"
  | "SH"
  | "SNORW"
  | "SMIN"
  | "SRD"
  | "SED"
  | "SBS"
  // Discovery-v1 textual arms (T25); catalogue D stays unregistered, its id is the gate arm above.
  | "SP"
  | "DG"
  | "L0S"
  | "L1S"
  | "LN"
  | "LD"
  | "LG"
  | "LP"
  | "LR"
  | "LPR"
  | "LE"
  | "LP2"
  | "CM"
  | "RE"
  | "DR"
  | "DE"
  | "SEDG"
  | "SBSG"
  | "E0"
  // GXP v1 structural-grep arms (T32/T33): GR0 native wrapper, GR1 product enriched grep,
  // GR2 hot-index definition enrichment, GR3/GR4 structural mode/relations family
  // (+field-isolation F forms), GR5 = GR3E + GR2 on textual calls.
  // GR2B and the GN diagnostic stay unregistered until their behaviour exists.
  | "GR0"
  | "GR1"
  | "GR2"
  | "GR3"
  | "GR3N"
  | "GR3E"
  | "GR4"
  | "GR4N"
  | "GR4E"
  | "GR5"
  | "GR3F"
  | "GR4F";

/**
 * Outcome of preparing the CodeGraph index an arm's tools answer from.
 * A failure is reported, never thrown, so its cost stays visible in the cell result.
 */
export interface IndexPreparation {
  /** Time the preparation took, including a timeout or a failed start. */
  readonly ms: number;
  /** Why no usable index was created; absent when preparation succeeded. */
  readonly failure?: string;
  /** Running CLI version observed from `status --json`; absent when unavailable. */
  readonly cliVersion?: string;
  /** Minimum supported CodeGraph CLI version. */
  readonly minimumVersion?: string;
  /** Preferred/tested CodeGraph CLI version. */
  readonly testedVersion?: string;
  /** Index builder version reported by status, when an index is available. */
  readonly builtWithVersion?: string;
  /** Whether status recommends rebuilding the index; informative only. */
  readonly reindexRecommended?: boolean;
}

/** The three gate-slice features. Each arm turns on exactly the ones it measures. */
export interface ArmFeatures {
  readonly explore: boolean;
  readonly recall: boolean;
  readonly outputShaping: boolean;
  /**
   * The `explore` knowledge flag: it publishes the `content` selector and composes the knowledge
   * provider. An arm that never measures documentation or configuration leaves it undefined, so
   * its configuration layer keeps exactly the three gate flags it always wrote.
   */
  readonly knowledgeRetrieval?: boolean;
  /**
   * The auto-test hook flag. Only arm AT turns it on; every existing arm leaves it undefined so its
   * configuration layer stays byte-identical to the recorded runs and resolves the shipped `false`.
   */
  readonly autoTest?: boolean;
  /** Context Engine gates (bench CE/CF arms only); every existing arm leaves them undefined. */
  readonly plannerBudgets?: boolean;
  readonly projectContext?: boolean;
  readonly staticAnalysis?: boolean;
  readonly memoryContext?: boolean;
  readonly handoffContext?: boolean;
  /**
   * Reuse/lexical/activity gates (bench CF arm only); every existing arm leaves them
   * undefined so its configuration layer stays byte-identical.
   */
  readonly contextReuse?: boolean;
  readonly fieldedLexical?: boolean;
  readonly repositoryActivity?: boolean;
  /**
   * Test/verification/semantic gates (bench CF arm only, ADR-0020/0021/0022); every other
   * arm leaves them undefined so its configuration layer stays byte-identical.
   */
  readonly testIntelligence?: boolean;
  readonly verificationContext?: boolean;
  readonly semanticIntelligence?: boolean;
  /** Typed search operations gate (bench SOP arm only); every other arm leaves it undefined. */
  readonly searchOperations?: boolean;
}

/**
 * The `explore` content policy one arm stands for (BENCHMARKS §10.2, K0-K3).
 *
 * The value is data on the arm, not prose in a README: `selector` says what the arm asks every
 * call to use, and `appliedBy` says which host-side surface makes it effective inside a cell. A
 * policy this package cannot set through a cell is declared `unsettable` and its cells abort, so
 * a cell can never be recorded as if it had measured that policy.
 */
export interface ContentPolicy {
  /** The `explore.content` value the arm pins for every call. */
  readonly selector: ExploreContent;
  /**
   * `feature-flag` — the arm's own feature flag pins the effective policy with no selector written;
   * `tool-default` — enabling the selector makes the shipped default apply, overrides allowed;
   * `config-key` — the arm writes `explore.defaultContent`, so an omitted selector resolves to the
   *   arm's policy; an explicit per-call argument still wins, which is the product's own rule;
   * `unsettable` — no configuration a cell can write reaches this value.
   */
  readonly appliedBy: "feature-flag" | "tool-default" | "config-key" | "unsettable";
  /** Present exactly when no cell can apply the policy; it names the knob that is missing. */
  readonly requirement?: string;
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

/** Default-off Context Engine gates used by the isolated/combined benchmark matrix. */
export type ContextGateKey =
  | "plannerBudgets"
  | "projectContext"
  | "staticAnalysis"
  | "contextReuse"
  | "fieldedLexical"
  | "repositoryActivity"
  | "testIntelligence"
  | "verificationContext"
  | "semanticIntelligence"
  | "searchOperations";

export interface ArmDefinition {
  readonly id: ArmId;
  readonly label: string;
  readonly summary: string;
  readonly features: ArmFeatures;
  /** Bench matrix arms only: exact default-off gates this arm turns on in its isolated layer. */
  readonly contextGates?: readonly ContextGateKey[];
  /** Repository-relative extension entry points loaded with `-e`; empty for native Pi. */
  readonly extensions: readonly string[];
  /** Tool allowlist passed to `--tools`. */
  readonly tools: readonly string[];
  /**
   * Tool names the arm deliberately hides (T7 hidden same-name registrations). They may be
   * passed to the host so hiding is exercised, but the host must not declare them to the model.
   */
  readonly expectedHiddenTools?: readonly string[];
  /** Tools whose calls reach a retrieval backend; used for the backend-call count. */
  readonly backendTools: readonly string[];
  readonly externalProvider?: ExternalToolProvider;
  /** An extension that queries CodeGraph itself needs the cell index prepared before launch. */
  readonly requiresCodegraphIndex?: boolean;
  /** Only the non-code suite's K arms carry one; the gate arms measure no content policy. */
  readonly contentPolicy?: ContentPolicy;
  /** Set only by the arm that measures the shipped prompt layer, which ships off. */
  readonly promptsEnabled?: boolean;
  /**
   * Same-name replacement the arm asks for, written through the same configuration layer as every
   * other arm flag (except the default-surface arm, which leaves config unset). Absent means the
   * arm replaces nothing.
   */
  readonly integration?: ArmIntegration;
  /**
   * Environment the arm's cells must run with, merged over the runner's environment.
   *
   * Only the replacement arm sets one. The pre-registration gate that decides same-name
   * registration reads the host's environment, and a benchmark cell loads this package alone in a
   * fresh agent directory, so no other same-name registrar can be present for those names. Without
   * the gate's own switch a cell in such an environment would be recorded under this arm's id while
   * running arm A's surface, which is the measurement error the arm exists to rule out.
   */
  readonly cellEnv?: Readonly<Record<string, string>>;
  /**
   * Ask the runner for the host's documented project-trust grant (`--approve`) in this arm's cells.
   * Only arm AT sets it: the auto-test hook executes only in a trusted workspace, and the fixture
   * carries no project-local trust resource that would grant trust implicitly.
   */
  readonly trustedWorkspace?: boolean;
  /**
   * The `autotest` configuration section this arm writes, when its policy differs from the shipped
   * defaults. Absent for every existing arm so its configuration layer stays byte-identical.
   */
  readonly autotest?: AutoTestArmConfig;
  /** Present only on the baseline-package arm (S0); absent means the runner's own HEAD tree. */
  readonly baselinePackage?: BaselinePackageSource;
  /** Settings written to the isolated agent-dir settings.json (for example native codemode.mode). */
  readonly agentSettings?: Readonly<Record<string, unknown>>;
}

/** The configuration-layer fragment that asks this package to own the host's tool names. */
export interface ArmIntegration {
  readonly mode: "replacement";
  readonly replaceTools: readonly Config["integration"]["replaceTools"][number][];
  /** T7 hidden same-name registrations (bench SH arm only); every other arm leaves it undefined. */
  readonly hideTools?: readonly NonNullable<Config["integration"]["hideTools"]>[number][];
}

/**
 * A baseline-package arm: its package extension resolves from an alternate checkout at
 * `commit` supplied at launch (`--baseline-package-root`), never silently from HEAD. Bench
 * harness extensions (recorder, bench tools) still resolve from the runner's own tree.
 */
export interface BaselinePackageSource {
  readonly kind: "baseline";
  readonly commit: string;
}

/** The `autotest` configuration fragment an arm writes; absent means the shipped defaults. */
export interface AutoTestArmConfig {
  readonly trigger?: Config["autotest"]["trigger"];
  readonly scope?: Config["autotest"]["scope"];
  readonly skipWhenAllRecyclable?: boolean;
  readonly maxHookMs?: number;
  readonly noRerunGuidance?: boolean;
}

/** The six choice-v1 families (DISCOVERY_EXPERIMENTS_V1 §6 C1), two prompts each. */
export type ChoiceFamily =
  | "name-search"
  | "symptom-search"
  | "inventory"
  | "known-location"
  | "history"
  | "targeted-change";

export type TaskClass =
  | "structural-edit"
  | "caller-impact"
  | "literal"
  | "unindexed"
  | "no-result"
  | "test-failure"
  | "git-history"
  | "multi-file-refactor"
  // BENCHMARKS §10.2 task classes. Two tasks each in the non-code suite.
  | "docs-question"
  | "config-question"
  | "code-implementation"
  | "mixed-contract"
  | "conflicting-evidence"
  | "multilingual-non-code";

export interface TaskLimits {
  readonly maxTurns: number;
  readonly wallTimeMs: number;
}

export interface TaskVerifier {
  /** Probe under `corpus/probes`, copied into the worktree and run with `node --test`. */
  readonly probe: string;
  /**
   * Fixture paths compared byte for byte before the probe runs. The non-code suite records `"."`:
   * its verifier compares the whole fixture and allows no change except `answer.json` and the
   * task's own `editable` files.
   */
  readonly protectedPaths: readonly string[];
  /** Non-code tasks: the only fixture files the cell may change besides `answer.json`. */
  readonly editable?: readonly string[];
}

/** A public repository a task is written against, pinned to the commit it was written for. */
export interface RepositorySource {
  readonly url: string;
  readonly commit: string;
  /**
   * Install the clone's runtime dependencies once, in the cache. Required by an implementation task:
   * its probe has to `require` the repository's own module to see behaviour rather than source text.
   */
  readonly install?: boolean;
}

/** Size tier, so a run can report the three fronts per tier instead of one aggregate. */
export type TaskTier = "small" | "medium" | "large";

/** Which improvement front a task scores: fewer turns, less time, or a better analysis. */
export type TaskFront = "exploration" | "implementation" | "verification";

export interface AgentTask {
  readonly id: string;
  readonly taskClass: TaskClass;
  readonly title: string;
  readonly prompt: string;
  readonly limits: TaskLimits;
  readonly verifier: TaskVerifier;
  /**
   * The required answer set, when the answer is a file list. Absent for tasks whose answer is not a
   * set. Used only for partial credit, never for the pass/fail verdict, which stays the probe's.
   */
  readonly gold?: readonly string[];
  /** The committed fixture a cell copies; absent means the Stage B agents fixture. */
  readonly fixture?: "agents" | "non-code" | "headroom" | "hard" | "autotest" | "autotest-tdd" | "tooling" | "choice-v1";
  /** Choice-v1 family of this prompt; absent outside that suite. */
  readonly choiceFamily?: ChoiceFamily;
  /**
   * Known-hard/unfair floor task: failed in both arms across the recorded runs, so its cells are
   * reported in their own bucket and excluded from the `decision` paired denominator. Default false.
   */
  readonly floor?: boolean;
  /**
   * Why a plain text search cannot answer this task, when that is the reason the task exists.
   *
   * A corpus with headroom is a corpus whose tasks defeat `grep` plus one `read`; a task that states
   * no reason is how one without headroom gets in, so the headroom corpus asserts this is present.
   */
  readonly headroom?: string;
  /**
   * A cloned repository instead of a committed fixture. Exactly one source may be named: a task is
   * either authored on a fixture this package ships or on a pinned remote, never both.
   */
  readonly repo?: RepositorySource;
  /** Reported per tier; absent means the task predates the graded corpus. */
  readonly tier?: TaskTier;
  /** Reported per front; absent means the task predates the graded corpus. */
  readonly front?: TaskFront;
  /**
   * A patch applied to the worktree before the agent sees it, relative to `corpus/patches`. This is how
   * a verification task plants the defect the agent has to find, so the defect is real code in a real
   * repository rather than a description of one.
   */
  readonly plant?: string;
  /**
   * What an exploration task asks about, so its tier can be computed instead of declared: the subtree
   * the question points at, the term whose matches are candidates, the hops the answer needs and
   * whether that term has plausible false positives.
   */
  /**
   * What an implementation task changes, so its tier is graded on change size rather than declared:
   * the files it touches and the net lines it adds or removes.
   */
  readonly change?: {
    readonly files: number;
    readonly netLines: number;
    /** Gross inserted+deleted lines across the reference change's source files (large-v1). */
    readonly grossLines?: number;
    /** Source lines of code of the pinned repository at its parent commit (large-v1). */
    readonly repoLoc?: number;
    /** Full SHA of the reference change commit this task re-derives; provenance only, never in a cell. */
    readonly changeCommit?: string;
    /** Test command the independent verifier runs inside the worktree (large-v1). */
    readonly testCommand?: string;
  };
  readonly search?: {
    readonly directory: string;
    readonly term: string;
    readonly hops: 1 | 2;
    readonly ambiguous: boolean;
  };
}

/** One row of the single official-model table (S17); defined once, consumed by plan/runner. */
export interface OfficialModel {
  readonly key: string;
  readonly provider: string;
  readonly modelId: string;
  readonly providerModel: string;
  readonly canonicalId: string;
  readonly checkpoint: string;
  readonly contextTokens: number;
  readonly maxOutputTokens: number;
  /** Declared effort vocabulary; empty means the model declares none (MiMo). */
  readonly thinkingLevels: readonly string[];
  readonly historicalControlThinking?: string;
}

/** Declared capabilities recorded per matrix cell (S17). */
export interface ModelCapabilities {
  readonly contextTokens: number;
  readonly maxOutputTokens: number;
  readonly thinkingLevels: readonly string[];
}

/** Per-cell provenance (S17/S18): what was requested, what the host reported, and the config hash. */
export interface CellProvenance {
  readonly baselineId?: string;
  readonly baselineCommit?: string;
  readonly provider: string;
  readonly modelId: string;
  readonly canonicalId: string;
  readonly checkpoint?: string;
  readonly runDate: string;
  readonly thinkingRequested: string;
  /** Host-reported effective thinking, or `"unknown"` when the host reports none. */
  readonly effectiveThinking: string;
  readonly capabilities: ModelCapabilities;
  readonly configHash: string;
  readonly hostVersion: string;
  readonly sessionId: string;
}

/** One expanded matrix cell: a conversation (stable session id) plus its provenance (S17–S20). */
export interface MatrixCellConfig extends CellProvenance {
  readonly taskId: string;
  readonly armId: ArmId;
  readonly repetition: number;
  readonly modelKey: string;
  readonly providerModel: string;
  readonly thinkingLevels: readonly string[];
}

/**
 * Quota/cost exactly as the host reported it (S19). Absent fields stay `undefined` (unknown),
 * never zero; `provenance` says whether anything was reported at all.
 */
export interface QuotaReport {
  readonly provenance: "reported" | "unknown";
  readonly field: "opencode.list_cost" | "cost" | "unreported";
  /** Quota-attributed figure: `opencode.list_cost` when reported, else reported cost total. */
  readonly quotaUsd: number | undefined;
  readonly listCostUsd: number | undefined;
  readonly costUsd: number | undefined;
  readonly allowance: number | string | Readonly<Record<string, unknown>> | undefined;
  readonly opencodeTokens: number | Readonly<Record<string, unknown>> | undefined;
  readonly totalTokens: number | undefined;
}

export interface PlannedCell {
  readonly taskId: string;
  readonly armId: ArmId;
  /** Position inside the task's rotated arm order, 0 through 3. */
  readonly order: number;
  /**
   * 0-based repetition index. Repetition `k` of one arm answers the same task as repetition `k` of
   * every other arm, so the record can pair them; a plan of one repetition records one `0`.
   */
  readonly repetition: number;
}

export interface RunPlan {
  readonly model: string;
  readonly provider?: string;
  readonly thinking?: string;
  /** Which suite the plan belongs to; absent reads as the Stage B `agents` suite. */
  readonly suite?: SuiteName;
  /** Cells planned per task x arm pair; every cell carries its 0-based index. Defaults to 1. */
  readonly repetitions: number;
  /** Seed recorded with the run and used by the paired report's bootstrap PRNG. */
  readonly seed: number;
  /** Alternate baseline checkout for baseline-package arms; absent when not supplied. */
  readonly baselinePackageRoot?: string;
  /** First-batch stop (choice-v1): end each cell at its first tool batch; absent/false is the default full-trajectory behaviour. */
  readonly firstBatch?: boolean;
  /** Whether `--approve` workspace trust was aligned across every arm in this plan. */
  readonly approveWorkspaces?: boolean;
  readonly arms: readonly ArmDefinition[];
  readonly tasks: readonly AgentTask[];
  readonly cells: readonly PlannedCell[];
  /** Matrix expansion aligned positionally with `cells`; absent on ordinary single-model plans. */
  readonly matrixCells?: readonly MatrixCellConfig[];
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

/**
 * Derived token view (S7/S33/S34): reported spend is `input + output` — `input` is uncached
 * input per the cache semantics in `metrics.ts` (`cacheHitRatio`), so cache tokens are reported
 * separately beside it, never inside the headline. `reasoning` is a subset of `output` and is
 * already included there; it is never added again. Every field is `null` when unknown (no
 * reported usage, or no prompt tokens for the ratio) — never 0 as a stand-in for unknown.
 */
export interface TokenSplit {
  readonly inputOutputTokens: number | null;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
  readonly cacheHitRatio: number | null;
}

export type UsageSource = "message-usage" | "session-stats" | "unreported";
export type CostSource = "provider-billed" | "catalog-estimate" | "session-total" | "unreported";

/** The selector arguments a same-name replacement accepts instead of, or beside, a path. */
export type ArgumentSelector = "section" | "key" | "symbol" | "pattern" | "glob";

/**
 * What the calls asked for, not only which tool was called.
 *
 * A name count cannot tell a native call from the same-name replacement that answers it, and it
 * cannot tell `cat` from `grep` inside `bash`. These counters read the arguments the stream already
 * carries (`rpc.ts` keeps the whole record), so a run can say whether the batch or selector options
 * were used and which shell commands the model kept typing. Every field is always present: a cell
 * that passed none records zeros, so an absent key never has to be read as "not measured".
 */
export interface ArgumentCounts {
  /** Calls whose arguments carried a non-empty `reads` array, and the ranges across those calls. */
  readonly reads: { readonly calls: number; readonly ranges: number };
  /** Calls whose arguments carried a non-empty `files` array, and the files across those calls. */
  readonly files: { readonly calls: number; readonly files: number };
  /** Per selector, the calls that passed it. All five keys are always present. */
  readonly selectors: Readonly<Record<ArgumentSelector, number>>;
  /** First token of every `bash` command, counted. Empty when the cell ran no bash call. */
  readonly commandTokens: Readonly<Record<string, number>>;
  /** Bash calls whose command contains a `cd` command word anywhere, and how many start with it. */
  readonly commandCd: { readonly calls: number; readonly first: number };
}

/**
 * What a cell's bash calls were made of, read segment by segment instead of by first word only.
 * Present on `CellMetrics` only when the cell ran at least one bash call.
 */
export interface ShellCommandMetrics {
  /** Shell segments across every bash call (`cd x && rg y` is two). */
  readonly segments: number;
  /** Program word per segment, counted (`cd`, `rg`, `head`). Env assignments are stripped. */
  readonly programs: Readonly<Record<string, number>>;
  /** Calls holding a construct whose intent cannot be read (inline script, heredoc, unbalanced quote). */
  readonly opaqueCalls: number;
  /** Calls with a definite mutation signal (`sed -i`, `tee`, `patch`, a file redirect, a mutating git verb). */
  readonly mutationCalls: number;
  /** Opaque calls that could have mutated anything; never counted as a landed mutation. */
  readonly possibleMutationCalls: number;
}

/**
 * What a cell had spent before its first successful mutation landed. The snapshot is taken when
 * that mutation call started (its decision point), so later activity never enters it. Absent on
 * `CellMetrics` when no mutation ever succeeded: an unmutated cell has no pre-mutation cost to
 * report, and inventing whole-run totals there would mislabel them.
 */
export interface PreMutationMetrics {
  /** Prompt accepted to the successful mutation's `tool_execution_end`; the moment it landed. */
  readonly timeToFirstSuccessfulMutationMs: number;
  /** Tool calls (direct and nested) that started before the successful mutation call did. */
  readonly toolCallsBeforeMutation: number;
  /**
   * UTF-8 bytes of model-visible text from completed non-error, non-mutation tool results before the
   * successful mutation call started: the source the model had been shown by then. Mutation-tool
   * results (including failed attempts) never count as exposure.
   */
  readonly sourceExposureBytes: number;
  /** Assistant usage reported before the mutation decision; `costUsd` undefined when unreported. */
  readonly usage: TokenUsage;
  readonly usageSource: UsageSource;
  /** `provider-billed`, `catalog-estimate` (estimated, not billed) or `unreported`, as whole-run usage. */
  readonly costSource: CostSource;
}

/** Summary lines appended by the auto-test hook, detected in tool results or event text. */
export interface AutoTestSummarySignals {
  readonly total: number;
  readonly transitive: number;
  readonly testChanged: number;
  readonly passed: number;
  readonly failed: number;
  readonly recycledTests: number;
  readonly refs: readonly string[];
}

/**
 * Auto-test hook counters read from the cell's SQLite store (read-only) and its event stream.
 * `dbPresent` distinguishes a cell whose agent directory carried the store from summary-only text.
 */
export interface AutoTestMetrics {
  readonly dbPresent: boolean;
  readonly runsTotal: number;
  readonly runsBySource: Readonly<Record<"hook" | "bash" | "unknown", number>>;
  readonly hookRuns: number;
  readonly completeRuns: number;
  readonly filteredRuns: number;
  readonly hookCompleteRuns: number;
  readonly hookFilteredRuns: number;
  readonly recycledTests: number;
  readonly recycledRuns: number;
  readonly widenRuns: number;
  readonly widenReasons: Readonly<Record<string, number>>;
  readonly timeoutRuns: number;
  readonly timeoutReasons: Readonly<Record<string, number>>;
  readonly failureReasons: Readonly<Record<string, number>>;
  readonly selectedTests: number;
  readonly executedTests: number;
  readonly hookSelectedTests: number;
  readonly hookExecutedTests: number;
  readonly hookDurationSumMs: number;
  readonly hookDurationMaxMs: number;
  readonly hookDurationSamples: number;
  readonly summaries: AutoTestSummarySignals;
}

/**
 * Search-adoption counters read from the RPC stream: what the model actually called, and — for
 * `search` — the explicit mode/command arguments it passed plus the mode/intents the tool
 * resolved to in its result (`details.mode`/`details.intents`, else the `[search: mode=...]`
 * header). A search result carrying neither is counted as unreported, never guessed.
 * `discoveryCalls` counts search/explore/grep/find/ls (and bench `bash_exploring`) starts plus
 * bash starts whose first command token is a discovery program (`cat`/`grep`/`rg`/`find`/`ls`/
 * `sed`/`awk`, counted separately in `bashDiscoveryCalls`); `searchShareOfDiscovery` is
 * `searchCalls / discoveryCalls`, undefined when there were no discovery calls.
 */
export interface SearchAdoptionMetrics {
  readonly searchCalls: number;
  readonly discoveryCalls: number;
  readonly bashDiscoveryCalls: number;
  readonly searchShareOfDiscovery: number | undefined;
  readonly searchByResolvedMode: Readonly<Record<string, number>>;
  readonly searchByArgMode: Readonly<Record<string, number>>;
  readonly searchByCommand: Readonly<Record<string, number>>;
  readonly searchMultiIntentCalls: number;
  readonly searchResolvedUnreported: number;
}

/**
 * Per-request prompt-size growth for one cell, in provider-reported prompt tokens
 * (`input + cacheRead + cacheWrite` of each assistant request; the same cache
 * semantics as `cacheHitRatio`). Absent — never zeros — when the provider reported
 * no usage for the cell (S7: "No representar valores desconocidos como cero").
 */
export interface ContextGrowth {
  /** Assistant requests whose usage was reported. */
  readonly requests: number;
  /** Prompt tokens of the first reported request. */
  readonly firstPromptTokens: number;
  /** Prompt tokens of the last reported request. */
  readonly lastPromptTokens: number;
  /** `lastPromptTokens - firstPromptTokens` (tokens). */
  readonly deltaTokens: number;
}

export interface CellMetrics {
  readonly turns: number;
  readonly directToolCalls: number;
  readonly nestedToolCalls: number;
  readonly backendCalls: number;
  readonly commandExecutions: number;
  readonly timeToFirstEditMs: number | undefined;
  /** Prompt accepted to the first `tool_execution_start`; undefined when no tool was called. */
  readonly timeToFirstToolMs: number | undefined;
  /**
   * Prompt accepted through the final settle, plus index preparation. Decomposition:
   * `wallTimeMs = activeWallTimeMs + indexPrepMs` — do NOT sum `wallTimeMs` and
   * `indexPrepMs` together, or the preparation is counted twice (S9).
   */
  readonly wallTimeMs: number;
  /** Prompt-to-settle window alone: `wallTimeMs - indexPrepMs`, never negative. */
  readonly activeWallTimeMs?: number;
  /**
   * Time the runner spent building the arm's CodeGraph index before the prompt was accepted.
   * Always present; zero for every arm that needs no index (A, C and D). Already included
   * in `wallTimeMs`; see the decomposition on that field.
   */
  readonly indexPrepMs: number;
  /** Prompt-token growth across reported assistant requests; absent when none reported usage. */
  readonly contextGrowth?: ContextGrowth;
  /** Delivered tool results whose text hash repeats an already-delivered result. */
  readonly repeatedResultCount?: number;
  readonly toolCallsByName: Readonly<Record<string, number>>;
  /** Every direct tool call in the order it started, so a flow can be read and not guessed. */
  readonly toolSequence: readonly string[];
  /**
   * Distinct repository-relative paths the cell named in a tool call, sorted. Exploration quality is
   * the difference between reading two files and reading twenty, which no per-tool count shows.
   */
  readonly filesRead: readonly string[];
  /** What the calls asked for, so the replacements' own options are measurable. */
  readonly argumentCounts: ArgumentCounts;
  readonly usage: TokenUsage;
  readonly usageSource: UsageSource;
  readonly costSource: CostSource;
  /** `cacheRead / (input + cacheRead + cacheWrite)` as reported; undefined with no prompt tokens. */
  readonly cacheHitRatio: number | undefined;
  /**
   * Strict GXP §8 metric: sum of `tokensIO` (input + output, cache excluded) over the cell's
   * complete per-request usages, computed before any zero-defaulting. `null` when no request
   * reported both fields as safe non-negative integers — unknown, never 0. A partial sum is
   * kept when some requests are incomplete (see `tokensIoComplete`). Absent on records that
   * predate this instrumentation; the report fallback then derives it from `usage`.
   */
  readonly tokensIO?: number | null;
  /** True only when at least one request was complete and none was incomplete. */
  readonly tokensIoComplete?: boolean;
  /** Requests whose usage reported both input and output as safe non-negative integers. */
  readonly tokensIoCompleteRequests?: number;
  /** Requests actually emitted whose usage was missing or invalid in input/output. */
  readonly tokensIoIncompleteRequests?: number;
  // Optional instrumentation added for the T12/autotest-tdd suite; older records keep their shape.
  readonly testCommandsTotal?: number;
  readonly testCommandsFull?: number;
  readonly testCommandsFiltered?: number;
  readonly testCommandsUnknown?: number;
  readonly testCommandTurns?: number;
  readonly testCommandWallMs?: number;
  readonly testCommandsAfterEdit?: number;
  readonly testCommandsSameTurnAfterEdit?: number;
  readonly repeatedTestCommands?: number;
  readonly repeatedTestCommandGroups?: number;
  readonly autoTest?: AutoTestMetrics;
  /** Pre-first-successful-mutation snapshot; absent when no edit/write/rewrite ever succeeded. */
  readonly preMutation?: PreMutationMetrics;
  /** Search-adoption counters; absent on records written before this instrumentation. */
  readonly searchAdoption?: SearchAdoptionMetrics;
  /** Shell segmentation counters; absent when the cell ran no bash call or predates them. */
  readonly shellCommands?: ShellCommandMetrics;
}

/** One finalized tool result: model-visible text bytes and a 16-hex SHA-256 prefix. */
export interface ToolResultSummary {
  readonly tool: string;
  readonly bytes: number;
  readonly hash: string;
  /** True when the result came from a call inside another tool (CodeMode nested call). */
  readonly nested: boolean;
  /** UTF-8 bytes of `structuredContent` when the result carried one; absent otherwise. */
  readonly structuredBytes?: number;
}

/** Default seed for the paired report's deterministic task-clustered bootstrap resampling. */
export const DEFAULT_RUN_SEED = 20_261_212;

/** The native names this package implements as same-name replacements (ADR-0012). */
export const REPLACED_TOOL_NAMES = ["read", "grep", "edit", "bash"] as const;

export type ReplacedToolName = (typeof REPLACED_TOOL_NAMES)[number];

/**
 * Which implementation answered a native name in one cell.
 *
 * `replacement` — this package's implementation answered; `native` — the host's own tool did, so an
 * arm that claimed the replacement measured the baseline; `unknown` — nothing in the cell decided
 * it, which is never read as a success.
 */
export type ToolOwner = "replacement" | "native" | "unknown";

/** One state per name this package can replace; always present, never a partial record. */
export type ToolOwnership = Readonly<Record<ReplacedToolName, ToolOwner>>;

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
  /** Set for tasks whose answer is a file set: how near the answer came, independent of pass/fail. */
  readonly score?: SetScore;
  /**
   * Partial score in [0, 1]. Its quantity is named by `partialScoreSource` and the two must be
   * read together: `gold-file-set` (recall of a set answer), `editable-files` (fraction of the
   * task's editable files byte-correct), `tap-summary` (fraction of probe tests passed), or
   * `subtests` (fraction of reported subtests passed). Absent when no partial score exists.
   */
  readonly partialScore?: number;
  /** Which quantity `partialScore` is; see the union documented on `partialScore`. */
  readonly partialScoreSource?: "gold-file-set" | "editable-files" | "tap-summary" | "subtests";
}

/** One observed first-batch tool call: name, raw arguments, and argument validity for the arm. */
export interface FirstBatchCall {
  readonly toolName: string;
  readonly args: unknown;
  /** True when args are a plain object and the tool is in the arm's declared set. */
  readonly valid: boolean;
}

/**
 * The recorded first natural choice of a choice-v1 cell (S66 C1): the first batch of tool
 * calls (empty for a direct answer), never counted as a task success.
 */
export interface FirstBatchRecord {
  readonly reason: "first-batch-stop";
  readonly directAnswer: boolean;
  readonly calls: readonly FirstBatchCall[];
  /** Tool names the host declared to the model in this cell, when observed. */
  readonly declaredTools?: readonly string[];
  /** Prompt tokens of the first request (input + cache read + cache write), when reported. */
  readonly promptTokens?: number;
  /** Provider-reported cost of the measured first request(s), when reported. */
  readonly costUsd?: number;
  /** Visible prefix bytes of the first request as built by the trajectory builder (0 when unobservable). */
  readonly prefixBytes?: number;
  /** Model generation time of the first request in ms, when derivable; null when unknown. */
  readonly modelMs?: number | null;
}

// "first-batch-stop" is recorded at runtime for choice-v1 cells (see FirstBatchRecord);
// it is deliberately not a CellOutcome member here: report.ts's exhaustive outcome counts
// (outside this change's surfaces) keep counting only full-trajectory outcomes, and
// countOutcomes already ignores outcomes outside its list.
export type CellOutcome =
  | "verified-pass"
  | "verified-fail"
  | "turn-limit"
  | "wall-clock-limit"
  | "inactivity-timeout"
  | "aborted"
  | "error";

/**
 * What a cell's `answer.json` said it relied on: the documentation files and configuration key
 * paths it named. Required-document and required-setting recall (§10.2) is scored from this field
 * and the gold, never from the answer's prose.
 */
export interface AnswerEvidence {
  readonly documents: readonly string[];
  readonly settings: readonly string[];
}

export interface CellResult {
  readonly runId: string;
  readonly taskId: string;
  readonly taskClass: TaskClass;
  /** Size tier of the task, when it declares one: the rollup groups by it. */
  readonly tier?: TaskTier;
  /** The front the task scores, when it declares one. */
  readonly front?: TaskFront;
  /** Mirrors the task's `floor` flag so a report can split the decision denominator. */
  readonly floor?: boolean;
  readonly armId: ArmId;
  /** 0-based repetition index of the plan cell this result was produced from. */
  readonly repetition: number;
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
  /** Mirrors `verifier.partialScore` on the cell so a report rolls it up without reaching inside. */
  readonly partialScore?: number;
  /**
   * Which implementation answered each name this package can replace, observed in this cell. An arm
   * that claims a replacement and cannot show it answered is not a measurement of that arm.
   */
  readonly ownership: ToolOwnership;
  /** One entry per finalized tool result, in arrival order; totals per tool are their sums. */
  readonly resultTools: readonly ToolResultSummary[];
  /** True once a previous cell in the same run has run (the provider cache is shared). */
  readonly warmCache: boolean;
  readonly errors: readonly string[];
  /** Which package tree answered: `baseline` (S0 alternate checkout) or `head` (runner tree). */
  readonly packageSource?: "baseline" | "head";
  /** Effective package root the cell's package extension resolved from. */
  readonly packageRoot?: string;
  /** SHA-256 of the isolated agent config layer written for this cell's arm. */
  readonly configHash?: string;
  /** Present when the cell's answer named documents or settings; absent means nothing was named. */
  readonly evidence?: AnswerEvidence;
  /** Host-reported quota for this cell (S19); absent on records predating quota capture. */
  readonly quota?: QuotaReport;
  /** Resolved model/thinking/config provenance (S17/S18); absent on older records. */
  readonly provenance?: CellProvenance;
  /** Stable per-conversation session id (S20); absent when the cell ran ephemeral. */
  readonly sessionId?: string;
  /** First-batch decision record (choice-v1 only); absent on full-trajectory cells. */
  readonly firstBatch?: FirstBatchRecord;
}

export type PilotStop = "completed" | "budget" | "attempts";

/** One planned arm's auditable identity in a run: effective package, config and deviation. */
export interface ArmManifestEntry {
  readonly armId: ArmId;
  readonly label: string;
  readonly packageSource: "baseline" | "head";
  readonly packageRoot: string;
  /** Effective package commit (validated for a git baseline root); `unknown` when unverifiable. */
  readonly packageCommit: string;
  /** Pinned commit a baseline arm requires; absent for HEAD arms. */
  readonly expectedCommit?: string;
  readonly configLayer: unknown;
  readonly configHash: string;
  /** How this arm deviates from shipped defaults, in one auditable line. */
  readonly deviation: string;
  /** Effective workspace-trust grant for the arm's cells under this run's flags. */
  readonly trustedWorkspace: boolean;
}

export interface PilotAggregate {
  readonly generatedAt: string;
  readonly hostVersion: string;
  readonly model: string;
  readonly provider: string;
  readonly thinking: string;
  /** `git rev-parse HEAD` of this package, or `"unknown"` outside a git tree. */
  readonly packageCommit: string;
  /** Seed recorded for the repetition/report resampling schedule. */
  readonly repetitionSeed: number;
  /** The fixed arm-order schedule: `(taskIndex + repetition) % arms.length`. */
  readonly counterbalanceRule: string;
  /** Where usage and cost numbers came from; no local price table is invented. */
  readonly priceTable: string;
  readonly caps: {
    readonly maxAttempts: number;
    readonly budgetUsd: number | undefined;
    readonly budgetTokens: number | undefined;
  };
  readonly stopped: PilotStop;
  readonly cells: readonly CellResult[];
  /** Per tier and per front totals, derived from `cells` so the two can never disagree. */
  readonly rollup?: readonly RollupEntry[];
  /**
   * The same totals per repetition index, derived from `cells`. A one-repetition run records one
   * `0` here, so the record always says how many repetitions it holds.
   */
  readonly repetitionRollup?: readonly RepetitionRollup[];
  /** Per-arm package/config/trust identity for every planned arm; absent on older records. */
  readonly armManifest?: readonly ArmManifestEntry[];
}
