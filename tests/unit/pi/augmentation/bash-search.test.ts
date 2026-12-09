import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  AUGMENTATION_ANNOTATION_CLOSE,
  AUGMENTATION_ANNOTATION_OPEN,
  bashSearchObservation,
} from "../../../../lib/intelligence/augmentation/index.ts";

/**
 * E02 for Bash: an annotation is added only for a capture the existing conservative classification
 * and the existing adapter selection already call one plain search command. Nothing here parses the
 * captured bytes, and the absence of a block is the default.
 */

describe("a recognised search is annotated", () => {
  test("the pipeline's own counts are restated, never re-derived", () => {
    assert.equal(
      bashSearchObservation({ simple: true, recognized: true, matches: 12, files: 5 }),
      `${AUGMENTATION_ANNOTATION_OPEN}\nSearch: the existing literal-search adapter recognized 12 matches in 5 files in this capture; every match above is unchanged and no line was parsed a second time.\n${AUGMENTATION_ANNOTATION_CLOSE}`,
    );
  });

  test("one match and one file stay grammatical", () => {
    assert.match(
      String(bashSearchObservation({ simple: true, recognized: true, matches: 1, files: 1 })),
      /recognized 1 match in 1 file in this capture/,
    );
  });

  test("without a pipeline report the observation states only what the classification proves", () => {
    assert.match(
      String(bashSearchObservation({ simple: true, recognized: true, commandWord: "rg" })),
      /Search: this capture is one plain "rg" search the existing classification recognizes; every match above is unchanged and nothing was re-read or re-executed\./,
    );
  });

  test("a reused verdict without a command word still reads as one sentence", () => {
    assert.match(
      String(bashSearchObservation({ simple: true, recognized: true })),
      /Search: this capture is one plain search the existing classification recognizes;/,
    );
  });
});

describe("everything else is left byte-identical", () => {
  test("a command the adapter does not recognize as a search is not annotated", () => {
    for (const commandWord of ["git", "grep", "cat", "ls"]) {
      assert.equal(
        bashSearchObservation({ simple: true, recognized: false, commandWord }),
        undefined,
        `${commandWord} is not an adapter-recognised search`,
      );
    }
  });

  test("a capture that runs several commands is not annotated, even when one is a search", () => {
    assert.equal(
      bashSearchObservation({ simple: false, recognized: true, matches: 2, files: 1, commandWord: "rg" }),
      undefined,
    );
  });
});
