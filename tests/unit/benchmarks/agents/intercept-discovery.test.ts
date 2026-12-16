import assert from "node:assert/strict";
import { test } from "node:test";

import type { WorkspaceIdentity } from "../../../../contracts/workspace.ts";
import type { ExploreGroup, ExploreItem, ExploreResult } from "../../../../contracts/tools.ts";
import type { ExploreRequest, ExploreRetrievalDeps } from "../../../../lib/intelligence/retrieval/retrieve.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";
import {
  INTERCEPT_TIMEOUT_MS,
  MAX_INTERCEPT_BLOCK_BYTES,
  MAX_INTERCEPT_SYMBOLS,
  interceptDiscoveryExtension,
  simpleDiscoveryCommand,
  type InterceptDiscoveryDeps,
} from "../../../../benchmarks/agents/extensions/intercept-discovery.ts";

/**
 * Arm I's transparent discovery interception: one `tool_result` handler on the bare native surface.
 * Non-discovery calls are untouched; simple discovery calls keep every original byte and get one
 * bounded delimited structural-context block appended; failed, unavailable, timed-out or
 * identifier-less lookups leave the host result unchanged and never turn into an error.
 */

const WORKSPACE: WorkspaceIdentity = { id: "intercept-test", root: "/tmp/intercept-repo" };

interface ContentBlock {
  readonly type: string;
  readonly text?: string;
  [key: string]: unknown;
}

interface ToolResultLike {
  readonly type: "tool_result";
  readonly toolName: string;
  readonly toolCallId: string;
  readonly input: Record<string, unknown>;
  readonly content: readonly ContentBlock[];
  readonly details?: unknown;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
  readonly usage?: unknown;
}

type Handler = (event: ToolResultLike, ctx: unknown) => unknown;

function item(overrides: Partial<ExploreItem> & Pick<ExploreItem, "group" | "relativePath">): ExploreItem {
  return {
    startLine: 1,
    endLine: 2,
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json" },
    confidence: "verified",
    freshness: "current",
    ...overrides,
  };
}

function group(name: ExploreGroup["group"], label: string, items: readonly ExploreItem[]): ExploreGroup {
  return { group: name, label, items: [...items] };
}

function exploreResult(query: string, groups: readonly ExploreGroup[]): ExploreResult {
  return {
    outcome: groups.length > 0 ? "found" : "empty",
    query,
    intent: { shape: "identifier", mode: "structural" },
    groups: [...groups],
    coverage: {
      completeness: groups.length > 0 ? "complete-within-scope" : "partial",
      unresolved: [],
      limits: [],
      providers: [
        { name: "codegraph", role: "structural", status: groups.length > 0 ? "answered" : "unavailable" },
        { name: "ripgrep", role: "textual", status: "skipped" },
      ],
      estimatedTokens: 8,
      truncated: false,
      deadlineMs: 30_000,
    },
    ...(groups.length === 0 ? { message: "no matching evidence was found" } : {}),
  };
}

function foundFor(query: string): ExploreResult {
  const symbol = query.replace(/^who calls\s+/i, "");
  if (/^who calls\s+/i.test(query)) {
    return exploreResult(query, [
      group("caller", "Caller", [
        item({
          group: "caller",
          kind: "relation",
          relativePath: "src/caller.ts",
          startLine: 9,
          endLine: 9,
          symbol: "caller",
          relatedSymbol: symbol,
        }),
      ]),
    ]);
  }
  return exploreResult(query, [
    group("primary", "Primary implementation", [
      item({ group: "primary", relativePath: "src/session.ts", startLine: 4, endLine: 8, symbol }),
    ]),
    group("test", "Test candidate", [
      item({ group: "test", kind: "source", relativePath: "tests/session.test.ts", startLine: 3, endLine: 5, symbol }),
    ]),
  ]);
}

function hugeResult(query: string): ExploreResult {
  const symbol = query.replace(/^who calls\s+/i, "");
  const items = Array.from({ length: 12 }, (_, index) =>
    item({
      group: "primary",
      relativePath: `src/very-long-directory-name-${String(index)}/${"nested-segment-".repeat(8)}session.ts`,
      startLine: index + 1,
      endLine: index + 2,
      symbol,
    }),
  );
  return exploreResult(query, [group("primary", "Primary implementation", items)]);
}

function resolved(): WorkspaceResolution {
  return { status: "resolved", workspace: WORKSPACE };
}

function event(
  toolName: string,
  input: Record<string, unknown>,
  text: string,
  options: {
    readonly details?: unknown;
    readonly content?: readonly ContentBlock[];
    readonly isError?: boolean;
    readonly structuredContent?: unknown;
  } = {},
): ToolResultLike {
  return {
    type: "tool_result",
    toolName,
    toolCallId: `call-${toolName}`,
    input,
    content: options.content ?? [{ type: "text", text }],
    ...(options.details === undefined ? {} : { details: options.details }),
    ...(options.structuredContent === undefined ? {} : { structuredContent: options.structuredContent }),
    isError: options.isError ?? false,
  };
}

function host(deps: InterceptDiscoveryDeps): {
  readonly handlers: Map<string, Handler[]>;
  readonly registeredTools: unknown[];
  readonly sentMessages: unknown[];
  readonly emit: (
    payload: ToolResultLike,
    ctx?: unknown,
  ) => Promise<{ readonly modified: boolean; readonly applied: ToolResultLike; readonly lastPatch: unknown }>;
} {
  const handlers = new Map<string, Handler[]>();
  const registeredTools: unknown[] = [];
  const sentMessages: unknown[] = [];
  const pi = {
    on(name: string, handler: Handler): () => void {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
      return () => undefined;
    },
    registerTool(tool: unknown): void {
      registeredTools.push(tool);
    },
    sendMessage(...args: unknown[]): void {
      sentMessages.push(args);
    },
  };
  interceptDiscoveryExtension(pi as never, deps);

  return {
    handlers,
    registeredTools,
    sentMessages,
    async emit(payload, ctx = { cwd: WORKSPACE.root }) {
      const current: ToolResultLike = {
        ...payload,
        content: [...payload.content],
      };
      let modified = false;
      let lastPatch: unknown;
      for (const handler of handlers.get("tool_result") ?? []) {
        const patch = (await handler(current, ctx)) as
          | {
              content?: readonly ContentBlock[];
              details?: unknown;
              structuredContent?: unknown;
              isError?: boolean;
              usage?: unknown;
            }
          | undefined;
        lastPatch = patch;
        if (patch === undefined || patch === null) {
          continue;
        }
        const mutable = current as unknown as Record<string, unknown>;
        if (patch.content !== undefined) {
          mutable.content = patch.content;
          if (patch.structuredContent === undefined) {
            delete mutable.structuredContent;
          }
          modified = true;
        }
        if (patch.details !== undefined) {
          mutable.details = patch.details;
          modified = true;
        }
        if (patch.structuredContent !== undefined) {
          mutable.structuredContent = patch.structuredContent;
          modified = true;
        }
        if (patch.isError !== undefined) {
          mutable.isError = patch.isError;
          modified = true;
        }
        if (patch.usage !== undefined) {
          mutable.usage = patch.usage;
          modified = true;
        }
      }
      return { modified, applied: current, lastPatch };
    },
  };
}

function joinedText(applied: ToolResultLike): string {
  return applied.content.map((block) => block.text ?? "").join("");
}

function appendedText(applied: ToolResultLike, originalBlocks: number): string {
  return applied.content
    .slice(originalBlocks)
    .map((block) => block.text ?? "")
    .join("");
}

test("registers no tool, no prompt and no message, and only handles tool_result", () => {
  const fake = host({ resolveWorkspace: async () => resolved(), retrieve: async () => foundFor("x") });
  assert.deepEqual([...fake.handlers.keys()], ["tool_result"]);
  assert.equal(fake.registeredTools.length, 0);
  assert.equal(fake.sentMessages.length, 0);
  assert.equal(fake.handlers.has("before_agent_start"), false);
});

test("non-discovery tools and build/test/git bash calls are untouched", async () => {
  let retrievals = 0;
  const fake = host({
    resolveWorkspace: async () => resolved(),
    retrieve: async () => {
      retrievals += 1;
      return foundFor("refreshSession");
    },
  });

  const cases: ToolResultLike[] = [
    event("read", { path: "src/session.ts" }, "export function refreshSession() {}", { details: { lines: 1 } }),
    event("write", { path: "src/session.ts", content: "x" }, "ok"),
    event("edit", { path: "src/session.ts" }, "ok"),
    event("bash", { command: "npm test" }, "tests failed refreshSession"),
    event("bash", { command: "git status" }, "nothing to commit refreshSession"),
    event("bash", { command: "git diff" }, "diff refreshSession"),
    event("bash", { command: "git status --short && npm test" }, "compound non-discovery"),
    event("bash", { command: "node scripts/build.ts" }, "built refreshSession"),
    event("bash", { command: "echo grep refreshSession" }, "echo grep"),
    event("bash", { command: "cat build.log" }, "export function refreshSession() {}"),
  ];

  for (const payload of cases) {
    const before = JSON.stringify(payload);
    const outcome = await fake.emit(payload);
    assert.equal(outcome.modified, false, `${payload.toolName} ${JSON.stringify(payload.input)}`);
    assert.equal(outcome.lastPatch, undefined);
    assert.equal(JSON.stringify(payload), before, "the handler does not mutate the host event");
    assert.deepEqual(outcome.applied, payload);
  }
  assert.equal(retrievals, 0);
});

test("compound shell commands are split and discovery segments are augmented and bounded", async () => {
  const queries: string[] = [];
  const fake = host({
    resolveWorkspace: async () => resolved(),
    retrieve: async (request) => {
      queries.push(request.query);
      return foundFor(request.query);
    },
  });

  const cases: ReadonlyArray<readonly [ToolResultLike, RegExp]> = [
    [event("bash", { command: 'cd /x && rg -n "searchSymbol" src' }, "src/a.ts:4:match"), /searchSymbol/],
    [event("bash", { command: "rg foo src | head -20" }, "src/a.ts:1:foo()"), /foo/],
    [event("bash", { command: "git status --short && ls" }, "M src/session.ts\nrefreshSession.ts"), /refreshSession/],
    [
      event("bash", { command: "grep -rn refreshSession src && npm test" }, "src/session.ts:4:refreshSession()"),
      /refreshSession/,
    ],
    [
      event("bash", { command: "FOO=bar rg -n refreshSession src" }, "src/session.ts:4:refreshSession()"),
      /refreshSession/,
    ],
    [
      event("bash", { command: "cd src; grep -rn refreshSession ." }, "src/session.ts:4:refreshSession()"),
      /refreshSession/,
    ],
    [
      event("bash", { command: "find src -name 'refreshSession.ts' | head -5" }, "src/refreshSession.ts"),
      /refreshSession/,
    ],
  ];

  for (const [payload, expected] of cases) {
    const outcome = await fake.emit(payload);
    assert.equal(outcome.modified, true, `${payload.toolName} ${JSON.stringify(payload.input)}`);
    const block = appendedText(outcome.applied, payload.content.length);
    assert.match(block, /\[structural context for /);
    assert.match(block, expected, `${payload.toolName} ${JSON.stringify(payload.input)}`);
    assert.match(block, /\[end structural context\]$/);
    assert.ok(
      Buffer.byteLength(block, "utf8") <= MAX_INTERCEPT_BLOCK_BYTES,
      `appended bytes bounded for ${JSON.stringify(payload.input)}`,
    );
  }
  assert.ok(queries.some((query) => query === "searchSymbol"), "the cd && rg segment contributes its pattern");
});

test("quoted regex patterns in discovery commands are not treated as identifiers", async () => {
  let retrievals = 0;
  const fake = host({
    resolveWorkspace: async () => resolved(),
    retrieve: async () => {
      retrievals += 1;
      return foundFor("refreshSession");
    },
  });
  const cases: ToolResultLike[] = [
    event("bash", { command: 'rg -n "foo|bar" src' }, "src/a.ts:1:x"),
    event("bash", { command: "rg -n 'foo.*bar' src" }, "src/a.ts:2:x"),
    event("bash", { command: "sed -n 's/foo/bar/g' src/a.ts" }, "src/a.ts:3:x"),
  ];
  for (const payload of cases) {
    const outcome = await fake.emit(payload);
    assert.equal(outcome.modified, false, `${JSON.stringify(payload.input)}`);
  }
  assert.equal(retrievals, 0);
});

test("heredoc and complex or unbalanced shell quoting fall back without detection", async () => {
  let retrievals = 0;
  const fake = host({
    resolveWorkspace: async () => resolved(),
    retrieve: async () => {
      retrievals += 1;
      return foundFor("refreshSession");
    },
  });
  const cases: ToolResultLike[] = [
    event("bash", { command: "cat <<'EOF'\nrefreshSession\nEOF" }, "export function refreshSession() {}"),
    event("bash", { command: "cat <<EOF\nrg refreshSession src\nEOF" }, "refreshSession"),
    event("bash", { command: 'rg "unterminated refreshSession src' }, "refreshSession"),
    event("bash", { command: "rg refreshSession src | `echo head`" }, "refreshSession"),
    event("bash", { command: 'rg refreshSession "$(printf src"' }, "refreshSession"),
  ];
  for (const payload of cases) {
    const outcome = await fake.emit(payload);
    assert.equal(outcome.modified, false, `${JSON.stringify(payload.input)}`);
  }
  assert.equal(retrievals, 0);
});

test("pure detection extracts the discovery segment from real-census compound commands", () => {
  assert.deepEqual(simpleDiscoveryCommand('cd /x && rg -n "searchSymbol" src'), {
    name: "rg",
    args: ["-n", "searchSymbol", "src"],
  });
  assert.deepEqual(simpleDiscoveryCommand("git status --short && ls"), { name: "ls", args: [] });
  assert.deepEqual(simpleDiscoveryCommand("NODE_ENV=test command grep -n refreshSession src | head -20"), {
    name: "grep",
    args: ["-n", "refreshSession", "src"],
  });
  assert.deepEqual(simpleDiscoveryCommand("cd /x; /usr/bin/rg foo src"), { name: "rg", args: ["foo", "src"] });
  for (const command of [
    "npm test",
    "git diff",
    "node scripts/build.ts",
    "echo rg foo",
    "cat build.log",
    "cat <<'EOF'\nrg foo src\nEOF",
  ]) {
    assert.equal(simpleDiscoveryCommand(command), undefined, command);
  }
});

test("a grep discovery result keeps every original byte and appends structural context", async () => {
  const queries: string[] = [];
  const fake = host({
    resolveWorkspace: async () => resolved(),
    retrieve: async (request: ExploreRequest, deps?: ExploreRetrievalDeps) => {
      queries.push(request.query);
      assert.ok(deps?.structural !== undefined, "the structural provider is composed");
      return foundFor(request.query);
    },
  });

  const originalText = "src/session.ts:4:export function refreshSession() {}";
  const originalBlocks = [
    { type: "text", text: originalText },
    { type: "text", text: "\nsrc/other.ts:8:const session = refreshSession();" },
  ] as const;
  const details = { truncation: { truncated: false, bytes: 32 }, matchLimitReached: 12 };
  const payload = event(
    "grep",
    { pattern: "refreshSession", path: "src", glob: "*.ts" },
    "",
    { content: originalBlocks, details, structuredContent: { keep: true } },
  );

  const outcome = await fake.emit(payload);
  assert.equal(outcome.modified, true);
  assert.deepEqual(
    outcome.applied.content.slice(0, originalBlocks.length),
    originalBlocks,
    "the original content blocks are unchanged bytes",
  );
  const rawBlock = appendedText(outcome.applied, originalBlocks.length);
  assert.match(rawBlock, /^\n\n\[structural context for refreshSession\]/);
  const block = rawBlock.trimStart();
  assert.match(block, /^\[structural context for refreshSession\]/);
  assert.match(block, /definition: src\/session\.ts:4-8 refreshSession/);
  assert.match(block, /callers: src\/caller\.ts:9-9 caller/);
  assert.match(block, /tests: tests\/session\.test\.ts:3-5 refreshSession/);
  assert.match(block, /\[end structural context\]$/);
  const joined = joinedText(outcome.applied);
  assert.ok(joined.startsWith(originalText), "the host text remains the exact prefix");
  assert.equal(outcome.applied.details, details, "details stay the same object");
  assert.equal(outcome.applied.isError, false);
  assert.deepEqual(outcome.applied.structuredContent, { keep: true });
  assert.ok(queries.length >= 2, "definition and callers queries ran");
  assert.ok(queries.some((query) => /^who calls refreshSession$/i.test(query)));
});

test("simple bash discovery commands and find/ls tool calls are augmented", async () => {
  const fake = host({ resolveWorkspace: async () => resolved(), retrieve: async (request) => foundFor(request.query) });

  const cases: ReadonlyArray<readonly [ToolResultLike, RegExp]> = [
    [event("grep", { pattern: "refreshSession", path: "src" }, "src/session.ts:4:refreshSession()"), /refreshSession/],
    [event("find", { pattern: "*refreshSession*.ts" }, "src/refreshSession.ts"), /refreshSession/],
    [event("ls", { path: "src" }, "refreshSession.ts\nindex.ts"), /refreshSession/],
    [event("bash", { command: "grep -rn refreshSession src" }, "src/session.ts:4:refreshSession()"), /refreshSession/],
    [event("bash", { command: "rg -n refreshSession src" }, "src/session.ts:4:refreshSession()"), /refreshSession/],
    [
      event("bash", { command: "cat src/session.ts" }, "export function refreshSession() { return null; }"),
      /refreshSession/,
    ],
    [
      event("bash", { command: "sed -n '1,20p' src/session.ts" }, "export function refreshSession() { return null; }"),
      /refreshSession/,
    ],
    [event("bash", { command: "find src -name 'refreshSession.ts'" }, "src/refreshSession.ts"), /refreshSession/],
    [event("bash", { command: "ls src" }, "refreshSession.ts\nindex.ts"), /refreshSession/],
    [
      event("bash", { command: "/usr/bin/grep -n refreshSession src/session.ts" }, "4:refreshSession()"),
      /refreshSession/,
    ],
  ];

  for (const [payload, expected] of cases) {
    const outcome = await fake.emit(payload);
    assert.equal(outcome.modified, true, `${payload.toolName} ${JSON.stringify(payload.input)}`);
    const block = appendedText(outcome.applied, payload.content.length);
    assert.match(block, /\[structural context for /);
    assert.match(block, expected, `${payload.toolName} ${JSON.stringify(payload.input)}`);
    assert.match(block, /\[end structural context\]$/);
  }
});

test("structural context is bounded to two symbols and the maximum block bytes", async () => {
  const queries: string[] = [];
  const fake = host({
    resolveWorkspace: async () => resolved(),
    retrieve: async (request) => {
      queries.push(request.query);
      return hugeResult(request.query);
    },
  });

  const matched = [
    "src/a.ts:1:alphaOne betaTwo gammaThree deltaFour",
    "src/b.ts:2:alphaOne betaTwo gammaThree deltaFour",
  ].join("\n");
  const payload = event(
    "grep",
    { pattern: "alphaOne betaTwo gammaThree deltaFour" },
    matched,
  );
  const outcome = await fake.emit(payload);
  assert.equal(outcome.modified, true);

  const symbols = new Set(queries.map((query) => query.replace(/^who calls\s+/i, "")));
  assert.ok(symbols.size <= MAX_INTERCEPT_SYMBOLS, `queried symbols: ${[...symbols].join(", ")}`);
  assert.equal(MAX_INTERCEPT_SYMBOLS, 2);

  const rawBlock = appendedText(outcome.applied, payload.content.length);
  assert.ok(
    Buffer.byteLength(rawBlock, "utf8") <= MAX_INTERCEPT_BLOCK_BYTES,
    `appended bytes ${String(Buffer.byteLength(rawBlock, "utf8"))} <= ${String(MAX_INTERCEPT_BLOCK_BYTES)}`,
  );
  const block = rawBlock.trimStart();
  assert.match(block, /\[end structural context\]$/);
  assert.match(block, /truncated/i);
});

test("identifier-less, unavailable, rejected and timed-out lookups leave the result unchanged", async () => {
  let calls = 0;
  let fake = host({
    resolveWorkspace: async () => resolved(),
    retrieve: async () => {
      calls += 1;
      return foundFor("unused");
    },
  });
  const noIdentifier = event("grep", { pattern: "^[0-9]+$" }, "src/a.ts:1:12345\nsrc/b.ts:2:67890");
  let outcome = await fake.emit(noIdentifier);
  assert.equal(outcome.modified, false);
  assert.equal(calls, 0, "no identifier means no retrieval");

  fake = host({
    resolveWorkspace: async () => ({ status: "unresolved", reason: "cwd-unresolvable", detail: "missing" }),
    retrieve: async () => {
      calls += 1;
      return foundFor("refreshSession");
    },
  });
  outcome = await fake.emit(event("grep", { pattern: "refreshSession" }, "src/a.ts:1:refreshSession()"));
  assert.equal(outcome.modified, false, "an unresolved workspace yields no block");
  assert.equal(calls, 0);

  fake = host({
    resolveWorkspace: async () => resolved(),
    retrieve: async () => exploreResult("refreshSession", []),
  });
  outcome = await fake.emit(event("grep", { pattern: "refreshSession" }, "src/a.ts:1:refreshSession()"));
  assert.equal(outcome.modified, false, "an empty or unavailable structural answer yields no block");

  fake = host({
    resolveWorkspace: async () => resolved(),
    retrieve: async () => {
      throw new Error("backend exploded");
    },
  });
  outcome = await fake.emit(event("grep", { pattern: "refreshSession" }, "src/a.ts:1:refreshSession()"));
  assert.equal(outcome.modified, false, "a retrieval error never becomes a tool error");

  assert.ok(INTERCEPT_TIMEOUT_MS > 0);
  const started = Date.now();
  fake = host({
    resolveWorkspace: async () => resolved(),
    retrieve: () => new Promise<ExploreResult>(() => undefined),
    timeoutMs: 25,
  });
  outcome = await fake.emit(event("grep", { pattern: "refreshSession" }, "src/a.ts:1:refreshSession()"));
  assert.equal(outcome.modified, false, "a timed-out lookup leaves the host result untouched");
  assert.ok(Date.now() - started < 1_000, "the hard timeout bounds the handler");
});

test("a discovery result with no candidate match and no retrieval stays byte-identical", async () => {
  let calls = 0;
  const fake = host({
    resolveWorkspace: async () => resolved(),
    retrieve: async () => {
      calls += 1;
      return foundFor("refreshSession");
    },
  });
  const payload = event("grep", { pattern: "^$" }, "12345\n/---/\n");
  const outcome = await fake.emit(payload);
  assert.equal(outcome.modified, false);
  assert.equal(outcome.lastPatch, undefined);
  assert.equal(calls, 0);
  assert.deepEqual(outcome.applied, payload);
});
