/**
 * Throwaway JSON span scanner for SPIKE-07 question (b-ii). Probe code, not a production parser.
 *
 * It answers one question: can a bounded scanner with the current dependencies return source
 * ranges for JSON properties, addressed by RFC 6901 JSON Pointer, without re-serializing the
 * document? It walks the raw text once, records every value's byte offsets and derives lines from
 * those offsets, so a returned span is the file's own bytes. Escapes `~0`/`~1` are applied when a
 * pointer is built, array indices are pointer segments, duplicate member names are reported as
 * ambiguous instead of silently resolved, and invalid input returns a typed failure so a caller
 * can degrade to exact text.
 *
 * Limits (recorded in ADR-0011): depth, unit count and input size are bounded; the scanner does
 * not implement a JSON5 superset, comments or trailing commas.
 */

export type JsonUnitKind = "object" | "array" | "string" | "number" | "boolean" | "null";

export interface JsonUnit {
  readonly pointer: string;
  readonly kind: JsonUnitKind;
  /** Inclusive byte offset of the value's first character. */
  readonly startOffset: number;
  /** Exclusive byte offset after the value's last character. */
  readonly endOffset: number;
  readonly startLine: number;
  readonly endLine: number;
  /** `true` when another member of the same object repeats this pointer. */
  readonly duplicate: boolean;
}

export interface JsonDuplicate {
  readonly pointer: string;
  readonly key: string;
  readonly lines: readonly number[];
}

export type JsonScan =
  | { readonly ok: true; readonly units: readonly JsonUnit[]; readonly duplicates: readonly JsonDuplicate[] }
  | { readonly ok: false; readonly reason: string; readonly offset: number; readonly line: number };

const JSON_SCAN_LIMITS = Object.freeze({ maxDepth: 32, maxUnits: 5_000, maxBytes: 1_000_000 });

interface MutableUnit {
  pointer: string;
  kind: JsonUnitKind;
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  duplicate: boolean;
}

/** RFC 6901 escaping: `~` then `/`, in that order. */
export function escapePointerSegment(segment: string): string {
  return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}

/** RFC 6901 unescaping: `~1` then `~0`, so `~01` becomes `~1` and not `/`. */
export function unescapePointerSegment(segment: string): string {
  return segment.replaceAll("~1", "/").replaceAll("~0", "~");
}

/** Every unit at that pointer; more than one means the document repeats the member name. */
export function resolvePointer(units: readonly JsonUnit[], pointer: string): readonly JsonUnit[] {
  return units.filter((unit) => unit.pointer === pointer);
}

export function scanJson(source: string): JsonScan {
  if (source.length > JSON_SCAN_LIMITS.maxBytes) {
    return { ok: false, reason: "too-large", offset: 0, line: 1 };
  }

  const lineStarts: number[] = [0];
  for (let index = 0; index < source.length; index++) {
    if (source[index] === "\n") {
      lineStarts.push(index + 1);
    }
  }

  const lineAt = (offset: number): number => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((lineStarts[middle] ?? 0) <= offset) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return low + 1;
  };

  let position = 0;
  let failure: { reason: string; offset: number } | undefined;
  const units: MutableUnit[] = [];
  const duplicates: JsonDuplicate[] = [];
  const seenMembers = new Map<string, MutableUnit[]>();

  const fail = (reason: string, offset: number = position): undefined => {
    failure ??= { reason, offset };
    return undefined;
  };

  const skipWhitespace = (): void => {
    while (position < source.length && /\s/.test(source[position] ?? "")) {
      position++;
    }
  };

  const record = (pointer: string, kind: JsonUnitKind, start: number, end: number): MutableUnit => {
    const unit: MutableUnit = {
      pointer,
      kind,
      startOffset: start,
      endOffset: end,
      startLine: lineAt(start),
      endLine: lineAt(Math.max(start, end - 1)),
      duplicate: false,
    };
    units.push(unit);
    return unit;
  };

  const scanString = (): { value: string; end: number } | undefined => {
    const start = position;
    position++;
    let value = "";
    while (position < source.length) {
      const character = source[position] ?? "";
      if (character === '"') {
        position++;
        return { value, end: position };
      }
      if (character === "\\") {
        const escape = source[position + 1];
        if (escape === undefined) {
          return fail("unterminated-string", start);
        }
        if (escape === "u") {
          const hex = source.slice(position + 2, position + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            return fail("invalid-unicode-escape");
          }
          value += String.fromCharCode(Number.parseInt(hex, 16));
          position += 6;
          continue;
        }
        const simple: Record<string, string> = {
          '"': '"',
          "\\": "\\",
          "/": "/",
          b: "\b",
          f: "\f",
          n: "\n",
          r: "\r",
          t: "\t",
        };
        const decoded = simple[escape];
        if (decoded === undefined) {
          return fail("invalid-escape");
        }
        value += decoded;
        position += 2;
        continue;
      }
      if (character === "\n") {
        return fail("unterminated-string", start);
      }
      value += character;
      position++;
    }
    return fail("unterminated-string", start);
  };

  const markDuplicate = (memberPointer: string, key: string, unit: MutableUnit): void => {
    const first = seenMembers.get(memberPointer) ?? [];
    if (first.length > 0) {
      for (const earlier of first) {
        earlier.duplicate = true;
      }
      unit.duplicate = true;
      duplicates.push({
        pointer: memberPointer,
        key,
        lines: [...first.map((entry) => entry.startLine), unit.startLine],
      });
    }
    seenMembers.set(memberPointer, [...first, unit]);
  };

  const scanObject = (pointer: string, depth: number): MutableUnit | undefined => {
    const start = position;
    position++;
    skipWhitespace();
    if (source[position] === "}") {
      position++;
      return record(pointer, "object", start, position);
    }
    for (;;) {
      skipWhitespace();
      if (source[position] !== '"') {
        return fail("expected-member-name");
      }
      const key = scanString();
      if (key === undefined) {
        return undefined;
      }
      const memberPointer = `${pointer}/${escapePointerSegment(key.value)}`;
      skipWhitespace();
      if (source[position] !== ":") {
        return fail("expected-colon");
      }
      position++;
      const member = scanValue(memberPointer, depth + 1);
      if (member === undefined) {
        return undefined;
      }
      markDuplicate(memberPointer, key.value, member);
      skipWhitespace();
      if (source[position] === ",") {
        position++;
        continue;
      }
      if (source[position] === "}") {
        position++;
        return record(pointer, "object", start, position);
      }
      return fail("expected-comma-or-close");
    }
  };

  const scanArray = (pointer: string, depth: number): MutableUnit | undefined => {
    const start = position;
    position++;
    skipWhitespace();
    if (source[position] === "]") {
      position++;
      return record(pointer, "array", start, position);
    }
    let index = 0;
    for (;;) {
      if (scanValue(`${pointer}/${index}`, depth + 1) === undefined) {
        return undefined;
      }
      index++;
      skipWhitespace();
      if (source[position] === ",") {
        position++;
        continue;
      }
      if (source[position] === "]") {
        position++;
        return record(pointer, "array", start, position);
      }
      return fail("expected-comma-or-close");
    }
  };

  const scanLiteral = (pointer: string): MutableUnit | undefined => {
    const start = position;
    for (const [text, kind] of [
      ["true", "boolean"],
      ["false", "boolean"],
      ["null", "null"],
    ] as const) {
      if (source.startsWith(text, position)) {
        position += text.length;
        return record(pointer, kind, start, position);
      }
    }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(source.slice(position));
    if (number === null) {
      return fail("unexpected-token");
    }
    position += number[0].length;
    return record(pointer, "number", start, position);
  };

  const scanValue = (pointer: string, depth: number): MutableUnit | undefined => {
    if (failure !== undefined) {
      return undefined;
    }
    if (depth > JSON_SCAN_LIMITS.maxDepth) {
      return fail("too-deep");
    }
    if (units.length >= JSON_SCAN_LIMITS.maxUnits) {
      return fail("too-many-units");
    }
    skipWhitespace();
    const character = source[position];
    if (character === undefined) {
      return fail("unexpected-end");
    }
    if (character === "{") {
      return scanObject(pointer, depth);
    }
    if (character === "[") {
      return scanArray(pointer, depth);
    }
    if (character === '"') {
      const start = position;
      const text = scanString();
      if (text === undefined) {
        return undefined;
      }
      return record(pointer, "string", start, text.end);
    }
    return scanLiteral(pointer);
  };

  const root = scanValue("", 0);
  if (failure !== undefined) {
    const offset = failure.offset;
    return { ok: false, reason: failure.reason, offset, line: lineAt(offset) };
  }
  if (root === undefined) {
    return { ok: false, reason: "unexpected-end", offset: position, line: lineAt(position) };
  }
  skipWhitespace();
  if (position < source.length) {
    return { ok: false, reason: "trailing-content", offset: position, line: lineAt(position) };
  }
  return { ok: true, units, duplicates };
}

/** The value a pointer names, as `JSON.parse` sees it; used to verify a slice round-trips. */
export function valueAtPointer(parsed: unknown, pointer: string): unknown {
  if (pointer === "") {
    return parsed;
  }
  let current: unknown = parsed;
  for (const raw of pointer.split("/").slice(1)) {
    const segment = unescapePointerSegment(raw);
    if (Array.isArray(current)) {
      current = current[Number(segment)];
      continue;
    }
    if (typeof current === "object" && current !== null) {
      current = (current as Record<string, unknown>)[segment];
      continue;
    }
    return undefined;
  }
  return current;
}
