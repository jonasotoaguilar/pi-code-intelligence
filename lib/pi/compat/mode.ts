/**
 * Compatibility adapter: which integration mode is actually in effect for the running host.
 *
 * The adapter reads the host's own tool inventory (`getAllTools`) and decides ownership from the
 * source path the host reports. It never claims `replacement` from configuration: a session that
 * asks for replacement but registers no same-name tool runs `augmented`, and a host that cannot
 * report its inventory yields an explicit `unknown` rather than a guess (A-09, ADR-0009).
 */

import { isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { NATIVE_TOOL_NAMES, type Config } from "../../../contracts/config.ts";
import { detectHostCapabilities } from "../host/capabilities.ts";

/** Tools this package adds to the host's set, whatever the integration mode. */
export const PACKAGE_TOOL_NAMES = ["explore", "recall"] as const;

export type IntegrationMode = Config["integration"]["mode"];

/** This package's root, so an inventory path can be attributed to it without a second registry. */
const PACKAGE_ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));

export interface ToolOwner {
  readonly name: string;
  /** The source path the host reported for the tool; absent when it reported none. */
  readonly path?: string;
  /** The exposure the host reported, when it reported one. */
  readonly exposure?: string;
}

/**
 * The result of reading the host tool inventory once. `unknown` is not an empty registry: a host
 * that cannot report its tools proves no ownership, so no mode may be derived from it.
 */
export type ToolInventoryRead =
  | { readonly status: "known"; readonly owners: readonly ToolOwner[] }
  | { readonly status: "unknown"; readonly detail: string };

const UNREPORTED = "the host did not report its tool inventory";

function sourcePathOf(entry: object): string | undefined {
  const sourceInfo = (entry as { sourceInfo?: unknown }).sourceInfo;
  if (typeof sourceInfo !== "object" || sourceInfo === null) {
    return undefined;
  }
  const path = (sourceInfo as { path?: unknown }).path;
  return typeof path === "string" && path.length > 0 ? path : undefined;
}

/**
 * Reads the host tool inventory exactly once and validates it by index: every entry must be an own
 * object with a non-empty name. A missing capability, a throwing read, a non-array answer or a
 * malformed entry is `unknown`.
 */
export function readToolInventory(host: unknown): ToolInventoryRead {
  if (!detectHostCapabilities(host).getAllTools) {
    return { status: "unknown", detail: `${UNREPORTED} (getAllTools is absent)` };
  }
  let answer: unknown;
  try {
    answer = (host as { getAllTools: () => unknown }).getAllTools();
  } catch {
    return { status: "unknown", detail: `${UNREPORTED} (getAllTools threw)` };
  }
  if (!Array.isArray(answer)) {
    return { status: "unknown", detail: `${UNREPORTED} (the answer is not a list)` };
  }

  const owners: ToolOwner[] = [];
  for (let index = 0; index < answer.length; index += 1) {
    if (!Object.hasOwn(answer, index)) {
      return { status: "unknown", detail: `${UNREPORTED} (the answer has a hole)` };
    }
    const entry: unknown = answer[index];
    if (typeof entry !== "object" || entry === null) {
      return { status: "unknown", detail: `${UNREPORTED} (an entry is not a tool)` };
    }
    const name = (entry as { name?: unknown }).name;
    if (typeof name !== "string" || name.length === 0) {
      return { status: "unknown", detail: `${UNREPORTED} (an entry has no tool name)` };
    }
    const path = sourcePathOf(entry);
    const exposureRaw = (entry as { exposure?: unknown }).exposure;
    const exposure = typeof exposureRaw === "string" && exposureRaw.length > 0 ? exposureRaw : undefined;
    owners.push({
      name,
      ...(path === undefined ? {} : { path }),
      ...(exposure === undefined ? {} : { exposure }),
    });
  }
  return { status: "known", owners: Object.freeze(owners) };
}

/**
 * True when the host attributed the tool to a file inside this package. A synthetic path such as
 * `builtin:read` or a relative one names no file, so it is never this package's registration.
 */
function isOwnPath(path: string | undefined): boolean {
  if (path === undefined || !isAbsolute(path)) {
    return false;
  }
  const candidate = resolve(path);
  return candidate === PACKAGE_ROOT || candidate.startsWith(`${PACKAGE_ROOT}${sep}`);
}

/** A requested native name this package deliberately left to the host, and why. */
export interface ReplacementSkipReport {
  readonly name: string;
  readonly reason: string;
}

/**
 * What the pre-registration environment gate decided, from the environment alone: the host refuses
 * the tool inventory while extensions load, so ownership cannot be checked before registering
 * (ADR-0012, decision 2). A configured `replacement` mode is therefore never assumed harmless, and
 * this report says whether the gate declined and why.
 */
export interface ReplacementGateReport {
  readonly status: "allowed" | "declined";
  readonly reason: string;
  /** Same-name tools this package registered under the gate; empty when it declined. */
  readonly registered: readonly string[];
  /** Same-name tools registered hidden (`exposure: "hidden"`) under the gate. */
  readonly hidden?: readonly string[];
  /** Requested hidden names left native, with the reason each was skipped. */
  readonly hiddenSkipped?: readonly ReplacementSkipReport[];
  /** Requested names left native, with the reason each one was skipped. */
  readonly skipped: readonly ReplacementSkipReport[];
}

export interface IntegrationModeReport {
  /** The mode this session actually runs in; `unknown` when the host cannot report its tools. */
  readonly mode: IntegrationMode | "unknown";
  /** The mode configuration asked for. */
  readonly configured: IntegrationMode;
  /** Native names this package owns in the host inventory: the replacement, when there is one. */
  readonly replaced: readonly string[];
  /** Native names this package owns hidden: registered same-name, absent from every catalog. */
  readonly hidden: readonly string[];
  /** Requested hidden names the gate left native, with reasons. */
  readonly hiddenSkipped: readonly ReplacementSkipReport[];
  /** Native names another owner still holds, in the host's native order. */
  readonly preserved: readonly string[];
  /** Why the report says what it says; bounded, and shown by `doctor` when it is not the plain case. */
  readonly reason: string;
  /** The gate's decision; present only when the configuration asked for replacement. */
  readonly replacement?: ReplacementGateReport;
}

/**
 * Reports the mode in effect. Replacement needs observed ownership of a native name by this
 * package; with none, a configured replacement is reported as the `augmented` session it really
 * is, and the reason says so.
 */
export function reportIntegrationMode(
  host: unknown,
  integration: Config["integration"],
  replacement?: ReplacementGateReport,
): IntegrationModeReport {
  const configured = integration.mode;
  const gate = replacement === undefined ? {} : { replacement };
  const inventory = readToolInventory(host);
  if (inventory.status === "unknown") {
    return {
      mode: "unknown",
      configured,
      replaced: [],
      hidden: [],
      hiddenSkipped: replacement?.hiddenSkipped ?? [],
      preserved: [],
      reason: inventory.detail,
      ...gate,
    };
  }

  const ownerOf = new Map<string, ToolOwner>();
  for (const owner of inventory.owners) {
    if (!ownerOf.has(owner.name)) {
      ownerOf.set(owner.name, owner);
    }
  }
  const gateHidden = new Set(replacement?.hidden ?? []);
  const isHiddenName = (name: string): boolean => {
    const owner = ownerOf.get(name);
    return (
      isOwnPath(owner?.path) &&
      (owner?.exposure === "hidden" || gateHidden.has(name))
    );
  };
  const hidden = NATIVE_TOOL_NAMES.filter(isHiddenName);
  const replaced = NATIVE_TOOL_NAMES.filter(
    (name) => isOwnPath(ownerOf.get(name)?.path) && !hidden.includes(name as (typeof hidden)[number]),
  );
  const hiddenSkipped = replacement?.hiddenSkipped ?? [];
  const preserved = NATIVE_TOOL_NAMES.filter((name) => {
    const owner = ownerOf.get(name);
    return owner !== undefined && !isOwnPath(owner.path);
  });
  const extra = { hidden, hiddenSkipped };

  if (replaced.length > 0 || hidden.length > 0) {
    const parts: string[] = [];
    if (replaced.length > 0) parts.push(`actively replaces ${replaced.join(", ")}`);
    if (hidden.length > 0) parts.push(`hidden: ${hidden.join(", ")}`);
    return {
      mode: "replacement",
      configured,
      replaced,
      preserved,
      reason: `this package ${parts.join("; ")} in the host tool inventory`,
      ...extra,
      ...gate,
    };
  }

  const requested = configured === "replacement" ? [...integration.replaceTools] : [];
  if (requested.length > 0) {
    return {
      mode: "augmented",
      configured,
      replaced,
      preserved,
      ...extra,
      reason:
        `replacement was requested for ${requested.join(", ")} but this package registered no ` +
        `same-name tool${describeGate(replacement)}; the session runs augmented`,
      ...gate,
    };
  }

  return {
    mode: configured,
    configured,
    replaced,
    preserved,
    ...extra,
    reason: `configuration selects ${configured} and this package registered no same-name tool`,
    ...gate,
  };
}

/**
 * The gate's own reason, appended to the mode reason so a declined replacement is explained instead
 * of looking like an accident; the skipped names carry their own reasons in the report.
 */
function describeGate(replacement: ReplacementGateReport | undefined): string {
  if (replacement === undefined) {
    return "";
  }
  if (replacement.status === "declined") {
    return `; the pre-registration gate declined registration (${replacement.reason})`;
  }
  const skipped = replacement.skipped.map((entry) => `${entry.name} (${entry.reason})`);
  return skipped.length === 0 ? "" : `; left native: ${skipped.join(", ")}`;
}
