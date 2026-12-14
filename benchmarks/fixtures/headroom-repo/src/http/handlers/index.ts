/**
 * The handler modules.
 *
 * Nothing imports a module from this directory statically: the router builds the specifier from the
 * route table, so every handler is loaded by id. A handler that records an entry appends it through
 * the domain barrel and never through the store module, which keeps the transport free of a storage
 * implementation.
 */
export type { HandlerModule } from "../types.ts";
