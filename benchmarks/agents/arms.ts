import type { ConfigLayer } from "../../contracts/config.ts";
import type { ArmDefinition, ArmId } from "./types.ts";

/**
 * The four gate arms from IMPLEMENTATION_PLAN §12. The only differences between arms are the
 * extension flags (`features.explore`, `features.recall`, `features.outputShaping`) and the tool
 * list; model, provider, reasoning, prompts and limits stay identical.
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

const NATIVE_TOOLS = ["read", "write", "edit", "bash", "find", "grep", "ls"] as const;
const PACKAGE_EXTENSION = "extensions/index.ts";

const NATIVE: ArmDefinition = {
  id: "A",
  label: "native-pi",
  summary: "Native Pi: no extension, native tools only.",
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
  features: { explore: true, recall: false, outputShaping: false },
  extensions: [PACKAGE_EXTENSION],
  tools: [...NATIVE_TOOLS, "explore"],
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

export function armById(id: ArmId): ArmDefinition {
  const arm = ARMS.find((candidate) => candidate.id === id);
  if (arm === undefined) {
    throw new Error(`unknown arm ${id}`);
  }
  return arm;
}

/** The global configuration layer an arm writes into its isolated agent directory. */
export function featureLayerForArm(arm: ArmDefinition): ConfigLayer {
  return {
    features: {
      explore: arm.features.explore,
      recall: arm.features.recall,
      outputShaping: arm.features.outputShaping,
    },
  };
}

/** Absolute `-e` entries: this package's extension plus any arm-specific external one. */
export function armExtensionPaths(
  arm: ArmDefinition,
  packageRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const paths = arm.extensions.map((extension) => `${packageRoot}/${extension}`);
  const external = arm.externalProvider === undefined ? undefined : env[arm.externalProvider.envVar];
  if (external !== undefined && external.length > 0) {
    paths.push(external);
  }
  return paths;
}
