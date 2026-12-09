/**
 * Host capability probe.
 *
 * The extension factory receives whatever object the running Pi host passes in.
 * Capabilities are detected by shape, not by version, so a host that omits an
 * optional registration method degrades instead of failing the extension load.
 */

export const HOST_CAPABILITIES = [
  "registerTool",
  "registerCommand",
  "registerFlag",
  "registerToolRenderer",
  "getAllTools",
  "getActiveTools",
  "setActiveTools",
] as const;

export type HostCapability = (typeof HOST_CAPABILITIES)[number];

export type HostCapabilities = Record<HostCapability, boolean>;

function isCallable(host: object, name: HostCapability): boolean {
  try {
    return typeof (host as Record<string, unknown>)[name] === "function";
  } catch {
    return false;
  }
}

/** Report which parts of the documented Pi host contract exist on `host`. Never throws. */
export function detectHostCapabilities(host: unknown): HostCapabilities {
  const inspectable =
    (typeof host === "object" && host !== null) || typeof host === "function";

  const capabilities = {} as HostCapabilities;
  for (const name of HOST_CAPABILITIES) {
    capabilities[name] = inspectable && isCallable(host as object, name);
  }
  return capabilities;
}

/**
 * The result of reading the host allowlist once. `unknown` is not an empty permission list: a host
 * that cannot report its tools has authorized nothing (A-11, W-07).
 */
export type ToolListRead =
  | { readonly status: "known"; readonly tools: readonly string[] }
  | { readonly status: "unknown"; readonly detail: string };

const UNREPORTED = "the host did not report the active tool set";

/**
 * A tool allowlist value, validated by index so that neither a hole nor an inherited value can
 * supply a permission: every index must be an own non-empty string property, and nothing beyond
 * the indexes may be enumerable. The returned list is a frozen copy, so the caller's array cannot
 * be changed under a call that already accepted it.
 */
export function validatedToolList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const tools: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      return undefined;
    }
    const entry: unknown = value[index];
    if (typeof entry !== "string" || entry.length === 0) {
      return undefined;
    }
    tools.push(entry);
  }
  if (Object.keys(value).length !== tools.length) {
    return undefined;
  }
  return Object.freeze(tools);
}

/**
 * Reads the tool allowlist exactly once and validates it by index, never through an iterator. A
 * missing capability, a throwing read, a non-array answer or a list that is not made of own tool
 * names is `unknown`; the caller denies the call.
 */
export function readActiveTools(host: unknown): ToolListRead {
  if (!detectHostCapabilities(host).getActiveTools) {
    return { status: "unknown", detail: `${UNREPORTED} (getActiveTools is absent)` };
  }
  let answer: unknown;
  try {
    answer = (host as { getActiveTools: () => unknown }).getActiveTools();
  } catch {
    return { status: "unknown", detail: `${UNREPORTED} (getActiveTools threw)` };
  }
  const tools = validatedToolList(answer);
  if (tools === undefined) {
    return { status: "unknown", detail: `${UNREPORTED} (the answer is not a list of tool names)` };
  }
  return { status: "known", tools };
}
