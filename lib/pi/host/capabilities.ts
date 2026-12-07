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
