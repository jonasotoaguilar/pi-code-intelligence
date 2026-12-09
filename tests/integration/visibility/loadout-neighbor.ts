/**
 * A second extension for the SPIKE-05b loadout probe: it owns one tool of its own and uses that
 * tool's `prepareLoadout` hook to change what the model is told about a tool it does *not* own.
 *
 * This is the seam that would avoid same-name replacement entirely if it were enough for A02:
 * `prepareLoadout` is the only extension surface that reaches another tool's model-facing
 * declaration. Its contract is `ToolLoadoutChanges` (`descriptions`, `hiddenDeclarations`), so
 * this extension also returns a `parameters` change — a field the contract does not declare — to
 * observe that the host reads only the two declared fields.
 *
 * Environment:
 * - `PI_VIS_META_TOOL`: the tool name to address (default `read`);
 * - `PI_VIS_META_DESCRIPTION`: the description to give it in the next request;
 * - `PI_VIS_META_HIDE`: a name to add to `hiddenDeclarations`.
 */

import Type from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const META_TOOL_ENV = "PI_VIS_META_TOOL";
export const META_DESCRIPTION_ENV = "PI_VIS_META_DESCRIPTION";
export const META_HIDE_ENV = "PI_VIS_META_HIDE";

/** The name this extension owns; it is never a native tool name. */
export const META_TOOL_NAME = "probe_metadata";

export default function loadoutNeighbor(pi: ExtensionAPI): void {
  const target = process.env[META_TOOL_ENV] ?? "read";
  const description = process.env[META_DESCRIPTION_ENV];
  const hide = process.env[META_HIDE_ENV];

  pi.registerTool({
    name: META_TOOL_NAME,
    label: "Loadout metadata probe",
    description: "Owns no native name; it exists so its prepareLoadout hook runs.",
    parameters: Type.Object({}),
    prepareLoadout() {
      const changes: Record<string, unknown> = {};
      if (description !== undefined && description.length > 0) {
        changes["descriptions"] = { [target]: description };
      }
      if (hide !== undefined && hide.length > 0) {
        changes["hiddenDeclarations"] = [hide];
      }
      // Not part of `ToolLoadoutChanges`: this is the observation, so a cast is deliberate.
      changes["parameters"] = { [target]: Type.Object({ path: Type.String(), section: Type.String() }) };
      return changes as { descriptions?: Record<string, string>; hiddenDeclarations?: string[] };
    },
    async execute() {
      return { content: [{ type: "text" as const, text: "META_TOOL_ANSWER" }], details: {} };
    },
  });
}
