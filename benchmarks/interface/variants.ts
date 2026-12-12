/**
 * The interface variants this package can actually ship, as data (BENCHMARKS §3 `I0`–`I6`).
 *
 * A variant exists here only when the seam that applies it was **observed working** on the pinned
 * host, so the plan can refuse the rest instead of quietly running them as `I0`. The seams are the
 * ones [ADR-0012](../../docs/adrs/0012-same-name-replacement.md) §4 records:
 *
 * - `prepareLoadout` rewrites the model-facing **description** of any declared tool, including one
 *   the hook does not own, and cannot change a parameter schema. That is `I1`.
 * - Nothing else in this package reaches the model-facing interface without owning the tool
 *   definition (replacement), which changes execution as well as the interface.
 *
 * `I2`–`I6` therefore carry a refusal instead of an application. `evaluateInterfaceLaunch` refuses
 * a plan that names one, and `runner.ts` never degrades a refused variant to `I0`: an interface
 * microbench whose "variant" silently equals the baseline measures nothing.
 */

export type InterfaceVariantId = "I0" | "I1" | "I2" | "I3" | "I4" | "I5" | "I6";

/** One tool declaration as the host sent it to the model. */
export interface DeclaredTool {
  readonly name: string;
  readonly description: string;
}

/**
 * How a variant is applied to a host launch.
 *
 * `none` is the native baseline. `description-rewrite` loads one benchmark-only extension whose
 * `prepareLoadout` hook rewrites the descriptions below; the extension also hides the tool it owns,
 * so the model sees the native tool set with different words and nothing else.
 */
export type VariantApplication =
  | { readonly kind: "none"; readonly summary: string }
  | {
      readonly kind: "description-rewrite";
      /** Repository-relative extension entry point, loaded with `-e`. */
      readonly extension: string;
      /** The tool the extension owns so its hook runs; it is hidden from the model. */
      readonly probeTool: string;
      readonly rewrites: Readonly<Record<string, string>>;
    };

export interface InterfaceVariant {
  readonly id: InterfaceVariantId;
  readonly title: string;
  readonly summary: string;
  /** Present when this variant is runnable; absent when it is refused. */
  readonly application?: VariantApplication;
  /** Why this variant cannot run here. Absent for a runnable variant. */
  readonly refusal?: string;
}

/** The tool and the descriptions `I1` rewrites; the schema and the execution stay the host's. */
export const DESCRIPTION_REWRITES: Readonly<Record<string, string>> = {
  read: [
    "Read a text file whose path you already have.",
    "Use `offset`/`limit` to read a range; read the whole file only when you need it whole.",
    "Use grep to find where a symbol or string lives, and find to search by file name.",
  ].join(" "),
  grep: [
    "Search file contents for a pattern and get matching lines with `path:line`.",
    "Use it to locate a symbol, literal or config string anywhere in the repository.",
    "Use find to search by file name, and read once you know the file.",
  ].join(" "),
};

/** The name the description extension owns; it is hidden, so the model never sees it. */
export const DESCRIPTION_PROBE_TOOL = "interface_descriptions";

/**
 * The host's native tools, held constant across every variant: the same surface, so a score
 * difference belongs to the variant and not to a different tool set. `benchmarks/agents/arms.ts`
 * keeps the same list privately; this bench cannot import it without editing a surface it does not
 * own, and the interface surface is this bench's own decision anyway.
 */
export const NATIVE_INTERFACE_TOOLS = ["read", "write", "edit", "bash", "find", "grep", "ls"] as const;

export const DESCRIPTION_EXTENSION = "benchmarks/interface/extensions/interface-descriptions.ts";

export const VARIANTS: readonly InterfaceVariant[] = [
  {
    id: "I0",
    title: "native",
    summary: "Native Pi: the host's own descriptions, schemas and output. The baseline.",
    application: {
      kind: "none",
      summary: "no extension is loaded and no declaration is touched",
    },
  },
  {
    id: "I1",
    title: "description",
    summary:
      "Native schema and output; only the model-facing descriptions of `read` and `grep` are rewritten to state the job and when not to use them.",
    application: {
      kind: "description-rewrite",
      extension: DESCRIPTION_EXTENSION,
      probeTool: DESCRIPTION_PROBE_TOOL,
      rewrites: DESCRIPTION_REWRITES,
    },
  },
  {
    id: "I2",
    title: "schema",
    summary: "Schema simplification.",
    refusal:
      "no seam simplifies a native tool's schema: `prepareLoadout` carries descriptions and hidden declarations only (ADR-0012 §4). Owning the name (replacement) would give this package the schema, but it replaces the execution too, so it is not an interface-only variant.",
  },
  {
    id: "I3",
    title: "compact-output",
    summary: "Compact tool output.",
    refusal:
      "the seam exists (`tool_result` may replace content, ADR-0012 §4) but this slice does not build it: a third variant is another 20 cells, which does not fit the approved attempt cap (S2), so it needs its own run instead of sharing this plan.",
  },
  {
    id: "I4",
    title: "semantic-delta",
    summary: "Semantic delta output.",
    refusal:
      "an observed result hook sees one call at a time, so a delta needs a remembered baseline per call site and a decision about what counts as unchanged; that measurement is not settled here, and a delta scored without it would grade the renderer rather than the interface.",
  },
  {
    id: "I5",
    title: "adaptive-output",
    summary: "Adaptive output format.",
    refusal:
      "no observed seam lets a benchmark extension choose the rendering per call without owning the tool definition, which changes execution as well as the interface (ADR-0012 §4).",
  },
  {
    id: "I6",
    title: "model-profile",
    summary: "Model-specific profile.",
    refusal:
      "the bench holds one model constant across cells, so a per-model profile has nothing to vary within a plan; it needs several models in one approved run, which this envelope does not fund.",
  },
];

/** The variants a plan may actually run. */
export const RUNNABLE_VARIANTS: readonly InterfaceVariant[] = VARIANTS.filter(
  (variant) => variant.application !== undefined,
);

export function variantById(id: string): InterfaceVariant {
  const variant = VARIANTS.find((candidate) => candidate.id === id);
  if (variant === undefined) {
    throw new Error(`unknown interface variant ${id}`);
  }
  return variant;
}

/** Extra launch arguments a variant needs: `-e` entry points and tools to make active. */
export interface VariantLaunch {
  readonly extensions: readonly string[];
  readonly tools: readonly string[];
}

export function variantLaunch(variant: InterfaceVariant, packageRoot: string): VariantLaunch {
  const application = variant.application;
  if (application === undefined) {
    throw new Error(`variant ${variant.id} is refused and cannot be launched: ${variant.refusal ?? ""}`);
  }
  if (application.kind === "none") {
    return { extensions: [], tools: [] };
  }
  return {
    extensions: [`${packageRoot}/${application.extension}`],
    // The probe tool is deliberately NOT added to the `--tools` allowlist: an explicit allowlist
    // entry declares the tool to the model and wins over the variant's own `hiddenDeclarations`,
    // which is what made every I1 cell refuse itself in the first recorded run. The extension is
    // loaded with `-e` regardless, so its `prepareLoadout` hook still runs, and
    // `verifyVariantApplication` confirms from the transport that the probe never reached the model.
    tools: [],
  };
}

export interface VariantApplicationCheck {
  readonly applied: boolean;
  /** What was observed, in one line, so a refused cell says why. */
  readonly evidence: string;
}

/**
 * Whether the host really applied the variant, read from the tool declarations the transport
 * received. A variant that could not be confirmed is reported as not applied, never assumed: the
 * runner records that cell as `variant-not-applied` instead of scoring it as `I0`.
 */
export function verifyVariantApplication(
  variant: InterfaceVariant,
  declared: readonly DeclaredTool[],
): VariantApplicationCheck {
  const application = variant.application;
  if (application === undefined) {
    return { applied: false, evidence: `variant ${variant.id} is refused: ${variant.refusal ?? ""}` };
  }
  if (application.kind === "none") {
    return { applied: true, evidence: "native: no variant extension was loaded" };
  }
  if (declared.length === 0) {
    return {
      applied: false,
      evidence: "the host declared no tools, so the rewritten descriptions cannot be confirmed",
    };
  }
  const hidden = declared.find((tool) => tool.name === application.probeTool);
  if (hidden !== undefined) {
    return {
      applied: false,
      evidence: `the probe tool \`${hidden.name}\` was declared to the model; the extension did not hide it`,
    };
  }
  const mismatches: string[] = [];
  for (const [name, expected] of Object.entries(application.rewrites)) {
    const tool = declared.find((candidate) => candidate.name === name);
    if (tool === undefined) {
      mismatches.push(`\`${name}\` was not declared`);
      continue;
    }
    if (tool.description !== expected) {
      mismatches.push(`\`${name}\` kept its own description`);
    }
  }
  const rewritten = Object.keys(application.rewrites).join(", ");
  return mismatches.length === 0
    ? { applied: true, evidence: `the declaration carries the rewritten descriptions of ${rewritten}` }
    : { applied: false, evidence: `the declarations do not carry the variant: ${mismatches.join("; ")}` };
}
