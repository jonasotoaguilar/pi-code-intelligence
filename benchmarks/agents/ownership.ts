import type { ArmDefinition, ReplacedToolName, ToolOwner, ToolOwnership } from "./types.ts";
import { REPLACED_TOOL_NAMES } from "./types.ts";

/**
 * Ownership evidence for the same-name surface: which implementation answered `read`, `grep` and
 * `edit` in a cell.
 *
 * The session event stream cannot answer this. `message_end` carries the tool declarations Pi built
 * from `toToolDeclaration`, which holds a name, a description and the parameters — no owner, no
 * source path, nothing that says who registered it — and no RPC command lists the tool registry.
 * The one record that does carry an owner is the tool inventory the host exposes to an extension
 * (`getAllTools()`, each entry with the `path` of the resource that registered it, `builtin:<name>`
 * for the host's own tools). This module reads that inventory as data and never guesses: a name it
 * cannot place is `unknown`, which an arm that claimed the replacement treats as a failure.
 *
 * `benchmarks/agents/extensions/tool-owner.ts` is the recorder that writes the inventory; it is
 * loaded only for an arm that claims a replacement, so a native baseline stays bare Pi.
 */

/** Environment variable naming the file the recorder writes. */
export const TOOL_OWNER_OUT_ENV = "PI_BENCH_TOOL_OWNER_OUT";
/** File name inside the cell's isolated agent directory. */
export const TOOL_OWNER_FILE = "tool-owner.json";
/** The recorder, relative to the package root. */
export const TOOL_OWNER_RECORDER = "benchmarks/agents/extensions/tool-owner.ts";
/** Shape version of the record, so an unreadable future shape is `unknown`, not misread. */
export const TOOL_OWNER_RECORD_VERSION = 1;
/** Prefix the host gives a path that names no file, for example `builtin:read`. */
export const BUILTIN_TOOL_PATH_PREFIX = "builtin:";

/** Every name undecided: the state of a cell with no record, and of an arm that claims nothing. */
export function unknownOwnership(): ToolOwnership {
  const ownership: Record<ReplacedToolName, ToolOwner> = {
    read: "unknown",
    grep: "unknown",
    edit: "unknown",
    bash: "unknown",
  };
  return ownership;
}

function objectAt(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringAt(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** One entry of the recorder's `tools` list, as much of it as decides an owner. */
interface ToolOwnerRecord {
  readonly path: string | undefined;
  /** How many entries named this tool; anything but exactly one decides no owner. */
  readonly count: number;
}

/** The recorder's entries by tool name; a malformed record yields no entries at all. */
function entriesByName(inventory: unknown): ReadonlyMap<string, ToolOwnerRecord> {
  const entries = new Map<string, ToolOwnerRecord>();
  const record = objectAt(inventory);
  if (record === undefined || record["version"] !== TOOL_OWNER_RECORD_VERSION) {
    return entries;
  }
  const tools = record["tools"];
  if (!Array.isArray(tools)) {
    return entries;
  }
  for (const entry of tools) {
    const object = objectAt(entry);
    const name = object === undefined ? undefined : stringAt(object["name"]);
    if (name === undefined) {
      continue;
    }
    const prior = entries.get(name);
    entries.set(name, {
      path: prior?.path ?? (object === undefined ? undefined : stringAt(object["path"])),
      count: (prior?.count ?? 0) + 1,
    });
  }
  return entries;
}

/**
 * The owner of one name, decided only by the resource path the host reports for it:
 * an accepted replacement path is the replacement, `builtin:<name>` is the host's own tool, and
 * anything else — another extension, a missing path, no entry, or a second registration of the
 * same name (no single owner) — is `unknown`.
 */
function ownerOf(name: ReplacedToolName, entry: ToolOwnerRecord | undefined, acceptedPaths: readonly string[]): ToolOwner {
  const path = entry?.path;
  if (path === undefined || path.length === 0 || entry?.count !== 1) {
    return "unknown";
  }
  if (acceptedPaths.includes(path)) {
    return "replacement";
  }
  if (path === `${BUILTIN_TOOL_PATH_PREFIX}${name}`) {
    return "native";
  }
  return "unknown";
}

/** Extra accepted replacement paths per name, beyond the package entry point. */
export type ExtraReplacementPaths = Readonly<Partial<Record<ReplacedToolName, readonly string[]>>>;

/** Which implementation answered each replaced name, from the recorder's record. */
export function ownershipFromInventory(
  inventory: unknown,
  packageExtensionPath: string,
  extraReplacementPaths?: ExtraReplacementPaths,
): ToolOwnership {
  const entries = entriesByName(inventory);
  const ownership: Record<ReplacedToolName, ToolOwner> = { ...unknownOwnership() };
  for (const name of REPLACED_TOOL_NAMES) {
    const accepted = [packageExtensionPath, ...(extraReplacementPaths?.[name] ?? [])];
    ownership[name] = ownerOf(name, entries.get(name), accepted);
  }
  return ownership;
}

/**
 * The bench grep extension an arm itself declares, resolved against the package root derived
 * from `packageExtensionPath` (`<root>/extensions/index.ts`). GXP arms (S73) deliberately load
 * only `benchmarks/agents/extensions/grep-v1.ts` and suppress the product extension, so that
 * bench extension — not the package entry point — is their single `grep` owner. The path is
 * derived from the arm's own `extensions` declaration (exactly one `grep-v1.ts` entry, resolved
 * from the package root the caller already computed) rather than hardcoded here, and it is
 * accepted only for `grep`, only when the arm claims `grep`, and only when the inventory holds
 * exactly one `grep` registration (enforced in `ownerOf`). Every other name and arm keeps the
 * package-entry-point rule unchanged.
 */
function benchGrepReplacementPaths(arm: ArmDefinition, packageExtensionPath: string): readonly string[] {
  if (!claimedNames(arm).includes("grep")) {
    return [];
  }
  const suffix = "/extensions/index.ts";
  if (!packageExtensionPath.endsWith(suffix)) {
    return [];
  }
  const packageRoot = packageExtensionPath.slice(0, -suffix.length);
  const declared = (arm.extensions ?? []).filter((extension) => extension.endsWith("/grep-v1.ts"));
  if (declared.length !== 1 || packageRoot.length === 0) {
    return [];
  }
  return [`${packageRoot}/${declared[0]}`];
}

/** What one cell's record says, plus one failure line per claim it did not meet. */
export interface OwnershipAssessment {
  readonly ownership: ToolOwnership;
  /** Empty when every name the arm claims was answered by this package. */
  readonly failures: readonly string[];
}

/** The names an arm claims to replace; empty for every arm that registers nothing over the host. */
function claimedNames(arm: ArmDefinition): readonly string[] {
  if (arm.integration?.mode !== "replacement") {
    return [];
  }
  return [...arm.integration.replaceTools];
}

function failureLine(arm: ArmDefinition, name: string, owner: ToolOwner, inventory: unknown): string {
  const claim = `arm ${arm.id} claims to replace ${name}, but `;
  if (owner === "native") {
    return `${claim}the host's own tool answered: the cell's tool record names ${
      `${BUILTIN_TOOL_PATH_PREFIX}${name}`
    }`;
  }
  if (inventory === undefined) {
    return `${claim}no ownership record decided it: no record was written`;
  }
  const entry = entriesByName(inventory).get(name);
  if (entry !== undefined && entry.count > 1) {
    return `${claim}no ownership record decided it: the cell's tool record names ${name} ${entry.count} times, so no single owner decided it`;
  }
  const observed = entry?.path;
  if (observed === undefined) {
    return `${claim}no ownership record decided it: the cell's tool record has no owner for ${name}`;
  }
  return `${claim}no ownership record decided it: the cell's tool record names ${observed}, which is not this package`;
}

/**
 * The ownership a cell can be trusted with. An arm that claims a replacement and whose record does
 * not show it is a cell that measured something else, so it reports one failure per unmet claim
 * instead of being recorded as a result.
 */
export function assessOwnership(
  arm: ArmDefinition,
  inventory: unknown,
  packageExtensionPath: string,
): OwnershipAssessment {
  const benchGrepPaths = benchGrepReplacementPaths(arm, packageExtensionPath);
  const ownership = ownershipFromInventory(inventory, packageExtensionPath, benchGrepPaths.length > 0 ? { grep: benchGrepPaths } : undefined);
  const failures = claimedNames(arm)
    .filter((name) => ownership[name as ReplacedToolName] !== "replacement")
    .map((name) => failureLine(arm, name, ownership[name as ReplacedToolName] ?? "unknown", inventory));
  return { ownership, failures };
}
