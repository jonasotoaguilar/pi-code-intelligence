/**
 * Throwaway YAML and TOML block scanners for SPIKE-07 question (b). Probe code, not production
 * parsers.
 *
 * The question is not "can we write a YAML parser"; it is "what can line-aware block scanning
 * with the current dependencies do, and what genuinely needs a library". These scanners therefore
 * return verified line spans for mapping keys, sequence items and tables, and they report the
 * constructs they refuse to guess: anchors, aliases and merge keys are never expanded, tags are
 * never evaluated, duplicate keys are reported instead of chosen, and a table nested below an
 * array of tables is flattened with a note rather than merged as TOML would.
 *
 * Values are scanned for their end boundary only, and string-aware: a `]` or `#` inside a quoted
 * value does not close an array or start a comment.
 */

import { contentLines } from "./support.ts";

export interface ConfigUnit {
  readonly kind: "key" | "table";
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly notes: readonly string[];
}

export interface ConfigScan {
  readonly units: readonly ConfigUnit[];
  readonly problems: readonly string[];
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

function indentationOf(line: string): string {
  return /^[ \t]*/.exec(line)?.[0] ?? "";
}

function joinKey(parent: string, key: string): string {
  return parent === "" ? key : `${parent}.${key}`;
}

function joinIndex(parent: string, index: number): string {
  return `${parent}[${index}]`;
}

/* -------------------------------------------------------------------------- */
/* YAML                                                                       */
/* -------------------------------------------------------------------------- */

interface YamlEntry {
  indent: number;
  path: string;
  /** 0-based line where the key appears. */
  line: number;
  /** 0-based last line owned by the key before nested entries are considered. */
  lastLine: number;
  /** 0-based inclusive end, filled in after all entries are known. */
  endLine: number;
  notes: string[];
}

/** A `key: rest` line, honouring quoted keys and ignoring `#` comments. */
function splitYamlKey(text: string): { key: string; rest: string } | undefined {
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index] ?? "";
    if (inSingle) {
      if (character === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (character === "\\") {
        index++;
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
    if (character === "#" && (index === 0 || /\s/.test(text[index - 1] ?? ""))) {
      return undefined;
    }
    if (character === ":" && (index + 1 === text.length || /\s/.test(text[index + 1] ?? ""))) {
      const key = unquote(text.slice(0, index).trim());
      return key === "" ? undefined : { key, rest: text.slice(index + 1).trim() };
    }
  }
  return undefined;
}

function noteYamlValue(rest: string, notes: string[]): void {
  if (rest.startsWith("&")) {
    notes.push("anchor");
  } else if (rest.startsWith("*")) {
    notes.push("alias-not-expanded");
  } else if (rest.startsWith("!!")) {
    notes.push("unsafe-tag-not-evaluated");
  } else if (rest.startsWith("!")) {
    notes.push("tag-not-evaluated");
  } else if (rest.startsWith("|") || rest.startsWith(">")) {
    notes.push("block-scalar");
  } else if (rest.startsWith("{") || rest.startsWith("[")) {
    notes.push("flow-collection");
  }
}

/** Last 0-based line of a value that continues past its key line. */
function yamlValueEnd(lines: readonly string[], line: number, rest: string, indent: number): number {
  if (rest.startsWith("|") || rest.startsWith(">")) {
    let end = line;
    for (let index = line + 1; index < lines.length; index++) {
      const candidate = lines[index] ?? "";
      if (candidate.trim() === "") {
        continue;
      }
      if (indentationOf(candidate).length <= indent) {
        break;
      }
      end = index;
    }
    return end;
  }
  if (rest.startsWith("{") || rest.startsWith("[")) {
    let depth = 0;
    let inSingle = false;
    let inDouble = false;
    for (let index = line; index < lines.length; index++) {
      const candidate = index === line ? (lines[line] ?? "").slice((lines[line] ?? "").indexOf(rest)) : lines[index] ?? "";
      for (let column = 0; column < candidate.length; column++) {
        const character = candidate[column] ?? "";
        if (inSingle) {
          if (character === "'") {
            inSingle = false;
          }
          continue;
        }
        if (inDouble) {
          if (character === "\\") {
            column++;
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
        if (character === "#" && depth === 0) {
          break;
        }
        if (character === "{" || character === "[") {
          depth++;
        } else if (character === "}" || character === "]") {
          depth--;
        }
      }
      if (depth <= 0) {
        return index;
      }
    }
    return lines.length - 1;
  }
  return line;
}

function yamlDuplicateKey(
  keyLines: Map<string, Map<string, number>>,
  parent: string,
  key: string,
  line: number,
  problems: string[],
  path: string,
): void {
  const perParent = keyLines.get(parent) ?? new Map<string, number>();
  const first = perParent.get(key);
  if (first !== undefined) {
    problems.push(`duplicate-key:${path}:${first + 1},${line + 1}`);
  } else {
    perParent.set(key, line);
  }
  keyLines.set(parent, perParent);
}

export function scanYaml(source: string): ConfigScan {
  const lines = contentLines(source);
  const entries: YamlEntry[] = [];
  const problems: string[] = [];
  const containers: Array<{ indent: number; path: string }> = [];
  const listCounters = new Map<string, number>();
  const keyLines = new Map<string, Map<string, number>>();
  let skipThrough = -1;

  for (let index = 0; index < lines.length; index++) {
    if (index <= skipThrough) {
      continue;
    }
    const raw = lines[index] ?? "";
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }
    if (trimmed === "---" || trimmed === "...") {
      problems.push(`document-separator:${index + 1}`);
      containers.length = 0;
      keyLines.clear();
      continue;
    }
    const indentText = indentationOf(raw);
    if (indentText.includes("\t")) {
      problems.push(`tab-indentation:${index + 1}`);
    }
    const indent = indentText.length;
    while (containers.length > 0 && (containers[containers.length - 1]?.indent ?? 0) >= indent) {
      containers.pop();
    }
    const parent = containers[containers.length - 1]?.path ?? "";

    const item = /^-(?:\s+(.*))?$/.exec(trimmed);
    if (item !== null) {
      const position = listCounters.get(parent) ?? 0;
      listCounters.set(parent, position + 1);
      const path = joinIndex(parent, position);
      const rest = (item[1] ?? "").trim();
      const inlineKey = rest === "" ? undefined : splitYamlKey(rest);
      if (inlineKey !== undefined) {
        const notes = ["sequence-item"];
        noteYamlValue(inlineKey.rest, notes);
        const inlinePath = joinKey(path, inlineKey.key);
        yamlDuplicateKey(keyLines, path, inlineKey.key, index, problems, inlinePath);
        const lastLine = yamlValueEnd(lines, index, inlineKey.rest, indent + 2);
        skipThrough = Math.max(skipThrough, lastLine);
        entries.push({
          indent: indent + 2,
          path: inlinePath,
          line: index,
          lastLine,
          endLine: index,
          notes,
        });
        containers.push({ indent, path });
        continue;
      }
      const notes = ["sequence-item"];
      noteYamlValue(rest, notes);
      const lastLine = yamlValueEnd(lines, index, rest, indent);
      skipThrough = Math.max(skipThrough, lastLine);
      entries.push({
        indent,
        path,
        line: index,
        lastLine,
        endLine: index,
        notes,
      });
      continue;
    }

    const split = splitYamlKey(trimmed);
    if (split === undefined) {
      problems.push(`unsupported-line:${index + 1}`);
      continue;
    }
    const path = joinKey(parent, split.key);
    yamlDuplicateKey(keyLines, parent, split.key, index, problems, path);
    const notes: string[] = [];
    if (split.key === "<<") {
      notes.push("merge-key-not-expanded");
    }
    noteYamlValue(split.rest, notes);
    const lastLine = yamlValueEnd(lines, index, split.rest, indent);
    skipThrough = Math.max(skipThrough, lastLine);
    const entry: YamlEntry = {
      indent,
      path,
      line: index,
      lastLine,
      endLine: index,
      notes,
    };
    entries.push(entry);
    // Only a mapping-valued key owns nested entries; an anchor annotation (`key: &name`) names
    // the mapping it precedes, so its children are still scanned structurally.
    if (split.rest === "" || /^&[^\s]+$/.test(split.rest)) {
      containers.push({ indent, path });
    }
  }

  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry === undefined) {
      continue;
    }
    let end = entry.lastLine;
    for (let later = index + 1; later < entries.length; later++) {
      const candidate = entries[later];
      if (candidate === undefined) {
        continue;
      }
      if (candidate.indent <= entry.indent) {
        end = Math.max(end, candidate.line - 1);
        break;
      }
      end = Math.max(end, candidate.endLine);
    }
    entry.endLine = end;
  }

  const units: ConfigUnit[] = entries.map((entry) => ({
    kind: "key",
    path: entry.path,
    startLine: entry.line + 1,
    endLine: entry.endLine + 1,
    notes: entry.notes,
  }));
  return { units, problems };
}

/* -------------------------------------------------------------------------- */
/* TOML                                                                       */
/* -------------------------------------------------------------------------- */

/** First `=` outside a quoted key. */
function findTomlEquals(text: string): number {
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index] ?? "";
    if (inSingle) {
      if (character === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (character === "\\") {
        index++;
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

/** Dotted key path with quoted segments kept whole, joined by `.`. */
function tomlPath(text: string): string {
  const segments: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < text.length; index++) {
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
        index++;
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
  return segments.filter((segment) => segment !== "").map(unquote).join(".");
}

/** Last 0-based line of a value that may span lines. */
function tomlValueEnd(lines: readonly string[], line: number, startColumn: number): number {
  let inBasic = false;
  let inLiteral = false;
  let inMultilineBasic = false;
  let inMultilineLiteral = false;
  let depth = 0;

  for (let index = line; index < lines.length; index++) {
    const candidate = lines[index] ?? "";
    let column = index === line ? startColumn : 0;
    for (; column < candidate.length; column++) {
      const character = candidate[column] ?? "";
      const triple = candidate.slice(column, column + 3);
      if (inMultilineBasic) {
        if (character === "\\") {
          column++;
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
          column++;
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
        depth++;
      } else if (character === "]" || character === "}") {
        depth--;
      }
    }
    if (!inBasic && !inLiteral && !inMultilineBasic && !inMultilineLiteral && depth <= 0) {
      return index;
    }
  }
  return lines.length - 1;
}

export function scanToml(source: string): ConfigScan {
  const lines = contentLines(source);
  const units: ConfigUnit[] = [];
  const problems: string[] = [];
  const tables: Array<{ path: string; start: number; notes: string[] }> = [];
  const arrayCounters = new Map<string, number>();
  const keyLines = new Map<string, Map<string, number>>();
  let table = "";

  for (let index = 0; index < lines.length; index++) {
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
      table = `${base}[${position}]`;
      tables.push({ path: table, start: index, notes: ["array-of-tables"] });
      continue;
    }
    const header = /^\[(.+?)\]\s*(?:#.*)?$/.exec(trimmed);
    if (header !== null) {
      table = tomlPath(header[1] ?? "");
      tables.push({ path: table, start: index, notes: [] });
      continue;
    }
    const equals = findTomlEquals(trimmed);
    if (equals === -1) {
      problems.push(`unsupported-line:${index + 1}`);
      continue;
    }
    const path = table === "" ? tomlPath(trimmed.slice(0, equals)) : `${table}.${tomlPath(trimmed.slice(0, equals))}`;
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
    const value = trimmed.slice(equals + 1);
    if (value.trim().startsWith('"""')) {
      notes.push("multiline-basic-string");
    } else if (value.trim().startsWith("'''")) {
      notes.push("multiline-literal-string");
    } else if (value.trim().startsWith("[")) {
      notes.push("array");
    } else if (value.trim().startsWith("{")) {
      notes.push("inline-table");
    }
    units.push({ kind: "key", path, startLine: index + 1, endLine: end + 1, notes });
    index = end;
  }

  for (let index = 0; index < tables.length; index++) {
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
    });
  }

  return { units, problems };
}
