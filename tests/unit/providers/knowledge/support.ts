import assert from "node:assert/strict";

import type { EvidenceResult, Outcome, ResourceCandidate } from "../../../../contracts/evidence.ts";
import { contextFor, makeTempTree, sha256Hex } from "../../workspace/support.ts";

/**
 * Fixtures for the knowledge provider tests.
 *
 * Every fixture lives in a `mkdtemp` tree under the OS temp directory and is removed by its own
 * test, following `tests/unit/workspace/support.ts`. Line helpers mirror the byte convention of
 * `lib/workspace/source.ts`: a range ends where the next line starts, so it keeps its own final
 * line terminator and a CRLF file keeps `\r\n`.
 */

export { contextFor, makeTempTree, sha256Hex };

/** Frontmatter, ATX, Setext, fences, indented code and duplicate headings by ancestry. */
export const HANDBOOK = [
  "---",
  "title: Widget handbook",
  "tags:",
  "  - docs",
  "---",
  "# Project handbook",
  "",
  "Intro paragraph.",
  "",
  "## Configuration",
  "",
  "Set `retries` to three.",
  "",
  "```bash",
  "# not a heading",
  'echo "retries"',
  "```",
  "",
  "### Nested limits",
  "",
  "The retry budget is documented here.",
  "",
  "## Configuration",
  "",
  "Duplicate heading, different ancestry.",
  "",
  "Setext title",
  "-------------",
  "",
  "Setext body.",
  "",
  "    # indented code, not a heading",
  "",
  "## Setup",
  "",
  "### Retries",
  "",
  "Setup retries.",
  "",
  "## Deployment",
  "",
  "### Retries",
  "",
  "Deployment retries.",
  "",
].join("\n");

/** Escaped pointer segments, an empty key, arrays and nesting. */
export const SETTINGS_JSON = [
  "{",
  '  "service": {',
  '    "name": "widget-service",',
  '    "a/b": 1,',
  '    "m~n": 2,',
  '    "a~1b": 3,',
  '    "": 4,',
  '    "flags": [true, false, null]',
  "  },",
  '  "paths": [',
  '    "/widgets",',
  '    "/widgets/{id}"',
  "  ]",
  "}",
  "",
].join("\n");

export const VALUES_YAML = [
  "service:",
  "  name: widget-service",
  "  retries: 3",
  "  tags:",
  "    - fast",
  "    - safe",
  "  limits:",
  "    retries: 2",
  "",
].join("\n");

export const PYPROJECT_TOML = [
  "[service]",
  'name = "widget-service"',
  "retries = 3",
  "",
  "limits.retries = 2",
  "",
].join("\n");

/** Start offset of each line; a trailing newline does not create another line. */
export function lineStarts(text: string): number[] {
  if (text.length === 0) {
    return [];
  }
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10 && index + 1 < text.length) {
      starts.push(index + 1);
    }
  }
  return starts;
}

/** The exact bytes of a 1-based inclusive line range, final terminator included. */
export function sliceRange(text: string, startLine: number, endLine: number): string {
  const starts = lineStarts(text);
  const lineCount = starts.length;
  const from = starts[startLine - 1] ?? 0;
  const to = endLine < lineCount ? (starts[endLine] ?? text.length) : text.length;
  return text.slice(from, to);
}

/** The text of one 1-based line, without its terminator. */
export function lineAt(text: string, line: number): string {
  const value = text.split("\n")[line - 1];
  assert.ok(value !== undefined, `line ${line} does not exist`);
  return value.replace(/\r$/, "");
}

/** A valued outcome, so a test can read `items` without repeating the narrowing. */
export function valued<T>(outcome: Outcome<T>): Extract<Outcome<T>, { value: T }> {
  if (!("value" in outcome)) {
    assert.fail(`expected a valued outcome, got ${outcome.status}`);
  }
  return outcome;
}

export function itemsOf<T>(outcome: Outcome<EvidenceResult<T>>): readonly T[] {
  return valued(outcome).value.items;
}

export function limitsOf<T>(outcome: Outcome<EvidenceResult<T>>): readonly string[] {
  if (outcome.status === "partial") {
    return outcome.limits;
  }
  return valued(outcome).value.limits;
}

export function unresolvedOf<T>(outcome: Outcome<EvidenceResult<T>>): readonly string[] {
  return valued(outcome).value.unresolved;
}

/** Paths only, in the order discovery returned them. */
export function pathsOf(outcome: Outcome<EvidenceResult<ResourceCandidate>>): string[] {
  return itemsOf(outcome).map((candidate) => candidate.relativePath);
}
