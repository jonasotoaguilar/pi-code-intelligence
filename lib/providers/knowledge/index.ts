/**
 * Knowledge provider public surface: the factory is the module's API; the per-format scanners
 * stay internal so no caller can pin a parser that the provider does not offer.
 */

export { createKnowledgeProvider, type KnowledgeProviderOptions } from "./provider.ts";
export type { KnowledgeLimits } from "./limits.ts";
