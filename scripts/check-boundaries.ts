/**
 * Import-boundary check for the dependency table in docs/ARCHITECTURE.md §3.
 *
 * The check is line-oriented on purpose: the architecture rules are about module
 * paths, not about semantic analysis, and a line scan keeps it dependency-free so
 * `node scripts/check-boundaries.ts` runs without a build step.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface SourceFile {
  /** Repository-relative POSIX path, for example `lib/pi/index.ts`. */
  path: string;
  source: string;
}

export interface ImportRef {
  specifier: string;
  /** 1-based line number of the import statement. */
  line: number;
}

export interface BoundaryViolation {
  file: string;
  line: number;
  specifier: string;
  rule: string;
  message: string;
}

export interface BoundaryRule {
  id: string;
  /** Rules only apply to production source; tests may import anything public. */
  appliesTo: (path: string) => boolean;
  forbidden: (target: string) => boolean;
  message: string;
}

const PI_PACKAGE_PREFIX = "@earendil-works/";
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"];

/** Import forms this repository uses: static, type-only, re-export, dynamic and bare. */
const SPECIFIER_PATTERNS: readonly RegExp[] = [
  /\bfrom\s*["']([^"'\n]+)["']/g,
  /\bimport\s*\(\s*["']([^"'\n]+)["']/g,
  /\brequire\s*\(\s*["']([^"'\n]+)["']/g,
  /^\s*import\s+["']([^"'\n]+)["']/g,
];

function isPiPackage(target: string): boolean {
  return target.startsWith(PI_PACKAGE_PREFIX) || target === "@earendil-works";
}

function isUnder(path: string, prefix: string): boolean {
  return path === prefix.replace(/\/$/, "") || path.startsWith(prefix);
}

function isProduction(path: string): boolean {
  return !isUnder(path, "tests/") && !isUnder(path, "benchmarks/");
}

/** Resolve a specification to a repository-relative path when it is a relative import. */
export function resolveSpecifier(fromPath: string, specifier: string): string {
  if (!specifier.startsWith(".")) {
    return specifier;
  }
  return posix.normalize(posix.join(posix.dirname(fromPath), specifier));
}

export const BOUNDARY_RULES: readonly BoundaryRule[] = [
  {
    id: "pi-host-imports",
    appliesTo: (path) =>
      isProduction(path) &&
      !isUnder(path, "lib/pi/") &&
      !isUnder(path, "extensions/") &&
      !isUnder(path, "contracts/"),
    forbidden: (target) => isPiPackage(target),
    message:
      "only lib/pi and extensions may import the Pi host (@earendil-works/*); keep host access behind lib/pi",
  },
  {
    id: "contracts-isolation",
    appliesTo: (path) => isUnder(path, "contracts/"),
    forbidden: (target) => isPiPackage(target) || isUnder(target, "lib/"),
    message:
      "contracts must not import lib/ or the Pi host; depend on the validation library and standard types only",
  },
  {
    id: "lib-core-isolation",
    appliesTo: (path) => isUnder(path, "lib/") && !isUnder(path, "lib/pi/"),
    forbidden: (target) => isUnder(target, "lib/pi/"),
    message:
      "lib core must not import the lib/pi host adapter; accept a request context or a port instead",
  },
  {
    id: "no-test-imports",
    appliesTo: (path) => isProduction(path),
    forbidden: (target) => isUnder(target, "tests/") || isUnder(target, "benchmarks/"),
    message: "production code must not import tests/ or benchmarks/",
  },
];

/** Extract import specifications with their line numbers, skipping comment lines. */
export function extractImportSpecifiers(source: string): ImportRef[] {
  const refs: ImportRef[] = [];
  const lines = source.split("\n");

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) {
      continue;
    }

    const seen = new Set<number>();
    const matches: Array<{ index: number; specifier: string }> = [];
    for (const pattern of SPECIFIER_PATTERNS) {
      pattern.lastIndex = 0;
      for (const match of line.matchAll(pattern)) {
        const specifier = match[1];
        if (specifier === undefined || match.index === undefined || seen.has(match.index)) {
          continue;
        }
        seen.add(match.index);
        matches.push({ index: match.index, specifier });
      }
    }

    matches.sort((left, right) => left.index - right.index);
    for (const match of matches) {
      refs.push({ specifier: match.specifier, line: index + 1 });
    }
  }

  return refs;
}

/** Pure boundary check over in-memory sources. Violations are sorted by file, line, rule. */
export function checkImportBoundaries(files: readonly SourceFile[]): BoundaryViolation[] {
  const violations: BoundaryViolation[] = [];

  for (const file of files) {
    for (const ref of extractImportSpecifiers(file.source)) {
      const target = resolveSpecifier(file.path, ref.specifier);
      for (const rule of BOUNDARY_RULES) {
        if (!rule.appliesTo(file.path) || !rule.forbidden(target)) {
          continue;
        }
        violations.push({
          file: file.path,
          line: ref.line,
          specifier: ref.specifier,
          rule: rule.id,
          message: rule.message,
        });
      }
    }
  }

  return violations.sort(
    (left, right) =>
      left.file.localeCompare(right.file) ||
      left.line - right.line ||
      left.rule.localeCompare(right.rule),
  );
}

/** Read the source roots the rules cover. Bounded walk: no repository-wide scan. */
export function collectSourceFiles(rootDir: string, roots = ["extensions", "lib", "contracts", "tests", "scripts"]): SourceFile[] {
  const files: SourceFile[] = [];

  for (const root of roots) {
    let entries: string[];
    try {
      entries = readdirSync(join(rootDir, root), { recursive: true, encoding: "utf8" });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!SOURCE_EXTENSIONS.some((extension) => entry.endsWith(extension))) {
        continue;
      }
      const relative = posix.join(root, entry.split("\\").join("/"));
      files.push({ path: relative, source: readFileSync(join(rootDir, root, entry), "utf8") });
    }
  }

  return files.sort((left, right) => left.path.localeCompare(right.path));
}

function main(): number {
  const rootDir = fileURLToPath(new URL("..", import.meta.url));
  const files = collectSourceFiles(rootDir);
  const violations = checkImportBoundaries(files);

  if (violations.length === 0) {
    console.log(`import boundaries: ${files.length} files checked, 0 violations`);
    return 0;
  }

  for (const violation of violations) {
    console.error(
      `${violation.file}:${violation.line} ${violation.rule}: ${violation.message} (imported "${violation.specifier}")`,
    );
  }
  console.error(`import boundaries: ${files.length} files checked, ${violations.length} violations`);
  return 1;
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && pathToFileURL(invokedPath).href === import.meta.url) {
  process.exitCode = main();
}
