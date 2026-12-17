import { cpSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * Pure/measurement helpers for the T11 engine and parser dependency probe.
 * This module is intentionally side-effect free apart from `dirSize`/`copyRepoTemp`
 * which only read or write the explicit paths they are given.
 */

export interface SampleSummary {
  readonly count: number;
  readonly min: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  readonly mean: number;
}

export function summarizeSamples(samples: readonly number[]): SampleSummary {
  const finite = samples.filter((value) => Number.isFinite(value) && value >= 0);
  if (finite.length === 0) {
    return { count: 0, min: 0, p50: 0, p95: 0, max: 0, mean: 0 };
  }
  const sorted = [...finite].sort((left, right) => left - right);
  const percentile = (fraction: number): number => {
    const rank = Math.ceil(fraction * sorted.length);
    const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
    return sorted[index] as number;
  };
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    count: sorted.length,
    min: sorted[0] as number,
    p50: percentile(0.5),
    p95: percentile(0.95),
    max: sorted[sorted.length - 1] as number,
    mean: total / sorted.length,
  };
}

export interface DirectorySize {
  readonly bytes: number;
  readonly files: number;
}

export function dirSize(root: string): DirectorySize {
  let bytes = 0;
  let files = 0;
  const visit = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      try {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          visit(path);
        } else if (entry.isFile()) {
          bytes += statSync(path).size;
          files += 1;
        }
      } catch {
        // Unreadable entries are ignored; the measurement reports what it could read.
      }
    }
  };
  visit(root);
  return { bytes, files };
}

export const EXCLUDED_COPY_DIRS: ReadonlySet<string> = new Set([
  ".git",
  ".codegraph",
  "node_modules",
  "target",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  "out",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".turbo",
  ".cache",
]);

/** Copies a repository into an explicit temp target excluding caches and VCS data. */
export function copyRepoTemp(sourceRoot: string, targetRoot: string): void {
  cpSync(sourceRoot, targetRoot, {
    recursive: true,
    filter: (sourcePath) => {
      const rel = relative(sourceRoot, sourcePath);
      if (rel.length === 0) return true;
      const segments = rel.split(sep);
      return !segments.some((segment) => EXCLUDED_COPY_DIRS.has(segment));
    },
  });
}

export interface KeyedItem {
  readonly key: string;
  readonly detail?: Record<string, unknown>;
}

export interface SetDiff {
  readonly common: readonly string[];
  readonly leftOnly: readonly string[];
  readonly rightOnly: readonly string[];
  readonly commonCount: number;
  readonly leftCount: number;
  readonly rightCount: number;
  readonly leftOnlyDetails: readonly Record<string, unknown>[];
  readonly rightOnlyDetails: readonly Record<string, unknown>[];
}

/**
 * Compares two sets of normalized keys, returning sorted key lists and a bounded
 * sample of detail records for mismatches so reports stay readable.
 */
export function diffKeyedSets(
  left: readonly KeyedItem[],
  right: readonly KeyedItem[],
  detailLimit = 5,
): SetDiff {
  const leftMap = new Map(left.map((item) => [item.key, item]));
  const rightMap = new Map(right.map((item) => [item.key, item]));
  const common: string[] = [];
  const leftOnly: string[] = [];
  const rightOnly: string[] = [];
  for (const key of leftMap.keys()) {
    if (rightMap.has(key)) common.push(key);
    else leftOnly.push(key);
  }
  for (const key of rightMap.keys()) {
    if (!leftMap.has(key)) rightOnly.push(key);
  }
  common.sort();
  leftOnly.sort();
  rightOnly.sort();
  const details = (keys: readonly string[], map: Map<string, KeyedItem>): Record<string, unknown>[] =>
    keys.slice(0, detailLimit).map((key) => ({ key, ...(map.get(key)?.detail ?? {}) }));
  return {
    common,
    leftOnly,
    rightOnly,
    commonCount: common.length,
    leftCount: leftMap.size,
    rightCount: rightMap.size,
    leftOnlyDetails: details(leftOnly, leftMap),
    rightOnlyDetails: details(rightOnly, rightMap),
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function round(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Deterministic sample of up to `limit` items spread across the sorted input. */
export function sampleEvenly<T>(items: readonly T[], limit: number): T[] {
  if (limit <= 0 || items.length === 0) return [];
  if (items.length <= limit) return [...items];
  if (limit === 1) return [items[0] as T];
  const result: T[] = [];
  for (let index = 0; index < limit; index += 1) {
    const position = Math.floor((index * (items.length - 1)) / (limit - 1));
    result.push(items[position] as T);
  }
  return result;
}

export function median(values: readonly number[]): number {
  return summarizeSamples(values).p50;
}

export interface ManifestSummary {
  readonly name?: string;
  readonly version?: string;
  readonly license?: string;
  readonly engines?: unknown;
  readonly scripts?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly main?: string;
  readonly types?: string;
  readonly exports?: unknown;
  readonly files?: readonly string[];
  readonly os?: readonly string[];
  readonly cpu?: readonly string[];
}

export function summarizePackageJson(raw: string): ManifestSummary | undefined {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      ...(typeof parsed["name"] === "string" ? { name: parsed["name"] } : {}),
      ...(typeof parsed["version"] === "string" ? { version: parsed["version"] } : {}),
      ...(typeof parsed["license"] === "string" ? { license: parsed["license"] } : {}),
      ...(parsed["engines"] === undefined ? {} : { engines: parsed["engines"] }),
      ...(parsed["scripts"] === undefined ? {} : { scripts: parsed["scripts"] as Record<string, string> }),
      ...(parsed["dependencies"] === undefined
        ? {}
        : { dependencies: parsed["dependencies"] as Record<string, string> }),
      ...(parsed["optionalDependencies"] === undefined
        ? {}
        : { optionalDependencies: parsed["optionalDependencies"] as Record<string, string> }),
      ...(typeof parsed["main"] === "string" ? { main: parsed["main"] } : {}),
      ...(typeof parsed["types"] === "string" ? { types: parsed["types"] } : {}),
      ...(parsed["exports"] === undefined ? {} : { exports: parsed["exports"] }),
      ...(Array.isArray(parsed["files"])
        ? { files: parsed["files"].filter((entry): entry is string => typeof entry === "string") }
        : {}),
      ...(Array.isArray(parsed["os"]) ? { os: parsed["os"].filter((entry): entry is string => typeof entry === "string") } : {}),
      ...(Array.isArray(parsed["cpu"])
        ? { cpu: parsed["cpu"].filter((entry): entry is string => typeof entry === "string") }
        : {}),
    };
  } catch {
    return undefined;
  }
}
