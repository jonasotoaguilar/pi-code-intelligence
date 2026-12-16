import type { TestKind } from "../types.ts";
import { workspaceRelative } from "./fs.ts";

/**
 * Shared adapter helpers: canonical test ids, conservative kind classification,
 * config-text extraction and a bounded glob-to-regexp converter. Detection and
 * enumeration read project files as text only and never import/execute them.
 */

export function canonicalTestId(adapter: string, file: string, name: string, occurrence = 0): string {
  const base = `${adapter}|${file}|${name}`;
  return occurrence > 0 ? `${base}#${occurrence + 1}` : base;
}

export interface ParsedCanonicalTestId {
  readonly adapter: string;
  readonly file: string;
  readonly name: string;
  readonly occurrence: number;
}

export function parseCanonicalTestId(id: string): ParsedCanonicalTestId | undefined {
  const first = id.indexOf("|");
  if (first <= 0) return undefined;
  const adapter = id.slice(0, first);
  const rest = id.slice(first + 1);
  let fileAndName = rest;
  let occurrence = 0;
  const hashMatch = /^(.*?)(?:#(\d+))$/.exec(rest);
  if (hashMatch !== null) {
    fileAndName = hashMatch[1] as string;
    occurrence = Math.max(0, Number(hashMatch[2]) - 1);
  }
  const second = fileAndName.indexOf("|");
  if (second <= 0) return undefined;
  const file = fileAndName.slice(0, second);
  const name = fileAndName.slice(second + 1);
  if (file.length === 0 || name.length === 0) return undefined;
  return { adapter, file, name, occurrence };
}

export interface ClassifyTestKindInput {
  readonly file: string;
  readonly name?: string;
  readonly configKind?: TestKind;
  readonly adapter?: string;
}

export function classifyTestKind(input: ClassifyTestKindInput): TestKind {
  if (input.configKind !== undefined) return input.configKind;
  const path = input.file.replaceAll("\\", "/").toLowerCase();
  const segments = path.split("/").filter((segment) => segment.length > 0);
  const fileName = segments[segments.length - 1] ?? "";
  const name = (input.name ?? "").toLowerCase();

  if (
    segments.some((segment) =>
      ["e2e", "end-to-end", "e2e-tests", "cypress", "playwright"].includes(segment),
    ) ||
    fileName.includes(".e2e.") ||
    /\b(e2e|end-to-end)\b/.test(name)
  ) {
    return "e2e";
  }
  if (
    segments.some((segment) => ["component", "components", "component-tests"].includes(segment)) ||
    fileName.includes(".component.")
  ) {
    return "component";
  }
  if (
    segments.some((segment) => ["integration", "integrations", "integration-tests", "int-tests"].includes(segment)) ||
    fileName.includes(".integration.") ||
    /(^|[._-])integration([._-]|$)/.test(fileName) ||
    /\bintegration\b/.test(name)
  ) {
    return "integration";
  }
  if (
    segments.some((segment) => ["unit", "tests", "test", "spec", "specs", "__tests__"].includes(segment)) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(fileName) ||
    /(^|_)test[_.]/.test(fileName) ||
    /_test\.(py|go|rs|rb|php)$/.test(fileName) ||
    /^test_.*\.py$/.test(fileName)
  ) {
    return "unit";
  }
  return "unknown";
}

/** e2e and unknown tests are never selected by symbol; integration stays file/module level. */
export function isSymbolSelectable(kind: TestKind): boolean {
  return kind === "unit" || kind === "component";
}

/** Extracts the quoted strings inside a `key: [...]` or `key = [...]` array literal in config text. */
export function extractArrayStrings(source: string, key: string): string[] | undefined {
  const pattern = new RegExp(`${key}\\s*[:=]\\s*\\[([\\s\\S]*?)\\]`, "m");
  const match = pattern.exec(source);
  if (match === null) return undefined;
  const body = match[1] as string;
  const values: string[] = [];
  const stringPattern = /"([^"]*)"|'([^']*)'|`([^`]*)`/g;
  for (const valueMatch of body.matchAll(stringPattern)) {
    const value = valueMatch[1] ?? valueMatch[2] ?? valueMatch[3];
    if (value !== undefined) values.push(value);
  }
  return values;
}

/** Extracts a single quoted string setting (`key: "value"` or `key = "value"`). */
export function extractStringSetting(source: string, key: string): string | undefined {
  const pattern = new RegExp(`${key}\\s*[:=]\\s*(?:"([^"]*)"|'([^']*)'|\`([^\`]*)\`)`, "m");
  const match = pattern.exec(source);
  if (match === null) return undefined;
  return match[1] ?? match[2] ?? match[3];
}

function escapeRegex(character: string): string {
  return /[.*+?^${}()|[\]\\]/.test(character) ? `\\${character}` : character;
}

function globBodyToRegex(pattern: string): string | undefined {
  if (/\?\(|[\*\+@!]\(/.test(pattern)) return undefined;
  let out = "";
  let index = 0;
  while (index < pattern.length) {
    const character = pattern[index] as string;
    if (character === "*") {
      if (pattern[index + 1] === "*") {
        if (pattern[index + 2] === "/") {
          out += "(?:.*/)?";
          index += 3;
        } else {
          out += ".*";
          index += 2;
        }
      } else {
        out += "[^/]*";
        index += 1;
      }
      continue;
    }
    if (character === "?") {
      out += "[^/]";
      index += 1;
      continue;
    }
    if (character === "{") {
      const close = pattern.indexOf("}", index + 1);
      if (close === -1) return undefined;
      const alternatives = pattern.slice(index + 1, close).split(",");
      const compiled: string[] = [];
      for (const alternative of alternatives) {
        const part = globBodyToRegex(alternative);
        if (part === undefined) return undefined;
        compiled.push(part);
      }
      out += `(?:${compiled.join("|")})`;
      index = close + 1;
      continue;
    }
    if (character === "[") {
      const close = pattern.indexOf("]", index + 1);
      if (close === -1) return undefined;
      const body = pattern.slice(index + 1, close).replace(/^!/, "^");
      out += `[${body}]`;
      index = close + 1;
      continue;
    }
    out += escapeRegex(character);
    index += 1;
  }
  return out;
}

/** Compiles supported glob syntax; extglob/unsupported patterns return undefined. */
export function globToRegExp(pattern: string): RegExp | undefined {
  let normalized = pattern.replaceAll("\\", "/").trim();
  normalized = normalized.replace(/^<rootDir>\//, "").replace(/^\.\//, "");
  if (normalized.length === 0) return undefined;
  const body = globBodyToRegex(normalized);
  if (body === undefined) return undefined;
  return new RegExp(`^${body}$`);
}

export function matchGlobs(file: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(file));
}

export function normalizeSelectionFiles(root: string, files: readonly string[] | undefined): string[] {
  if (files === undefined) return [];
  return [...new Set(files.map((file) => workspaceRelative(root, file)))].sort((left, right) =>
    left.localeCompare(right),
  );
}

export function identifierLike(value: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value);
}

export function relativeToWorkspace(root: string | undefined, file: string): string {
  return workspaceRelative(root, file);
}

export function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Computes unmatched file/name filters against parsed result keys. */
export function computeUnmatchedFilters(
  selection: { readonly root: string; readonly files?: readonly string[]; readonly names?: readonly string[]; readonly nodeIds?: readonly string[]; readonly packages?: readonly string[] } | undefined,
  seen: {
    readonly files: ReadonlySet<string>;
    readonly names: readonly string[];
    readonly nodeIds: ReadonlySet<string>;
    readonly packages: ReadonlySet<string>;
  },
  workspaceRoot?: string,
): string[] {
  if (selection === undefined) return [];
  const unmatched: string[] = [];
  if (selection.files !== undefined) {
    for (const file of selection.files) {
      const normalized = relativeToWorkspace(workspaceRoot ?? selection.root, file);
      if (!seen.files.has(normalized)) unmatched.push(file);
    }
  }
  if (selection.names !== undefined) {
    for (const name of selection.names) {
      if (!seen.names.some((candidate) => candidate === name || candidate.includes(name))) {
        unmatched.push(name);
      }
    }
  }
  if (selection.nodeIds !== undefined) {
    for (const nodeId of selection.nodeIds) {
      if (!seen.nodeIds.has(nodeId)) unmatched.push(nodeId);
    }
  }
  if (selection.packages !== undefined) {
    const normalizePackage = (value: string): string => value.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
    for (const packageName of selection.packages) {
      const target = normalizePackage(packageName);
      if (
        ![...seen.packages].some((candidate) => {
          const normalized = normalizePackage(candidate);
          return normalized === target || normalized.endsWith(`/${target}`);
        })
      ) {
        unmatched.push(packageName);
      }
    }
  }
  return unmatched;
}
