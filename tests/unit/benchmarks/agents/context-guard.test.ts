import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";

import {
  CONTEXT_GUARD_TOOL_NAME,
  contextGuardExtension,
  parseSearchCoverage,
  type CoverageSource,
} from "../../../../benchmarks/agents/extensions/context-guard.ts";

/**
 * Arm G's session-level context guard: a same-name `read` wrapper plus a `tool_result` observer
 * for search/edit/write/bash. Full reads stay the host's exact result; an unchanged, fully covered
 * repeat read returns a compact stub; partial, uncovered, truncated or mutated ranges stay fresh.
 */

const ROOT = mkdtempSync(join(tmpdir(), "context-guard-test-"));

before(() => {
  mkdirSync(join(ROOT, "src"), { recursive: true });
});

after(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

interface ContentBlock {
  readonly type: string;
  readonly text?: string;
  [key: string]: unknown;
}

interface ToolResultEvent {
  readonly type: "tool_result";
  readonly toolName: string;
  readonly toolCallId: string;
  readonly input: Record<string, unknown>;
  readonly content: readonly ContentBlock[];
  readonly details?: unknown;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

type ToolResultLike = {
  readonly content: readonly ContentBlock[];
  readonly details?: unknown;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
};

interface RegisteredTool {
  readonly name: string;
  readonly label?: string;
  readonly description?: string;
  readonly parameters?: unknown;
  readonly promptSnippet?: string;
  readonly promptGuidelines?: readonly string[];
  readonly outputSchema?: unknown;
  readonly execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<ToolResultLike>;
}

type Handler = (event: unknown, ctx?: unknown) => unknown;

function host(): {
  readonly pi: {
    on(name: string, handler: Handler): () => void;
    registerTool(tool: unknown): void;
    sendMessage(...args: unknown[]): void;
  };
  readonly handlers: Map<string, Handler[]>;
  readonly tools: RegisteredTool[];
  readonly sent: unknown[];
  readonly readTool: () => RegisteredTool;
  readonly read: (
    params: Record<string, unknown>,
    options?: { cwd?: string; toolCallId?: string; signal?: AbortSignal },
  ) => Promise<ToolResultLike>;
  readonly emit: (
    toolName: string,
    input: Record<string, unknown>,
    text: string,
    options?: { cwd?: string; isError?: boolean; details?: unknown; structuredContent?: unknown },
  ) => Promise<void>;
} {
  const handlers = new Map<string, Handler[]>();
  const tools: RegisteredTool[] = [];
  const sent: unknown[] = [];
  const pi = {
    on(name: string, handler: Handler): () => void {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
      return () => undefined;
    },
    registerTool(tool: unknown): void {
      tools.push(tool as RegisteredTool);
    },
    sendMessage(...args: unknown[]): void {
      sent.push(args);
    },
  };
  contextGuardExtension(pi as never);
  const readTool = (): RegisteredTool => {
    const tool = tools.find((candidate) => candidate.name === CONTEXT_GUARD_TOOL_NAME);
    assert.ok(tool !== undefined, "the read wrapper is registered under the host name read");
    return tool;
  };
  return {
    pi,
    handlers,
    tools,
    sent,
    readTool,
    async read(params, options = {}) {
      const tool = readTool();
      return await tool.execute(
        options.toolCallId ?? "call-read",
        params,
        options.signal,
        undefined,
        { cwd: options.cwd ?? ROOT },
      );
    },
    async emit(toolName, input, text, options = {}) {
      const event: ToolResultEvent = {
        type: "tool_result",
        toolName,
        toolCallId: `call-${toolName}`,
        input,
        content: [{ type: "text", text }],
        ...(options.details === undefined ? {} : { details: options.details }),
        ...(options.structuredContent === undefined ? {} : { structuredContent: options.structuredContent }),
        isError: options.isError ?? false,
      };
      for (const handler of handlers.get("tool_result") ?? []) {
        const patch = await handler(event, { cwd: options.cwd ?? ROOT });
        assert.equal(patch, undefined, "the observer returns undefined and changes no result");
      }
    },
  };
}

function lines(count: number, prefix = "line"): string {
  return Array.from({ length: count }, (_, index) => `${prefix}-${String(index + 1).padStart(2, "0")}`).join("\n") + "\n";
}

function write(relativePath: string, content: string): string {
  const absolute = join(ROOT, relativePath);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, content, "utf8");
  return absolute;
}

function textOf(result: ToolResultLike): string {
  return result.content.map((block) => block.text ?? "").join("");
}

function assertStub(result: ToolResultLike, path: string, range: string, source: CoverageSource): string {
  const text = textOf(result);
  assert.equal(result.isError, undefined);
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0]?.type, "text");
  assert.match(
    text,
    new RegExp(
      `^read: ${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:${range} is already in this session's context ` +
        `\\(unchanged since ${source}; version [0-9a-f]{8}\\); request a different range to see bytes again\\.$`,
    ),
  );
  assert.equal(result.structuredContent, text, "the stub stays a host-compatible string output");
  assert.equal(text.includes("line-01"), false, "no source bytes are leaked into the stub");
  return text;
}

test("registers only the same-name read tool and a tool_result observer, with no prompt change", () => {
  const fake = host();
  assert.deepEqual([...fake.handlers.keys()], ["tool_result"]);
  assert.equal(fake.handlers.has("before_agent_start"), false);
  assert.equal(fake.sent.length, 0);
  assert.deepEqual(fake.tools.map((tool) => tool.name), [CONTEXT_GUARD_TOOL_NAME]);

  const native = createReadToolDefinition(ROOT);
  const tool = fake.readTool();
  assert.equal(tool.description, native.description, "the host description and schema stay the host's");
  assert.deepEqual(tool.parameters, native.parameters);
  assert.equal(tool.promptSnippet, native.promptSnippet);
  assert.deepEqual(tool.promptGuidelines, native.promptGuidelines);
  assert.deepEqual(tool.outputSchema, native.outputSchema);
});

test("first read returns the host's exact result; an unchanged exact repeat returns a compact stub", async () => {
  const path = "src/first.ts";
  const absolute = write(path, lines(20));
  const fake = host();

  const first = await fake.read({ path });
  const native = await createReadToolDefinition(ROOT).execute(
    "call-read",
    { path },
    undefined,
    undefined,
    { cwd: ROOT } as never,
  );
  assert.deepEqual(first, native, "the first full read keeps the host content, details and structuredContent");
  assert.equal(textOf(first).includes("line-01"), true);
  assert.equal(textOf(first).includes("line-20"), true);
  assert.equal(first.structuredContent, readFileSync(absolute, "utf8"));

  const repeat = await fake.read({ path });
  assertStub(repeat, path, "1-20", "read");

  const repeatAgain = await fake.read({ path });
  assert.deepEqual(repeatAgain, repeat, "repeating the same covered read is idempotent");
});

test("partially covered and uncovered ranges always return fresh host content", async () => {
  const path = "src/partial.ts";
  write(path, lines(20));
  const fake = host();

  const first = await fake.read({ path, offset: 3, limit: 4 });
  assert.equal(textOf(first).includes("line-03"), true);
  assert.equal(textOf(first).includes("line-06"), true);

  const exactRepeat = await fake.read({ path, offset: 3, limit: 4 });
  assertStub(exactRepeat, path, "3-6", "read");

  const partial = await fake.read({ path, offset: 1, limit: 6 });
  assert.equal(textOf(partial).includes("line-01"), true, "a partially covered range is fresh, never a stub");
  assert.equal(textOf(partial).includes("line-06"), true);
  assert.equal(textOf(partial).includes("already in this session's context"), false);

  const uncovered = await fake.read({ path, offset: 15, limit: 3 });
  assert.equal(textOf(uncovered).includes("line-15"), true, "an uncovered range is fresh");
  assert.equal(textOf(uncovered).includes("already in this session's context"), false);
});

test("edit, write and bash mutations invalidate the session version so the next read is fresh", async () => {
  const editPath = "src/edit.ts";
  const editAbs = write(editPath, lines(12));
  const writePath = "src/write.ts";
  const writeAbs = write(writePath, lines(12));
  const bashPath = "src/bash.ts";
  const bashAbs = write(bashPath, lines(12));
  const fake = host();

  for (const path of [editPath, writePath, bashPath]) {
    await fake.read({ path });
    assertStub(await fake.read({ path }), path, "1-12", "read");
  }

  writeFileSync(editAbs, lines(12, "edited"), "utf8");
  await fake.emit("edit", { path: editPath }, "edited");
  const afterEdit = await fake.read({ path: editPath });
  assert.equal(textOf(afterEdit).includes("edited-01"), true);
  assert.equal(textOf(afterEdit).includes("already in this session's context"), false);

  writeFileSync(writeAbs, lines(12, "written"), "utf8");
  await fake.emit("write", { path: writePath, content: "..." }, "wrote");
  const afterWrite = await fake.read({ path: writePath });
  assert.equal(textOf(afterWrite).includes("written-01"), true);
  assert.equal(textOf(afterWrite).includes("already in this session's context"), false);

  writeFileSync(bashAbs, lines(12, "bashed"), "utf8");
  await fake.emit("bash", { command: `sed -i 's/line-01/bashed-01/' ${bashPath}` }, "");
  const afterBash = await fake.read({ path: bashPath });
  assert.equal(textOf(afterBash).includes("bashed-01"), true);
  assert.equal(textOf(afterBash).includes("already in this session's context"), false);
});

test("search coverage enables a stub only when it fully covers the requested lines", async () => {
  const path = "src/search.ts";
  write(path, lines(20));
  const fake = host();

  assert.deepEqual(parseSearchCoverage("Primary implementation: src/search.ts:5-10 — handler"), [
    { path: "src/search.ts", startLine: 5, endLine: 10 },
  ]);
  assert.deepEqual(parseSearchCoverage("src/search.ts:12: const x = 12;"), [
    { path: "src/search.ts", startLine: 12, endLine: 12 },
  ]);
  assert.deepEqual(parseSearchCoverage("Coverage: partial\nnot a location line"), []);

  const rendered = [
    "Primary implementation: src/search.ts:5-10 — handler",
    "  snippet without its own location",
    "Coverage: complete-within-scope",
  ].join("\n");
  await fake.emit("search", { mode: "symbol", query: "handler" }, rendered);

  const coveredBySearch = await fake.read({ path, offset: 5, limit: 6 });
  assertStub(coveredBySearch, path, "5-10", "search");

  const wider = await fake.read({ path, offset: 5, limit: 7 });
  assert.equal(textOf(wider).includes("line-05"), true, "a range wider than the search snippet is fresh");
  assert.equal(textOf(wider).includes("line-11"), true);
  assert.equal(textOf(wider).includes("already in this session's context"), false);

  await fake.emit("search", { mode: "text", pattern: "line-15" }, "src/search.ts:15: line-15");
  const coveredByText = await fake.read({ path, offset: 15, limit: 1 });
  assertStub(coveredByText, path, "15-15", "search");

  const partialText = await fake.read({ path, offset: 14, limit: 2 });
  assert.equal(textOf(partialText).includes("line-14"), true, "partial text coverage is fresh");
  assert.equal(textOf(partialText).includes("already in this session's context"), false);
});

test("truncated reads never record coverage and never produce a stub", async () => {
  const path = "src/truncated.ts";
  write(path, lines(2_100));
  const fake = host();

  const first = await fake.read({ path });
  assert.equal(textOf(first).includes("line-01"), true);
  assert.match(textOf(first), /Showing lines 1-2000 of 2101/);
  const details = first.details as { truncation?: { truncated?: boolean } } | undefined;
  assert.equal(details?.truncation?.truncated, true, "the host's truncation details stay intact");

  const second = await fake.read({ path });
  assert.equal(textOf(second).includes("line-01"), true, "the truncated read is returned fresh again");
  assert.equal(textOf(second).includes("already in this session's context"), false);
  assert.equal(second.structuredContent, first.structuredContent);
  assert.deepEqual(second.details, first.details);
});

test("bash cat/sed output records coverage while still returning no tool-result patch", async () => {
  const path = "src/bash-read.ts";
  write(path, lines(10));
  const fake = host();

  await fake.emit("bash", { command: `cat ${path}` }, lines(10));
  const fromCat = await fake.read({ path });
  assertStub(fromCat, path, "1-10", "bash");

  const path2 = "src/sed-read.ts";
  write(path2, lines(10));
  await fake.emit("bash", { command: `sed -n '2,4p' ${path2}` }, "line-02\nline-03\nline-04\n");
  const fromSed = await fake.read({ path: path2, offset: 2, limit: 3 });
  assertStub(fromSed, path2, "2-4", "bash");
});
