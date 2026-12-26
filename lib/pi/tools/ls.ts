/**
 * Minimal hidden `ls` definition (context-engine roadmap T7 catalog consolidation).
 *
 * Same-name registration under the ADR-0012 replacement gate with `exposure: "hidden"`: the
 * pinned host (1.10.0) excludes hidden tools from the active/direct declarations and from the
 * Code Mode callable catalog, so `ls` disappears from every model-facing surface while this
 * definition stays registered (and keeps delegating to the host's own ls factory per call).
 * No enrichment, no new schema: parameters, renderers and results are the host's own.
 */

import {
  createLsToolDefinition,
  type ExtensionAPI,
  type LsToolDetails,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import { cwdOf } from "./session-context.ts";

export const LS_HIDDEN_TOOL_NAME = "ls";

/** The host's own definition, read once for the parts that must not diverge. */
const nativeLs = createLsToolDefinition(process.cwd());

type LsDefinition = ToolDefinition<typeof nativeLs.parameters, LsToolDetails | undefined>;

export function createHiddenLsTool(): LsDefinition {
  const execute: LsDefinition["execute"] = async (toolCallId, params, signal, onUpdate, ctx) => {
    const native = createLsToolDefinition(cwdOf(ctx) ?? process.cwd());
    return await native.execute(toolCallId, { ...params }, signal, onUpdate, ctx);
  };
  return {
    ...nativeLs,
    exposure: "hidden",
    execute,
  } as LsDefinition;
}

/** Registers the tool; the composition decides whether the mode and the gate allow it. */
export function registerHiddenLsTool(
  pi: Pick<ExtensionAPI, "registerTool">,
): { registered: boolean } {
  pi.registerTool(createHiddenLsTool());
  return { registered: true };
}
