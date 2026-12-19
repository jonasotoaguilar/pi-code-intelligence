/**
 * T4: the model-facing description of the tools that stay native.
 *
 * The host's own snippet tells the model to use `bash` for `ls`, `grep` and `find` ("Execute bash
 * commands (ls, grep, find, etc.)"), so `bash` is what it reaches for and the tools that answer with
 * structure stay unused. The counterweight that is honest at the text level is a declaration that
 * says what each tool is actually for, and the only seam that reaches another tool's declaration is
 * `prepareLoadout` ([ADR-0012](../../../docs/adrs/0012-same-name-replacement.md) §4): it carries
 * `descriptions` and `hiddenDeclarations`, never parameters, never execution, so the tool that runs
 * is still the host's own.
 *
 * Three facts about this seam decide its shape here:
 *
 * - The hook runs only for a tool that is declared, so this package needs one tool of its own to
 *   carry it. That carrier is hidden in the same hook: it stays active so the hook runs, and every
 *   request leaves it out. It declares no `promptSnippet`, so it adds no `<tools>` line either.
 * - The rewrite replaces a description, it cannot append, so the host's own words are read from the
 *   loadout and kept as an exact prefix. The host's text is never copied into this package.
 * - The seam cannot reach `promptSnippet`, which is what the `<tools>` section is built from. The
 *   `bash` snippet is therefore unchanged; what changes is the declaration the model reads beside
 *   it. `contracts/TOOL_CONTRACTS.md` states that limit instead of implying otherwise.
 *
 * The `bash`, `find` and `ls` lines are unmeasured text and ship behind `features.augmentation`,
 * the arm that already annotates the native tools. With it off the arm registers no carrier of its
 * own and every hook it does reach returns none of those three, so every description they would
 * rewrite is byte-identical to the host's. The guarantee stops there, because it cannot reach a
 * tool this package owns: an owned replacement carries its own `<tools>` metadata in either arm,
 * since the arm gates a line and the registration of the fallback carrier, never a same-name
 * replacement. The `bash` line is the seam's and names no tool, so it is added whenever the arm is
 * on and `bash` is declared — there is no set it could be wrong about.
 *
 * The `edit`/`write` codemode line (S2) is not behind that arm: its only condition is that
 * `codemode` is declared in the loadout the hook sees, which is also what a late hide removes.
 * It ships under the shipped defaults because the owned `read`/`edit`/`bash` replacements already
 * carry this hook in either arm, so no fallback-carrier registration changes to deliver it. In
 * `augmented` mode with the arm off no carrier is registered at all, so no hook runs and the line
 * is simply absent there, exactly as the three lines are. No global prompt carries either line.
 * `contracts/TOOL_CONTRACTS.md` §"the loadout seam's three lines" states that split.
 *
 * The carrier is also the *last* resort. In `integration.mode: "replacement"` this package already
 * declares tools it owns (`read`, `grep`, `edit`, `bash`), and one of those carries the same hook
 * instead (see {@link withDescriptionLoadout}), so the common configuration names no extra tool and
 * needs no extra entry in the host's tool selection. This registered carrier exists for the session
 * that owns nothing, which is the default `augmented` mode.
 */

import type { ExtensionAPI, ToolDefinition, ToolLoadout, ToolLoadoutChanges } from "@earendil-works/pi-coding-agent";
import Type from "typebox";

import { loadoutDescriptionChanges, type LoadoutDeclaration } from "../../../contracts/tools.ts";

/** The name this package's carrier owns. It is never a native tool's name. */
export const TOOL_DESCRIPTION_CARRIER = "surface_descriptions";

export interface ToolDescriptionLoadoutDeps {
  /** `features.augmentation`, read live so a reloaded configuration is obeyed. */
  enabled(): boolean;
}

/** The declaration list a hook may consult, reduced to the words this seam needs. */
function declaredOf(loadout: ToolLoadout): LoadoutDeclaration[] {
  return loadout.declared.map((tool) => ({ name: tool.name, description: tool.description }));
}

/** The minimum a definition needs to carry this seam: a name. */
export interface DescriptionLoadoutCarrier {
  readonly name: string;
}

/**
 * The hook itself, in the one place it is written.
 *
 * `hidden` is non-empty only for the fallback carrier: a tool with a name of its own exists for this
 * hook alone, so every request leaves it out, while a tool this package actually owns (`read`,
 * `grep`, `edit`, `bash` in replacement mode) is a real declaration and stays declared. The arm is
 * read on every call, so turning `features.augmentation` off mid-session stops the three
 * augmentation lines without unregistering anything, and it hides the fallback carrier in both
 * arms. The `edit`/`write` codemode lines are not the arm's: they appear whenever `codemode` is
 * declared (see the module note), so an arm-off hook keeps exactly those and drops the other three.
 */
function descriptionLoadoutHook(
  deps: ToolDescriptionLoadoutDeps,
  hidden: readonly string[],
): (loadout: ToolLoadout) => ToolLoadoutChanges {
  return (loadout) => {
    const carrier: ToolLoadoutChanges = hidden.length === 0 ? {} : { hiddenDeclarations: [...hidden] };
    const all = loadoutDescriptionChanges(declaredOf(loadout));
    const descriptions = deps.enabled()
      ? all
      : Object.fromEntries(Object.entries(all).filter(([name]) => name === "edit" || name === "write"));
    return Object.keys(descriptions).length === 0 ? carrier : { ...carrier, descriptions };
  };
}

/**
 * Attaches the seam to a definition this package registers itself.
 *
 * In replacement mode the session already declares `read`, `grep`, `edit` and `bash` because this
 * package owns them, and an owned name is admitted by the host's tool selection by definition — the
 * user named it. Hanging the hook on one of those is therefore both cheaper and more reliable than
 * a name of its own: no extra declaration for a configuration most installs will run, and none of
 * the inertness a tool selection can cause for a name nobody named. Every field of the definition
 * is passed through untouched, so this changes the loadout and never the tool. This is not a
 * composition point for a hook: none of this package's owned definitions has one of its own, and a
 * definition that did would have it replaced.
 */
export function withDescriptionLoadout<D extends DescriptionLoadoutCarrier>(
  definition: D,
  deps: ToolDescriptionLoadoutDeps,
): D {
  const hidden = definition.name === TOOL_DESCRIPTION_CARRIER ? [TOOL_DESCRIPTION_CARRIER] : [];
  return { ...definition, prepareLoadout: descriptionLoadoutHook(deps, hidden) } as D;
}

/**
 * The carrier definition, registered only when this package owns no other declared tool. Its hook
 * hides the name, because this name exists for the hook and for nothing else.
 */
function createToolDescriptionLoadout(deps: ToolDescriptionLoadoutDeps): ToolDefinition {
  return withDescriptionLoadout<ToolDefinition>(
    {
      name: TOOL_DESCRIPTION_CARRIER,
      label: "Tool surface descriptions",
      description: "Internal carrier for the loadout's description changes; it owns no native tool name.",
      parameters: Type.Object({}, { additionalProperties: false }),
      async execute() {
        return {
          content: [
            {
              type: "text" as const,
              text: "This tool owns no capability: it exists so the loadout can rewrite descriptions. Use the tools it describes.",
            },
          ],
          details: {},
        };
      },
    },
    deps,
  );
}

/** Registers the carrier only while the arm is on: a default install gains no byte. */
export function registerToolDescriptionLoadout(
  pi: Pick<ExtensionAPI, "registerTool">,
  deps: ToolDescriptionLoadoutDeps,
): { registered: boolean } {
  if (!deps.enabled()) {
    return { registered: false };
  }
  pi.registerTool(createToolDescriptionLoadout(deps));
  return { registered: true };
}
