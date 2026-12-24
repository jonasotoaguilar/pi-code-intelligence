import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createDeliveredFunctions } from "../../../lib/context/delivered-functions.ts";

describe("delivered functions registry bounds", () => {
  test("evicts the oldest files FIFO past the session file cap", () => {
    const delivered = createDeliveredFunctions();
    for (let i = 0; i < 513; i += 1) {
      delivered.record("/repo", `src/file-${i}.ts`, { startLine: 1, endLine: 2, fingerprint: `fp-${i}` });
    }
    assert.equal(delivered.lookup("/repo", "src/file-0.ts").length, 0);
    assert.equal(delivered.lookup("/repo", "src/file-512.ts").length, 1);
  });

  test("caps blocks per file while preserving the newest ranges", () => {
    const delivered = createDeliveredFunctions();
    for (let i = 1; i <= 513; i += 1) {
      delivered.record("/repo", "src/a.ts", { startLine: i, endLine: i, fingerprint: `fp-${i}` });
    }
    const blocks = delivered.lookup("/repo", "src/a.ts");
    assert.equal(blocks.length, 512);
    assert.equal(blocks[0]?.startLine, 2);
    assert.equal(blocks.at(-1)?.startLine, 513);
  });
});
