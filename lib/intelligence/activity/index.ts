/**
 * Repository Activity (ADR-0019, T5) public surface for the composition
 * root. The experimental `activity_search`/`activity_get` tools are
 * registered by the parent only while `features.repositoryActivity` is on;
 * this module owns no registration and no storage.
 */

export * from "./types.ts";
export {
  buildCommitIndex,
  computeCoChange,
  coChangeFor,
  extractExplicitRefs,
  parseCommitLogOutput,
  parseTrailers,
  COMMIT_INDEX_ENV,
  DEFAULT_INDEX_MAX_OUTPUT_BYTES,
  DEFAULT_INDEX_TIMEOUT_MS,
  DEFAULT_MAX_COMMITS,
  HARD_INDEX_MAX_OUTPUT_BYTES,
  HARD_MAX_COMMITS,
  LOW_HISTORY_THRESHOLD,
  type BuildCommitIndexOptions,
  type ChangedSymbolsExtractor,
  type CoChangeEntry,
  type CommitIndex,
  type CommitIndexStatus,
  type CommitRecord,
  type CommitRecordDraft,
} from "./commit-index.ts";
export {
  createGhStructuredAdapter,
  parseGhItem,
  GH_JSON_FIELDS,
  type GhAdapterOptions,
  type StructuredActivityItem,
  type StructuredActivityProvider,
  type StructuredGetArgs,
  type StructuredGetOutcome,
  type StructuredSearchArgs,
  type StructuredSearchOutcome,
} from "./structured.ts";
export {
  createActivityService,
  DEFAULT_PATCH_BYTES,
  DEFAULT_SEARCH_LIMIT,
  HARD_GET_ENTRIES,
  HARD_PATCH_BYTES,
  HARD_SEARCH_LIMIT,
  HARD_SEARCH_OFFSET,
  type ActivityService,
  type ActivityServiceOptions,
} from "./service.ts";
