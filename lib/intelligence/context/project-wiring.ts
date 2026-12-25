/**
 * Project/Git context wiring (Context Engine evolution slice 2, T2).
 *
 * Consumes the existing `project.ts` provider behind an in-memory, session-scoped,
 * fingerprint-keyed cache; performs language-neutral ecosystem discovery over an
 * already-enumerated path list (detected, never assumed — `unknown` when no known
 * manifest is present; a JS script is bound to its own manifest's directory via
 * the detected command's relative `cwd`, so a nested package script never runs
 * at the root); orders project rules into the stable prompt prefix
 * deterministically; and classifies changed files into a semantic changed-symbol
 * diff only where CIE facts + a non-textual tier support symbol identity, falling
 * back honestly to labelled textual hunks otherwise. This module executes nothing
 * itself except the bounded, fixed-argv `git rev-parse`/`git status` fingerprint
 * probe through the injected `CommandRunner` port, and adds no storage, tool or
 * LLM surface.
 */

import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import type { CommandRunner } from "../../../contracts/ports.ts";
import { isIgnoredDirectory } from "../../providers/knowledge/policy.ts";
import { sha256Hex } from "../../storage/hash.ts";
import { isSensitiveFile } from "../../workspace/sensitive.ts";
import type {
  ChangedFile,
  ProjectContextOutcome,
  ProjectContextProvider,
  ProjectDoc,
} from "./project.ts";
import { semanticChangeSummary } from "./project.ts";
import type { SyntaxFileFacts } from "../../code-intelligence/syntax.ts";
import { queryImporters, queryTests } from "../../code-intelligence/query.ts";
import type { CieQueryWorkspace } from "../../code-intelligence/query.ts";
import type { DependentRef as _DependentRef, StructuralFactsProvider as _StructuralFactsProvider } from "./change-context.ts";
import { renderChangeContext as _renderChangeContext } from "./change-context.ts";
import { renderDocSearchHits as _renderDocSearchHits, renderResolvedRules as _renderResolvedRules } from "./project-index.ts";
import type { DocSearchHit as _DocSearchHit } from "./project-index.ts";
import type { ResolvedRules as _ResolvedRules } from "./project-index.ts";
import type { ChangeContextValue as _ChangeContextValue } from "./change-context.ts";

/* -------------------------------------------------------------------------- */
/* Language-neutral ecosystem discovery                                       */
/* -------------------------------------------------------------------------- */

export type EcosystemCommandKind = "build" | "test" | "lint";

export interface DetectedEcosystem {
  readonly id: string;
  readonly languages: readonly string[];
  readonly manifests: readonly string[];
  readonly lockfiles: readonly string[];
}

export interface DetectedCommand {
  readonly kind: EcosystemCommandKind;
  readonly ecosystem: string;
  readonly status: "detected" | "unknown";
  readonly argv: readonly string[] | null;
  readonly command: string;
  /** Manifest or lockfile the detection came from; `unknown` when undetected. */
  readonly provenance: string;
  /**
   * Repo-relative package directory the command must run in when its script
   * lives in a nested manifest (e.g. `packages/ui` for `packages/ui/package.json`).
   * Absent for root-manifest commands, which run at the workspace root. A nested
   * script is never run at the root, where that script does not exist.
   */
  readonly cwd?: string;
  readonly reason?: string;
}

export interface EcosystemDiscovery {
  readonly status: "detected" | "unknown";
  readonly ecosystems: readonly DetectedEcosystem[];
  readonly manifests: readonly string[];
  readonly lockfiles: readonly string[];
  readonly configs: Readonly<Record<EcosystemCommandKind, readonly string[]>>;
  readonly unresolved: readonly string[];
}

interface EcosystemRule {
  readonly id: string;
  readonly languages: readonly string[];
  readonly manifestNames: readonly string[];
  readonly manifestSuffixes?: readonly string[];
  readonly build?: readonly string[];
  readonly test?: readonly string[];
  readonly lint?: readonly string[];
  /** npm-family: argv is decided by the lockfile actually present. */
  readonly packageManagerFromLockfile?: boolean;
}

const ECOSYSTEM_RULES: readonly EcosystemRule[] = [
  { id: "rust", languages: ["rust"], manifestNames: ["Cargo.toml"], build: ["cargo", "build"], test: ["cargo", "test"], lint: ["cargo", "clippy"] },
  { id: "go", languages: ["go"], manifestNames: ["go.mod"], build: ["go", "build", "./..."], test: ["go", "test", "./..."], lint: ["go", "vet", "./..."] },
  {
    id: "python", languages: ["python"], manifestNames: ["pyproject.toml", "setup.cfg", "setup.py", "requirements.txt"],
    // No canonical build/test/lint runner is implied by a manifest alone.
  },
  { id: "maven", languages: ["java", "kotlin", "scala"], manifestNames: ["pom.xml"], build: ["mvn", "-B", "package"], test: ["mvn", "-B", "test"] },
  { id: "gradle", languages: ["java", "kotlin", "scala"], manifestNames: ["build.gradle", "build.gradle.kts"], build: ["gradle", "build"], test: ["gradle", "test"] },
  { id: "cmake", languages: ["c", "cpp"], manifestNames: ["CMakeLists.txt"] },
  { id: "make", languages: [], manifestNames: ["Makefile", "GNUmakefile"], build: ["make"], test: ["make", "test"] },
  { id: "ruby", languages: ["ruby"], manifestNames: ["Gemfile"] },
  { id: "php", languages: ["php"], manifestNames: ["composer.json"] },
  { id: "dotnet", languages: ["csharp", "fsharp"], manifestNames: [], manifestSuffixes: [".csproj", ".fsproj", ".sln"], build: ["dotnet", "build"], test: ["dotnet", "test"] },
  { id: "elixir", languages: ["elixir"], manifestNames: ["mix.exs"], build: ["mix", "compile"], test: ["mix", "test"] },
  { id: "js-ts", languages: ["javascript", "typescript"], manifestNames: ["package.json"], packageManagerFromLockfile: true },
  { id: "dart", languages: ["dart"], manifestNames: ["pubspec.yaml"], build: ["dart", "compile"], test: ["dart", "test"] },
  { id: "swift", languages: ["swift"], manifestNames: ["Package.swift"], build: ["swift", "build"], test: ["swift", "test"] },
  { id: "haskell", languages: ["haskell"], manifestNames: ["cabal.project"], build: ["cabal", "build"], test: ["cabal", "test"] },
  { id: "julia", languages: ["julia"], manifestNames: ["Project.toml"], build: ["julia", "--project=.", "-e", "using Pkg; Pkg.build()"], test: ["julia", "--project=.", "-e", "using Pkg; Pkg.test()"] },
];

const LOCKFILE_NAMES: ReadonlySet<string> = new Set([
  "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb",
  "Cargo.lock", "go.sum", "poetry.lock", "uv.lock", "Pipfile.lock",
  "Gemfile.lock", "composer.lock", "flake.lock", "Podfile.lock",
]);

const PACKAGE_MANAGERS: readonly { lockfile: string; manager: string }[] = [
  { lockfile: "pnpm-lock.yaml", manager: "pnpm" },
  { lockfile: "yarn.lock", manager: "yarn" },
  { lockfile: "bun.lockb", manager: "bun" },
  { lockfile: "bun.lock", manager: "bun" },
  { lockfile: "package-lock.json", manager: "npm" },
];

function baseName(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] ?? path;
}

/** Repo-relative directory of a path ("" for a root-level path). */
function dirOfPath(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

function compareString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const TEST_CONFIG_PATTERNS: readonly RegExp[] = [
  /^jest\.config\./, /^vitest\.config\./, /^karma\.conf\./, /^phpunit\.xml(\.dist)?$/,
  /^pytest\.ini$/, /^tox\.ini$/, /^\.rspec$/, /^test_.*\.py$/, /.*\.test\.(ts|js|tsx|jsx|py|rb|go|rs)$/,
];
const LINT_CONFIG_NAMES: ReadonlySet<string> = new Set([
  ".eslintrc", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yml",
  "eslint.config.js", "eslint.config.mjs", "eslint.config.ts", ".flake8",
  "ruff.toml", "clippy.toml", ".golangci.yml", ".golangci.yaml", ".shellcheckrc",
  ".rubocop.yml", ".phpcs.xml", "phpstan.neon", "psalm.xml",
]);
const BUILD_CONFIG_NAMES: ReadonlySet<string> = new Set([
  "CMakeLists.txt", "Makefile", "GNUmakefile", "tsconfig.json", "Dockerfile",
]);

/**
 * Detects ecosystems, manifests, lockfiles, build/test/lint configs and
 * build/test/lint commands from an already-enumerated repo-relative path list.
 * Detection is by the files actually present (basename manifest names and
 * `.csproj`/`.sln`-style suffixes); nothing toolchain-specific is assumed when
 * the deciding file (e.g. a lockfile naming the package manager) is absent —
 * those commands stay `unknown` with `argv: null`.
 */
export function discoverEcosystems(
  relativePaths: readonly string[],
  options: {
    readonly maxPaths?: number;
    /**
     * Script names actually present in each `package.json` (manifest path ->
     * `scripts` keys), read by the caller. A JS build/test/lint command is
     * detected only when its script is present AND a lockfile names the
     * package manager — a lockfile alone never implies a runnable command.
     */
    readonly packageJsonScripts?: Readonly<Record<string, readonly string[]>>;
    /**
     * Named limits from an incomplete manifest discovery walk (depth/scan/
     * count caps). When non-empty, a missing script/manifest is reported as
     * unknown-incomplete — an incomplete walk cannot establish absence.
     */
    readonly manifestDiscoveryLimits?: readonly string[];
  } = {},
): EcosystemDiscovery {
  const maxPaths = options.maxPaths ?? 5000;
  const unresolved: string[] = [];
  const paths = relativePaths.slice(0, Math.max(0, maxPaths));
  if (relativePaths.length > paths.length) unresolved.push(`path list capped at ${maxPaths}; ${relativePaths.length - paths.length} omitted`);
  const presentPaths = new Set(paths.map((p) => (p.startsWith("./") ? p.slice(2) : p)));
  const manifests: string[] = [];
  const lockfiles = paths.filter((p) => LOCKFILE_NAMES.has(baseName(p))).sort(compareString);

  const ecosystems: DetectedEcosystem[] = [];
  const commandsByEcosystem = new Map<string, Partial<Record<EcosystemCommandKind, DetectedCommand>>>();

  for (const rule of ECOSYSTEM_RULES) {
    const foundManifests = paths.filter((p) => {
      const name = baseName(p);
      return rule.manifestNames.includes(name) || (rule.manifestSuffixes ?? []).some((s) => name.toLowerCase().endsWith(s));
    });
    if (foundManifests.length === 0) continue;
    foundManifests.sort(compareString);
    manifests.push(...foundManifests);
    ecosystems.push({
      id: rule.id,
      languages: rule.languages,
      manifests: foundManifests,
      lockfiles: lockfiles.filter((l) => foundManifests.some((m) => l.startsWith(m.split("/").slice(0, -1).join("/")) || m.split("/").length === 1)),
    });
    // A root manifest, when present, is the ecosystem's default binding;
    // a nested manifest binds only to commands actually tied to it below.
    const provenance = (foundManifests.find((m) => dirOfPath(m) === "") ?? foundManifests[0]) as string;
    const commands: Partial<Record<EcosystemCommandKind, DetectedCommand>> = {};
    const provenanceDir = dirOfPath(provenance);
    const put = (kind: EcosystemCommandKind, argv: readonly string[] | undefined, reason?: string) => {
      commands[kind] = argv !== undefined
        ? {
            kind, ecosystem: rule.id, status: "detected", argv, command: argv.join(" "), provenance,
            // A nested manifest's command belongs to its own directory, never the root.
            ...(provenanceDir === "" || provenanceDir.split("/").includes("..") ? {} : { cwd: provenanceDir }),
          }
        : { kind, ecosystem: rule.id, status: "unknown", argv: null, command: "", provenance, ...(reason === undefined ? {} : { reason }) };
    };
    if (rule.packageManagerFromLockfile === true) {
      // Per-manifest manager: the nearest lockfile at or above the script
      // manifest's own directory names its manager (its own directory wins
      // over an ancestor/root lockfile). A lockfile in an unrelated sibling
      // directory never leaks into another manifest's command.
      const managerForManifest = (manifest: string): string | undefined => {
        let dir = dirOfPath(manifest);
        for (;;) {
          const lock = PACKAGE_MANAGERS.find((entry) => presentPaths.has(dir === "" ? entry.lockfile : `${dir}/${entry.lockfile}`));
          if (lock !== undefined) return lock.manager;
          if (dir === "") return undefined;
          dir = dirOfPath(dir);
        }
      };
      // Manifests the caller actually inspected (a record entry exists, even
      // an empty script list). Anything else was left uninspected — e.g. by
      // the production script-read cap — and must not be reported as absent.
      const inspectedManifests =
        options.packageJsonScripts === undefined
          ? []
          : foundManifests.filter((m) => Object.prototype.hasOwnProperty.call(options.packageJsonScripts, m));
      const uninspectedManifests =
        options.packageJsonScripts === undefined ? foundManifests : foundManifests.filter((m) => !inspectedManifests.includes(m));
      // Root manifest preferred when it carries the script; otherwise the
      // first (sorted) manifest carrying it. Either way the chosen script
      // binds to *its own* manifest directory — never another manifest's.
      const scriptCandidates = [
        ...(foundManifests.includes("package.json") ? ["package.json"] : []),
        ...foundManifests.filter((m) => m !== "package.json"),
      ];
      // A lockfile names only the package manager; it never implies a
      // runnable command. Each kind needs its own script in package.json.
      const incompleteLimits = options.manifestDiscoveryLimits ?? [];
      for (const kind of ["build", "test", "lint"] as const) {
        const scriptManifest = scriptCandidates.find((m) => (options.packageJsonScripts?.[m] ?? []).includes(kind));
        if (scriptManifest === undefined) {
          put(
            kind,
            undefined,
            incompleteLimits.length > 0
              ? `no ${kind} script found in inspected package.json manifests; manifest discovery incomplete: ${incompleteLimits.join("; ")} (a ${kind} script in an undiscovered manifest cannot be ruled out)`
              : options.packageJsonScripts === undefined
                ? `${kind} script undetected: package.json scripts were not read; a lockfile alone never implies a runnable command`
                : uninspectedManifests.length > 0
                  ? `no ${kind} script found in inspected package.json manifests; package script discovery incomplete: ${inspectedManifests.length} of ${foundManifests.length} package manifest(s) inspected, ${uninspectedManifests.length} uninspected (a cap/limit may leave a ${kind} script undiscovered in an uninspected manifest)`
                  : `no ${kind} script in package.json; a lockfile alone never implies a runnable command`,
          );
        } else {
          const manager = managerForManifest(scriptManifest);
          if (manager === undefined) {
            put(kind, undefined, "package manager undetected: no known lockfile in the script manifest's directory or an ancestor directory");
          } else {
            // The script belongs to *its* manifest's directory: a nested
            // `packages/ui/package.json` script runs bounded in `packages/ui`,
            // never as a bare root invocation whose script does not exist;
            // a root script runs at the root (no cwd), never inheriting
            // another manifest's directory.
            const scriptDir = dirOfPath(scriptManifest);
            if (scriptDir.split("/").includes("..")) {
              put(kind, undefined, `${kind} script manifest path escapes the workspace: ${scriptManifest}`);
            } else {
              const argv = kind === "test" ? [manager, "test"] : [manager, "run", kind];
              commands[kind] = {
                kind,
                ecosystem: rule.id,
                status: "detected",
                argv,
                command: argv.join(" "),
                provenance: scriptManifest,
                ...(scriptDir === "" ? {} : { cwd: scriptDir }),
              };
            }
          }
        }
      }
    } else {
      put("build", rule.build, rule.build === undefined ? "no canonical build command for this ecosystem" : undefined);
      put("test", rule.test, rule.test === undefined ? "test runner undetected for this ecosystem" : undefined);
      put("lint", rule.lint, rule.lint === undefined ? "lint command undetected for this ecosystem" : undefined);
    }
    // PHPUnit is only a detected test command when its config is present.
    const phpunitPath = [...paths].sort(compareString).find((p) => baseName(p) === "phpunit.xml" || baseName(p) === "phpunit.xml.dist");
    if (rule.id === "php" && phpunitPath !== undefined) {
      const phpunitDir = phpunitPath.includes("/") ? phpunitPath.split("/").slice(0, -1).join("/") : "";
      commands.test = {
        kind: "test", ecosystem: "php", status: "detected",
        argv: ["vendor/bin/phpunit"], command: "vendor/bin/phpunit",
        provenance: phpunitPath,
        ...(phpunitDir === "" || phpunitDir.split("/").includes("..") ? {} : { cwd: phpunitDir }),
      };
    }
    // Gradle wrapper: bind only a wrapper checked in in the *same*
    // directory as the build manifest it serves (root wrapper => root
    // build, cwd undefined; nested wrapper => that nested build). A root
    // wrapper is never bound to a nested build.gradle that has none.
    if (rule.id === "gradle") {
      const wrapperCandidates = [
        ...foundManifests.filter((m) => dirOfPath(m) === ""),
        ...foundManifests.filter((m) => dirOfPath(m) !== ""),
      ];
      for (const manifest of wrapperCandidates) {
        const dir = dirOfPath(manifest);
        const wrapper = dir === "" ? "gradlew" : `${dir}/gradlew`;
        if (!presentPaths.has(wrapper)) continue;
        for (const kind of ["build", "test"] as const) {
          const ruleArgv = kind === "build" ? rule.build : rule.test;
          if (ruleArgv === undefined) continue;
          const argv = ["./gradlew", ...ruleArgv.slice(1)];
          commands[kind] = {
            kind,
            ecosystem: rule.id,
            status: "detected",
            argv,
            command: argv.join(" "),
            provenance: wrapper,
            ...(dir === "" ? {} : { cwd: dir }),
          };
        }
        break;
      }
    }
    commandsByEcosystem.set(rule.id, commands);
  }

  manifests.sort(compareString);
  ecosystems.sort((a, b) => compareString(a.id, b.id));

  const configs: Record<EcosystemCommandKind, string[]> = { build: [], test: [], lint: [] };
  for (const path of paths) {
    const name = baseName(path);
    if (BUILD_CONFIG_NAMES.has(name)) configs.build.push(path);
    if (TEST_CONFIG_PATTERNS.some((re) => re.test(name))) configs.test.push(path);
    if (LINT_CONFIG_NAMES.has(name) || /^eslint\.config\./.test(name) || /^\.eslintrc/.test(name)) configs.lint.push(path);
  }
  for (const kind of ["build", "test", "lint"] as const) configs[kind].sort(compareString);

  const status = ecosystems.length > 0 ? "detected" : "unknown";
  if (status === "unknown") {
    const incompleteLimits = options.manifestDiscoveryLimits ?? [];
    unresolved.push(
      incompleteLimits.length > 0
        ? `ecosystem:unknown:manifest discovery incomplete (${incompleteLimits.join("; ")}); absence of a known manifest cannot be established`
        : "ecosystem:unknown:no known manifest detected",
    );
  }
  const discovery: EcosystemDiscovery = Object.freeze({
    status,
    ecosystems: Object.freeze(ecosystems),
    manifests: Object.freeze(manifests),
    lockfiles: Object.freeze(lockfiles),
    configs: Object.freeze({
      build: Object.freeze(configs.build),
      test: Object.freeze(configs.test),
      lint: Object.freeze(configs.lint),
    }),
    unresolved: Object.freeze(unresolved),
  });
  COMMANDS_BY_DISCOVERY.set(discovery, commandsByEcosystem);
  return discovery;
}

const COMMANDS_BY_DISCOVERY = new WeakMap<EcosystemDiscovery, Map<string, Partial<Record<EcosystemCommandKind, DetectedCommand>>>>();

/** The detected command for a kind, or an honest `unknown` entry when none was detected. */
export function detectedCommand(discovery: EcosystemDiscovery, kind: EcosystemCommandKind): DetectedCommand {
  const byEcosystem = COMMANDS_BY_DISCOVERY.get(discovery);
  if (byEcosystem !== undefined) {
    // Deterministic: first ecosystem (sorted by id at discovery) with a detected argv wins;
    // otherwise the first ecosystem's unknown entry explains why.
    let fallback: DetectedCommand | undefined;
    for (const ecosystem of discovery.ecosystems) {
      const entry = byEcosystem.get(ecosystem.id)?.[kind];
      if (entry?.status === "detected") return entry;
      fallback ??= entry;
    }
    if (fallback !== undefined) return fallback;
  }
  return {
    kind,
    ecosystem: "unknown",
    status: "unknown",
    argv: null,
    command: "",
    provenance: "unknown",
    reason: "no known manifest detected for this ecosystem",
  };
}

/* -------------------------------------------------------------------------- */
/* Bounded nested manifest discovery (clean checkouts)                        */
/* -------------------------------------------------------------------------- */

export interface NestedManifestDiscoveryOptions {
  /** Directory levels below the root to descend. Default 6, hard cap 8. */
  readonly maxDepth?: number;
  /** Total directory entries examined. Default 2000, hard cap 10000. */
  readonly maxScanEntries?: number;
  /** Manifest/lockfile paths returned. Default 64, hard cap 256. */
  readonly maxManifests?: number;
  readonly signal?: AbortSignal;
}

export interface NestedManifestDiscovery {
  /**
   * Sorted repo-relative manifest and lockfile paths, root included, plus a
   * `gradlew` wrapper found beside its `build.gradle`/`build.gradle.kts`
   * (so nested-wrapper binding works in clean checkouts).
   */
  readonly paths: readonly string[];
  /** Named limits/skips explaining any incompleteness; empty when complete. */
  readonly limits: readonly string[];
}

const MANIFEST_FILE_NAMES: ReadonlySet<string> = new Set(ECOSYSTEM_RULES.flatMap((rule) => rule.manifestNames));
const MANIFEST_SUFFIXES: readonly string[] = [...new Set(ECOSYSTEM_RULES.flatMap((rule) => rule.manifestSuffixes ?? []))];

function isManifestOrLockfileName(name: string): boolean {
  return MANIFEST_FILE_NAMES.has(name) || LOCKFILE_NAMES.has(name) || MANIFEST_SUFFIXES.some((s) => name.toLowerCase().endsWith(s));
}

function boundedManifestOption(requested: number | undefined, fallback: number, hardMax: number): number {
  if (requested === undefined || !Number.isFinite(requested)) return fallback;
  const value = Math.floor(requested);
  return value < 1 ? fallback : Math.min(hardMax, value);
}

/**
 * Bounded, deterministic walk for known manifest/lockfile paths anywhere in
 * the workspace, root included — so a committed nested manifest
 * (`packages/ui/package.json`, `crates/app/Cargo.toml`) is discovered in a
 * clean checkout, not only when it appears among changed files. Entries are
 * visited in sorted order; hidden/ignored and sensitive directories and
 * symlinks are never descended (skips are named), and exceeding the depth,
 * scan-entry or manifest caps stops collection with the violated cap named
 * in `limits` instead of an unbounded or approximate result.
 */
export async function discoverNestedManifestPaths(
  workspaceRoot: string,
  options: NestedManifestDiscoveryOptions = {},
): Promise<NestedManifestDiscovery> {
  const maxDepth = boundedManifestOption(options.maxDepth, 6, 8);
  const maxScanEntries = boundedManifestOption(options.maxScanEntries, 2000, 10_000);
  const maxManifests = boundedManifestOption(options.maxManifests, 64, 256);
  const limits: string[] = [];
  const pushLimitOnce = (limit: string): void => {
    if (!limits.includes(limit)) limits.push(limit);
  };
  const paths: string[] = [];
  const wrapperPaths: string[] = [];
  let scanned = 0;
  let stopped = false;
  const walk = async (absoluteDir: string, relativeDir: string, depth: number): Promise<void> => {
    if (stopped || options.signal?.aborted) return;
    let entries;
    try {
      entries = await readdir(absoluteDir, { withFileTypes: true });
    } catch {
      pushLimitOnce(`unreadable-dir:${relativeDir === "" ? "." : relativeDir}`);
      return;
    }
    entries.sort((a, b) => compareString(a.name, b.name));
    for (const entry of entries) {
      if (stopped || options.signal?.aborted) return;
      scanned += 1;
      if (scanned > maxScanEntries) {
        pushLimitOnce(`max-manifest-scan-entries:${maxScanEntries}`);
        stopped = true;
        return;
      }
      const relativePath = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        pushLimitOnce(`symlink-skipped:${relativePath}`);
        continue;
      }
      if (entry.isDirectory()) {
        if (isSensitiveFile(entry.name)) {
          pushLimitOnce(`sensitive-skipped:${relativePath}`);
          continue;
        }
        if (isIgnoredDirectory(entry.name)) continue;
        if (depth >= maxDepth) {
          pushLimitOnce(`max-nested-manifest-depth:${maxDepth}`);
          continue;
        }
        await walk(`${absoluteDir}/${entry.name}`, relativePath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      // A Gradle wrapper is not a manifest, but nested-wrapper binding needs
      // it (only beside its build manifest, filtered after the walk).
      if (entry.name === "gradlew") {
        if (isSensitiveFile(entry.name)) pushLimitOnce(`sensitive-skipped:${relativePath}`);
        else wrapperPaths.push(relativePath);
        continue;
      }
      if (!isManifestOrLockfileName(entry.name)) continue;
      if (isSensitiveFile(entry.name)) {
        pushLimitOnce(`sensitive-skipped:${relativePath}`);
        continue;
      }
      paths.push(relativePath);
      if (paths.length > maxManifests) {
        paths.length = maxManifests;
        pushLimitOnce(`max-nested-manifests:${maxManifests}`);
        stopped = true;
        return;
      }
    }
  };
  await walk(workspaceRoot, "", 0);
  if (options.signal?.aborted) pushLimitOnce("cancelled:nested-manifest-discovery");
  for (const wrapper of wrapperPaths) {
    const dir = dirOfPath(wrapper);
    const hasBuildManifest = paths.some((p) => dirOfPath(p) === dir && (baseName(p) === "build.gradle" || baseName(p) === "build.gradle.kts"));
    if (hasBuildManifest) paths.push(wrapper);
  }
  paths.sort(compareString);
  return { paths, limits };
}

/* -------------------------------------------------------------------------- */
/* Fingerprints + in-memory session cache                                     */
/* -------------------------------------------------------------------------- */

export interface ProjectFingerprintParts {
  readonly head?: string | null;
  readonly indexFingerprint?: string;
  readonly workspaceFingerprint?: string;
  readonly manifestFingerprint?: string;
}

/** Canonical fingerprint over git HEAD / index / workspace / manifest parts. Missing parts hash as `unknown`. */
export function projectFingerprint(parts: ProjectFingerprintParts): string {
  const canonical = [
    `head=${parts.head ?? "unknown"}`,
    `index=${parts.indexFingerprint ?? "unknown"}`,
    `workspace=${parts.workspaceFingerprint ?? "unknown"}`,
    `manifest=${parts.manifestFingerprint ?? "unknown"}`,
  ].join("\u0000");
  return sha256Hex(new TextEncoder().encode(canonical));
}

export interface ProjectContextCache {
  readonly size: number;
  get(key: string, fingerprint: string): unknown;
  set(key: string, fingerprint: string, value: unknown): void;
  getOrLoad<T>(key: string, fingerprint: string, loader: () => Promise<T>): Promise<T>;
  clear(): void;
}

/** Bounded in-memory session cache keyed by (operation key, fingerprint); oldest entry evicts first. */
export function createProjectContextCache(maxEntries = 32): ProjectContextCache {
  const bound = Math.max(1, Math.min(256, Math.floor(maxEntries) || 32));
  const entries = new Map<string, { fingerprint: string; value: unknown }>();
  const idOf = (key: string, fingerprint: string) => `${fingerprint}\u0000${key}`;
  const cache: ProjectContextCache = {
    get size() { return entries.size; },
    get(key, fingerprint) {
      return entries.get(idOf(key, fingerprint))?.value;
    },
    set(key, fingerprint, value) {
      const id = idOf(key, fingerprint);
      if (entries.has(id)) entries.delete(id);
      entries.set(id, { fingerprint, value });
      while (entries.size > bound) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    async getOrLoad(key, fingerprint, loader) {
      const hit = cache.get(key, fingerprint);
      if (hit !== undefined) return hit as Awaited<ReturnType<typeof loader>>;
      const value = await loader();
      cache.set(key, fingerprint, value);
      return value;
    },
    clear() { entries.clear(); },
  };
  return cache;
}

/** Workspace identity extracted from a request context, so distinct roots never share cache entries. */
function workspaceKeyOf(ctx: unknown): string {
  if (ctx === null || typeof ctx !== "object") return "workspace:unknown";
  const record = ctx as Record<string, unknown>;
  const workspace = record["workspace"] as Record<string, unknown> | undefined;
  const root = workspace?.["root"] ?? record["workspaceRoot"] ?? workspace?.["id"] ?? record["cwd"];
  return typeof root === "string" && root !== "" ? `workspace:${root}` : "workspace:unknown";
}

function stableKeyOf(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableKeyOf).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter((k) => k !== "signal").sort(compareString);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableKeyOf(record[k])}`).join(",")}}`;
}

const CACHEABLE_STATUSES: ReadonlySet<string> = new Set(["ok", "partial", "no-matches"]);

/**
 * Wraps the existing project provider with the fingerprint cache. The fingerprint
 * comes from the injected `fingerprintFor` (typically {@link gitFingerprint}); when
 * it is absent/`unknown` the call passes through uncached, so stale context is
 * never served silently. Failure outcomes are never cached.
 */
export function withProjectContextCache(
  base: ProjectContextProvider,
  cache: ProjectContextCache,
  fingerprintFor: (ctx: unknown, operation: string) => Promise<string | undefined> | string | undefined,
): ProjectContextProvider {
  const wrap = <T,>(
    operation: string,
    ctx: unknown,
    call: () => Promise<ProjectContextOutcome<T>>,
    keyOf: (args: unknown) => string,
    fingerprintArgs: unknown,
  ): Promise<ProjectContextOutcome<T>> => {
    return (async () => {
      let fingerprint: string | undefined;
      try {
        fingerprint = await fingerprintFor(ctx, operation);
      } catch {
        fingerprint = undefined;
      }
      if (fingerprint === undefined || fingerprint === "" || fingerprint === "unknown") {
        return call();
      }
      const key = `${workspaceKeyOf(ctx)}\u0000${operation}:${keyOf(fingerprintArgs)}`;
      const hit = cache.get(key, fingerprint) as ProjectContextOutcome<T> | undefined;
      if (hit !== undefined) return hit;
      const outcome = await call();
      if (CACHEABLE_STATUSES.has(outcome.status)) cache.set(key, fingerprint, outcome);
      return outcome;
    })();
  };
  return {
    recentCommits: (ctx, options) => wrap("recentCommits", ctx, () => base.recentCommits(ctx, options), (a) => stableKeyOf(a), options ?? {}),
    diffSummary: (ctx, options) => wrap("diffSummary", ctx, () => base.diffSummary(ctx, options), (a) => stableKeyOf(a), options ?? {}),
    blame: (ctx, options) => wrap("blame", ctx, () => base.blame(ctx, options), (a) => stableKeyOf(a), options),
    coChange: (ctx, options) => wrap("coChange", ctx, () => base.coChange(ctx, options), (a) => stableKeyOf(a), options ?? {}),
    discoverProjectRules: (ctx, options) => wrap("discoverProjectRules", ctx, () => base.discoverProjectRules(ctx, options), (a) => stableKeyOf(a), options ?? {}),
  };
}

/* -------------------------------------------------------------------------- */
/* Git fingerprint probe + porcelain status parsing                           */
/* -------------------------------------------------------------------------- */

export interface GitStatusEntry {
  readonly path: string;
  readonly indexCode: string;
  readonly worktreeCode: string;
  readonly untracked: boolean;
  readonly previousPath?: string;
}

const PORCELAIN_V1_CODES: ReadonlySet<string> = new Set([" ", "M", "T", "A", "D", "R", "C", "U", "?", "!"]);

/**
 * Parse `git status --porcelain=v1 -z` output; malformed records are counted, never guessed.
 * A record is malformed unless it is exactly `XY <path>` with X/Y porcelain v1 codes
 * (` `, M, T, A, D, R, C, U, plus paired `??`/`!!`), a non-empty path, and R/C only in X
 * (the worktree code never carries rename/copy). Equal tracked pairs are valid — `MM` is a
 * file modified in both the index and the worktree, and unmerged pairs (`UU`, `AA`, `DD`) are
 * likewise real porcelain output; only `?`/`!` must be paired with themselves. Anything else — e.g. a v2-shaped or
 * invented pair like `ZZ` — is counted malformed so fingerprint callers stay uncacheable.
 */
export function parseGitStatusPorcelainZ(text: string): { readonly entries: readonly GitStatusEntry[]; readonly malformed: number } {
  const tokens = text.split("\u0000");
  // `-z` framing: every record is NUL-terminated. Non-empty output without a
  // trailing NUL ends in an unterminated (truncated) record — malformed,
  // never a complete entry (the fingerprint caller stays uncacheable).
  const unterminated = text.length > 0 && !text.endsWith("\u0000");
  const entries: GitStatusEntry[] = [];
  let malformed = 0;
  let index = 0;
  while (index < tokens.length) {
    const tokenIndex = index;
    const token = tokens[index] ?? "";
    index += 1;
    if (token === "") continue;
    if (unterminated && tokenIndex === tokens.length - 1) {
      malformed += 1;
      continue;
    }
    if (token.length < 4 || token[2] !== " ") {
      malformed += 1;
      continue;
    }
    const indexCode = token[0] as string;
    const worktreeCode = token[1] as string;
    const path = token.slice(3);
    if (
      !PORCELAIN_V1_CODES.has(indexCode) ||
      !PORCELAIN_V1_CODES.has(worktreeCode) ||
      path === "" ||
      ((indexCode === "?" || indexCode === "!") && worktreeCode !== indexCode) ||
      ((worktreeCode === "?" || worktreeCode === "!") && worktreeCode !== indexCode) ||
      worktreeCode === "R" ||
      worktreeCode === "C"
    ) {
      malformed += 1;
      continue;
    }
    if (indexCode === "R" || indexCode === "C") {
      const previousIndex = index;
      const previousRaw = tokens[index];
      index += 1;
      if (previousRaw === undefined || previousRaw === "" || (unterminated && previousIndex === tokens.length - 1)) {
        malformed += 1;
        continue;
      }
      entries.push({ path, indexCode, worktreeCode, untracked: false, previousPath: previousRaw });
      continue;
    }
    entries.push({ path, indexCode, worktreeCode, untracked: indexCode === "?" && worktreeCode === "?" });
  }
  return { entries, malformed };
}

const FINGERPRINT_TIMEOUT_MS = 5_000;
const FINGERPRINT_MAX_BYTES = 1_048_576;
/** Bounded dirty-content hashing for the fingerprint: exceeding any cap makes the fingerprint incomplete (uncacheable), never approximate. */
const FINGERPRINT_MAX_DIRTY_FILES = 256;
const FINGERPRINT_MAX_FILE_BYTES = 262_144;
const FINGERPRINT_MAX_TOTAL_BYTES = 4_194_304;

export interface GitFingerprintDetailed {
  readonly fingerprint?: string;
  /** Named limits explaining an incomplete fingerprint; empty when complete. */
  readonly limits: readonly string[];
}

/**
 * Fingerprint of HEAD + porcelain status + a hash of the actual working-tree
 * content of every dirty/untracked file (bounded caps), through the injected
 * runner: fixed argv (no shell), explicit cwd, bounded time/output,
 * optional-locks off. The workspace root itself is part of the fingerprint, so
 * distinct roots never share one. Any failure or cap/truncation yields no
 * fingerprint plus a named limit — the caller then treats the context as
 * uncacheable rather than guessing a complete-looking fingerprint.
 */
export async function gitFingerprintDetailed(
  runner: CommandRunner,
  input: { readonly workspaceRoot: string; readonly signal?: AbortSignal; readonly timeoutMs?: number },
): Promise<GitFingerprintDetailed> {
  const timeoutMs = Math.max(1, Math.min(60_000, Math.floor(input.timeoutMs ?? FINGERPRINT_TIMEOUT_MS) || FINGERPRINT_TIMEOUT_MS));
  const env = { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_ATTR_NOSYSTEM: "1" };
  const incomplete = (limits: readonly string[]): GitFingerprintDetailed => ({ limits: [...limits] });
  try {
    const head = await runner.run("git", {
      args: ["rev-parse", "HEAD"],
      cwd: input.workspaceRoot,
      timeoutMs,
      maxOutputBytes: 4096,
      env,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (head.timedOut || head.cancelled || head.spawnErrorCode !== undefined || head.exitCode !== 0) return incomplete(["git-fingerprint-unavailable:rev-parse"]);
    if (head.truncated) return incomplete(["truncated:git-rev-parse-max-output-bytes"]);
    const status = await runner.run("git", {
      // `--untracked-files=all` expands untracked directories into individual
      // files, so a second edit anywhere under one moves the fingerprint.
      args: ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
      cwd: input.workspaceRoot,
      timeoutMs,
      maxOutputBytes: FINGERPRINT_MAX_BYTES,
      env,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (status.timedOut || status.cancelled || status.spawnErrorCode !== undefined || status.exitCode !== 0) return incomplete(["git-fingerprint-unavailable:status"]);
    if (status.truncated) return incomplete(["truncated:git-status-max-output-bytes"]);
    const parsed = parseGitStatusPorcelainZ(status.stdout);
    if (parsed.malformed > 0) return incomplete([`malformed-records:${parsed.malformed}`]);
    if (parsed.entries.length > FINGERPRINT_MAX_DIRTY_FILES) {
      return incomplete([`dirty-fingerprint-max-files:${FINGERPRINT_MAX_DIRTY_FILES}`]);
    }
    const root = resolve(input.workspaceRoot);
    const encoder = new TextEncoder();
    const lines: string[] = [];
    let totalBytes = 0;
    // The file cap counts expanded files too: a collapsed untracked directory
    // contributing hundreds of files is over-cap, never approximate.
    let expandedCount = parsed.entries.length;
    const sorted = [...parsed.entries].sort((a, b) => compareString(a.path, b.path));
    for (const entry of sorted) {
      if (entry.path === "" || isAbsolute(entry.path) || entry.path.split("/").includes("..")) {
        return incomplete([`dirty-fingerprint-unsafe-path:${entry.path}`]);
      }
      const target = resolve(root, entry.path);
      const rel = relative(root, target);
      if (rel.startsWith("..") || isAbsolute(rel)) return incomplete([`dirty-fingerprint-unsafe-path:${entry.path}`]);
      let descriptor: string;
      try {
        const info = await lstat(target);
        if (info.isSymbolicLink()) {
          descriptor = `symlink:${await readlink(target)}`;
        } else if (info.isDirectory()) {
          // Defence in depth for a collapsed `?? dir/` entry (e.g. a runner
          // that reports normal mode): expand it into a bounded, sorted list
          // of per-file content hashes under the same caps as top-level
          // entries. Exceeding any cap makes the fingerprint incomplete.
          const base = entry.path.replace(/\/+$/, "");
          const dirLines: string[] = [];
          const walk = async (dirAbs: string, relDir: string, depth: number): Promise<string | undefined> => {
            if (depth > 32) return `dirty-fingerprint-max-depth:32:${entry.path}`;
            let names: readonly string[];
            try {
              names = (await readdir(dirAbs)).sort(compareString);
            } catch {
              return `dirty-fingerprint-unreadable-dir:${entry.path}`;
            }
            for (const name of names) {
              const childAbs = `${dirAbs}/${name}`;
              const childRel = relDir === "" ? `${base}/${name}` : `${relDir}/${name}`;
              expandedCount += 1;
              if (expandedCount > FINGERPRINT_MAX_DIRTY_FILES) return `dirty-fingerprint-max-files:${FINGERPRINT_MAX_DIRTY_FILES}`;
              let child;
              try {
                child = await lstat(childAbs);
              } catch {
                dirLines.push(`${childRel}\u0000missing`);
                continue;
              }
              if (child.isSymbolicLink()) {
                dirLines.push(`${childRel}\u0000symlink:${await readlink(childAbs).catch(() => "unreadable")}`);
              } else if (child.isDirectory()) {
                const limit = await walk(childAbs, childRel, depth + 1);
                if (limit !== undefined) return limit;
              } else if (!child.isFile()) {
                dirLines.push(`${childRel}\u0000other`);
              } else if (child.size > FINGERPRINT_MAX_FILE_BYTES) {
                return `dirty-fingerprint-max-file-bytes:${FINGERPRINT_MAX_FILE_BYTES}:${childRel}`;
              } else {
                let bytes: Buffer;
                try {
                  bytes = await readFile(childAbs);
                } catch {
                  dirLines.push(`${childRel}\u0000missing`);
                  continue;
                }
                if (bytes.byteLength > FINGERPRINT_MAX_FILE_BYTES) return `dirty-fingerprint-max-file-bytes:${FINGERPRINT_MAX_FILE_BYTES}:${childRel}`;
                totalBytes += bytes.byteLength;
                if (totalBytes > FINGERPRINT_MAX_TOTAL_BYTES) return `dirty-fingerprint-max-total-bytes:${FINGERPRINT_MAX_TOTAL_BYTES}`;
                dirLines.push(`${childRel}\u0000sha256:${sha256Hex(bytes)}:${bytes.byteLength}`);
              }
            }
            return undefined;
          };
          const limit = await walk(target, "", 0);
          if (limit !== undefined) return incomplete([limit]);
          descriptor = `directory-expanded:${dirLines.length}:${sha256Hex(encoder.encode(dirLines.join("\u0000")))}`;
        } else if (!info.isFile()) {
          descriptor = "other";
        } else if (info.size > FINGERPRINT_MAX_FILE_BYTES) {
          return incomplete([`dirty-fingerprint-max-file-bytes:${FINGERPRINT_MAX_FILE_BYTES}:${entry.path}`]);
        } else {
          const bytes = await readFile(target);
          if (bytes.byteLength > FINGERPRINT_MAX_FILE_BYTES) {
            return incomplete([`dirty-fingerprint-max-file-bytes:${FINGERPRINT_MAX_FILE_BYTES}:${entry.path}`]);
          }
          totalBytes += bytes.byteLength;
          if (totalBytes > FINGERPRINT_MAX_TOTAL_BYTES) {
            return incomplete([`dirty-fingerprint-max-total-bytes:${FINGERPRINT_MAX_TOTAL_BYTES}`]);
          }
          descriptor = `sha256:${sha256Hex(bytes)}:${bytes.byteLength}`;
        }
      } catch {
        descriptor = "missing";
      }
      lines.push(`${entry.indexCode}${entry.worktreeCode} ${entry.path}\u0000${entry.previousPath ?? ""}\u0000${descriptor}`);
    }
    const statusHash = sha256Hex(encoder.encode(status.stdout));
    const contentHash = sha256Hex(encoder.encode(lines.join("\u0000")));
    return {
      fingerprint: projectFingerprint({
        head: head.stdout.trim() || "unknown",
        indexFingerprint: statusHash,
        workspaceFingerprint: sha256Hex(encoder.encode(`${root}\u0000${statusHash}\u0000${contentHash}`)),
      }),
      limits: [],
    };
  } catch {
    return incomplete(["git-fingerprint-unavailable"]);
  }
}

/** Complete-only fingerprint (see {@link gitFingerprintDetailed}); incomplete probes yield `undefined`. */
export async function gitFingerprint(
  runner: CommandRunner,
  input: { readonly workspaceRoot: string; readonly signal?: AbortSignal; readonly timeoutMs?: number },
): Promise<string | undefined> {
  return (await gitFingerprintDetailed(runner, input)).fingerprint;
}

/* -------------------------------------------------------------------------- */
/* Stable-prefix ordering + rendering                                         */
/* -------------------------------------------------------------------------- */

export type ProjectDocLike = Pick<ProjectDoc, "relativePath" | "kind" | "sizeBytes" | "contentHash" | "excerpt" | "excerptTruncated">;

function docPriority(doc: { readonly relativePath: string; readonly kind?: string }): number {
  const path = doc.relativePath;
  const depth = path.split("/").length;
  if (path === "AGENTS.md" || path.endsWith("/AGENTS.md")) return 0;
  if (path === "CLAUDE.md" || path.endsWith("/CLAUDE.md")) return 1;
  if (doc.kind === "readme" && depth === 1) return 2;
  if (doc.kind === "adr") return 3;
  if (doc.kind === "project-rules") return 4;
  if (doc.kind === "skill") return 5;
  if (doc.kind === "readme") return 6;
  return 7;
}

/** Deterministic stable-prefix order: durable root rules first, then ADRs/rules/skills/docs, path-sorted within a rank. */
export function orderStablePrefixDocs<T extends { readonly relativePath: string; readonly kind?: string }>(docs: readonly T[]): readonly T[] {
  return [...docs].sort((a, b) => docPriority(a) - docPriority(b) || compareString(a.relativePath, b.relativePath));
}

const DEFAULT_MAX_PREFIX_BYTES = 4096;

/**
 * Renders discovered docs as one bounded stable-prefix block: header naming the
 * freshness/provenance contract, then per doc its path, kind, byte size, short
 * content hash and excerpt (capped in document order). An empty discovery renders
 * an honest `unknown` line, never silence that reads as "no rules exist".
 */
const MAX_PREFIX_DOC_EXCERPT_BYTES = 384;

function capExcerptBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const buf = Buffer.from(text, "utf8");
  let end = Math.min(maxBytes, buf.length);
  while (end > 0 && end < buf.length && (buf[end]! & 0xc0) === 0x80) end -= 1;
  return `${buf.subarray(0, Math.max(0, end)).toString("utf8")}…`;
}

export function renderStablePrefixRules(
  docs: readonly ProjectDocLike[],
  options: { readonly maxBytes?: number; readonly fingerprint?: string } = {},
): string {
  const requested = options.maxBytes !== undefined && Number.isFinite(options.maxBytes) ? Math.floor(options.maxBytes) : DEFAULT_MAX_PREFIX_BYTES;
  const maxBytes = requested >= 64 ? requested : DEFAULT_MAX_PREFIX_BYTES;
  const header = "Project rules (stable prefix; durable before volatile)";
  if (docs.length === 0) {
    return `${header}\nProject rules: unknown — no project rules/docs were discovered in this workspace.`;
  }
  const lines = [header];
  if (options.fingerprint !== undefined) lines.push(`Fingerprint: ${options.fingerprint.slice(0, 16)}`);
  let used = Buffer.byteLength(lines.join("\n"), "utf8");
  for (const doc of orderStablePrefixDocs(docs)) {
    const excerpt = doc.kind === "project-rules" ? doc.excerpt : capExcerptBytes(doc.excerpt, MAX_PREFIX_DOC_EXCERPT_BYTES);
    const excerptTruncated = doc.excerptTruncated || excerpt !== doc.excerpt;
    const meta = `## ${doc.relativePath} (${doc.kind}, ${doc.sizeBytes} bytes, sha256:${doc.contentHash.slice(0, 12)}${excerptTruncated ? ", excerpt truncated" : ""})`;
    const block = `${meta}\n${excerpt}`;
    const blockBytes = Buffer.byteLength(block, "utf8") + 1;
    if (used + blockBytes > maxBytes) break;
    lines.push(block);
    used += blockBytes;
  }
  const text = lines.join("\n");
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const suffix = "…[truncated]";
  return `${text.slice(0, Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8") - 16))}${suffix}`;
}

/* -------------------------------------------------------------------------- */
/* Semantic changed-symbol diff with honest textual fallback                  */
/* -------------------------------------------------------------------------- */

export type DiffLanguageTier = "verified-syntax" | "delegated-AST" | "textual-partial" | "unknown";

const EXTENSION_LANGUAGES: Readonly<Record<string, string>> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", rb: "ruby", go: "go", rs: "rust", java: "java", kt: "kotlin", kts: "kotlin",
  scala: "scala", cs: "csharp", fs: "fsharp", php: "php", c: "c", h: "c", cpp: "cpp", cc: "cpp",
  hpp: "cpp", ex: "elixir", exs: "elixir", swift: "swift", dart: "dart", lua: "lua", pl: "perl",
  sh: "shell", bash: "shell", hs: "haskell", jl: "julia", vue: "vue", svelte: "svelte",
};

/** Best-effort language label from the file extension; the tier claim always comes from the caller. */
export function languageForPath(path: string): string {
  const name = baseName(path);
  if (name === "Makefile" || name === "GNUmakefile") return "make";
  if (name === "Dockerfile") return "dockerfile";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "unknown";
  return EXTENSION_LANGUAGES[name.slice(dot + 1).toLowerCase()] ?? "unknown";
}

export interface ChangedSymbolDiff {
  readonly path: string;
  readonly language: string;
  readonly languageTier: DiffLanguageTier;
  readonly mode: "semantic" | "textual-fallback";
  readonly category: string;
  readonly isTest: boolean;
  readonly coverage: "before+after" | "after-only" | "before-only" | "metadata-only";
  readonly addedDeclarations: readonly string[];
  readonly removedDeclarations: readonly string[];
  readonly keptDeclarations: readonly string[];
  readonly addedImports: readonly string[];
  readonly removedImports: readonly string[];
  readonly limits: readonly string[];
  readonly provenance: string;
}

/**
 * Classifies changed files: semantic symbol diffs only when CIE facts were
 * supplied for a side AND the caller's tier for the path is not textual-partial;
 * otherwise an honest textual fallback with empty symbol lists — changed-symbol
 * mentions never claim symbol identity for textual-partial or fact-less files.
 */
export function changedSymbolDiff(
  changed: readonly ChangedFile[],
  options: {
    readonly beforeByPath?: ReadonlyMap<string, SyntaxFileFacts>;
    readonly afterByPath?: ReadonlyMap<string, SyntaxFileFacts>;
    readonly tierForPath?: (path: string) => DiffLanguageTier;
    readonly maxNamesPerFile?: number;
  } = {},
): { readonly files: readonly ChangedSymbolDiff[]; readonly limits: readonly string[] } {
  const semantic = semanticChangeSummary(
    changed.map((file) => ({
      path: file.path,
      status: file.status,
      ...(file.previousPath === undefined ? {} : { previousPath: file.previousPath }),
      after: options.afterByPath?.get(file.path) ?? null,
      before: options.beforeByPath?.get(file.previousPath ?? file.path) ?? null,
    })),
    options.maxNamesPerFile === undefined ? {} : { maxNamesPerFile: options.maxNamesPerFile },
  );
  const limits: string[] = [...semantic.limits];
  const files = changed.map((file, index) => {
    const base = semantic.files[index]!;
    const tier = options.tierForPath?.(file.path) ?? "unknown";
    const hasFacts = base.coverage !== "metadata-only";
    const useSemantic = hasFacts && tier !== "textual-partial" && tier !== "unknown";
    const fileLimits: string[] = [];
    if (!useSemantic) {
      fileLimits.push(
        hasFacts && tier === "textual-partial"
          ? "textual-partial:no-symbol-identity:textual hunks only"
          : "textual-fallback:no CIE facts for this file:textual hunks only, no symbol identity claimed",
      );
    }
    return {
      path: file.path,
      language: languageForPath(file.path),
      languageTier: tier,
      mode: useSemantic ? ("semantic" as const) : ("textual-fallback" as const),
      category: base.category,
      isTest: base.isTest,
      coverage: base.coverage,
      addedDeclarations: useSemantic ? base.addedDeclarations : [],
      removedDeclarations: useSemantic ? base.removedDeclarations : [],
      keptDeclarations: useSemantic ? base.keptDeclarations : [],
      addedImports: useSemantic ? base.addedImports : [],
      removedImports: useSemantic ? base.removedImports : [],
      limits: fileLimits,
      provenance: useSemantic ? `cie-syntax-facts:${tier}` : `textual-diff:${tier}`,
    };
  });
  return { files, limits };
}

/**
 * Bounded rendering of ecosystem discovery + changed-file diff labels for
 * delivery (prompt stable prefix). Detected commands are printed only when
 * detected (unknown stays unknown with its reason); changed files carry their
 * exact mode/tier label — semantic symbol names appear only for semantic
 * files, textual-fallback files claim no symbol identity.
 */
export function renderEcosystemAndChangedFiles(
  discovery: EcosystemDiscovery,
  diff: { readonly files: readonly ChangedSymbolDiff[]; readonly limits: readonly string[] },
  options: { readonly maxBytes?: number; readonly maxFiles?: number } = {},
): string {
  const maxBytes = Math.max(256, Math.min(8192, Math.floor(options.maxBytes ?? 2048) || 2048));
  const maxFiles = Math.max(1, Math.min(50, Math.floor(options.maxFiles ?? 20) || 20));
  const encoder = new TextEncoder();
  const lines: string[] = [];
  if (discovery.status === "detected") {
    const parts = discovery.ecosystems.map(
      (e) => `${e.id} (${e.languages.join(", ") || "language-neutral"}; manifests: ${e.manifests.join(", ")})`,
    );
    lines.push(`Project ecosystem: ${parts.join("; ")}`);
    for (const kind of ["build", "test", "lint"] as const) {
      const cmd = detectedCommand(discovery, kind);
      lines.push(
        cmd.status === "detected"
          ? `Detected ${kind} command (${cmd.ecosystem}, via ${cmd.provenance}): ${cmd.command}`
          : `Detected ${kind} command: unknown${cmd.reason === undefined ? "" : ` — ${cmd.reason}`}`,
      );
    }
  } else {
    lines.push("Project ecosystem: unknown — no known manifest detected; no build/test/lint command assumed.");
  }
  const files = diff.files.slice(0, maxFiles);
  if (diff.files.length > files.length) {
    lines.push(`Changed files: ${diff.files.length} changed, first ${files.length} shown (limit: max-files:${maxFiles})`);
  } else {
    lines.push(`Changed files: ${diff.files.length} changed`);
  }
  for (const file of files) {
    const symbols = file.mode === "semantic"
      ? [
          ...(file.addedDeclarations.length > 0 ? [`added: ${file.addedDeclarations.slice(0, 8).join(", ")}`] : []),
          ...(file.removedDeclarations.length > 0 ? [`removed: ${file.removedDeclarations.slice(0, 8).join(", ")}`] : []),
        ].join("; ")
      : "";
    lines.push(`- ${file.path} (${file.language}, ${file.languageTier}, ${file.mode}${symbols === "" ? "" : `; ${symbols}`})`);
  }
  if (diff.limits.length > 0) lines.push(`Change-diff limits: ${diff.limits.slice(0, 3).join("; ")}`);
  let text = lines.join("\n");
  if (encoder.encode(text).length > maxBytes) {
    text = `${text.slice(0, maxBytes - 24)}\n…[truncated]`;
  }
  return text;
}

/* -------------------------------------------------------------------------- */
/* T4: Project/Change context additions (ADR-0019 P3/P4)                      */
/* -------------------------------------------------------------------------- */

export {
  buildProjectDocIndex,
  buildProjectDocIndexFromWorkspace,
  chunkDocumentation,
  createProjectDocIndexCache,
  detectDocFormat,
  discoverProjectDocFiles,
  isDocPath,
  isProjectDocIndexFresh,
  kindForDocPath,
  renderDocSearchHits,
  renderResolvedRules,
  resolveProjectRules,
  resolveProjectRulesFromDocs,
  ruleRankForPath,
  searchProjectDocIndex,
  tokenizeLexical,
} from "./project-index.ts";
export type {
  DocChunk,
  DocChunkKind,
  DocFileInput,
  DocFormat,
  DocSearchHit,
  IndexedDocFile,
  ProjectDocIndex,
  ProjectDocIndexCache,
  ResolvedRule,
  ResolvedRules,
  RuleAuthority,
} from "./project-index.ts";

export {
  compareStructuralChanges,
  createChangeContextProvider,
  renderChangeContext,
} from "./change-context.ts";
export type {
  ChangeCompareOptions,
  ChangeContextOutcome,
  ChangeContextProvider,
  ChangeContextValue,
  DependentRef,
  DependentRelation,
  StructuralFactsProvider,
  StructuralFileChange,
  SymbolRef,
} from "./change-context.ts";


/**
 * CIE relation adapter for structural change context: resolved importers and
 * test candidates from the existing CIE query workspace, labelled candidates
 * (never coverage). Facts stay with the caller's CIE workspace — this
 * adapter only supplies `dependentsOf`.
 */
export function cieDependentsProvider(
  ws: CieQueryWorkspace,
  options: { readonly limit?: number } = {},
): Pick<_StructuralFactsProvider, "dependentsOf"> {
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50) || 50));
  return {
    dependentsOf(input): readonly _DependentRef[] {
      const base = { targetFile: input.path, limit, ...(input.exportedName === undefined ? {} : { exportedName: input.exportedName }) };
      const importers = queryImporters(ws, base);
      const tests = queryTests(ws, base);
      const out: _DependentRef[] = [];
      for (const page of [importers.direct.items, importers.viaReexport.items]) {
        for (const item of page) {
          out.push({
            file: item.file,
            relation: item.isTest ? "test-candidate" : "importer",
            ...(item.sourceName === null ? {} : { exportedName: item.sourceName }),
            provenance: `cie:${item.provenance}`,
          });
        }
      }
      for (const page of [tests.direct.items, tests.viaReexport.items]) {
        for (const item of page) {
          out.push({
            file: item.file,
            relation: "test-candidate",
            ...(item.sourceName === null ? {} : { exportedName: item.sourceName }),
            provenance: `cie:${item.provenance}`,
          });
        }
      }
      const seen = new Set<string>();
      return out.filter((d) => {
        const key = `${d.file}\u0000${d.relation}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }).sort((a, b) => compareString(a.file, b.file) || compareString(a.relation, b.relation));
    },
  };
}

/**
 * Compose T4 additions (resolved rules, doc search hits, structural change)
 * into one bounded prompt block for the parent wiring to splice only while
 * `features.projectContext` is on. Deterministic section order: rules,
 * docs search, change context. Empty input renders an honest unknown line.
 */
export function renderProjectAndChangeAdditions(
  additions: {
    readonly rules?: _ResolvedRules;
    readonly docHits?: readonly _DocSearchHit[];
    readonly change?: _ChangeContextValue;
  },
  options: { readonly maxBytes?: number } = {},
): string {
  const maxBytes = Math.max(512, Math.min(16384, Math.floor(options.maxBytes ?? 4096) || 4096));
  const sections: string[] = [];
  if (additions.rules !== undefined) sections.push(_renderResolvedRules(additions.rules, { maxBytes: Math.floor(maxBytes / 2) }));
  if (additions.docHits !== undefined && additions.docHits.length > 0) sections.push(_renderDocSearchHits(additions.docHits, { maxBytes: Math.floor(maxBytes / 3) }));
  if (additions.change !== undefined) sections.push(_renderChangeContext(additions.change, { maxBytes: Math.floor(maxBytes / 2) }));
  const header = "Project/Change context additions (ADR-0019; additional context only)";
  if (sections.length === 0) {
    return `${header}\nProject/Change context: unknown \u2014 no rules, documentation hits, or change context were resolved.`;
  }
  let text = `${header}\n${sections.join("\n")}`;
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    text = `${Buffer.from(text, "utf8").subarray(0, maxBytes - 24).toString("utf8")}\n\u2026[truncated]`;
  }
  return text;
}
