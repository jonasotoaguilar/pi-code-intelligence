import Type, { type Static } from "typebox";
import Value from "typebox/value";

import { EXPLORE_CONTENT_VALUES } from "./tools.ts";

/**
 * Runtime-validated configuration contract and its pure resolution rules.
 * No I/O here: reading files and locating the agent home belong to the loader.
 */

export const NATIVE_TOOL_NAMES = ["read", "grep", "bash", "edit", "write", "find", "ls"] as const;

/** Native names `integration.hideTools` may consolidate out of the model-facing catalogs (T7). */
export const HIDEABLE_TOOL_NAMES = ["grep", "find", "ls"] as const;
export type HideableToolName = (typeof HIDEABLE_TOOL_NAMES)[number];

const roleName = Type.String({ pattern: "^[a-z][a-z0-9_-]{0,63}$" });
const routingKey = Type.String({ minLength: 1, maxLength: 200 });
const strict = { additionalProperties: false } as const;
/** `Type.Partial` drops `additionalProperties: false` unless it is passed again. */
const partial = <T extends Parameters<typeof Type.Partial>[0]>(schema: T) => Type.Partial(schema, strict);

const integration = Type.Object(
  {
    mode: Type.Union([Type.Literal("additive"), Type.Literal("augmented"), Type.Literal("replacement")]),
    replaceTools: Type.Array(Type.Enum(NATIVE_TOOL_NAMES), {
      uniqueItems: true,
    }),
    hideTools: Type.Array(Type.Enum(HIDEABLE_TOOL_NAMES), {
      uniqueItems: true,
    }),
  },
  strict,
);
const providers = Type.Object(
  {
    // `cie` is the shipped default (T22). Any other structural value is invalid.
    structural: Type.Union([Type.Literal("cie"), Type.Literal("none")]),
    textual: Type.Union([Type.Literal("ripgrep"), Type.Literal("none")]),
  },
  strict,
);
const features = Type.Object(
  {
    augmentation: Type.Boolean(),
    prefetch: Type.Boolean(),
    failureRetrieval: Type.Boolean(),
    incrementalResults: Type.Boolean(),
    // Gate arms: each one is turned on explicitly, never inherited from another feature.
    explore: Type.Boolean(),
    /** Product baseline (unified-search-baseline S4-S5): the unified `search` tool ships on; an explicit layer may pin it off. */
    search: Type.Boolean(),
    /**
     * Typed search operations (T5 base, default off): when on, `search` publishes the flat
     * `queries` operations surface instead of query-first routing. Off: the shipped
     * query-first schema, description and routing byte-identical. Tighten-only in project layers.
     */
    searchOperations: Type.Boolean(),
    /**
     * Canonical structured tool outputs (T6c, default off): when on, the owned `read`/`edit`
     * replacements declare a versioned `outputSchema` and emit matching `structuredContent`
     * alongside the unchanged direct text/details. Off: shipped schemas, descriptions and
     * payloads byte-identical. Tighten-only in project layers.
     */
    structuredToolOutputs: Type.Boolean(),
    recall: Type.Boolean(),
    outputShaping: Type.Boolean(),
    /** Documentation and configuration retrieval; gates the `explore.content` selector. */
    knowledgeRetrieval: Type.Boolean(),
    /** Auto-test hook and test-result store; trusted workspaces only, default off. */
    autoTest: Type.Boolean(),
    /** Scoped multifile literal rewrite tool; default on, tighten-only in project layers. */
    rewrite: Type.Boolean(),
    /**
     * Planner-driven budgets for search/explore (Context Engine evolution slice 1): when on, the
     * `plan.ts` task-kind + role/model narrowing applies inside the shipped hard ceilings and
     * AST-unit expansion is tier-aware. Default off: the shipped budgets and expansion are
     * unchanged byte for byte. Tighten-only in project layers, like the other gate arms.
     */
    plannerBudgets: Type.Boolean(),
    /**
     * Project/git context provider wiring (Context Engine evolution slice 2): when on, project
     * rules/docs are discovered language-neutrally and delivered in the stable prompt prefix,
     * and git status/diff/log/blame/co-change + semantic changed-symbol diff (honest textual
     * fallback) are available through the in-memory fingerprint-keyed session cache. Default
     * off: no discovery, no git calls and no prompt change. Tighten-only in project layers.
     */
    projectContext: Type.Boolean(),
    /**
     * Static-analysis producer + widened claim gate (Context Engine evolution slice 3): when
     * on, captured bash output and repo-configured commands produce generic normalized
     * diagnostics (static vs executed-test labelled honestly) and the structural verification
     * gate widens to labelled claims with those diagnostics/test outcomes. Default off: no
     * producer runs, no capture is parsed for diagnostics and verification is the shipped
     * structural wrapper exactly. Tighten-only in project layers.
     */
    staticAnalysis: Type.Boolean(),
    /**
     * Memory boundary (Context Engine evolution slice 6): when on, advisory memory is read only
     * through a client the host injects at registration; no client is shipped and none is loaded.
     * Writes stay off unconditionally. Default off: no client is consulted and no prompt changes.
     * Tighten-only in project layers.
     */
    memoryContext: Type.Boolean(),
    /**
     * Cross-agent handoff consumption (Context Engine evolution slice 7): when on, a handoff
     * bundle the host supplies is re-verified against this worktree identity + revision (HEAD +
     * dirty fingerprint) before any span is delivered; mismatch re-retrieves/rejects and language/
     * tier labels are preserved, never upgraded. Default off: no bundle is consumed. Tighten-only.
     */
    handoffContext: Type.Boolean(),
    /**
     * Context reuse & sufficiency front (ADR-0016, default off): session evidence registry,
     * conservative hash-verified cross-tool whole-block reuse, constant sufficiency guidance and
     * deterministic sufficiency feedback. Off: shipped reuse/prompt/result behavior is byte-identical.
     * Tighten-only in project layers.
     */
    contextReuse: Type.Boolean(),
    /**
     * Fielded lexical/comment index prototype (ADR-0018, default off): in-memory fielded index
     * over names, signatures, paths, documentation/comments and code for explanatory queries.
     * No schema bump, model calls or new store. Tighten-only in project layers.
     */
    fieldedLexical: Type.Boolean(),
    /**
     * Repository activity (ADR-0019, default off): local commit index and optional structured
     * issue/PR adapter through the injected runner, plus experimental activity_search/activity_get.
     * Off: no activity index, no tools, no external calls. Tighten-only in project layers.
     */
    repositoryActivity: Type.Boolean(),
    /**
     * Test Intelligence (ADR-0020, default off): semantic test roles/relations/impact over
     * existing CIE facts in the retrieval evidence path. No test execution. Tighten-only.
     */
    testIntelligence: Type.Boolean(),
    /**
     * Verification Context (ADR-0021, default off): session-scoped capture of existing
     * verification evidence (Bash results) with conservative freshness. No execution.
     * Tighten-only in project layers.
     */
    verificationContext: Type.Boolean(),
    /**
     * Semantic Intelligence (ADR-0022, default off): bounded internal semantic hints from
     * existing CIE facts for symbol results. No LSP/process/deps. Tighten-only.
     */
    semanticIntelligence: Type.Boolean(),
  },
  strict,
);
const output = Type.Object(
  {
    // The aggressive mode is experimental and intentionally not selectable.
    mode: Type.Union([Type.Literal("raw"), Type.Literal("safe"), Type.Literal("adaptive")]),
    maxDeltaChain: Type.Integer({ minimum: 0, maximum: 10 }),
    retainRaw: Type.Boolean(),
    retentionDays: Type.Integer({ minimum: 1, maximum: 365 }),
    maxStoreMiB: Type.Integer({ minimum: 1, maximum: 4096 }),
  },
  strict,
);
/**
 * Settings of the `explore` tool itself, as opposed to the gate flags in `features`.
 *
 * `defaultContent` is the selector value an omitted `content` argument resolves to. It ships as
 * `code`, which is what the routing already did before the key existed, so a configuration without
 * the key behaves exactly as it did. The key exists because the non-code pilot must be able to
 * measure the `auto` policy, and a benchmark cannot force a per-call argument (BENCHMARKS §10.2).
 */
const exploreSettings = Type.Object({ defaultContent: Type.Enum(EXPLORE_CONTENT_VALUES) }, strict);
/**
 * Cost-aware auto-test hook policy (T12). Every default preserves the behavior that shipped before
 * the policy keys existed; non-default trigger/scope values trade cost against coverage and must be
 * benchmarked before adoption.
 */
const autotest = Type.Object(
  {
    trigger: Type.Union([
      Type.Literal("all-edits"),
      Type.Literal("code-and-tests-only"),
      Type.Literal("edit-only"),
      Type.Literal("off"),
    ]),
    scope: Type.Union([
      Type.Literal("transitive"),
      Type.Literal("direct"),
      Type.Literal("depth1"),
      Type.Literal("depth2"),
    ]),
    skipWhenAllRecyclable: Type.Boolean(),
    maxHookMs: Type.Integer({ minimum: 1, maximum: 300_000 }),
    noRerunGuidance: Type.Boolean(),
  },
  strict,
);
const prompts = Type.Object(
  { enabled: Type.Boolean(), globalGuidelines: Type.Boolean(), roleGuidelines: Type.Boolean() },
  strict,
);
const roles = Type.Object({ default: roleName, routing: Type.Record(routingKey, roleName) }, strict);
const modelProfiles = Type.Object({ default: roleName, routing: Type.Record(routingKey, roleName) }, strict);
const telemetry = Type.Object(
  { enabled: Type.Boolean(), includeSource: Type.Boolean(), includePrompts: Type.Boolean() },
  strict,
);

export const ConfigSchema = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    integration,
    providers,
    features,
    output,
    explore: exploreSettings,
    autotest,
    prompts,
    roles,
    modelProfiles,
    telemetry,
  },
  strict,
);
/**
 * `hideTools` reads as optional in the type so pre-T7 typed integration literals keep compiling;
 * the shipped default supplies `[]` and every reader treats absence as `[]`.
 */
export type Config = Omit<Static<typeof ConfigSchema>, "integration"> & {
  integration: Omit<Static<typeof integration>, "hideTools"> & {
    hideTools?: Static<typeof integration>["hideTools"];
  };
};

/** A layer sets any subset of the configuration; `schemaVersion` is optional for in-memory overrides. */
export const ConfigLayerSchema = Type.Object(
  {
    schemaVersion: Type.Optional(Type.Literal(1)),
    integration: Type.Optional(partial(integration)),
    providers: Type.Optional(partial(providers)),
    features: Type.Optional(partial(features)),
    output: Type.Optional(partial(output)),
    explore: Type.Optional(partial(exploreSettings)),
    autotest: Type.Optional(partial(autotest)),
    prompts: Type.Optional(partial(prompts)),
    roles: Type.Optional(partial(roles)),
    modelProfiles: Type.Optional(partial(modelProfiles)),
    telemetry: Type.Optional(partial(telemetry)),
  },
  strict,
);
export type ConfigLayer = Static<typeof ConfigLayerSchema>;

export const DEFAULT_CONFIG: Config = Object.freeze({
  schemaVersion: 1,
  // Product baseline (S4-S5, T6): same-name replacements for `read` (batch/selector read and
  // delivered-block reuse), `edit` (multi-file `files` and explicit `replace_all`) and `bash`
  // (per-call `workdir`). Every one delegates to the host's own execution when its added form is
  // not used; the pre-registration gate still declines beside Gentle Shell quiet tools.
  integration: { mode: "replacement", replaceTools: ["read", "edit", "bash"], hideTools: [] },
  providers: { structural: "cie", textual: "ripgrep" },
  features: {
    // E02 delivered behind this key: with it on, the owned `read` and the Bash hook add one
    // delimited annotation block. Nothing has measured that yet, so it ships off.
    augmentation: false,
    prefetch: false,
    failureRetrieval: false,
    incrementalResults: false,
    explore: false,
    search: true,
    searchOperations: false,
    structuredToolOutputs: false,
    recall: false,
    outputShaping: false,
    knowledgeRetrieval: false,
    autoTest: false,
    rewrite: true,
    plannerBudgets: false,
    projectContext: false,
    staticAnalysis: false,
    memoryContext: false,
    handoffContext: false,
    contextReuse: false,
    fieldedLexical: false,
    repositoryActivity: false,
    testIntelligence: false,
    verificationContext: false,
    semanticIntelligence: false,
  },
  output: { mode: "safe", maxDeltaChain: 3, retainRaw: false, retentionDays: 7, maxStoreMiB: 128 },
  // The value the routing already resolved an omitted selector to before this key existed.
  explore: { defaultContent: "code" },
  autotest: {
    trigger: "all-edits",
    scope: "transitive",
    skipWhenAllRecyclable: false,
    maxHookMs: 30_000,
    noRerunGuidance: false,
  },
  prompts: { enabled: false, globalGuidelines: true, roleGuidelines: true },
  roles: { default: "default", routing: {} },
  modelProfiles: { default: "universal", routing: {} },
  telemetry: { enabled: true, includeSource: false, includePrompts: false },
}) as Config;

export type ConfigLayerName = "default" | "global" | "project" | "session";
export type ConfigIssueCode = "invalid" | "unknown-key" | "unsupported-version" | "untrusted" | "protected" | "conflict";

export interface ConfigIssue {
  path: string;
  code: ConfigIssueCode;
  message: string;
}
export interface ConfigDiagnostic extends ConfigIssue {
  layer: ConfigLayerName;
}

export type LayerValidation = { ok: true; layer: ConfigLayer } | { ok: false; diagnostics: ConfigIssue[] };

/** Mapping fields whose entries merge by key instead of replacing the whole object. */
const MAPPING_PATHS: readonly string[] = ["roles.routing", "modelProfiles.routing"];
/** Settings read once at startup; changing them needs a restart. */
const STARTUP_ONLY_PATHS = ["integration.mode", "integration.replaceTools", "integration.hideTools"] as const;
/** Project files may never change who owns a tool. */
const PROJECT_OWNERSHIP_PATHS: readonly string[] = ["integration.mode", "integration.replaceTools", "integration.hideTools"];
/** Legacy feature keys intentionally left outside the tighten-only feature list. */
const PROJECT_FEATURE_TIGHTEN_ALLOWLIST = new Set(["augmentation", "prefetch", "failureRetrieval", "incrementalResults"]);
/** Project files may turn these off but never on: they widen what is stored or exposed. */
const PROJECT_TIGHTEN_ONLY_PATHS: readonly string[] = [
  "output.retainRaw",
  "telemetry.includeSource",
  "telemetry.includePrompts",
  ...Object.keys((features as unknown as { properties: Record<string, unknown> }).properties)
    .filter((key) => !PROJECT_FEATURE_TIGHTEN_ALLOWLIST.has(key))
    .map((key) => `features.${key}`),
];
const FORBIDDEN_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];

/** Higher rank is stricter (runs fewer tests). A project may only move upward. */
const AUTOTEST_TRIGGER_TIGHTNESS: Readonly<Record<string, number>> = {
  "all-edits": 0,
  "code-and-tests-only": 1,
  "edit-only": 2,
  off: 3,
};
const AUTOTEST_SCOPE_TIGHTNESS: Readonly<Record<string, number>> = {
  transitive: 0,
  depth2: 1,
  depth1: 2,
  direct: 3,
};

/**
 * Project layers may only tighten `providers.structural` to `none` (or repeat the value already
 * in effect): selecting a provider, or switching providers at all, is a user/global/session
 * choice, never something a repository config can turn on. Repeating the effective value
 * changes nothing — a project `cie` pin is a no-op repeat while `cie` is the shipped default.
 */
function projectStructuralIssue(path: string, value: unknown, current: Config): ConfigIssue | undefined {
  if (path !== "providers.structural") return undefined;
  if (value === "none" || value === current.providers.structural) return undefined;
  return {
    path,
    code: "protected",
    message:
      'Project configuration may only tighten providers.structural to "none"; selecting a structural provider (including "cie") is a user/global/session choice.',
  };
}

/** Project layers may tighten auto-test policy (less execution/guidance), never widen it. */
function projectAutotestIssue(path: string, value: unknown, current: Config): ConfigIssue | undefined {
  const protectedIssue = (message: string): ConfigIssue => ({ path, code: "protected", message });
  switch (path) {
    case "autotest.trigger": {
      const next = AUTOTEST_TRIGGER_TIGHTNESS[String(value)];
      const existing = AUTOTEST_TRIGGER_TIGHTNESS[current.autotest.trigger];
      if (next === undefined || existing === undefined || next < existing) {
        return protectedIssue(`Project configuration may only tighten ${path}.`);
      }
      return undefined;
    }
    case "autotest.scope": {
      const next = AUTOTEST_SCOPE_TIGHTNESS[String(value)];
      const existing = AUTOTEST_SCOPE_TIGHTNESS[current.autotest.scope];
      if (next === undefined || existing === undefined || next < existing) {
        return protectedIssue(`Project configuration may only tighten ${path}.`);
      }
      return undefined;
    }
    case "autotest.skipWhenAllRecyclable": {
      if (current.autotest.skipWhenAllRecyclable && value !== true) {
        return protectedIssue(`Project configuration may only tighten ${path}.`);
      }
      return undefined;
    }
    case "autotest.maxHookMs": {
      if (typeof value !== "number" || value > current.autotest.maxHookMs) {
        return protectedIssue(`Project configuration may only tighten ${path}.`);
      }
      return undefined;
    }
    case "autotest.noRerunGuidance": {
      if (value !== false) {
        return protectedIssue(`Project configuration may only turn ${path} off.`);
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pathOf = (instancePath: string): string =>
  instancePath
    .split("/")
    .slice(1)
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
    .join(".");

const join = (parent: string, key: string): string => (parent === "" ? key : `${parent}.${key}`);

export function validateConfigLayer(raw: unknown): LayerValidation {
  if (!isPlainObject(raw)) {
    return { ok: false, diagnostics: [{ path: "", code: "invalid", message: "Configuration must be an object." }] };
  }
  const issues: ConfigIssue[] = [];
  const version = raw["schemaVersion"];
  if (version !== undefined && version !== 1) {
    issues.push({
      path: "schemaVersion",
      code: "unsupported-version",
      message: `Unsupported schemaVersion ${JSON.stringify(version)}; this build reads version 1.`,
    });
  }
  for (const section of ["roles", "modelProfiles"] as const) {
    const sectionValue = raw[section];
    const routing = isPlainObject(sectionValue) ? sectionValue["routing"] : undefined;
    if (!isPlainObject(routing)) continue;
    for (const key of Object.keys(routing)) {
      if (FORBIDDEN_KEYS.includes(key)) {
        issues.push({ path: `${section}.routing.${key}`, code: "invalid", message: `Key "${key}" is not allowed.` });
      }
    }
  }
  for (const error of Value.Errors(ConfigLayerSchema, raw)) {
    if (error.keyword === "boolean") continue; // companion of an additionalProperties error
    const path = pathOf(error.instancePath);
    if (path === "schemaVersion" && version !== undefined && version !== 1) continue;
    if (error.keyword === "additionalProperties") {
      const keys = (error.params as { additionalProperties?: string[] }).additionalProperties ?? [];
      for (const key of keys) {
        issues.push({ path: join(path, key), code: "unknown-key", message: `Unknown key "${join(path, key)}".` });
      }
      continue;
    }
    if (issues.some((issue) => issue.path === path)) continue;
    issues.push({ path, code: "invalid", message: `${path === "" ? "Configuration" : path}: ${error.message}.` });
  }
  if (issues.length > 0) return { ok: false, diagnostics: issues };
  return { ok: true, layer: structuredClone(raw) as ConfigLayer };
}

/** Flattens a validated layer into dotted leaf paths; mapping entries get one path per key. */
function flatten(value: unknown, parent: string, out: Array<[string, unknown]>): void {
  if (!isPlainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const path = join(parent, key);
    if (path === "schemaVersion") continue;
    if (MAPPING_PATHS.includes(path) && isPlainObject(child)) {
      for (const [mapKey, mapValue] of Object.entries(child)) out.push([join(path, mapKey), mapValue]);
    } else if (isPlainObject(child) && !Array.isArray(child)) {
      flatten(child, path, out);
    } else {
      out.push([path, child]);
    }
  }
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const mapping = MAPPING_PATHS.find((candidate) => path.startsWith(`${candidate}.`));
  const parts = mapping
    ? [...mapping.split("."), path.slice(mapping.length + 1)]
    : path.split(".");
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    const next = cursor[part];
    if (!isPlainObject(next)) throw new Error(`Cannot set ${path}: ${part} is not an object.`);
    cursor = next;
  }
  const last = parts[parts.length - 1] as string;
  Object.defineProperty(cursor, last, { value, enumerable: true, writable: true, configurable: true });
}

function crossCheck(config: Config): ConfigIssue[] {
  const { mode, replaceTools } = config.integration;
  const hideTools = config.integration.hideTools ?? [];
  const hideIssues: ConfigIssue[] = [];
  if (mode !== "replacement" && hideTools.length > 0) {
    hideIssues.push({
      path: "integration.hideTools",
      code: "conflict",
      message: `integration.hideTools is only valid with mode "replacement" (mode is "${mode}").`,
    });
  }
  const overlap = hideTools.filter((name) => replaceTools.includes(name));
  if (overlap.length > 0) {
    hideIssues.push({
      path: "integration.hideTools",
      code: "conflict",
      message:
        `integration.hideTools cannot also list ${overlap.join(", ")}: a name in integration.replaceTools stays ` +
        "actively replaced and declared; remove it from one list.",
    });
  }
  if (hideIssues.length > 0) return hideIssues;
  if (mode === "replacement" && replaceTools.length === 0) {
    return [
      {
        path: "integration.replaceTools",
        code: "conflict",
        message: 'integration.mode "replacement" needs at least one tool in integration.replaceTools.',
      },
    ];
  }
  if (mode !== "replacement" && replaceTools.length > 0) {
    return [
      {
        path: "integration.replaceTools",
        code: "conflict",
        message: `integration.replaceTools is only valid with mode "replacement" (mode is "${mode}").`,
      },
    ];
  }
  return [];
}

export interface ResolveInput {
  global?: unknown;
  project?: unknown;
  session?: unknown;
  /** Whether the host trusts the project directory; an untrusted project layer is ignored. */
  projectTrusted: boolean;
}
export interface ResolvedConfig {
  config: Config;
  /** Layer that supplied each setting, keyed by dotted path (mapping entries get one key each). */
  sources: Record<string, ConfigLayerName>;
  diagnostics: ConfigDiagnostic[];
}

/**
 * Applies default < global < project < session. A layer that is invalid, or that would leave the
 * effective configuration inconsistent, is discarded as a whole and reported; lower layers stay.
 */
export function resolveConfig(input: ResolveInput): ResolvedConfig {
  let config = structuredClone(DEFAULT_CONFIG) as Config;
  const sources: Record<string, ConfigLayerName> = {};
  const diagnostics: ConfigDiagnostic[] = [];

  const initial: Array<[string, unknown]> = [];
  flatten(config, "", initial);
  for (const [path] of initial) sources[path] = "default";

  const layers: Array<[Exclude<ConfigLayerName, "default">, unknown]> = [
    ["global", input.global],
    ["project", input.project],
    ["session", input.session],
  ];
  for (const [name, raw] of layers) {
    if (raw === undefined) continue;
    const report = (issues: readonly ConfigIssue[]) => {
      for (const issue of issues) diagnostics.push({ ...issue, layer: name });
    };
    if (name === "project" && !input.projectTrusted) {
      report([{ path: "", code: "untrusted", message: "Project configuration ignored: the project is not trusted." }]);
      continue;
    }
    const validation = validateConfigLayer(raw);
    if (!validation.ok) {
      report(validation.diagnostics);
      continue;
    }
    const entries: Array<[string, unknown]> = [];
    flatten(validation.layer, "", entries);
    const accepted: Array<[string, unknown]> = [];
    for (const entry of entries) {
      const [path, value] = entry;
      if (name === "project" && PROJECT_OWNERSHIP_PATHS.includes(path)) {
        report([{ path, code: "protected", message: `Project configuration cannot change ${path}.` }]);
      } else if (name === "project" && PROJECT_TIGHTEN_ONLY_PATHS.includes(path) && value !== false) {
        report([{ path, code: "protected", message: `Project configuration may only turn ${path} off.` }]);
      } else if (name === "project" && path === "providers.structural") {
        const issue = projectStructuralIssue(path, value, config);
        if (issue !== undefined) report([issue]);
        else accepted.push(entry);
      } else if (name === "project" && path.startsWith("autotest.")) {
        const issue = projectAutotestIssue(path, value, config);
        if (issue !== undefined) report([issue]);
        else accepted.push(entry);
      } else {
        accepted.push(entry);
      }
    }
    const candidate = structuredClone(config) as Config;
    for (const [path, value] of accepted) setPath(candidate as unknown as Record<string, unknown>, path, structuredClone(value));
    const conflicts = crossCheck(candidate);
    if (conflicts.length > 0) {
      report(conflicts);
      continue;
    }
    config = candidate;
    for (const [path] of accepted) sources[path] = name;
  }
  return { config, sources, diagnostics };
}

const valueAt = (config: Config, path: string): unknown =>
  path.split(".").reduce<unknown>((cursor, part) => (isPlainObject(cursor) ? cursor[part] : undefined), config);

/** Startup-only settings that differ between two configurations. */
export function restartRequired(before: Config, after: Config): string[] {
  return STARTUP_ONLY_PATHS.filter(
    (path) => JSON.stringify(valueAt(before, path)) !== JSON.stringify(valueAt(after, path)),
  );
}
