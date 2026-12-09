/**
 * Bounded TOML key scanner for the knowledge provider (ADR-0011 (b-iii)).
 *
 * It is not a TOML parser. Line-aware scanning with a string-aware value boundary returns
 * verified source ranges for tables, dotted keys, multi-line arrays, multi-line strings and
 * arrays of tables, and it reports what it refuses to flatten: duplicate keys stay two spans,
 * and a sub-table below an array of tables is marked instead of being merged into one path.
 *
 * A line that is not a table header or a `key = value` pair is reported as a parse problem so
 * extraction can degrade to exact lines instead of trusting the scan.
 */

import { concatKeyPath, indexKeyPath, joinKeyPath } from "./key-path.ts";

export interface TomlUnit {
  readonly kind: "key" | "table";
  /** Documented escaped key path; see `key-path.ts`. */
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly notes: readonly string[];
  /** The raw trimmed first line, so extraction can re-verify the returned slice. */
  readonly head: string;
}

export interface TomlScan {
  readonly units: readonly TomlUnit[];
  readonly problems: readonly string[];
}

/** First `=` outside a quoted key. */
function findTomlEquals(text: string): number {
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? "";
    if (inSingle) {
      if (character === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (character === '"') {
        inDouble = false;
      }
      continue;
    }
    if (character === "'") {
      inSingle = true;
      continue;
    }
    if (character === '"') {
      inDouble = true;
      continue;
    }
    if (character === "=") {
      return index;
    }
  }
  return -1;
}

function unquote(text: string): string {
  if (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return text.slice(1, -1);
    }
  }
  return text;
}

/** Dotted key path with quoted segments kept whole, escaped and joined by `.`. */
function tomlPath(text: string): string {
  const segments: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? "";
    if (inSingle) {
      current += character;
      if (character === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      current += character;
      if (character === "\\") {
        current += text[index + 1] ?? "";
        index += 1;
        continue;
      }
      if (character === '"') {
        inDouble = false;
      }
      continue;
    }
    if (character === "'") {
      inSingle = true;
      current += character;
      continue;
    }
    if (character === '"') {
      inDouble = true;
      current += character;
      continue;
    }
    if (character === ".") {
      segments.push(current.trim());
      current = "";
      continue;
    }
    current += character;
  }
  segments.push(current.trim());
  let path = "";
  for (const segment of segments) {
    if (segment === "") {
      continue;
    }
    path = joinKeyPath(path, unquote(segment));
  }
  return path;
}

/** Last 0-based line of a value that may span lines. */
function tomlValueEnd(lines: readonly string[], line: number, startColumn: number): number {
  let inBasic = false;
  let inLiteral = false;
  let inMultilineBasic = false;
  let inMultilineLiteral = false;
  let depth = 0;

  for (let index = line; index < lines.length; index += 1) {
    const candidate = lines[index] ?? "";
    let column = index === line ? startColumn : 0;
    for (; column < candidate.length; column += 1) {
      const character = candidate[column] ?? "";
      const triple = candidate.slice(column, column + 3);
      if (inMultilineBasic) {
        if (character === "\\") {
          column += 1;
          continue;
        }
        if (triple === '"""') {
          inMultilineBasic = false;
          column += 2;
        }
        continue;
      }
      if (inMultilineLiteral) {
        if (triple === "'''") {
          inMultilineLiteral = false;
          column += 2;
        }
        continue;
      }
      if (inBasic) {
        if (character === "\\") {
          column += 1;
          continue;
        }
        if (character === '"') {
          inBasic = false;
        }
        continue;
      }
      if (inLiteral) {
        if (character === "'") {
          inLiteral = false;
        }
        continue;
      }
      if (triple === '"""') {
        inMultilineBasic = true;
        column += 2;
        continue;
      }
      if (triple === "'''") {
        inMultilineLiteral = true;
        column += 2;
        continue;
      }
      if (character === '"') {
        inBasic = true;
        continue;
      }
      if (character === "'") {
        inLiteral = true;
        continue;
      }
      if (character === "#" && depth === 0) {
        return index;
      }
      if (character === "[" || character === "{") {
        depth += 1;
      } else if (character === "]" || character === "}") {
        depth -= 1;
      }
    }
    if (!inBasic && !inLiteral && !inMultilineBasic && !inMultilineLiteral && depth <= 0) {
      return index;
    }
  }
  return lines.length - 1;
}

export function scanToml(source: string): TomlScan {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const units: TomlUnit[] = [];
  const problems: string[] = [];
  const tables: Array<{ path: string; start: number; notes: string[] }> = [];
  const arrayCounters = new Map<string, number>();
  const keyLines = new Map<string, Map<string, number>>();
  let table = "";
  let arrayBase = "";
  let unprovenTable = false;

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? "";
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }
    const arrayHeader = /^\[\[(.+?)\]\]\s*(?:#.*)?$/.exec(trimmed);
    if (arrayHeader !== null) {
      const base = tomlPath(arrayHeader[1] ?? "");
      const position = arrayCounters.get(base) ?? 0;
      arrayCounters.set(base, position + 1);
      table = indexKeyPath(base, position);
      arrayBase = base;
      unprovenTable = false;
      tables.push({ path: table, start: index, notes: ["array-of-tables"] });
      continue;
    }
    const header = /^\[(.+?)\]\s*(?:#.*)?$/.exec(trimmed);
    if (header !== null) {
      const headerPath = tomlPath(header[1] ?? "");
      const notes: string[] = [];
      if (arrayBase !== "" && headerPath.startsWith(`${arrayBase}.`)) {
        // TOML applies this to the last created array element; this scanner refuses to flatten
        // the sub-table into one guessed path, so it marks the unit and reports it.
        table = concatKeyPath(table, headerPath.slice(arrayBase.length + 1));
        notes.push("subtable-under-array");
        unprovenTable = true;
      } else {
        table = headerPath;
        notes.length = 0;
        unprovenTable = false;
      }
      tables.push({ path: table, start: index, notes });
      continue;
    }
    const equals = findTomlEquals(trimmed);
    if (equals === -1) {
      problems.push(`unsupported-line:${index + 1}`);
      continue;
    }
    const keyPart = tomlPath(trimmed.slice(0, equals));
    const path = concatKeyPath(table, keyPart);
    const perTable = keyLines.get(table) ?? new Map<string, number>();
    const first = perTable.get(path);
    if (first !== undefined) {
      problems.push(`duplicate-key:${path}:${first + 1},${index + 1}`);
    } else {
      perTable.set(path, index);
    }
    keyLines.set(table, perTable);
    const startColumn = raw.indexOf("=") + 1;
    const end = tomlValueEnd(lines, index, startColumn);
    const notes: string[] = [];
    if (unprovenTable) {
      notes.push("subtable-under-array");
    }
    const value = trimmed.slice(equals + 1).trim();
    if (value.startsWith('"""')) {
      notes.push("multiline-basic-string");
    } else if (value.startsWith("'''")) {
      notes.push("multiline-literal-string");
    } else if (value.startsWith("[")) {
      notes.push("array");
    } else if (value.startsWith("{")) {
      notes.push("inline-table");
    }
    units.push({ kind: "key", path, startLine: index + 1, endLine: end + 1, notes, head: trimmed });
    index = end;
  }

  for (let index = 0; index < tables.length; index += 1) {
    const entry = tables[index];
    if (entry === undefined) {
      continue;
    }
    const next = tables[index + 1];
    units.push({
      kind: "table",
      path: entry.path,
      startLine: entry.start + 1,
      endLine: next === undefined ? lines.length : next.start,
      notes: entry.notes,
      head: (lines[entry.start] ?? "").trim(),
    });
  }

  return { units, problems };
}
