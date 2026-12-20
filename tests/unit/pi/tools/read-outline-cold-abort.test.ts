import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { buildExplicitReadOutline } from "../../../../lib/pi/tools/read-outline.ts";

/**
 * Blocker (5), cold cache: this file is the first test file to touch the optional grammars in
 * its own process (node runs each test file in a fresh process), so the first call below pays
 * the real first load of `@ast-grep/napi` plus grammar registration. An abort raised while
 * that load is in flight must cancel with the host's `Operation aborted`, never return a
 * listing. The abort is issued synchronously right after the call starts — before the load's
 * first await can settle — so no timing sleep is involved. Do not add grammar-touching tests
 * above the first one: that would warm the cache and void the cold-load proof.
 */

const VALID_PYTHON = Buffer.from("def alpha():\n    pass\n", "utf8");

describe("abort during the first optional-grammar load (cold cache)", () => {
  test("aborting while the backend/grammar loads cancels instead of listing", async () => {
    const controller = new AbortController();
    const pending = buildExplicitReadOutline({ path: "valid.py", bytes: VALID_PYTHON, complete: true }, {
      signal: controller.signal,
    });
    controller.abort();
    await assert.rejects(async () => await pending, /Operation aborted/);
  });

  test("the same call without an abort still lists normally once the grammar is loaded", async () => {
    const result = await buildExplicitReadOutline({ path: "valid.py", bytes: VALID_PYTHON, complete: true });
    assert.equal(result.status, "ok");
    if (result.status === "ok") {
      assert.ok(result.text.includes("- 1-2 function alpha()"), result.text);
      assert.deepEqual(result.symbols.map((symbol) => symbol.name), ["alpha"]);
    }
  });
});
