/**
 * Arm DS's `deepseek-controls`: arm U's unified `search` surface with tool-local prompt metadata
 * shaped in `before_agent_start` through the host's mutable `systemPromptOptions`.
 *
 * It lists `search` first in `selectedTools`, redirects the bash tool-local snippet/guideline to
 * builds, tests, git and running programs (with the exact string the arm measures), and keeps the
 * unified search snippet/guidelines naming `search`, its modes and related context. No prompt file,
 * no custom section, no `systemPrompt` replacement and no schema or tool change; every call writes
 * the same bytes so repeated turns cannot invalidate the prompt cache.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { SEARCH_PROMPT_GUIDELINES, SEARCH_PROMPT_SNIPPET } from "./unified-search.ts";

export const DEEPSEEK_BASH_GUIDANCE =
  "Use bash for builds, tests, git and running programs; never bash grep/find/ls/cat/sed/awk for discovery — use search.";

export const DEEPSEEK_SEARCH_SNIPPET = SEARCH_PROMPT_SNIPPET;
export const DEEPSEEK_SEARCH_GUIDELINES = SEARCH_PROMPT_GUIDELINES;

function withGuidanceFirst(existing: readonly string[], guidance: string): string[] {
  return [guidance, ...existing.filter((line) => line !== guidance)];
}

export function deepseekControlsExtension(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    if (!options.selectedTools.includes("search")) {
      return undefined;
    }

    const searchIndex = options.selectedTools.indexOf("search");
    if (searchIndex > 0) {
      options.selectedTools.splice(searchIndex, 1);
      options.selectedTools.unshift("search");
    }

    options.toolSnippets.bash = DEEPSEEK_BASH_GUIDANCE;
    options.toolGuidelines.bash = withGuidanceFirst(
      options.toolGuidelines.bash ?? [],
      DEEPSEEK_BASH_GUIDANCE,
    );

    options.toolSnippets.search = DEEPSEEK_SEARCH_SNIPPET;
    options.toolGuidelines.search = [...DEEPSEEK_SEARCH_GUIDELINES];

    return undefined;
  });
}

export default deepseekControlsExtension;
