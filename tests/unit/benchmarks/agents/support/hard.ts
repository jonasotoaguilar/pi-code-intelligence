import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { HARD_FIXTURE_DIR } from "../../../../../benchmarks/agents/corpus/hard/workspace.ts";
import type { RepositorySource } from "../../../../../benchmarks/agents/types.ts";
import { cachedRepo as cachedArchRepo, readRepo, repoFiles } from "./arch.ts";

/**
 * Test-only static re-derivation of the hard corpus gold.
 *
 * Clone tasks are re-derived from the cached pinned clones and skip with an explicit reason when the
 * cache is cold. The fixture findings and fixable files are re-derived from the committed fixture
 * bytes so a gold line or path that drifted from the tree fails the corpus test instead of grading
 * itself.
 */

export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"] as const;

export function cachedRepo(repo: RepositorySource): string | undefined {
  return cachedArchRepo(repo);
}

export function escapeToken(token: string): string {
  return token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function countToken(source: string, token: string): number {
  return [...source.matchAll(new RegExp(`\\b${escapeToken(token)}\\b`, "g"))].length;
}

export function textFilesUnder(root: string, prefixes: readonly string[]): string[] {
  const files = new Set<string>();
  for (const prefix of prefixes) {
    for (const file of repoFiles(root, prefix, [...SOURCE_EXTENSIONS])) {
      files.add(file);
    }
  }
  return [...files].sort();
}

/** Files under `prefixes` that contain `token`, with the literal word-boundary occurrence count. */
export function tokenCounts(
  root: string,
  prefixes: readonly string[],
  token: string,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of textFilesUnder(root, prefixes)) {
    const count = countToken(readRepo(root, file), token);
    if (count > 0) {
      counts[file] = count;
    }
  }
  return counts;
}

export function filesWithToken(root: string, prefixes: readonly string[], token: string): string[] {
  return Object.keys(tokenCounts(root, prefixes, token)).sort();
}

export function deriveNestContextIdFactoryRename(root: string): {
  targets: Record<string, number>;
  decoys: string[];
} {
  return {
    targets: tokenCounts(root, ["packages"], "ContextIdFactory"),
    decoys: filesWithToken(root, ["integration"], "ContextIdFactory"),
  };
}

export function deriveVitestDeepMergeRename(root: string): {
  targets: Record<string, number>;
  deepCloneCounts: Record<string, number>;
} {
  const targets = tokenCounts(root, ["packages", "test"], "deepMerge");
  const clones = tokenCounts(root, ["packages", "test"], "deepClone");
  const deepCloneCounts: Record<string, number> = {};
  for (const file of Object.keys(targets).sort()) {
    const count = clones[file];
    if (count !== undefined && count > 0) {
      deepCloneCounts[file] = count;
    }
  }
  return { targets, deepCloneCounts };
}

export interface DerivedFinding {
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly kind: "command-injection" | "path-traversal" | "unsafe-deserialization";
}

function enclosingFunction(lines: readonly string[], index: number): string | undefined {
  for (let cursor = index; cursor >= 0; cursor -= 1) {
    const match = /\b(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/.exec(lines[cursor] ?? "");
    if (match?.[1] !== undefined) {
      return match[1];
    }
  }
  return undefined;
}

const FIXTURE_RULES: readonly {
  readonly file: string;
  readonly kind: DerivedFinding["kind"];
  readonly pattern: RegExp;
}[] = [
  {
    file: "src/domain/profile/deserialize.mjs",
    kind: "unsafe-deserialization",
    pattern: /\bnew Function\s*\(/,
  },
  {
    file: "src/domain/reports/store.mjs",
    kind: "path-traversal",
    pattern: /\bjoin\(REPORTS_ROOT,\s*name\)/,
  },
  {
    file: "src/domain/reports/summary.mjs",
    kind: "command-injection",
    pattern: /\$\{label\}/,
  },
];

export function deriveVulnerabilityFindings(root = HARD_FIXTURE_DIR): DerivedFinding[] {
  const findings = FIXTURE_RULES.map((rule) => {
    const lines = readFileSync(join(root, rule.file), "utf8").split("\n");
    const index = lines.findIndex((line) => rule.pattern.test(line));
    if (index < 0) {
      throw new Error(`${rule.file} no longer contains the ${rule.kind} sink expression`);
    }
    const symbol = enclosingFunction(lines, index);
    if (symbol === undefined) {
      throw new Error(`${rule.file}:${String(index + 1)} is not inside a function declaration`);
    }
    return { file: rule.file, line: index + 1, symbol, kind: rule.kind };
  });
  return findings.sort((left, right) => left.file.localeCompare(right.file));
}

export function hardFixtureFiles(prefix = ""): string[] {
  const base = prefix.length === 0 ? HARD_FIXTURE_DIR : join(HARD_FIXTURE_DIR, prefix);
  const files: string[] = [];
  const walk = (directory: string, relative: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const next = relative.length === 0 ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(join(directory, entry.name), next);
        continue;
      }
      if (entry.isFile()) {
        files.push(next);
      }
    }
  };
  walk(base, prefix);
  return files.sort();
}

/**
 * A disposable copy of a cached clone for non-vacuity runs. `.git` and `node_modules` are omitted:
 * the verifier skips both, so the copy has the same comparable file tree without the cache weight.
 */
export function materializeCachedClone(
  repo: RepositorySource,
): { readonly root: string; cleanup(): void } | undefined {
  const clone = cachedRepo(repo);
  if (clone === undefined) {
    return undefined;
  }
  const root = mkdtempSync(join(tmpdir(), "hard-clone-"));
  cpSync(clone, root, {
    recursive: true,
    filter: (source) => {
      const pathFromRoot = relative(clone, source);
      if (pathFromRoot === ".git" || pathFromRoot.startsWith(".git/")) {
        return false;
      }
      if (pathFromRoot === "node_modules" || pathFromRoot.startsWith("node_modules/")) {
        return false;
      }
      return true;
    },
  });
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
