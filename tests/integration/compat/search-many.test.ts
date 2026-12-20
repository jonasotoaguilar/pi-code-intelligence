import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { activeTools, inventory, owner, PROBE_EXTENSION, resultOf, runHost, type HostRun } from "./host-driver.ts";
import { findPi, makeScratch, type Scratch } from "./support.ts";

/**
 * typed-search-many T1 on the pinned Pi 1.10.0 host: `search_many` is registered with
 * codemode exposure, so the first direct provider request does not declare it, the tool
 * inventory reports `exposure: "codemode"`, script introspection (`describeTool`/`api`)
 * discovers it, and a Codemode script receives typed per-query results — while direct
 * `search` still returns its prior string. The probe records declared tools per request and
 * the inventory exposure; the codemode-section naming itself is proven by the pinned host's
 * `createCodemodeSection` source (exposure `codemode` tools are listed, `deferred` are not)
 * plus this script's introspection hits.
 *
 * Skips only when the pinned bundle or a `codegraph` binary to index the fixture is
 * unavailable, with the exact reason.
 */

const SESSION_SOURCE = [
  "export function refreshSession(state: { id: string }): { id: string } {",
  "  return { ...state, id: state.id + ':refreshed' };",
  "}",
  "",
].join("\n");
const MIDDLEWARE_SOURCE = [
  'import { refreshSession } from "./session.ts";',
  "",
  "export function requireSession(id: string): string {",
  "  return refreshSession({ id }).id;",
  "}",
  "",
].join("\n");

const SCRIPT = `
const desc = await describeTool("search_many");
text("DESC>>>" + JSON.stringify(desc ?? null).slice(0, 2000));
const apiHit = await api("search_many");
text("API>>>" + JSON.stringify(apiHit ?? null).slice(0, 2000));
const many = await tools.search_many({ queries: [
  { query: "refreshSession" },
  { query: "who calls refreshSession?" },
] });
text("MANY>>>" + JSON.stringify(many));
const lit = await tools.search_many({ queries: [{ query: "\\"refreshSession\\"" }] });
text("LIT>>>" + JSON.stringify(lit));
const path = await tools.search_many({ queries: [{ query: "src/**/*.ts" }] });
text("PATH>>>" + JSON.stringify(path));
`;

const SCRIPT_EXCLUDED = `
const desc = await describeTool("search_many");
text("DESC>>>" + JSON.stringify(desc ?? null));
let call = "unresolved";
try {
  const many = await tools.search_many({ queries: [{ query: "refreshSession" }] });
  call = "resolved:" + JSON.stringify(many);
} catch (error) {
  call = "error:" + String(error);
}
text("CALL>>>" + call);
`;

const SETTLED_ENV: Record<string, string | undefined> = {
  PI_PROGRAM_STATUS_APP: undefined,
  GENTLE_PI_QUIET_TOOLS: "0",
};

let binary: string | undefined;
let skipReason: string | undefined;
const cases: Scratch[] = [];

before(async () => {
  const pinnedBundle = fileURLToPath(new URL("../../../node_modules/.bin/pi", import.meta.url));
  binary = existsSync(pinnedBundle) ? await findPi(pinnedBundle) : undefined;
  if (binary === undefined) {
    skipReason = `the pinned Pi 1.10.0 bundle at ${pinnedBundle} cannot run (pi --version failed); search-many cases skipped`;
  }
});

after(() => {
  for (const entry of cases) entry.dispose();
});

function requireHost(t: { skip: (message: string) => void }): string | undefined {
  if (binary === undefined) {
    t.skip(skipReason ?? "the pinned Pi host is unavailable");
    return undefined;
  }
  return binary;
}

function text(record: { text?: string } | undefined): string {
  return record?.text ?? "";
}

function sectionOf(result: string, marker: string): string {
  const start = result.indexOf(`${marker}>>>`);
  if (start === -1) return "";
  const body = result.slice(start + marker.length + 3);
  const next = /\n[A-Z]+>>>/u.exec(body);
  const cut = next === null ? body : body.slice(0, next.index);
  return cut.split("\n==>")[0] ?? cut;
}

interface RunCaseOptions {
  readonly indexed?: boolean;
  readonly tools?: string;
  readonly script?: string;
}

async function runCase(options: RunCaseOptions = {}): Promise<{ run: HostRun; workDir: string }> {
  const binaryPath = binary;
  if (binaryPath === undefined) throw new Error("host run requested without a binary");
  const root = makeScratch("pi-search-many-");
  cases.push(root);
  const agentDir = root.path("agent");
  const workDir = root.path("work");
  const scratchDir = root.path("run");
  for (const dir of [agentDir, workDir, scratchDir]) mkdirSync(dir, { recursive: true });
  mkdirSync(join(workDir, "src"), { recursive: true });
  writeFileSync(join(workDir, "src", "session.ts"), SESSION_SOURCE, "utf8");
  writeFileSync(join(workDir, "src", "middleware.ts"), MIDDLEWARE_SOURCE, "utf8");
  if (options.indexed !== false) {
    // Index the fixture before the host starts: search_many is read-only and never creates one.
    execFileSync("codegraph", ["init", "-y", workDir], { cwd: workDir, stdio: "ignore" });
  }

  const run = await runHost({
    binary: binaryPath,
    agentDir,
    workDir,
    scratchDir,
    wiring: true,
    // +codemode only: the default selection plus codemode, with no plain allowlist that
    // would filter the registry down to named tools.
    tools: options.tools ?? "+codemode",
    env: SETTLED_ENV,
    plan: {
      steps: [
        {
          calls: [
            { tool: "codemode", args: { code: options.script ?? SCRIPT }, callId: "script" },
            { tool: "search", args: { query: '"refreshSession"' }, callId: "direct-search" },
          ],
        },
      ],
      finalText: "search_many pinned host complete",
    },
  });
  return { run, workDir };
}

describe("search_many on the pinned host", () => {
  test("direct declarations omit search_many, scripts discover it and receive typed results, direct search unchanged", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;
    let run: HostRun;
    try {
      run = (await runCase()).run;
    } catch (error) {
      t.skip(`codegraph could not index the fixture (${error instanceof Error ? error.message : String(error)}); search-many case skipped`);
      return;
    }
    assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);

    // Direct surface: first request declares search and codemode, never search_many.
    const firstRequest = run.records.find((record) => record.event === "provider_request");
    const declared = (firstRequest?.declaredTools ?? []).map((tool) => tool.name);
    assert.ok(declared.includes("search"), `direct request declares search: ${declared.join(",")}`);
    assert.ok(declared.includes("codemode"), `direct request declares codemode: ${declared.join(",")}`);
    assert.equal(declared.includes("search_many"), false, "search_many must not be a direct declaration");
    assert.equal(activeTools(run).includes("search_many"), false, "search_many is not in the active (direct) set");
    assert.equal(owner(run, "search_many")?.path, PROBE_EXTENSION, "this package owns search_many");
    assert.equal(owner(run, "search_many")?.exposure, "codemode", "inventory reports codemode exposure");
    assert.deepEqual(owner(run, "search_many")?.parameterKeys, ["queries"]);
    assert.ok(inventory(run).some((entry) => entry.name === "search"));

    // Script surface: introspection discovers it and calls resolve to typed results.
    const scriptResult = text(resultOf(run, "probe-script"));
    assert.match(scriptResult, /^Script completed/u, `the script did not complete: ${scriptResult}`);
    assert.match(sectionOf(scriptResult, "DESC"), /independent searches in one typed batch/, `describeTool discovers search_many: ${sectionOf(scriptResult, "DESC")}`);
    assert.match(sectionOf(scriptResult, "DESC"), /path or glob lists matching files/, `describeTool advertises path/glob: ${sectionOf(scriptResult, "DESC")}`);
    assert.match(sectionOf(scriptResult, "API"), /search_many/, `api discovers search_many: ${sectionOf(scriptResult, "API")}`);

    const many = JSON.parse(sectionOf(scriptResult, "MANY")) as {
      queries: Array<{ query: string; mode: string; outcome: string; hits: Array<Record<string, unknown>>; omittedHits: number; coverage: { completeness: string; truncated: boolean } }>;
    };
    assert.equal(many.queries.length, 2);
    assert.deepEqual(many.queries.map((q) => q.query), ["refreshSession", "who calls refreshSession?"]);
    assert.deepEqual(many.queries.map((q) => q.mode), ["symbol", "callers"]);
    assert.deepEqual(many.queries.map((q) => q.outcome), ["found", "found"]);
    for (const q of many.queries) {
      assert.ok(q.hits.length > 0, `${q.query} returned hits`);
      assert.equal(typeof q.hits[0]?.["path"], "string");
      assert.equal(typeof q.hits[0]?.["startLine"], "number");
      assert.equal("snippet" in (q.hits[0] ?? {}), false, "no snippets in typed hits");
      assert.equal(typeof q.coverage.completeness, "string");
    }

    const lit = JSON.parse(sectionOf(scriptResult, "LIT")) as { queries: Array<{ outcome: string; mode: string; hits: Array<Record<string, unknown>> }> };
    assert.equal(lit.queries[0]?.mode, "text");
    assert.equal(lit.queries[0]?.outcome, "found", JSON.stringify(lit));
    assert.ok((lit.queries[0]?.hits.length ?? 0) > 0, "quoted literal returns typed hits on the pinned host");
    assert.equal("snippet" in (lit.queries[0]?.hits[0] ?? {}), false, "literal hits carry no snippets");

    const pathResult = JSON.parse(sectionOf(scriptResult, "PATH")) as { queries: Array<{ outcome: string; mode: string; hits: Array<Record<string, unknown>> }> };
    assert.equal(pathResult.queries[0]?.mode, "path");
    assert.equal(pathResult.queries[0]?.outcome, "found", JSON.stringify(pathResult));
    const pathHits = (pathResult.queries[0]?.hits ?? []).map((h) => String(h["path"]));
    assert.ok(pathHits.includes("src/session.ts"), pathHits.join(","));
    assert.ok(pathHits.every((p) => p.endsWith(".ts")), pathHits.join(","));

    // Direct search keeps its prior string behavior.
    const direct = resultOf(run, "probe-direct-search");
    assert.equal(direct?.isError, false);
    assert.match(text(direct), /^\[search: mode=text\b/m);
    assert.match(text(direct), /session\.ts:\d+:.*refreshSession/);
  });

  test("with no prebuilt index, search_many initializes the safe session root boundedly and answers found", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;
    const { run, workDir } = await runCase({ indexed: false });
    assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
    const scriptResult = text(resultOf(run, "probe-script"));
    assert.match(scriptResult, /^Script completed/u, `the script did not complete: ${scriptResult}`);
    const many = JSON.parse(sectionOf(scriptResult, "MANY")) as {
      queries: Array<{ query: string; mode: string; outcome: string; hits: Array<Record<string, unknown>>; omittedHits: number; message?: string; coverage: { completeness: string; providers: Array<{ role: string; status: string }> } }>;
    };
    assert.deepEqual(many.queries.map((q) => q.query), ["refreshSession", "who calls refreshSession?"]);
    assert.deepEqual(many.queries.map((q) => q.mode), ["symbol", "callers"]);
    // Owner contract (always initialized): the session root is a keeper-gated safe
    // root, so the freshness backstop initializes it boundedly under lease+lock
    // instead of reporting the index missing. Outcomes are honest typed results,
    // never lexical fallback presented as structural hits.
    assert.deepEqual(many.queries.map((q) => q.outcome), ["found", "found"], JSON.stringify(many.queries.map((q) => [q.outcome, q.hits.length])));
    for (const q of many.queries) {
      assert.ok(q.hits.length > 0, `${q.query} returned structural hits after safe init`);
      assert.equal(typeof q.hits[0]?.["path"], "string");
      assert.match(String(q.hits[0]?.["path"] ?? ""), /\.ts$/u);
      assert.equal(typeof q.hits[0]?.["startLine"], "number");
      assert.equal("snippet" in (q.hits[0] ?? {}), false, "no snippets in typed hits");
      assert.ok(Number.isInteger(q.omittedHits) && q.omittedHits >= 0);
      assert.equal(typeof q.coverage.completeness, "string");
      assert.equal(q.coverage.providers.some((p) => p.role === "structural"), true, "structural provider state is in coverage");
    }
    assert.equal(existsSync(join(workDir, ".codegraph")), true, "search_many initialized the safe session root index");
  });

  test("when direct search is excluded from the selection, search_many is never advertised or callable", async (t) => {
    const pi = requireHost(t);
    if (pi === undefined) return;
    // Plain allowlist naming the companion but not direct search: registration must gate on
    // search being active, so the companion never reaches the registry's advertised surface.
    const { run } = await runCase({ tools: "codemode,search_many", script: SCRIPT_EXCLUDED });
    assert.equal(run.outcome.exitCode, 0, `${run.outcome.stderr}\n${run.outcome.stdout}`);
    const firstRequest = run.records.find((record) => record.event === "provider_request");
    const declared = (firstRequest?.declaredTools ?? []).map((tool) => tool.name);
    assert.ok(declared.includes("codemode"), `codemode is declared: ${declared.join(",")}`);
    assert.equal(declared.includes("search"), false, "direct search is excluded in this case");
    assert.equal(declared.includes("search_many"), false, "search_many is not a direct declaration");
    assert.equal(activeTools(run).includes("search"), false);
    assert.equal(activeTools(run).includes("search_many"), false);
    assert.equal(owner(run, "search_many"), undefined, "search_many is not registered when search is inactive");
    const scriptResult = text(resultOf(run, "probe-script"));
    assert.match(scriptResult, /^Script completed/u, `the script did not complete: ${scriptResult}`);
    assert.equal(sectionOf(scriptResult, "DESC").trim(), "null", `describeTool has no search_many: ${sectionOf(scriptResult, "DESC")}`);
    assert.match(sectionOf(scriptResult, "CALL"), /^error:/, `script cannot call search_many: ${sectionOf(scriptResult, "CALL")}`);
    assert.doesNotMatch(sectionOf(scriptResult, "CALL"), /"outcome":"found"/, "no typed success was obtained");
  });
});
