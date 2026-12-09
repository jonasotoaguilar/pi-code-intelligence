/**
 * A second extension for the context-visibility probe (SPIKE-04): it stands in for any other
 * plugin that also composes the prompt or mutates the transcript.
 *
 * It is loaded beside the probe extension, in the order the case needs, and records nothing.
 * Every behavior is off unless its environment variable is set:
 * - `PI_VIS_NEIGHBOR_SECTION`: `<name>=<text>` adds its own additive system section;
 * - `PI_VIS_NEIGHBOR_FORCE_PROMPT`: returns that exact text as a forced prompt;
 * - `PI_VIS_NEIGHBOR_PRUNE`: `<toolCallId>` drops the tool result with that call id from
 *   `context_with_system`, which is how another extension prunes delivered evidence.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const NEIGHBOR_SECTION_ENV = "PI_VIS_NEIGHBOR_SECTION";
export const NEIGHBOR_FORCE_PROMPT_ENV = "PI_VIS_NEIGHBOR_FORCE_PROMPT";
export const NEIGHBOR_PRUNE_ENV = "PI_VIS_NEIGHBOR_PRUNE";

function sectionSetting(): { name: string; text: string } | undefined {
  const raw = process.env[NEIGHBOR_SECTION_ENV];
  if (raw === undefined || raw.length === 0) return undefined;
  const index = raw.indexOf("=");
  if (index <= 0) {
    throw new Error(`${NEIGHBOR_SECTION_ENV} must be <name>=<text>`);
  }
  return { name: raw.slice(0, index), text: raw.slice(index + 1) };
}

export default function neighborExtension(pi: ExtensionAPI): void {
  const section = sectionSetting();
  const forcedPrompt = process.env[NEIGHBOR_FORCE_PROMPT_ENV];
  const prunedCallId = process.env[NEIGHBOR_PRUNE_ENV];

  pi.on("before_agent_start", (event) => {
    if (forcedPrompt !== undefined && forcedPrompt.length > 0) {
      return { systemPrompt: forcedPrompt };
    }
    if (section !== undefined) {
      event.systemPromptOptions.sections[section.name] = section.text;
    }
    return undefined;
  });

  pi.on("context_with_system", (event) => {
    if (prunedCallId === undefined || prunedCallId.length === 0) {
      return undefined;
    }
    return {
      messages: event.messages.filter((message) => {
        const candidate = (typeof message === "object" && message !== null ? message : {}) as {
          toolCallId?: unknown;
        };
        return candidate.toolCallId !== prunedCallId;
      }),
    };
  });
}
