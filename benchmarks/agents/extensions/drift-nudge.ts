/**
 * Arm N's drift nudge: when discovery drifts to repeated shell discovery or repeated reads without
 * any `search` call, inject one short reminder message into the conversation through the host's
 * `tool_result` hook and `pi.sendMessage`.
 *
 * The system prompt is never touched: the reminder is a conversation message appended after the
 * current assistant turn, so the prompt prefix stays byte-identical and cache-safe. It fires at
 * most once per drift episode and every `search` call resets the episode.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const DRIFT_NUDGE_CUSTOM_TYPE = "bench_drift_nudge";
export const DRIFT_NUDGE_TEXT =
  "Reminder: use `search` (one call with the right mode) for code discovery instead of shell grep/cat/find or reading several files one by one. Trust its result and do not re-verify it.";
export const DRIFT_THRESHOLD = 2;

const SHELL_DISCOVERY_COMMANDS: ReadonlySet<string> = new Set([
  "grep",
  "rg",
  "cat",
  "find",
  "sed",
  "awk",
]);

const DISCOVERY_TOOLS: ReadonlySet<string> = new Set(["grep", "find", "ls", "read"]);

interface ToolResultLike {
  readonly toolName: string;
  readonly input?: Record<string, unknown>;
}

function firstCommandWord(segment: string): string | undefined {
  const tokens = segment.trim().split(/\s+/).filter((token) => token.length > 0);
  let index = 0;
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? "")) {
    index += 1;
  }
  const word = tokens[index];
  if (word === undefined) {
    return undefined;
  }
  const slash = word.lastIndexOf("/");
  return slash === -1 ? word : word.slice(slash + 1);
}

export function bashCommandIsDiscovery(command: string): boolean {
  return command
    .split(/(?:&&|\|\||[;|\n])/)
    .some((segment) => {
      const word = firstCommandWord(segment);
      return word !== undefined && SHELL_DISCOVERY_COMMANDS.has(word);
    });
}

function isDiscoveryCall(event: ToolResultLike): boolean {
  if (DISCOVERY_TOOLS.has(event.toolName)) {
    return true;
  }
  if (event.toolName !== "bash") {
    return false;
  }
  const command = event.input?.["command"];
  return typeof command === "string" && bashCommandIsDiscovery(command);
}

export function driftNudgeExtension(pi: ExtensionAPI): void {
  let discoveries = 0;
  let nudged = false;

  pi.on("tool_result", (event) => {
    if (event.toolName === "search") {
      discoveries = 0;
      nudged = false;
      return undefined;
    }
    if (!isDiscoveryCall(event as ToolResultLike)) {
      return undefined;
    }
    discoveries += 1;
    if (!nudged && discoveries >= DRIFT_THRESHOLD) {
      nudged = true;
      pi.sendMessage(
        {
          customType: DRIFT_NUDGE_CUSTOM_TYPE,
          content: DRIFT_NUDGE_TEXT,
          display: false,
        },
        { deliverAs: "steer" },
      );
    }
    return undefined;
  });
}

export default driftNudgeExtension;
