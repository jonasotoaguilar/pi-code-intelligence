/**
 * The `bash` same-name replacement (T18, S12): the host's own command execution, plus prompt
 * metadata that says what `bash` is for and names the file tools that replace shell commands.
 *
 * Pi builds the `<tools>` section of the system prompt from `definition.promptSnippet` alone
 * (`core/system-prompt.js`), and `prepareLoadout` reaches a tool's `description` only, so while
 * `bash` stayed native the host's own line — "Execute bash commands (ls, grep, find, etc.)" — kept
 * telling the model to run `ls`, `grep` and `find` in a shell, and no loadout could rewrite it
 * ([ADR-0012](../../../docs/adrs/0012-same-name-replacement.md), T4's recorded correction).
 *
 * **The guidelines name the file tools, reversing L53 for measurement.** Rounds 1-3 kept the text
 * tool-free because another extension can narrow the active set at `session_start` or in its own
 * `before_agent_start`, and a loadout can hide a declaration, after this package has already said
 * what it says; a sentence about no particular tool cannot name one that is absent. Measured on
 * real repositories, the class-only wording did not move model behaviour: most tool calls stayed on
 * `bash`. This iteration therefore names `read`, `grep` and `edit` in the guidelines and keeps the
 * snippet tool-free. The cost is that the text can name a tool a narrowed session no longer
 * declares; this package still does not check the set or defend against another extension changing
 * it, and the named list is the measurement arm this reversal opens.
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
 * `onUpdate`, `ctx`) unchanged. When `workdir` is present, the wrapper resolves it against the call's
 * cwd, replaces `ctx.cwd` with it and strips `workdir` from the params handed to the host; the host
 * still validates the directory and spawns the command. What it adds is exactly the shell settings
 * the host's own factory is never handed by an extension; identity with the host's function object is
 * not claimed, and a probe that compares function identity reports `false`, correctly.
 *
 * The parameter schema is a plain-object root that keeps the host's `command` and `timeout`
 * properties by reference and adds optional `workdir` (a non-empty string). No composition keyword is
 * used at the root (T34/L46/L56), and `Type.Unsafe` keeps the optional marker out of the wire schema.
 *
 * The description keeps the host's words as an exact prefix and adds one owned purpose clause
 * (`BASH_PURPOSE_CLAUSE`, T8): the shell runs builds, tests, Git and other programs, and the
 * session's dedicated file tools are preferred, where available, for file-only discovery, range
 * reads and mutation. The clause names no neighbouring tool, so it cannot point at one a narrowed
 * session hides, and living in the definition means a later hook that rewrites a declaration from
 * the initial definition — the host's own codemode hook does — cannot drop it. The seam's named
 * anti-pattern sentence (`BASH_DESCRIPTION_LINE`) is unchanged and still appended behind
 * `features.augmentation` for the arm-on and native-fallback cases; it is no longer the only
 * carrier of the boundary. (An earlier version kept the description wholly the host's so the arm
 * alone gated every added word; T8 reverses that for this one clause, and the arm-off fixtures
 * now pin the clause as the single owned addition.)
 *
 * Registered only by the composition, only in `integration.mode: "replacement"`, and only after the
 * pre-registration environment gate allowed it (`lib/pi/compat/replacement-gate.ts`).
 */

import { homedir } from "node:os";
import { isAbsolute, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createBashToolDefinition,
  type BashToolDetails,
  type ExtensionAPI,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import Type from "typebox";

import { cwdOf } from "./session-context.ts";

export const BASH_REPLACEMENT_TOOL_NAME = "bash";

/**
 * S11/S12: the `<tools>` section is built from `promptSnippet` alone, a tool without one is dropped
 * from it, and a replacement inherits nothing from the built-in it superseded. One short line: what
 * `bash` is for. It names no other tool, so it is the same line in every session and cannot advertise
 * a tool the model does not have.
 */
export const BASH_PROMPT_SNIPPET = "Run shell commands with bash";

/**
 * T8: the generic purpose boundary carried by the owned `bash` definition itself. It names no
 * neighbouring tool, so it is correct in a session that declares none of them.
 */
export const BASH_PURPOSE_CLAUSE =
  "Use the shell for builds, tests, Git and other programs; prefer the session's dedicated file tools, where available, for file-only discovery, range reads and mutation.";

/**
 * Three short bullets (S7), each naming `bash`. The first names `read`, `grep` and `edit`
 * explicitly as the tools to use instead of `cat`, `sed`, `rg` and python one-liners (reversing L53
 * for measurement); the second restates the host's own `PI_*` rule rather than dropping it; the
 * third names `workdir` as the replacement for a per-call `cd` in a fresh shell.
 */
export const BASH_PROMPT_GUIDELINES: readonly string[] = [
  "Use bash for builds, tests, Git; use read, search, edit for files, not cat, sed, rg, python.",
  "Use bash to inspect PI_* variables.",
  "Each bash call is a fresh shell: never use `cd`; pass `workdir`.",
];

/** The host's own definition, read once for the parts that must not diverge. */
const nativeBash = createBashToolDefinition(process.cwd());

export const BASH_WORKDIR_PARAMETER_DESCRIPTION =
  "Working directory for this command. Defaults to the session working directory; a relative path is resolved against it.";

/**
 * `Type.Unsafe` keeps the new property a plain schema object, as the host's own properties are, so
 * TypeBox's optional marker stays non-enumerable and never reaches the serialised wire schema.
 */
const bashWorkdirProperty = Type.Unsafe<string>({
  ...Type.String({ minLength: 1 }),
  description: BASH_WORKDIR_PARAMETER_DESCRIPTION,
});

const bashParameters = {
  command: nativeBash.parameters.properties.command,
  timeout: nativeBash.parameters.properties.timeout,
  workdir: Type.Optional(bashWorkdirProperty),
} as const;

/** Plain-object root: the host's two properties by reference plus one optional non-empty string. */
export const BashReplacementInputSchema = Type.Object(bashParameters);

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
  /**
   * The host's own definition for one call. Absent means the host's factory with the live shell
   * settings, which is what ships; the seam exists so a test can observe the params and ctx the
   * wrapper hands to the host's own execute without reproducing the command.
   */
  bashDefinition?(): ReturnType<typeof createBashToolDefinition>;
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
  if (deps.bashDefinition !== undefined) return deps.bashDefinition();
  const settings = deps.shellSettings();
  const shellPath = normalizeShellPath(settings.shellPath);
  return createBashToolDefinition(process.cwd(), {
    ...(shellPath === undefined ? {} : { shellPath }),
    ...(settings.commandPrefix === undefined ? {} : { commandPrefix: settings.commandPrefix }),
  });
}

/**
 * The same-name tool: the host's definition, its prompt metadata replaced by this package's text
 * (the snippet names only `bash`; the guidelines name `read`, `grep` and `edit`; the description
 * keeps the host's words and adds the tool-free purpose clause), and its `execute`
 * replaced by a delegating wrapper that carries the session's shell settings.
 *
 * The metadata is a value, not a getter, because it does not depend on anything the host learns
 * later: the text is the same in every session, including a session that narrows its tool set.
 */
export function createBashReplacementTool(
  deps: BashReplacementDeps,
): ToolDefinition<typeof BashReplacementInputSchema, BashToolDetails | undefined> {
  const execute: ToolDefinition<
    typeof BashReplacementInputSchema,
    BashToolDetails | undefined
  >["execute"] = async (toolCallId, params, signal, onUpdate, ctx) => {
    const host = hostBashOf(deps);
    if (params.workdir === undefined) {
      return await host.execute(toolCallId, params, signal, onUpdate, ctx);
    }
    const callCwd = cwdOf(ctx) ?? process.cwd();
    const resolvedWorkdir = isAbsolute(params.workdir)
      ? params.workdir
      : resolvePath(callCwd, params.workdir);
    const nativeParams =
      params.timeout === undefined
        ? { command: params.command }
        : { command: params.command, timeout: params.timeout };
    return await host.execute(toolCallId, nativeParams, signal, onUpdate, {
      ...ctx,
      cwd: resolvedWorkdir,
    });
  };
  return {
    ...nativeBash,
    // The host's description as an exact prefix, plus the owned purpose clause (T8). The seam's
    // sentence, when the arm appends it, lands after the clause; with the arm off the clause is
    // the only addition to the host's words.
    description: `${nativeBash.description} ${BASH_PURPOSE_CLAUSE}`,
    parameters: BashReplacementInputSchema,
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
