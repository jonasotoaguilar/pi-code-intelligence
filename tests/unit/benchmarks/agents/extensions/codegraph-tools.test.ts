import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";

import { CONVENTIONAL_CODEGRAPH_TOOLS } from "../../../../../benchmarks/agents/arms.ts";
import {
  MAX_ARGUMENT_CHARS,
  MAX_OUTPUT_CHARS,
  TRUNCATION_MARKER,
  createCodegraphTools,
} from "../../../../../benchmarks/agents/extensions/codegraph-tools.ts";

/**
 * Arm B's extension is a thin pass-through: one `codegraph` subcommand per tool, run in the
 * session workspace, returning the CLI's own text. A stub `codegraph` earlier on `PATH` stands in
 * for the installed binary, so these cases pin the argument vector, the bounded output, the hard
 * timeout and the unindexed/missing-binary answers without an index or a foreign `.codegraph`.
 */

interface Stub {
  /** Directory that holds the stub binary; prepend it to `PATH`. */
  readonly bin: string;
  /** Absolute path of the file the stub writes its argument vector to. */
  readonly argv: string;
  /** Working directory handed to the tool; it exists on disk. */
  readonly cwd: string;
}

const roots: string[] = [];

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** Creates a `codegraph` shell stub whose body runs after the argument vector is recorded. */
function makeStub(body: string): Stub {
  const root = mkdtempSync(join(tmpdir(), "cg-tools-"));
  roots.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const argv = join(root, "argv.txt");
  const script = ["#!/bin/sh", `printf '%s\\n' "$@" > '${argv}'`, body, ""].join("\n");
  writeFileSync(join(bin, "codegraph"), script);
  chmodSync(join(bin, "codegraph"), 0o755);
  return { bin, argv, cwd: root };
}

function readArgv(stub: Stub): string[] {
  const raw = readFileSync(stub.argv, "utf8").replace(/\n$/, "");
  return raw.length === 0 ? [] : raw.split("\n");
}

async function withPath<T>(stub: Stub, run: () => Promise<T>): Promise<T> {
  const previous = process.env["PATH"];
  process.env["PATH"] = `${stub.bin}:${previous ?? ""}`;
  try {
    return await run();
  } finally {
    restorePath(previous);
  }
}

function restorePath(previous: string | undefined): void {
  if (previous === undefined) {
    delete process.env["PATH"];
  } else {
    process.env["PATH"] = previous;
  }
}

/** A `PATH` that only holds this directory, for the missing-binary case. */
async function withPathOnly<T>(directory: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env["PATH"];
  process.env["PATH"] = directory;
  try {
    return await run();
  } finally {
    restorePath(previous);
  }
}

const tools = createCodegraphTools({ timeoutMs: 300 });
/**
 * The oversized-output case spawns a Node child and asserts truncation, not the 300 ms timeout; under
 * load Node's startup alone can exceed 300 ms, turning that case into a timeout failure.
 */
const longOutputTools = createCodegraphTools({ timeoutMs: 5_000 });

function tool(name: string): (typeof tools)[number] {
  const found = tools.find((candidate) => candidate.name === name);
  assert.ok(found !== undefined, `${name} is registered`);
  return found;
}

interface ToolResult {
  readonly content: readonly { readonly type: string; readonly text?: string }[];
  readonly isError?: boolean;
}

async function call(
  name: string,
  params: Record<string, unknown>,
  cwd: string,
  registry: readonly (typeof tools)[number][] = tools,
): Promise<ToolResult> {
  const found = registry.find((candidate) => candidate.name === name);
  assert.ok(found !== undefined, `${name} is registered`);
  const context = { cwd } as unknown as ExtensionToolContext;
  return (await found.execute("call-1", params, undefined, undefined, context)) as ToolResult;
}

function textOf(result: ToolResult): string {
  return result.content.map((block) => block.text ?? "").join("");
}

test("registers exactly the three conventional CodeGraph tools with bounded parameters", () => {
  assert.deepEqual(
    tools.map((candidate) => candidate.name),
    [...CONVENTIONAL_CODEGRAPH_TOOLS],
  );
  for (const candidate of tools) {
    assert.equal(Value.Check(candidate.parameters, {}), false, `${candidate.name} requires its main argument`);
  }
  const long = "x".repeat(MAX_ARGUMENT_CHARS + 1);
  assert.equal(Value.Check(tool("codegraph_query").parameters, { query: long }), false);
  assert.equal(Value.Check(tool("codegraph_callers").parameters, { symbol: long }), false);
  assert.equal(Value.Check(tool("codegraph_impact").parameters, { symbol: long }), false);
  assert.equal(Value.Check(tool("codegraph_query").parameters, { query: "estimateCost" }), true);
  assert.equal(Value.Check(tool("codegraph_callers").parameters, { symbol: "estimateCost", limit: 1001 }), false);
  assert.equal(Value.Check(tool("codegraph_impact").parameters, { symbol: "estimateCost", depth: 0 }), false);
});

test("each tool runs its own codegraph subcommand in the session workspace and returns the CLI text", async () => {
  const query = makeStub('echo "Search Results for estimateCost"');
  const queryResult = await withPath(query, () => call("codegraph_query", { query: "estimateCost", limit: 5 }, query.cwd));
  assert.deepEqual(readArgv(query), ["query", "estimateCost", "-l", "5", "-p", query.cwd]);
  assert.equal(queryResult.isError, undefined);
  assert.equal(textOf(queryResult), "Search Results for estimateCost");

  const callers = makeStub('echo "Callers of estimateCost"');
  await withPath(callers, () => call("codegraph_callers", { symbol: "estimateCost", limit: 7 }, callers.cwd));
  assert.deepEqual(readArgv(callers), ["callers", "estimateCost", "-l", "7", "-p", callers.cwd]);

  const impact = makeStub('echo "Impact of changing estimateCost"');
  const impactResult = await withPath(impact, () =>
    call("codegraph_impact", { symbol: "estimateCost", depth: 3 }, impact.cwd),
  );
  assert.deepEqual(readArgv(impact), ["impact", "estimateCost", "-d", "3", "-p", impact.cwd]);
  assert.equal(textOf(impactResult), "Impact of changing estimateCost");
});

test("stderr warnings are kept next to the CLI's own answer", async () => {
  const stub = makeStub('echo "result line"; echo "src/plan.ts changed on disk" >&2');
  const result = await withPath(stub, () => call("codegraph_query", { query: "estimateCost" }, stub.cwd));
  const text = textOf(result);
  assert.match(text, /result line/);
  assert.match(text, /src\/plan\.ts changed on disk/);
});

test("an unindexed project answers with an explanation and never initializes it", async () => {
  const stub = makeStub('echo "✗ CodeGraph not initialized in /work" >&2; exit 1');
  const result = await withPath(stub, () => call("codegraph_query", { query: "estimateCost" }, stub.cwd));
  const text = textOf(result);
  assert.match(text, /not initialized/i);
  assert.match(text, /codegraph init/, "the model is told how to index, without this tool doing it");
  assert.equal(result.isError, undefined, "an unindexed project is an answer, not a host error");
  assert.equal(readArgv(stub).includes("init"), false, "the tool never runs init");
});

test("oversized CLI output is cut at the bound with an explicit marker", async () => {
  const stub = makeStub(`node -e 'process.stdout.write("y".repeat(${String(MAX_OUTPUT_CHARS * 3)}))'`);
  const result = await withPath(stub, () =>
    call("codegraph_callers", { symbol: "hub", limit: 1000 }, stub.cwd, longOutputTools),
  );
  const text = textOf(result);
  assert.ok(text.includes(TRUNCATION_MARKER), "the truncation marker is present");
  assert.ok(
    text.length <= MAX_OUTPUT_CHARS + TRUNCATION_MARKER.length + 2,
    `bounded text, got ${String(text.length)} characters`,
  );
  assert.equal(text.startsWith("y".repeat(64)), true, "the answer keeps the CLI's leading output");
  assert.equal(result.isError, undefined);
});

test("a slow CLI is stopped at the hard timeout", async () => {
  const stub = makeStub("exec sleep 30");
  const started = performance.now();
  const result = await withPath(stub, () => call("codegraph_impact", { symbol: "estimateCost" }, stub.cwd));
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 5_000, `the call is bounded, took ${String(Math.round(elapsed))} ms`);
  assert.match(textOf(result), /did not finish|timed out/i);
  assert.equal(result.isError, true);
});

test("a missing codegraph binary is reported as a text result", async () => {
  const root = mkdtempSync(join(tmpdir(), "cg-tools-empty-"));
  roots.push(root);
  const empty = { bin: root, argv: join(root, "argv.txt"), cwd: root };
  const result = await withPathOnly(empty.bin, () => call("codegraph_query", { query: "estimateCost" }, root));
  assert.match(textOf(result), /not installed|not on PATH/i);
  assert.equal(result.isError, true);
});
