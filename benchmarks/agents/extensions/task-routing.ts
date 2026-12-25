/**
 * Bench-only task-flow guidance (tooling efficiency cycle). Uses the user's task text on the
 * first run to classify a general work shape and appends one compact recipe to the general
 * Context Engine routing text. No project names, paths or fixtures are mentioned: the classes are
 * derived only from the verbs/questions a task uses (history, rename, inventory, exact facts,
 * fix, named-file edit). The section bytes are constant for a given task prompt across turns.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { TOOL_ROUTING_TEXT } from "./tool-routing.ts";

export const TASK_ROUTING_SECTION_KEY = "task_routing_guidance";

export type TaskMode = "history" | "rename" | "inventory" | "facts" | "fix" | "namedEdit" | "general";

export const TASK_ROUTING_RECIPES: Readonly<Record<Exclude<TaskMode, "general">, string>> = {
  history:
    "Task flow (history): make ONE lookup — `bash` `git log -p -- <named file>` (or `activity_search` when its gate is on) — then write the exact answer; do not list the tree or read source files.",
  rename:
    "Task flow (rename): call `rewrite({scope, oldText, newText})` preview immediately — do NOT search/ls/read first; the preview lists targets. Apply `{planRef}`, run the project test command once, then answer. If only a few exact files are named, use one `edit({files, replace_all})` instead.",
  inventory:
    "Task flow (inventory): do NOT use bash find/grep/cat/sed loops. Once the subtree is known, make ONE `search({query:\"<regex>\", regex:true, scope:\"<dir>\", include:[\"**/index.ts\"], context:2})` (or one `ls({path})` first when the subtree is unknown); prove only the needed candidates with one parallel `search`/`read({reads:[...]})` batch, then write the answer. Stop once the asked set is complete; do not audit unrelated adjacent directories, helpers or docs once the question's wording is satisfied. Use `regex:true` whenever the query contains `|`, groups or `\\` escapes.",
  facts:
    "Task flow (facts): use ONE `read({reads:[...]})` with selectors (`symbol`/`section`/`key`) or exact offset/limit ranges, then write the answer; do not dump unrelated files or list the tree.",
  fix:
    "Task flow (fix): read only the named/implicated file(s) (not the whole fixture or repo), apply one minimal edit call, run the project test command once, then answer. Bash only for that verification.",
  namedEdit:
    "Task flow (named-file edit): the task names its files — do NOT list the repo, grep or read git history/tests first. Read only those files (`outline:true` first for a large file, then targeted ranges/symbols; batch small files in `reads[]`), make all edits in ONE `edit({files})` call, run one focused verification, then answer.",
};

/** General work shape derived from the task text; project-independent. */
export function classifyTaskPrompt(prompt: string): TaskMode {
  const text = prompt.trim();
  if (text.length === 0) {
    return "general";
  }
  const history = /\b(?:which\s+commit|commit\s+subject|git\s+(?:log|blame|history)|history\s+of|reduced\s+the\b)/i;
  const rename = /\brename\b/i;
  const renameTarget = /\b(?:identifier|symbol|function|method|exported|across|every\s+(?:import|call|test|file|occurrence)|all\s+occurrences|occurrence)\b/i;
  const facts =
    /\b(?:exact\s+facts?|line\s+range|json\s+(?:key|pointer)|numeric\s+value|copy\s+its\s+sentence|report\s+three|write\s+the\s+answer\b[^\n]*\b(?:range|value|sentence))\b/i;
  const inventoryVerb = /\b(?:which|list|inventory|enumerate|identify|find\s+all)\b/i;
  const inventoryTarget =
    /\b(?:extensions?|middleware|directories|dirs?|re-?export|factor(?:y|ies)|callers?|imports?|dependenc(?:y|ies)|affected|split|bound|entries)\b/i;
  const fix = /\b(?:fix(?:ing)?|bug|defect|failing\s+test|test\s+fails|tests?\s+fail|running\s+[^\n]*\bfails?\b)\b/i;
  const editVerb = /\b(?:add|implement|update|change|edit|modify|create|introduce|extend)\b/i;
  const namedPath = /(?:`[^`\n]*\.[A-Za-z0-9]+`|\b(?:src|lib|app|packages?|tests?)\/[\w./-]+\.[A-Za-z0-9]+)/;

  if (history.test(text)) {
    return "history";
  }
  if (rename.test(text) && renameTarget.test(text)) {
    return "rename";
  }
  if (facts.test(text)) {
    return "facts";
  }
  if (inventoryVerb.test(text) && inventoryTarget.test(text)) {
    return "inventory";
  }
  if (fix.test(text)) {
    return "fix";
  }
  if (editVerb.test(text) && namedPath.test(text)) {
    return "namedEdit";
  }
  return "general";
}

/** The stable guidance section for one task prompt. */
export function taskRoutingTextFor(prompt: string): string {
  const mode = classifyTaskPrompt(prompt);
  if (mode === "general") {
    return TOOL_ROUTING_TEXT;
  }
  return `${TOOL_ROUTING_TEXT}\n${TASK_ROUTING_RECIPES[mode]}`;
}

export function taskRoutingExtension(pi: ExtensionAPI): void {
  let lastPrompt = "";
  pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    if (!options.selectedTools.includes("search")) {
      delete options.sections[TASK_ROUTING_SECTION_KEY];
      return undefined;
    }
    if ("prompt" in event && typeof event.prompt === "string" && event.prompt.length > 0) {
      lastPrompt = event.prompt;
    }
    options.sections[TASK_ROUTING_SECTION_KEY] = taskRoutingTextFor(lastPrompt);
    return undefined;
  });
}

export default taskRoutingExtension;
