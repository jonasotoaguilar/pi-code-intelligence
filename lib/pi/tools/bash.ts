/**
 * The `bash` same-name replacement (T18, S12): the host's own command execution, plus prompt
 * metadata that says what `bash` is for without naming any other tool.
 *
 * Pi builds the `<tools>` section of the system prompt from `definition.promptSnippet` alone
 * (`core/system-prompt.js`), and `prepareLoadout` reaches a tool's `description` only, so while
 * `bash` stayed native the host's own line — "Execute bash commands (ls, grep, find, etc.)" — kept
 * telling the model to run `ls`, `grep` and `find` in a shell, and no loadout could rewrite it
 * ([ADR-0012](../../../docs/adrs/0012-same-name-replacement.md), T4's recorded correction).
 *
 * **The shipped text names no tool, on purpose.** Rounds 1-3 kept the replacement honest about the
 * session's tool set, and each round closed one way the text could name an absent tool while opening
 * another: another extension can narrow the active set at `session_start` or in its own
 * `before_agent_start`, and a loadout can hide a declaration, after this package has already said
 * what it says. The text therefore points at a capability class — "the dedicated file tools this
 * session declares" — and at the shell commands those tools replace. A sentence about no particular
 * tool cannot name one that is absent, so this package does not check the set at all and does not
 * defend against another extension changing it. The cost is sharpness; whether a named list steers
 * better is a measurable arm, not a reason to carry a mechanism that cannot be kept.
 *
 * ADR-0012 is the permission: one extension registering a built-in's name supersedes it silently,
 * and the host compares nothing against the tool it replaced. The host's own definition is spread, so
 * `parameters`, `outputSchema`, `constrainedSampling`, `prepareArguments`, `label` and the renderers
 * are the host's own objects.
 *
 * `promptSnippet` and `promptGuidelines` are this package's text, and `execute` is a *delegating
 * wrapper* rather than the host's `execute`: it builds the host definition per call with the
 * session's live shell settings — `shellCommandPrefix` verbatim and `shellPath` normalized the way
 * the host normalizes it — and forwards all five arguments (`toolCallId`, `params`, `signal`,
 * `onUpdate`, `ctx`) unchanged. What it adds is exactly the shell settings the host's own factory is
 * never handed by an extension; identity with the host's function object is not claimed, and a probe
 * that compares function identity reports `false`, correctly.
 *
 * The description is not ours either: the anti-pattern sentence is the loadout seam's
 * (`BASH_DESCRIPTION_LINE`), delivered behind `features.augmentation`. Keeping it there is the
 * simplest correct place, because the arm is resolved per session — at `session_start` and on reload —
 * while the definition is built once at load, so a sentence baked into the definition would freeze a
 * decision the arm is allowed to change. The seam already owns the other two lines and `doctor`
 * reports its states, so nothing new is needed to carry it.
 *
 * Registered only by the composition, only in `integration.mode: "replacement"`, and only after the
 * pre-registration environment gate allowed it (`lib/pi/compat/replacement-gate.ts`).
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createBashToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const BASH_REPLACEMENT_TOOL_NAME = "bash";

/**
 * S11/S12: the `<tools>` section is built from `promptSnippet` alone, a tool without one is dropped
 * from it, and a replacement inherits nothing from the built-in it superseded. One short line: what
 * `bash` is for. It names no other tool, so it is the same line in every session and cannot advertise
 * a tool the model does not have.
 */
export const BASH_PROMPT_SNIPPET = "Run programs and shell commands with bash";

/**
 * At most three bullets (S7), each naming `bash`, and none naming another tool: the replacement for a
 * shell command is "the dedicated file tools this session declares", a class the text does not have
 * to enumerate and cannot get wrong. The anti-patterns are named as the shell commands they are, and
 * the host's own `PI_*` rule is restated rather than dropped.
 */
export const BASH_PROMPT_GUIDELINES: readonly string[] = [
  "Use bash for builds, tests, Git and scripts. For viewing, searching and changing files, prefer the dedicated file tools this session declares over shell commands such as cat, sed, head, tail, rg or sed -i.",
  "Reach for those bash shell commands only when no declared tool can answer, for example to compose a pipeline or to chain several steps in one call.",
  "You can use bash to inspect PI_* environment variables for current model and session details.",
];

/** The host's own definition, read once for the parts that must not diverge. */
const nativeBash = createBashToolDefinition(process.cwd());

/**
 * A Windows drive path spelled the way the shell under it spells it. Copied from the host's own
 * `normalizeWindowsShellPath` (`dist/utils/paths.js:91-99`) so the replication below is complete on
 * the platform where the host does more than expand a tilde.
 */
function normalizeWindowsShellPath(filePath: string): string {
  if (!filePath.startsWith("/") || filePath.startsWith("//") || filePath.includes("\\")) return filePath;
  const match = /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(filePath);
  if (match === null) return filePath;
  const drive = match[1] ?? "";
  const suffix = (match[2] ?? "").replaceAll("/", "\\");
  return `${drive.toUpperCase()}:\\${suffix}`;
}

/**
 * The host's own normalization of `shellPath`, replicated exactly (`dist/utils/paths.js:100-123`,
 * reached through `SettingsManager.getShellPath()`, `settings-manager.js:784-786`).
 *
 * The host never hands the raw setting to `createBashToolDefinition`: it normalizes first and only the
 * normalized value reaches the definition the host builds (`agent-session.js:3126-3135`). The
 * normalized value is not on the extension surface — `pi.getSettings()` returns the raw merged
 * settings and `getShellPath()` is not exposed — so this is the same transformation, and the tests
 * show the two agree on a tilde, an absolute path and an unset value. Nothing resolves a relative
 * path here, because the host resolves nothing either: it only expands `~` and file URLs.
 */
export function normalizeShellPath(shellPath: string | undefined): string | undefined {
  if (!shellPath) return shellPath;
  const normalized = process.platform === "win32" ? normalizeWindowsShellPath(shellPath) : shellPath;
  const home = homedir();
  if (normalized === "~") return home;
  if (normalized.startsWith("~/") || (process.platform === "win32" && normalized.startsWith("~\\"))) {
    return join(home, normalized.slice(2));
  }
  if (/^file:\/\//.test(normalized)) return fileURLToPath(normalized);
  return normalized;
}

/**
 * The two settings the host itself hands to `createBashToolDefinition` when it builds its own tool
 * (`agent-session.js`: `{ commandPrefix: getShellCommandPrefix(), shellPath: getShellPath() }`).
 * Dropping them would change what a command does for any user who set one, which is exactly the
 * divergence this replacement may not introduce.
 */
export interface BashShellSettings {
  /** The raw setting; {@link normalizeShellPath} makes it the value the host would use. */
  readonly shellPath?: string;
  readonly commandPrefix?: string;
}

export interface BashReplacementDeps {
  /** The host's own shell settings, read per call so a reloaded setting is obeyed. */
  shellSettings(): BashShellSettings;
}

/**
 * The host's definition for this call, run by the host's own `execute`. Nothing here reproduces the
 * command: the definition is built with the live shell settings — normalized the way the host
 * normalizes them — so the call is spawned, streamed, truncated, saved and reported by the host's
 * code, and the text, `details`, `structuredContent`, `isError` and every error string are its own.
 * This is what the delegating wrapper adds: the host's factory is never handed the session's
 * `shellPath` by an extension, so the definition has to be built here to carry it.
 */
function hostBashOf(deps: BashReplacementDeps): ReturnType<typeof createBashToolDefinition> {
  const settings = deps.shellSettings();
  const shellPath = normalizeShellPath(settings.shellPath);
  return createBashToolDefinition(process.cwd(), {
    ...(shellPath === undefined ? {} : { shellPath }),
    ...(settings.commandPrefix === undefined ? {} : { commandPrefix: settings.commandPrefix }),
  });
}

/**
 * The same-name tool: the host's definition, its prompt metadata replaced by text that names no other
 * tool, and its `execute` replaced by a delegating wrapper that carries the session's shell settings.
 *
 * The metadata is a value, not a getter, because it no longer depends on anything the host learns
 * later: a text about no particular tool is the same text in every session.
 */
export function createBashReplacementTool(
  deps: BashReplacementDeps,
): ReturnType<typeof createBashToolDefinition> {
  const execute: typeof nativeBash.execute = async (toolCallId, params, signal, onUpdate, ctx) =>
    await hostBashOf(deps).execute(toolCallId, params, signal, onUpdate, ctx);
  return {
    ...nativeBash,
    // The description stays the host's: the sentence is the loadout seam's line, and the seam is the
    // only place the arm is known and re-read.
    promptSnippet: BASH_PROMPT_SNIPPET,
    promptGuidelines: [...BASH_PROMPT_GUIDELINES],
    execute,
  };
}

/** Registers the tool; the composition decides whether the mode and the gate allow it. */
export function registerBashReplacementTool(
  pi: Pick<ExtensionAPI, "registerTool">,
  deps: BashReplacementDeps,
): { registered: boolean } {
  pi.registerTool(createBashReplacementTool(deps));
  return { registered: true };
}
