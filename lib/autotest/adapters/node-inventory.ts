import { readWorkspaceText } from "./fs.ts";

/**
 * Conservative static test-name inventory for Node built-in test files.
 *
 * Node's TAP reporter omits file locations for passing tests, so a multi-file report can only be
 * attributed by test name when every selected file can be scanned for literal `test`/`it` names
 * (with `describe`/nested ancestors qualified the same way the TAP parser qualifies `.name`).
 * Anything that cannot be read or statically resolved (dynamic names, template interpolation,
 * malformed source) marks that file unreliable so attribution fails open instead of guessing.
 */

export interface NodeTestInventoryFile {
  readonly file: string;
  readonly reliable: boolean;
  readonly names: readonly string[];
}

export interface NodeTestInventory {
  readonly reliable: boolean;
  readonly files: readonly NodeTestInventoryFile[];
  readonly byName: ReadonlyMap<string, ReadonlySet<string>>;
}

type TokenKind = "ident" | "string" | "dynamic" | "punct";

interface Token {
  readonly kind: TokenKind;
  readonly value: string;
}

interface CandidateCall {
  readonly calleeKind: "test" | "suite";
  readonly name?: string;
  readonly literal: boolean;
  readonly receiver?: string;
  readonly openIndex: number;
  readonly closeIndex: number;
  readonly callbackParams: ReadonlySet<string>;
}

export function normalizeNodeTestName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

function decodeEscape(source: string, index: number): { readonly value: string; readonly next: number } {
  const character = source[index];
  if (character === undefined) return { value: "", next: index };
  switch (character) {
    case "n":
      return { value: "\n", next: index + 1 };
    case "r":
      return { value: "\r", next: index + 1 };
    case "t":
      return { value: "\t", next: index + 1 };
    case "b":
      return { value: "\b", next: index + 1 };
    case "f":
      return { value: "\f", next: index + 1 };
    case "v":
      return { value: "\v", next: index + 1 };
    case "0":
      return { value: "\0", next: index + 1 };
    case "x": {
      const hex = source.slice(index + 1, index + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) return { value: String.fromCharCode(parseInt(hex, 16)), next: index + 3 };
      return { value: "x", next: index + 1 };
    }
    case "u": {
      if (source[index + 1] === "{") {
        const close = source.indexOf("}", index + 2);
        if (close !== -1) {
          const hex = source.slice(index + 2, close);
          if (/^[0-9A-Fa-f]+$/.test(hex)) {
            return { value: String.fromCodePoint(parseInt(hex, 16)), next: close + 1 };
          }
        }
        return { value: "u", next: index + 1 };
      }
      const hex = source.slice(index + 1, index + 5);
      if (/^[0-9A-Fa-f]{4}$/.test(hex)) return { value: String.fromCharCode(parseInt(hex, 16)), next: index + 5 };
      return { value: "u", next: index + 1 };
    }
    case "\n":
      return { value: "", next: index + 1 };
    case "\r":
      return { value: "", next: source[index + 1] === "\n" ? index + 2 : index + 1 };
    default:
      return { value: character, next: index + 1 };
  }
}

function canStartRegex(previous: Token | undefined): boolean {
  if (previous === undefined) return true;
  if (previous.kind === "punct") return ![")", "]", "}"].includes(previous.value);
  if (previous.kind === "ident") {
    return [
      "return",
      "throw",
      "case",
      "typeof",
      "void",
      "delete",
      "in",
      "of",
      "instanceof",
      "new",
      "yield",
      "await",
    ].includes(previous.value);
  }
  return false;
}

function tokenize(source: string): { readonly tokens: readonly Token[]; readonly reliable: boolean } {
  const tokens: Token[] = [];
  let reliable = true;
  let index = 0;
  while (index < source.length) {
    const character = source[index] as string;
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }
    if (character === "/" && source[index + 1] === "/") {
      const newline = source.indexOf("\n", index + 2);
      index = newline === -1 ? source.length : newline + 1;
      continue;
    }
    if (character === "/" && source[index + 1] === "*") {
      const close = source.indexOf("*/", index + 2);
      if (close === -1) {
        reliable = false;
        break;
      }
      index = close + 2;
      continue;
    }
    if (character === "'" || character === '"') {
      const quote = character;
      let value = "";
      index += 1;
      let closed = false;
      while (index < source.length) {
        const current = source[index] as string;
        if (current === quote) {
          index += 1;
          closed = true;
          break;
        }
        if (current === "\\") {
          const decoded = decodeEscape(source, index + 1);
          value += decoded.value;
          index = decoded.next;
          continue;
        }
        if (current === "\n" || current === "\r") break;
        value += current;
        index += 1;
      }
      if (!closed) reliable = false;
      tokens.push({ kind: closed ? "string" : "dynamic", value });
      continue;
    }
    if (character === "`") {
      let value = "";
      let dynamic = false;
      index += 1;
      let closed = false;
      while (index < source.length) {
        const current = source[index] as string;
        if (current === "`") {
          index += 1;
          closed = true;
          break;
        }
        if (current === "\\") {
          const decoded = decodeEscape(source, index + 1);
          value += decoded.value;
          index = decoded.next;
          continue;
        }
        if (current === "$" && source[index + 1] === "{") {
          dynamic = true;
          index += 2;
          let depth = 1;
          while (index < source.length && depth > 0) {
            const inside = source[index] as string;
            if (inside === "{") depth += 1;
            else if (inside === "}") depth -= 1;
            else if (inside === "\\") index += 1;
            index += 1;
          }
          continue;
        }
        value += current;
        index += 1;
      }
      if (!closed) reliable = false;
      tokens.push({ kind: closed && !dynamic ? "string" : "dynamic", value });
      continue;
    }
    if (/[A-Za-z_$]/.test(character)) {
      let end = index + 1;
      while (end < source.length && /[A-Za-z0-9_$]/.test(source[end] as string)) end += 1;
      tokens.push({ kind: "ident", value: source.slice(index, end) });
      index = end;
      continue;
    }
    if (/[0-9]/.test(character)) {
      let end = index + 1;
      while (end < source.length && /[0-9A-Fa-fxXobn_.]/.test(source[end] as string)) end += 1;
      index = end;
      continue;
    }
    if (character === "/" && canStartRegex(tokens[tokens.length - 1])) {
      let cursor = index + 1;
      let inClass = false;
      let closed = false;
      while (cursor < source.length) {
        const current = source[cursor] as string;
        if (current === "\\") {
          cursor += 2;
          continue;
        }
        if (current === "[") inClass = true;
        else if (current === "]") inClass = false;
        else if (current === "/" && !inClass) {
          cursor += 1;
          while (cursor < source.length && /[A-Za-z]/.test(source[cursor] as string)) cursor += 1;
          closed = true;
          break;
        } else if (current === "\n" || current === "\r") {
          break;
        }
        cursor += 1;
      }
      if (!closed) reliable = false;
      index = cursor;
      continue;
    }
    tokens.push({ kind: "punct", value: character });
    index += 1;
  }
  return { tokens, reliable };
}

function findMatchingParen(tokens: readonly Token[], openIndex: number): number {
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    const token = tokens[index] as Token;
    if (token.kind !== "punct") continue;
    if (token.value === "(") depth += 1;
    else if (token.value === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function findMatchingOpenParen(tokens: readonly Token[], closeIndex: number): number {
  let depth = 0;
  for (let index = closeIndex; index >= 0; index -= 1) {
    const token = tokens[index] as Token;
    if (token.kind !== "punct") continue;
    if (token.value === ")") depth += 1;
    else if (token.value === "(") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function collectParamNames(tokens: readonly Token[], start: number, end: number, into: Set<string>): void {
  for (let index = start; index < end; index += 1) {
    const token = tokens[index] as Token;
    if (token.kind === "ident") into.add(token.value);
  }
}

function collectCallbackParams(tokens: readonly Token[], start: number, end: number): ReadonlySet<string> {
  const params = new Set<string>();
  for (let index = start; index < end; index += 1) {
    const token = tokens[index] as Token;
    if (token.kind === "ident" && token.value === "function") {
      let cursor = index + 1;
      if (tokens[cursor]?.kind === "ident") cursor += 1;
      if (tokens[cursor]?.kind === "punct" && tokens[cursor]?.value === "(") {
        const close = findMatchingParen(tokens, cursor);
        if (close !== -1 && close < end) {
          collectParamNames(tokens, cursor + 1, close, params);
          index = close;
        }
      }
      continue;
    }
    if (
      token.kind === "punct" &&
      token.value === ")" &&
      tokens[index + 1]?.kind === "punct" &&
      tokens[index + 1]?.value === "=" &&
      tokens[index + 2]?.kind === "punct" &&
      tokens[index + 2]?.value === ">"
    ) {
      const open = findMatchingOpenParen(tokens, index);
      if (open >= start && open < index) collectParamNames(tokens, open + 1, index, params);
      continue;
    }
    if (
      token.kind === "ident" &&
      tokens[index + 1]?.kind === "punct" &&
      tokens[index + 1]?.value === "=" &&
      tokens[index + 2]?.kind === "punct" &&
      tokens[index + 2]?.value === ">"
    ) {
      params.add(token.value);
    }
  }
  return params;
}

const TEST_MODIFIERS = new Set(["only", "skip", "todo", "concurrent"]);

function extractNodeTestNames(source: string): { readonly reliable: boolean; readonly names: readonly string[] } {
  const lexed = tokenize(source);
  let reliable = lexed.reliable;
  const tokens = lexed.tokens;
  const candidates: CandidateCall[] = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as Token;
    if (token.kind !== "ident") continue;
    let calleeKind: "test" | "suite";
    if (token.value === "test" || token.value === "it") calleeKind = "test";
    else if (token.value === "describe" || token.value === "suite") calleeKind = "suite";
    else continue;

    const previous = tokens[index - 1];
    let receiver: string | undefined;
    if (previous?.kind === "punct" && previous.value === ".") {
      const receiverToken = tokens[index - 2];
      if (receiverToken?.kind === "ident") receiver = receiverToken.value;
      else continue;
    } else if (previous?.kind === "ident" && previous.value === "function") {
      continue;
    }

    let cursor = index + 1;
    while (
      tokens[cursor]?.kind === "punct" &&
      tokens[cursor]?.value === "." &&
      tokens[cursor + 1]?.kind === "ident" &&
      TEST_MODIFIERS.has((tokens[cursor + 1] as Token).value)
    ) {
      cursor += 2;
    }
    const open = tokens[cursor];
    if (open?.kind !== "punct" || open.value !== "(") continue;
    const closeIndex = findMatchingParen(tokens, cursor);
    if (closeIndex === -1) {
      reliable = false;
      continue;
    }
    const first = tokens[cursor + 1];
    const literal = first?.kind === "string";
    const name = literal ? (first as Token).value : undefined;
    const callbackParams = collectCallbackParams(tokens, cursor + 1, closeIndex);
    candidates.push({
      calleeKind,
      ...(name === undefined ? {} : { name }),
      literal,
      ...(receiver === undefined ? {} : { receiver }),
      openIndex: cursor,
      closeIndex,
      callbackParams,
    });
  }

  const accepted = candidates.filter((candidate) => {
    if (candidate.receiver === undefined) return true;
    return candidates.some(
      (parent) =>
        parent !== candidate &&
        parent.openIndex < candidate.openIndex &&
        parent.closeIndex > candidate.closeIndex &&
        parent.callbackParams.has(candidate.receiver as string),
    );
  });

  const names: string[] = [];
  for (const candidate of accepted) {
    if (!candidate.literal || candidate.name === undefined) {
      reliable = false;
      continue;
    }
    const containers = accepted
      .filter(
        (other) =>
          other !== candidate &&
          other.openIndex < candidate.openIndex &&
          other.closeIndex > candidate.closeIndex,
      )
      .sort((left, right) => left.openIndex - right.openIndex || right.closeIndex - left.closeIndex);
    if (containers.some((container) => !container.literal || container.name === undefined)) {
      reliable = false;
      continue;
    }
    const qualified = [...containers.map((container) => container.name as string), candidate.name].join(" > ");
    if (candidate.calleeKind === "test") names.push(qualified);
  }

  return { reliable: reliable && accepted.every((candidate) => candidate.literal), names };
}

function normalizeInventoryFile(file: string): string {
  return file.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function inspectNodeTestInventory(root: string, files: readonly string[]): NodeTestInventory {
  const normalizedFiles = [...new Set(files.map(normalizeInventoryFile))].sort((left, right) => left.localeCompare(right));
  const fileResults: NodeTestInventoryFile[] = [];
  const byName = new Map<string, Set<string>>();
  let reliable = true;
  for (const file of normalizedFiles) {
    const source = readWorkspaceText(root, file);
    if (source === undefined) {
      reliable = false;
      fileResults.push({ file, reliable: false, names: [] });
      continue;
    }
    const extracted = extractNodeTestNames(source);
    if (!extracted.reliable) reliable = false;
    fileResults.push({ file, reliable: extracted.reliable, names: extracted.names });
    for (const name of extracted.names) {
      const normalized = normalizeNodeTestName(name);
      const filesForName = byName.get(normalized) ?? new Set<string>();
      filesForName.add(file);
      byName.set(normalized, filesForName);
    }
  }
  return { reliable, files: fileResults, byName };
}
