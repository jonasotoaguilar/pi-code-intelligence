import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { namedFiles, probePartialScore, scoreFileSet } from "../../../../benchmarks/agents/score.ts";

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

describe("partial score for probe results", () => {
  it("scores the fraction of probe subtests passed", () => {
    const tap = [
      "TAP version 13",
      "ok 1 - first passes",
      "not ok 2 - second fails",
      "ok 3 - third passes",
      "ok 4 - fourth passes",
      "1..4",
      "# tests 4",
      "# pass 3",
      "# fail 1",
    ].join("\n");
    assert.equal(probePartialScore(tap), 0.75);
  });

  it("prefers the fraction of editable files whose byte test passed", () => {
    const tap = [
      "TAP version 13",
      "ok 1 - the final bytes of src/a.ts match",
      "ok 2 - the final bytes of src/b.ts match",
      "ok 3 - the final bytes of src/c.ts match",
      "not ok 4 - the final bytes of src/d.ts match",
      "1..4",
      "# tests 4",
      "# pass 3",
      "# fail 1",
    ].join("\n");
    assert.equal(
      probePartialScore(tap, ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]),
      0.75,
      "three of four target files are byte-correct",
    );
  });

  it("returns zero when every test failed and undefined when no test ran", () => {
    const failed = ["not ok 1 - one", "1..1", "# tests 1", "# pass 0", "# fail 1"].join("\n");
    assert.equal(probePartialScore(failed), 0);
    assert.equal(probePartialScore("probe crashed before reporting"), undefined);
  });
});
