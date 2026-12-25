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
- search is the primary exploration tool (definitions, callers, imports, tests, impact, flow, related, paths, text); no bash cat/grep/rg/sed/find/ls for source; bash stays for builds/tests/git/scripts.
- python/sed edits: edit({path,edits:[...]}) per known file (text {oldText,newText,replace_all?}, lines {range,content}, symbol {symbol,part,content}); rewrite preview then {planRef} for multi-file/AST/unknown.
- search shapes: one call per anchor; regex:true whenever the query contains |, groups or \\ escapes (otherwise it is literal); sets use files_with_matches or count; inventory/sets use one search with regex/include/context directly instead of find/cat loops; context only for bodies; no per-package loops. Trust Stop complete-within-scope and stop; partial obey limit once; never re-grep; empty is not absence.
- read: path + reads[] (ranges, outline:true, symbol, section/key items); one file per call; never re-read delivered output.
- edit replaces oldText: keep the anchor in newText when inserting; rename/multi-file literal: rewrite preview directly (no pre-search/ls), apply {planRef}, verify once with the project test command.
- verify: focused tests while iterating, full suite once; bash for commands.`;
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
