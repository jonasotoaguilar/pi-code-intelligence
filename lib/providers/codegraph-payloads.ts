import Type, { type Static } from "typebox";

/**
 * The CodeGraph CLI JSON shapes this provider consumes (asserted against CLI
 * 1.6.5). They are validated before use: an unknown shape is a backend failure,
 * never an empty result. Only the fields the provider reads are required, so an
 * additive CLI release does not break the contract.
 */

const integer = Type.Integer();
const lineNumber = Type.Integer({ minimum: 1 });

export const StatusPayloadSchema = Type.Object({
  initialized: Type.Boolean(),
  version: Type.Optional(Type.String()),
  projectPath: Type.Optional(Type.String()),
  lastIndexed: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  fileCount: Type.Optional(integer),
  nodeCount: Type.Optional(integer),
  edgeCount: Type.Optional(integer),
  languages: Type.Optional(Type.Array(Type.String())),
  // An uninitialized project reports only `initialized`, `version` and `lastIndexed`.
  pendingChanges: Type.Optional(Type.Object({ added: integer, modified: integer, removed: integer })),
  rebuildInProgress: Type.Optional(Type.Boolean()),
  index: Type.Optional(
    Type.Object({
      builtWithVersion: Type.Optional(Type.String()),
      state: Type.String(),
      reindexRecommended: Type.Optional(Type.Boolean()),
      filesWithParseErrors: Type.Optional(integer),
      filesNeedingReindex: Type.Optional(integer),
    }),
  ),
});
export type StatusPayload = Static<typeof StatusPayloadSchema>;

const NodeSchema = Type.Object({
  id: Type.String(),
  kind: Type.String(),
  name: Type.String(),
  qualifiedName: Type.Optional(Type.String()),
  filePath: Type.String(),
  language: Type.Optional(Type.String()),
  startLine: lineNumber,
  endLine: lineNumber,
  startColumn: Type.Optional(Type.Integer()),
  endColumn: Type.Optional(Type.Integer()),
  signature: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  isExported: Type.Optional(Type.Boolean()),
});

export const QueryPayloadSchema = Type.Array(Type.Object({ node: NodeSchema, score: Type.Optional(Type.Number()) }));
export type QueryPayload = Static<typeof QueryPayloadSchema>;

const SymbolRefSchema = Type.Object({
  id: Type.Optional(Type.String()),
  name: Type.String(),
  kind: Type.Optional(Type.String()),
  filePath: Type.String(),
  startLine: Type.Optional(integer),
  qualifiedName: Type.Optional(Type.String()),
  language: Type.Optional(Type.String()),
});

// The top-level `callers`/`callees` arrays of codegraph 1.6.5 carry no node id; the nested ones do.
const RelationEntrySchema = Type.Object({
  id: Type.Optional(Type.String()),
  name: Type.String(),
  kind: Type.Optional(Type.String()),
  filePath: Type.String(),
  startLine: Type.Optional(integer),
  relationships: Type.Optional(Type.Array(Type.String())),
  lines: Type.Optional(Type.Array(integer)),
  recursive: Type.Optional(Type.Boolean()),
});

const EdgeSchema = Type.Object({
  source: Type.String(),
  target: Type.String(),
  kind: Type.String(),
  line: Type.Optional(integer),
  column: Type.Optional(integer),
  metadata: Type.Optional(
    Type.Object({
      confidence: Type.Optional(Type.Number()),
      resolvedBy: Type.Optional(Type.String()),
      refName: Type.Optional(Type.String()),
    }),
  ),
});

export const RelationPayloadSchema = Type.Object({
  symbol: Type.String(),
  ambiguous: Type.Boolean(),
  definitions: Type.Array(
    Type.Object({
      definition: SymbolRefSchema,
      roots: Type.Optional(Type.Array(Type.String())),
      callers: Type.Optional(Type.Array(RelationEntrySchema)),
      callees: Type.Optional(Type.Array(RelationEntrySchema)),
      edges: Type.Optional(Type.Array(EdgeSchema)),
      total: Type.Optional(integer),
      limit: Type.Optional(integer),
      truncated: Type.Optional(Type.Boolean()),
    }),
  ),
  callers: Type.Optional(Type.Array(RelationEntrySchema)),
  callees: Type.Optional(Type.Array(RelationEntrySchema)),
  total: Type.Optional(integer),
  limit: Type.Optional(integer),
  truncated: Type.Optional(Type.Boolean()),
});
export type RelationPayload = Static<typeof RelationPayloadSchema>;

const AffectedSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  kind: Type.String(),
  filePath: Type.String(),
  startLine: lineNumber,
});

export const ImpactPayloadSchema = Type.Object({
  symbol: Type.String(),
  depth: Type.Integer(),
  affected: Type.Array(AffectedSchema),
  truncated: Type.Optional(Type.Boolean()),
  nodeCount: Type.Optional(integer),
  edgeCount: Type.Optional(integer),
  definitions: Type.Optional(
    Type.Array(
      Type.Object({
        definition: SymbolRefSchema,
        affected: Type.Optional(Type.Array(AffectedSchema)),
        edges: Type.Optional(Type.Array(EdgeSchema)),
        nodeCount: Type.Optional(integer),
        edgeCount: Type.Optional(integer),
      }),
    ),
  ),
});
export type ImpactPayload = Static<typeof ImpactPayloadSchema>;
