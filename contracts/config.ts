import Type, { type Static } from "typebox";
import Value from "typebox/value";

import { EXPLORE_CONTENT_VALUES } from "./tools.ts";

/**
 * Runtime-validated configuration contract and its pure resolution rules.
 * No I/O here: reading files and locating the agent home belong to the loader.
 */

export const NATIVE_TOOL_NAMES = ["read", "grep", "bash", "edit", "write", "find", "ls"] as const;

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
  },
  strict,
);
const providers = Type.Object(
  {
    structural: Type.Union([Type.Literal("codegraph"), Type.Literal("none")]),
    textual: Type.Union([Type.Literal("ripgrep"), Type.Literal("none")]),
  },
  strict,
);
const features = Type.Object(
  {
    augmentation: Type.Boolean(),
    prefetch: Type.Boolean(),
    failureRetrieval: Type.Boolean(),
    changeRetrieval: Type.Boolean(),
    incrementalResults: Type.Boolean(),
    deduplication: Type.Boolean(),
    handoff: Type.Boolean(),
    indexSeeding: Type.Boolean(),
    executionReuse: Type.Boolean(),
    // Gate arms: each one is turned on explicitly, never inherited from another feature.
    explore: Type.Boolean(),
    recall: Type.Boolean(),
    outputShaping: Type.Boolean(),
    /** Documentation and configuration retrieval; gates the `explore.content` selector. */
    knowledgeRetrieval: Type.Boolean(),
    /** Per-checkout documentation index; requires `knowledgeRetrieval` and stays unadvertised. */
    knowledgeIndex: Type.Boolean(),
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
    prompts,
    roles,
    modelProfiles,
    telemetry,
  },
  strict,
);
export type Config = Static<typeof ConfigSchema>;

/** A layer sets any subset of the configuration; `schemaVersion` is optional for in-memory overrides. */
export const ConfigLayerSchema = Type.Object(
  {
    schemaVersion: Type.Optional(Type.Literal(1)),
    integration: Type.Optional(partial(integration)),
    providers: Type.Optional(partial(providers)),
    features: Type.Optional(partial(features)),
    output: Type.Optional(partial(output)),
    explore: Type.Optional(partial(exploreSettings)),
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
  integration: { mode: "augmented", replaceTools: [] },
  providers: { structural: "codegraph", textual: "ripgrep" },
  features: {
    // E02 delivered behind this key: with it on, the owned `read` and the Bash hook add one
    // delimited annotation block. Nothing has measured that yet, so it ships off.
    augmentation: false,
    prefetch: false,
    failureRetrieval: false,
    changeRetrieval: false,
    incrementalResults: false,
    deduplication: false,
    handoff: false,
    indexSeeding: false,
    executionReuse: false,
    explore: false,
    recall: false,
    outputShaping: false,
    knowledgeRetrieval: false,
    knowledgeIndex: false,
  },
  output: { mode: "safe", maxDeltaChain: 3, retainRaw: false, retentionDays: 7, maxStoreMiB: 128 },
  // The value the routing already resolved an omitted selector to before this key existed.
  explore: { defaultContent: "code" },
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
const STARTUP_ONLY_PATHS = ["integration.mode", "integration.replaceTools"] as const;
/** Project files may never change who owns a tool. */
const PROJECT_OWNERSHIP_PATHS: readonly string[] = ["integration.mode", "integration.replaceTools"];
/** Project files may turn these off but never on: they widen what is stored or exposed. */
const PROJECT_TIGHTEN_ONLY_PATHS: readonly string[] = [
  "output.retainRaw",
  "telemetry.includeSource",
  "telemetry.includePrompts",
  "features.executionReuse",
  "features.explore",
  "features.recall",
  "features.outputShaping",
  "features.knowledgeRetrieval",
  "features.knowledgeIndex",
];
const FORBIDDEN_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];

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
