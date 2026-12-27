/**
 * Benchmark-only textual overrides for the discovery-v1 arms (T25, S64/S66-C0).
 *
 * Mechanism, chosen because every existing seam already proves it against the real host and no
 * product default has to move:
 *
 * - `promptSnippet` / `promptGuidelines` / system sections are rewritten through the host's
 *   mutable `systemPromptOptions` in `before_agent_start` — the seam arm DS
 *   (`deepseek-controls.ts`), arm V (`workflow-contract.ts`) and COG (`codemode-guidance.ts`)
 *   already use. The production tool registrations (and their handlers/deps) stay exactly as the
 *   arm's own layer composes them; only the words the model reads change.
 * - `description` is rewritten through a hidden carrier tool's `prepareLoadout` hook — the only
 *   seam that reaches another declared tool's model-facing description (ADR-0012 §4; the
 *   interface benchmark's `interface-descriptions.ts` variant proves it against the pinned host).
 *   The carrier registers only for variants that change a description, must be allowlisted for
 *   its hook to be collected, and hides its own declaration in the same hook, so the visible tool
 *   list is unchanged.
 *
 * The variant is selected by the arm's `cellEnv` (`PI_DISCOVERY_V1_VARIANT`); each arm loads this
 * one extension file and names its catalogue id. The alternative — suppressing the production
 * registration and re-registering a same-name tool around the real factory (arm SI's pattern) —
 * would swap the product's keeper/telemetry/delivered composition for the bench pipeline and
 * confound the text being measured, so it is not used here. No `contracts/config.ts` knob is
 * added: the seams above already express every field these arms change, and the schema/limit
 * step of L1S (which neither seam can reach) is reported pending instead of approximated.
 *
 * Every literal comes from `../variants/discovery-v1.ts`; nothing is re-typed here.
 */

import { writeFileSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import Type from "typebox";

import {
  CM_GUIDELINE,
  D_EDIT_GUIDELINE,
  D_READ_GUIDELINE,
  LE_GUIDELINE,
  LP2_GUIDELINE,
  P_GUIDELINE,
  SBSG_GUIDELINE,
  SEARCH_V1,
} from "../variants/discovery-v1.ts";
import { CODEMODE_GUIDANCE_SECTION_KEY } from "./codemode-guidance.ts";

/** Cell-env key that selects the catalogue variant this extension applies. */
export const DISCOVERY_V1_ENV = "PI_DISCOVERY_V1_VARIANT";

/**
 * Where this extension records the host's own hidden-declaration set for the cell.
 *
 * The host contract (ADR-0012 \u00a74, interface benchmark \u00a76): a `hiddenDeclarations` name stays in
 * the transcript's system message by contract and is removed only from the request the model
 * receives, so a transcript-only reader cannot tell "hidden" from "declared". The set the host
 * actually hid is on `systemPromptOptions.hiddenTools` at `before_agent_start`; this extension
 * writes it (host-evidenced, never arm-asserted) to the runner-named file in the cell's agent
 * directory, and the runner subtracts exactly that set before judging declared tools. Absent
 * evidence hides nothing, so a carrier the host failed to hide still aborts the cell.
 */
export const DISCOVERY_V1_HIDDEN_OUT_ENV = "PI_DISCOVERY_V1_HIDDEN_OUT";

/** File name inside the cell's isolated agent directory (see {@link DISCOVERY_V1_HIDDEN_OUT_ENV}). */
export const DISCOVERY_V1_HIDDEN_FILE = "discovery-v1-hidden.json";

/** The hidden carrier whose `prepareLoadout` hook rewrites declared descriptions. */
export const DISCOVERY_V1_CARRIER_TOOL = "discovery_v1_probe";

/** The textual surface one variant overrides; absent fields keep the production words. */
export interface DiscoveryTextOverrides {
  readonly snippets?: Readonly<Record<string, string>>;
  readonly guidelines?: Readonly<Record<string, readonly string[]>>;
  readonly descriptions?: Readonly<Record<string, string>>;
  /** Text for the shared `codemode_guidance` section key (CM replaces COG's section). */
  readonly codemodeGuidance?: string;
}

const SEARCH_V1_TEXT = {
  snippets: { search: SEARCH_V1.promptSnippet },
  descriptions: { search: SEARCH_V1.description },
} as const;

/**
 * The overrides per catalogue id. L1S/LN/LR/LPR/G0-G2/I/IL are absent on purpose: their schema,
 * rename, renderer, observation or new-tool behaviour cannot be expressed through these seams
 * (see the module note), so those arms stay pending rather than being approximated.
 */
const OVERRIDES_BY_ID: Readonly<Record<string, DiscoveryTextOverrides>> = {
  SP: { guidelines: { search: [P_GUIDELINE] } },
  L0S: {},
  LD: { ...SEARCH_V1_TEXT },
  LG: { ...SEARCH_V1_TEXT, guidelines: { search: [] } },
  LP: { ...SEARCH_V1_TEXT, guidelines: { search: [P_GUIDELINE] } },
  LE: { ...SEARCH_V1_TEXT, guidelines: { search: [LE_GUIDELINE] } },
  LP2: { ...SEARCH_V1_TEXT, guidelines: { search: [LP2_GUIDELINE] } },
  CM: { codemodeGuidance: CM_GUIDELINE },
  RE: {},
  DR: { guidelines: { read: [D_READ_GUIDELINE] } },
  DE: { guidelines: { edit: [D_EDIT_GUIDELINE] } },
  // Catalogue id D (combined guides) is occupied by the historical explore arm; DG carries it.
  DG: { guidelines: { read: [D_READ_GUIDELINE], edit: [D_EDIT_GUIDELINE] } },
  SEDG: { guidelines: { edit: [D_EDIT_GUIDELINE] } },
  SBSG: { guidelines: { bash: [SBSG_GUIDELINE] } },
  E0: {},
};

/** The overrides for a catalogue id, or `undefined` when the id is not a textual variant. */
export function discoveryOverridesFor(id: string | undefined): DiscoveryTextOverrides | undefined {
  return id === undefined ? undefined : OVERRIDES_BY_ID[id];
}

/** What the `before_agent_start` mutation is allowed to touch on the host's options object. */
export interface DiscoveryPromptOptions {
  sections: Record<string, string>;
  selectedTools: string[];
  toolSnippets: Record<string, string>;
  toolGuidelines: Record<string, string[]>;
  /** Host-computed declarations this request leaves out (read-only here; see the evidence note). */
  hiddenTools?: readonly string[];
}

/**
 * Records the host's hidden-declaration set where the runner named it, in the tool-owner
 * recorder's shape: written at `before_agent_start` (before the first system message the
 * runner judges), failure swallowed so a recorder that cannot write leaves the cell
 * undecided -- which for a carrier arm means the declared-tools check still aborts.
 */
function writeHiddenEvidence(options: DiscoveryPromptOptions): void {
  const target = process.env[DISCOVERY_V1_HIDDEN_OUT_ENV];
  if (target === undefined || target.length === 0) {
    return;
  }
  try {
    writeFileSync(
      target,
      `${JSON.stringify({ variant: process.env[DISCOVERY_V1_ENV] ?? null, hiddenTools: [...(options.hiddenTools ?? [])] })}\n`,
    );
  } catch {
    // A recorder that fails must leave the cell unchanged: absence of evidence hides nothing.
  }
}

/**
 * Apply one variant's snippet/guideline/section overrides to the host's prompt options.
 * Only tools the model can actually see are touched, and the arrays are replaced (not appended
 * to), because these variants substitute text rather than add to it.
 */
export function applyDiscoveryOverrides(overrides: DiscoveryTextOverrides, options: DiscoveryPromptOptions): void {
  const active = new Set(options.selectedTools);
  for (const [tool, snippet] of Object.entries(overrides.snippets ?? {})) {
    if (active.has(tool)) options.toolSnippets[tool] = snippet;
  }
  for (const [tool, guidelines] of Object.entries(overrides.guidelines ?? {})) {
    if (active.has(tool)) options.toolGuidelines[tool] = [...guidelines];
  }
  if (overrides.codemodeGuidance !== undefined && active.has("codemode")) {
    options.sections[CODEMODE_GUIDANCE_SECTION_KEY] = overrides.codemodeGuidance;
  }
}

/** The hidden carrier tool: collects the host's `prepareLoadout` hooks and hides itself. */
export function createDiscoveryCarrierTool(overrides: DiscoveryTextOverrides): {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly parameters: ReturnType<typeof Type.Object>;
  prepareLoadout(): { descriptions: Record<string, string>; hiddenDeclarations: readonly string[] };
  execute(): Promise<{ content: [{ type: "text"; text: string }]; details: Record<string, never> }>;
} {
  return {
    name: DISCOVERY_V1_CARRIER_TOOL,
    label: "Discovery variant probe",
    description:
      "Owns no product name; it exists so its prepareLoadout hook can rewrite a declared " +
      "description. It declares itself hidden, so the model never sees it.",
    parameters: Type.Object({}),
    prepareLoadout() {
      return {
        descriptions: { ...(overrides.descriptions ?? {}) },
        hiddenDeclarations: [DISCOVERY_V1_CARRIER_TOOL],
      };
    },
    async execute() {
      return { content: [{ type: "text" as const, text: "discovery variant probe" }], details: {} };
    },
  };
}

export function discoveryExtension(pi: ExtensionAPI): void {
  const overrides = discoveryOverridesFor(process.env[DISCOVERY_V1_ENV]);
  if (overrides === undefined) return;
  pi.on("before_agent_start", (event) => {
    applyDiscoveryOverrides(overrides, event.systemPromptOptions);
    writeHiddenEvidence(event.systemPromptOptions);
    return undefined;
  });
  if (overrides.descriptions !== undefined && Object.keys(overrides.descriptions).length > 0) {
    pi.registerTool(createDiscoveryCarrierTool(overrides));
  }
}

export default discoveryExtension;
