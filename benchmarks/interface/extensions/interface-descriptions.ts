/**
 * A benchmark-only Pi extension for interface variant `I1` (description rewrite).
 *
 * It owns one tool of its own — never a native name — and uses that tool's `prepareLoadout` hook to
 * rewrite what the model is told about `read` and `grep`. `prepareLoadout` is the only extension
 * seam that reaches another tool's model-facing declaration, and the host reads exactly two fields
 * from its result: `descriptions` and `hiddenDeclarations`
 * ([ADR-0012](../../../docs/adrs/0012-same-name-replacement.md) §4). The schema and the execution
 * of the rewritten tools stay the host's own, which is what makes this a description-only variant.
 *
 * The tool it owns is hidden in the same hook, so the model sees the native tool set with different
 * words and no extra tool. `benchmarks/interface/variants.ts` re-reads the declarations the
 * transport received and refuses the cell when they do not carry the rewrite.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import Type from "typebox";

import { DESCRIPTION_PROBE_TOOL, DESCRIPTION_REWRITES } from "../variants.ts";

export default function interfaceDescriptions(pi: ExtensionAPI): void {
  pi.registerTool({
    name: DESCRIPTION_PROBE_TOOL,
    label: "Interface description probe",
    description:
      "Owns no native name; it exists so its prepareLoadout hook runs. It declares itself hidden.",
    parameters: Type.Object({}),
    prepareLoadout() {
      return {
        descriptions: { ...DESCRIPTION_REWRITES },
        hiddenDeclarations: [DESCRIPTION_PROBE_TOOL],
      };
    },
    async execute() {
      return { content: [{ type: "text" as const, text: "interface description probe" }] };
    },
  });
}
