import Type from "typebox";
import Value from "typebox/value";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { classifyScript } from "../../shell/classification.ts";
import { readBashFacts } from "./bash-result.ts";
import { readMutationFacts } from "./mutation-result.ts";

/**
 * Bounded verification nudge (T2, anti-pattern-guidance S1–S4).
 *
 * Pure per-registration state plus its host wiring: a successful direct mutation
 * (`edit`/`write`/`rewrite`, read exactly as the mutation observer reads them) opens a
 * pending episode; a direct `bash` result clears it only when the command is a recognized
 * project test/build/lint/typecheck command *and* the host reported an exit status — a
 * failing check (exit 1) is executed evidence, an aborted or timed-out command without a
 * status is not. On a completed `turn_end` with no tool results, one episode earns at most
 * one hidden continuation asking for that verification (or an explicit statement that it
 * was unavailable/skipped). A new mutation re-arms the nudge only after verification closed
 * the previous episode; a new user prompt, an agent start or a session reset clears the
 * episode outright. Nothing here rewrites a tool result, blocks a call or names a tool.
 */

export const VERIFICATION_NUDGE_CUSTOM_TYPE = "pi-code-intelligence-verification-nudge";
export const VERIFICATION_NUDGE_TEXT =
  "Verification check: files were changed in this task, but no project test, build, lint, or typecheck " +
  "command was observed after the last change. Before finishing, run the project's relevant verification; " +
  "if it cannot be run, state explicitly that verification was unavailable or skipped and why.";

/** The host's `turn_end` boundary result, in the shape the extension API accepts. */
export interface VerificationTurnEndResult {
  entries: Array<Record<string, unknown>>;
  continue: boolean;
}

export interface VerificationNudgeState {
  /** A direct mutation was observed and not yet covered by verification evidence. */
  recordMutation(): void;
  /** Recognized verification evidence was executed; closes a pending episode. */
  recordVerification(): void;
  /** True while a mutation episode still waits for verification. */
  pending(): boolean;
  /** Attempts spent on the current episode (0 or 1). */
  nudgesUsed(): number;
  /** Clears the episode (new user prompt, agent start, session start). */
  reset(): void;
  /**
   * Evaluates one `turn_end` event: returns the chained proposal plus the nudge, or
   * `undefined` for every non-completed, tool-bearing, covered, exhausted or malformed turn.
   */
  evaluateTurnEnd(event: unknown): VerificationTurnEndResult | undefined;
  /** Observes one `tool_result` event; nested, failed, malformed and unrelated results change nothing. */
  observeToolResult(event: unknown): void;
}

/** Subcommands of a package runner that are checks, not servers, installs or arbitrary scripts. */
const RUNNER_CHECK_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "test",
  "t",
  "build",
  "lint",
  "typecheck",
  "check",
  "verify",
]);

/** Tokens a project script name may carry and still count as a check. */
const CHECK_SCRIPT_TOKENS: ReadonlySet<string> = new Set([
  "test",
  "build",
  "lint",
  "typecheck",
  "check",
  "verify",
]);

/**
 * Whether a `run` script name is a check: any colon/hyphen/underscore token of the name,
 * case-insensitively, is a check token (`check:boundaries`, `lint:fix`, `test:unit`).
 * Exact tokens only, so `latest` and `pretest` stay refused.
 */
function isCheckScriptName(name: string): boolean {
  return name
    .toLowerCase()
    .split(/[:\-_]+/u)
    .some((token) => CHECK_SCRIPT_TOKENS.has(token));
}

/** Options of a package runner or `node` that consume the following word as their value. */
const VALUE_TAKING_OPTIONS: ReadonlySet<string> = new Set([
  "--prefix",
  "-C",
  "--registry",
  "--cache",
  "--userconfig",
  "--loglevel",
  "--omit",
  "--include",
  "--exclude",
  "--workspace",
  "-w",
  "--package",
  "-p",
  "--shell",
  "--require",
  "-r",
  "--import",
  "--loader",
  "--conditions",
  "--input-type",
  "--env-file",
]);

const DIRECT_CHECK_COMMANDS: ReadonlySet<string> = new Set([
  "vitest",
  "jest",
  "mocha",
  "ava",
  "pytest",
  "py.test",
  "eslint",
  "biome",
  "ruff",
  "flake8",
  "mypy",
  "pyright",
  "tsc",
  "deno",
]);

const CARGO_CHECK_SUBCOMMANDS: ReadonlySet<string> = new Set(["test", "build", "check", "clippy"]);
const GO_CHECK_SUBCOMMANDS: ReadonlySet<string> = new Set(["test", "vet", "build"]);
const MAKE_CHECK_TARGETS: ReadonlySet<string> = new Set(["test", "build", "check", "lint", "verify"]);
const BUILD_TOOL_CHECK_TOKENS: ReadonlySet<string> = new Set(["test", "build", "check", "verify", "lint"]);

function basename(word: string): string {
  return word.replace(/^.*\//u, "").toLowerCase();
}

/**
 * The first positional word at or after `start`, skipping options: `--flag=value` is one
 * word, value-taking options (`--prefix .`, `-p vitest`) consume the next word, and every
 * other flag is skipped alone (`--silent test` still finds `test`).
 */
function positionalEntry(
  words: readonly string[],
  start: number,
): { readonly word: string; readonly index: number } | undefined {
  for (let at = start; at < words.length; at += 1) {
    const word = words[at] ?? "";
    if (!word.startsWith("-")) {
      return { word, index: at };
    }
    if (VALUE_TAKING_OPTIONS.has(word)) {
      at += 1;
    }
  }
  return undefined;
}

function positionalAfter(words: readonly string[], start: number): string | undefined {
  return positionalEntry(words, start)?.word;
}

/** The first positional word after `words[index]`. */
function subcommandAfter(words: readonly string[], index: number): string | undefined {
  return positionalAfter(words, index + 1);
}

/**
 * Whether `node` runs its test runner: `--test` must appear before any positional script,
 * so `node app.js --test` (a script receiving a flag) never counts.
 */
function isNodeTestRunner(words: readonly string[]): boolean {
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at] ?? "";
    if (word === "--test" || word.startsWith("--test=")) {
      return true;
    }
    if (!word.startsWith("-")) {
      return false;
    }
    if (VALUE_TAKING_OPTIONS.has(word)) {
      at += 1;
    }
  }
  return false;
}

/**
 * Whether `command` is, by the conservative shell classifier alone, one plain project
 * check/test/build/lint command. Only a `simple` script counts: a pipeline, list, wrapper
 * (`sh -c`), redirection or any other construct is refused without a second parse, so a
 * command that merely mentions `test` never passes.
 */
export function isVerificationBashCommand(command: string): boolean {
  try {
    const classification = classifyScript(command);
    if (classification.shape !== "simple") {
      return false;
    }
    const words = classification.words;
    const head = words[0] === undefined ? "" : basename(words[0]);
    const second = words[1];

    if (head === "npm" || head === "yarn" || head === "pnpm" || head === "bun") {
      const entry = positionalEntry(words, 1);
      const subcommand = entry?.word;
      if (subcommand === "run" && entry !== undefined) {
        const script = positionalAfter(words, entry.index + 1);
        return script !== undefined && isCheckScriptName(script);
      }
      if (subcommand !== undefined && RUNNER_CHECK_SUBCOMMANDS.has(subcommand)) {
        return true;
      }
      // `bun test` is covered above; a bare runner name (`yarn jest`) is a check too.
      return subcommand !== undefined && DIRECT_CHECK_COMMANDS.has(basename(subcommand));
    }
    if (head === "npx" || head === "bunx") {
      const runner = subcommandAfter(words, 0);
      return runner !== undefined && DIRECT_CHECK_COMMANDS.has(basename(runner));
    }
    if (head === "node") {
      return isNodeTestRunner(words);
    }
    if (head === "cargo") {
      return second !== undefined && CARGO_CHECK_SUBCOMMANDS.has(second);
    }
    if (head === "go") {
      return second !== undefined && GO_CHECK_SUBCOMMANDS.has(second);
    }
    if (head === "make" || head === "gmake") {
      return words.slice(1).some((word) => MAKE_CHECK_TARGETS.has(word));
    }
    if (head === "mvn" || head === "gradle" || head === "gradlew") {
      return words.slice(1).some((word) => BUILD_TOOL_CHECK_TOKENS.has(word));
    }
    if (head === "python" || head === "python3") {
      return words[1] === "-m" && (words[2] === "pytest" || words[2] === "unittest");
    }
    if (head === "deno") {
      return second === "test" || second === "check" || second === "lint";
    }
    return DIRECT_CHECK_COMMANDS.has(head);
  } catch {
    return false;
  }
}

/** True when the host event carries no nested parent: a nested result is not its own transcript entry. */
function isDirect(event: unknown): boolean {
  if (typeof event !== "object" || event === null) {
    return false;
  }
  const parent = (event as Record<string, unknown>)["parentToolCallId"];
  return parent === undefined || parent === "";
}

const TurnEndShapeSchema = Type.Object({
  outcome: Type.Union([Type.Literal("completed"), Type.Literal("aborted"), Type.Literal("error")]),
  toolResults: Type.Array(Type.Unknown()),
  entries: Type.Array(Type.Unknown()),
});

interface TurnEndShape {
  outcome: "completed" | "aborted" | "error";
  toolResults: readonly unknown[];
  entries: readonly unknown[];
}

export function createVerificationNudgeState(): VerificationNudgeState {
  let pendingMutation = false;
  let verified = false;
  let nudges = 0;

  function recordMutation(): void {
    if (pendingMutation) {
      // Same unverified episode: the spent attempt stays spent.
      return;
    }
    // A mutation after verification closed the previous episode opens a fresh one.
    verified = false;
    nudges = 0;
    pendingMutation = true;
  }

  function recordVerification(): void {
    if (!pendingMutation) {
      // Stale evidence from before any mutation covers nothing later.
      return;
    }
    pendingMutation = false;
    verified = true;
  }

  return {
    recordMutation,
    recordVerification,
    pending: (): boolean => pendingMutation,
    nudgesUsed: (): number => nudges,
    reset(): void {
      pendingMutation = false;
      verified = false;
      nudges = 0;
    },
    evaluateTurnEnd(event: unknown): VerificationTurnEndResult | undefined {
      try {
        if (!Value.Check(TurnEndShapeSchema, event)) {
          return undefined;
        }
        const shape = event as TurnEndShape;
        if (shape.outcome !== "completed" || shape.toolResults.length > 0) {
          return undefined;
        }
        if (!pendingMutation || verified || nudges >= 1) {
          return undefined;
        }
        const alreadyProposed = shape.entries.some(
          (entry) =>
            typeof entry === "object" &&
            entry !== null &&
            (entry as Record<string, unknown>)["customType"] === VERIFICATION_NUDGE_CUSTOM_TYPE,
        );
        if (alreadyProposed) {
          nudges = 1;
          return undefined;
        }
        nudges += 1;
        return {
          entries: [
            ...(shape.entries as Array<Record<string, unknown>>),
            {
              type: "custom_message",
              customType: VERIFICATION_NUDGE_CUSTOM_TYPE,
              content: VERIFICATION_NUDGE_TEXT,
              display: false,
            },
          ],
          continue: true,
        };
      } catch {
        return undefined;
      }
    },
    observeToolResult(event: unknown): void {
      try {
        if (!isDirect(event)) {
          return;
        }
        if (readMutationFacts(event) !== undefined) {
          recordMutation();
          return;
        }
        const facts = readBashFacts(event);
        // Executed evidence needs a reported exit status: pass or fail both count,
        // an aborted or timed-out command without one does not.
        if (facts !== undefined && facts.exitCode !== undefined && isVerificationBashCommand(facts.command)) {
          recordVerification();
        }
      } catch {
        // An unreadable result changes nothing.
      }
    },
  };
}

export interface VerificationNudgeRegistration {
  registered: boolean;
}

/**
 * Registers the observers and the `turn_end` boundary. The composition calls this lazily,
 * once, from `session_start` when the augmentation arm is on, so loading the package adds
 * no hook for this arm and an augmentation-off session never sees one. The handlers read
 * `enabled` live: after a reload turns the arm off they stay registered but inert, exactly
 * like the lazy guidance reset. No `session_start` handler is added here; the composition
 * resets the state from its own session handler.
 */
export function registerVerificationNudgeHook(
  pi: Pick<ExtensionAPI, "on">,
  state: VerificationNudgeState,
  enabled: () => boolean,
): VerificationNudgeRegistration {
  pi.on("tool_result", (event: unknown) => {
    try {
      if (enabled()) {
        state.observeToolResult(event);
      }
    } catch {
      // Observation never changes the result the host already has.
    }
    return undefined;
  });
  pi.on("before_agent_start", (event: unknown) => {
    void event;
    try {
      if (enabled()) {
        state.reset();
      }
    } catch {
      // A failed flag read resets nothing.
    }
    return undefined;
  });
  pi.on("agent_start", (event: unknown) => {
    void event;
    try {
      if (enabled()) {
        state.reset();
      }
    } catch {
      // A failed flag read resets nothing.
    }
    return undefined;
  });
  pi.on("turn_end", (event: unknown) => {
    try {
      if (!enabled()) {
        return undefined;
      }
      return state.evaluateTurnEnd(event) as never;
    } catch {
      return undefined;
    }
  });
  return { registered: true };
}
