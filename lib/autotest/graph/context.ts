import { readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";

import { sha256Hex } from "../../storage/hash.ts";
import { walkWorkspaceFiles } from "../adapters/fs.ts";
import type { ExtractFileOptions, GraphGap, SourceLanguage } from "./types.ts";

export interface TextReadResult {
  readonly text?: string;
  readonly gap?: GraphGap;
}

interface CachedFile {
  readonly bytes?: Buffer;
  readonly text?: string;
  readonly hash?: string;
  readonly gap?: GraphGap;
}

export interface WorkspaceViewOptions extends ExtractFileOptions {
  readonly files?: readonly string[];
}

/**
 * Bounded, side-effect-free workspace view used by the static extractors. It
 * only reads files that are part of the workspace walk (or explicitly resolved
 * dependencies) and never imports or executes repository code.
 */
export class WorkspaceView {
  readonly root: string;
  readonly files: readonly string[];
  readonly fileSet: ReadonlySet<string>;
  readonly maxFileBytes: number;
  private readonly cache = new Map<string, CachedFile>();

  constructor(root: string, options: WorkspaceViewOptions = {}) {
    this.root = root;
    this.maxFileBytes = options.maxFileBytes ?? 1_000_000;
    const files = options.files ?? walkWorkspaceFiles(root, { maxFiles: options.maxFiles ?? 5_000 });
    this.files = [...new Set(files.map((file) => normalizeRelativePath(file)).filter((file): file is string => file !== undefined))].sort(
      (left, right) => left.localeCompare(right),
    );
    this.fileSet = new Set(this.files);
  }

  hasFile(relativePath: string): boolean {
    const normalized = normalizeRelativePath(relativePath);
    return normalized !== undefined && this.fileSet.has(normalized);
  }

  private load(relativePath: string): CachedFile {
    const normalized = normalizeRelativePath(relativePath);
    if (normalized === undefined) {
      return { gap: { code: "read-error", file: relativePath, detail: "path is not workspace-relative" } };
    }
    const cached = this.cache.get(normalized);
    if (cached !== undefined) return cached;
    const absolute = join(this.root, normalized);
    let size: number;
    try {
      size = statSync(absolute).size;
    } catch {
      const missing: CachedFile = {
        gap: { code: "read-error", file: normalized, detail: "file cannot be read" },
      };
      this.cache.set(normalized, missing);
      return missing;
    }
    if (size > this.maxFileBytes) {
      const oversized: CachedFile = {
        gap: {
          code: "oversized-file",
          file: normalized,
          detail: `${size} bytes exceeds the ${this.maxFileBytes} byte read limit`,
        },
      };
      this.cache.set(normalized, oversized);
      return oversized;
    }
    try {
      const bytes = readFileSync(absolute);
      const entry: CachedFile = {
        bytes,
        text: bytes.toString("utf8"),
        hash: sha256Hex(bytes),
      };
      this.cache.set(normalized, entry);
      return entry;
    } catch {
      const failed: CachedFile = {
        gap: { code: "read-error", file: normalized, detail: "file cannot be read" },
      };
      this.cache.set(normalized, failed);
      return failed;
    }
  }

  readText(relativePath: string): TextReadResult {
    const loaded = this.load(relativePath);
    if (loaded.gap !== undefined) return { gap: loaded.gap };
    return { text: loaded.text ?? "" };
  }

  digest(relativePath: string): string | undefined {
    return this.load(relativePath).hash;
  }
}

export function normalizeRelativePath(candidate: string): string | undefined {
  if (typeof candidate !== "string" || candidate.length === 0 || candidate.includes("\u0000")) return undefined;
  let normalized = candidate.replaceAll("\\", "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  normalized = posix.normalize(normalized);
  if (
    normalized.length === 0 ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    return undefined;
  }
  return normalized;
}

export function resolveRelativeSpecifier(fromFile: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const baseDir = posix.dirname(fromFile);
  const joined = posix.normalize(posix.join(baseDir === "." ? "" : baseDir, specifier));
  if (joined === "." || joined === ".." || joined.startsWith("../") || joined.startsWith("/")) return undefined;
  return joined;
}

export function languageForFile(file: string): SourceLanguage {
  const lower = file.toLowerCase();
  if (/\.(?:[cm]?[jt]sx?)$/.test(lower)) return "js";
  if (lower.endsWith(".py")) return "python";
  if (lower.endsWith(".go")) return "go";
  if (lower.endsWith(".rs")) return "rust";
  return "unknown";
}

/**
 * Removes `//` and `/* *\/` comments while preserving quoted string literals
 * (single, double and backtick) so extracted specifiers remain intact.
 */
export function stripSlashComments(source: string): string {
  let output = "";
  let index = 0;
  let state: "normal" | "single" | "double" | "backtick" | "line" | "block" = "normal";
  while (index < source.length) {
    const character = source[index] as string;
    const next = source[index + 1];
    if (state === "normal") {
      if (character === "/" && next === "/") {
        state = "line";
        index += 2;
        continue;
      }
      if (character === "/" && next === "*") {
        state = "block";
        output += "  ";
        index += 2;
        continue;
      }
      if (character === "'") state = "single";
      else if (character === '"') state = "double";
      else if (character === "`") state = "backtick";
      output += character;
      index += 1;
      continue;
    }
    if (state === "line") {
      if (character === "\n") {
        state = "normal";
        output += character;
      }
      index += 1;
      continue;
    }
    if (state === "block") {
      if (character === "*" && next === "/") {
        output += "  ";
        state = "normal";
        index += 2;
        continue;
      }
      output += character === "\n" ? "\n" : " ";
      index += 1;
      continue;
    }
    // Inside a quoted literal: preserve content and escapes.
    if (character === "\\") {
      output += character;
      if (next !== undefined) output += next;
      index += 2;
      continue;
    }
    if (
      (state === "single" && character === "'") ||
      (state === "double" && character === '"') ||
      (state === "backtick" && character === "`")
    ) {
      state = "normal";
    }
    output += character;
    index += 1;
  }
  return output;
}

/**
 * Blanks Rust comments, char literals and string/raw-string literals while keeping newlines and
 * source offsets intact, so static scanners do not mistake literal text for code.
 */
export function stripRustStringsAndComments(source: string): string {
  let output = "";
  let index = 0;
  const blank = (character: string): void => {
    if (character === "\n") output += "\n";
    else if (character === "\r") output += "\r";
    else output += " ";
  };
  const isIdentPart = (character: string | undefined): boolean =>
    character !== undefined && /[A-Za-z0-9_]/.test(character);
  while (index < source.length) {
    const character = source[index] as string;
    const next = source[index + 1];
    if (character === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") {
        blank(source[index] as string);
        index += 1;
      }
      continue;
    }
    if (character === "/" && next === "*") {
      let depth = 1;
      blank(character);
      blank(next);
      index += 2;
      while (index < source.length && depth > 0) {
        const current = source[index] as string;
        const lookahead = source[index + 1];
        if (current === "/" && lookahead === "*") {
          depth += 1;
          blank(current);
          blank(lookahead);
          index += 2;
          continue;
        }
        if (current === "*" && lookahead === "/") {
          depth -= 1;
          blank(current);
          blank(lookahead);
          index += 2;
          continue;
        }
        blank(current);
        index += 1;
      }
      continue;
    }
    const rawMatch = /^(?:b|c)?r(#*)"/.exec(source.slice(index));
    if (rawMatch !== null && !isIdentPart(source[index - 1])) {
      const hashes = rawMatch[1] as string;
      const terminator = `"${hashes}`;
      const prefixLength = rawMatch[0].length;
      for (let offset = 0; offset < prefixLength; offset += 1) {
        blank(source[index + offset] as string);
      }
      index += prefixLength;
      while (index < source.length) {
        if (source.startsWith(terminator, index)) {
          for (let offset = 0; offset < terminator.length; offset += 1) {
            blank(source[index + offset] as string);
          }
          index += terminator.length;
          break;
        }
        blank(source[index] as string);
        index += 1;
      }
      continue;
    }
    if ((character === "b" || character === "c") && next === '"') {
      blank(character);
      blank(next);
      index += 2;
      while (index < source.length) {
        const current = source[index] as string;
        if (current === "\\" && index + 1 < source.length) {
          blank(current);
          blank(source[index + 1] as string);
          index += 2;
          continue;
        }
        blank(current);
        index += 1;
        if (current === '"') break;
      }
      continue;
    }
    if (character === '"') {
      blank(character);
      index += 1;
      while (index < source.length) {
        const current = source[index] as string;
        if (current === "\\" && index + 1 < source.length) {
          blank(current);
          blank(source[index + 1] as string);
          index += 2;
          continue;
        }
        blank(current);
        index += 1;
        if (current === '"') break;
      }
      continue;
    }
    const byteChar = (character === "b" || character === "c") && next === "'";
    const charIndex = byteChar ? index + 1 : index;
    if (source[charIndex] === "'") {
      const escaped = source[charIndex + 1] === "\\";
      const single = !escaped && source[charIndex + 1] !== undefined && source[charIndex + 2] === "'";
      if (escaped || single) {
        if (byteChar) {
          blank(character);
          index += 1;
        }
        blank(source[index] as string);
        index += 1;
        while (index < source.length) {
          const current = source[index] as string;
          if (current === "\\" && index + 1 < source.length) {
            blank(current);
            blank(source[index + 1] as string);
            index += 2;
            continue;
          }
          blank(current);
          index += 1;
          if (current === "'") break;
        }
        continue;
      }
    }
    output += character;
    index += 1;
  }
  return output;
}

/** Removes Python strings and comments while preserving newlines and code shape. */
export function stripPythonStringsAndComments(source: string): string {
  let output = "";
  let index = 0;
  let state: "normal" | "comment" | "single" | "double" | "triple-single" | "triple-double" = "normal";
  while (index < source.length) {
    const character = source[index] as string;
    const triple = source.slice(index, index + 3);
    if (state === "normal") {
      if (character === "#") {
        state = "comment";
        index += 1;
        continue;
      }
      if (triple === "'''") {
        state = "triple-single";
        output += "   ";
        index += 3;
        continue;
      }
      if (triple === '"""') {
        state = "triple-double";
        output += "   ";
        index += 3;
        continue;
      }
      if (character === "'") {
        state = "single";
        output += " ";
        index += 1;
        continue;
      }
      if (character === '"') {
        state = "double";
        output += " ";
        index += 1;
        continue;
      }
      output += character;
      index += 1;
      continue;
    }
    if (state === "comment") {
      if (character === "\n") {
        state = "normal";
        output += "\n";
      }
      index += 1;
      continue;
    }
    if (state === "triple-single" || state === "triple-double") {
      const terminator = state === "triple-single" ? "'''" : '"""';
      if (source.slice(index, index + 3) === terminator) {
        state = "normal";
        output += "   ";
        index += 3;
        continue;
      }
      output += character === "\n" ? "\n" : " ";
      index += 1;
      continue;
    }
    if (character === "\\") {
      output += "  ";
      index += 2;
      continue;
    }
    if ((state === "single" && character === "'") || (state === "double" && character === '"')) {
      state = "normal";
    }
    output += character === "\n" ? "\n" : " ";
    index += 1;
  }
  return output;
}

export function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}
