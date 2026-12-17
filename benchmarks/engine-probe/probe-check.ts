import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Self-check for the committed T11 artifacts. Verifies the measured report has
 * the required evidence sections for every expected repository, that accuracy
 * counts are internally consistent, and that no probe temp directory remains.
 */

const PROBE_DIR = fileURLToPath(new URL(".", import.meta.url));
const REPORT_PATH = join(PROBE_DIR, "report.json");
const MARKDOWN_PATH = join(PROBE_DIR, "PROBE.md");
const EXPECTED_REPOS = ["express", "fastify", "hono", "nest", "vitest", "self"] as const;

type JsonRecord = Record<string, unknown>;
const asRecord = (value: unknown): JsonRecord => (typeof value === "object" && value !== null ? (value as JsonRecord) : {});
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : Number.NaN);
const str = (value: unknown): string => (typeof value === "string" ? value : "");

function finite(value: unknown, label: string): void {
  assert.ok(Number.isFinite(num(value)), `${label} must be a finite number`);
}

function main(): void {
  const report = asRecord(JSON.parse(readFileSync(REPORT_PATH, "utf8")));
  assert.equal(report["schemaVersion"], 1, "schemaVersion");
  assert.equal(typeof report["generatedAt"], "string", "generatedAt");
  const environment = asRecord(report["environment"]);
  assert.ok(str(environment["node"]).length > 0, "environment.node");
  assert.ok(str(environment["codegraphCliVersion"]).length > 0, "environment.codegraphCliVersion");

  const install = asRecord(report["codegraphInstall"]);
  assert.ok(["installed", "fallback-global"].includes(str(install["status"])), "codegraphInstall.status");
  assert.ok(str(install["version"]).length > 0, "codegraphInstall.version");
  finite(install["installMs"], "codegraphInstall.installMs");
  const nodeModules = asRecord(install["nodeModules"]);
  assert.ok(num(nodeModules["nodeModulesBytes"]) > 0, "codegraphInstall.nodeModules bytes");
  assert.ok(asArray(nodeModules["packages"]).length > 0, "codegraphInstall packages");
  assert.equal(asRecord(install["esmImportCheck"])["ok"], true, "ESM import check");

  const parserInstall = asRecord(report["parserInstall"]);
  for (const key of ["babel", "treeSitter", "typescript"] as const) {
    const entry = asRecord(parserInstall[key]);
    assert.ok(num(entry["nodeModulesBytes"]) > 0, `parserInstall.${key} bytes`);
    assert.ok(asArray(entry["installResults"]).some((item) => asRecord(item)["exitCode"] === 0), `parserInstall.${key} install`);
  }

  const repos = asArray(report["repos"]).map(asRecord);
  assert.deepEqual(
    repos.map((repo) => repo["id"]).sort(),
    [...EXPECTED_REPOS].sort(),
    "expected repository set",
  );
  let comparedQueries = 0;
  let mismatchQueries = 0;
  for (const repo of repos) {
    const id = str(repo["id"]);
    assert.equal(repo["status"], "measured", `${id} status`);
    const cli = asRecord(repo["cli"]);
    assert.equal(asRecord(cli["init"])["status"], "built", `${id} cli init`);
    finite(asRecord(cli["init"])["durationMs"], `${id} cli init ms`);
    assert.ok(asRecord(cli["spawns"])["totalSpawns"] > 0, `${id} cli spawns`);
    assert.ok(num(asRecord(cli["directCliImpact"])["summary"] && asRecord(asRecord(cli["directCliImpact"])["summary"])["p50"]) > 0, `${id} direct cli impact`);

    const library = asRecord(repo["library"]);
    assert.equal(library["status"], "measured", `${id} library status`);
    finite(asRecord(library["lifecycle"])["indexAllMs"], `${id} library indexAllMs`);
    finite(asRecord(library["lifecycle"])["maxRssBytes"], `${id} library maxRssBytes`);
    finite(asRecord(asRecord(asRecord(library["queries"])["search"])["summary"])["p50"], `${id} library search p50`);

    const accuracy = asRecord(repo["accuracy"]);
    assert.equal(accuracy["status"], "measured", `${id} accuracy status`);
    for (const query of ["search", "search2", "callers", "impact"] as const) {
      const entry = asRecord(accuracy[query]);
      const cliCount = num(entry["cliCount"]);
      const libraryCount = num(entry["libraryCount"]);
      const commonCount = num(entry["commonCount"]);
      assert.ok(Number.isFinite(cliCount) && Number.isFinite(libraryCount) && Number.isFinite(commonCount), `${id} ${query} counts`);
      assert.ok(commonCount <= Math.min(cliCount, libraryCount), `${id} ${query} common <= min`);
      assert.equal(asArray(entry["cliOnly"]).length, cliCount - commonCount, `${id} ${query} cliOnly length`);
      assert.equal(asArray(entry["libraryOnly"]).length, libraryCount - commonCount, `${id} ${query} libraryOnly length`);
      comparedQueries += 1;
      if (cliCount !== commonCount || libraryCount !== commonCount) mismatchQueries += 1;
    }

    const own = asRecord(repo["ownExtractors"]);
    assert.ok(num(own["sourceFiles"]) > 0, `${id} own sourceFiles`);
    finite(own["extractMs"], `${id} own extractMs`);
    const parser = asRecord(repo["parserPrototypes"]);
    assert.equal(parser["status"], "measured", `${id} parser prototypes status`);
    for (const parserKey of ["babel", "typescript", "treeSitter"] as const) {
      const parserEntry = asRecord(parser[parserKey]);
      assert.equal(parserEntry["status"], "measured", `${id} ${parserKey}`);
      finite(asRecord(parserEntry["parseMs"])["p50"], `${id} ${parserKey} parse p50`);
    }

    const daemon = asRecord(repo["daemon"]);
    assert.equal(daemon["status"], "measured", `${id} daemon status`);
    const firstClient = asRecord(daemon["firstClient"]);
    assert.ok(num(firstClient["toolCount"]) >= 1, `${id} daemon toolCount`);
    assert.equal(asRecord(firstClient["search"])["structuredContentPresent"], false, `${id} daemon structuredContentPresent`);
    assert.equal(asRecord(firstClient["search"])["structuredContentAbsent"], true, `${id} daemon structuredContentAbsent`);
    assert.equal(asRecord(firstClient["search"])["jsonParseable"], false, `${id} daemon jsonParseable`);
  }

  const tempRoot = str(report["tempRoot"]);
  assert.ok(tempRoot.length > 0, "tempRoot recorded");
  assert.equal(existsSync(tempRoot), false, `tempRoot removed: ${tempRoot}`);
  const leftovers = readdirSync(tmpdir()).filter((name) => name.startsWith("pi-engine-probe-"));
  assert.deepEqual(leftovers, [], "no pi-engine-probe temp dirs left");

  const markdown = readFileSync(MARKDOWN_PATH, "utf8");
  for (const heading of [
    "# Engine & parser dependency probe — T11",
    "## 1. Install / availability evidence and dependency cost matrix",
    "## 2. CodeGraph: in-process library vs CLI vs daemon (MCP)",
    "## 3. Parser libraries vs own static extractors",
    "## 4. Recommendations by path (data-driven)",
    "## 5. Limitations and skips",
  ]) {
    assert.ok(markdown.includes(heading), `PROBE.md heading present: ${heading}`);
  }
  assert.ok(markdown.includes("provider.impact"), "PROBE.md records provider impact finding");

  process.stdout.write(
    `probe-check: ok (${repos.length} repos, ${comparedQueries} compared queries, ${mismatchQueries} queries with set differences, tempRoot removed)\n`,
  );
}

main();
