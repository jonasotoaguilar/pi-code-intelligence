import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { namedFiles, scoreFileSet } from "../../../../benchmarks/agents/score.ts";

describe("partial credit for a set answer", () => {
  it("scores a near miss differently from an empty answer", () => {
    const gold = ["a.ts", "b.ts", "c.ts", "d.ts"];
    const near = scoreFileSet(["a.ts", "b.ts", "c.ts"], gold);
    const empty = scoreFileSet([], gold);

    assert.equal(near.matched, 3);
    assert.equal(near.required, 4);
    assert.equal(near.extra, 0);
    assert.equal(near.recall, 0.75);
    assert.equal(near.exact, false, "a near miss is still not the answer");

    assert.equal(empty.matched, 0);
    assert.equal(empty.recall, 0);
    assert.equal(empty.precision, 0);
  });

  it("counts extras without hiding a complete answer", () => {
    const gold = ["a.ts", "b.ts"];
    const superset = scoreFileSet(["a.ts", "b.ts", "x.ts", "y.ts"], gold);

    assert.equal(superset.matched, 2);
    assert.equal(superset.extra, 2);
    assert.equal(superset.recall, 1);
    assert.equal(superset.precision, 0.5);
    assert.equal(superset.exact, false, "naming extra files is not the answer");
  });

  it("ignores order and duplicates, which the probe also treats as the same set", () => {
    const gold = ["b.ts", "a.ts"];
    const answer = scoreFileSet(["a.ts", "b.ts", "a.ts"], gold);

    assert.equal(answer.exact, true);
    assert.equal(answer.recall, 1);
    assert.equal(answer.precision, 1);
  });

  it("reads the two-hop shape, which reports the definition separately", () => {
    const twoHop = scoreFileSet(namedFiles({ definition: "src/context.ts", importers: ["b.ts", "a.ts"] }) ?? [], [
      "a.ts",
      "b.ts",
    ]);
    assert.equal(twoHop.recall, 1, "an answer that has no files key is still a file set");
    assert.equal(twoHop.exact, true);
    assert.equal(namedFiles({ definition: "x.ts" }), undefined, "a shape with no list is not scored");
  });

  it("reads the files array and refuses anything else", () => {
    assert.deepEqual(namedFiles({ files: ["a.ts"] }), ["a.ts"]);
    assert.equal(namedFiles({ files: [1] }), undefined);
    assert.equal(namedFiles({ file: "a.ts" }), undefined);
    assert.equal(namedFiles(null), undefined);
  });
});
