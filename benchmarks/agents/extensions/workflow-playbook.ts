/**
 * Arm W/UW's workflow playbook: one compact system-prompt section read from a bench prompt file
 * selected by environment, injected in `before_agent_start` only.
 *
 * With `PI_BENCH_WORKFLOW` unset (or naming no known prompt) the handler returns `undefined` and
 * leaves the host event untouched. When selected, it writes one stable section with the exact file
 * text on every turn, so the prompt prefix does not churn between turns and nothing is injected
 * mid-session.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const WORKFLOW_ENV = "PI_BENCH_WORKFLOW";
export const WORKFLOW_SECTION_KEY = "bench_workflow";

export const WORKFLOW_PROMPT_FILES = {
  explore: "explore.md",
  unified: "unified.md",
} as const;
export type WorkflowPlaybookName = keyof typeof WORKFLOW_PROMPT_FILES;

const PROMPT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "prompts");

export function loadWorkflowPrompt(name: string, promptRoot: string = PROMPT_ROOT): string | undefined {
  if (!Object.hasOwn(WORKFLOW_PROMPT_FILES, name)) {
    return undefined;
  }
  const file = WORKFLOW_PROMPT_FILES[name as WorkflowPlaybookName];
  try {
    return readFileSync(join(promptRoot, file), "utf8");
  } catch {
    return undefined;
  }
}

export function workflowPlaybookExtension(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => {
    const selected = process.env[WORKFLOW_ENV];
    if (selected === undefined || selected.length === 0) {
      return undefined;
    }
    const prompt = loadWorkflowPrompt(selected);
    if (prompt === undefined) {
      return undefined;
    }
    event.systemPromptOptions.sections[WORKFLOW_SECTION_KEY] = prompt;
    return undefined;
  });
}

export default workflowPlaybookExtension;
