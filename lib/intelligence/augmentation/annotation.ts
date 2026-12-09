/**
 * E02 selective auto-augmentation: the one delimited block every annotation uses.
 *
 * An annotation is additive by construction. The bytes a tool returned stay an exact prefix —
 * nothing is hidden, reordered or rewritten — and everything this arm has to say travels in its own
 * block after them, so a reader can always tell the native result from the addition and a program
 * that parses the native text keeps working. A block is bounded in lines and in characters: it is a
 * short statement about the result, never a second result.
 */

export const AUGMENTATION_ANNOTATION_OPEN = "[pi-code-intelligence annotation]";
export const AUGMENTATION_ANNOTATION_CLOSE = "[/pi-code-intelligence annotation]";

/** A block carries a handful of claims, so it can never compete with the result it annotates. */
export const MAX_ANNOTATION_LINES = 4;
export const MAX_ANNOTATION_LINE_CHARS = 300;

/** A hash prefix long enough to be checked against `read`'s details, short enough to stay one line. */
export function hashLabel(contentHash: string): string {
  return `sha256:${contentHash.slice(0, 12)}`;
}

function oneLine(value: string): string {
  return value.replace(/[\r\n\t]+/gu, " ").replace(/\s{2,}/gu, " ").trim();
}

function bounded(line: string): string {
  return line.length <= MAX_ANNOTATION_LINE_CHARS ? line : `${line.slice(0, MAX_ANNOTATION_LINE_CHARS - 3)}...`;
}

/**
 * One block, or `undefined` when there is nothing verified to say. An empty delimiter pair is never
 * emitted: the absence of an annotation is the honest answer, not a marker with no content.
 */
export function annotationBlock(lines: readonly string[]): string | undefined {
  const kept = lines.map(oneLine).map(bounded).filter((line) => line.length > 0).slice(0, MAX_ANNOTATION_LINES);
  if (kept.length === 0) {
    return undefined;
  }
  return [AUGMENTATION_ANNOTATION_OPEN, ...kept, AUGMENTATION_ANNOTATION_CLOSE].join("\n");
}

/**
 * Appends the block, keeping `text` a byte-identical prefix. The blank line in between is the only
 * separator, so a result that already ends with a newline gains exactly one blank line and nothing
 * inside the native bytes changes.
 */
export function appendAnnotation(text: string, annotation: string | undefined): string {
  if (annotation === undefined) {
    return text;
  }
  if (text === "") {
    return `${annotation}\n`;
  }
  return `${text}${text.endsWith("\n") ? "" : "\n"}\n${annotation}\n`;
}
