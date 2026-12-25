/**
 * Arm SG's mechanical guard: a benchmark-only Pi 1.10 `tool_call` hook on the S base that blocks
 * the FIRST discovery-class direct bash command per session and then allows everything else.
 *
 * Discovery-class means a top-level (or `&&`/`||`/`;`/newline segment) command word of
 * `cat`, `grep`, `rg`, `sed`, `find`, `ls` or `awk` (leading environment assignments skipped).
 * A single `|` does NOT start a new segment, so `npm test | grep ...` is an output filter of a
 * test command, not discovery, and stays untouched — as do builds, tests and git commands.
 * Nested calls (`parentToolCallId` set, or a `<parent>/<n>` toolCallId) are skipped. One block
 * per session avoids loops; `session_start` resets the guard. Malformed arguments are allowed
 * through untouched. Production `lib/` is untouched.
 *
 * Event shape (Pi 1.10, `@earendil-works/pi-coding-agent` types): `tool_call` fires before a tool
 * executes with `{type:"tool_call", toolCallId, parentToolCallId?, toolName, input}` and may
 * return `{block?: boolean, reason?: string}` (`ToolCallEventResult`); `session_start` fires
 * after a session starts.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const BASH_DISCOVERY_GUARD_BLOCK_REASON =
  "Blocked discovery bash (first this session): use search instead — e.g. search({query:\"X\"}) or " +
  "search({query:\"who calls X?\"}) for definitions/callers/tests in one call, or " +
  "read({path,reads:[{outline:true}]}) then read({path,reads:[{offset,limit}]}) ranges for a large file. " +
  "Next step: retry the exploration with search/outline; builds, tests and git remain bash.";

const DISCOVERY_COMMANDS: ReadonlySet<string> = new Set([
  "cat",
  "grep",
  "rg",
  "sed",
  "find",
  "ls",
  "awk",
]);

/** First command word of one segment, skipping leading `NAME=value` assignments and a leading `(`. */
function firstCommandWord(segment: string): string | undefined {
  const tokens = segment.trim().replace(/^\(+/, "").split(/\s+/).filter((token) => token.length > 0);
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

/**
 * Whether a bash command string starts (at top level or after `&&`/`||`/`;`/newline) with a
 * discovery-class command. Single `|` segments are deliberately not split: a filter after a
 * pipe belongs to the preceding command (e.g. `npm test | grep ...`).
 */
export function isDiscoveryBashCommand(command: string): boolean {
  return command
    .split(/(?:&&|\|\||[;\n])/)
    .some((segment) => {
      const word = firstCommandWord(segment);
      return word !== undefined && DISCOVERY_COMMANDS.has(word);
    });
}

interface ToolCallLike {
  readonly toolCallId?: unknown;
  readonly parentToolCallId?: unknown;
  readonly toolName?: unknown;
  readonly input?: unknown;
}

function isNested(event: ToolCallLike): boolean {
  if (typeof event.parentToolCallId === "string" && event.parentToolCallId.length > 0) {
    return true;
  }
  return typeof event.toolCallId === "string" && event.toolCallId.includes("/");
}

export function bashDiscoveryGuardExtension(pi: ExtensionAPI): void {
  let blocked = false;

  pi.on("session_start", () => {
    blocked = false;
    return undefined;
  });

  pi.on("tool_call", (event) => {
    if (blocked) {
      return undefined;
    }
    const like = event as unknown as ToolCallLike;
    if (like.toolName !== "bash" || isNested(like)) {
      return undefined;
    }
    const input = like.input as { readonly command?: unknown } | null | undefined;
    const command = input?.command;
    if (typeof command !== "string" || command.length === 0) {
      return undefined;
    }
    if (!isDiscoveryBashCommand(command)) {
      return undefined;
    }
    blocked = true;
    return { block: true, reason: BASH_DISCOVERY_GUARD_BLOCK_REASON };
  });
}

export default bashDiscoveryGuardExtension;
