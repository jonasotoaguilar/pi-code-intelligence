import type { CandidateOperation, ScriptShape } from "../../contracts/shell.ts";

/**
 * Conservative, bounded, static classification of a bash script string.
 *
 * It never expands, resolves or executes anything: a script is `simple` only when every word is
 * plain text or quoted text, so it is one command with no shell construct that could change which
 * program runs or what it receives. Every other construct degrades to `pipeline`, `list`, `mixed`
 * or `opaque`; `opaque` wins over the composite shapes because a script we cannot bound is not
 * worth attributing.
 */

/** Above this the script is opaque: bounded analysis is a requirement, not a best effort. */
export const MAX_SCRIPT_BYTES = 16_384;

export type ClassificationReason =
  | "simple"
  | "pipeline"
  | "list"
  | "mixed"
  | "empty-script"
  | "too-large"
  | "invalid-encoding"
  | "control-character"
  | "redirection"
  | "background"
  | "subshell-or-group"
  | "command-substitution"
  | "expansion"
  | "glob"
  | "tilde-expansion"
  | "history-expansion"
  | "comment"
  | "line-continuation"
  | "assignment"
  | "dynamic-command"
  | "shell-invocation"
  | "find-exec"
  | "parse-error";

export interface CommandSegment {
  startByte: number;
  endByte: number;
  /** Plain words of this top-level command segment. Hints only, like `candidateOperations`. */
  words: readonly string[];
}

export interface ScriptClassification {
  shape: ScriptShape;
  reason: ClassificationReason;
  /** Length of the command in UTF-8 bytes; spans below are byte offsets into the same encoding. */
  byteLength: number;
  /** Suggested top-level command spans. Hints only: nothing here proves a span executed. */
  candidateOperations: readonly CandidateOperation[];
  /** Plain words of a single-command script; empty for every other shape. Hints only. */
  words: readonly string[];
  /**
   * The same top-level spans as `candidateOperations`, each with its own plain words, so a
   * multi-command capture can be attributed per segment without re-parsing the script. Hints
   * only: an alias or shell state may change what actually ran, and a segment may not have run.
   */
  segments: readonly CommandSegment[];
  limitations: readonly string[];
}

const HINT_LIMITATION =
  "command words are hints only: an alias, function or shell state may change what actually runs";

/** Builtins and wrappers that can execute, re-enter or reconfigure the shell. */
const DYNAMIC_COMMANDS = new Set([
  "eval", "source", ".", "exec", "command", "builtin", "xargs", "sudo", "doas", "env", "nohup",
  "timeout", "watch", "parallel", "nice", "stdbuf", "time", "alias", "unalias", "function",
  "declare", "typeset", "export", "set", "unset", "shopt", "trap", "cd", "pushd", "popd", "read",
  "shift", "return", "exit", "wait", "kill", "jobs", "fg", "bg", "umask", "ulimit", "hash",
  "disown", "suspend", "logout", "local", "readonly",
]);

const SHELLS = new Set(["bash", "sh", "dash", "zsh", "ksh", "ksh93", "mksh", "fish", "csh", "tcsh", "ash", "busybox"]);

const FIND_EXEC_FLAGS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

interface Word {
  text: string;
  startByte: number;
  endByte: number;
}

interface Segment {
  startByte: number;
  endByte: number;
  words: Word[];
}

function utf8Width(codePoint: number): number {
  if (codePoint < 0x80) {
    return 1;
  }
  if (codePoint < 0x800) {
    return 2;
  }
  return codePoint < 0x10000 ? 3 : 4;
}

function basename(word: string): string {
  const slash = word.lastIndexOf("/");
  return (slash === -1 ? word : word.slice(slash + 1)).toLowerCase();
}

function opaque(reason: ClassificationReason, byteLength: number): ScriptClassification {
  return {
    shape: "opaque",
    reason,
    byteLength,
    candidateOperations: [],
    words: [],
    segments: [],
    limitations: [],
  };
}

export function classifyScript(command: string): ScriptClassification {
  if (!command.isWellFormed()) {
    return opaque("invalid-encoding", 0);
  }

  const byteLength = new TextEncoder().encode(command).byteLength;
  if (byteLength > MAX_SCRIPT_BYTES) {
    return opaque("too-large", byteLength);
  }

  const segments: Segment[] = [];
  let segment: Segment | undefined;
  let word: Word | undefined;
  let mode: "plain" | "single" | "double" = "plain";
  let listSeparators = 0;
  let pipelines = 0;
  // Separators only shape the script when another command follows them: `cmd;` is one command.
  let pendingLists = 0;
  let pendingPipes = 0;
  let pendingConnector = false;
  let byte = 0;
  let index = 0;

  const startWord = (): Word => {
    listSeparators += pendingLists;
    pipelines += pendingPipes;
    pendingLists = 0;
    pendingPipes = 0;
    pendingConnector = false;
    word = { text: "", startByte: byte, endByte: byte };
    return word;
  };
  const endWord = (): void => {
    if (word === undefined) {
      return;
    }
    if (segment === undefined) {
      segment = { startByte: word.startByte, endByte: word.endByte, words: [] };
    }
    segment.words.push(word);
    segment.endByte = word.endByte;
    word = undefined;
  };
  const endSegment = (): void => {
    endWord();
    if (segment !== undefined && segment.words.length > 0) {
      segments.push(segment);
    }
    segment = undefined;
  };

  while (index < command.length) {
    // Work in code points, so astral characters count as one character and four bytes.
    const codePoint = command.codePointAt(index) as number;
    const char = String.fromCodePoint(codePoint);
    const width = utf8Width(codePoint);

    // Newline and tab are the only control characters a script may carry; NUL and CR are not.
    if ((codePoint < 0x20 && char !== "\n" && char !== "\t") || codePoint === 0x7f) {
      return opaque("control-character", byteLength);
    }

    if (mode === "single") {
      if (char === "'") {
        mode = "plain";
      } else {
        (word as Word).text += char;
        (word as Word).endByte = byte + width;
      }
      byte += width;
      index += char.length;
      continue;
    }

    if (mode === "double") {
      if (char === '"') {
        mode = "plain";
        byte += 1;
        index += 1;
        continue;
      }
      if (char === "\\") {
        const nextCodePoint = command.codePointAt(index + 1);
        if (nextCodePoint === undefined) {
          return opaque("parse-error", byteLength);
        }
        const next = String.fromCodePoint(nextCodePoint);
        if (next === "\n") {
          return opaque("line-continuation", byteLength);
        }
        (word as Word).text += next;
        byte += 1 + utf8Width(nextCodePoint);
        (word as Word).endByte = byte;
        index += 1 + next.length;
        continue;
      }
      if (char === "$") {
        return opaque("expansion", byteLength);
      }
      if (char === "`") {
        return opaque("command-substitution", byteLength);
      }
      (word as Word).text += char;
      byte += width;
      (word as Word).endByte = byte;
      index += char.length;
      continue;
    }

    switch (char) {
      case "'":
      case '"': {
        // A quote continues the current word: `a"b"` is the single word `ab`.
        if (word === undefined) {
          startWord();
        }
        mode = char === "'" ? "single" : "double";
        byte += 1;
        index += 1;
        continue;
      }
      case "\\": {
        const nextCodePoint = command.codePointAt(index + 1);
        if (nextCodePoint === undefined) {
          return opaque("parse-error", byteLength);
        }
        const next = String.fromCodePoint(nextCodePoint);
        if (next === "\n") {
          return opaque("line-continuation", byteLength);
        }
        const wordInProgress = word ?? startWord();
        wordInProgress.text += next;
        byte += 1 + utf8Width(nextCodePoint);
        wordInProgress.endByte = byte;
        index += 1 + next.length;
        continue;
      }
      case " ":
      case "\t": {
        endWord();
        byte += 1;
        index += 1;
        continue;
      }
      case "\n": {
        endSegment();
        pendingLists += 1;
        byte += 1;
        index += 1;
        continue;
      }
      case "$":
        return opaque("expansion", byteLength);
      case "`":
        return opaque("command-substitution", byteLength);
      case ">":
      case "<":
        return opaque("redirection", byteLength);
      case "&": {
        if (command[index + 1] === "&") {
          endSegment();
          pendingLists += 1;
          pendingConnector = true;
          byte += 2;
          index += 2;
          continue;
        }
        return opaque("background", byteLength);
      }
      case "|": {
        if (command[index + 1] === "|") {
          endSegment();
          pendingLists += 1;
          pendingConnector = true;
          byte += 2;
          index += 2;
          continue;
        }
        endSegment();
        pendingPipes += 1;
        const withStderr = command[index + 1] === "&";
        byte += withStderr ? 2 : 1;
        index += withStderr ? 2 : 1;
        continue;
      }
      case ";": {
        endSegment();
        pendingLists += 1;
        const doubled = command[index + 1] === ";";
        byte += doubled ? 2 : 1;
        index += doubled ? 2 : 1;
        continue;
      }
      case "(":
      case ")":
      case "{":
      case "}":
        return opaque("subshell-or-group", byteLength);
      case "*":
      case "?":
      case "[":
      case "]":
        return opaque("glob", byteLength);
      case "#": {
        if (word === undefined) {
          return opaque("comment", byteLength);
        }
        break;
      }
      case "!": {
        if (word === undefined) {
          return opaque("history-expansion", byteLength);
        }
        break;
      }
      case "~": {
        if (word === undefined) {
          return opaque("tilde-expansion", byteLength);
        }
        break;
      }
      default:
        break;
    }

    const wordInProgress = word ?? startWord();
    wordInProgress.text += char;
    byte += width;
    wordInProgress.endByte = byte;
    index += char.length;
  }

  if (mode !== "plain" || pendingPipes > 0 || pendingConnector) {
    return opaque("parse-error", byteLength);
  }
  endSegment();

  if (segments.length === 0) {
    return opaque("empty-script", byteLength);
  }

  for (const current of segments) {
    const first = current.words[0] as Word;
    if (ASSIGNMENT.test(first.text)) {
      return opaque("assignment", byteLength);
    }
    const commandWord = basename(first.text);
    if (DYNAMIC_COMMANDS.has(commandWord)) {
      return opaque("dynamic-command", byteLength);
    }
    if (SHELLS.has(commandWord)) {
      return opaque("shell-invocation", byteLength);
    }
    if (commandWord === "find" && current.words.some((currentWord) => FIND_EXEC_FLAGS.has(currentWord.text))) {
      return opaque("find-exec", byteLength);
    }
  }

  const shape: ScriptShape =
    listSeparators > 0 && pipelines > 0
      ? "mixed"
      : listSeparators > 0
        ? "list"
        : pipelines > 0
          ? "pipeline"
          : "simple";

  const candidateOperations: CandidateOperation[] = segments.map((current) => ({
    startByte: current.startByte,
    endByte: current.endByte,
    kind: "command",
    commandWord: (current.words[0] as Word).text,
  }));

  const commandSegments: CommandSegment[] = segments.map((current) => ({
    startByte: current.startByte,
    endByte: current.endByte,
    words: current.words.map((currentWord) => currentWord.text),
  }));

  return {
    shape,
    reason: shape === "simple" ? "simple" : shape,
    byteLength,
    candidateOperations,
    words: shape === "simple" ? commandSegments[0]?.words ?? [] : [],
    segments: commandSegments,
    limitations: [HINT_LIMITATION],
  };
}
