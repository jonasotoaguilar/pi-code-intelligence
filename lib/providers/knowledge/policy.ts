/**
 * The ignore policy discovery applies (TECHNICAL_SPEC §3.2).
 *
 * The provider reuses the workspace's read authorization for scope; this module holds the
 * additional eligibility rules for documentation and configuration discovery. They are explicit
 * and bounded: generated, vendored, binary, oversized, tool-state and sensitive files never
 * become candidates, and the rules are reported as the policy an explicit read bypasses.
 *
 * A nested `.gitignore` is not parsed: doing so needs a matcher dependency this item may not add,
 * and every rule that does apply is listed here instead of being inferred from the shell tooling.
 *
 * The sensitive-name rule is not this module's own: it lives in `lib/workspace/sensitive.ts`,
 * because discovery is not the only caller that has to refuse a secret by name. It is re-exported
 * from here unchanged, so this module's published surface is what it always was.
 */

import { isSensitiveFile } from "../../workspace/sensitive.ts";

export { isSensitiveFile };

const IGNORED_DIRECTORIES: ReadonlySet<string> = new Set([
  ".git",
  ".hg",
  ".svn",
  ".pnpm-store",
  ".yarn",
  "node_modules",
  "bower_components",
  "vendor",
  "dist",
  "build",
  "out",
  "coverage",
  "target",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".cache",
  ".next",
  ".nuxt",
  ".turbo",
  ".parcel-cache",
  ".gradle",
  ".idea",
  ".vscode",
  "site-packages",
]);

const IGNORED_FILE_NAMES: ReadonlySet<string> = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "deno.lock",
  "flake.lock",
  "cargo.lock",
  "poetry.lock",
  "composer.lock",
  "gemfile.lock",
  "uv.lock",
  ".gitignore",
  ".gitattributes",
  ".npmignore",
]);

const IGNORED_FILE_SUFFIXES: readonly string[] = [".min.js", ".min.css", ".map", ".snap"];

export function isIgnoredDirectory(name: string): boolean {
  // Hidden directories hold tool state, indexes and caches: skip them all.
  return name.startsWith(".") || IGNORED_DIRECTORIES.has(name);
}

/** Files the ignore policy (not the scope guard) keeps out of automatic discovery. */
export function isIgnoredFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith(".")) {
    // Tool state and dotfile configuration: never a documentation or configuration answer.
    return true;
  }
  if (IGNORED_FILE_NAMES.has(lower)) {
    return true;
  }
  return IGNORED_FILE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/** A directory walk skips this entry before it ever reads it. */
export function isIneligibleEntry(name: string): boolean {
  return isIgnoredFile(name) || isSensitiveFile(name);
}

/** Stable codepoint order, so discovery is deterministic across locales and file systems. */
export function comparePaths(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}
