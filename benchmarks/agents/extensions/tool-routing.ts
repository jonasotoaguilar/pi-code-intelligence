/**
 * Bench-only general Context Engine tool-routing guidance. One compact, byte-stable system section
 * is emitted in `before_agent_start` only while `search` is selected. It maps the usual
 * exploration/implementation/verification decisions to the production tools so a test can tell
 * whether general guidance (rather than a project-specific patch) improves tool use and context
 * economy. Production `lib/` is untouched.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const TOOL_ROUTING_SECTION_KEY = "tool_routing_guidance";

export const TOOL_ROUTING_TEXT = `Context Engine rule: exploration is gathering the minimal necessary context for the task.
- Source exploration: use search (the Context Engine), NOT bash cat/grep/rg/sed/find/ls/awk. Bash stays for builds, tests, git status/branch/diff, and scripts.
- search: name the evidence you need. Definition, callers/importers, tests, impact, flow or related: one query per anchor; combine same-anchor asks. Distinct anchors: independent calls in one turn. Sets: output_mode files_with_matches/count; omit bodies (context only when needed); use scope/include/exclude and limit/offset; never loop search per package in codemode. Trust Stop complete-within-scope with no Limits/Unresolved: stop. Partial: obey the named limit once, narrow/page once; never re-grep. Empty is not proof of absence.
- read: use reads[] for several ranges, and outline/symbol/section/key before full files. Read only ranges not already shown verified; never re-read delivered content.
- edit: use edit for source changes; files[] for multi-file, replace_all at the file-item level, range/symbol for blocks. Use rewrite preview then apply for scoped multi-file literal/AST rewrites. Never sed/python/cat edits via bash.
- verify: run the focused test/command while iterating, the full suite once at the end (bash stays for commands). If a search scope was complete, do not re-enumerate it.`;

export function toolRoutingExtension(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    if (!options.selectedTools.includes("search")) {
      delete options.sections[TOOL_ROUTING_SECTION_KEY];
      return undefined;
    }
    options.sections[TOOL_ROUTING_SECTION_KEY] = TOOL_ROUTING_TEXT;
    return undefined;
  });
}

export default toolRoutingExtension;
