import assert from "node:assert/strict";
import { test } from "node:test";
import { runEvidenceCheckpoint } from "../../../benchmarks/retrieval/evidence-checkpoint.ts";

const version = "Where is the running CLI version checked?";
const doctor = "Where does the registered doctor command get its diagnostics?";
const queries = [version, doctor];

function recorder() {
  const calls: (readonly string[])[] = [];
  const lookup = async (missing: readonly string[]) => {
    calls.push([...missing]);
    return 17;
  };
  return { calls, lookup };
}

test("searches only the unanswered question when other verified evidence is currently visible", async () => {
  const { calls, lookup } = recorder();
  const result = await runEvidenceCheckpoint({
    revision: "current",
    questions: queries,
    verifiedVisible: [{ revision: "current", question: version }],
  }, lookup);
  assert.deepEqual(calls, [[doctor]]);
  assert.deepEqual(result, { reused: [version], searched: [doctor], retrieved: 17 });
});

test("does not look up evidence when every requested question already has visible verified evidence", async () => {
  const { calls, lookup } = recorder();
  const result = await runEvidenceCheckpoint({
    revision: "current",
    questions: queries,
    verifiedVisible: queries.map((question) => ({ question, revision: "current" })),
  }, lookup);
  assert.deepEqual(calls, []);
  assert.deepEqual(result, { reused: queries, searched: [] });
});

test("evidence for another revision or another question cannot satisfy the current request", async () => {
  const { calls, lookup } = recorder();
  const result = await runEvidenceCheckpoint({
    revision: "current",
    questions: queries,
    verifiedVisible: [
      { revision: "old", question: version },
      { revision: "current", question: `${doctor} in another workspace` },
    ],
  }, lookup);
  assert.deepEqual(calls, [queries]);
  assert.deepEqual(result, { reused: [], searched: queries, retrieved: 17 });
});

test("without verified visible evidence, the ordinary full lookup is preserved", async () => {
  const { calls, lookup } = recorder();
  const result = await runEvidenceCheckpoint({ revision: "current", questions: queries, verifiedVisible: [] }, lookup);
  assert.deepEqual(calls, [queries]);
  assert.deepEqual(result, { reused: [], searched: queries, retrieved: 17 });
});
