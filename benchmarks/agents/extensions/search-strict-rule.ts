/**
 * Arm SB's strict rule + bridge examples: one compact system-prompt section emitted in
 * `before_agent_start` only while the production `search` tool is selected (S base).
 *
 * This is a benchmark-only prototype of a prohibition-style rule (never bash discovery commands
 * for source exploration) plus bash→search/read equivalence examples using the production
 * parameter names (`search({query})`, `read({path, reads:[{outline:true}]})`, `read({path, reads:[...]})`) and
 * cost/turn-efficient search patterns (one combined regex instead of per-anchor/per-scope loops,
 * broad-term `files_with_matches`/count then `limit`/`offset` paging, `context:2` bodies for
 * source and relations, and scoped complete-within-scope trust-and-stop).
 * Production `lib/` is untouched. The section is byte-stable on every turn so the prompt cache
 * holds, is removed (only its own key) when `search` is not selected, and never returns a forced
 * `systemPrompt`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const SEARCH_STRICT_RULE_SECTION_KEY = "search_strict_rule";
export const SEARCH_ACTIVITY_RULE_SECTION_KEY = "search_activity_rule";

export const SEARCH_ACTIVITY_RULE_TEXT =
  "Activity rule: for a bug fix/triage, new feature/change with possible prior work, or history/ownership/why question, call activity_search FIRST once with task terms + paths/symbols; fix triage: types issue/pull-request + state open + include paths; feature: open issues/PRs + commits; follow refs with activity_get; skip for direct known-file reads/edits or mechanical changes; empty/unavailable is cheap.";

export const SEARCH_STRICT_RULE_TEXT = `Strict rule: NEVER use bash cat,grep,rg,sed,find,ls,awk to explore/read/edit code (prohibited). Bash only for builds, tests, git, running.
- grep -> search({query:"X"}) / search({query:"who calls X?"})
- def+callers+tests same anchor -> ONE search({query:"who calls X and which tests cover X?"})
- find/ls glob -> search({query:"src/**/*.ts"}); big range -> read({path:"big.ts",reads:[{outline:true}]}), read({path:"big.ts",reads:[{offset:10,limit:20}]})
- ONE combined regex for anchors, never loop search per package/scope in codemode: search({query:"(stringify|toJSON)",regex:true,scope:"packages"})
- Broad: search({query:"X",output_mode:"files_with_matches"}) (or count), narrow scope/limit; page limit/offset, no repeat/per-scope scans.
- Bodies: search({query:"X",context:2}); relations (who calls X?) context:2 - bodies return, no follow-up reads if enough; don't read files/results already shown.
- Coverage: trust complete-within-scope if no Limitations/Unresolved, no failed/unavailable provider - complete, stop, don't re-enumerate. Partial: obey named limit once, narrow/page once.
Caveats: callers direct only; tests static candidates, not proof. Verify gaps via read; empty!=absence.`;

export function searchStrictRuleExtension(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    if (!options.selectedTools.includes("search")) {
      delete options.sections[SEARCH_STRICT_RULE_SECTION_KEY];
      delete options.sections[SEARCH_ACTIVITY_RULE_SECTION_KEY];
      return undefined;
    }
    options.sections[SEARCH_STRICT_RULE_SECTION_KEY] = SEARCH_STRICT_RULE_TEXT;
    if (options.selectedTools.includes("activity_search")) {
      options.sections[SEARCH_ACTIVITY_RULE_SECTION_KEY] = SEARCH_ACTIVITY_RULE_TEXT;
    } else {
      delete options.sections[SEARCH_ACTIVITY_RULE_SECTION_KEY];
    }
    return undefined;
  });
}

export default searchStrictRuleExtension;
