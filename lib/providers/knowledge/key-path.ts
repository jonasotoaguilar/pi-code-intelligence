/**
 * Documented key-path syntax for YAML and TOML.
 *
 * The SPIKE-07 probe showed a dotted path cannot distinguish a key that contains a dot, so
 * `"a.b": 1` and `a: { b: 2 }` both scanned to `a.b`. This provider escapes the characters that
 * carry structure in a path, exactly like RFC 6901 escapes its own delimiters:
 *
 * - `\` → `\\`
 * - `.` → `\.`
 * - `[` → `\[`
 * - `]` → `\]`
 *
 * A selector is compared with the reported path as written, so `a\.b` addresses the literal key
 * and `a.b` addresses the nested one. A sequence or array-of-tables index is appended raw as
 * `[n]`, which is unambiguous because a bracket inside a key is escaped.
 */

export function escapeKeySegment(segment: string): string {
  return segment.replaceAll("\\", "\\\\").replaceAll(".", "\\.").replaceAll("[", "\\[").replaceAll("]", "\\]");
}

export function joinKeyPath(parent: string, key: string): string {
  const escaped = escapeKeySegment(key);
  return parent === "" ? escaped : `${parent}.${escaped}`;
}

/** Joins two already-canonical paths without escaping the separator between them. */
export function concatKeyPath(parent: string, child: string): string {
  if (parent === "") {
    return child;
  }
  if (child === "") {
    return parent;
  }
  return `${parent}.${child}`;
}

export function indexKeyPath(parent: string, index: number): string {
  return `${parent}[${index}]`;
}
