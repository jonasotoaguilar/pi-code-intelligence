import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";

import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";

import {
  createReadReplacementTool,
  READ_BATCH_MAX_BYTES,
  READ_BATCH_MAX_ITEMS,
  readBatchFieldMessage,
  type ReadReplacementInput,
} from "../../../../lib/pi/tools/read.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";

/**
 * The batch form of the owned `read` (T8): several files or ranges in one call, under one hard
 * byte budget, with an item that cannot be read reported by name instead of failing the call.
 *
 * The single-file path is compared against the host's own definition for the same call, so the
 * familiar bytes, notices and error strings cannot drift while the batch form is added beside
 * them. The budget cases use real files large enough that the bound is reached by size, not by a
 * count the fixture happens to hit.
 */

const ALPHA = "ALPHA_LINE\n";
const BETA = "BETA_LINE\n";
const SAMPLE = "ALPHA\nBETA_MARKER\nGAMMA\n";

/** One line of `PADDING_LINE_BYTES` characters: a file's size is then exactly its line count × it. */
const PADDING_LINE_BYTES = 150;

let root = "";

before(() => {
  root = mkdtempSync(join(tmpdir(), "pi-read-batch-"));
  write("alpha.txt", ALPHA);
  write("beta.txt", BETA);
  write("sample.txt", SAMPLE);
  // Two files that cannot both fit under the budget: one block is well under it, two are not.
  write("big-a.txt", padding(200));
  write("big-b.txt", padding(200));
  // One file whose single block crosses the budget on its own.
  write("huge.txt", padding(400));
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

function padding(lines: number): string {
  const line = `${"x".repeat(PADDING_LINE_BYTES)}\n`;
  return line.repeat(lines);
}

function write(relativePath: string, content: string): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

function resolved(): WorkspaceResolution {
  return { status: "resolved", workspace: { id: "workspace-1", root } };
}

interface Registered {
  execute: (
    id: string,
    params: ReadReplacementInput,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}

function harness(): Registered {
  return createReadReplacementTool({
    resolveWorkspace: async () => resolved(),
  }) as unknown as Registered;
}

function toolContext(): unknown {
  return {
    cwd: root,
    sessionManager: { getSessionId: () => "session-batch", getLeafId: () => "leaf-batch" },
    isProjectTrusted: () => false,
  };
}

async function call(tool: Registered, params: ReadReplacementInput): Promise<Record<string, unknown>> {
  return await tool.execute("call-1", params, undefined, undefined, toolContext());
}

function textOf(result: Record<string, unknown>): string {
  const content = result["content"];
  assert.ok(Array.isArray(content), "the result carries content blocks");
  return (content as Array<{ text?: string }>).map((block) => block.text ?? "").join("\n");
}

async function rejection(tool: Registered, params: ReadReplacementInput): Promise<string> {
  try {
    const result = await call(tool, params);
    assert.fail(`the call was expected to be rejected, it returned ${JSON.stringify(result)}`);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe("one call reads several files or ranges", () => {
  test("every item is returned, delimited and in the requested order", async () => {
    const text = textOf(await call(harness(), { reads: [{ path: "alpha.txt" }, { path: "beta.txt" }] }));
    assert.match(text, /^\[read 1\/2: alpha\.txt\]\nALPHA_LINE\n/);
    assert.match(text, /\[read 2\/2: beta\.txt\]\nBETA_LINE/);
    assert.ok(text.indexOf("ALPHA_LINE") < text.indexOf("BETA_LINE"), "the requested order is the reading order");
  });

  test("a range is honoured per item and keeps the native paging notice", async () => {
    const text = textOf(
      await call(harness(), {
        reads: [{ path: "sample.txt", offset: 2, limit: 1 }, { path: "alpha.txt" }],
      }),
    );
    assert.match(text, /\[read 1\/2: sample\.txt\]\nBETA_MARKER\n\n\[2 more lines in file\. Use offset=3 to continue\.\]/);
    assert.match(text, /\[read 2\/2: alpha\.txt\]\nALPHA_LINE/);
  });

  test("the single-file call is the host's own result, byte for byte", async () => {
    const tool = harness();
    const native = createReadToolDefinition(root);
    const params = { path: "sample.txt", offset: 2, limit: 1 };
    const ours = await call(tool, params);
    const theirs = await native.execute("call-1", params, undefined, undefined, toolContext() as never);
    assert.deepEqual(ours, theirs);
  });

  test("the batch result reports one entry per item in details", async () => {
    const result = await call(harness(), { reads: [{ path: "alpha.txt" }, { path: "beta.txt" }] });
    const details = result["details"] as Record<string, unknown>;
    const items = details["items"] as Array<Record<string, unknown>>;
    assert.equal(items.length, 2);
    assert.deepEqual(
      items.map((item) => [item["path"], item["status"]]),
      [
        ["alpha.txt", "read"],
        ["beta.txt", "read"],
      ],
    );
    assert.equal(details["omitted"], 0);
  });
});

describe("the batch is bounded and says so", () => {
  const notice = (readCount: number, total: number): string =>
    `[read: the batch budget of ${String(READ_BATCH_MAX_BYTES)} bytes was reached after ` +
    `${String(readCount)} of ${String(total)} items; the rest was not returned. ` +
    "Call read with a single path to read one of them.]";

  test("the byte budget truncates the batch with a marked notice", async () => {
    const result = await call(harness(), { reads: [{ path: "big-a.txt" }, { path: "big-b.txt" }] });
    const text = textOf(result);
    assert.match(text, /^\[read 1\/2: big-a\.txt\]\n/);
    assert.ok(text.includes(notice(1, 2)), text.slice(-400));
    // The file that did not fit is not present at all: nothing is truncated mid-item.
    const details = result["details"] as Record<string, unknown>;
    assert.deepEqual(
      (details["items"] as Array<Record<string, unknown>>).map((item) => item["status"]),
      ["read", "not-read"],
    );
    assert.equal(details["omitted"], 1);
    assert.equal(text.includes("[read 2/2: big-b.txt]"), false);
  });

  /**
   * T38 round 3: with three items the second is read and then dropped and only the third is never
   * opened, so a notice that said "the rest was not read" was false for the second. The result may
   * claim only that the omitted items were not returned.
   */
  test("a three-item batch says its omitted items were not returned, not that they were not read", async () => {
    const result = await call(harness(), {
      reads: [{ path: "big-a.txt" }, { path: "big-b.txt" }, { path: "alpha.txt" }],
    });
    const text = textOf(result);
    assert.match(text, /^\[read 1\/3: big-a\.txt\]\n/);
    assert.ok(text.includes(notice(1, 3)), text.slice(-400));
    assert.equal(text.includes("the rest was not read"), false, "item 2 was read and then discarded");
    const details = result["details"] as Record<string, unknown>;
    assert.deepEqual(
      (details["items"] as Array<Record<string, unknown>>).map((item) => item["status"]),
      ["read", "not-read", "not-read"],
    );
    assert.equal(details["omitted"], 2);
  });

  test("an item that cannot be read is one named line, not a failed call", async () => {
    const text = textOf(
      await call(harness(), {
        reads: [{ path: "alpha.txt" }, { path: "absent.txt" }, { path: "beta.txt" }],
      }),
    );
    assert.match(text, /\[read 1\/3: alpha\.txt\]\nALPHA_LINE/);
    assert.match(text, /\[read 2\/3: absent\.txt — not read: ENOENT: no such file or directory, access '/);
    assert.match(text, /\[read 3\/3: beta\.txt\]\nBETA_LINE/);
  });

  /** The contract's "at most one selector per item (or that item is rejected by name)". */
  test("an item with two selectors is refused by name and the other items are returned", async () => {
    const result = await call(harness(), {
      reads: [
        { path: "sample.txt", section: "Intro", key: "/service" },
        { path: "alpha.txt" },
      ],
    });
    const text = textOf(result);
    assert.match(
      text,
      /\[read 1\/2: sample\.txt — not read: read: "section" and "key" are mutually exclusive; pass exactly one of them\.\]/,
    );
    assert.match(text, /\[read 2\/2: alpha\.txt\]\nALPHA_LINE/);
    const details = result["details"] as Record<string, unknown>;
    assert.deepEqual(
      (details["items"] as Array<Record<string, unknown>>).map((item) => item["status"]),
      ["error", "read"],
    );
  });

  /** "The first item is always returned, because that case is the plain read." */
  test("the first item is returned even when its own block crosses the budget", async () => {
    const result = await call(harness(), { reads: [{ path: "huge.txt" }] });
    const text = textOf(result);
    assert.match(text, /^\[read 1\/1: huge\.txt\]\n/);
    assert.ok(
      Buffer.byteLength(text, "utf8") > READ_BATCH_MAX_BYTES,
      "one item alone is over the budget and is still returned",
    );
    const details = result["details"] as Record<string, unknown>;
    assert.deepEqual(
      (details["items"] as Array<Record<string, unknown>>).map((item) => item["status"]),
      ["read"],
    );
    assert.equal(details["omitted"], 0);
  });
});

describe("the batch form is validated before anything is read", () => {
  test("neither path nor reads", async () => {
    assert.equal(
      await rejection(harness(), {}),
      'read: pass "path" or a non-empty "reads" list; one of them names what to read.',
    );
  });

  test("path and reads together", async () => {
    assert.equal(
      await rejection(harness(), { path: "alpha.txt", reads: [{ path: "beta.txt" }] }),
      'read: "path" and "reads" are mutually exclusive; pass "reads" alone for a batch.',
    );
  });

  test("an empty reads list", async () => {
    assert.equal(await rejection(harness(), { reads: [] }), 'read: "reads" is empty; name at least one file to read.');
  });

  /**
   * T38/S9: a top-level field the batch form cannot honour is refused by name, never ignored. A
   * silently dropped argument is a caller believing something was applied, which is the defect the
   * top-level `edits` loss was, and `path` was already refused for the same reason.
   */
  test("a single-file field beside reads is refused by name instead of ignored", async () => {
    const fields = [
      ["offset", 2],
      ["limit", 1],
      ["section", "Project handbook"],
      ["key", "/service"],
      ["symbol", "validateSession"],
    ] as const;
    for (const [field, value] of fields) {
      const params = { reads: [{ path: "alpha.txt" }], [field]: value } as ReadReplacementInput;
      const message = await rejection(harness(), params);
      assert.equal(message, readBatchFieldMessage(field), field);
      assert.match(message, new RegExp(`"${field}"`), "the refusal names the field");
      assert.match(message, /"reads"/, "the refusal names the form it conflicts with");
    }
  });

  test("more items than the bound", async () => {
    const reads = Array.from({ length: READ_BATCH_MAX_ITEMS + 1 }, () => ({ path: "alpha.txt" }));
    assert.equal(
      await rejection(harness(), { reads }),
      `read: "reads" accepts at most ${String(READ_BATCH_MAX_ITEMS)} items; split the call.`,
    );
  });
});

describe("malformed batch items are refused by name", () => {
  test("a non-object item or one without a string path names the item", async () => {
    const cases: Array<[string, unknown, string]> = [
      ["a string item", ["alpha.txt"], 'read: "reads" item 1 must be an object with a string "path".'],
      ["a null item", [null], 'read: "reads" item 1 must be an object with a string "path".'],
      ["a missing path", [{ offset: 2 }], 'read: "reads" item 1 must be an object with a string "path".'],
      ["a numeric path", [{ path: 7 }], 'read: "reads" item 1 must be an object with a string "path".'],
      [
        "a malformed second item",
        [{ path: "alpha.txt" }, { path: false }],
        'read: "reads" item 2 must be an object with a string "path".'],
    ];
    for (const [label, reads, expected] of cases) {
      assert.equal(
        await rejection(harness(), { reads } as unknown as ReadReplacementInput),
        expected,
        label,
      );
    }
  });

  test("a selector or paging field of the wrong type names the field", async () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ["section number", { path: "sample.txt", section: 2 }, 'read: "reads" item 1: "section" must be a non-empty string.'],
      ["section empty", { path: "sample.txt", section: "" }, 'read: "reads" item 1: "section" must be a non-empty string.'],
      ["key number", { path: "sample.txt", key: 2 }, 'read: "reads" item 1: "key" must be a string.'],
      ["symbol number", { path: "sample.txt", symbol: 2 }, 'read: "reads" item 1: "symbol" must be a non-empty string.'],
      ["symbol empty", { path: "sample.txt", symbol: "" }, 'read: "reads" item 1: "symbol" must be a non-empty string.'],
      ["offset string", { path: "sample.txt", offset: "2" }, 'read: "reads" item 1: "offset" must be a number.'],
      ["limit string", { path: "sample.txt", limit: "1" }, 'read: "reads" item 1: "limit" must be a number.'],
    ];
    for (const [label, item, expected] of cases) {
      assert.equal(
        await rejection(harness(), { reads: [item] } as unknown as ReadReplacementInput),
        expected,
        label,
      );
    }
  });
});
