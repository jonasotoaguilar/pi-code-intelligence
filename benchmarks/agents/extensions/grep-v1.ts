/**
 * Benchmark-only GXP v1 grep arms GR0/GR1 (T32, S73/S75/S76 first slice).
 *
 * Selection happens BEFORE registration: the arm's `cellEnv` names the variant
 * (`PI_GREP_V1_VARIANT`) and this extension reads it once when the host loads the
 * extension, then registers the one `grep` tool for that variant. The selected
 * variant and its delegation counter live on the created instance (the handle
 * returned by {@link createGrepV1ToolHandle}), never in a module singleton, so two
 * hosts loaded in one process cannot share experimental state.
 *
 * Single owner: the GR0/GR1 arms load ONLY this extension (no package extension),
 * and their isolated layer (`GR_ISOLATED_LAYER` via `featureLayerForArm`) declares
 * `replaceTools: ["grep"]` with search/rewrite off. The product therefore never
 * registers its own grep in these cells (the package extension is not loaded, and
 * the layer would have it register no other replacement), search/rewrite stay
 * unregistered, and this extension's single `grep` registration is the only grep
 * owner. `GR1` composes the product's own `createGrepReplacementTool` factory so
 * its guides and skippedNote stay intact; the documented confound is the bench
 * provider composition (`defaultSearchProviders`/`defaultResolveWorkspace`, the
 * SI/L1S seam), not the product keeper composition.
 *
 * GR0 delegates exactly once per call to `createGrepToolDefinition(cwd)` built
 * with the call's cwd and returns that promise unwrapped: schema, metadata,
 * events, errors, abort and details are the host's own.
 *
 * Pending variants (GR2-GR5 and derivatives) are deliberately NOT implemented:
 * selecting one fails loudly rather than approximating its behaviour.
 */

import { createGrepToolDefinition, type ExtensionAPI, type ToolDefinition } from "@earendil-works/pi-coding-agent";

import { createGrepReplacementTool, type GrepReplacementDeps } from "../../../lib/pi/tools/grep.ts";
import { cwdOf } from "../../../lib/pi/tools/session-context.ts";
import { A_CATALOG_ORDER } from "../variants/grep-v1.ts";
import { defaultResolveWorkspace, defaultSearchProviders } from "./search-pipeline.ts";

/** Cell-env key that selects the GXP grep variant this extension registers. */
export const GREP_V1_ENV = "PI_GREP_V1_VARIANT";

/** Variants this slice implements. */
export const GREP_V1_IMPLEMENTED_ARMS = ["GR0", "GR1"] as const;
export type GrepV1ArmId = (typeof GREP_V1_IMPLEMENTED_ARMS)[number];

/** Unimplemented GXP variants: listed so tests pin them unregistered, with reasons. */
export const GXP_GREP_PENDING_ARMS: readonly { readonly id: string; readonly reason: string }[] = [
  { id: "GR2", reason: "hot-index definition enrichment (20 ms/180 B, skip_unobservable) not implemented in this slice" },
  { id: "GR3", reason: "mode field + structural resolution before native.execute not implemented in this slice" },
  { id: "GR3N", reason: "GR3 with neutralGuide depends on GR3" },
  { id: "GR3E", reason: "GR3 with modeGuide depends on GR3" },
  { id: "GR4", reason: "relations field + structural resolution before native.execute not implemented in this slice" },
  { id: "GR4N", reason: "GR4 with neutralGuide depends on GR4" },
  { id: "GR4E", reason: "GR4 with relationsGuide depends on GR4" },
  { id: "GR5", reason: "GR3E plus GR2-on-textual interaction depends on GR2 and GR3" },
  { id: "GR3F", reason: "field-isolation contract depends on GR3" },
  { id: "GR4F", reason: "field-isolation contract depends on GR4" },
  { id: "GN_G", reason: "optional name diagnostic depends on GR3F" },
  { id: "GN_S", reason: "optional name diagnostic depends on GR3F" },
];

/** The native grep fields, in the installed host's declaration order. */
const NATIVE_GREP_FIELDS = ["pattern", "path", "glob", "ignoreCase", "literal", "context", "limit"] as const;

/** Shape of the native grep definition this extension relies on. */
interface NativeGrepShape {
  readonly name?: unknown;
  readonly description?: unknown;
  readonly promptSnippet?: unknown;
  readonly promptGuidelines?: unknown;
  readonly parameters?: { readonly properties?: Record<string, unknown> };
  readonly execute?: unknown;
}

/**
 * Fail loudly when the installed host's grep definition does not have the shape
 * the GXP contract freezes (name, the seven native fields in order, text
 * description/snippet/guidelines, an execute function). A shape change means the
 * Pi version moved and the snapshot must be reviewed before any cell runs.
 */
export function assertNativeGrepShape(definition: unknown): asserts definition is NativeGrepShape & { execute: Function } {
  const shape = definition as NativeGrepShape | undefined;
  const problems: string[] = [];
  if (shape?.name !== "grep") problems.push(`name is ${JSON.stringify(shape?.name)}`);
  const fields = Object.keys(shape?.parameters?.properties ?? {});
  if (fields.length !== NATIVE_GREP_FIELDS.length || !NATIVE_GREP_FIELDS.every((field, index) => fields[index] === field)) {
    problems.push(`parameter fields are [${fields.join(", ")}], expected [${NATIVE_GREP_FIELDS.join(", ")}]`);
  }
  if (typeof shape?.description !== "string" || shape.description.length === 0) problems.push("description is not a non-empty string");
  if (shape?.promptSnippet !== undefined && typeof shape.promptSnippet !== "string") problems.push("promptSnippet is not a string");
  if (shape?.promptGuidelines !== undefined && !Array.isArray(shape.promptGuidelines)) problems.push("promptGuidelines is not an array");
  if (typeof shape?.execute !== "function") problems.push("execute is not a function");
  if (problems.length > 0) {
    throw new Error(
      `grep-v1: unexpected native grep tool shape (${problems.join("; ")}); ` +
        "the installed Pi grep definition changed — review the GXP snapshot before running",
    );
  }
}

/**
 * Verify an effective catalog: exactly `A_CATALOG_ORDER`, one grep, find and ls
 * present, no search/rewrite. Throws naming the first violation.
 */
export function assertGrepV1CatalogOrder(names: readonly string[]): void {
  const seen = new Set<string>();
  for (const name of names) {
    if (name === "search" || name === "rewrite") {
      throw new Error(`grep-v1 catalog: absent tool ${name} must not be registered in the GR layer`);
    }
    if (seen.has(name)) {
      throw new Error(`grep-v1 catalog: tool ${name} is registered more than once`);
    }
    seen.add(name);
  }
  const expected = [...A_CATALOG_ORDER];
  if (names.length !== expected.length || !expected.every((name, index) => names[index] === name)) {
    throw new Error(
      `grep-v1 catalog: expected [${expected.join(", ")}], got [${names.join(", ")}]`,
    );
  }
}

/**
 * The A-subsequence of a host registry listing must be exactly `A_CATALOG_ORDER`
 * when every A name is present, with exactly one grep and no search/rewrite entry
 * owned by this layer. Used at `before_agent_start`, where the host may also list
 * tools this layer does not own.
 */
function verifyHostCatalog(names: readonly string[]): void {
  const aNames = names.filter((name) => (A_CATALOG_ORDER as readonly string[]).includes(name));
  if (aNames.filter((name) => name === "grep").length !== 1) {
    throw new Error("grep-v1 catalog: expected exactly one grep owner in the host registry");
  }
  if (names.includes("search") || names.includes("rewrite")) {
    throw new Error("grep-v1 catalog: search/rewrite must not be registered in the GR layer");
  }
  if (aNames.length === A_CATALOG_ORDER.length) {
    assertGrepV1CatalogOrder(aNames);
  } else if (!aNames.includes("find") || !aNames.includes("ls")) {
    throw new Error("grep-v1 catalog: find and ls must stay registered during the GR test");
  }
}

/** Read and validate the variant selection; missing/pending selections fail loudly. */
export function selectGrepV1Variant(selected: string | undefined): GrepV1ArmId {
  if (selected === undefined || selected.length === 0) {
    throw new Error(
      `grep-v1: no variant selected; set ${GREP_V1_ENV} to GR0 or GR1 before registration ` +
        "(the extension is loaded only through the GR0/GR1 arms)",
    );
  }
  if ((GREP_V1_IMPLEMENTED_ARMS as readonly string[]).includes(selected)) {
    return selected as GrepV1ArmId;
  }
  const pending = GXP_GREP_PENDING_ARMS.find((candidate) => candidate.id === selected);
  throw new Error(
    pending !== undefined
      ? `grep-v1: variant ${selected} is pending (${pending.reason}); it is not registered in this slice`
      : `grep-v1: unknown variant ${selected}; implemented variants are ${GREP_V1_IMPLEMENTED_ARMS.join(", ")}`,
  );
}

export interface GrepV1ToolHandle {
  readonly variant: GrepV1ArmId;
  readonly tool: ToolDefinition;
  /** Native delegations performed by this instance (GR0: exactly one per call). */
  delegations(): number;
}

export interface GrepV1Deps {
  /** GR1 composition seam; defaults to the bench provider composition. */
  readonly grepReplacement?: GrepReplacementDeps;
  /** GR0 seam for tests: build the native definition for a cwd. */
  readonly createNativeGrep?: (cwd: string) => ToolDefinition;
}

/** Bench composition for GR1's product factory (documented SI/L1S-style confound). */
function defaultGrepReplacementDeps(): GrepReplacementDeps {
  return {
    resolveWorkspace: defaultResolveWorkspace,
    providers: () => defaultSearchProviders(),
    allowedTools: () => [...A_CATALOG_ORDER],
  };
}

/**
 * Build the single-instance grep tool for one variant. State (variant, role of
 * the tool, delegation counter) lives in the returned handle's closure.
 */
export function createGrepV1ToolHandle(variant: GrepV1ArmId, deps: GrepV1Deps = {}): GrepV1ToolHandle {
  const createNative = deps.createNativeGrep ?? ((cwd: string) => createGrepToolDefinition(cwd) as unknown as ToolDefinition);
  // Shape gate at construction: a moved host definition fails before registration.
  assertNativeGrepShape(createNative(process.cwd()));

  let delegations = 0;

  if (variant === "GR1") {
    const tool = createGrepReplacementTool(deps.grepReplacement ?? defaultGrepReplacementDeps()) as unknown as ToolDefinition;
    assertNativeGrepShape(tool);
    return {
      variant,
      tool: {
        ...tool,
        execute: async (...args: Parameters<ToolDefinition["execute"]>) => {
          delegations += 1;
          return tool.execute(...args);
        },
      } as ToolDefinition,
      delegations: () => delegations,
    };
  }

  // GR0: exact wrapper. Metadata/schema are the native definition's own (spread
  // copies the references); execute delegates once with the call's cwd and
  // returns the native promise unwrapped (result, events, errors, abort).
  const base = createNative(process.cwd());
  const tool: ToolDefinition = {
    ...base,
    execute: (toolCallId, params, signal, onUpdate, ctx) => {
      delegations += 1;
      const native = createNative(cwdOf(ctx) ?? process.cwd());
      assertNativeGrepShape(native);
      return native.execute(toolCallId, params, signal, onUpdate, ctx);
    },
  } as ToolDefinition;
  return { variant, tool, delegations: () => delegations };
}

/** The tool for one variant, without the handle (extension/test convenience). */
export function createGrepV1Tool(variant: GrepV1ArmId, deps: GrepV1Deps = {}): ToolDefinition {
  return createGrepV1ToolHandle(variant, deps).tool;
}

export function grepV1Extension(pi: ExtensionAPI): void {
  // Selection reads the cell env once, at load, before any registration.
  const variant = selectGrepV1Variant(process.env[GREP_V1_ENV]);
  const handle = createGrepV1ToolHandle(variant);
  pi.registerTool(handle.tool);
  pi.on("before_agent_start", () => {
    const getAllTools = (pi as { getAllTools?: () => readonly { readonly name: string }[] }).getAllTools;
    if (typeof getAllTools === "function") {
      verifyHostCatalog(getAllTools.call(pi).map((tool) => tool.name));
    }
    return undefined;
  });
}

export default grepV1Extension;
