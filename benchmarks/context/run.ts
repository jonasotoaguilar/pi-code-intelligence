/**
 * CLI: run the slice-0 offline arm and (optionally) write the frozen baseline.
 *
 * Usage:
 *   node benchmarks/context/run.ts [--report <path>] [--json <path>] [--stdout]
 *
 * Defaults write the machine-readable results next to this harness
 * (`benchmarks/context/baseline-results.json`) and print the headline to
 * stdout. `--report <path>` additionally writes the markdown baseline.
 * Everything is offline and deterministic except wall-clock latency.
 */

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { contextCases, unmeasuredStrata } from "./corpus.ts";
import { runContextEval } from "./harness.ts";
import { fmt } from "./metrics.ts";
import { renderBaselineReport, summaryToJson, type EvalEnvironment } from "./report.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

function packageCommit(): string {
  try {
    const out = execFileSync("git", ["rev-parse", "HEAD"], { cwd: join(HERE, "..", ".."), encoding: "utf8" }).trim();
    return /^[0-9a-f]{7,64}$/.test(out) ? out.slice(0, 12) : "unknown";
  } catch {
    return "unknown";
  }
}

function parseArgs(argv: readonly string[]): { report?: string; json?: string; stdout: boolean } {
  const out: { report?: string; json?: string; stdout: boolean } = { stdout: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (arg === "--report" && value !== undefined) {
      out.report = resolve(value);
      i += 1;
    } else if (arg === "--json" && value !== undefined) {
      out.json = resolve(value);
      i += 1;
    } else if (arg === "--stdout") {
      out.stdout = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node benchmarks/context/run.ts [--report <path>] [--json <path>] [--stdout]");
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${String(arg)}`);
    }
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const cases = contextCases();
  const summary = await runContextEval(cases);
  const env: EvalEnvironment = {
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${process.platform}/${process.arch}`,
    packageCommit: packageCommit(),
  };
  const jsonPath = args.json ?? join(HERE, "baseline-results.json");
  writeFileSync(jsonPath, `${JSON.stringify(summaryToJson(summary, env), null, 2)}\n`);
  const report = renderBaselineReport(summary, cases, unmeasuredStrata(cases), env);
  if (args.report !== undefined) writeFileSync(args.report, report);
  const total = summary.total;
  console.log(
    `context slice-0 baseline: n=${total.n} gold=${total.goldQueries} P=${fmt(total.precisionMicro)} R=${fmt(total.recallMicro)} F1=${fmt(total.f1Micro)} abstained=${total.abstentionCorrect}/${total.abstentionQueries} tokens~${fmt(total.meanEstimatedTokens, 1)} dup=${total.duplicated} stale=${total.stale}`,
  );
  console.log(`results: ${jsonPath}`);
  if (args.report !== undefined) console.log(`report: ${args.report}`);
  if (args.stdout) console.log(report);
}

await main();
