/**
 * Arm EX's conditional worked-example section: one compact system-prompt section emitted in
 * `before_agent_start` only while the unified `search` tool is active.
 *
 * The section is written through the host's documented mutable `systemPromptOptions.sections` map,
 * carries fixed bytes on every turn so the prompt cache holds, and adds no tool, schema or prompt
 * file. With `search` absent the handler leaves unrelated sections intact and removes only its own
 * key, so arms that do not expose `search` are unaffected.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { SEARCH_TOOL_NAME } from "./unified-search.ts";

export const MODE_EXAMPLES_SECTION_KEY = "search_mode_examples";

export const MODE_EXAMPLES_TEXT = `- callers: search({mode:"callers",query:"refreshSession"}) => Caller: src/a.ts:3-5 — f → refreshSession
- impact: search({mode:"impact",query:"refreshSession"}) => Caller: src/a.ts:3-5 — f → refreshSession
- flow: search({mode:"flow",query:"a"}) => Dependency: src/b.ts:8-9 — h → g
- related: search({mode:"related",query:"refreshSession"}) => Primary implementation: src/session.ts:4-8 — refreshSession + Caller/Test lines
- symbol: search({mode:"symbol",query:"refreshSession"}) => Primary implementation: src/session.ts:4-8 — refreshSession
- text: search({mode:"text",pattern:"maxRetries = 5"}) => src/config.ts:12:maxRetries = 5
Rules:
- Call search once for who-calls/impact/flow/context; do not split callers/impact/flow into shell greps.
- Use search mode text only for literal or regex patterns; verify the answer matches the requested output (complete set, sorted paths).`;

export function modeExamplesExtension(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    if (!options.selectedTools.includes(SEARCH_TOOL_NAME)) {
      delete options.sections[MODE_EXAMPLES_SECTION_KEY];
      return undefined;
    }
    options.sections[MODE_EXAMPLES_SECTION_KEY] = MODE_EXAMPLES_TEXT;
    return undefined;
  });
}

export default modeExamplesExtension;
