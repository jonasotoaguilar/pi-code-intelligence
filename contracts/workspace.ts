import Type, { type Static } from "typebox";
import Value from "typebox/value";

/**
 * Workspace identity and the per-call request scope.
 *
 * These schemas describe the serializable projection of a request only: the
 * cancellation `AbortSignal` of a `RequestContext` is process-local and
 * deliberately absent, so no schema validation can serialize it.
 */

const strict = { additionalProperties: false } as const;

/**
 * A checkout, not a branch: `root` is the canonical filesystem root of the
 * checkout and `gitCommonDir` is the directory shared by its linked worktrees.
 * `head` and `branch` are metadata for provenance and are never part of the id.
 */
export const WorkspaceIdentitySchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    root: Type.String({ minLength: 1 }),
    gitCommonDir: Type.Optional(Type.String({ minLength: 1 })),
    gitDir: Type.Optional(Type.String({ minLength: 1 })),
    head: Type.Optional(Type.String({ minLength: 1 })),
    branch: Type.Optional(Type.String({ minLength: 1 })),
  },
  strict,
);
export type WorkspaceIdentity = Static<typeof WorkspaceIdentitySchema>;

/**
 * What a call may read. `readRoots` are the only readable trees; edit
 * allowlists and tool permissions are not read grants.
 */
export const AuthorizedScopeSchema = Type.Object(
  {
    readRoots: Type.Array(Type.String({ minLength: 1 })),
    allowedTools: Type.Array(Type.String()),
    policyVersion: Type.String({ minLength: 1 }),
  },
  strict,
);
export type AuthorizedScope = Static<typeof AuthorizedScopeSchema>;

/** Everything a provider needs to bound and attribute one call. */
export const RequestContextDataSchema = Type.Object(
  {
    workspace: WorkspaceIdentitySchema,
    sessionId: Type.String({ minLength: 1 }),
    branchId: Type.String({ minLength: 1 }),
    callId: Type.String({ minLength: 1 }),
    parentCallId: Type.Optional(Type.String({ minLength: 1 })),
    role: Type.String({ minLength: 1 }),
    modelProfile: Type.String({ minLength: 1 }),
    authorizedScope: AuthorizedScopeSchema,
    /** Remaining budget for this call in milliseconds; a positive integer. */
    deadlineMs: Type.Integer({ minimum: 1 }),
  },
  strict,
);
export type RequestContextData = Static<typeof RequestContextDataSchema>;

export interface RequestContext extends RequestContextData {
  /** Cancellation for this call. Never serialized, persisted or validated. */
  readonly signal: AbortSignal;
}

export function isRequestContextData(value: unknown): value is RequestContextData {
  return Value.Check(RequestContextDataSchema, value);
}

export function isWorkspaceIdentity(value: unknown): value is WorkspaceIdentity {
  return Value.Check(WorkspaceIdentitySchema, value);
}
