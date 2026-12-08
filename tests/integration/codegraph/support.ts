/**
 * Disposable fixture repositories and a thin `codegraph` CLI runner for the
 * transport contract tests.
 *
 * Two rules make the suite safe on a developer machine:
 * - every path handed to the CLI must live under the OS temp directory
 *   (`assertTempPath`), so a real checkout's pre-existing `.codegraph` is never
 *   read, indexed or mutated;
 * - each fixture removes its own temp directory in `cleanup`, and the CLI is
 *   only ever run as a short-lived child with an explicit project path.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

/** Skipped-test diagnostic, shared by every file so the reason is identical. */
export const SKIP_REASON =
  "codegraph CLI not found on PATH: install it (npm i -g @colbymchenry/codegraph) to run the CodeGraph transport contract tests";

export interface CliResult {
  /** Process exit code, or -1 when the process could not be spawned at all. */
  code: number;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  /** Spawn failure code (`ENOENT` when the backend binary is absent). */
  spawnErrorCode?: string;
}

export interface CliOptions {
  cwd: string;
  /** Extra environment on top of the current one. */
  env?: Record<string, string>;
}

export function assertTempPath(path: string): void {
  const root = resolve(tmpdir());
  const candidate = resolve(path);
  assert.ok(
    candidate === root || candidate.startsWith(`${root}/`),
    `refusing to run codegraph outside the OS temp directory: ${candidate}`,
  );
}

/** Runs the CLI and resolves with its streams and exit code; never throws on a non-zero exit. */
export async function runCodegraph(args: readonly string[], options: CliOptions): Promise<CliResult> {
  const projectArg = args.find((arg) => arg.startsWith("/"));
  if (projectArg !== undefined) {
    assertTempPath(projectArg);
  }
  assertTempPath(options.cwd);
  return new Promise<CliResult>((resolvePromise) => {
    const started = performance.now();
    const child = execFile(
      "codegraph",
      [...args],
      {
        cwd: options.cwd,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, ...options.env },
      },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : -1;
        const spawnErrorCode = error !== null && typeof error.code === "string" ? error.code : undefined;
        resolvePromise({
          code,
          signal: child.signalCode ?? null,
          stdout,
          stderr,
          durationMs: performance.now() - started,
          ...(spawnErrorCode === undefined ? {} : { spawnErrorCode }),
        });
      },
    );
  });
}

/** `true` when the CLI answers `--version`; tests skip with {@link SKIP_REASON} otherwise. */
export async function codegraphAvailable(): Promise<boolean> {
  const result = await runCodegraph(["--version"], { cwd: tmpdir() });
  return result.code === 0 && result.stdout.trim().length > 0;
}

export function parseJson<T>(result: CliResult, label: string): T {
  try {
    return JSON.parse(result.stdout) as T;
  } catch (error) {
    throw new Error(
      `${label}: stdout is not JSON (exit ${result.code}): ${JSON.stringify(result.stdout.slice(0, 200))} stderr=${JSON.stringify(result.stderr.slice(0, 200))}: ${String(error)}`,
    );
  }
}

export function requireFirst<T>(items: readonly T[], message: string): T {
  const first = items[0];
  assert.ok(first !== undefined, message);
  return first;
}

export function lineOf(root: string, relativePath: string, needle: string): number {
  const lines = readFileSync(join(root, relativePath), "utf8").split("\n");
  const index = lines.findIndex((line) => line.includes(needle));
  assert.ok(index >= 0, `fixture lost the line containing ${needle} in ${relativePath}`);
  return index + 1;
}

export function countLines(root: string, relativePath: string): number {
  const text = readFileSync(join(root, relativePath), "utf8");
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

export interface Fixture {
  root: string;
  cleanup(): void;
}

const FORMAT_TS = `export class Format {
  static Price(cents: number): string {
    return (cents / 100).toFixed(2);
  }
}

export function report(cents: number): string {
  const rendered = Format.Price(cents);
  return \`Total: \${rendered}\`;
}
`;

const HANDLERS_TS = `import { report as renderReport } from "./format";

export const ROUTING_CONFIG = {
  "user.created": "onUserCreated",
  "user.deleted": "onUserDeleted",
} as const;

export function onUserCreated(id: string): string {
  return renderReport(1000) + id;
}

export function onUserDeleted(id: string): string {
  return "deleted:" + id;
}

export function dispatch(event: string, id: string): string {
  const handler = (ROUTING_CONFIG as Record<string, string>)[event];
  if (!handler) {
    return "no-handler";
  }
  switch (handler) {
    case "onUserCreated":
      return onUserCreated(id);
    case "onUserDeleted":
      return onUserDeleted(id);
    default:
      return "no-handler";
  }
}
`;

const TEST_TS = `import { test } from "node:test";
import assert from "node:assert/strict";
import { report } from "../src/format";
import { dispatch } from "../src/handlers";

test("report renders price", () => {
  assert.equal(report(1000), "Total: 10.00");
});

test("dispatch routes to handler", () => {
  assert.equal(dispatch("user.deleted", "7"), "deleted:7");
});
`;

/**
 * Creates a temp checkout with a real call chain, an aliased import, a
 * string-dispatched handler, a test file and a config object literal that is
 * not a declared symbol.
 */
export function createFixture(prefix: string): Fixture {
  const root = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "tests"), { recursive: true });
  writeFileSync(join(root, "package.json"), `{ "name": "${prefix.replace(/[^a-z0-9-]/gi, "")}", "private": true, "type": "module" }\n`);
  writeFileSync(join(root, "src/format.ts"), FORMAT_TS);
  writeFileSync(join(root, "src/handlers.ts"), HANDLERS_TS);
  writeFileSync(join(root, "tests/format.test.ts"), TEST_TS);
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

export function writeFixtureFile(root: string, relativePath: string, content: string): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

export function appendFixtureFile(root: string, relativePath: string, content: string): void {
  writeFileSync(join(root, relativePath), readFileSync(join(root, relativePath), "utf8") + content);
}

/** Moves a fixture file out of the project root, the temp-safe stand-in for a deletion. */
export function moveOutOfProject(root: string, relativePath: string, outsideDir: string): void {
  mkdirSync(outsideDir, { recursive: true });
  renameSync(join(root, relativePath), join(outsideDir, relativePath.replace(/\//g, "-")));
}

/** Generated many-file project used to make an index rebuild long enough to interrupt. */
export function createLargeFixture(prefix: string, fileCount: number): Fixture {
  const root = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "package.json"), `{ "name": "large", "private": true }\n`);
  for (let index = 1; index <= fileCount; index += 1) {
    const partner = (index % 40) + 1;
    writeFileSync(
      join(root, `src/mod${index}.ts`),
      `import { helper${partner} } from "./mod${partner}";\nexport function fn${index}(x: number): number {\n  return helper${partner}(x) + ${index};\n}\n`,
    );
  }
  for (let index = 1; index <= Math.min(40, fileCount); index += 1) {
    writeFileSync(
      join(root, `src/mod${index}.ts`),
      `import { fn${index + 40} } from "./mod${index + 40}";\nexport function helper${index}(x: number): number { return x * ${index}; }\nexport function entry${index}(x: number): number { return fn${index + 40}(x) + helper${index}(x); }\n`,
    );
  }
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** Process command lines that mention the marker, excluding this test runner. */
export async function processesMatching(marker: string): Promise<string[]> {
  const result = await new Promise<string>((resolvePromise) => {
    execFile("ps", ["-eo", "pid,command"], { encoding: "utf8" }, (_error, stdout) => resolvePromise(stdout));
  });
  return result
    .split("\n")
    .filter((line) => line.includes(marker) && !line.includes("node --test"));
}

/* -------------------------------------------------------------------------- */
/* Payload shapes this contract depends on (observed on codegraph 1.6.5).     */
/* -------------------------------------------------------------------------- */

export interface CodegraphNode {
  id: string;
  kind: string;
  name: string;
  qualifiedName: string;
  filePath: string;
  language: string;
  startLine: number;
  endLine: number;
  startColumn: number;
  endColumn: number;
  signature: string | null;
  isExported: boolean;
}

export interface QueryHit {
  node: CodegraphNode;
  score: number;
}

export interface RelationTarget {
  name: string;
  kind: string;
  filePath: string;
  startLine: number;
  id: string;
  qualifiedName: string;
  language: string;
}

export interface RelationEdge {
  source: string;
  target: string;
  kind: string;
  metadata?: { confidence?: number; resolvedBy?: string; refName?: string };
  line: number;
  column: number;
}

export interface RelationEntry {
  id: string;
  name: string;
  kind: string;
  filePath: string;
  startLine: number;
  relationships: string[];
  lines: number[];
  recursive: boolean;
}

export interface RelationPayload {
  symbol: string;
  targets: RelationTarget[];
  ambiguous: boolean;
  aggregation: string;
  filteredOut: boolean;
  definitions: Array<{
    definition: RelationTarget;
    roots: string[];
    callers?: RelationEntry[];
    callees?: RelationEntry[];
    edges: RelationEdge[];
    total: number;
    limit: number;
    truncated: boolean;
  }>;
  callers?: RelationEntry[];
  callees?: RelationEntry[];
  total: number;
  limit: number;
  truncated: boolean;
}

export interface AffectedRef {
  id: string;
  name: string;
  kind: string;
  filePath: string;
  startLine: number;
}

export interface ImpactPayload {
  symbol: string;
  depth: number;
  targets: RelationTarget[];
  ambiguous: boolean;
  definitions: Array<{
    definition: RelationTarget;
    roots: string[];
    nodeCount: number;
    edgeCount: number;
    affected: AffectedRef[];
    edges: RelationEdge[];
  }>;
  nodeCount: number;
  edgeCount: number;
  affected: AffectedRef[];
  truncated?: boolean;
}

export interface StatusPayload {
  initialized: boolean;
  version?: string;
  projectPath: string;
  indexPath?: string;
  lastIndexed?: string | null;
  fileCount?: number;
  nodeCount?: number;
  edgeCount?: number;
  languages?: string[];
  pendingChanges: { added: number; modified: number; removed: number };
  rebuildInProgress: boolean;
  index: {
    builtWithVersion?: string;
    state: string;
    reindexRecommended: boolean;
    filesWithParseErrors: number;
    filesNeedingReindex: number;
  };
}

export interface ContextPayload {
  query: string;
  summary: string;
  entryPoints: Array<{
    id: string;
    kind: string;
    name: string;
    qualifiedName: string;
    filePath: string;
    language: string;
    startLine: number;
    endLine: number;
  }>;
}
