import type { GatewayRequest, GatewayResponse } from "../types.ts";

/**
 * Handler modules, named as strings. The module is loaded at request time, so the module that
 * ends up running is not the one a static import graph can point at.
 */
const HANDLER_MODULES: Readonly<Record<string, string>> = {
  refresh: "./refresh.ts",
  status: "./status.ts",
};

/** The export each handler module must provide, keyed by request name. */
const HANDLER_EXPORTS: Readonly<Record<string, string>> = {
  refresh: "handleRefresh",
  status: "handleStatus",
};

export type HandlerName = keyof typeof HANDLER_MODULES;

/** One handler module, as loaded at request time. */
type HandlerModule = Readonly<Record<string, unknown>>;

/**
 * Loads the handler the request name selects. `undefined` means "no such handler"; a module that
 * loads but exports no handler is an error, because the deployment is then broken.
 */
export async function resolveHandler(
  name: string,
): Promise<((request: GatewayRequest) => GatewayResponse) | undefined> {
  const specifier = HANDLER_MODULES[name];
  if (specifier === undefined) {
    return undefined;
  }
  const loaded = (await import(specifier)) as HandlerModule;
  const exportName = HANDLER_EXPORTS[name];
  const candidate = exportName === undefined ? undefined : loaded[exportName];
  if (typeof candidate !== "function") {
    throw new Error(`handler module ${specifier} exports no ${exportName ?? "handler"}`);
  }
  return candidate as (request: GatewayRequest) => GatewayResponse;
}
