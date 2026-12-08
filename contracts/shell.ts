import Type, { type Static } from "typebox";
import {
  AttributionSchema,
  CompletenessSchema,
  ExecutionOutcomeSchema,
  type Attribution,
  type Completeness,
  type ExecutionOutcome,
} from "./results.ts";

/**
 * Shell observation contract from docs/SHELL_EXECUTION.md §4.1. Execution status and
 * completeness are the shared vocabulary in `./results.ts`; a static candidate is never an
 * execution observation, and only the host can produce a `host-verified` attribution.
 */

const strict = { additionalProperties: false } as const;
const byteOffset = Type.Integer({ minimum: 0 });

export const SCRIPT_SHAPES = ["simple", "pipeline", "list", "mixed", "opaque"] as const;

export const ScriptShapeSchema = Type.Union([
  Type.Literal("simple"),
  Type.Literal("pipeline"),
  Type.Literal("list"),
  Type.Literal("mixed"),
  Type.Literal("opaque"),
]);
export type ScriptShape = Static<typeof ScriptShapeSchema>;

/**
 * A command span that static analysis suggests. `startByte`/`endByte` are UTF-8 byte offsets into
 * the original command string and `commandWord` is a hint: an alias, function or expansion can
 * change what actually runs, and nothing here proves the span executed.
 */
export const CandidateOperationSchema = Type.Object(
  {
    startByte: byteOffset,
    endByte: byteOffset,
    kind: Type.String({ minLength: 1 }),
    commandWord: Type.Optional(Type.String({ minLength: 1 })),
  },
  strict,
);
export type CandidateOperation = Static<typeof CandidateOperationSchema>;

export const REPORTED_STATUSES = ["pass", "fail", "unknown"] as const;

/** A block of observed output and what the adapter may claim about it. */
export const ObservedBlockSchema = Type.Object(
  {
    startByte: byteOffset,
    endByte: byteOffset,
    kind: Type.String({ minLength: 1 }),
    attribution: AttributionSchema,
    /** Only a trusted host observation may set this; format recognition may not. */
    childExitCode: Type.Optional(Type.Integer()),
    reportedStatus: Type.Optional(
      Type.Union([Type.Literal("pass"), Type.Literal("fail"), Type.Literal("unknown")]),
    ),
    completeness: CompletenessSchema,
  },
  strict,
);
export type ObservedBlock = Static<typeof ObservedBlockSchema>;

export const ShellObservationSchema = Type.Object(
  {
    scriptId: Type.String({ minLength: 1 }),
    shape: ScriptShapeSchema,
    /** Actual execution backend, or `unknown` when it could not be identified. */
    shellDialect: Type.String({ minLength: 1 }),
    initialCwd: Type.String({ minLength: 1 }),
    candidateOperations: Type.Array(CandidateOperationSchema),
    outcome: ExecutionOutcomeSchema,
    capture: CompletenessSchema,
    observedBlocks: Type.Array(ObservedBlockSchema),
  },
  strict,
);
export type ShellObservation = Static<typeof ShellObservationSchema>;

export type { Attribution, Completeness, ExecutionOutcome };
