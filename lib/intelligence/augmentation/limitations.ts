/**
 * E02: the surfaces this arm deliberately does not annotate, recorded where the code lives.
 *
 * A limitation that is only in a pull-request description is a silent gap the next reader has to
 * rediscover. Each entry names the surface, what is absent and why the absent part is a decision
 * rather than an unfinished one.
 */

export type AugmentationSurface = "read" | "grep" | "bash";

export interface AugmentationLimitation {
  readonly id: "grep-augmented" | "read-enumeration" | "read-json-plain" | "bash-search";
  readonly surface: AugmentationSurface;
  /** What a caller will not see, stated as the absent behaviour. */
  readonly limitation: string;
  readonly reason: string;
}

export const AUGMENTATION_LIMITATIONS: readonly AugmentationLimitation[] = Object.freeze([
  {
    id: "grep-augmented",
    surface: "grep",
    limitation:
      "a grep result is never annotated in augmented mode: grep stays the host's own tool and its " +
      "result is delivered byte for byte",
    reason:
      "ADR-0012: the only additive result surface in augmented mode is `details`, which is display-only, " +
      "and every model-facing rewrite replaces `content` and drops `structuredContent`. Annotating grep " +
      "would therefore require replacing it, which the ADR does not allow in `augmented` mode.",
  },
  {
    id: "read-enumeration",
    surface: "read",
    limitation:
      "a plain read carries a heading ancestry or a key path only when the returned range begins exactly " +
      "at a unit the provider verifies; a range that starts inside one is left without a claim",
    reason:
      "the knowledge provider's published surface resolves named selectors and never enumerates a " +
      "document, and a second parser beside it would duplicate the one that already exists. Guesswork " +
      "about the enclosing unit is worse than no claim.",
  },
  {
    id: "read-json-plain",
    surface: "read",
    limitation:
      "a plain JSON read carries no key path; the `key` selector is the documented route to one",
    reason:
      "a JSON pointer names a value from the document root, so a plain read that starts inside a value " +
      "cannot be addressed without the path above it, which the returned bytes do not carry.",
  },
  {
    id: "bash-search",
    surface: "bash",
    limitation:
      "a recognized search is annotated only with what the classification and the existing adapter " +
      "already established; the capture is never parsed again and no matched path is read",
    reason:
      "no second parse of the same bytes and no extra process: the arm reuses the pipeline's report, and " +
      "annotating individual documentation or configuration matches would require reading every matched " +
      "path, which the conservative design excludes.",
  },
]);
