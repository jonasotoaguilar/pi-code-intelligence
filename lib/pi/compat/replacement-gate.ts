/**
 * Pre-registration environment gate for same-name tool replacement (ADR-0012, decision 2).
 *
 * The gate is the only guard that can run before registration. The host refuses its own tool
 * inventory while extensions load (`pi.getAllTools()` throws, observed in SPIKE-05b) and conflict
 * detection runs after every factory has returned, so ownership cannot be checked and the
 * environment is the whole evidence. The one known same-name registrar is Gentle Shell's
 * quiet-tools extension, so the gate declines whenever Gentle Shell is expected to be present
 * beside it.
 *
 * It fails closed in two ways: an environment it cannot read proves nothing, and a launcher marker
 * without quiet tools explicitly disabled is a same-name registrar this package cannot see. Both
 * decline, and a decline registers nothing and prints one diagnostic naming the reason and the two
 * ways to proceed.
 *
 * Everything here is pure over an environment mapping: no host call, no process, no file.
 */

import { HIDEABLE_TOOL_NAMES, type Config, type HideableToolName } from "../../../contracts/config.ts";
import type { ReplacementGateReport } from "./mode.ts";
import { APP_MARKER_ENV, CHILD_INJECTION_ENV, HOME_MARKER_ENV } from "./session.ts";

/** Gentle Shell's quiet-tools switch; `0` is the only value that disables it. */
export const QUIET_TOOLS_ENV = "GENTLE_PI_QUIET_TOOLS";
export const QUIET_TOOLS_DISABLED = "0";
/** The app marker's own value when this process runs under the Gentle Shell launcher. */
export const GENTLE_SHELL_APP = "gentle-shell";

/**
 * The three launcher markers ADR-0012 names, outermost process first. Only their presence is
 * reported, never their value, matching the provenance reader.
 */
export const SHELL_MARKER_ENVS = [APP_MARKER_ENV, HOME_MARKER_ENV, CHILD_INJECTION_ENV] as const;

const NO_MARKER_REASON = "no Gentle Shell marker is set, so no same-name registrar is expected";

export type ReplacementGateDecline = "quiet-tools-beside-shell" | "unreadable-environment";

export type ReplacementGateDecision =
  | {
      readonly status: "allowed";
      readonly reason: string;
      /** Names of the markers that were observed; never their values. */
      readonly markers: readonly string[];
    }
  | {
      readonly status: "declined";
      readonly code: ReplacementGateDecline;
      readonly reason: string;
      readonly markers: readonly string[];
    };

type EnvValue =
  | { readonly status: "read"; readonly value: string | undefined }
  | { readonly status: "unreadable"; readonly detail: string };

/** One environment read, where a throw and a non-string value are both "cannot be read". */
function readEnvValue(env: Readonly<Record<string, string | undefined>>, name: string): EnvValue {
  let value: unknown;
  try {
    value = env[name];
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { status: "unreadable", detail: `${name} threw when read: ${detail}` };
  }
  if (value === undefined) {
    return { status: "read", value: undefined };
  }
  if (typeof value !== "string") {
    return { status: "unreadable", detail: `${name} is not a string` };
  }
  return { status: "read", value };
}

interface ShellSignal {
  readonly markers: readonly string[];
  readonly quietToolsDisabled: boolean;
}

type ShellSignalRead =
  | { readonly status: "known"; readonly signal: ShellSignal }
  | { readonly status: "unknown"; readonly detail: string };

function readShellSignal(env: Readonly<Record<string, string | undefined>>): ShellSignalRead {
  const markers: string[] = [];
  for (const name of SHELL_MARKER_ENVS) {
    const read = readEnvValue(env, name);
    if (read.status === "unreadable") {
      return { status: "unknown", detail: read.detail };
    }
    // The app marker is only a marker at its launcher value; the others are markers when set.
    const present =
      name === APP_MARKER_ENV ? read.value === GENTLE_SHELL_APP : read.value !== undefined && read.value.length > 0;
    if (present) {
      markers.push(name);
    }
  }
  const quiet = readEnvValue(env, QUIET_TOOLS_ENV);
  if (quiet.status === "unreadable") {
    return { status: "unknown", detail: quiet.detail };
  }
  return { status: "known", signal: { markers, quietToolsDisabled: quiet.value === QUIET_TOOLS_DISABLED } };
}

/**
 * The decision for one environment. The order is the ADR's: an unreadable signal declines first,
 * then quiet tools explicitly disabled settles the question, then a launcher marker without that
 * switch declines.
 */
export function evaluateReplacementGate(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ReplacementGateDecision {
  const read = readShellSignal(env);
  if (read.status === "unknown") {
    return {
      status: "declined",
      code: "unreadable-environment",
      markers: [],
      reason: `the environment cannot be read (${read.detail}), so quiet-tools ownership cannot be proven absent`,
    };
  }
  const { markers, quietToolsDisabled } = read.signal;
  if (quietToolsDisabled) {
    return {
      status: "allowed",
      markers,
      reason:
        markers.length === 0
          ? NO_MARKER_REASON
          : `Gentle Shell markers are set (${markers.join(", ")}) and ${QUIET_TOOLS_ENV}=${QUIET_TOOLS_DISABLED} ` +
            "disables quiet tools, so no same-name registrar is expected",
    };
  }
  if (markers.length === 0) {
    return { status: "allowed", markers, reason: NO_MARKER_REASON };
  }
  return {
    status: "declined",
    code: "quiet-tools-beside-shell",
    markers,
    reason:
      `Gentle Shell markers are set (${markers.join(", ")}) and ${QUIET_TOOLS_ENV} is not ` +
      `${QUIET_TOOLS_DISABLED}, so Gentle Shell quiet tools are expected to register the same names`,
  };
}

export const QUIET_TOOLS_REMEDY =
  `Set ${QUIET_TOOLS_ENV}=0 to disable Gentle Shell quiet tools, or keep integration.mode "augmented"`;

/** The one line a declining gate prints: the reason, and both ways to proceed. */
export function replacementGateDiagnostic(
  decision: ReplacementGateDecision,
  requested: readonly string[],
): string {
  return (
    `code-intelligence: same-name replacement was requested for ${requested.join(", ")}; ` +
    `the pre-registration gate declined: ${decision.reason}. No same-name tool was registered. ` +
    `${QUIET_TOOLS_REMEDY}.`
  );
}

/* -------------------------------------------------------------------------- */
/* Registration plan                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Native names this package can replace. A name is admitted when its replacement preserves the
 * host's own result object — matching, hit order, exhaustiveness, notices, `details` and errors —
 * and adds only to the model-facing text, or (for `read`) adds selectors beside the native read.
 *
 * `grep` is admitted on that rule: the host streams ripgrep and builds its own grouped context,
 * match-limit notice and truncation details, and the replacement does not reproduce those bytes —
 * it returns them untouched, keeps `details` as the host's own value, and appends its structural
 * block to `content` only.
 *
 * `edit` is admitted on the same rule: every file of a batch is applied by the host's own edit
 * execution, so matching, BOM/CRLF splicing, the diff, `details` and every error string are the
 * host's, and the batch adds only the model-facing per-file lines. That is also what keeps it
 * inside the host's per-file mutation queue.
 *
 * `bash` is admitted on the same rule, by delegation rather than by reimplementation: the host's
 * own definition is spread, so `parameters`, `outputSchema`, the renderers and `execute` are the
 * host's, and what the replacement changes is prompt metadata only (`promptSnippet`,
 * `promptGuidelines`, one description sentence). Every field of every result — text, `details`,
 * `structuredContent`, `isError`, exit codes, timeout and truncation notices — is produced by the
 * host's own execution, so there is no result object this package could diverge on.
 */
export const IMPLEMENTED_REPLACEMENTS = ["read", "grep", "edit", "bash"] as const;

/**
 * Names the T7 catalog consolidation can hide: same-name definitions delegating to the host
 * factories, registered with `exposure: "hidden"` under this same gate. `grep` hiding reuses
 * the grep replacement definition parameterized on exposure; find/ls have minimal delegating
 * definitions. A name also in `replaceTools` stays an active replacement (config rejects the
 * overlap; the plan refuses it again so an in-memory integration can never do both).
 */
export const HIDEABLE_REPLACEMENTS = HIDEABLE_TOOL_NAMES;

function notReplacedReason(name: string): string {
  return `${name} is not replaced by this package; only read, grep, edit and bash are implemented, so it stays the host's own tool`;
}

export interface ReplacementRegistrationPlan {
  readonly mode: Config["integration"]["mode"];
  /** Native names the configuration asked for; empty in every mode but `replacement`. */
  readonly requested: readonly string[];
  /** The gate's decision; absent when no replacement was requested, so no question was asked. */
  readonly gate?: ReplacementGateDecision;
  /** Same-name tools this package registers now. */
  readonly registered: readonly string[];
  /** Requested names left to the host, each with the reason it was skipped. */
  readonly skipped: readonly { readonly name: string; readonly reason: string }[];
  /** Names `hideTools` asked to hide, deduplicated in config order. */
  readonly hiddenRequested: readonly string[];
  /** Same-name tools registered with `exposure: "hidden"` now. */
  readonly hidden: readonly string[];
  /** Requested hidden names not registered, each with its reason. */
  readonly hiddenSkipped: readonly { readonly name: string; readonly reason: string }[];
}

/**
 * Applies the gate to the configured names. Registration happens only for a name that is
 * implemented, requested and covered by an allowing gate; every other requested name is skipped
 * with a reason instead of being silently dropped.
 */
export function planReplacementRegistration(
  integration: Config["integration"],
  env: Readonly<Record<string, string | undefined>> = process.env,
): ReplacementRegistrationPlan {
  if (integration.mode !== "replacement") {
    return { mode: integration.mode, requested: [], registered: [], skipped: [], hiddenRequested: [], hidden: [], hiddenSkipped: [] };
  }

  const requested = [...integration.replaceTools];
  const gate = evaluateReplacementGate(env);
  const registered: string[] = [];
  const skipped: Array<{ readonly name: string; readonly reason: string }> = [];

  for (const name of requested) {
    if (!(IMPLEMENTED_REPLACEMENTS as readonly string[]).includes(name)) {
      skipped.push({ name, reason: notReplacedReason(name) });
    } else if (gate.status === "declined") {
      skipped.push({ name, reason: gate.reason });
    } else {
      registered.push(name);
    }
  }

  // T7 hidden registrations: same gate, same moment. Dedupe here too (config validation
  // rejects duplicates in a layer; an in-memory integration must not register twice).
  const hiddenRequested: string[] = [];
  const hidden: string[] = [];
  const hiddenSkipped: Array<{ readonly name: string; readonly reason: string }> = [];
  for (const raw of integration.hideTools ?? []) {
    const name = raw as string;
    if (!(HIDEABLE_TOOL_NAMES as readonly string[]).includes(name)) {
      hiddenSkipped.push({ name, reason: `${name} cannot be hidden; only grep, find and ls are hideable` });
      continue;
    }
    if (hiddenRequested.includes(name)) continue;
    hiddenRequested.push(name);
    if ((requested as readonly string[]).includes(name)) {
      hiddenSkipped.push({
        name,
        reason: `${name} is also in replaceTools, so it stays actively replaced and declared; remove it from hideTools or replaceTools`,
      });
    } else if (gate.status === "declined") {
      hiddenSkipped.push({ name, reason: gate.reason });
    } else {
      hidden.push(name as HideableToolName);
    }
  }

  return {
    mode: integration.mode,
    requested,
    gate,
    registered: Object.freeze(registered),
    skipped,
    hiddenRequested: Object.freeze(hiddenRequested),
    hidden: Object.freeze(hidden),
    hiddenSkipped,
  };
}

/** The plan as the compatibility adapter reports it; `undefined` when no replacement was asked for. */
export function replacementGateReport(
  plan: ReplacementRegistrationPlan,
): ReplacementGateReport | undefined {
  if (plan.gate === undefined) {
    return undefined;
  }
  return {
    status: plan.gate.status,
    reason: plan.gate.reason,
    registered: plan.registered,
    skipped: plan.skipped,
    hidden: plan.hidden,
    hiddenSkipped: plan.hiddenSkipped,
  };
}
