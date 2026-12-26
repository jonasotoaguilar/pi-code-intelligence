/**
 * Minimal hidden `find` definition (context-engine roadmap T7 catalog consolidation).
 *
 * Same-name registration under the ADR-0012 replacement gate with `exposure: "hidden"`: the
 * pinned host (1.10.0) excludes hidden tools from the active/direct declarations and from the
 * Code Mode callable catalog, so `find` disappears from every model-facing surface while this
 * definition stays registered (and keeps delegating to the host's own find factory per call).
 * No enrichment, no new schema: parameters, renderers and results are the host's own.
 */

import {
  createFindToolDefinition,
  type ExtensionAPI,
  type FindToolDetails,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import { cwdOf } from "./session-context.ts";

export const FIND_HIDDEN_TOOL_NAME = "find";

/** The host's own definition, read once for the parts that must not diverge. */
const nativeFind = createFindToolDefinition(process.cwd());

type FindDefinition = ToolDefinition<typeof nativeFind.parameters, FindToolDetails | undefined>;

export function createHiddenFindTool(): FindDefinition {
  const execute: FindDefinition["execute"] = async (toolCallId, params, signal, onUpdate, ctx) => {
    const native = createFindToolDefinition(cwdOf(ctx) ?? process.cwd());
    return await native.execute(toolCallId, { ...params }, signal, onUpdate, ctx);
  };
  return {
    ...nativeFind,
    exposure: "hidden",
    execute,
  } as FindDefinition;
}

/** Registers the tool; the composition decides whether the mode and the gate allow it. */
export function registerHiddenFindTool(
  pi: Pick<ExtensionAPI, "registerTool">,
): { registered: boolean } {
  pi.registerTool(createHiddenFindTool());
  return { registered: true };
}
