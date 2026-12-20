import assert from "node:assert/strict";
import { linkSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

import {
  createBoundedReadBudget,
  readRegularFileBounded,
  writeRegularFileBounded,
} from "../../../../lib/pi/tools/rewrite-file.ts";

/**
 * Direct contract tests for the bounded regular-file reader in `rewrite-file.ts`,
 * moved verbatim from `rewrite.test.ts` so the shared reader can land and be
 * reviewed independently of the preview factory. The execute-level preview tests
 * (including its hardlink and budget-charge cases through the public tool) stay in
 * `rewrite.test.ts`. Fixture helpers are the tiny temp-dir subset these tests need.
 */

const scratch: string[] = [];

function scratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-rewrite-file-"));
  scratch.push(root);
  return root;
}

after(() => {
  for (const root of scratch) {
    rmSync(root, { recursive: true, force: true });
  }
});

function write(root: string, relativePath: string, content: string | Buffer): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

describe("rewrite bounded file reader: shared trust/identity and byte-budget invariants", () => {
  test("a successful read returns the exact bytes and charges one opened candidate and the bytes read", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const canonicalRoot = realpathSync(root);
    const budget = createBoundedReadBudget({ maxFiles: 10, maxBytes: 100, maxPerFileBytes: 1_000 });

    const result = await readRegularFileBounded({
      absolutePath: join(root, "src/a.txt"),
      canonicalPath: join(canonicalRoot, "src/a.txt"),
      canonicalRoot,
      budget,
    });

    assert.equal(result.status, "ok");
    if (result.status === "ok") {
      assert.equal(result.bytes.toString("utf8"), "foo\n");
      assert.equal(result.identity.size, 4);
    }
    assert.equal(budget.filesAttempted, 1);
    assert.equal(budget.bytesCharged, 4);
  });

  test("a file whose size plus its sentinel byte exceeds the remaining budget is capped before opening and charges nothing", async () => {
    const root = scratchRoot();
    write(root, "src/big.txt", "0123456789abcdef");
    const canonicalRoot = realpathSync(root);
    const budget = createBoundedReadBudget({ maxFiles: 10, maxBytes: 16, maxPerFileBytes: 1_000 });

    const result = await readRegularFileBounded({
      absolutePath: join(root, "src/big.txt"),
      canonicalPath: join(canonicalRoot, "src/big.txt"),
      canonicalRoot,
      budget,
    });

    assert.deepEqual(result, { status: "capped", reason: "bytes" });
    assert.equal(budget.filesAttempted, 0);
    assert.equal(budget.bytesCharged, 0);
  });

  test("multiply linked and non-regular entries are rejected before any byte is read", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    linkSync(join(root, "src/a.txt"), join(root, "src/b.txt"));
    mkdirSync(join(root, "src/adir"), { recursive: true });
    const canonicalRoot = realpathSync(root);
    const budget = createBoundedReadBudget({ maxFiles: 10, maxBytes: 1_000, maxPerFileBytes: 1_000 });

    const hardlinked = await readRegularFileBounded({
      absolutePath: join(root, "src/a.txt"),
      canonicalPath: join(canonicalRoot, "src/a.txt"),
      canonicalRoot,
      budget,
    });
    assert.deepEqual(hardlinked, { status: "ineligible", reason: "hardlink" });

    const directory = await readRegularFileBounded({
      absolutePath: join(root, "src/adir"),
      canonicalPath: join(canonicalRoot, "src/adir"),
      canonicalRoot,
      budget,
    });
    assert.deepEqual(directory, { status: "ineligible", reason: "unsupported-entry" });
    assert.equal(budget.filesAttempted, 0);
    assert.equal(budget.bytesCharged, 0);
  });

  test("the narrow write use replaces the bytes only when the descriptor still matches the expected snapshot", async () => {
    const root = scratchRoot();
    write(root, "src/a.txt", "foo\n");
    const canonicalRoot = realpathSync(root);
    const request = (expectedBytes: Buffer) => ({
      absolutePath: join(root, "src/a.txt"),
      canonicalPath: join(canonicalRoot, "src/a.txt"),
      canonicalRoot,
      budget: createBoundedReadBudget({ maxFiles: 10, maxBytes: 1_000, maxPerFileBytes: 1_000 }),
      expectedBytes,
      newBytes: Buffer.from("bar longer\n"),
    });

    const changed = await writeRegularFileBounded(request(Buffer.from("stale\n")));
    assert.deepEqual(changed, { status: "changed" });
    assert.equal(readFileSync(join(root, "src/a.txt"), "utf8"), "foo\n");

    const written = await writeRegularFileBounded(request(Buffer.from("foo\n")));
    assert.deepEqual(written, { status: "ok" });
    assert.equal(readFileSync(join(root, "src/a.txt"), "utf8"), "bar longer\n");
  });
});
