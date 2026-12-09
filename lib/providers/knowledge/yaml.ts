/**
 * Bounded YAML key scanner for the knowledge provider (ADR-0011 (b-iii)).
 *
 * It is not a YAML parser. It is line-aware block scanning with string awareness that returns
 * verified source ranges for mapping keys, nested blocks, sequence items and flow collections,
 * and it refuses to expand what needs the anchor graph: anchors are reported, aliases and merge
 * keys are never resolved, tags are never evaluated and duplicate keys stay two spans.
 *
 * Values are scanned for their end boundary only; a `]` or `#` inside a quoted value does not
 * close a collection or start a comment. A multi-document stream, a tab-indented line or a line
 * that is neither a key nor a sequence item is reported as a parse problem so extraction can
 * degrade to exact lines instead of trusting the scan.
 */

import { indexKeyPath, joinKeyPath } from "./key-path.ts";

export interface YamlUnit {
  readonly kind: "key";
  /** Documented escaped key path; see `key-path.ts`. */
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly notes: readonly string[];
  /** The raw trimmed first line, so extraction can re-verify the returned slice. */
  readonly head: string;
}

export interface YamlScan {
  readonly units: readonly YamlUnit[];
  readonly problems: readonly string[];
}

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
  head: string;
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

/** A `key: rest` line, honouring quoted keys and ignoring `#` comments. */
function splitYamlKey(text: string): { key: string; rest: string } | undefined {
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
    for (let index = line + 1; index < lines.length; index += 1) {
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
    for (let index = line; index < lines.length; index += 1) {
      const raw = index === line ? (lines[line] ?? "").slice((lines[line] ?? "").indexOf(rest)) : (lines[index] ?? "");
      for (let column = 0; column < raw.length; column += 1) {
        const character = raw[column] ?? "";
        if (inSingle) {
          if (character === "'") {
            inSingle = false;
          }
          continue;
        }
        if (inDouble) {
          if (character === "\\") {
            column += 1;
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
          depth += 1;
        } else if (character === "}" || character === "]") {
          depth -= 1;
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

export function scanYaml(source: string): YamlScan {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const entries: YamlEntry[] = [];
  const problems: string[] = [];
  const containers: Array<{ indent: number; path: string }> = [];
  const listCounters = new Map<string, number>();
  const keyLines = new Map<string, Map<string, number>>();
  let skipThrough = -1;

  for (let index = 0; index < lines.length; index += 1) {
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
      const path = indexKeyPath(parent, position);
      const rest = (item[1] ?? "").trim();
      const inlineKey = rest === "" ? undefined : splitYamlKey(rest);
      if (inlineKey !== undefined) {
        const notes = ["sequence-item"];
        noteYamlValue(inlineKey.rest, notes);
        const inlinePath = joinKeyPath(path, inlineKey.key);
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
          head: trimmed,
        });
        containers.push({ indent, path });
        continue;
      }
      const notes = ["sequence-item"];
      noteYamlValue(rest, notes);
      const lastLine = yamlValueEnd(lines, index, rest, indent);
      skipThrough = Math.max(skipThrough, lastLine);
      entries.push({ indent, path, line: index, lastLine, endLine: index, notes, head: trimmed });
      continue;
    }

    const split = splitYamlKey(trimmed);
    if (split === undefined) {
      problems.push(`unsupported-line:${index + 1}`);
      continue;
    }
    const path = joinKeyPath(parent, split.key);
    yamlDuplicateKey(keyLines, parent, split.key, index, problems, path);
    const notes: string[] = [];
    if (split.key === "<<") {
      notes.push("merge-key-not-expanded");
    }
    noteYamlValue(split.rest, notes);
    const lastLine = yamlValueEnd(lines, index, split.rest, indent);
    skipThrough = Math.max(skipThrough, lastLine);
    entries.push({ indent, path, line: index, lastLine, endLine: index, notes, head: trimmed });
    // Only a mapping-valued key owns nested entries; an anchor annotation (`key: &name`) names
    // the mapping it precedes, so its children are still scanned structurally.
    if (split.rest === "" || /^&[^\s]+$/.test(split.rest)) {
      containers.push({ indent, path });
    }
  }

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry === undefined) {
      continue;
    }
    let end = entry.lastLine;
    for (let later = index + 1; later < entries.length; later += 1) {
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

  return {
    units: entries.map((entry) => ({
      kind: "key",
      path: entry.path,
      startLine: entry.line + 1,
      endLine: entry.endLine + 1,
      notes: entry.notes,
      head: entry.head,
    })),
    problems,
  };
}
