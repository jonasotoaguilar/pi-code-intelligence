/**
 * Arm SB's strict rule + bridge examples: one compact system-prompt section emitted in
 * `before_agent_start` only while the production `search` tool is selected (S base).
 *
 * This is a benchmark-only prototype of a prohibition-style rule (never bash discovery commands
 * for source exploration) plus bash→search/read equivalence examples using the production
 * parameter names (`search({query})`, `read({path, outline:true})`, `read({reads:[...]})`).
 * Production `lib/` is untouched. The section is byte-stable on every turn so the prompt cache
 * holds, is removed (only its own key) when `search` is not selected, and never returns a forced
 * `systemPrompt`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const SEARCH_STRICT_RULE_SECTION_KEY = "search_strict_rule";

export const SEARCH_STRICT_RULE_TEXT = `Strict rule: NEVER use bash cat, grep, rg, sed, find, ls or awk to explore, read or edit source — prohibited for discovery. Bash is only for builds, tests, git and running programs.
Bridge (bash -> search/read):
- grep -rn X, multi-grep exploration -> one search: search({query:"X"}) or search({query:"who calls X?"})
- definition + callers + tests for the same anchor -> ONE search: search({query:"who calls X and which tests cover X?"})
- path/glob listing (find/ls) -> search({query:"src/**/*.ts"})
- large-file cat/sed range -> read({path:"big.ts",outline:true}), then one read({reads:[{path:"big.ts",offset:10,limit:20}]})
Caveats: callers are direct edges only; tests are static candidates, not proof of coverage. Verify named gaps with read; empty does not prove absence.`;

export function searchStrictRuleExtension(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    if (!options.selectedTools.includes("search")) {
      delete options.sections[SEARCH_STRICT_RULE_SECTION_KEY];
      return undefined;
    }
    options.sections[SEARCH_STRICT_RULE_SECTION_KEY] = SEARCH_STRICT_RULE_TEXT;
    return undefined;
  });
}

export default searchStrictRuleExtension;
