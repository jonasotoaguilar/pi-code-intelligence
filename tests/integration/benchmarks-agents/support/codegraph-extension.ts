/**
 * Stand-in for arm B's external conventional CodeGraph extension, used only by the pilot tests.
 *
 * It registers exactly the three tool names the arm declares, so the tests can prove that a
 * correctly registered extension keeps arm B valid while a `--tools` entry alone does not.
 */

import Type from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { CONVENTIONAL_CODEGRAPH_TOOLS } from "../../../../benchmarks/agents/arms.ts";

export default function codegraphStandInExtension(pi: ExtensionAPI): void {
  for (const name of CONVENTIONAL_CODEGRAPH_TOOLS) {
    pi.registerTool({
      name,
      label: `Stand-in ${name}`,
      description: "Test stand-in for the external conventional CodeGraph tools.",
      parameters: Type.Object({ query: Type.Optional(Type.String()) }),
      async execute() {
        return { content: [{ type: "text", text: `stand-in:${name}` }], details: {} };
      },
    });
  }
}
