import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  access as fsAccess,
  readFile as fsReadFile,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

import { createEditToolDefinition, type EditOperations } from "@earendil-works/pi-coding-agent";
import Value from "typebox/value";

import type { EvidenceOutcome } from "../../../../contracts/evidence.ts";
import { fakeStructural, type StructuralScript } from "../../intelligence/support.ts";

import { createReadSnapshots, readSnapshotStaleMessage, type ReadSnapshots } from "../../../../lib/context/read-snapshots.ts";
import {
  createEditReplacementTool,
  EDIT_BATCH_AND_EDITS_MESSAGE,
  EDIT_BATCH_AND_PATH_MESSAGE,
  EDIT_BATCH_EMPTY_MESSAGE,
  EDIT_BATCH_MAX_BYTES,
  EDIT_BATCH_MAX_FILES,
  EDIT_BATCH_REQUIRED_MESSAGE,
  EDIT_PROMPT_GUIDELINES,
  EDIT_PROMPT_SNIPPET,
  EDIT_REPLACEMENT_TOOL_NAME,
  EDIT_REPLACE_ALL_AND_FILES_MESSAGE,
  EDIT_REPLACE_ALL_CONFLICT_MESSAGE,
  EDIT_REPLACE_ALL_EDITS_MESSAGE,
  editBatchBudgetMessage,
  editBatchReplaceAllConflictMessage,
  editBatchReplaceAllMixedMessage,
  editNestedReplaceAllTypeMessage,
  editBatchPartialNotice,
  editReplaceAllEmptyMessage,
  editReplaceAllIdenticalMessage,
  editReplaceAllNotFoundMessage,
  editBatchTooManyMessage,
  registerEditReplacementTool,
  type EditReplacementDeps,
  type EditReplacementInput,
} from "../../../../lib/pi/tools/edit.ts";

/**
 * The `edit` replacement (T9, S2, S10): the host's own contract, plus several files in one call.
 *
 * The single-file half is compared against the host's own definition for the same call, so a
 * divergence cannot pass: the host compares neither a replacement's output nor its error strings
 * with the tool it replaced (ADR-0012, decision 4). The concurrency cases run two calls at once
 * through the host's own operations seam, so what they observe is the host's per-file mutation
 * queue doing its work: both edits land on one file and each file's operations never overlap.
 */

const SAMPLE = "ALPHA\nBETA\nGAMMA\n";

const scratch: string[] = [];

function scratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-edit-replacement-"));
  scratch.push(root);
  return root;
}

after(() => {
  for (const root of scratch) {
    rmSync(root, { recursive: true, force: true });
  }
});

function write(root: string, relativePath: string, content: string): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

function read(root: string, relativePath: string): string {
  return readFileSync(join(root, relativePath), "utf8");
}

/** The file's bytes, and a digest of them: mtime is never compared, only what a caller can re-read. */
function bytesOf(root: string, relativePath: string): Buffer {
  return readFileSync(join(root, relativePath));
}

function digest(root: string, relativePath: string): string {
  return createHash("sha256").update(bytesOf(root, relativePath)).digest("hex");
}

interface Registered {
  readonly name?: string;
  readonly description?: string;
  readonly promptSnippet?: string;
  readonly promptGuidelines?: readonly string[];
  readonly outputSchema?: unknown;
  readonly prepareArguments?: (args: unknown) => unknown;
  readonly parameters?: { properties?: Record<string, unknown> };
  execute: (
    id: string,
    params: EditReplacementInput,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}

function harness(deps: EditReplacementDeps = {}): Registered {
  return createEditReplacementTool(deps) as unknown as Registered;
}

function native(cwd: string): Registered {
  return createEditToolDefinition(cwd) as unknown as Registered;
}

function toolContext(cwd: string): unknown {
  return { cwd };
}

async function call(
  tool: Registered,
  params: EditReplacementInput,
  cwd: string,
): Promise<Record<string, unknown>> {
  return await tool.execute("call-1", params, undefined, undefined, toolContext(cwd));
}

async function rejection(tool: Registered, params: EditReplacementInput, cwd: string): Promise<string> {
  try {
    const result = await call(tool, params, cwd);
    assert.fail(`the call was expected to be rejected, it returned ${JSON.stringify(result)}`);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function textOf(result: Record<string, unknown>): string {
  const content = result["content"];
  assert.ok(Array.isArray(content), "the result carries content blocks");
  return (content as Array<{ text?: string }>).map((block) => block.text ?? "").join("\n");
}

/* -------------------------------------------------------------------------- */
/* the native half: one call, the host's own definition                        */
/* -------------------------------------------------------------------------- */

describe("a call that names a path is the host's own edit", () => {
  test("the definition carries the host's fields and adds only the batch form", () => {
    const ours = harness();
    const theirs = native(process.cwd());
    assert.equal(ours.name, EDIT_REPLACEMENT_TOOL_NAME);
    assert.equal(ours.description?.startsWith(theirs.description ?? ""), true, "the description keeps the host's own text first");
    assert.deepEqual(ours.outputSchema, theirs.outputSchema);
    assert.deepEqual(Object.keys(ours.parameters?.properties ?? {}).sort(), ["edits", "files", "newText", "path", "range", "replace_all", "symbol"]);
    assert.equal(ours.description?.startsWith(theirs.description ?? "") ?? false, true, "the description keeps the host's text first");
    assert.match(ours.description ?? "", /replace_all/);
    // The native properties are the host's own objects: each keeps the host's type and its own
    // description, with the form sentence the flattened root can no longer state after it.
    for (const field of ["path", "edits"]) {
      const hostProperty = theirs.parameters?.properties?.[field] as { type?: unknown; description?: string };
      const ourProperty = ours.parameters?.properties?.[field] as { type?: unknown; description?: string };
      assert.deepEqual(ourProperty.type, hostProperty.type, `${field} keeps the host's type`);
      assert.equal(
        ourProperty.description?.startsWith(String(hostProperty.description)),
        true,
        `${field} keeps the host's own description and adds the form sentence after it`,
      );
    }
  });

  /**
   * T34/L46: the form rule is the handler's, because the root of the input schema carries nothing the
   * providers refuse to parse. The observable outcome is unchanged — a call naming both forms, or
   * neither, fails by name and no file is touched.
   */
  test("the schema admits every shape and the handler enforces exactly one form", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", SAMPLE);
    const tool = harness();
    const ours = tool.parameters as never;
    const edit = [{ oldText: "ALPHA", newText: "alpha" }];
    for (const params of [{ path: "sample.txt", edits: edit }, { path: "sample.txt" }, { edits: edit }, {}]) {
      assert.equal(Value.Check(ours, params), true, `the declared schema admits ${JSON.stringify(params)}`);
    }
    // The batch form is the only form that admits `files`, and an empty batch is still refused.
    assert.equal(Value.Check(ours, { files: [{ path: "a.txt", edits: edit }] }), true);
    assert.equal(Value.Check(ours, { files: [] }), false);
    // The item schema is compact and the handler owns item validation: malformed items reach it.
    assert.equal(Value.Check(ours, { files: [{ path: "a.txt", edits: [] }] }), true);
    assert.equal(Value.Check(ours, { files: ["not an object"] }), true);
    // A call without a path and without files is refused by the handler, not by the schema.
    assert.equal(await rejection(tool, {}, root), EDIT_BATCH_REQUIRED_MESSAGE);
    assert.equal(await rejection(tool, { edits: edit }, root), EDIT_BATCH_REQUIRED_MESSAGE);
    // A call naming both forms is refused by the handler; the host's own schema tolerates the
    // second key as an unknown property, which is the one case this rule is deliberately stricter.
    const both = { path: "sample.txt", edits: edit, files: [{ path: "sample.txt", edits: edit }] };
    assert.equal(Value.Check(ours, both), true);
    assert.equal(await rejection(tool, both, root), EDIT_BATCH_AND_PATH_MESSAGE);
    assert.equal(read(root, "sample.txt"), SAMPLE, "no rejected call touched the file");
  });

  test("the result object is the host's, byte for byte", async () => {
    const theirsRoot = scratchRoot();
    const oursRoot = scratchRoot();
    write(theirsRoot, "sample.txt", SAMPLE);
    write(oursRoot, "sample.txt", SAMPLE);
    const params = { path: "sample.txt", edits: [{ oldText: "BETA", newText: "beta" }] };

    const theirs = await call(native(theirsRoot), params, theirsRoot);
    const ours = await call(harness(), params, oursRoot);

    assert.deepEqual(ours, theirs);
    assert.equal(read(oursRoot, "sample.txt"), read(theirsRoot, "sample.txt"));
  });

  test("every error string is the host's, including a missing file and an empty edit list", async () => {
    for (const params of [
      { path: "missing.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] },
      { path: "sample.txt", edits: [] },
      { path: "sample.txt", edits: [{ oldText: "NOT_THERE", newText: "x" }] },
    ]) {
      const theirsRoot = scratchRoot();
      const oursRoot = scratchRoot();
      write(theirsRoot, "sample.txt", SAMPLE);
      write(oursRoot, "sample.txt", SAMPLE);
      const theirs = await rejection(native(theirsRoot), params, theirsRoot);
      const ours = await rejection(harness(), params, oursRoot);
      assert.equal(ours, theirs, JSON.stringify(params));
    }
  });
});

/* -------------------------------------------------------------------------- */
/* the batch form: several files, each applied independently                   */
/* -------------------------------------------------------------------------- */

describe("one call edits several files", () => {
  test("every file is edited and reported by name, in the requested order", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", "ALPHA\n");
    write(root, "beta.txt", "BETA\n");

    const result = await call(
      harness(),
      {
        files: [
          { path: "alpha.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] },
          { path: "beta.txt", edits: [{ oldText: "BETA", newText: "beta" }] },
        ],
      },
      root,
    );

    assert.equal(read(root, "alpha.txt"), "alpha\n");
    assert.equal(read(root, "beta.txt"), "beta\n");
    const text = textOf(result);
    assert.match(text, /^\[edit 1\/2: alpha\.txt — edited 1 block\(s\)\]/m);
    assert.match(text, /^\[edit 2\/2: beta\.txt — edited 1 block\(s\)\]/m);
    assert.ok(text.indexOf("alpha.txt") < text.indexOf("beta.txt"), "the requested order is the reading order");
    assert.equal(result["isError"], undefined, "a clean batch is not an error");
    const details = result["details"] as {
      readonly files: readonly { readonly path: string; readonly status: string }[];
      readonly edited: number;
      readonly failed: number;
    };
    assert.deepEqual(
      details.files.map((file) => [file.path, file.status]),
      [
        ["alpha.txt", "edited"],
        ["beta.txt", "edited"],
      ],
    );
    assert.equal(details.edited, 2);
    assert.equal(details.failed, 0);
  });

  test("a failing file reports its own named error and the others stay written", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", "ALPHA\n");

    const result = await call(
      harness(),
      {
        files: [
          { path: "alpha.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] },
          { path: "missing.txt", edits: [{ oldText: "BETA", newText: "beta" }] },
        ],
      },
      root,
    );

    // The successful file really was written: the call is not atomic and does not pretend to be.
    assert.equal(read(root, "alpha.txt"), "alpha\n");
    const text = textOf(result);
    assert.match(text, /\[edit 1\/2: alpha\.txt — edited 1 block\(s\)\]/);
    // T38: the code cannot tell a refusal from a write that failed part-way, so every error entry
    // is worded by what is known — the file was not reported edited — and never says it was untouched.
    assert.ok(
      text.includes(
        "[edit 2/2: missing.txt — refused or failed: Could not edit file: missing.txt. Error code: ENOENT.]",
      ),
      text,
    );
    assert.ok(text.includes(editBatchPartialNotice(1, 1)), text);
    assert.match(text, /1 of 2 files reported edited and 1 refused or failed/, text);
    assert.equal(/did not/.test(text), false, "the footer may not claim a file did not change");
    assert.equal(text.includes("not edited"), false, "an error entry is not worded as an untouched file");
    assert.equal(result["isError"], true, "a partial batch is reported as a failed call");
    const details = result["details"] as {
      readonly files: readonly { readonly path: string; readonly status: string; readonly error?: string }[];
      readonly edited: number;
      readonly failed: number;
    };
    assert.equal(details.edited, 1);
    assert.equal(details.failed, 1);
    assert.equal(details.files[1]?.status, "error");
    assert.match(details.files[1]?.error ?? "", /^Could not edit file: missing\.txt\./);
  });

  test("the bounds are named, and a call past one is rejected before any file is touched", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", "ALPHA\n");
    const edit = (index: number) => ({
      path: `f${String(index)}.txt`,
      edits: [{ oldText: "ALPHA", newText: "alpha" }],
    });

    // Every file the rejected calls name exists on disk first, so "touched nothing" is read from the
    // disk instead of inferred from a call that only named files which could never have been written.
    const tooMany = Array.from({ length: EDIT_BATCH_MAX_FILES + 1 }, (_unused, index) => edit(index));
    for (const file of tooMany) {
      write(root, file.path, "ALPHA\n");
    }
    const boundMessage = await rejection(harness(), { files: tooMany }, root);
    assert.equal(boundMessage, editBatchTooManyMessage());
    assert.match(boundMessage, new RegExp(`at most ${String(EDIT_BATCH_MAX_FILES)} files`));

    write(root, "f0.txt", "ALPHA\n");
    const padding = "x".repeat(EDIT_BATCH_MAX_BYTES);
    const overBudget = [{ path: "f0.txt", edits: [{ oldText: "ALPHA", newText: padding }] }];
    const message = await rejection(harness(), { files: overBudget }, root);
    assert.match(message, new RegExp(`over the ${String(EDIT_BATCH_MAX_BYTES)}-byte budget`));
    assert.equal(message, editBatchBudgetMessage(EDIT_BATCH_MAX_BYTES + "ALPHA".length));

    for (const file of tooMany) {
      assert.equal(read(root, file.path), "ALPHA\n", `${file.path} was left untouched`);
    }
    assert.equal(read(root, "f0.txt"), "ALPHA\n", "the over-budget call changed nothing");
  });

  test("a call that names both forms, or neither, is rejected by name", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", "ALPHA\n");
    const edit = [{ oldText: "ALPHA", newText: "alpha" }];
    assert.equal(await rejection(harness(), {}, root), EDIT_BATCH_REQUIRED_MESSAGE);
    assert.equal(
      await rejection(harness(), { path: "alpha.txt", edits: edit, files: [{ path: "alpha.txt", edits: edit }] }, root),
      EDIT_BATCH_AND_PATH_MESSAGE,
    );
    assert.equal(await rejection(harness(), { files: [] }, root), EDIT_BATCH_EMPTY_MESSAGE);
    // Nothing was touched by any rejected call.
    assert.equal(read(root, "alpha.txt"), "ALPHA\n");
  });

  test("a batch cannot silently ignore top-level edits", async () => {
    const root = scratchRoot();
    write(root, "a.txt", "OLD\n");
    const edits = [{ oldText: "OLD", newText: "NEW" }];
    const params = { files: [{ path: "a.txt", edits }], edits };
    // The schema no longer composes the form at its root (T34), so the refusal is the handler's.
    assert.equal(Value.Check(harness().parameters as never, params), true);
    assert.equal(await rejection(harness(), params, root), EDIT_BATCH_AND_EDITS_MESSAGE);
    await assert.rejects(call(harness(), params, root));
    assert.equal(read(root, "a.txt"), "OLD\n");
  });
});

/* -------------------------------------------------------------------------- */
/* malformed batch items: the handler refuses them before any file is touched  */
/* -------------------------------------------------------------------------- */

describe("malformed batch items are refused by name", () => {
  test("every malformed file item is refused and no byte changes", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", "ALPHA\n");
    const before = bytesOf(root, "alpha.txt");
    const beforeHash = digest(root, "alpha.txt");
    const edit = [{ oldText: "ALPHA", newText: "alpha" }];
    const shape = 'edit: "files" item 1 must be an object with a string "path".';
    const edits = 'edit: "files" item 1 must carry a non-empty "edits" array.';
    const entry = 'edit: "files" item 1 edit 1 must be an object with string "oldText" and "newText".';
    const cases: Array<[string, EditReplacementInput, string]> = [
      ["a string file", { files: ["alpha.txt"] } as unknown as EditReplacementInput, shape],
      ["a null file", { files: [null] } as unknown as EditReplacementInput, shape],
      ["a missing path", { files: [{ edits: edit }] } as unknown as EditReplacementInput, shape],
      ["a numeric path", { files: [{ path: 7, edits: edit }] } as unknown as EditReplacementInput, shape],
      ["missing edits", { files: [{ path: "alpha.txt" }] } as unknown as EditReplacementInput, edits],
      ["empty edits", { files: [{ path: "alpha.txt", edits: [] }] } as unknown as EditReplacementInput, edits],
      ["edits not an array", { files: [{ path: "alpha.txt", edits: "x" }] } as unknown as EditReplacementInput, edits],
      ["edit entry null", { files: [{ path: "alpha.txt", edits: [null] }] } as unknown as EditReplacementInput, entry],
      ["edit entry missing newText", { files: [{ path: "alpha.txt", edits: [{ oldText: "ALPHA" }] }] } as unknown as EditReplacementInput, entry],
      ["edit entry wrong type", { files: [{ path: "alpha.txt", edits: [{ oldText: "ALPHA", newText: 1 }] }] } as unknown as EditReplacementInput, entry],
    ];
    for (const [label, params, expected] of cases) {
      assert.equal(await rejection(harness(), params, root), expected, label);
      assert.equal(bytesOf(root, "alpha.txt").equals(before), true, `${label} left the bytes as they were`);
      assert.equal(digest(root, "alpha.txt"), beforeHash, `${label} left the content hash as it was`);
    }
  });

  test("a malformed item after a valid one prevents that valid edit", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", "ALPHA\n");
    const params = {
      files: [
        { path: "alpha.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] },
        { path: "beta.txt", edits: [] },
      ],
    } as EditReplacementInput;
    assert.equal(
      await rejection(harness(), params, root),
      'edit: "files" item 2 must carry a non-empty "edits" array.',
    );
    assert.equal(read(root, "alpha.txt"), "ALPHA\n", "no file was touched");
  });
});

/* -------------------------------------------------------------------------- */
/* a refusal is not a write                                                    */
/* -------------------------------------------------------------------------- */

/**
 * T38: the contract promised that a failed edit wrote nothing. Every refusal — a stale or missing
 * `oldText`, an ambiguous match, empty `edits`, a bound, a form error — happens before the host's
 * own `writeFile`, so the bytes can be compared before and after. A failure *during* the write is a
 * different event that this package cannot make atomic, and the second test shows what it leaves
 * instead of claiming it away.
 */
describe("a refusal changes no byte and a failed write is not a refusal", () => {
  test("a unique fuzzy oldText still edits the text it normalizes to", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", "ALPHA\n");
    // T38: the guideline asks for an exact match, and the host's matcher also accepts a unique
    // fuzzy one, so the contract may not present exactness as a condition the tool enforces.
    const result = await call(
      harness(),
      { path: "alpha.txt", edits: [{ oldText: "ALPHA ", newText: "alpha" }] },
      root,
    );
    assert.equal(result["isError"], undefined, textOf(result));
    assert.equal(read(root, "alpha.txt"), "alpha\n");
  });

  test("every refusal before the write leaves the file byte-for-byte unchanged", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", "ALPHA\nBETA\n");
    const before = bytesOf(root, "alpha.txt");
    const beforeHash = digest(root, "alpha.txt");
    const edit = [{ oldText: "ALPHA", newText: "alpha" }];
    const refusals: Array<[string, EditReplacementInput]> = [
      ["stale oldText", { path: "alpha.txt", edits: [{ oldText: "NOT_THERE", newText: "x" }] }],
      ["ambiguous oldText", { path: "alpha.txt", edits: [{ oldText: "A", newText: "a" }] }],
      ["empty oldText", { path: "alpha.txt", edits: [{ oldText: "", newText: "x" }] }],
      ["no edits", { path: "alpha.txt", edits: [] }],
      ["both forms", { path: "alpha.txt", edits: edit, files: [{ path: "alpha.txt", edits: edit }] }],
      ["neither form", {}],
      ["top-level edits beside files", { files: [{ path: "alpha.txt", edits: edit }], edits: edit }],
      ["empty batch", { files: [] }],
      [
        "past the file bound",
        { files: Array.from({ length: EDIT_BATCH_MAX_FILES + 1 }, () => ({ path: "alpha.txt", edits: edit })) },
      ],
      [
        "past the byte bound",
        { files: [{ path: "alpha.txt", edits: [{ oldText: "ALPHA", newText: "x".repeat(EDIT_BATCH_MAX_BYTES) }] }] },
      ],
    ];
    for (const [label, params] of refusals) {
      assert.notEqual(await rejection(harness(), params, root), "", label);
      assert.equal(bytesOf(root, "alpha.txt").equals(before), true, `${label} left the bytes as they were`);
      assert.equal(digest(root, "alpha.txt"), beforeHash, `${label} left the content hash as it was`);
    }
  });

  test("a file refused inside a batch changes no byte while the other file is written", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", "ALPHA\n");
    write(root, "beta.txt", "BETA\nBETA\n");
    const betaBefore = bytesOf(root, "beta.txt");
    const betaHash = digest(root, "beta.txt");
    const result = await call(
      harness(),
      {
        files: [
          { path: "beta.txt", edits: [{ oldText: "BETA", newText: "beta" }] },
          { path: "alpha.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] },
        ],
      },
      root,
    );
    // beta's match is ambiguous, so that file is refused; the per-file contract is that alpha lands.
    assert.equal(bytesOf(root, "beta.txt").equals(betaBefore), true, "the refused file kept its bytes");
    assert.equal(digest(root, "beta.txt"), betaHash, "the refused file kept its content hash");
    assert.equal(read(root, "alpha.txt"), "alpha\n", "the file that succeeded stays written");
    assert.equal(result["isError"], true, "a partial batch is reported as a failed call");
    const details = result["details"] as { readonly files: readonly { readonly status: string }[] };
    assert.deepEqual(
      details.files.map((file) => file.status),
      ["error", "edited"],
    );
  });

  test("a write that fails part-way leaves changed bytes behind an error status", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", "ALPHA\n");
    const beforeHash = digest(root, "alpha.txt");
    const failing = harness({
      editDefinition: (cwd) =>
        createEditToolDefinition(cwd, {
          operations: {
            access: (path) => fsAccess(path, constants.R_OK | constants.W_OK),
            readFile: async (path) => await fsReadFile(path),
            // The host writes in place with no temporary file and no rename, so a failure here is
            // visible on disk instead of being rolled back.
            writeFile: async (path, content) => {
              await fsWriteFile(path, String(content).slice(0, 3), "utf-8");
              throw new Error("injected write failure");
            },
          },
        }),
    });
    const result = await call(
      failing,
      { files: [{ path: "alpha.txt", edits: [{ oldText: "ALPHA", newText: "ALPHABET" }] }] },
      root,
    );
    assert.equal(result["isError"], true, "the call reports the failure");
    const details = result["details"] as { readonly files: readonly { readonly status: string }[] };
    assert.equal(details.files[0]?.status, "error");
    assert.notEqual(digest(root, "alpha.txt"), beforeHash, "the bytes changed while the result said error");
    assert.equal(read(root, "alpha.txt"), "ALP");
    // T38: the result text must not contradict the disk. The entry is "refused or failed" and the
    // footer says such an entry may still have changed bytes, instead of "0 of 1 ... 1 did not".
    const text = textOf(result);
    assert.match(text, /\[edit 1\/1: alpha\.txt — refused or failed: injected write failure\]/);
    assert.ok(
      text.includes(
        "[edit: 0 of 1 files reported edited and 1 refused or failed; a file reported as refused or " +
          "failed may still have changed bytes if its failure happened during the host's write.]",
      ),
      text,
    );
    assert.equal(text.includes("did not"), false, "a file whose write failed is not claimed unchanged");
  });
});

/* -------------------------------------------------------------------------- */
/* the per-file mutation queue                                                 */
/* -------------------------------------------------------------------------- */

/** What the host's own edit execution was observed doing, per absolute path. */
interface Probe {
  readonly active: Map<string, number>;
  readonly peak: Map<string, number>;
  readonly writes: Map<string, number>;
  readonly reads: Map<string, number>;
}

function probeOf(): Probe {
  return { active: new Map(), peak: new Map(), writes: new Map(), reads: new Map() };
}

const OP_DELAY_MS = 20;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function count(probe: Map<string, number>, key: string): number {
  return probe.get(key) ?? 0;
}

function enter(probe: Probe, path: string): void {
  const active = count(probe.active, path) + 1;
  probe.active.set(path, active);
  probe.peak.set(path, Math.max(count(probe.peak, path), active));
}

function leave(probe: Probe, path: string): void {
  probe.active.set(path, count(probe.active, path) - 1);
}

/**
 * The host's own operations, instrumented: each read and write records how many operations for the
 * same path were in flight at once. Without the per-file mutation queue that peak is 2 as soon as
 * two calls overlap; with it, it never leaves 1.
 */
function recordingOperations(probe: Probe): EditOperations {
  return {
    access: (path) => fsAccess(path, constants.R_OK | constants.W_OK),
    readFile: async (path) => {
      enter(probe, path);
      probe.reads.set(path, count(probe.reads, path) + 1);
      try {
        await delay(OP_DELAY_MS);
        return await fsReadFile(path);
      } finally {
        leave(probe, path);
      }
    },
    writeFile: async (path, content) => {
      enter(probe, path);
      probe.writes.set(path, count(probe.writes, path) + 1);
      try {
        await delay(OP_DELAY_MS);
        await fsWriteFile(path, content, "utf-8");
      } finally {
        leave(probe, path);
      }
    },
  };
}

function recordingHarness(probe: Probe): Registered {
  return harness({
    editDefinition: (cwd) => createEditToolDefinition(cwd, { operations: recordingOperations(probe) }),
  });
}

describe("every file mutation goes through the host's per-file queue", () => {
  test("each file of one batch is written once, inside that queue", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", "ALPHA\n");
    write(root, "beta.txt", "BETA\n");
    const probe = probeOf();

    await call(
      recordingHarness(probe),
      {
        files: [
          { path: "alpha.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] },
          { path: "beta.txt", edits: [{ oldText: "BETA", newText: "beta" }] },
        ],
      },
      root,
    );

    for (const name of ["alpha.txt", "beta.txt"]) {
      const absolute = join(root, name);
      assert.equal(count(probe.writes, absolute), 1, `${name} was written exactly once`);
      assert.equal(count(probe.peak, absolute), 1, `${name} was never mutated beside another operation`);
    }
  });

  test("two concurrent batch edits on one file serialise instead of clobbering", async () => {
    const root = scratchRoot();
    write(root, "race.txt", "ONE\nTWO\n");
    const probe = probeOf();
    const tool = recordingHarness(probe);

    // Both calls are in flight at the same time and both read the same original bytes.
    const [first, second] = await Promise.all([
      call(tool, { files: [{ path: "race.txt", edits: [{ oldText: "ONE", newText: "one" }] }] }, root),
      call(tool, { files: [{ path: "race.txt", edits: [{ oldText: "TWO", newText: "two" }] }] }, root),
    ]);

    const absolute = join(root, "race.txt");
    // The observable proof: both edits are in the file, so neither call overwrote the other's read.
    assert.equal(read(root, "race.txt"), "one\ntwo\n");
    assert.equal(first["isError"], undefined);
    assert.equal(second["isError"], undefined);
    // The mechanism: the host's per-file queue held them apart rather than merging them.
    assert.equal(count(probe.peak, absolute), 1, "no two operations on this file overlapped");
    assert.equal(count(probe.reads, absolute), 2, "both calls read the file, in sequence");
    assert.equal(count(probe.writes, absolute), 2, "both calls wrote it, in sequence");
  });

  test("two concurrent batch edits on disjoint files both land", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", "ALPHA\n");
    write(root, "beta.txt", "BETA\n");
    const probe = probeOf();
    const tool = recordingHarness(probe);

    await Promise.all([
      call(tool, { files: [{ path: "alpha.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] }] }, root),
      call(tool, { files: [{ path: "beta.txt", edits: [{ oldText: "BETA", newText: "beta" }] }] }, root),
    ]);

    assert.equal(read(root, "alpha.txt"), "alpha\n");
    assert.equal(read(root, "beta.txt"), "beta\n");
    assert.equal(count(probe.peak, join(root, "alpha.txt")), 1);
    assert.equal(count(probe.peak, join(root, "beta.txt")), 1);
  });
});

/* -------------------------------------------------------------------------- */
/* the prompt metadata the host does not inherit                              */
/* -------------------------------------------------------------------------- */

describe("edit prompt metadata", () => {
  test("the snippet names edit and the multifile call", () => {
    assert.match(EDIT_PROMPT_SNIPPET.toLowerCase(), /\bedit\b/);
    assert.match(EDIT_PROMPT_SNIPPET, /files/);
    assert.match(EDIT_PROMPT_SNIPPET, /several files in one call/);
    assert.equal(harness().promptSnippet, EDIT_PROMPT_SNIPPET, "the definition declares it, it is not inherited");
  });

  test("every guideline names edit and the host's own two rules are restated", () => {
    assert.ok(EDIT_PROMPT_GUIDELINES.length > 0 && EDIT_PROMPT_GUIDELINES.length <= 2, "at most two short bullets");
    for (const guideline of EDIT_PROMPT_GUIDELINES) {
      assert.match(guideline.toLowerCase(), /\bedit\b/, guideline);
    }
    assert.match(EDIT_PROMPT_GUIDELINES[0] ?? "", /several files: edit `files`/);
    assert.match(EDIT_PROMPT_GUIDELINES[0] ?? "", /not atomic/);
    assert.match(EDIT_PROMPT_GUIDELINES[0] ?? "", /Call edit directly/);
    assert.match(EDIT_PROMPT_GUIDELINES[0] ?? "", /unique match/);
    assert.match(EDIT_PROMPT_GUIDELINES[0] ?? "", /replace_all/);
    assert.match(EDIT_PROMPT_GUIDELINES[0] ?? "", /not python\/sed/);
    assert.match(EDIT_PROMPT_GUIDELINES[0] ?? "", /every occurrence/);
    assert.match(EDIT_PROMPT_GUIDELINES[0] ?? "", /Use `write` for a new whole file or full replacement; use `edit` for targeted changes\./);
    assert.match(EDIT_PROMPT_GUIDELINES[0] ?? "", /use `read` to re-read the file and retry fresh/);
    assert.deepEqual([...(harness().promptGuidelines ?? [])], [...EDIT_PROMPT_GUIDELINES]);
  });

  test("the guideline carries concrete single, batch and stale-retry forms (T2)", () => {
    const joined = EDIT_PROMPT_GUIDELINES.join("\n");
    for (const example of [
      "`edit({path,edits:[{oldText,newText}],replace_all:true})`",
      "`edit({files:[{path,edits:[…],replace_all:true}]})`",
      "put the flag beside `edits` (top level, or each `files[]` item), never inside `edits[]`",
      "Stale refusal (changed since read)",
      "use `read` to re-read the file and retry fresh",
    ]) {
      assert.ok(joined.includes(example), `guideline carries: ${example}`);
    }
  });

  test("nested replace_all inside edits[] is normalized for single and batch calls", async () => {
    const root = scratchRoot();
    write(root, "one.txt", "foo foo\n");
    write(root, "two.txt", "foo foo foo\n");
    const single = await call(
      harness(),
      { path: "one.txt", edits: [{ oldText: "foo", newText: "bar", replace_all: true } as never] },
      root,
    );
    assert.equal(single["isError"], undefined, textOf(single));
    assert.equal(read(root, "one.txt"), "bar bar\n");
    const batch = await call(
      harness(),
      { files: [{ path: "two.txt", edits: [{ oldText: "foo", newText: "baz", replace_all: true } as never] }] },
      root,
    );
    assert.equal(batch["isError"], undefined, textOf(batch));
    assert.equal(read(root, "two.txt"), "baz baz baz\n");
    assert.match(textOf(batch), /3 occurrence\(s\)/);
  });

  test("mixed, conflicting or non-boolean nested replace_all is refused without writing", async () => {
    const root = scratchRoot();
    write(root, "a.txt", "foo foo\n");
    const before = bytesOf(root, "a.txt");
    assert.equal(
      await rejection(
        harness(),
        { files: [{ path: "a.txt", edits: [{ oldText: "foo", newText: "bar", replace_all: true }, { oldText: "foo", newText: "baz", replace_all: false }] }] } as never,
        root,
      ),
      editBatchReplaceAllMixedMessage(1),
    );
    assert.equal(
      await rejection(
        harness(),
        { files: [{ path: "a.txt", replace_all: false, edits: [{ oldText: "foo", newText: "bar", replace_all: true }] }] } as never,
        root,
      ),
      editBatchReplaceAllConflictMessage(1),
    );
    assert.equal(
      await rejection(
        harness(),
        { path: "a.txt", replace_all: false, edits: [{ oldText: "foo", newText: "bar", replace_all: true }] } as never,
        root,
      ),
      EDIT_REPLACE_ALL_CONFLICT_MESSAGE,
    );
    assert.equal(
      await rejection(
        harness(),
        { path: "a.txt", replace_all: true, edits: [{ oldText: "foo", newText: "bar", replace_all: "yes" }] } as never,
        root,
      ),
      editNestedReplaceAllTypeMessage(0),
    );
    assert.equal(bytesOf(root, "a.txt").equals(before), true);
  });

  test("the guidelines state that the files are not applied atomically", () => {
    assert.match(EDIT_PROMPT_GUIDELINES.join("\n"), /not atomic/);
    assert.match(EDIT_PROMPT_GUIDELINES.join("\n"), /`files`/);
  });
});

/* -------------------------------------------------------------------------- */
/* replace_all: explicit literal opt-in, default unique-match unchanged      */
/* -------------------------------------------------------------------------- */

describe("replace_all replaces every literal occurrence, only when asked", () => {
  test("the schema admits top-level replace_all for the single-file form", () => {
    const ours = harness().parameters as never;
    assert.equal(Value.Check(ours, { path: "a.txt", edits: [{ oldText: "A", newText: "a" }], replace_all: true }), true);
    assert.equal(Value.Check(ours, { files: [{ path: "a.txt", edits: [{ oldText: "A", newText: "a" }], replace_all: true }] }), true);
  });

  test("replace_all: false keeps the host's unique-match refusal", async () => {
    const root = scratchRoot();
    write(root, "dup.txt", "foo foo\n");
    const before = bytesOf(root, "dup.txt");
    const message = await rejection(
      harness(),
      { path: "dup.txt", edits: [{ oldText: "foo", newText: "bar" }], replace_all: false },
      root,
    );
    assert.match(message, /occurrences/);
    assert.equal(bytesOf(root, "dup.txt").equals(before), true);
  });

  test("replace_all replaces all occurrences and reports the count", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", "foo foo\nfoo\n");
    const result = await call(
      harness(),
      { path: "sample.txt", edits: [{ oldText: "foo", newText: "bar" }], replace_all: true },
      root,
    );
    assert.equal(read(root, "sample.txt"), "bar bar\nbar\n");
    assert.equal(result["isError"], undefined, textOf(result));
    assert.match(textOf(result), /3 occurrence\(s\)/);
    const details = result["details"] as { readonly replaceAll?: boolean; readonly replacements?: readonly number[]; readonly occurrences?: number };
    assert.equal(details.replaceAll, true);
    assert.deepEqual(details.replacements, [3]);
    assert.equal(details.occurrences, 3);
  });

  test("replace_all edits match the original snapshot, not text created by an earlier edit", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", "foo bar foo\naaaa\naaa\n");
    const result = await call(
      harness(),
      {
        path: "sample.txt",
        replace_all: true,
        edits: [
          { oldText: "foo", newText: "bar" },
          { oldText: "bar", newText: "baz" },
          { oldText: "aa", newText: "b" },
        ],
      },
      root,
    );
    // foo->bar (2), the pre-existing bar only (1), and aa non-overlapping (3) on the same original.
    assert.equal(read(root, "sample.txt"), "bar baz bar\nbb\nba\n");
    const details = result["details"] as { readonly replacements?: readonly number[] };
    assert.deepEqual(details.replacements, [2, 1, 3]);
  });

  test("a later replace_all edit cannot match text introduced by an earlier edit", async () => {
    const root = scratchRoot();
    write(root, "created.txt", "foo\n");
    const before = bytesOf(root, "created.txt");
    const message = await rejection(
      harness(),
      {
        path: "created.txt",
        replace_all: true,
        edits: [
          { oldText: "foo", newText: "bar" },
          { oldText: "bar", newText: "baz" },
        ],
      },
      root,
    );
    assert.equal(message, editReplaceAllNotFoundMessage("created.txt", 1));
    assert.equal(bytesOf(root, "created.txt").equals(before), true, "a refused second edit leaves the first unwritten");
  });

  test("overlapping replace_all edits refuse before writing", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", "foo foo\n");
    const before = bytesOf(root, "sample.txt");
    const message = await rejection(
      harness(),
      {
        path: "sample.txt",
        replace_all: true,
        edits: [
          { oldText: "foo", newText: "bar" },
          { oldText: "foo foo", newText: "baz" },
        ],
      },
      root,
    );
    assert.match(message, /overlaps another replacement range/i);
    assert.equal(bytesOf(root, "sample.txt").equals(before), true);
  });

  test("replace_all rechecks the bytes inside the queue before writing", async () => {
    const root = scratchRoot();
    write(root, "changed.txt", "foo foo\n");
    const before = bytesOf(root, "changed.txt");
    const reads = [Buffer.from("foo foo\n", "utf8"), Buffer.from("external writer\n", "utf8")];
    let writeCalls = 0;
    const tool = harness({
      replaceAllFileIo: {
        readFile: async () => reads.shift() ?? Buffer.from("unexpected third read", "utf8"),
        writeFile: async () => {
          writeCalls += 1;
        },
      },
    } as EditReplacementDeps);
    const message = await rejection(
      tool,
      { path: "changed.txt", edits: [{ oldText: "foo", newText: "bar" }], replace_all: true },
      root,
    );
    assert.match(message, /changed.*nothing was changed/i);
    assert.equal(writeCalls, 0, "the external change was not overwritten");
    assert.equal(bytesOf(root, "changed.txt").equals(before), true);
  });

  test("zero occurrences refuses, names it, and leaves the bytes unchanged", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", SAMPLE);
    const before = bytesOf(root, "sample.txt");
    const message = await rejection(
      harness(),
      { path: "sample.txt", edits: [{ oldText: "NOT_THERE", newText: "x" }], replace_all: true },
      root,
    );
    assert.equal(message, editReplaceAllNotFoundMessage("sample.txt", 0));
    assert.match(message, /0 occurrences/);
    assert.equal(bytesOf(root, "sample.txt").equals(before), true);
  });

  test("a later edit with zero occurrences writes nothing, not even the first edit", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", "foo foo\n");
    const before = bytesOf(root, "sample.txt");
    const message = await rejection(
      harness(),
      {
        path: "sample.txt",
        replace_all: true,
        edits: [
          { oldText: "foo", newText: "bar" },
          { oldText: "NOPE", newText: "x" },
        ],
      },
      root,
    );
    assert.equal(message, editReplaceAllNotFoundMessage("sample.txt", 1));
    assert.equal(bytesOf(root, "sample.txt").equals(before), true);
  });

  test("empty oldText and identical old/new refuse without writing", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", "foo foo\n");
    const before = bytesOf(root, "sample.txt");
    assert.equal(
      await rejection(harness(), { path: "sample.txt", edits: [{ oldText: "", newText: "x" }], replace_all: true }, root),
      editReplaceAllEmptyMessage("sample.txt", 0),
    );
    assert.equal(
      await rejection(harness(), { path: "sample.txt", edits: [{ oldText: "foo", newText: "foo" }], replace_all: true }, root),
      editReplaceAllIdenticalMessage("sample.txt", 0),
    );
    assert.equal(
      await rejection(harness(), { path: "sample.txt", edits: [], replace_all: true }, root),
      EDIT_REPLACE_ALL_EDITS_MESSAGE,
    );
    assert.equal(bytesOf(root, "sample.txt").equals(before), true);
  });

  test("a missing file refuses under replace_all", async () => {
    const root = scratchRoot();
    const message = await rejection(
      harness(),
      { path: "missing.txt", edits: [{ oldText: "foo", newText: "bar" }], replace_all: true },
      root,
    );
    assert.match(message, /^Could not edit file: missing\.txt\./);
  });

  test("top-level replace_all combined with files is refused by name", async () => {
    const root = scratchRoot();
    write(root, "a.txt", "foo foo\n");
    const before = bytesOf(root, "a.txt");
    const params = {
      files: [{ path: "a.txt", edits: [{ oldText: "foo", newText: "bar" }] }],
      replace_all: true,
    } as EditReplacementInput;
    assert.equal(await rejection(harness(), params, root), EDIT_REPLACE_ALL_AND_FILES_MESSAGE);
    assert.equal(await rejection(harness(), { ...params, replace_all: false }, root), EDIT_REPLACE_ALL_AND_FILES_MESSAGE);
    assert.equal(bytesOf(root, "a.txt").equals(before), true);
    assert.equal(await rejection(harness(), { replace_all: true } as EditReplacementInput, root), EDIT_BATCH_REQUIRED_MESSAGE);
  });

  test("a batch mixes replace_all and host-delegate items, per file", async () => {
    const root = scratchRoot();
    write(root, "all.txt", "foo foo foo\n");
    write(root, "one.txt", "ONE\n");
    write(root, "dup.txt", "foo foo\n");
    const dupBefore = bytesOf(root, "dup.txt");
    const result = await call(
      harness(),
      {
        files: [
          { path: "all.txt", edits: [{ oldText: "foo", newText: "bar" }], replace_all: true },
          { path: "one.txt", edits: [{ oldText: "ONE", newText: "one" }] },
          { path: "dup.txt", edits: [{ oldText: "foo", newText: "bar" }] },
        ],
      },
      root,
    );
    assert.equal(read(root, "all.txt"), "bar bar bar\n");
    assert.equal(read(root, "one.txt"), "one\n");
    assert.equal(bytesOf(root, "dup.txt").equals(dupBefore), true, "the non-replace_all duplicate stayed refused");
    const text = textOf(result);
    assert.match(text, /\[edit 1\/3: all\.txt — .*3 occurrence\(s\)/);
    assert.match(text, /\[edit 2\/3: one\.txt — edited 1 block\(s\)\]/);
    assert.match(text, /\[edit 3\/3: dup\.txt — refused or failed:/);
    assert.equal(result["isError"], true);
    const details = result["details"] as {
      readonly files: readonly { readonly path: string; readonly status: string; readonly replaced?: number; readonly replacements?: readonly number[] }[];
    };
    assert.deepEqual(details.files.map((f) => f.status), ["edited", "edited", "error"]);
    assert.deepEqual(details.files[0]?.replacements, [3]);
    assert.equal(details.files[0]?.replaced, 3);
    assert.equal(details.files[1]?.replaced, 1);
  });

  test("a batch file under replace_all with zero occurrences fails only that file", async () => {
    const root = scratchRoot();
    write(root, "a.txt", "foo\n");
    write(root, "b.txt", "bar\n");
    const bBefore = bytesOf(root, "b.txt");
    const result = await call(
      harness(),
      {
        files: [
          { path: "a.txt", edits: [{ oldText: "foo", newText: "FOO" }], replace_all: true },
          { path: "b.txt", edits: [{ oldText: "NOPE", newText: "x" }], replace_all: true },
        ],
      },
      root,
    );
    assert.equal(read(root, "a.txt"), "FOO\n");
    assert.equal(bytesOf(root, "b.txt").equals(bBefore), true);
    assert.ok(textOf(result).includes(editReplaceAllNotFoundMessage("b.txt", 0)), textOf(result));
    assert.equal(result["isError"], true);
  });

  test("BOM and CRLF survive a replace_all, including a multi-line literal", async () => {
    const root = scratchRoot();
    write(root, "crlf.txt", "\uFEFFfoo\r\nfoo\r\n");
    await call(harness(), { path: "crlf.txt", edits: [{ oldText: "foo", newText: "bar" }], replace_all: true }, root);
    assert.equal(read(root, "crlf.txt"), "\uFEFFbar\r\nbar\r\n");
    const result = await call(
      harness(),
      { path: "crlf.txt", edits: [{ oldText: "bar\nbar", newText: "baz\nbaz" }], replace_all: true },
      root,
    );
    assert.equal(read(root, "crlf.txt"), "\uFEFFbaz\r\nbaz\r\n");
    assert.deepEqual((result["details"] as { replacements?: readonly number[] }).replacements, [1]);
  });

  test("replace_all refuses invalid UTF-8 without writing, preserving the exact bytes", async () => {
    const root = scratchRoot();
    const cases: Array<{ name: string; bytes: Buffer }> = [
      {
        name: "bad.txt",
        bytes: Buffer.concat([Buffer.from("foo ", "utf8"), Buffer.from([0xff]), Buffer.from(" foo\n", "utf8")]),
      },
      {
        name: "bom-crlf.txt",
        bytes: Buffer.concat([
          Buffer.from([0xef, 0xbb, 0xbf]),
          Buffer.from("foo\r\n", "utf8"),
          Buffer.from([0x80]),
          Buffer.from("foo\r\n", "utf8"),
        ]),
      },
    ];
    for (const { name, bytes } of cases) {
      writeFileSync(join(root, name), bytes);
      let writeCalls = 0;
      const tool = harness({
        replaceAllFileIo: {
          readFile: async (path) => await fsReadFile(path),
          writeFile: async (path, content, encoding) => {
            writeCalls += 1;
            await fsWriteFile(path, content, encoding);
          },
        },
      } as EditReplacementDeps);
      const message = await rejection(
        tool,
        { path: name, edits: [{ oldText: "foo", newText: "bar" }], replace_all: true },
        root,
      );
      assert.equal(message, `edit: replace_all file is not valid UTF-8 in ${name}; nothing was changed.`);
      assert.equal(writeCalls, 0, `${name}: no write happened`);
      assert.equal(bytesOf(root, name).equals(bytes), true, `${name}: exact input bytes preserved`);
    }
    // The batch replace_all item shares the same queue path and must refuse the same way.
    const batchBytes = Buffer.concat([Buffer.from("foo ", "utf8"), Buffer.from([0xff]), Buffer.from(" foo\n", "utf8")]);
    writeFileSync(join(root, "batch.txt"), batchBytes);
    let batchWrites = 0;
    const batchTool = harness({
      replaceAllFileIo: {
        readFile: async (path) => await fsReadFile(path),
        writeFile: async (path, content, encoding) => {
          batchWrites += 1;
          await fsWriteFile(path, content, encoding);
        },
      },
    } as EditReplacementDeps);
    const batchResult = await call(
      batchTool,
      { files: [{ path: "batch.txt", edits: [{ oldText: "foo", newText: "bar" }], replace_all: true }] },
      root,
    );
    assert.equal(batchResult["isError"], true, textOf(batchResult));
    assert.ok(
      textOf(batchResult).includes("edit: replace_all file is not valid UTF-8 in batch.txt; nothing was changed."),
      textOf(batchResult),
    );
    assert.equal(batchWrites, 0, "batch.txt: no write happened");
    assert.equal(bytesOf(root, "batch.txt").equals(batchBytes), true, "batch.txt: exact input bytes preserved");
  });

  test("two concurrent replace_all calls on one file both land through the queue", async () => {
    const root = scratchRoot();
    write(root, "race.txt", "ONE ONE\nTWO TWO\n");
    const tool = harness();
    const [first, second] = await Promise.all([
      call(tool, { path: "race.txt", edits: [{ oldText: "ONE", newText: "one" }], replace_all: true }, root),
      call(tool, { path: "race.txt", edits: [{ oldText: "TWO", newText: "two" }], replace_all: true }, root),
    ]);
    assert.equal(read(root, "race.txt"), "one one\ntwo two\n");
    assert.equal(first["isError"], undefined);
    assert.equal(second["isError"], undefined);
  });
});

describe("stale edit guard (T1): internal read snapshots, no model-visible hash", () => {
  function seeded(rootDir: string, relativePath: string, content: string): ReadSnapshots {
    write(rootDir, relativePath, content);
    const snapshots = createReadSnapshots();
    snapshots.record(relativePath, Buffer.from(content, "utf8"), rootDir);
    return snapshots;
  }

  test("single native edit refuses a stale file with the exact message and writes nothing; digest absent", async () => {
    const root = scratchRoot();
    const snapshots = seeded(root, "alpha.txt", SAMPLE);
    write(root, "alpha.txt", "ALPHA\nBETA-CHANGED\nGAMMA\n");
    const before = bytesOf(root, "alpha.txt");
    const tool = harness({ snapshots });
    const message = await rejection(tool, { path: "alpha.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] }, root);
    assert.equal(message, readSnapshotStaleMessage("alpha.txt"));
    assert.equal(bytesOf(root, "alpha.txt").equals(before), true);
    assert.equal(/[0-9a-f]{64}/.test(message), false);
    assert.equal(/[0-9a-f]{64}/.test(JSON.stringify(tool.parameters)), false);
  });

  test("no snapshot fails open to native behaviour; a fresh snapshot allows the edit and refreshes it", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", SAMPLE);
    const snapshots = createReadSnapshots();
    const tool = harness({ snapshots });
    const result = await call(tool, { path: "alpha.txt", edits: [{ oldText: "BETA", newText: "beta" }] }, root);
    assert.equal(result["isError"], undefined);
    assert.equal(read(root, "alpha.txt"), "ALPHA\nbeta\nGAMMA\n");
    // Refreshed: a later external change is now stale against the post-edit bytes.
    assert.equal(snapshots.lookup("alpha.txt", root), digest(root, "alpha.txt"));
    write(root, "alpha.txt", "ALPHA\nbeta\nGAMMA external\n");
    const message = await rejection(tool, { path: "alpha.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] }, root);
    assert.equal(message, readSnapshotStaleMessage("alpha.txt"));
  });

  test("batch: a stale file is refused per-file while other files still apply (partial semantics preserved)", async () => {
    const root = scratchRoot();
    const snapshots = seeded(root, "a.txt", "foo a\n");
    write(root, "b.txt", "foo b\n");
    snapshots.record("b.txt", Buffer.from("foo b\n"), root);
    write(root, "a.txt", "foo a external\n");
    const tool = harness({ snapshots });
    const result = await call(
      tool,
      {
        files: [
          { path: "a.txt", edits: [{ oldText: "foo", newText: "bar" }] },
          { path: "b.txt", edits: [{ oldText: "foo", newText: "bar" }] },
        ],
      },
      root,
    );
    assert.equal(result["isError"], true, textOf(result));
    assert.ok(textOf(result).includes(readSnapshotStaleMessage("a.txt")), textOf(result));
    assert.equal(read(root, "a.txt"), "foo a external\n", "stale file unchanged");
    assert.equal(read(root, "b.txt"), "bar b\n", "fresh file applied");
    const details = result["details"] as { files: Array<{ path: string; status: string; error?: string }>; edited: number; failed: number };
    assert.equal(details.edited, 1);
    assert.equal(details.failed, 1);
    assert.equal(details.files[1]?.status, "edited");
    assert.equal(snapshots.lookup("b.txt", root), digest(root, "b.txt"), "edited batch file refreshed");
  });

  test("replace_all: stale guard fires inside the queue before any write, single and batch", async () => {
    for (const batch of [false, true]) {
      const root = scratchRoot();
      const snapshots = seeded(root, "alpha.txt", "foo foo\n");
      write(root, "alpha.txt", "foo foo external\n");
      let writes = 0;
      const tool = harness({
        snapshots,
        replaceAllFileIo: {
          readFile: async (p) => await fsReadFile(p),
          writeFile: async (p, c, e) => { writes += 1; await fsWriteFile(p, c, e); },
        },
      });
      if (!batch) {
        const message = await rejection(tool, { path: "alpha.txt", edits: [{ oldText: "foo", newText: "bar" }], replace_all: true }, root);
        assert.equal(message, readSnapshotStaleMessage("alpha.txt"));
      } else {
        const result = await call(tool, { files: [{ path: "alpha.txt", edits: [{ oldText: "foo", newText: "bar" }], replace_all: true }] }, root);
        assert.equal(result["isError"], true, textOf(result));
        assert.ok(textOf(result).includes(readSnapshotStaleMessage("alpha.txt")), textOf(result));
      }
      assert.equal(writes, 0);
      assert.equal(read(root, "alpha.txt"), "foo foo external\n");
    }
  });

  test("replace_all success refreshes the snapshot from the final bytes", async () => {
    const root = scratchRoot();
    const snapshots = seeded(root, "alpha.txt", "foo foo\n");
    const tool = harness({ snapshots });
    const result = await call(tool, { path: "alpha.txt", edits: [{ oldText: "foo", newText: "bar" }], replace_all: true }, root);
    assert.equal(result["isError"], undefined, textOf(result));
    assert.equal(read(root, "alpha.txt"), "bar bar\n");
    assert.equal(snapshots.lookup("alpha.txt", root), digest(root, "alpha.txt"));
  });

  test("without a registry the schema and results are unchanged (no digest anywhere)", async () => {
    const root = scratchRoot();
    write(root, "alpha.txt", SAMPLE);
    const tool = harness();
    const result = await call(tool, { path: "alpha.txt", edits: [{ oldText: "BETA", newText: "beta" }] }, root);
    assert.equal(/[0-9a-f]{64}/.test(JSON.stringify(result)), false);
    assert.equal(/[0-9a-f]{64}/.test(JSON.stringify(tool.parameters)), false);
  });
});

/* -------------------------------------------------------------------------- */
/* range: single-file 1-based inclusive line replacement                     */
/* -------------------------------------------------------------------------- */

describe("range replaces selected lines only, lexically", () => {
  const RANGE_AND_EDITS = 'edit: "range" and "edits" are mutually exclusive; pass "range", "path" and "newText" alone for a range edit.';
  const RANGE_AND_FILES = 'edit: "range" and "files" are mutually exclusive; pass "range", "path" and "newText" alone for a range edit.';
  const RANGE_AND_REPLACE_ALL = 'edit: "range" and "replace_all" are mutually exclusive; pass "range", "path" and "newText" alone for a range edit.';
  const RANGE_REQUIRES_NEWTEXT = 'edit: "range" requires a string "newText" (use "" to delete the selected lines).';
  const RANGE_REQUIRES_PATH = 'edit: "range" requires a non-empty "path".';
  const NEWTEXT_REQUIRES_RANGE = 'edit: "newText" requires a "range" with "startLine" and "endLine".';
  const RANGE_SHAPE = 'edit: "range" must be an object with integer "startLine" and "endLine".';
  const RANGE_BOUNDS = 'edit: "range" startLine and endLine must be integers >= 1 with startLine <= endLine.';

  test("the schema admits the range form and refuses non-integer lines", () => {
    const ours = harness().parameters as never;
    assert.equal(Value.Check(ours, { path: "a.txt", range: { startLine: 1, endLine: 2 }, newText: "x" }), true);
    assert.equal(Value.Check(ours, { path: "a.txt", range: { startLine: 1.5, endLine: 2 }, newText: "x" }), false);
    assert.equal(Value.Check(ours, { path: "a.txt", range: { startLine: 0, endLine: 2 }, newText: "x" }), false);
  });

  test("LF: one line and several lines, multi-line newText, details carry range and no digest", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", SAMPLE);
    const tool = harness();
    const result = await call(tool, { path: "sample.txt", range: { startLine: 2, endLine: 2 }, newText: "beta" }, root);
    assert.equal(read(root, "sample.txt"), "ALPHA\nbeta\nGAMMA\n");
    assert.equal(textOf(result), "Successfully edited lines 2-2 in sample.txt.");
    assert.deepEqual(result["details"], { range: { startLine: 2, endLine: 2 }, replacedLines: 1 });
    assert.equal(/[0-9a-f]{64}/.test(JSON.stringify(result)), false);
    const multi = await call(tool, { path: "sample.txt", range: { startLine: 1, endLine: 2 }, newText: "one\ntwo\nthree" }, root);
    assert.equal(read(root, "sample.txt"), "one\ntwo\nthree\nGAMMA\n");
    assert.deepEqual(multi["details"], { range: { startLine: 1, endLine: 2 }, replacedLines: 2 });
  });

  test("CRLF: separators normalize to CRLF and a terminated range keeps its terminator", async () => {
    const root = scratchRoot();
    write(root, "crlf.txt", "a\r\nb\r\nc\r\n");
    await call(harness(), { path: "crlf.txt", range: { startLine: 2, endLine: 2 }, newText: "B1\nB2\r\nB3" }, root);
    assert.equal(read(root, "crlf.txt"), "a\r\nB1\r\nB2\r\nB3\r\nc\r\n");
    // A trailing separator in newText does not double the range terminator.
    await call(harness(), { path: "crlf.txt", range: { startLine: 2, endLine: 4 }, newText: "B\n" }, root);
    assert.equal(read(root, "crlf.txt"), "a\r\nB\r\nc\r\n");
  });

  test("exact bytes outside the range survive mixed endings; BOM and Unicode/CJK survive", async () => {
    const root = scratchRoot();
    writeFileSync(join(root, "mixed.txt"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("a\r\n\u65e5\u672c\u8a9e\nc\r\nd\n", "utf8")]));
    await call(harness(), { path: "mixed.txt", range: { startLine: 2, endLine: 2 }, newText: "\u4e2d\u6587" }, root);
    const expected = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("a\r\n\u4e2d\u6587\nc\r\nd\n", "utf8")]);
    assert.equal(bytesOf(root, "mixed.txt").equals(expected), true);
    await call(harness(), { path: "mixed.txt", range: { startLine: 1, endLine: 1 }, newText: "\u00e9" }, root);
    const expected2 = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("\u00e9\r\n\u4e2d\u6587\nc\r\nd\n", "utf8")]);
    assert.equal(bytesOf(root, "mixed.txt").equals(expected2), true);
  });

  test("whole file 1..N and deleting a range removes its terminators", async () => {
    const root = scratchRoot();
    write(root, "all.txt", "a\nb\n");
    await call(harness(), { path: "all.txt", range: { startLine: 1, endLine: 2 }, newText: "only" }, root);
    assert.equal(read(root, "all.txt"), "only\n");
    write(root, "del.txt", "a\nb\nc\nd\n");
    await call(harness(), { path: "del.txt", range: { startLine: 2, endLine: 3 }, newText: "" }, root);
    assert.equal(read(root, "del.txt"), "a\nd\n", "deleting removes the selected bytes including their terminators");
    write(root, "delall.txt", "a\nb\n");
    await call(harness(), { path: "delall.txt", range: { startLine: 1, endLine: 2 }, newText: "" }, root);
    assert.equal(read(root, "delall.txt"), "");
  });

  test("the final unterminated line gets no added terminator and LF separators", async () => {
    const root = scratchRoot();
    write(root, "tail.txt", "a\r\nb");
    await call(harness(), { path: "tail.txt", range: { startLine: 2, endLine: 2 }, newText: "x\r\ny" }, root);
    assert.equal(read(root, "tail.txt"), "a\r\nx\ny");
    write(root, "tail2.txt", "a\nb");
    await call(harness(), { path: "tail2.txt", range: { startLine: 1, endLine: 2 }, newText: "z\n" }, root);
    assert.equal(read(root, "tail2.txt"), "z", "one trailing separator is the line ending the range did not have");
  });

  test("no-op refuses without writing; out-of-range refuses by name", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", SAMPLE);
    const before = bytesOf(root, "sample.txt");
    let writes = 0;
    const tool = harness({ replaceAllFileIo: { readFile: async (p) => await fsReadFile(p), writeFile: async (p, c, e) => { writes += 1; await fsWriteFile(p, c, e); } } });
    assert.equal(
      await rejection(tool, { path: "sample.txt", range: { startLine: 2, endLine: 2 }, newText: "BETA" }, root),
      "edit: range produced no change in sample.txt; check that newText differs from the selected lines; nothing was changed.",
    );
    assert.equal(
      await rejection(tool, { path: "sample.txt", range: { startLine: 4, endLine: 4 }, newText: "x" }, root),
      "edit: range 4-4 is out of range for sample.txt (3 line(s)); use `read` to re-read the file and retry within 1..3; nothing was changed.",
    );
    assert.equal(writes, 0);
    assert.equal(bytesOf(root, "sample.txt").equals(before), true);
  });

  test("malformed and mixed range forms refuse before any IO", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", SAMPLE);
    const before = bytesOf(root, "sample.txt");
    let reads = 0;
    let writes = 0;
    const tool = harness({ replaceAllFileIo: { readFile: async (p) => { reads += 1; return await fsReadFile(p); }, writeFile: async (p, c, e) => { writes += 1; await fsWriteFile(p, c, e); } } });
    const edit = [{ oldText: "ALPHA", newText: "alpha" }];
    const cases: Array<[string, EditReplacementInput, string]> = [
      ["zero", { path: "sample.txt", range: { startLine: 0, endLine: 1 }, newText: "x" }, RANGE_BOUNDS],
      ["reversed", { path: "sample.txt", range: { startLine: 3, endLine: 2 }, newText: "x" }, RANGE_BOUNDS],
      ["non-integer", { path: "sample.txt", range: { startLine: 1.5, endLine: 2 }, newText: "x" }, RANGE_BOUNDS],
      ["negative", { path: "sample.txt", range: { startLine: -1, endLine: 2 }, newText: "x" }, RANGE_BOUNDS],
      ["range not object", { path: "sample.txt", range: "1-2", newText: "x" } as unknown as EditReplacementInput, RANGE_SHAPE],
      ["range missing endLine", { path: "sample.txt", range: { startLine: 1 }, newText: "x" } as unknown as EditReplacementInput, RANGE_SHAPE],
      ["range unknown key", { path: "sample.txt", range: { startLine: 1, endLine: 1, extra: 1 }, newText: "x" } as unknown as EditReplacementInput, 'edit: "range" has unknown field "extra"; pass only "startLine" and "endLine".'],
      ["missing path", { range: { startLine: 1, endLine: 1 }, newText: "x" }, RANGE_REQUIRES_PATH],
      ["missing newText", { path: "sample.txt", range: { startLine: 1, endLine: 1 } }, RANGE_REQUIRES_NEWTEXT],
      ["non-string newText", { path: "sample.txt", range: { startLine: 1, endLine: 1 }, newText: 7 } as unknown as EditReplacementInput, RANGE_REQUIRES_NEWTEXT],
      ["newText without range", { path: "sample.txt", newText: "x" }, NEWTEXT_REQUIRES_RANGE],
      ["mixed edits", { path: "sample.txt", range: { startLine: 1, endLine: 1 }, newText: "x", edits: edit }, RANGE_AND_EDITS],
      ["mixed files", { path: "sample.txt", range: { startLine: 1, endLine: 1 }, newText: "x", files: [{ path: "sample.txt", edits: edit }] }, RANGE_AND_FILES],
      ["mixed replace_all true", { path: "sample.txt", range: { startLine: 1, endLine: 1 }, newText: "x", replace_all: true }, RANGE_AND_REPLACE_ALL],
      ["mixed replace_all false", { path: "sample.txt", range: { startLine: 1, endLine: 1 }, newText: "x", replace_all: false }, RANGE_AND_REPLACE_ALL],
      ["unknown top-level field", { path: "sample.txt", range: { startLine: 1, endLine: 1 }, newText: "x", bogus: 1 } as unknown as EditReplacementInput, 'edit: unknown field "bogus" beside "range"; pass only "path", "range" and "newText".'],
      ["legacy oldText beside range", { path: "sample.txt", range: { startLine: 1, endLine: 1 }, newText: "x", oldText: "ALPHA" } as unknown as EditReplacementInput, 'edit: unknown field "oldText" beside "range"; pass only "path", "range" and "newText".'],
    ];
    for (const [label, params, expected] of cases) {
      assert.equal(await rejection(tool, params, root), expected, label);
      assert.equal(bytesOf(root, "sample.txt").equals(before), true, `${label} left bytes unchanged`);
    }
    assert.equal(reads, 0, "no refused call reached IO");
    assert.equal(writes, 0);
  });

  test("invalid UTF-8 refuses without writing and keeps exact bytes; missing file refuses", async () => {
    const root = scratchRoot();
    const bad = Buffer.concat([Buffer.from("a\n", "utf8"), Buffer.from([0xff]), Buffer.from("b\n", "utf8")]);
    writeFileSync(join(root, "bad.txt"), bad);
    let writes = 0;
    const tool = harness({ replaceAllFileIo: { readFile: async (p) => await fsReadFile(p), writeFile: async (p, c, e) => { writes += 1; await fsWriteFile(p, c, e); } } });
    assert.equal(
      await rejection(tool, { path: "bad.txt", range: { startLine: 1, endLine: 1 }, newText: "x" }, root),
      "edit: range file is not valid UTF-8 in bad.txt; nothing was changed.",
    );
    assert.equal(writes, 0);
    assert.equal(bytesOf(root, "bad.txt").equals(bad), true);
    assert.match(await rejection(harness(), { path: "missing.txt", range: { startLine: 1, endLine: 1 }, newText: "x" }, root), /^Could not edit file: missing\.txt\./);
  });

  test("unpaired surrogates in newText refuse before IO; a paired astral character still writes", async () => {
    const root = scratchRoot();
    write(root, "sample.txt", SAMPLE);
    const before = bytesOf(root, "sample.txt");
    const beforeHash = digest(root, "sample.txt");
    let reads = 0;
    let writes = 0;
    const tool = harness({ replaceAllFileIo: { readFile: async (p) => { reads += 1; return await fsReadFile(p); }, writeFile: async (p, c, e) => { writes += 1; await fsWriteFile(p, c, e); } } });
    const expected = 'edit: "newText" contains an unpaired surrogate and is not well-formed UTF-16; pass valid text instead.';
    for (const [label, newText] of [["lone high", "\ud800"], ["lone low", "\udc00"], ["multi-line", "ok\n\ud800tail"], ["paired then lone", "\ud83d\ude00\ud800"]] as const) {
      assert.equal(
        await rejection(tool, { path: "sample.txt", range: { startLine: 1, endLine: 1 }, newText }, root),
        expected,
        label,
      );
      assert.equal(bytesOf(root, "sample.txt").equals(before), true, `${label} left bytes unchanged`);
      assert.equal(digest(root, "sample.txt"), beforeHash, `${label} left digest unchanged`);
    }
    assert.equal(reads, 0, "surrogate refusals happen before any IO");
    assert.equal(writes, 0);
    // A well-formed astral pair is valid text and writes its exact UTF-8 bytes.
    await call(harness(), { path: "sample.txt", range: { startLine: 1, endLine: 1 }, newText: "\ud83d\ude00" }, root);
    assert.equal(bytesOf(root, "sample.txt").equals(Buffer.from("\ud83d\ude00\nBETA\nGAMMA\n", "utf8")), true);
  });

  test("prepareArguments bypasses the legacy oldText rewrite only for range calls", () => {
    const tool = harness();
    assert.equal(typeof tool.prepareArguments, "function");
    const prepare = tool.prepareArguments as (args: unknown) => Record<string, unknown>;
    // With `range`, the raw arguments reach range validation untouched: no synthetic `edits`
    // is built from a legacy `oldText`/`newText` pair, so the unknown-field refusal names it.
    const rangeCall = { path: "sample.txt", range: { startLine: 1, endLine: 1 }, newText: "must not write", oldText: "ALPHA" };
    assert.deepEqual(prepare(rangeCall), rangeCall);
    assert.equal("edits" in (prepare({ ...rangeCall }) as Record<string, unknown>), false);
    // Without `range`, the host's legacy mapping is byte-identical to the native definition.
    const legacy = { path: "sample.txt", oldText: "ALPHA", newText: "alpha" };
    assert.deepEqual(prepare({ ...legacy }), { path: "sample.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] });
    assert.deepEqual(prepare(legacy), prepare({ ...legacy }));
    // The host's other preparation (edits sent as a JSON string) is likewise preserved.
    assert.deepEqual(
      prepare({ path: "sample.txt", edits: '[{"oldText":"ALPHA","newText":"alpha"}]' }),
      { path: "sample.txt", edits: [{ oldText: "ALPHA", newText: "alpha" }] },
    );
    // And it is the host's own function doing that work: same output as the native definition.
    const theirs = native(process.cwd()).prepareArguments as (args: unknown) => unknown;
    assert.deepEqual(prepare({ ...legacy }), theirs({ ...legacy }));
  });

  test("an external byte change between read and write refuses without writing", async () => {
    const root = scratchRoot();
    write(root, "changed.txt", "a\nb\n");
    const before = bytesOf(root, "changed.txt");
    const reads = [Buffer.from("a\nb\n", "utf8"), Buffer.from("external\n", "utf8")];
    let writes = 0;
    const tool = harness({ replaceAllFileIo: { readFile: async () => reads.shift() ?? Buffer.from("third\n", "utf8"), writeFile: async () => { writes += 1; } } });
    assert.equal(
      await rejection(tool, { path: "changed.txt", range: { startLine: 1, endLine: 1 }, newText: "x" }, root),
      "edit: range file changed after it was read in changed.txt; use `read` to re-read the file and retry fresh; nothing was changed.",
    );
    assert.equal(writes, 0);
    assert.equal(bytesOf(root, "changed.txt").equals(before), true);
  });

  test("stale snapshot refuses inside the queue; success refreshes; no snapshot fails open", async () => {
    const root = scratchRoot();
    const snapshots = createReadSnapshots();
    write(root, "alpha.txt", "a\nb\n");
    snapshots.record("alpha.txt", Buffer.from("a\nb\n"), root);
    write(root, "alpha.txt", "a\nchanged\n");
    let writes = 0;
    const staleTool = harness({ snapshots, replaceAllFileIo: { readFile: async (p) => await fsReadFile(p), writeFile: async (p, c, e) => { writes += 1; await fsWriteFile(p, c, e); } } });
    assert.equal(await rejection(staleTool, { path: "alpha.txt", range: { startLine: 1, endLine: 1 }, newText: "x" }, root), readSnapshotStaleMessage("alpha.txt"));
    assert.equal(writes, 0);
    assert.equal(read(root, "alpha.txt"), "a\nchanged\n");
    // Fresh snapshot: the edit lands and the snapshot now matches the final bytes.
    const fresh = createReadSnapshots();
    write(root, "beta.txt", "a\nb\n");
    fresh.record("beta.txt", Buffer.from("a\nb\n"), root);
    await call(harness({ snapshots: fresh }), { path: "beta.txt", range: { startLine: 2, endLine: 2 }, newText: "B" }, root);
    assert.equal(read(root, "beta.txt"), "a\nB\n");
    assert.equal(fresh.lookup("beta.txt", root), digest(root, "beta.txt"));
    // No snapshot at all: fail-open, and the successful edit arms the registry.
    const bare = createReadSnapshots();
    write(root, "gamma.txt", "a\nb\n");
    await call(harness({ snapshots: bare }), { path: "gamma.txt", range: { startLine: 1, endLine: 1 }, newText: "A" }, root);
    assert.equal(bare.lookup("gamma.txt", root), digest(root, "gamma.txt"));
  });

  test("an over-cap result forgets the snapshot instead of recording it; an empty file has no lines", async () => {
    const root = scratchRoot();
    const snapshots = createReadSnapshots();
    const big = "x\n".repeat(1_100_000); // 2.2 MB, past the 2 MiB snapshot cap
    write(root, "big.txt", big);
    snapshots.record("big.txt", Buffer.from(big, "utf8"), root);
    assert.equal(snapshots.lookup("big.txt", root), undefined, "over-cap recording is skipped");
    await call(harness({ snapshots }), { path: "big.txt", range: { startLine: 1, endLine: 1 }, newText: "y" }, root);
    assert.equal(read(root, "big.txt").startsWith("y\n"), true);
    assert.equal(snapshots.lookup("big.txt", root), undefined, "the refresh of an over-cap file forgets, never throws");
    write(root, "empty.txt", "");
    assert.equal(
      await rejection(harness(), { path: "empty.txt", range: { startLine: 1, endLine: 1 }, newText: "x" }, root),
      "edit: range 1-1 is out of range for empty.txt (0 line(s)); use `read` to re-read the file (it has no lines to retry); nothing was changed.",
    );
  });

  test("two concurrent range edits on one file both land through the queue", async () => {
    const root = scratchRoot();
    write(root, "race.txt", "ONE\nTWO\n");
    const tool = harness();
    const [first, second] = await Promise.all([
      call(tool, { path: "race.txt", range: { startLine: 1, endLine: 1 }, newText: "one" }, root),
      call(tool, { path: "race.txt", range: { startLine: 2, endLine: 2 }, newText: "two" }, root),
    ]);
    assert.equal(read(root, "race.txt"), "one\ntwo\n");
    assert.equal(first["isError"], undefined);
    assert.equal(second["isError"], undefined);
  });
});

/* -------------------------------------------------------------------------- */
/* symbol: single-file definition-range replacement (T2)                      */
/* -------------------------------------------------------------------------- */

describe("symbol replaces the verified definition range only", () => {
  const CODE_LINES = [
    "// header",
    "export function target(): number {",
    "  return 1;",
    "}",
    "",
    "export function other(): number {",
    "  return 2;",
    "}",
    "",
  ];
  const CODE = CODE_LINES.join("\n");

  function symbolOutcomeFor(content: string, relativePath: string, name: string, startLine: number, endLine: number): EvidenceOutcome {
    const contentHash = createHash("sha256").update(Buffer.from(content, "utf8")).digest("hex");
    return {
      status: "ok",
      value: {
        items: [
          {
            id: `codegraph:${relativePath}:${name}`,
            kind: "symbol",
            provenance: { provider: "codegraph", operation: "query --json", revision: "codegraph/1" },
            confidence: "verified",
            freshness: "current",
            refs: [{ workspaceId: "workspace-1", relativePath, contentHash, startLine, endLine, symbol: name }],
            name,
            symbolKind: "function",
          },
        ],
        completeness: "complete-within-scope",
        unresolved: [],
        limits: [],
      },
    };
  }

  function symbolGraph(root: string, script: StructuralScript): { readonly tool: Registered; readonly searches: { readonly term: string }[] } {
    const structural = fakeStructural(script);
    const tool = harness({
      resolveWorkspace: async () => ({ status: "resolved", workspace: { id: "workspace-1", root } }),
      authorization: () => ({
        status: "authorized",
        tools: ["edit"],
        providers: { structural, lazyIndex: false },
        defaults: { role: "default", modelProfile: "universal" },
      }),
    } as EditReplacementDeps);
    return { tool, searches: structural.searches };
  }

  test("LF: replaces exactly the definition lines, names symbol and lines, details carry symbol/relativePath/range", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE);
    const { tool, searches } = symbolGraph(root, { search: () => symbolOutcomeFor(CODE, "src/code.ts", "target", 2, 4) });
    const result = await call(tool, { path: "src/code.ts", symbol: "target", newText: "export function target(): number {\n  return \u65e5\u672c2;\n}" }, root);
    assert.equal(read(root, "src/code.ts"), CODE_LINES.slice(0, 1).join("\n") + "\nexport function target(): number {\n  return \u65e5\u672c2;\n}\n\nexport function other(): number {\n  return 2;\n}\n");
    assert.equal(textOf(result), 'Successfully edited symbol "target" lines 2-4 in src/code.ts.');
    assert.deepEqual(result["details"], { symbol: "target", relativePath: "src/code.ts", range: { startLine: 2, endLine: 4 }, replacedLines: 3 });
    assert.equal(/[0-9a-f]{64}/.test(JSON.stringify(result)), false);
    assert.deepEqual(searches.map((q) => q.term), ["target"]);
  });

  test("CRLF+BOM and delete: bytes outside the definition stay exact", async () => {
    const root = scratchRoot();
    const content = "\uFEFF// header\r\nexport function target(): number {\r\n  return 1;\r\n}\r\nexport function other(): number {\r\n  return 2;\r\n}\r\n";
    writeFileSync(join(root, "crlf.ts"), Buffer.from(content, "utf8"));
    const { tool } = symbolGraph(root, { search: () => symbolOutcomeFor(content, "crlf.ts", "target", 2, 4) });
    await call(tool, { path: "crlf.ts", symbol: "target", newText: "export function target(): number {\n  return 9;\n}" }, root);
    assert.equal(bytesOf(root, "crlf.ts").equals(Buffer.from("\uFEFF// header\r\nexport function target(): number {\r\n  return 9;\r\n}\r\nexport function other(): number {\r\n  return 2;\r\n}\r\n", "utf8")), true);
    const after = read(root, "crlf.ts");
    const second = symbolGraph(root, { search: () => symbolOutcomeFor(after, "crlf.ts", "target", 2, 4) });
    await call(second.tool, { path: "crlf.ts", symbol: "target", newText: "" }, root);
    assert.equal(read(root, "crlf.ts"), "\uFEFF// header\r\nexport function other(): number {\r\n  return 2;\r\n}\r\n");
  });

  test("missing dep and no provider refuse with the edit-prefixed message and write nothing", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE);
    const before = bytesOf(root, "src/code.ts");
    assert.equal(
      await rejection(harness(), { path: "src/code.ts", symbol: "target", newText: "x" }, root),
      'edit: symbol "target" cannot be resolved from src/code.ts: no structural provider is composed; use `read` with offset/limit or `search` for the identifier',
    );
    const noProvider = harness({ resolveWorkspace: async () => ({ status: "resolved", workspace: { id: "workspace-1", root } }) });
    assert.equal(
      await rejection(noProvider, { path: "src/code.ts", symbol: "target", newText: "x" }, root),
      'edit: symbol "target" cannot be resolved from src/code.ts: no structural provider is composed; use `read` with offset/limit or `search` for the identifier',
    );
    assert.equal(bytesOf(root, "src/code.ts").equals(before), true);
  });

  test("denied authorization refuses by name with the denial reason and writes nothing", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE);
    const before = bytesOf(root, "src/code.ts");
    const tool = harness({
      resolveWorkspace: async () => ({ status: "resolved", workspace: { id: "workspace-1", root } }),
      authorization: () => ({ status: "denied", denial: { code: "authorization-unknown", reason: "the host did not report a usable active tool set" } }),
    });
    assert.equal(
      await rejection(tool, { path: "src/code.ts", symbol: "target", newText: "x" }, root),
      'edit: symbol "target" cannot be resolved from src/code.ts: the host did not report a usable active tool set; use `read` with offset/limit or `search` for the identifier',
    );
    assert.equal(bytesOf(root, "src/code.ts").equals(before), true);
  });

  test("not found and a missing index are named edit refusals, with no writes", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE);
    const before = bytesOf(root, "src/code.ts");
    const absent = symbolGraph(root, {});
    assert.equal(
      await rejection(absent.tool, { path: "src/code.ts", symbol: "absent", newText: "x" }, root),
      'edit: symbol "absent" was not found in src/code.ts; use `read` with offset/limit or `search` for the identifier',
    );
    const missing = symbolGraph(root, { open: { status: "missing", detail: "CodeGraph index is not initialized for /fixture" } });
    assert.equal(
      await rejection(missing.tool, { path: "src/code.ts", symbol: "target", newText: "x" }, root),
      'edit: symbol "target" cannot be resolved from src/code.ts: the structural provider not-initialized: CodeGraph index is not initialized for /fixture; use `read` with offset/limit or `search` for the identifier',
    );
    const unavailable = symbolGraph(root, { open: { status: "unavailable", detail: "backend unavailable" } });
    assert.match(await rejection(unavailable.tool, { path: "src/code.ts", symbol: "target", newText: "x" }, root), /^edit: symbol "target" cannot be resolved from src\/code\.ts: the structural provider unavailable: backend unavailable; use `read` with offset\/limit or `search` for the identifier$/);
    assert.equal(bytesOf(root, "src/code.ts").equals(before), true);
  });

  test("two primary definitions of the same symbol refuse as ambiguous instead of taking the first", async () => {
    const root = scratchRoot();
    const dup = ["export function target(): number {", "  return 1;", "}", "export function target(): number {", "  return 2;", "}", ""].join("\n");
    write(root, "src/code.ts", dup);
    const before = bytesOf(root, "src/code.ts");
    const { tool } = symbolGraph(root, {
      search: () => ({
        status: "ok",
        value: {
          items: [1, 4].map((startLine) => ({
            id: `codegraph:src/code.ts:target:${String(startLine)}`,
            kind: "symbol",
            provenance: { provider: "codegraph", operation: "query --json", revision: "codegraph/1" },
            confidence: "verified",
            freshness: "current",
            refs: [{ workspaceId: "workspace-1", relativePath: "src/code.ts", contentHash: createHash("sha256").update(Buffer.from(dup, "utf8")).digest("hex"), startLine, endLine: startLine + 2, symbol: "target" }],
            name: "target",
            symbolKind: "function",
          })),
          completeness: "complete-within-scope",
          unresolved: [],
          limits: [],
        },
      } as EvidenceOutcome),
    });
    const message = await rejection(tool, { path: "src/code.ts", symbol: "target", newText: "x" }, root);
    assert.match(message, /^edit: symbol "target" is ambiguous in src\/code\.ts: 2 primary definitions/);
    assert.match(message, /nothing was changed/);
    assert.equal(bytesOf(root, "src/code.ts").equals(before), true);
  });

  test("malformed and mixed symbol forms refuse before any IO", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE);
    const before = bytesOf(root, "src/code.ts");
    let reads = 0;
    let writes = 0;
    const structural = fakeStructural({ search: () => symbolOutcomeFor(CODE, "src/code.ts", "target", 2, 4) });
    const tool = harness({
      resolveWorkspace: async () => ({ status: "resolved", workspace: { id: "workspace-1", root } }),
      authorization: () => ({ status: "authorized", tools: ["edit"], providers: { structural, lazyIndex: false }, defaults: { role: "default", modelProfile: "universal" } }),
      replaceAllFileIo: { readFile: async (p) => { reads += 1; return await fsReadFile(p); }, writeFile: async (p, c, e) => { writes += 1; await fsWriteFile(p, c, e); } },
    });
    const edit = [{ oldText: "A", newText: "a" }];
    const cases: Array<[string, EditReplacementInput, string]> = [
      ["symbol+range", { path: "src/code.ts", symbol: "target", range: { startLine: 1, endLine: 1 }, newText: "x" }, 'edit: "symbol" and "range" are mutually exclusive; pass "symbol", "path" and "newText" alone for a symbol edit.'],
      ["symbol+edits", { path: "src/code.ts", symbol: "target", newText: "x", edits: edit }, 'edit: "symbol" and "edits" are mutually exclusive; pass "symbol", "path" and "newText" alone for a symbol edit.'],
      ["symbol+files", { path: "src/code.ts", symbol: "target", newText: "x", files: [{ path: "src/code.ts", edits: edit }] }, 'edit: "symbol" and "files" are mutually exclusive; pass "symbol", "path" and "newText" alone for a symbol edit.'],
      ["symbol+replace_all", { path: "src/code.ts", symbol: "target", newText: "x", replace_all: true }, 'edit: "symbol" and "replace_all" are mutually exclusive; pass "symbol", "path" and "newText" alone for a symbol edit.'],
      ["unknown field", { path: "src/code.ts", symbol: "target", newText: "x", bogus: 1 } as unknown as EditReplacementInput, 'edit: unknown field "bogus" beside "symbol"; pass only "path", "symbol" and "newText".'],
      ["legacy oldText", { path: "src/code.ts", symbol: "target", newText: "x", oldText: "A" } as unknown as EditReplacementInput, 'edit: unknown field "oldText" beside "symbol"; pass only "path", "symbol" and "newText".'],
      ["missing path", { symbol: "target", newText: "x" }, 'edit: "symbol" requires a non-empty "path".'],
      ["empty path", { path: "", symbol: "target", newText: "x" }, 'edit: "symbol" requires a non-empty "path".'],
      ["missing newText", { path: "src/code.ts", symbol: "target" }, 'edit: "symbol" requires a string "newText" (use "" to delete the symbol\u2019s lines).'.replace("\u2019", "'")],
      ["empty symbol", { path: "src/code.ts", symbol: "", newText: "x" }, 'edit: "symbol" requires a non-empty string "symbol".'],
      ["non-string symbol", { path: "src/code.ts", symbol: 7, newText: "x" } as unknown as EditReplacementInput, 'edit: "symbol" requires a non-empty string "symbol".'],
      ["surrogate newText", { path: "src/code.ts", symbol: "target", newText: "\ud800" }, 'edit: "newText" contains an unpaired surrogate and is not well-formed UTF-16; pass valid text instead.'],
    ];
    for (const [label, params, expected] of cases) {
      assert.equal(await rejection(tool, params, root), expected, label);
      assert.equal(bytesOf(root, "src/code.ts").equals(before), true, `${label} left bytes unchanged`);
    }
    assert.equal(reads, 0, "no refused symbol call reached file IO");
    assert.equal(writes, 0);
    assert.equal(structural.searches.length, 0, "no refused symbol call reached the graph");
  });

  test("prepareArguments bypasses the legacy rewrite for symbol calls too, and legacy without symbol/range still maps", () => {
    const prepare = harness().prepareArguments as (args: unknown) => Record<string, unknown>;
    const symbolCall = { path: "a.ts", symbol: "target", newText: "must not write", oldText: "ALPHA" };
    assert.deepEqual(prepare(symbolCall), symbolCall);
    assert.equal("edits" in prepare({ ...symbolCall }), false);
    assert.deepEqual(prepare({ path: "a.ts", oldText: "A", newText: "a" }), { path: "a.ts", edits: [{ oldText: "A", newText: "a" }] });
  });

  test("stale snapshot refuses inside the queue before writing; success refreshes", async () => {
    const root = scratchRoot();
    write(root, "src/code.ts", CODE);
    const snapshots = createReadSnapshots();
    snapshots.record("src/code.ts", Buffer.from(CODE, "utf8"), root);
    write(root, "src/code.ts", CODE.replace("return 1", "return 99"));
    const staleTool = harness({
      resolveWorkspace: async () => ({ status: "resolved", workspace: { id: "workspace-1", root } }),
      authorization: () => ({ status: "authorized", tools: ["edit"], providers: { structural: fakeStructural({ search: () => symbolOutcomeFor(CODE.replace("return 1", "return 99"), "src/code.ts", "target", 2, 4) }), lazyIndex: false }, defaults: { role: "default", modelProfile: "universal" } }),
      snapshots,
    });
    assert.equal(await rejection(staleTool, { path: "src/code.ts", symbol: "target", newText: "x" }, root), readSnapshotStaleMessage("src/code.ts"));
    assert.equal(read(root, "src/code.ts"), CODE.replace("return 1", "return 99"));
    // Fresh snapshot: the edit lands and refreshes to the final bytes.
    const fresh = createReadSnapshots();
    fresh.record("src/code.ts", Buffer.from(CODE.replace("return 1", "return 99"), "utf8"), root);
    const freshTool = harness({
      resolveWorkspace: async () => ({ status: "resolved", workspace: { id: "workspace-1", root } }),
      authorization: () => ({ status: "authorized", tools: ["edit"], providers: { structural: fakeStructural({ search: () => symbolOutcomeFor(CODE.replace("return 1", "return 99"), "src/code.ts", "target", 2, 4) }), lazyIndex: false }, defaults: { role: "default", modelProfile: "universal" } }),
      snapshots: fresh,
    });
    await call(freshTool, { path: "src/code.ts", symbol: "target", newText: "export function target(): number {\n  return 3;\n}" }, root);
    assert.equal(fresh.lookup("src/code.ts", root), digest(root, "src/code.ts"));
  });

  test("external byte change between read and write refuses; the symbol resolves inside the queue after a queued shift", async () => {
    const root = scratchRoot();
    // External change: the second read inside the queue differs, so nothing is written.
    write(root, "src/code.ts", CODE);
    let reads = 0;
    let writes = 0;
    const extTool = harness({
      resolveWorkspace: async () => ({ status: "resolved", workspace: { id: "workspace-1", root } }),
      authorization: () => ({ status: "authorized", tools: ["edit"], providers: { structural: fakeStructural({ search: () => symbolOutcomeFor(CODE, "src/code.ts", "target", 2, 4) }), lazyIndex: false }, defaults: { role: "default", modelProfile: "universal" } }),
      replaceAllFileIo: {
        readFile: async () => { reads += 1; return Buffer.from(reads === 1 ? CODE : "external\n", "utf8"); },
        writeFile: async () => { writes += 1; },
      },
    });
    assert.match(await rejection(extTool, { path: "src/code.ts", symbol: "target", newText: "x" }, root), /changed after it was read/);
    assert.equal(writes, 0);
    assert.equal(read(root, "src/code.ts"), CODE);

    // Queue ordering: a range edit queued first inserts a line above the symbol; the symbol
    // edit resolves afterwards (its graph script reads the current bytes), so it must splice
    // the shifted definition, not the range the graph would have reported before the insert.
    const dynamicSearch = (): EvidenceOutcome => {
      const current = readFileSync(join(root, "src/code.ts"), "utf8");
      const lines = current.split("\n");
      const start = lines.findIndex((line) => line.includes("function target")) + 1;
      return symbolOutcomeFor(current, "src/code.ts", "target", start, start + 2);
    };
    const tool = harness({
      resolveWorkspace: async () => ({ status: "resolved", workspace: { id: "workspace-1", root } }),
      authorization: () => ({ status: "authorized", tools: ["edit"], providers: { structural: fakeStructural({ search: dynamicSearch }), lazyIndex: false }, defaults: { role: "default", modelProfile: "universal" } }),
    });
    const [rangeResult, symbolResult] = await Promise.all([
      call(tool, { path: "src/code.ts", range: { startLine: 1, endLine: 1 }, newText: "// header\n// inserted" }, root),
      call(tool, { path: "src/code.ts", symbol: "target", newText: "export function target(): number {\n  return 42;\n}" }, root),
    ]);
    assert.equal(rangeResult["isError"], undefined);
    assert.equal(symbolResult["isError"], undefined, textOf(symbolResult));
    assert.deepEqual(symbolResult["details"], { symbol: "target", relativePath: "src/code.ts", range: { startLine: 3, endLine: 5 }, replacedLines: 3 });
    assert.equal(read(root, "src/code.ts"), "// header\n// inserted\nexport function target(): number {\n  return 42;\n}\n\nexport function other(): number {\n  return 2;\n}\n");
  });
});

describe("edit registration", () => {
  test("one same-name registration returns the tool the host will use", () => {
    const registered: Registered[] = [];
    const result = registerEditReplacementTool({
      registerTool: (tool: unknown) => registered.push(tool as Registered),
    } as never);
    assert.deepEqual(result, { registered: true });
    assert.equal(registered.length, 1);
    assert.equal(registered[0]?.name, EDIT_REPLACEMENT_TOOL_NAME);
  });
});
