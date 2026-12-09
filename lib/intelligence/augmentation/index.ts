/**
 * E02 selective auto-augmentation: the pure rules, the delimited block and the recorded gaps.
 *
 * The orchestration that reaches the knowledge provider lives where the result is owned — the `read`
 * replacement (`lib/pi/tools/read.ts`) and the Bash result hook (`lib/pi/hooks/bash-result.ts`) — so
 * this module stays free of I/O, host access and configuration.
 */

export {
  AUGMENTATION_ANNOTATION_CLOSE,
  AUGMENTATION_ANNOTATION_OPEN,
  MAX_ANNOTATION_LINE_CHARS,
  MAX_ANNOTATION_LINES,
  annotationBlock,
  appendAnnotation,
  hashLabel,
} from "./annotation.ts";
export { bashSearchObservation, type BashSearchObservationInput } from "./bash-search.ts";
export {
  MAX_CONSTRAINT_CHARS,
  pathTerms,
  readCandidate,
  relatedConstraintLine,
  spanUnitLine,
  unitLine,
  type ConstraintDocument,
  type ReadCandidate,
  type RelatedConstraintQuery,
  type VerifiedSpan,
  type VerifiedUnit,
} from "./documents.ts";
export { AUGMENTATION_LIMITATIONS, type AugmentationLimitation, type AugmentationSurface } from "./limitations.ts";
