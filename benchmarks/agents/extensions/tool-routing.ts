/**
 * Bench-only general Context Engine tool-routing guidance. One compact, byte-stable system section
 * is emitted in `before_agent_start` only while `search` is selected. It maps the usual
 * exploration/implementation/verification decisions to the production tools so tests can tell
 * whether general guidance (rather than a project-specific patch) improves tool use and context
 * economy. Production `lib/` is untouched.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const TOOL_ROUTING_SECTION_KEY = "tool_routing_guidance";

export const ACTIVITY_ROUTING_LINE =
  "- Activity when it applies: for bug fixes/triage, new features/changes with possible prior work, or history/ownership/why questions, call activity_search FIRST once with task terms + paths/symbols; fix/triage: types issue/pull-request + state open + include paths; feature: open issues/PRs + commits; follow refs with activity_get; skip for direct known-file reads/edits or simple mechanical changes unless history matters; empty/unavailable is cheap; prefer over git log.";

export const TOOL_ROUTING_TEXT = `Context Engine rule: exploration is search gathering the minimal necessary context for the task.
- search is the primary exploration tool: definitions, callers/importers, tests, impact, flow, related, paths, text. Do not use bash cat/grep/rg/sed/find/ls/awk for source; bash stays for builds, tests, git status/branch/diff, scripts.
- If you reach for python/sed/awk to rename or patch files: for one/few known files use edit (files[]/replace_all); for a multi-file literal/AST rename across unknown/many files use rewrite preview then {planRef} apply. Never edit source through bash.
- search shapes: one call per unknown anchor; combine same-anchor asks; regex alternation/groups need regex:true (quotes = literal); sets use output_mode files_with_matches/count; use scope/include/exclude and limit/offset; context only for bodies; never loop search per package in codemode. Trust Stop complete-within-scope with no Limits/Unresolved: stop. Partial: obey the named limit once, narrow/page once; never re-grep. Empty is not proof of absence.
- read: reads[] for several ranges; on big/unknown files use outline:true, symbol, section or key before full files; never re-read delivered content.
- edit: files[] for multi-file; replace_all goes beside edits (top level for one file, on each files[] item in a batch), never inside edits[]; range/symbol for blocks.
- verify: focused test/command while iterating, full suite once at end (bash for commands). If a search scope was complete, do not re-enumerate it.`;

export function toolRoutingTextFor(selectedTools: readonly string[]): string {
  return selectedTools.includes("activity_search")
    ? `${TOOL_ROUTING_TEXT}\n${ACTIVITY_ROUTING_LINE}`
    : TOOL_ROUTING_TEXT;
}

export function toolRoutingExtension(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    if (!options.selectedTools.includes("search")) {
      delete options.sections[TOOL_ROUTING_SECTION_KEY];
      return undefined;
    }
    options.sections[TOOL_ROUTING_SECTION_KEY] = toolRoutingTextFor(options.selectedTools);
    return undefined;
  });
}

export default toolRoutingExtension;
