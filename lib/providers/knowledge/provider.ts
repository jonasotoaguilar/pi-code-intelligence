import type {
  EvidenceOutcome,
  EvidenceResult,
  ExtractRequest,
  KnowledgeCapabilities,
  Outcome,
  ResourceCandidate,
  ResourceQuery,
} from "../../../contracts/evidence.ts";
import type { KnowledgeProvider } from "../../../contracts/ports.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import { discoverResources } from "./discovery.ts";
import { extractKnowledge } from "./extract.ts";
import { withKnowledgeLimits, type KnowledgeLimits } from "./limits.ts";

/**
 * Documentation and configuration provider (TECHNICAL_SPEC §3.2, ADR-0011).
 *
 * A peer of the structural and textual adapters behind the published `KnowledgeProvider` port:
 * bounded discovery of candidate locations, then on-demand extraction of verified spans from
 * current bytes. It never renders, never calls the Pi host, never runs repository content and
 * never fetches anything, and `index` stays `false` because no persistent index exists.
 */

export interface KnowledgeProviderOptions {
  /** Tightens the bounded defaults in `limits.ts`; absent values keep the default. */
  readonly limits?: Partial<KnowledgeLimits>;
}

export function createKnowledgeProvider(options: KnowledgeProviderOptions = {}): KnowledgeProvider {
  const limits = withKnowledgeLimits(options.limits);

  return {
    capabilities(): KnowledgeCapabilities {
      return {
        kinds: ["docs", "config", "unknown"] as const,
        structuredFormats: ["markdown", "json", "yaml", "toml"] as const,
        lineFallback: true,
        cancellation: true,
        index: false,
      };
    },

    async discover(
      ctx: RequestContext,
      query: ResourceQuery,
    ): Promise<Outcome<EvidenceResult<ResourceCandidate>>> {
      return await discoverResources(ctx, query, limits);
    },

    async extract(ctx: RequestContext, request: ExtractRequest): Promise<EvidenceOutcome> {
      return await extractKnowledge(ctx, request, limits);
    },

    async close(): Promise<void> {
      // Nothing is held open: extraction reads current bytes on demand.
    },
  };
}
