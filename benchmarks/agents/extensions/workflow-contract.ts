/**
 * Arm V's workflow contract: tool-local guidance written through the host's mutable
 * `systemPromptOptions.toolGuidelines` in `before_agent_start` only.
 *
 * No custom system-prompt section, no `systemPrompt` replacement, no message, no schema change and
 * no prompt file. Each guideline is appended to the active tool's own list without duplicating or
 * dropping the host's existing rules, and the bytes are identical on every turn.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const WORKFLOW_EDIT_GUIDELINE =
  "Make the minimal exact change; when behaviour changed, run the focused test or command that checks it.";

export const WORKFLOW_BASH_GUIDELINE =
  "While iterating, run focused tests; run the full suite once at the end.";

export const WORKFLOW_READ_GUIDELINE =
  "Do not re-read content already covered by a verified snippet or read.";

function ensureGuideline(
  options: { readonly toolGuidelines: Record<string, string[]> },
  tool: string,
  guideline: string,
): void {
  const existing = options.toolGuidelines[tool];
  if (existing !== undefined && existing.includes(guideline)) {
    return;
  }
  options.toolGuidelines[tool] = [...(existing ?? []), guideline];
}

export function workflowContractExtension(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    const active = new Set(options.selectedTools);
    if (active.has("edit")) {
      ensureGuideline(options, "edit", WORKFLOW_EDIT_GUIDELINE);
    }
    if (active.has("bash")) {
      ensureGuideline(options, "bash", WORKFLOW_BASH_GUIDELINE);
    }
    if (active.has("read")) {
      ensureGuideline(options, "read", WORKFLOW_READ_GUIDELINE);
    } else if (active.has("search")) {
      ensureGuideline(options, "search", WORKFLOW_READ_GUIDELINE);
    }
    return undefined;
  });
}

export default workflowContractExtension;
