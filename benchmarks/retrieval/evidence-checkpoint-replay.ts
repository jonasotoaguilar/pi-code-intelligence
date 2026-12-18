import assert from "node:assert/strict";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { createArmC, extractionLiteral, runArmA } from "./arms.ts";
import { runEvidenceCheckpoint } from "./evidence-checkpoint.ts";
import { assertTempPath } from "./fixture.ts";
import type { ArmOutput } from "./types.ts";

const REVISION = "b391d153e0ae40e8dc91617bd2be5f02f821507f8e9d687ca62b9339b58a4a1e";
const requirements = [
  {
    query: "where is the running CodeGraph CLI version read from status --json",
    anchors: [["lib/providers/codegraph.ts", 328, '["status", "--json"']],
  },
  {
    query: "where does doctor get CodeGraph diagnostics and how does it render them",
    anchors: [
      ["lib/pi/index.ts", 445, "async function exploreState"],
      ["lib/pi/commands/doctor.ts", 185, "function exploreLine"],
    ],
  },
  {
    query: "where do agent benchmarks call codegraph init to build the index",
    anchors: [["benchmarks/agents/workspace.ts", 267, "function prepareCodegraphIndex"]],
  },
] as const;
const questions = requirements.map((entry) => entry.query);
const anchors = requirements.flatMap((entry) => [...entry.anchors]);

type Row = { readonly question: string; readonly output: ArmOutput };

const input = process.argv[2];
assert(input !== undefined && process.argv.length === 3, "usage: node benchmarks/retrieval/evidence-checkpoint-replay.ts <temporary T2 snapshot>");
const root = await realpath(input);
assertTempPath(root);
for (const [file, line, anchor] of anchors) {
  const text = await readFile(join(root, file), "utf8");
  assert(text.split(/\r?\n/)[line - 1]?.includes(anchor), `unexpected T2 snapshot: ${file}:${line}`);
}

const explore = await createArmC(root);
let call = 0;
const search = async (ask: readonly string[], read: (query: string) => Promise<ArmOutput>): Promise<Row[]> => {
  const rows: Row[] = [];
  for (const question of ask) rows.push({ question, output: await read(question) });
  return rows;
};
const runExplore = (ask: readonly string[]) => search(ask, (query) => explore.run(query, `checkpoint-${++call}`));
const runText = (ask: readonly string[]) => search(ask, (query) => runArmA(root, extractionLiteral(query)));
const scenarios = [
  { id: "missing", prior: [], priorRevision: REVISION },
  { id: "partial", prior: [questions[0]!], priorRevision: REVISION },
  { id: "sufficient", prior: questions, priorRevision: REVISION },
  { id: "stale", prior: questions, priorRevision: "older-snapshot" },
];

try {
  await explore.run(questions[0]!, "warmup");
  console.log(JSON.stringify({ revision: REVISION, scope: "offline-benchmark-only", repetitions: 2 }));
  for (let repeat = 0; repeat < 2; repeat += 1) {
    for (const scenario of scenarios) {
      const verifiedVisible = scenario.prior.map((question) => ({ question, revision: scenario.priorRevision }));
      const validPrior = new Set(verifiedVisible.filter((entry) => entry.revision === REVISION).map((entry) => entry.question));
      const arms = ["explore-full", "text-full", "explore-checkpoint"] as const;
      for (const arm of repeat % 2 === 0 ? arms : [...arms].reverse()) {
        const start = performance.now();
        const result = arm === "explore-checkpoint"
          ? await runEvidenceCheckpoint({ revision: REVISION, questions, verifiedVisible }, runExplore)
          : { reused: [], searched: questions, retrieved: await (arm === "text-full" ? runText : runExplore)(questions) };
        const elapsedMs = performance.now() - start;
        const rows = result.retrieved ?? [];
        const evidence = requirements.flatMap(({ query, anchors }) => {
          const items = rows.find((row) => row.question === query)?.output.items ?? [];
          return anchors.map(([file, line]) => ({
            file,
            line,
            supplied: validPrior.has(query),
            fetched: items.some((item) => item.file === file && item.startLine <= line && item.endLine >= line),
          }));
        });
        console.log(JSON.stringify({
          repeat,
          scenario: scenario.id,
          arm,
          alreadySupplied: evidence.filter((item) => item.supplied).length,
          covered: evidence.filter((item) => item.supplied || item.fetched).length,
          required: evidence.length,
          missing: evidence.filter((item) => !item.supplied && !item.fetched).map(({ file, line }) => `${file}:${line}`),
          searchRequests: result.searched.length,
          avoidableRequestsUnderFixture: result.searched.filter((q) => validPrior.has(q)).length,
          resultBytes: rows.reduce((sum, row) => sum + row.output.bytes, 0),
          elapsedMs: Math.round(elapsedMs),
        }));
      }
    }
  }
} finally {
  await explore.close();
}
