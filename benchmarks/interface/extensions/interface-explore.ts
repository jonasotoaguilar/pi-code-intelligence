/**
 * A benchmark-only Pi extension for surface variant `P2`: one added tool, declared through the
 * prompt channels S7 keeps — its `description`, one `promptSnippet`, and at most three
 * `promptGuidelines` bullets, each naming the tool.
 *
 * It exists to make "does a tool name, a description or a guideline move the first choice"
 * measurable without a model: `benchmarks/interface/capture.ts` records the declaration the request
 * carries, and `surface.ts` scores it. Nothing here is product code, and the name it registers is
 * never reused by a native tool (S6).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import Type from "typebox";

import { EXPLORE_SURFACE, EXPLORE_SURFACE_TOOL } from "../surface.ts";

export default function interfaceExplore(pi: ExtensionAPI): void {
  pi.registerTool({
    name: EXPLORE_SURFACE_TOOL,
    label: "Explore (surface probe)",
    description: EXPLORE_SURFACE.description,
    promptSnippet: EXPLORE_SURFACE.promptSnippet,
    promptGuidelines: [...EXPLORE_SURFACE.promptGuidelines],
    parameters: Type.Object({ query: Type.String({ description: "The structural question" }) }),
    async execute() {
      return {
        content: [{ type: "text" as const, text: "the interface surface probe never executes this tool" }],
      };
    },
  });
}
