import type { SourceProvider, SourceReadOptions } from "../../contracts/ports.ts";
import type { RequestContext } from "../../contracts/workspace.ts";
import type { SourceReadOutcome, SourceRequest } from "../../contracts/evidence.ts";
import { DEFAULT_MAX_LINES, readSourceRange } from "../workspace/source.ts";

/**
 * Filesystem provider: authoritative current bytes.
 *
 * It adds nothing to verification itself — reads go through the scope guard and
 * the hash/range check in `lib/workspace/source` — but it is the fallback when
 * a structural or textual backend is absent, so its limits are explicit.
 */

export interface FilesystemProviderOptions {
  /** Bounded range size; a longer request is reported as `partial`. */
  maxLines?: number;
}

export function createFilesystemProvider(options: FilesystemProviderOptions = {}): SourceProvider {
  return {
    async readSource(
      ctx: RequestContext,
      request: SourceRequest,
      readOptions: SourceReadOptions = {},
    ): Promise<SourceReadOutcome> {
      return await readSourceRange(ctx, request, {
        maxLines: readOptions.maxLines ?? options.maxLines ?? DEFAULT_MAX_LINES,
      });
    },
  };
}
