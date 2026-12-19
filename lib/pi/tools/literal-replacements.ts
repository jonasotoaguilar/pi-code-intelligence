/**
 * The literal replacement mechanics shared by `edit`'s `replace_all` and the rewrite preview:
 * case-sensitive, non-overlapping exact matches in LF-normalized text, spliced back into the
 * original so untouched lines keep their bytes (BOM excluded by the caller, CRLF included).
 * One implementation, so the two tools cannot drift on what a literal match is.
 */

export function normalizeToLF(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/** Line ending of the line containing `offset`, as the splice chooses it. */
function lineEndingAt(content: string, offset: number): string {
  let lineFeed = content.indexOf("\n", offset);
  if (lineFeed === -1) lineFeed = content.lastIndexOf("\n", offset);
  if (lineFeed === -1) return content.includes("\r") ? "\r" : "\n";
  return content[lineFeed - 1] === "\r" ? "\r\n" : "\n";
}

export interface NormalizedReplacement {
  readonly matchIndex: number;
  readonly matchLength: number;
  readonly newText: string;
}

/**
 * Splices replacements matched in the LF-normalized text into the original text, so untouched
 * lines keep their bytes. The normalized offset map is built by scanning the original once: a
 * CRLF or a lone CR is one normalized character.
 */
export function applyNormalizedReplacements(
  original: string,
  replacements: readonly NormalizedReplacement[],
): string {
  if (!original.includes("\r")) {
    let result = original;
    for (let at = replacements.length - 1; at >= 0; at--) {
      const replacement = replacements[at] as NormalizedReplacement;
      result =
        result.slice(0, replacement.matchIndex) +
        replacement.newText +
        result.slice(replacement.matchIndex + replacement.matchLength);
    }
    return result;
  }
  const offsets = normalizedToOriginalOffsets(original);
  const parts: string[] = [];
  let position = 0;
  for (const replacement of replacements) {
    const start = offsets[replacement.matchIndex] ?? original.length;
    const end = offsets[replacement.matchIndex + replacement.matchLength] ?? original.length;
    parts.push(original.slice(position, start));
    const ending = lineEndingAt(original, start);
    parts.push(ending === "\n" ? replacement.newText : replacement.newText.replaceAll("\n", ending));
    position = end;
  }
  parts.push(original.slice(position));
  return parts.join("");
}

/**
 * Maps each LF-normalized offset to the offset in `original` where that normalized character
 * starts (plus the end sentinel): a CRLF or lone CR in the original is one normalized
 * character. The map has `normalizeToLF(original).length + 1` entries, so callers that already
 * bound the input length bound this allocation too.
 */
export function normalizedToOriginalOffsets(original: string): number[] {
  const offsets: number[] = [];
  let originalOffset = 0;
  let normalizedOffset = 0;
  while (originalOffset < original.length) {
    offsets[normalizedOffset] = originalOffset;
    if (original.startsWith("\r\n", originalOffset)) originalOffset += 2;
    else originalOffset += 1;
    normalizedOffset += 1;
  }
  offsets[normalizedOffset] = original.length;
  return offsets;
}

/** Non-overlapping occurrence offsets of a literal needle, in order. */
export function findLiteralOccurrences(text: string, needle: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
    found.push(at);
  }
  return found;
}
