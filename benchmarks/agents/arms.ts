import { createHash } from "node:crypto";

import type { ConfigLayer } from "../../contracts/config.ts";
import { QUIET_TOOLS_DISABLED, QUIET_TOOLS_ENV } from "../../lib/pi/compat/replacement-gate.ts";
import { GREP_V1_ENV } from "./extensions/grep-v1.ts";
import { WORKFLOW_ENV } from "./extensions/workflow-playbook.ts";
import { GR_ISOLATED_LAYER } from "./variants/grep-v1.ts";
import { DISCOVERY_V1_CARRIER_TOOL, DISCOVERY_V1_ENV } from "./extensions/discovery-v1.ts";
import { TOOL_OWNER_RECORDER } from "./ownership.ts";
import type { ArmDefinition, ArmFeatures, ArmId, ContextGateKey } from "./types.ts";

export { WORKFLOW_ENV };

/**
 * The four gate arms from IMPLEMENTATION_PLAN §12. The only differences between arms are the
 * extension flags (`features.explore`, `features.recall`, `features.outputShaping`), the tool list
 * and, for the replacement arm below, the integration layer; model, provider, reasoning, prompts
 * and limits stay identical.
 *
 * Three further lists live here and none of them is appended to {@link ARMS}, so the gate screen
 * keeps its four arms and every recorded number keeps its meaning: the prompt arm
 * ({@link PROMPT_ARMS}), the non-code K policies ({@link K_ARMS}) and the same-name replacement arm
 * ({@link REPLACEMENT_ARMS}).
 *
 * Arm B's conventional CodeGraph tools are **not** part of this package. For the benchmark they are
 * supplied by `benchmarks/agents/extensions/codegraph-tools.ts`, a thin pass-through to the
 * installed `codegraph` CLI (`query`, `callers`, `impact`) that registers the names below. The
 * runner refuses to start arm B until `PI_PILOT_CODEGRAPH_EXTENSION` points at an extension; the
 * repository installs and downloads nothing.
 */

export const CODEGRAPH_EXTENSION_ENV = "PI_PILOT_CODEGRAPH_EXTENSION";

/** Conventional structural tools an agent would use without `explore`. */
export const CONVENTIONAL_CODEGRAPH_TOOLS = [
  "codegraph_query",
  "codegraph_callers",
  "codegraph_impact",
] as const;

const NATIVE_TOOLS = ["read", "write", "edit", "bash", "find", "grep", "ls", "codemode"] as const;
/** Product package surface: native tools plus the package's search and default-on rewrite tool. */
const PRODUCT_SURFACE_TOOLS = [...NATIVE_TOOLS, "search", "rewrite"] as const;
const SEARCH_ONLY_SURFACE_TOOLS = [
  ...NATIVE_TOOLS.filter((name) => name !== "grep" && name !== "find"),
  "search",
  "rewrite",
] as const;
const ALL_CONTEXT_GATE_KEYS: readonly ContextGateKey[] = [
  "plannerBudgets",
  "projectContext",
  "staticAnalysis",
  "contextReuse",
  "fieldedLexical",
  "repositoryActivity",
  "testIntelligence",
  "verificationContext",
  "semanticIntelligence",
];
const PACKAGE_EXTENSION = "extensions/index.ts";
const UNIFIED_SEARCH_EXTENSION = "benchmarks/agents/extensions/unified-search.ts";
const ALIAS_FIND_EXTENSION = "benchmarks/agents/extensions/alias-find.ts";
const WORKFLOW_PLAYBOOK_EXTENSION = "benchmarks/agents/extensions/workflow-playbook.ts";
const DRIFT_NUDGE_EXTENSION = "benchmarks/agents/extensions/drift-nudge.ts";
const INTERCEPT_DISCOVERY_EXTENSION = "benchmarks/agents/extensions/intercept-discovery.ts";
const DEEPSEEK_CONTROLS_EXTENSION = "benchmarks/agents/extensions/deepseek-controls.ts";
const MODE_EXAMPLES_EXTENSION = "benchmarks/agents/extensions/mode-examples.ts";
const CONTEXT_GUARD_EXTENSION = "benchmarks/agents/extensions/context-guard.ts";
const UNIFIED_SEARCH_ROUTING_EXTENSION = "benchmarks/agents/extensions/unified-search-routing.ts";
const WORKFLOW_CONTRACT_EXTENSION = "benchmarks/agents/extensions/workflow-contract.ts";
const SEARCH_STRICT_RULE_EXTENSION = "benchmarks/agents/extensions/search-strict-rule.ts";
const TOOL_ROUTING_EXTENSION = "benchmarks/agents/extensions/tool-routing.ts";
const BASH_DISCOVERY_GUARD_EXTENSION = "benchmarks/agents/extensions/bash-discovery-guard.ts";
const BASH_EXPLORING_EXTENSION = "benchmarks/agents/extensions/bash-exploring.ts";
const SEARCH_INTENTS_EXTENSION = "benchmarks/agents/extensions/search-intents.ts";
const CODEMODE_GUIDANCE_EXTENSION = "benchmarks/agents/extensions/codemode-guidance.ts";
const DISCOVERY_V1_EXTENSION = "benchmarks/agents/extensions/discovery-v1.ts";
const L1S_SEARCH_EXTENSION = "benchmarks/agents/extensions/l1s-search.ts";
const LR_RENDERER_EXTENSION = "benchmarks/agents/extensions/lr-renderer.ts";
const GREP_V1_EXTENSION = "benchmarks/agents/extensions/grep-v1.ts";

const NATIVE: ArmDefinition = {
  id: "A",
  label: "native-pi",
  summary: "Native Pi: no extension, native tools only.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [],
  tools: NATIVE_TOOLS,
  backendTools: [],
};

/**
 * S20 baseline A-CM: vanilla Pi plus the CodeMode equivalent surface. It is arm A's exact
 * native surface (whose tool list already selects `codemode`) under its own id, so a report
 * never merges the A and A-CM cells.
 */
const VANILLA_CODEMODE: ArmDefinition = {
  id: "A-CM",
  label: "vanilla-pi-codemode",
  summary: "Vanilla Pi with the CodeMode equivalent surface (arm A alias): no extension, native tools only.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [],
  tools: NATIVE_TOOLS,
  backendTools: [],
};

const CONVENTIONAL: ArmDefinition = {
  id: "B",
  label: "conventional-codegraph",
  summary: "Arm A plus conventional CodeGraph tools supplied by an external extension.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [],
  tools: [...NATIVE_TOOLS, ...CONVENTIONAL_CODEGRAPH_TOOLS],
  backendTools: CONVENTIONAL_CODEGRAPH_TOOLS,
  externalProvider: {
    envVar: CODEGRAPH_EXTENSION_ENV,
    toolNames: CONVENTIONAL_CODEGRAPH_TOOLS,
    requirement:
      "An extension wrapping the installed codegraph CLI (query, callers, impact) and registering " +
      "codegraph_query, codegraph_callers and codegraph_impact. For the benchmark, point " +
      `${CODEGRAPH_EXTENSION_ENV} at benchmarks/agents/extensions/codegraph-tools.ts; the pilot ` +
      "installs nothing.",
  },
};

const EXPLORE: ArmDefinition = {
  id: "C",
  label: "explore",
  summary: "Arm A plus this package's unified explore tool; native read and grep stay untouched.",
  // Deliberate position experiment: `explore` is listed first, before the native tools, to measure
  // whether the first-listed position helps the rewritten declaration get chosen. Every other arm
  // keeps its recorded order.
  features: { explore: true, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: ["explore", ...NATIVE_TOOLS],
  backendTools: ["explore"],
};

const ADAPTERS: ArmDefinition = {
  id: "D",
  label: "explore-adapters-recall",
  summary: "Arm C plus the Git/test bash adapters, output shaping and recall.",
  features: { explore: true, recall: true, outputShaping: true },
  extensions: [PACKAGE_EXTENSION],
  tools: [...NATIVE_TOOLS, "explore", "recall"],
  backendTools: ["explore", "recall"],
};

export const ARMS: readonly ArmDefinition[] = [NATIVE, CONVENTIONAL, EXPLORE, ADAPTERS];

/* -------------------------------------------------------------------------- */
/* B03a: the four K policies (BENCHMARKS §10.2)                               */
/* -------------------------------------------------------------------------- */

/**
 * The non-code pilot's arms. They are **not** appended to {@link ARMS}: doing that would silently
 * turn the 16-task screen into 128 cells and change the meaning of every recorded B03 number, so
 * they are a second, separate list that only the `non-code` suite plans.
 *
 * Every K arm is `explore` plus native Pi; what separates them is the `explore.content` policy they
 * ask for. Each arm states its selector in its own `contentPolicy` data, because a policy
 * that lives only in prose cannot be checked against the host.
 *
 * The configuration layer decides whether the selector is published at all
 * (`features.knowledgeRetrieval`) and what an omitted selector resolves to (`explore.defaultContent`,
 * shipped as `code`). Each arm applies its policy through exactly one of those, and never by wrapping
 * `explore` in an extension that rewrites its arguments — that would measure a wrapper.
 *
 * One honest limit survives: `content` is a **tool-call argument** the model chooses on every call,
 * so an arm can set the default but cannot force a call that passes its own selector. Every arm is
 * therefore measured as "the policy a user would get by configuring it", not as "every call obeys".
 */

const K_EXPLORE_TOOLS = [...NATIVE_TOOLS, "explore"] as const;

const K0: ArmDefinition = {
  id: "K0",
  label: "explore-code-only",
  summary: "Current explore baseline: knowledge retrieval off, so every call is code evidence only.",
  features: { explore: true, recall: false, outputShaping: false, knowledgeRetrieval: false },
  extensions: [PACKAGE_EXTENSION],
  tools: K_EXPLORE_TOOLS,
  backendTools: ["explore"],
  contentPolicy: { selector: "code", appliedBy: "feature-flag" },
};

const K1: ArmDefinition = {
  id: "K1",
  label: "explore-explicit-selection",
  summary:
    "Explore with the content selector published: the shipped default is code and the model may " +
    "override it explicitly on any call.",
  features: { explore: true, recall: false, outputShaping: false, knowledgeRetrieval: true },
  extensions: [PACKAGE_EXTENSION],
  tools: K_EXPLORE_TOOLS,
  backendTools: ["explore"],
  contentPolicy: { selector: "code", appliedBy: "tool-default" },
};

const K2: ArmDefinition = {
  id: "K2",
  label: "explore-adaptive-auto",
  summary:
    "Explore with `explore.defaultContent: auto`, so an omitted selector routes adaptively instead " +
    "of leading with code.",
  features: { explore: true, recall: false, outputShaping: false, knowledgeRetrieval: true },
  extensions: [PACKAGE_EXTENSION],
  tools: K_EXPLORE_TOOLS,
  backendTools: ["explore"],
  contentPolicy: { selector: "auto", appliedBy: "config-key" },
};

const K3: ArmDefinition = {
  id: "K3",
  label: "explore-all-kinds",
  summary:
    "Explore with `explore.defaultContent: all`, so an omitted selector searches every eligible " +
    "kind within the same budget.",
  features: { explore: true, recall: false, outputShaping: false, knowledgeRetrieval: true },
  extensions: [PACKAGE_EXTENSION],
  tools: K_EXPLORE_TOOLS,
  backendTools: ["explore"],
  contentPolicy: { selector: "all", appliedBy: "config-key" },
};

/** The non-code suite's arms, in policy order. Never merged into {@link ARMS}. */
/**
 * The one arm that measures the shipped prompt layer: `prompts.enabled` ships off, so the package's own
 * tool guidance never reaches the model. Kept out of `ARMS` because the gate plan is pinned to four.
 */
const EXPLORE_PROMPTS: ArmDefinition = {
  id: "P",
  label: "explore-with-guidance",
  summary: "Arm C with the shipped prompt layer on, so its tool-selection guidance reaches the model.",
  features: { explore: true, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: [...NATIVE_TOOLS, "explore"],
  backendTools: ["explore"],
  promptsEnabled: true,
};

export const PROMPT_ARMS: readonly ArmDefinition[] = [EXPLORE_PROMPTS];

/**
 * The arm that runs this package's **same-name surface**: the tool names are the host's own and the
 * package answers them, so a cell can compare replacing against adding.
 *
 * It is named `R` and labelled separately because its tool list is identical to arm A's: a report
 * that grouped arms by their `--tools` value would merge the baseline with the treatment. The
 * features stay off, so the only difference from arm A is `integration.mode: "replacement"` with the
 * three names the package implements as replacements, written into the same configuration layer as
 * every other arm flag.
 *
 * It is deliberately outside {@link ARMS}: the gate screen is pinned to four arms, and appending a
 * fifth would change every recorded B03 number. The `repos` suite plans it, and `--arms R` selects it.
 */
const REPLACEMENT: ArmDefinition = {
  id: "R",
  label: "replacement-surface",
  summary:
    "Arm A's native tool names, answered by this package's same-name grep, read, edit and bash instead " +
    "of the host's own, so replacing is measured against adding. bash is included because the host's " +
    "own prompt snippet tells the model to use it for ls, grep and find; leaving it native keeps that " +
    "instruction in the prompt and measures the replacements against a habit they were built to lift.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: NATIVE_TOOLS,
  backendTools: [],
  integration: { mode: "replacement", replaceTools: ["grep", "read", "edit", "bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

export const REPLACEMENT_ARMS: readonly ArmDefinition[] = [REPLACEMENT];

/** The product defaults against the same native tools and the same task prompts as arm A. */
export const PRODUCT_SEARCH: ArmDefinition = {
  id: "S",
  label: "product-search",
  summary: "Package defaults: unified search and Bash with per-call workdir; no prompt playbook.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

/**
 * Arm SNORW: arm S with `rewrite` registration suppressed (`features.rewrite: false`) and
 * `rewrite` removed from the selected tool set, so its schema/description never reaches the
 * model. Everything else is arm S exactly (production `search` on, bash replacement).
 */
export const PRODUCT_SEARCH_NO_REWRITE: ArmDefinition = {
  id: "SNORW",
  label: "product-search-no-rewrite",
  summary:
    "Arm S with features.rewrite=false and rewrite not selected: the rewrite declaration is removed " +
    "from the prompt prefix; production search stays on.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS.filter((name) => name !== "rewrite")],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

/**
 * Arm SMIN: arm S with both `search` and `rewrite` registration suppressed
 * (`features.search: false`, `features.rewrite: false`) and both names removed from the
 * selected tool set. Unlike SI (whose `search` is re-registered by a bench extension), SMIN
 * declares neither tool, so it is the true both-off surface variant.
 */
export const PRODUCT_SEARCH_MINIMAL: ArmDefinition = {
  id: "SMIN",
  label: "product-search-minimal",
  summary:
    "Arm S with features.search=false and features.rewrite=false, neither tool selected and no " +
    "bench search extension: the minimal declared surface.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS.filter((name) => name !== "search" && name !== "rewrite")],
  backendTools: [],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

/**
 * The surface-variant arms, kept in their own list and out of `ARMS` and every recorded list so
 * default suite plans and cell counts keep their meaning. Selectable through `selectableArms`
 * on `workflow`, `tooling`, `arch`, `hard` and `repos`.
 */
export const SURFACE_VARIANT_ARMS: readonly ArmDefinition[] = [
  PRODUCT_SEARCH_NO_REWRITE,
  PRODUCT_SEARCH_MINIMAL,
];

/**
 * Replacement-ablation arms: vanilla Pi (arm A's exact native tool selection, no `search`,
 * no `rewrite`, no grep/find/ls hiding) plus exactly one same-name replacement. SMIN keeps
 * the shipped replacement trio `[read, edit, bash]`; these arms split that trio so each
 * replacement's prompt prefix (its own `promptSnippet`/`promptGuidelines`, which travel with
 * its registration in `lib/pi/index.ts`) is charged to its own arm. They live in their own
 * list, are appended to no default plan, and are selectable on `workflow`/`tooling`/`arch`/`hard`/`repos`.
 * The layer pins `features.search`/`features.rewrite` off (both ship on) and the single
 * replacement; see the early return in {@link featureLayerForArm}.
 */
function replacementAblationArm(
  id: "SRD" | "SED" | "SBS",
  label: string,
  summary: string,
  replaced: "read" | "edit" | "bash",
): ArmDefinition {
  return {
    id,
    label,
    summary,
    features: { explore: false, recall: false, outputShaping: false },
    extensions: [PACKAGE_EXTENSION],
    tools: NATIVE_TOOLS,
    backendTools: [],
    integration: { mode: "replacement", replaceTools: [replaced] },
    cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
  };
}

export const REPLACEMENT_ABLATION_READ: ArmDefinition = replacementAblationArm(
  "SRD",
  "single-read-replacement",
  "Vanilla Pi plus this package's read replacement only (replaceTools [read]); no search, no rewrite, no grep replacement, no find/ls hiding.",
  "read",
);

export const REPLACEMENT_ABLATION_EDIT: ArmDefinition = replacementAblationArm(
  "SED",
  "single-edit-replacement",
  "Vanilla Pi plus this package's edit replacement only (replaceTools [edit]); no search, no rewrite, no grep replacement, no find/ls hiding.",
  "edit",
);

export const REPLACEMENT_ABLATION_BASH: ArmDefinition = replacementAblationArm(
  "SBS",
  "single-bash-replacement",
  "Vanilla Pi plus this package's bash replacement only (replaceTools [bash]); no search, no rewrite, no grep replacement, no find/ls hiding.",
  "bash",
);

/** The single-replacement ablation arms, selectable on `workflow`/`tooling`/`arch`/`hard`/`repos`; never a default plan. */
export const REPLACEMENT_ABLATION_ARMS: readonly ArmDefinition[] = [
  REPLACEMENT_ABLATION_READ,
  REPLACEMENT_ABLATION_EDIT,
  REPLACEMENT_ABLATION_BASH,
];

/** Same as S, with native grep/find hidden from the selected tool set: one discovery entry point. */
export const PRODUCT_SEARCH_ONLY: ArmDefinition = {
  id: "Q",
  label: "product-search-only",
  summary: "Package defaults with `search` as the only file-discovery tool: native grep/find not selected.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: [...SEARCH_ONLY_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

/**
 * Arm AT: arm R's exact product surface (same-name replacement for grep/read/edit/bash, native
 * write/codemode, quiet-tools switch) with `features.autoTest` on. It exists to measure the
 * agent-level effect of the auto-test hook against bare Pi and against the same surface with the
 * feature off: turns, tokens, cost and verified pass with on/off paired through the same runner.
 *
 * The arm runs in a trusted workspace because the product executes tests only there; the runner
 * grants that through the host's documented `--approve` flag (`trustedWorkspace`). It is kept in its
 * own selectable list and out of every recorded arm list, so existing suites and their counts keep
 * their meaning.
 */
const REPLACEMENT_AUTOTEST: ArmDefinition = {
  id: "AT",
  label: "replacement-autotest",
  summary:
    "Arm R's same-name replacement surface with features.autoTest on, so edit/write turns run the " +
    "affected tests in the same turn inside a trusted bench workspace.",
  features: { explore: false, recall: false, outputShaping: false, autoTest: true },
  extensions: [PACKAGE_EXTENSION],
  tools: NATIVE_TOOLS,
  backendTools: [],
  integration: { mode: "replacement", replaceTools: ["grep", "read", "edit", "bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
  trustedWorkspace: true,
};

/** The auto-test arm, selectable by `--arms AT`; never merged into a recorded arm list. */
export const AUTOTEST_ARMS: readonly ArmDefinition[] = [REPLACEMENT_AUTOTEST];

/**
 * T12 policy arms: each keeps arm AT's exact surface and trust grant and adds one `autotest`
 * configuration fragment. They are selectable through `SEARCH_WORKFLOW_ARMS` and the new
 * `autotest-tdd` suite while the recorded arm lists stay untouched.
 */
const REPLACEMENT_AUTOTEST_GUIDANCE: ArmDefinition = {
  id: "ATG",
  label: "replacement-autotest-guidance",
  summary:
    "Arm AT plus autotest.noRerunGuidance, so the system prompt tells the model not to re-run " +
    "tests the hook already reported unless the summary is FAILED or scope changed.",
  features: { explore: false, recall: false, outputShaping: false, autoTest: true },
  extensions: [PACKAGE_EXTENSION],
  tools: NATIVE_TOOLS,
  backendTools: [],
  integration: { mode: "replacement", replaceTools: ["grep", "read", "edit", "bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
  trustedWorkspace: true,
  autotest: { noRerunGuidance: true },
};

const REPLACEMENT_AUTOTEST_DIRECT: ArmDefinition = {
  id: "ATD",
  label: "replacement-autotest-direct",
  summary:
    "Arm AT with autotest.scope=direct, so the hook runs direct tests only instead of the full " +
    "transitive closure.",
  features: { explore: false, recall: false, outputShaping: false, autoTest: true },
  extensions: [PACKAGE_EXTENSION],
  tools: NATIVE_TOOLS,
  backendTools: [],
  integration: { mode: "replacement", replaceTools: ["grep", "read", "edit", "bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
  trustedWorkspace: true,
  autotest: { scope: "direct" },
};

const REPLACEMENT_AUTOTEST_CODE_TRIGGER: ArmDefinition = {
  id: "ATC",
  label: "replacement-autotest-code-trigger",
  summary:
    "Arm AT with autotest.trigger=code-and-tests-only, so edits to docs/config paths do not run " +
    "the auto-test hook.",
  features: { explore: false, recall: false, outputShaping: false, autoTest: true },
  extensions: [PACKAGE_EXTENSION],
  tools: NATIVE_TOOLS,
  backendTools: [],
  integration: { mode: "replacement", replaceTools: ["grep", "read", "edit", "bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
  trustedWorkspace: true,
  autotest: { trigger: "code-and-tests-only" },
};

/** The T12 policy arms, kept separate from `AUTOTEST_ARMS` so arm AT's recorded record stays exact. */
export const AUTOTEST_POLICY_ARMS: readonly ArmDefinition[] = [
  REPLACEMENT_AUTOTEST_GUIDANCE,
  REPLACEMENT_AUTOTEST_DIRECT,
  REPLACEMENT_AUTOTEST_CODE_TRIGGER,
];

/* -------------------------------------------------------------------------- */
/* New mechanisms: unified search, find alias and workflow playbook           */
/* -------------------------------------------------------------------------- */

/**
 * Arm U: one unified `search` tool (S1). It replaces `grep`, `find`, `ls` and `explore` in its own
 * arm with a single declared tool whose `mode` selects text, path, symbol, callers, impact, flow,
 * related or auto; the bench extension reuses this package's retrieval pipeline.
 */
const UNIFIED_SEARCH: ArmDefinition = {
  id: "U",
  label: "unified-search",
  summary:
    "One unified `search` tool replaces grep/find/ls/explore; structural modes route through the " +
    "package's CodeGraph retrieval with textual/path fallback.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, UNIFIED_SEARCH_EXTENSION],
  tools: ["read", "write", "edit", "bash", "codemode", "search"],
  backendTools: ["search"],
};

/**
 * Arm F: the same-name replacement surface (S3) with `find` backed by the structural/explore
 * pipeline. Every other name stays as in arm R.
 */
const FIND_ALIAS: ArmDefinition = {
  id: "F",
  label: "replacement-find-alias",
  summary:
    "Arm R's same-name replacement surface with `find` backed by the structural/explore pipeline " +
    "and path matching as fallback.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, ALIAS_FIND_EXTENSION],
  tools: NATIVE_TOOLS,
  backendTools: ["find"],
  integration: { mode: "replacement", replaceTools: ["grep", "read", "edit", "bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

/** Arm W: arm C plus the explore workflow playbook in the system prompt (S2). */
const EXPLORE_PLAYBOOK: ArmDefinition = {
  id: "W",
  label: "explore-workflow-playbook",
  summary: "Arm C plus one workflow playbook section in the system prompt, selected by env.",
  features: { explore: true, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, WORKFLOW_PLAYBOOK_EXTENSION],
  tools: ["explore", ...NATIVE_TOOLS],
  backendTools: ["explore"],
  cellEnv: { [WORKFLOW_ENV]: "explore" },
};

/** Arm UW: arm U plus the workflow playbook tuned for the unified `search` tool (S1+S2). */
const UNIFIED_SEARCH_PLAYBOOK: ArmDefinition = {
  id: "UW",
  label: "unified-search-workflow-playbook",
  summary:
    "Arm U plus one workflow playbook section in the system prompt, tuned for unified `search`.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, UNIFIED_SEARCH_EXTENSION, WORKFLOW_PLAYBOOK_EXTENSION],
  tools: ["read", "write", "edit", "bash", "codemode", "search"],
  backendTools: ["search"],
  cellEnv: { [WORKFLOW_ENV]: "unified" },
};

/**
 * Arm N: arm U plus the drift nudge extension, with no prompt file. The reminder is a conversation
 * message injected only after repeated discovery calls without a `search` call.
 */
const UNIFIED_SEARCH_DRIFT_NUDGE: ArmDefinition = {
  id: "N",
  label: "unified-search-drift-nudge",
  summary:
    "Arm U plus a conversation-only drift nudge after repeated discovery calls without `search`; " +
    "no prompt file and no system-prompt change.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, UNIFIED_SEARCH_EXTENSION, DRIFT_NUDGE_EXTENSION],
  tools: ["read", "write", "edit", "bash", "codemode", "search"],
  backendTools: ["search"],
};

/**
 * Arm I: bare native Pi plus one transparent discovery-interception extension. No new tool, no
 * prompt section and no replacement payload; only simple discovery calls get an appended bounded
 * structural-context block.
 */
const NATIVE_INTERCEPTION: ArmDefinition = {
  id: "I",
  label: "native-interception",
  summary:
    "Bare native Pi plus one extension that appends bounded structural context to simple discovery " +
    "tool results; no new tool, no prompt file and no replacement registration.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [INTERCEPT_DISCOVERY_EXTENSION],
  tools: NATIVE_TOOLS,
  backendTools: [],
  requiresCodegraphIndex: true,
  cellEnv: {
    PI_BENCH_INTERCEPT_SYMBOLS: "1",
    PI_BENCH_INTERCEPT_TIMEOUT_MS: "8000",
  },
};

/**
 * Arm DS: arm U plus `before_agent_start` mutations to `systemPromptOptions`: `search` listed
 * first and tool-local bash/search snippet and guideline metadata. No prompt file and no custom
 * section.
 */
const DEEPSEEK_CONTROLS: ArmDefinition = {
  id: "DS",
  label: "deepseek-controls",
  summary:
    "Arm U plus search listed first and tool-local bash redirect and search guidance via " +
    "systemPromptOptions; no prompt file and no custom system-prompt section.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, UNIFIED_SEARCH_EXTENSION, DEEPSEEK_CONTROLS_EXTENSION],
  tools: ["read", "write", "edit", "bash", "codemode", "search"],
  backendTools: ["search"],
};

/**
 * Arm EX: arm U plus one conditional worked-example section emitted in `before_agent_start` only
 * while `search` is active. No new tool, schema change, prompt file or mid-session message.
 */
const SEARCH_MODE_EXAMPLES: ArmDefinition = {
  id: "EX",
  label: "mode-examples",
  summary:
    "Arm U plus one conditional worked-example section for search modes in the system prompt, " +
    "emitted only while search is active with fixed bytes per session.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, UNIFIED_SEARCH_EXTENSION, MODE_EXAMPLES_EXTENSION],
  tools: ["read", "write", "edit", "bash", "codemode", "search"],
  backendTools: ["search"],
};

/**
 * Arm G: arm U's exact tools, features and extensions plus one session-level cross-tool context
 * guard extension. A same-name `read` wrapper returns fresh host content unless the unchanged
 * requested range is fully covered by earlier read/search/cat/sed deliveries; no prompt change.
 */
const UNIFIED_SEARCH_CONTEXT_GUARD: ArmDefinition = {
  id: "G",
  label: "context-guard",
  summary:
    "Arm U plus a session-level cross-tool context guard: repeated unchanged fully covered reads " +
    "return a compact stub, while partial, uncovered, truncated or mutated ranges stay fresh.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, UNIFIED_SEARCH_EXTENSION, CONTEXT_GUARD_EXTENSION],
  tools: ["read", "write", "edit", "bash", "codemode", "search"],
  backendTools: ["search"],
};

/**
 * Arm AR: arm U's unified `search` surface with the `mode` field dropped; routing is decided from
 * the argument shape and query intent, and only this tool raises the primary snippet line cap
 * locally to 80 lines while the shared 40-line default stays untouched.
 */
const UNIFIED_SEARCH_ROUTING: ArmDefinition = {
  id: "AR",
  label: "unified-search-routing",
  summary:
    "Arm U's tools without a mode selector: search routes by argument shape and intent, returns " +
    "edit-ready current-byte snippets with an AR-local 80-line primary snippet cap, and falls back " +
    "to text/path when structural retrieval is unavailable.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, UNIFIED_SEARCH_ROUTING_EXTENSION],
  tools: ["read", "write", "edit", "bash", "codemode", "search"],
  backendTools: ["search"],
};

/**
 * Arm V: arm U's exact tools, features and extensions plus tool-local workflow-contract guidance
 * written through `systemPromptOptions.toolGuidelines` only.
 */
const UNIFIED_SEARCH_WORKFLOW_CONTRACT: ArmDefinition = {
  id: "V",
  label: "workflow-contract",
  summary:
    "Arm U plus tool-local guidelines for minimal exact edits with focused verification, focused " +
    "tests while iterating and the full suite once at the end, and no re-read of covered content.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, UNIFIED_SEARCH_EXTENSION, WORKFLOW_CONTRACT_EXTENSION],
  tools: ["read", "write", "edit", "bash", "codemode", "search"],
  backendTools: ["search"],
};

/**
 * The new mechanism arms, kept out of every recorded list so the existing suites and their cell
 * counts keep their meaning. `arch`, `repos` and `hard` allow them through `--arms`.
 */
export const SEARCH_WORKFLOW_ARMS: readonly ArmDefinition[] = [
  UNIFIED_SEARCH,
  FIND_ALIAS,
  EXPLORE_PLAYBOOK,
  UNIFIED_SEARCH_PLAYBOOK,
  UNIFIED_SEARCH_DRIFT_NUDGE,
  NATIVE_INTERCEPTION,
  DEEPSEEK_CONTROLS,
  SEARCH_MODE_EXAMPLES,
  UNIFIED_SEARCH_CONTEXT_GUARD,
  UNIFIED_SEARCH_ROUTING,
  UNIFIED_SEARCH_WORKFLOW_CONTRACT,
  ...AUTOTEST_POLICY_ARMS,
];

/* -------------------------------------------------------------------------- */
/* Search-adoption experiments: SB, SG, SX, SI, SC on the S base (bench only) */
/* -------------------------------------------------------------------------- */

/**
 * Arm SB: arm S (production defaults, `search` selected) plus one strict prohibition-style
 * prompt section with bash→search/read bridge examples, emitted by a bench extension only while
 * `search` is selected. No production change.
 */
const PRODUCT_SEARCH_STRICT_RULE: ArmDefinition = {
  id: "SB",
  label: "product-search-strict-rule",
  summary:
    "Arm S plus a benchmark-only strict prompt section: bash discovery commands are prohibited for " +
    "source exploration, with bash-to-search/read bridge examples; production untouched.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, SEARCH_STRICT_RULE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

/**
 * Arm SG: arm S plus a benchmark-only Pi `tool_call` guard that blocks the first discovery-class
 * bash command per session (builds/tests/git untouched, nested calls skipped), then allows all.
 */
const PRODUCT_SEARCH_GUARD: ArmDefinition = {
  id: "SG",
  label: "product-search-bash-guard",
  summary:
    "Arm S plus a benchmark-only tool_call guard blocking the first discovery-class bash command " +
    "per session with a search/outline redirect; builds, tests and git untouched.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, BASH_DISCOVERY_GUARD_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

/**
 * Arm SX: arm S with `search` swapped for the benchmark-only `bash_exploring` alias (question-
 * oriented `query` input over the parameterized bench unified-search factory). Confound: the alias
 * reuses the older benchmark search implementation, not production search; see the extension.
 */
const PRODUCT_BASH_EXPLORING: ArmDefinition = {
  id: "SX",
  label: "product-bash-exploring",
  summary:
    "Arm S with `search` replaced by the benchmark-only `bash_exploring` alias: an exploring-only, " +
    "question-first search over the parameterized bench search factory (documented confound vs " +
    "production search); read/edit/bash replacement surface unchanged.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, BASH_EXPLORING_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS.filter((name) => name !== "search"), "bash_exploring"],
  backendTools: ["bash_exploring"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

/**
 * Arm SI: arm S with production `search` registration suppressed (`features.search: false`) and
 * this benchmark-only extension registering the real tool name `search` over production
 * `createSearchTool` plus optional multi-valued `command` (`grep|symbols|tests|callers|impact|
 * related|flow`, single or deduped array). Omitting `command` returns the production handler's
 * untouched result; explicit commands combine evidence with per-command coverage over the bench
 * provider composition (documented confound: bench providers/keeper rather than the product
 * composition). Production untouched.
 */
const PRODUCT_SEARCH_INTENTS: ArmDefinition = {
  id: "SI",
  label: "product-search-intents",
  summary:
    "Arm S with production search suppressed and the benchmark-only tool named search extended with " +
    "optional single/array command (grep, symbols, tests, callers, impact, related, flow); omitted " +
    "command returns production search verbatim, multi commands combine evidence with coverage.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, SEARCH_INTENTS_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

/**
 * The search-adoption experimental arms, kept in their own list and out of `ARMS` and every
 * recorded list so default suite plans and cell counts keep their meaning. Selectable through
 * `selectableArms` on `arch` and `workflow`.
 */
export const SEARCH_ADOPTION_ARMS: readonly ArmDefinition[] = [
  PRODUCT_SEARCH_STRICT_RULE,
  PRODUCT_SEARCH_GUARD,
  PRODUCT_BASH_EXPLORING,
  PRODUCT_SEARCH_INTENTS,
];

/**
 * Arm SC: arm SB's exact surface (S base plus the benchmark-only strict-rule extension) with the
 * opt-in first-party CIE structural provider selected instead of the shipped CodeGraph default.
 * {@link featureLayerForArm} writes `{ providers: { structural: "cie" } }` for this arm alone, so
 * CIE is the primary structural provider; an injected CodeGraph fallback, when composed, is
 * consulted only on a terminal CIE outcome. SC therefore has no CodeGraph daemon/index dependency
 * on its primary path (`requiresCodegraphIndex` stays unset) — unlike arm B and the interception
 * arm, no index is prepared for its cells. Benchmark only: production defaults stay `codegraph`.
 * Kept in its own list (never appended to `ARMS` or `SEARCH_ADOPTION_ARMS`) so every recorded
 * list the existing tests pin keeps its exact members; selectable through `selectableArms` on
 * `arch` and `workflow`.
 */
const PRODUCT_SEARCH_CIE_STRICT: ArmDefinition = {
  id: "SC",
  label: "product-search-cie-strict",
  summary:
    "Arm SB (S base plus the strict prompt section) with providers.structural=cie in its global " +
    "bench layer only, so the first-party CIE provider is primary; an injected CodeGraph fallback, " +
    "when composed, runs only on a terminal CIE outcome, and no CodeGraph daemon or prepared index " +
    "is a dependency of the arm.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, SEARCH_STRICT_RULE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

/** The CIE strict-search arm, selectable by `--arms SC`; never merged into a recorded arm list. */
export const SEARCH_CIE_ARMS: readonly ArmDefinition[] = [PRODUCT_SEARCH_CIE_STRICT];

/* -------------------------------------------------------------------------- */
/* Context Engine comparison: S0 (baseline package), S (HEAD defaults), CE    */
/* -------------------------------------------------------------------------- */

/**
 * The pre-evolution package commit S0 pins. At this commit `contracts/config.ts` has no
 * `plannerBudgets`/`projectContext`/`staticAnalysis`/`memoryContext`/`handoffContext` keys and
 * the shipped defaults are otherwise the ones S measures, so S0-vs-S isolates the package
 * evolution itself. The runner validates a supplied git baseline root against this commit.
 */
export const BASELINE_PACKAGE_COMMIT = "4f48aec221d2df4c568a6f599248420064c87cd918bdeba81a072d2bf333c39b";

/**
 * Arm S0: arm S's exact surface and shipped-default layer (`{}`), but the package extension
 * resolves from a baseline checkout at {@link BASELINE_PACKAGE_COMMIT} supplied with
 * `--baseline-package-root`. The runner fails the cell closed when that root is missing or
 * invalid — HEAD is never substituted silently, which would measure the treatment as its own
 * baseline. No checkout is created or modified by the benchmark.
 */
const BASELINE_PRODUCT_SEARCH: ArmDefinition = {
  id: "S0",
  label: "product-search-baseline-package",
  summary:
    "Arm S's exact surface on the baseline package at 4f48aec: shipped defaults of that checkout, " +
    "resolved via --baseline-package-root; fails closed without it, never falls back to HEAD.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
  baselinePackage: { kind: "baseline", commit: BASELINE_PACKAGE_COMMIT },
};

/**
 * Arm CE: arm S's exact surface on HEAD with the Context Engine gates on in its isolated
 * global layer only — `plannerBudgets`, `projectContext` and `staticAnalysis`. `memoryContext`
 * stays off: the runner injects no host memory client, so turning it on would measure a stub.
 * `handoffContext` stays off: the shipped entry registers no host handoff bundle and the runner
 * has no seam to inject one, so on-without-a-bundle would deliver nothing while claiming the
 * gate. Both offs are written explicitly in the layer, so the record cannot be misread.
 */
const CONTEXT_ENGINE: ArmDefinition = {
  id: "CE",
  label: "product-search-context-engine",
  summary:
    "Arm S on HEAD plus plannerBudgets, projectContext and staticAnalysis in its bench layer; " +
    "memoryContext and handoffContext explicitly off (no host client/bundle seam in the runner).",
  features: {
    explore: false,
    recall: false,
    outputShaping: false,
    plannerBudgets: true,
    projectContext: true,
    staticAnalysis: true,
    memoryContext: false,
    handoffContext: false,
  },
  extensions: [PACKAGE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

/** Experimental activity tools the package registers only while `features.repositoryActivity` is on (ADR-0019). */
export const ACTIVITY_TOOLS = ["activity_search", "activity_get"] as const;

/**
 * Arm CF ("Context Engine full"): arm CE's exact S surface on HEAD plus the newer
 * default-off gates — `contextReuse`, `fieldedLexical`, `repositoryActivity`,
 * `testIntelligence`, `verificationContext` and `semanticIntelligence` — in its
 * isolated global layer only, so the promotion screen measures every gate that shipped after
 * CE. `memoryContext`/`handoffContext` stay explicitly off for CE's reasons: the runner
 * injects no host memory client and no handoff bundle, so on would deliver nothing while
 * claiming the gate. The experimental `activity_search`/`activity_get` names join `tools` (the
 * `--tools` allowlist; Pi drops a name no extension registers, and the package registers these
 * at `session_start` only while the gate is on, so listing them is what makes them selectable
 * — the runner's declared-tools guard then fails the cell closed if the host does not declare
 * them) and `backendTools` (their calls reach the local commit index). No structured
 * issue/PR provider is injected, so activity stays local-history only with no network.
 */
const CONTEXT_ENGINE_FULL: ArmDefinition = {
  id: "CF",
  label: "product-search-context-engine-full",
  summary:
    "Arm CE on HEAD plus contextReuse, fieldedLexical, repositoryActivity, testIntelligence, " +
    "verificationContext and semanticIntelligence in its bench layer, with " +
    "activity_search/activity_get selected; memoryContext and handoffContext " +
    "explicitly off (no host client/bundle seam in the runner), activity local-history only.",
  features: {
    explore: false,
    recall: false,
    outputShaping: false,
    plannerBudgets: true,
    projectContext: true,
    staticAnalysis: true,
    contextReuse: true,
    fieldedLexical: true,
    repositoryActivity: true,
    testIntelligence: true,
    verificationContext: true,
    semanticIntelligence: true,
    memoryContext: false,
    handoffContext: false,
  },
  extensions: [PACKAGE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS, ...ACTIVITY_TOOLS],
  backendTools: ["search", ...ACTIVITY_TOOLS],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

/**
 * The Context Engine arms beyond the reused stock S, in their own list and out of every
 * recorded list, so default suite plans and cell counts keep their meaning. S0, CE and CF are
 * selectable on `workflow` (the paired live comparison) only; CF is never in a default list.
 */
export const CONTEXT_ENGINE_ARMS: readonly ArmDefinition[] = [
  BASELINE_PRODUCT_SEARCH,
  CONTEXT_ENGINE,
  CONTEXT_ENGINE_FULL,
];

/** The paired comparison set: baseline package, HEAD defaults (stock S), CE gates, CF full. */
export const CONTEXT_COMPARISON_ARMS: readonly ArmDefinition[] = [
  BASELINE_PRODUCT_SEARCH,
  PRODUCT_SEARCH,
  CONTEXT_ENGINE,
  CONTEXT_ENGINE_FULL,
];

/** Bench-only guidance arms: search-only surface, strict rule, general Context Engine routing, and all-gate variants. */
const SEARCH_ONLY_STRICT: ArmDefinition = {
  id: "QB",
  label: "product-search-only-strict",
  summary: "Search-only surface (grep/find hidden, rewrite selected) plus the strict search rule.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, SEARCH_STRICT_RULE_EXTENSION],
  tools: [...SEARCH_ONLY_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

const SEARCH_ONLY_GUIDANCE: ArmDefinition = {
  id: "TG",
  label: "product-search-only-tool-routing",
  summary: "Search-only surface plus general Context Engine exploration/implementation/verification guidance.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, TOOL_ROUTING_EXTENSION],
  tools: [...SEARCH_ONLY_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

const FULL_GATES_STRICT: ArmDefinition = {
  id: "CFB",
  label: "product-full-strict",
  summary: "Arm CF (all nine gates, rewrite, activity tools) plus the strict search rule.",
  features: gateArmFeatures(ALL_CONTEXT_GATE_KEYS),
  contextGates: [...ALL_CONTEXT_GATE_KEYS],
  extensions: [PACKAGE_EXTENSION, SEARCH_STRICT_RULE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS, ...ACTIVITY_TOOLS],
  backendTools: ["search", ...ACTIVITY_TOOLS],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

const FULL_GATES_SEARCH_ONLY: ArmDefinition = {
  id: "CFQ",
  label: "product-full-search-only",
  summary: "Arm CF (all nine gates, rewrite, activity tools) with grep/find hidden (search-only surface).",
  features: gateArmFeatures(ALL_CONTEXT_GATE_KEYS),
  contextGates: [...ALL_CONTEXT_GATE_KEYS],
  extensions: [PACKAGE_EXTENSION],
  tools: [...SEARCH_ONLY_SURFACE_TOOLS, ...ACTIVITY_TOOLS],
  backendTools: ["search", ...ACTIVITY_TOOLS],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

const FULL_GATES_GUIDANCE: ArmDefinition = {
  id: "CFTG",
  label: "product-full-tool-routing",
  summary: "Arm CFQ (all nine gates, rewrite, activity tools, search-only) plus general Context Engine tool-routing guidance.",
  features: gateArmFeatures(ALL_CONTEXT_GATE_KEYS),
  contextGates: [...ALL_CONTEXT_GATE_KEYS],
  extensions: [PACKAGE_EXTENSION, TOOL_ROUTING_EXTENSION],
  tools: [...SEARCH_ONLY_SURFACE_TOOLS, ...ACTIVITY_TOOLS],
  backendTools: ["search", ...ACTIVITY_TOOLS],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

export const TOOL_GUIDANCE_MATRIX_ARMS: readonly ArmDefinition[] = [
  SEARCH_ONLY_STRICT,
  SEARCH_ONLY_GUIDANCE,
  FULL_GATES_STRICT,
  FULL_GATES_SEARCH_ONLY,
  FULL_GATES_GUIDANCE,
];

function gateLayerFeatures(gates: readonly ContextGateKey[]): NonNullable<ConfigLayer["features"]> {
  const has = (gate: ContextGateKey): boolean => gates.includes(gate);
  return {
    ...(has("plannerBudgets") ? { plannerBudgets: true } : {}),
    ...(has("projectContext") ? { projectContext: true } : {}),
    ...(has("staticAnalysis") ? { staticAnalysis: true } : {}),
    ...(has("contextReuse") ? { contextReuse: true } : {}),
    ...(has("fieldedLexical") ? { fieldedLexical: true } : {}),
    ...(has("repositoryActivity") ? { repositoryActivity: true } : {}),
    ...(has("testIntelligence") ? { testIntelligence: true } : {}),
    ...(has("verificationContext") ? { verificationContext: true } : {}),
    ...(has("semanticIntelligence") ? { semanticIntelligence: true } : {}),
    // Not in ALL_CONTEXT_GATE_KEYS: only the SOP arm turns this gate on, so the full-gate
    // arms (CF/CFB/CFQ/CFTG) and every recorded layer keep their exact bytes.
    ...(has("searchOperations") ? { searchOperations: true } : {}),
    memoryContext: false,
    handoffContext: false,
  };
}

function gateArmFeatures(gates: readonly ContextGateKey[]): ArmFeatures {
  return { explore: false, recall: false, outputShaping: false, ...gateLayerFeatures(gates) };
}

function contextGateArm(input: {
  readonly id: ArmId;
  readonly label: string;
  readonly summary: string;
  readonly gates: readonly ContextGateKey[];
}): ArmDefinition {
  const activity = input.gates.includes("repositoryActivity");
  return {
    id: input.id,
    label: input.label,
    summary: input.summary,
    features: gateArmFeatures(input.gates),
    contextGates: [...input.gates],
    extensions: [PACKAGE_EXTENSION],
    tools: activity ? [...PRODUCT_SURFACE_TOOLS, ...ACTIVITY_TOOLS] : [...PRODUCT_SURFACE_TOOLS],
    backendTools: activity ? ["search", ...ACTIVITY_TOOLS] : ["search"],
    integration: { mode: "replacement", replaceTools: ["bash"] },
    cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
  };
}

/**
 * Bench-only separated/combined gate matrix on HEAD's stock S surface (memoryContext and
 * handoffContext stay explicitly off: the runner has no host client/bundle seam). Every arm
 * differs from S only by the listed default-off gates; repositoryActivity arms also select the
 * activity tools the package registers only when that gate is on.
 */
export const CONTEXT_GATE_MATRIX_ARMS: readonly ArmDefinition[] = [
  contextGateArm({ id: "GPB", label: "gate-planner-budgets", summary: "S plus only features.plannerBudgets on.", gates: ["plannerBudgets"] }),
  contextGateArm({ id: "GPC", label: "gate-project-context", summary: "S plus only features.projectContext on.", gates: ["projectContext"] }),
  contextGateArm({ id: "GSA", label: "gate-static-analysis", summary: "S plus only features.staticAnalysis on.", gates: ["staticAnalysis"] }),
  contextGateArm({ id: "GCR", label: "gate-context-reuse", summary: "S plus only features.contextReuse on.", gates: ["contextReuse"] }),
  contextGateArm({ id: "GFL", label: "gate-fielded-lexical", summary: "S plus only features.fieldedLexical on.", gates: ["fieldedLexical"] }),
  contextGateArm({ id: "GRA", label: "gate-repository-activity", summary: "S plus only features.repositoryActivity on and activity tools selected.", gates: ["repositoryActivity"] }),
  contextGateArm({ id: "GTI", label: "gate-test-intelligence", summary: "S plus only features.testIntelligence on.", gates: ["testIntelligence"] }),
  contextGateArm({ id: "GVC", label: "gate-verification-context", summary: "S plus only features.verificationContext on.", gates: ["verificationContext"] }),
  contextGateArm({ id: "GSI", label: "gate-semantic-intelligence", summary: "S plus only features.semanticIntelligence on.", gates: ["semanticIntelligence"] }),
  contextGateArm({ id: "CPR", label: "combo-reuse-lexical", summary: "S plus contextReuse and fieldedLexical on.", gates: ["contextReuse", "fieldedLexical"] }),
  contextGateArm({ id: "CTE", label: "combo-test-verify-semantic", summary: "S plus testIntelligence, verificationContext and semanticIntelligence on.", gates: ["testIntelligence", "verificationContext", "semanticIntelligence"] }),
  contextGateArm({ id: "CCE", label: "combo-core-context", summary: "S plus plannerBudgets, projectContext, staticAnalysis, contextReuse and fieldedLexical on.", gates: ["plannerBudgets", "projectContext", "staticAnalysis", "contextReuse", "fieldedLexical"] }),
];

/** How an arm deviates from shipped defaults, for the run manifest. */
export function armDeviationNote(arm: ArmDefinition): string {
  if (arm.id === "GR0" || arm.id === "GR1" || arm.id === "GR2" || arm.id === "GR3" || arm.id === "GR3N" || arm.id === "GR3E" || arm.id === "GR4" || arm.id === "GR4N" || arm.id === "GR4E" || arm.id === "GR5" || arm.id === "GR3F" || arm.id === "GR4F") {
    return "GXP v1 isolated GR layer (grep the only replacement; search/rewrite/explore/augmentation/recall/outputShaping/contextReuse/searchOperations/structuredToolOutputs off) with only benchmarks/agents/extensions/grep-v1.ts loaded; the product package extension is not loaded, so its own grep registration cannot fire and the bench extension is the single grep owner";
  }
  if (arm.id === PRODUCT_SEARCH_HIDDEN.id) {
    return "HEAD shipped defaults (stock S) plus integration.hideTools [grep, find, ls] on through the global integration layer; hideTools [] (SH absent) is the byte-identical native control";
  }
  if (arm.contextGates !== undefined) {
    const activity = arm.contextGates.includes("repositoryActivity");
    return `HEAD shipped defaults plus ${arm.contextGates.join("/")} on${activity ? " with activity_search/activity_get selected" : ""}; rewrite selected; memoryContext/handoffContext off (no host client/bundle seam in runner)`;
  }
  if (arm.baselinePackage !== undefined) {
    return `baseline package ${arm.baselinePackage.commit} via --baseline-package-root (never HEAD); shipped defaults of that checkout`;
  }
  if (arm.id === CONTEXT_ENGINE_FULL.id) {
    return "HEAD plus plannerBudgets/projectContext/staticAnalysis/contextReuse/fieldedLexical/repositoryActivity/testIntelligence/verificationContext/semanticIntelligence on with activity_search/activity_get selected; memoryContext off (no host memory client seam) and handoffContext off (no host bundle seam in runner); activity local-history only (no structured provider injected)";
  }
  if (arm.id === CONTEXT_ENGINE.id) {
    return "HEAD plus plannerBudgets/projectContext/staticAnalysis on; memoryContext off (no host memory client seam) and handoffContext off (no host bundle seam in runner)";
  }
  if (arm.id === PRODUCT_SEARCH_NO_REWRITE.id) {
    return "HEAD shipped defaults plus features.rewrite=false in its bench layer; rewrite not selected";
  }
  if (arm.id === PRODUCT_SEARCH_MINIMAL.id) {
    return "HEAD shipped defaults plus features.search=false and features.rewrite=false in its bench layer; neither tool selected";
  }
  if (REPLACEMENT_ABLATION_ARMS.some((candidate) => candidate.id === arm.id)) {
    return `vanilla Pi plus integration.replaceTools [${arm.integration?.replaceTools.join(", ") ?? ""}] only; features.search=false and features.rewrite=false in its bench layer; native tool selection unchanged, nothing hidden`;
  }
  if (arm.id === PRODUCT_SEARCH.id) {
    return "HEAD shipped defaults (stock S arm, unmodified)";
  }
  return "recorded arm definition";
}

/**
 * The package root an arm's own extension resolves from: the baseline root for S0 (required,
 * or this throws naming the missing flag), otherwise the runner's package root.
 */
export function armPackageRoot(
  arm: ArmDefinition,
  headPackageRoot: string,
  baselinePackageRoot?: string,
): string {
  if (arm.baselinePackage === undefined) {
    return headPackageRoot;
  }
  if (baselinePackageRoot === undefined || baselinePackageRoot.length === 0) {
    throw new Error(
      `arm ${arm.id} needs an explicit baseline package root: pass --baseline-package-root <checkout at ${arm.baselinePackage.commit}>; HEAD is never substituted silently`,
    );
  }
  return baselinePackageRoot;
}

/** The exact bytes the runner writes as an arm's isolated global config (before the newline). */
export function agentConfigJsonForArm(arm: ArmDefinition): string {
  return JSON.stringify({ schemaVersion: 1, ...featureLayerForArm(arm) }, null, 2);
}

/** SHA-256 of {@link agentConfigJsonForArm}: the config identity recorded per cell and in the manifest. */
export function agentConfigHashForArm(arm: ArmDefinition): string {
  return createHash("sha256").update(agentConfigJsonForArm(arm), "utf8").digest("hex");
}


/** Native Pi codemode exposure experiment arms: CN removes codemode; CO uses codemode.mode="only". */
const CODE_NATIVE_NO_CODEMODE: ArmDefinition = {
  id: "CN",
  label: "code-mode-native-only",
  summary: "Product S surface without the codemode tool (direct native tool calling only).",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS.filter((name) => name !== "codemode")],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

const CODE_ONLY: ArmDefinition = {
  id: "CO",
  label: "code-mode-only",
  summary: "Product S surface with native Pi codemode.mode=only (direct tools hidden from the model, callable from scripts).",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
  agentSettings: { codemode: { mode: "only" } },
};

export const CODE_MODE_ARMS: readonly ArmDefinition[] = [CODE_NATIVE_NO_CODEMODE, CODE_ONLY];

/** Bench-only S4 arms: S/CO surfaces plus the conditional codemode-guidance extension. Separate list; CN/CO pins and defaults unchanged. */
const PRODUCT_SEARCH_CODEMODE_GUIDANCE: ArmDefinition = {
  id: "SCG",
  label: "product-search-codemode-guidance",
  summary: "Arm S plus the benchmark-only conditional codemode guidance section (emitted only while codemode is selected); no product promotion.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, CODEMODE_GUIDANCE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

const CODE_ONLY_GUIDANCE: ArmDefinition = {
  id: "COG",
  label: "code-mode-only-guidance",
  summary: "Arm CO (codemode.mode=only) plus the benchmark-only conditional codemode guidance section; no product promotion.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION, CODEMODE_GUIDANCE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
  agentSettings: { codemode: { mode: "only" } },
};

export const CODEMODE_GUIDANCE_ARMS: readonly ArmDefinition[] = [PRODUCT_SEARCH_CODEMODE_GUIDANCE, CODE_ONLY_GUIDANCE];

/* -------------------------------------------------------------------------- */
/* Discovery-v1 textual arms (T25, S64/S66-C0): selectable only, never default */
/* -------------------------------------------------------------------------- */

/**
 * The textual/structural discovery-v1 arms, registered from the literal catalogue in
 * `variants/discovery-v1.ts` through the benchmark-only `discovery-v1.ts` extension (see its
 * header for why that seam and no config knob). Separate list: never in `ARMS`, never in a
 * default plan, selectable only on `workflow`/`tooling`/`arch`/`hard`. Product defaults are
 * untouched — injecting these arms changes no shipped layer.
 *
 * Pending, deliberately unregistered: I/IL (inspect_files tool)
 * and G0-G2 (native-grep observation/enrichment). Catalogue D is also unregistered: its id is
 * already the recorded gate arm in `ARMS`, so DR/DE isolate its two guides instead.
 *
 * L1S/LN are the exception to the text-seam mechanism below: they load `l1s-search.ts`, which
 * suppresses the production registration (layer below) and re-registers the real
 * `createSearchTool` handler under the exact SEARCH_V1 declaration (LN: name `code_search`,
 * no alias), because the schema/limit and rename steps cannot be reached by the text seams.
 */
function discoveryArm(
  base: ArmDefinition,
  id: ArmDefinition["id"],
  label: string,
  summary: string,
  extra: Partial<ArmDefinition> = {},
): ArmDefinition {
  return {
    ...base,
    id,
    label,
    summary,
    // The variant travels in the cell env the extension reads; the quiet-tools switch rides
    // along exactly on the arms whose base already sets it.
    cellEnv: { ...(base.cellEnv ?? {}), [DISCOVERY_V1_ENV]: id },
    ...extra,
  };
}

const DISCOVERY_SP: ArmDefinition = discoveryArm(
  PRODUCT_SEARCH,
  "SP",
  "discovery-sp",
  "Arm S with SEARCH_PROMPT_GUIDELINES replaced by the single P guideline; the rest of S unchanged.",
  { extensions: [PACKAGE_EXTENSION, DISCOVERY_V1_EXTENSION] },
);

// L0S: native A catalog/handlers plus the current S search; no rewrite, no replacements. Its
// layer branch below pins exactly that (search ships on, rewrite off, additive, no replacements).
const DISCOVERY_L0S_BASE: ArmDefinition = {
  id: "L0S",
  label: "discovery-l0s",
  summary:
    "Native A catalogue and handlers plus the current S search; no rewrite and no replacements.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: [...NATIVE_TOOLS, "search"],
  backendTools: ["search"],
};

// LD onward: the hidden carrier must be allowlisted for its prepareLoadout hook to be collected,
// and hidden so the visible tool list stays L0S's. `expectedHiddenTools` is the runner's check.
const DISCOVERY_LDS_TOOLS: readonly string[] = [...DISCOVERY_L0S_BASE.tools, DISCOVERY_V1_CARRIER_TOOL];
const DISCOVERY_LD: ArmDefinition = discoveryArm(DISCOVERY_L0S_BASE, "LD", "discovery-ld",
  "L0S changing only the search description and snippet to SEARCH_V1.",
  { extensions: [PACKAGE_EXTENSION, DISCOVERY_V1_EXTENSION], tools: DISCOVERY_LDS_TOOLS, expectedHiddenTools: [DISCOVERY_V1_CARRIER_TOOL] });
const DISCOVERY_LG: ArmDefinition = discoveryArm(DISCOVERY_LD, "LG", "discovery-lg",
  "LD without search prompt guidelines.");
const DISCOVERY_LP: ArmDefinition = discoveryArm(DISCOVERY_LD, "LP", "discovery-lp",
  "Text-only LP (L1S's schema/limit step is pending): LD text with P as the only search guideline.");
const DISCOVERY_LE: ArmDefinition = discoveryArm(DISCOVERY_LD, "LE", "discovery-le",
  "Text-only LE (L1S's schema/limit step is pending): LD text with the LE alternative guideline as the only search guideline.");
const DISCOVERY_LP2: ArmDefinition = discoveryArm(DISCOVERY_LD, "LP2", "discovery-lp2",
  "Text-only LP2: LP with only the first sentence of P replaced; no new triggers.");

// L1S: L0S's catalog plus the SEARCH_V1 declaration over the real handler, registered by the
// bench extension (production search suppressed by the layer below, so the extension owns the
// name). LN: same, declared as code_search with no simultaneous search alias; the production
// handler still authorizes/labels evidence under its backend name `search` internally, so the
// rename is exact at the declared surface and combined at backend-provenance level.
const DISCOVERY_L1S: ArmDefinition = discoveryArm(DISCOVERY_L0S_BASE, "L1S", "discovery-l1s",
  "LG with the SEARCH_V1 schema and public limit maximum 40 (also when limit is absent), handler defaults otherwise preserved; empty guidelines.",
  { extensions: [PACKAGE_EXTENSION, L1S_SEARCH_EXTENSION] });
const DISCOVERY_LN: ArmDefinition = discoveryArm(DISCOVERY_L1S, "LN", "discovery-ln",
  "L1S with the search tool declared as code_search in every registry, no simultaneous search alias; description/snippet/schema preserved.",
  { tools: [...NATIVE_TOOLS, "code_search"] });

// LR/LPR (R group): L1S's SEARCH_V1 declaration and real handler wrapped by the bench
// compact renderer (lr-renderer.ts), which owns the `search` name exactly like L1S (the
// layer below suppresses the production registration for LR/LPR too). LR keeps L1S's empty
// guidelines; LPR adds P as the only guideline (the bench extension reads the variant from
// the cell env). Retrieval/ranking unchanged; no product default moves.
const DISCOVERY_LR: ArmDefinition = discoveryArm(DISCOVERY_L1S, "LR", "discovery-lr",
  "L1S with the compact budget renderer (8 initial locations without explicit limit, max 40, 3200 visible UTF-8 bytes, 240 per snippet); retrieval and ranking unchanged.",
  { extensions: [PACKAGE_EXTENSION, LR_RENDERER_EXTENSION] });
const DISCOVERY_LPR: ArmDefinition = discoveryArm(DISCOVERY_L1S, "LPR", "discovery-lpr",
  "LP surface (SEARCH_V1 text/schema plus P as the only search guideline) with the same compact budget renderer as LR; retrieval and ranking unchanged.",
  { extensions: [PACKAGE_EXTENSION, LR_RENDERER_EXTENSION] });

const DISCOVERY_CM: ArmDefinition = discoveryArm(
  CODE_ONLY,
  "CM",
  "discovery-cm",
  "CO with the CM codemode guidance section instead of COG's; the COG extension is not loaded.",
  { extensions: [PACKAGE_EXTENSION, DISCOVERY_V1_EXTENSION] },
);

// RE base for the D guides: SMIN's minimal surface but with read+edit replacements and native
// bash (its layer branch below pins replaceTools [read, edit]).
const DISCOVERY_RE_BASE: ArmDefinition = {
  id: "RE",
  label: "discovery-re",
  summary: "SMIN with replaceTools [read, edit] and native bash.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: NATIVE_TOOLS,
  backendTools: [],
  integration: { mode: "replacement", replaceTools: ["read", "edit"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};
const DISCOVERY_RE: ArmDefinition = discoveryArm(DISCOVERY_RE_BASE, "RE", "discovery-re",
  "SMIN with replaceTools [read, edit] and native bash; shipped read/edit guidelines.");
const DISCOVERY_DR: ArmDefinition = discoveryArm(DISCOVERY_RE_BASE, "DR", "discovery-dr",
  "RE applying only the D read guide.",
  { extensions: [PACKAGE_EXTENSION, DISCOVERY_V1_EXTENSION] });
const DISCOVERY_DE: ArmDefinition = discoveryArm(DISCOVERY_RE_BASE, "DE", "discovery-de",
  "RE applying only the D edit guide.",
  { extensions: [PACKAGE_EXTENSION, DISCOVERY_V1_EXTENSION] });

const DISCOVERY_DG: ArmDefinition = discoveryArm(DISCOVERY_RE_BASE, "DG", "discovery-dg",
  "RE applying both D guides; catalogue id D is occupied by the historical explore arm, so the combined guide arm is DG.",
  { extensions: [PACKAGE_EXTENSION, DISCOVERY_V1_EXTENSION] });

const DISCOVERY_SEDG: ArmDefinition = discoveryArm(
  REPLACEMENT_ABLATION_EDIT,
  "SEDG",
  "discovery-sedg",
  "SED (edit-only replacement base) applying the DE edit guide text.",
  { extensions: [PACKAGE_EXTENSION, DISCOVERY_V1_EXTENSION] },
);
const DISCOVERY_SBSG: ArmDefinition = discoveryArm(
  REPLACEMENT_ABLATION_BASH,
  "SBSG",
  "discovery-sbsg",
  "SBS (bash-only replacement base) with the bash guidelines replaced by the single SBSG guide.",
  { extensions: [PACKAGE_EXTENSION, DISCOVERY_V1_EXTENSION] },
);

// E0: A's exact services/tool list/layer, plus only the discovery extension loaded (a no-op for
// this variant: no tool, no text), isolating the cost of loading that extension.
const DISCOVERY_E0: ArmDefinition = {
  id: "E0",
  label: "discovery-e0",
  summary:
    "Same services and tools as A with zero extra tools, loading only the discovery extension; " +
    "the effective profile must equal A's byte for byte.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [DISCOVERY_V1_EXTENSION],
  tools: NATIVE_TOOLS,
  backendTools: [],
  cellEnv: { [DISCOVERY_V1_ENV]: "E0" },
};

/** The discovery-v1 arms, selectable on `workflow`/`tooling`/`arch`/`hard`; never a default plan. */
export const DISCOVERY_V1_ARMS: readonly ArmDefinition[] = [
  DISCOVERY_SP,
  DISCOVERY_L0S_BASE,
  DISCOVERY_LD,
  DISCOVERY_LG,
  DISCOVERY_L1S,
  DISCOVERY_LN,
  DISCOVERY_LP,
  DISCOVERY_LR,
  DISCOVERY_LPR,
  DISCOVERY_LE,
  DISCOVERY_LP2,
  DISCOVERY_CM,
  DISCOVERY_RE,
  DISCOVERY_DR,
  DISCOVERY_DE,
  DISCOVERY_DG,
  DISCOVERY_SEDG,
  DISCOVERY_SBSG,
  DISCOVERY_E0,
];

/* -------------------------------------------------------------------------- */
/* GXP v1 structural-grep arms (T32/T33, S73/S75/S76): GR0/GR1 + GR3/GR4 family */
/* -------------------------------------------------------------------------- */

/**
 * GR0/GR1: the GXP v1 grep arms. Separate list, never in `ARMS` or a default plan,
 * selectable on `workflow`/`tooling`/`arch`/`hard`/`repos`/`large-v1`. The arms load
 * ONLY the bench grep-v1 extension (no package extension), so the product's own grep
 * registration is suppressed through the isolated layer (`GR_ISOLATED_LAYER`):
 * search/rewrite/explore/etc. off, grep the single replacement, and the bench
 * extension registers exactly one `grep`. GR2B and the GN name diagnostic stay
 * unregistered (see `GXP_GREP_PENDING_ARMS` in the extension) until their behaviour exists.
 */
function grepV1Arm(id: ArmDefinition["id"], label: string, summary: string): ArmDefinition {
  return {
    id,
    label,
    summary,
    features: { explore: false, recall: false, outputShaping: false },
    extensions: [GREP_V1_EXTENSION],
    tools: [...NATIVE_TOOLS],
    backendTools: [],
    integration: { mode: "replacement", replaceTools: ["grep"] },
    cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED, [GREP_V1_ENV]: id },
  };
}

const GXP_GR0: ArmDefinition = grepV1Arm(
  "GR0",
  "gxp-gr0-native-grep-wrapper",
  "Exact wrapper over native grep (GR_ISOLATED_LAYER, one bench-registered grep, no package extension): schema/metadata/result/errors identical to A, measuring infrastructure cost.",
);

const GXP_GR1: ArmDefinition = grepV1Arm(
  "GR1",
  "gxp-gr1-enriched-grep",
  "The current product enriched grep only (GR_ISOLATED_LAYER, composed through createGrepReplacementTool by the bench extension, guides and skippedNote intact); GR0 measures the package it adds.",
);

const GXP_GR2: ArmDefinition = grepV1Arm(
  "GR2",
  "gxp-gr2-hot-index-definition",
  "GR0 plus one optional Definition location from an already-available snapshot (20 ms/180-byte budget, skip counters; no snapshot starts, scans or DB opens) (GR_ISOLATED_LAYER).",
);

const GXP_GR3: ArmDefinition = grepV1Arm(
  "GR3",
  "gxp-gr3-mode-grep",
  "Native text grep + optional mode (text|definition|callers|tests|impact), zero guidelines; structural requests resolve through CIE before native.execute (GR_ISOLATED_LAYER).",
);
const GXP_GR3N: ArmDefinition = grepV1Arm(
  "GR3N",
  "gxp-gr3n-mode-neutral",
  "GR3 with neutralGuide as the only guideline.",
);
const GXP_GR3E: ArmDefinition = grepV1Arm(
  "GR3E",
  "gxp-gr3e-mode-example",
  "GR3 with modeGuide as the only guideline.",
);
const GXP_GR4: ArmDefinition = grepV1Arm(
  "GR4",
  "gxp-gr4-relations-grep",
  "Native text grep + optional relations array (1-4 unique of definition|callers|tests|impact), zero guidelines; structural requests resolve through CIE before native.execute (GR_ISOLATED_LAYER).",
);
const GXP_GR4N: ArmDefinition = grepV1Arm(
  "GR4N",
  "gxp-gr4n-relations-neutral",
  "GR4 with neutralGuide as the only guideline.",
);
const GXP_GR4E: ArmDefinition = grepV1Arm(
  "GR4E",
  "gxp-gr4e-relations-example",
  "GR4 with relationsGuide as the only guideline.",
);
const GXP_GR5: ArmDefinition = grepV1Arm(
  "GR5",
  "gxp-gr5-mode-plus-definition",
  "GR3E (mode field + modeGuide) with GR2 definition enrichment on textual calls only; structural calls resolve via CIE as GR3E (GR_ISOLATED_LAYER).",
);
const GXP_GR3F: ArmDefinition = grepV1Arm(
  "GR3F",
  "gxp-gr3f-mode-field-isolation",
  "GR3 field-isolation form: common snippet/description/field text; only the extra field name/type/values differ from GR4F.",
);
const GXP_GR4F: ArmDefinition = grepV1Arm(
  "GR4F",
  "gxp-gr4f-relations-field-isolation",
  "GR4 field-isolation form: common snippet/description/field text; only the extra field name/type/values differ from GR3F.",
);

/** The implemented GXP v1 grep arms, selectable only; never a default plan or `ARMS`. */
export const GXP_GREP_ARMS: readonly ArmDefinition[] = [GXP_GR0, GXP_GR1, GXP_GR2, GXP_GR3, GXP_GR3N, GXP_GR3E, GXP_GR4, GXP_GR4N, GXP_GR4E, GXP_GR5, GXP_GR3F, GXP_GR4F];

/**
 * Bench-only typed-search-operations arm (roadmap T5): stock S surface plus only
 * `features.searchOperations` on, through the same context-gate layer as the gate matrix.
 * Separate list, selectable only; CN/CO/S and every default plan stay unchanged, and any
 * cell not selecting SOP registers the byte-identical query-first search surface.
 */
const PRODUCT_SEARCH_OPERATIONS: ArmDefinition = contextGateArm({
  id: "SOP",
  label: "product-search-operations",
  summary: "S plus only features.searchOperations on (typed queries[] surface, one item per call in this slice).",
  gates: ["searchOperations"],
});

export const SEARCH_OPERATIONS_ARMS: readonly ArmDefinition[] = [PRODUCT_SEARCH_OPERATIONS];

/**
 * Bench-only T7 catalog-consolidation arm: stock S surface plus only
 * `integration.hideTools: ["grep", "find", "ls"]` (same-name hidden registrations under the
 * ADR-0012 gate, settled by the cell env). Separate list, selectable only; gated default-off,
 * no default plan changes, and any cell not selecting SH keeps the native catalog byte-identical.
 */
const PRODUCT_SEARCH_HIDDEN: ArmDefinition = {
  id: "SH",
  label: "product-search-hidden-catalog",
  summary: "S plus integration.hideTools [grep, find, ls] on (hidden same-name registrations; native control is SH absent / hideTools []).",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS],
  expectedHiddenTools: ["grep", "find", "ls"],
  backendTools: ["search"],
  integration: {
    mode: "replacement",
    replaceTools: ["read", "edit", "bash"],
    hideTools: ["grep", "find", "ls"],
  },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

export const HIDE_TOOLS_ARMS: readonly ArmDefinition[] = [PRODUCT_SEARCH_HIDDEN];

/**
 * S20 baseline B (best validated configuration): arm S's exact surface under its own id, so
 * promotion is a one-row change in {@link BASELINE_ARMS} and never a merged S/B report group.
 * The pre-existing arm B (conventional CodeGraph) keeps its recorded meaning untouched; the
 * baseline namespace is distinct from it.
 */
const BEST_VALIDATED: ArmDefinition = {
  id: "BV",
  label: "best-validated",
  summary:
    "Best validated configuration (S20 baseline B): the frozen validated S surface under its own id.",
  features: { explore: false, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: [...PRODUCT_SURFACE_TOOLS],
  backendTools: ["search"],
  integration: { mode: "replacement", replaceTools: ["bash"] },
  cellEnv: { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED },
};

/**
 * The six S20 baselines as one explicit table. Each row aliases an existing arm definition
 * (no duplicated runner logic); S0 records its pinned checkout commit instead of managing
 * checkouts, and B points at the validated surface until a promotion changes this row.
 */
export type BaselineId = "A" | "A-CM" | "S" | "S0" | "C" | "B";

export interface BaselineArm {
  readonly baselineId: BaselineId;
  readonly arm: ArmDefinition;
  readonly note: string;
}

export const BASELINE_ARMS: readonly BaselineArm[] = [
  { baselineId: "A", arm: NATIVE, note: "vanilla Pi" },
  { baselineId: "A-CM", arm: VANILLA_CODEMODE, note: "vanilla Pi + CodeMode equivalent surface (A alias, own id)" },
  { baselineId: "S", arm: PRODUCT_SEARCH, note: "current plugin frozen (HEAD shipped defaults)" },
  { baselineId: "S0", arm: BASELINE_PRODUCT_SEARCH, note: `previous best version in an isolated checkout at ${BASELINE_PACKAGE_COMMIT} via --baseline-package-root` },
  { baselineId: "C", arm: EXPLORE, note: "candidate (this checkout's explore arm)" },
  { baselineId: "B", arm: BEST_VALIDATED, note: "best validated configuration; currently the validated S surface" },
];

export function baselineArmById(id: BaselineId): BaselineArm {
  const row = BASELINE_ARMS.find((candidate) => candidate.baselineId === id);
  if (row === undefined) throw new Error(`unknown baseline ${id}`);
  return row;
}

export const K_ARMS: readonly ArmDefinition[] = [K0, K1, K2, K3];

/**
 * The K policies a cell can actually apply. Nothing is refused today: the configuration key that
 * `K2` and `K3` needed exists, so all four run. A policy no cell could apply would be refused rather
 * than launched as the nearest workable arm (BENCHMARKS §10.2), and the plan would print it.
 */
export const MEASURABLE_K_ARMS: readonly ArmDefinition[] = K_ARMS.filter(
  (arm) => arm.contentPolicy?.appliedBy !== "unsettable",
);

/** One line per K policy no cell can apply, so a plan cannot hide what it skipped. */
export const K_ARM_REFUSALS: readonly string[] = K_ARMS.filter(
  (arm) => arm.contentPolicy?.appliedBy === "unsettable",
).map(
  (arm) =>
    `not measured: arm ${arm.id} (${arm.label}) — ${arm.contentPolicy?.requirement ?? "no cell can set the policy"}`,
);

export function armById(id: ArmId): ArmDefinition {
  const arm = [
    ...ARMS,
    ...PROMPT_ARMS,
    ...REPLACEMENT_ARMS,
    ...AUTOTEST_ARMS,
    ...SEARCH_WORKFLOW_ARMS,
    ...SEARCH_ADOPTION_ARMS,
    ...SEARCH_CIE_ARMS,
    ...CONTEXT_ENGINE_ARMS,
    ...CONTEXT_GATE_MATRIX_ARMS,
    ...TOOL_GUIDANCE_MATRIX_ARMS,
    ...CODE_MODE_ARMS,
    ...CODEMODE_GUIDANCE_ARMS,
    ...SEARCH_OPERATIONS_ARMS,
    ...HIDE_TOOLS_ARMS,
    ...SURFACE_VARIANT_ARMS,
    ...REPLACEMENT_ABLATION_ARMS,
    ...DISCOVERY_V1_ARMS,
    ...GXP_GREP_ARMS,
    PRODUCT_SEARCH,
    PRODUCT_SEARCH_ONLY,
    VANILLA_CODEMODE,
    BEST_VALIDATED,
    ...K_ARMS,
  ].find((candidate) => candidate.id === id);
  if (arm === undefined) {
    throw new Error(`unknown arm ${id}`);
  }
  return arm;
}

/** The global configuration layer an arm writes into its isolated agent directory. */
export function featureLayerForArm(arm: ArmDefinition): ConfigLayer {
  // GR0/GR1: the isolated GR0-GR5 layer, verbatim (GXP section 3). The arms load no
  // package extension, so this layer is the effective declared configuration: grep is
  // the only replacement and search/rewrite/explore stay off. Only these arms write it.
  if (arm.id === "GR0" || arm.id === "GR1" || arm.id === "GR2" || arm.id === "GR3" || arm.id === "GR3N" || arm.id === "GR3E" || arm.id === "GR4" || arm.id === "GR4N" || arm.id === "GR4E" || arm.id === "GR5" || arm.id === "GR3F" || arm.id === "GR4F") {
    return {
      integration: { mode: GR_ISOLATED_LAYER.integration.mode, replaceTools: [...GR_ISOLATED_LAYER.integration.replaceTools], hideTools: [...GR_ISOLATED_LAYER.integration.hideTools] },
      providers: { structural: GR_ISOLATED_LAYER.providers.structural, textual: GR_ISOLATED_LAYER.providers.textual },
      features: { ...GR_ISOLATED_LAYER.features },
    };
  }
  // SI suppresses the package's production search registration so its bench extension can own
  // the same tool name `search`; only this flag changes, keeping the shipped S-base integration.
  if (arm.id === PRODUCT_SEARCH_INTENTS.id) return { features: { search: false } };
  // L1S/LN: suppress the production search registration so the bench l1s-search extension
  // owns the declared name (search / code_search) over the real handler; rewrite off and no
  // replacements, exactly like the rest of the L family.
  if (arm.id === "L1S" || arm.id === "LN" || arm.id === "LR" || arm.id === "LPR") {
    return {
      features: { search: false, rewrite: false },
      integration: { mode: "additive", replaceTools: [] },
    };
  }
  // SNORW/SMIN suppress production registration of the declared-but-unused tools; only these
  // flags are written, so every other arm's layer stays byte-identical.
  if (arm.id === PRODUCT_SEARCH_NO_REWRITE.id) return { features: { rewrite: false } };
  if (arm.id === PRODUCT_SEARCH_MINIMAL.id) return { features: { search: false, rewrite: false } };
  // Ablation arms: vanilla Pi plus one replacement. The layer pins search/rewrite off (both
  // ship on) and exactly that one replacement, so the resolved config differs from the shipped
  // defaults only by those three keys; every other arm's layer stays byte-identical.
  // Discovery L family: the current S search on (shipped default), rewrite off, native A
  // handlers and no replacements; only these keys are written.
  if (["L0S", "LD", "LG", "LP", "LE", "LP2"].includes(arm.id)) {
    return { features: { rewrite: false }, integration: { mode: "additive", replaceTools: [] } };
  }
  // Discovery RE family: SMIN's minimal surface with read+edit replacements and native bash.
  if (["RE", "DR", "DE"].includes(arm.id)) {
    return {
      features: { search: false, rewrite: false },
      integration: { mode: "replacement", replaceTools: ["read", "edit"] },
    };
  }
  // SEDG/SBSG keep their ablation base's exact layer; only the bench text extension differs.
  if (arm.id === DISCOVERY_SEDG.id || arm.id === DISCOVERY_SBSG.id) {
    return {
      features: { search: false, rewrite: false },
      integration: { mode: "replacement", replaceTools: [...(arm.integration?.replaceTools ?? [])] },
    };
  }
  if (REPLACEMENT_ABLATION_ARMS.some((candidate) => candidate.id === arm.id)) {
    return {
      features: { search: false, rewrite: false },
      integration: { mode: "replacement", replaceTools: [...(arm.integration?.replaceTools ?? [])] },
    };
  }
  // SC opts into the first-party CIE structural provider through the global bench layer; only
  // this arm writes `providers`, so every other arm's layer stays byte-identical. Selecting a
  // structural provider is a global/user choice — the project-layer tighten-only restriction on
  // providers.structural does not apply to this isolated global layer.
  if (arm.id === PRODUCT_SEARCH_CIE_STRICT.id) return { providers: { structural: "cie" } };
  if (arm.contextGates !== undefined) {
    return { features: gateLayerFeatures(arm.contextGates) };
  }
  // SH opts into the T7 hidden catalog through the global bench layer; only the integration
  // fragment is written, so every other arm's layer stays byte-identical.
  if (arm.id === PRODUCT_SEARCH_HIDDEN.id) {
    return {
      integration: { mode: "replacement", replaceTools: ["read", "edit", "bash"], hideTools: ["grep", "find", "ls"] },
    };
  }
  // CF opts into the full post-CE gate set through the global bench layer; only these eleven
  // keys are written, so search/integration keep their shipped S defaults exactly.
  if (arm.id === CONTEXT_ENGINE_FULL.id) {
    return {
      features: {
        plannerBudgets: true,
        projectContext: true,
        staticAnalysis: true,
        contextReuse: true,
        fieldedLexical: true,
        repositoryActivity: true,
        testIntelligence: true,
        verificationContext: true,
        semanticIntelligence: true,
        memoryContext: false,
        handoffContext: false,
      },
    };
  }
  // CE opts into the Context Engine gates through the global bench layer; only these five keys
  // are written, so search/integration keep their shipped S defaults exactly.
  if (arm.id === CONTEXT_ENGINE.id) {
    return {
      features: {
        plannerBudgets: true,
        projectContext: true,
        staticAnalysis: true,
        memoryContext: false,
        handoffContext: false,
      },
    };
  }
  // S0 writes the same empty layer as S: the baseline package's own shipped defaults apply,
  // and its older config schema knows none of the new gate keys.
  if (arm.id === BASELINE_PRODUCT_SEARCH.id) return {};
  if (
    arm.id === BEST_VALIDATED.id ||
    arm.id === PRODUCT_SEARCH.id ||
    arm.id === PRODUCT_SEARCH_ONLY.id ||
    arm.id === "QB" ||
    arm.id === "TG" ||
    arm.id === CODE_NATIVE_NO_CODEMODE.id ||
    arm.id === CODE_ONLY.id ||
    arm.id === PRODUCT_SEARCH_CODEMODE_GUIDANCE.id ||
    arm.id === CODE_ONLY_GUIDANCE.id ||
    arm.id === DISCOVERY_SP.id ||
    arm.id === DISCOVERY_CM.id ||
    SEARCH_ADOPTION_ARMS.some((candidate) => candidate.id === arm.id)
  )
    return {};

  return {
    // The shipped layer has prompts off; the arm that measures it writes the layer explicitly.
    ...(arm.promptsEnabled === true
      ? { prompts: { enabled: true, globalGuidelines: true, roleGuidelines: true } }
      : {}),
    features: {
      search: false,
      explore: arm.features.explore,
      recall: arm.features.recall,
      outputShaping: arm.features.outputShaping,
      // Written only for the arm that measures it, so the gate arms' layer is byte-identical.
      ...(arm.features.knowledgeRetrieval === true ? { knowledgeRetrieval: true } : {}),
      // Likewise only for the auto-test arms: every existing layer keeps its exact bytes.
      ...(arm.features.autoTest === true ? { autoTest: true } : {}),
    },
    // Only a T12 policy arm writes this section; AT and every existing arm keep their exact bytes.
    ...(arm.autotest === undefined ? {} : { autotest: { ...arm.autotest } }),
    // Likewise only for the arm whose policy is the default: K0 and K1 keep the shipped `code`.
    ...(arm.contentPolicy?.appliedBy === "config-key"
      ? { explore: { defaultContent: arm.contentPolicy.selector } }
      : {}),
    // Pin the historical tool ownership even when the product defaults change.
    integration: arm.integration === undefined
      ? { mode: "augmented", replaceTools: [] }
      : { mode: arm.integration.mode, replaceTools: [...arm.integration.replaceTools] },
  };
}

/**
 * Absolute `-e` entries: this package's extension, any arm-specific external one, and — for an arm
 * that claims a same-name replacement — the benchmark's tool-ownership recorder.
 *
 * The recorder is appended from the claim rather than listed on the arm, so the two can never
 * disagree: an arm that asks this package to own `read`/`grep`/`edit` is exactly the arm whose cells
 * have to prove it did. It registers no tool and changes no result, and every other arm stays
 * exactly the extension list it was recorded with.
 */
export function armExtensionPaths(
  arm: ArmDefinition,
  packageRoot: string,
  env: Readonly<Record<string, string | undefined>>,
  baselinePackageRoot?: string,
): string[] {
  // Package-owned entries (`extensions/...`) resolve from the arm's package root — the baseline
  // checkout for S0, HEAD for everyone else. Bench harness entries (`benchmarks/agents/...`,
  // including the ownership recorder) always resolve from the runner's own tree.
  const ownPackageRoot = armPackageRoot(arm, packageRoot, baselinePackageRoot);
  const paths = arm.extensions.map((extension) =>
    extension.startsWith("extensions/") ? `${ownPackageRoot}/${extension}` : `${packageRoot}/${extension}`,
  );
  if (arm.integration !== undefined) {
    paths.push(`${packageRoot}/${TOOL_OWNER_RECORDER}`);
  }
  const external = arm.externalProvider === undefined ? undefined : env[arm.externalProvider.envVar];
  if (external !== undefined && external.length > 0) {
    paths.push(external);
  }
  return paths;
}
