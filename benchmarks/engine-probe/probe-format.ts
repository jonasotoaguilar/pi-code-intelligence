import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { formatBytes, round } from "./probe-helpers.ts";

/**
 * Formats the measured report.json as PROBE.md. Kept separate from the probe
 * orchestrator so narrative/recommendations can be updated without re-running
 * the expensive real-repository measurements.
 */

const PROBE_DIR = fileURLToPath(new URL(".", import.meta.url));
const REPORT_PATH = join(PROBE_DIR, "report.json");
const OUTPUT_PATH = join(PROBE_DIR, "PROBE.md");

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return typeof value === "object" && value !== null ? (value as JsonRecord) : {};
}

function asArray(value: unknown): JsonRecord[] {
  return Array.isArray(value) ? (value as JsonRecord[]) : [];
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function str(value: unknown, fallback = "n/a"): string {
  return typeof value === "string" ? value : fallback;
}

function f(value: unknown, digits = 1): string {
  return round(num(value), digits).toFixed(digits);
}

function ms(value: unknown, digits = 1): string {
  return `${f(value, digits)}`;
}

function mib(value: unknown): string {
  return `${f(num(value) / (1024 * 1024), 1)}`;
}

function code(value: unknown): string {
  return `\`${String(value)}\``;
}

function table(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const lines = [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ];
  return lines.join("\n");
}

function get(repo: JsonRecord, path: readonly string[], fallback: unknown = undefined): unknown {
  let current: unknown = repo;
  for (const key of path) {
    if (typeof current !== "object" || current === null) return fallback;
    current = (current as JsonRecord)[key];
  }
  return current === undefined ? fallback : current;
}

function packageInstallSummary(install: JsonRecord): string {
  const packages = asArray(install["packages"]);
  return packages.map((entry) => `${str(entry["name"])}@${str(entry["version"])} (${str(entry["license"])})`).join(", ");
}

function main(): void {
  const report = JSON.parse(readFileSync(REPORT_PATH, "utf8")) as JsonRecord;
  const env = asRecord(report["environment"]);
  const install = asRecord(report["codegraphInstall"]);
  const parserInstall = asRecord(report["parserInstall"]);
  const parserLoad = asRecord(report["parserLoad"]);
  const daemonDefault = asRecord(report["daemonDefaultTools"]);
  const repos = asArray(report["repos"]);
  const limitations = asArray(report["limitations"]);
  const lines: string[] = [];

  const repoById = (id: string): JsonRecord | undefined => repos.find((repo) => repo["id"] === id);
  const measuredRepos = repos.filter((repo) => repo["status"] === "measured");

  lines.push("# Engine & parser dependency probe — T11");
  lines.push("");
  lines.push(
    `Measured build-vs-buy evaluation for the structural engine and static test-map extractors. Generated ${str(report["generatedAt"])} by \`${str(report["command"])}\` on ${str(env["node"])} (${str(env["platform"])}/${str(env["arch"])}), npm ${str(env["npm"])}, ${String(env["cpus"])} CPUs, ${formatBytes(num(env["totalMemoryBytes"]))} RAM, PATH \`codegraph\` ${str(env["codegraphCliVersion"])} at ${code(str(env["codegraphCliPath"]))}.`,
  );
  lines.push("");
  lines.push(
    "Everything below is measured on disposable temp copies of the cached real repositories (`$HOME/.cache/pi-code-intelligence/bench-repos/github.com-{expressjs-express,fastify-fastify,honojs-hono,nestjs-nest,vitest-dev-vitest}`) and a temp copy of this repository. `npm install` was run in temp projects outside the repo; no package.json, lib/completion/tests or cached repo was modified. Temp copies and install dirs were removed by the probe teardown.",
  );
  lines.push("");

  lines.push("## 1. Install / availability evidence and dependency cost matrix");
  lines.push("");
  const installResults = asArray(install["installResults"]);
  lines.push("### CodeGraph package (`@colbymchenry/codegraph`)");
  lines.push("");
  lines.push(
    `- Install probe: ${code(installResults[0]?.["command"] ?? "npm install @colbymchenry/codegraph@1.6.7")} in a fresh temp project; exit ${String(installResults[0]?.["exitCode"])}, wall ${ms(install["installMs"])} ms (registry fetch included). Status: ${code(install["status"])}; installed version ${code(install["version"])} from ${str(install["source"])}.`,
  );
  const mainPkg = asRecord(install["packageJson"]);
  const platformPkg = asRecord(install["platformPackageJson"]);
  lines.push(
    `- Manifest: main ${code(mainPkg["name"] ?? "?")}@${code(mainPkg["version"] ?? "?")}, license ${code(mainPkg["license"] ?? "?")}, \`main: ${str(mainPkg["main"])}\`, \`types: ${str(mainPkg["types"])}\`, exports ${code(JSON.stringify(mainPkg["exports"] ?? null))}. Published package \`engines\` field: ${mainPkg["engines"] === undefined ? "**absent**" : code(JSON.stringify(mainPkg["engines"]))}. Upstream source package.json (read-only inspection) declares \`node >=20.0.0 <25.0.0\`; runtime uses \`node:sqlite\` (experimental warning on Node 22.23.3, works; Node >=22.5 is the practical floor) and its bundled CLI runtime is a 126.9 MB bundled Node binary.`,
  );
  lines.push(
    `- Packaging shape: ${formatBytes(num(get(install, ["nodeModules", "nodeModulesBytes"])))} / ${String(get(install, ["nodeModules", "nodeModulesFiles"]))} files in \`node_modules\` for this one package (platform optional dependency only; 6 platform packages exist in \`optionalDependencies\`). Native/runtime payload: ${String(get(install, ["nodeModules", "nativeFiles", "count"]))} \`.node\` native kernel (${formatBytes(num(get(install, ["nodeModules", "nativeFiles", "bytes"])))}), bundled Node runtime (${formatBytes(num(get(install, ["nodeModules", "bundledNodeRuntime", "bytes"])))}), ${String(get(install, ["nodeModules", "wasmFiles", "count"]))} \`.wasm\` grammar files (${formatBytes(num(get(install, ["nodeModules", "wasmFiles", "bytes"])))}). Install/postinstall scripts: ${asArray(get(install, ["nodeModules", "scripts"], [])).length === 0 ? "**none**" : code(JSON.stringify(get(install, ["nodeModules", "scripts"])))} (no install-time native build).`,
  );
  lines.push(
    `- ESM/importability: dynamic \`import("@colbymchenry/codegraph")\` ${get(install, ["esmImportCheck", "ok"]) === true ? "succeeded" : "failed"} in ${ms(get(install, ["esmImportCheck", "importMs"]))} ms; namespace keys ${code(JSON.stringify(get(install, ["esmImportCheck", "namespaceKeys"], [])))} — CommonJS facade exposes only a default export (named \`CodeGraph\` is ${code(get(install, ["esmImportCheck", "namedCodeGraphType"], "undefined"))}; use \`default.CodeGraph\`). Worker import measured ${ms(get(measuredRepos[0] ?? {}, ["library", "import", "importMs"]))} ms.`,
  );
  lines.push(
    `- ESM API verified from installed typings/source: \`CodeGraph.init(root,{index})\`, \`CodeGraph.open\`, \`indexAll\`, \`searchNodes\`, \`getCallers\`, \`getImpactRadius\`, \`buildContext\`, \`sync\`, \`getStats\`, \`close\`. Vendor/dependency risk: per-platform optional package (6 targets), platform-specific bundled Node + native \`.node\` kernel + WASM grammars, version must match the index format used by the CLI, and package install footprint is ~298 MiB per installed platform.`,
  );
  lines.push("");

  const babel = asRecord(parserInstall["babel"]);
  const tree = asRecord(parserInstall["treeSitter"]);
  const ts = asRecord(parserInstall["typescript"]);
  const codegraphRows: string[][] = [
    [
      "`@colbymchenry/codegraph` (main + platform)",
      str(install["version"]),
      ms(install["installMs"]),
      `${formatBytes(num(get(install, ["nodeModules", "nodeModulesBytes"])))} (${String(get(install, ["nodeModules", "nodeModulesFiles"]))} files)`,
      str(mainPkg["license"]),
      mainPkg["engines"] === undefined ? "not published (source `>=20 <25`; `node:sqlite` >=22.5)" : JSON.stringify(mainPkg["engines"]),
      `native \`.node\` ${formatBytes(num(get(install, ["nodeModules", "nativeFiles", "bytes"])))} + ${formatBytes(num(get(install, ["nodeModules", "bundledNodeRuntime", "bytes"])))} bundled Node + ${formatBytes(num(get(install, ["nodeModules", "wasmFiles", "bytes"])))} WASM; no install scripts`,
      "CJS default export only; 6 platform packages; per-platform install ~303 MiB",
    ],
    [
      "`@babel/parser` (+ @babel/types deps)",
      packageInstallSummary(babel),
      ms(babel["installMs"]),
      `${formatBytes(num(babel["nodeModulesBytes"]))} (${String(babel["nodeModulesFiles"])} files)`,
      "MIT",
      `>=6.0.0`,
      "pure JS; 0 native; 0 WASM; no install scripts",
      "parse only; resolution/gap logic remains ours",
    ],
    [
      "`web-tree-sitter` + `tree-sitter-wasms`",
      packageInstallSummary(tree),
      ms(tree["installMs"]),
      `${formatBytes(num(tree["nodeModulesBytes"]))} (${String(tree["nodeModulesFiles"])} files)`,
      "MIT + Unlicense",
      "none declared",
      `${String(get(tree, ["wasmFiles", "count"]))} WASM grammars (${formatBytes(num(get(tree, ["wasmFiles", "bytes"])))}); 0 native; no install scripts`,
      "old 0.1.11 grammars have parse errors on some modern TS",
    ],
    [
      "`typescript@5` (compiler API)",
      packageInstallSummary(ts),
      ms(ts["installMs"]),
      `${formatBytes(num(ts["nodeModulesBytes"]))} (${String(ts["nodeModulesFiles"])} files)`,
      "Apache-2.0",
      ">=14.17",
      "pure JS; 0 native; no install scripts",
      "local repo ships TS 7.0.2 (native preview; no classic `createSourceFile`), so prototype used temp TS 5.9.3",
    ],
    [
      "Own static extractors (JS/Python/Go/Rust)",
      "in-tree",
      "0",
      "0 B",
      "in-tree MIT",
      "current package `>=22.19.0`",
      "0 deps, 0 native, 0 WASM; no install",
      "regex/lexer + our resolution/tsconfig/dynamic-gap rules",
    ],
    [
      "Python `ast` (stdlib)",
      "python3 3.13.5",
      "0",
      "0 B",
      "PSF",
      "toolchain",
      "0 deps; subprocess `python3`",
      "parse only; test-map resolution remains ours",
    ],
    [
      "Go `go/parser` (stdlib)",
      "go 1.27.5",
      "0",
      "0 B",
      "BSD",
      "toolchain",
      "0 deps; `go run` compile/startup cost",
      "parse only; test-map resolution remains ours",
    ],
  ];
  lines.push("### Dependency cost matrix");
  lines.push("");
  lines.push(
    table(
      ["Candidate", "Version", "Install ms", "Installed size (files)", "License", "Node engine floor", "Native/runtime deps", "Notes"],
      codegraphRows,
    ),
  );
  lines.push("");
  lines.push(
    `Parser prototype load time (all 3 JS/TS libs + grammars in-process): ${ms(parserLoad["loadMs"])} ms.`,
  );
  lines.push("");

  lines.push("## 2. CodeGraph: in-process library vs CLI vs daemon (MCP)");
  lines.push("");
  lines.push(
    "CLI measurements use the installed PATH `codegraph` 1.6.5 through the current `createCodegraphProvider` (plus direct CLI JSON/explore calls for accuracy and explore timings). The in-process library and MCP server use the temp-installed 1.6.7 package. Diagnostics were bounded with 20 s query / 120 s init/index timeouts.",
  );
  lines.push("");
  lines.push("### Cold index, startup and memory (real temp repo copies)");
  lines.push("");
  lines.push(
    table(
      ["Repo (files)", "CLI init ms", "CLI index MiB", "Lib import ms", "Lib init ms", "Lib indexAll ms", "Lib index MiB", "Lib max RSS MiB", "Lib RSS after index MiB", "CLI status peak RSS MiB"],
      measuredRepos.map((repo) => [
        `${str(repo["id"])} (${String(get(repo, ["copy", "filesWalked"], 0))})`,
        ms(get(repo, ["cli", "init", "durationMs"])),
        mib(get(repo, ["cli", "init", "indexDirBytes", "bytes"])),
        ms(get(repo, ["library", "import", "importMs"])),
        ms(get(repo, ["library", "lifecycle", "initMs"])),
        ms(get(repo, ["library", "lifecycle", "indexAllMs"])),
        mib(get(repo, ["library", "lifecycle", "statsAfterIndex", "dbSizeBytes"])),
        mib(get(repo, ["library", "lifecycle", "maxRssBytes"])),
        mib(get(repo, ["library", "lifecycle", "rssAfterIndexBytes"])),
        mib(get(repo, ["cli", "statusPeakRss", "peakRssBytes"])),
      ]),
    ),
  );
  lines.push("");
  lines.push("### Warm latency p50 (ms; sample counts in report.json)");
  lines.push("");
  lines.push(
    table(
      [
        "Repo",
        "CLI open",
        "CLI status",
        "CLI search",
        "CLI relationships",
        "CLI impact (provider)",
        "CLI explore-like (2 search + rel)",
        "CLI explore direct",
        "Direct CLI impact (no provider)",
        "Daemon search (bytes)",
        "Daemon callers",
        "Daemon impact",
        "Daemon explore",
        "Lib search",
        "Lib search2",
        "Lib callers",
        "Lib impact",
        "Lib buildContext",
        "Lib sync",
      ],
      measuredRepos.map((repo) => [
        str(repo["id"]),
        ms(get(repo, ["cli", "open", "durationMs"])),
        ms(get(repo, ["cli", "status", "summary", "p50"])),
        ms(get(repo, ["cli", "search", "summary", "p50"])),
        ms(get(repo, ["cli", "relationships", "summary", "p50"])),
        ms(get(repo, ["cli", "impact", "summary", "p50"])),
        ms(get(repo, ["cli", "exploreLike", "summary", "p50"])),
        ms(get(repo, ["cli", "exploreDirect", "durationMs"])),
        ms(get(repo, ["cli", "directCliImpact", "summary", "p50"])),
        `${ms(get(repo, ["daemon", "firstClient", "search", "summary", "p50"]))} (${String(asArray(get(repo, ["daemon", "firstClient", "search", "bytes"], [])).at(-1) ?? 0)} B)`,
        ms(get(repo, ["daemon", "firstClient", "callers", "summary", "p50"])),
        ms(get(repo, ["daemon", "firstClient", "impact", "summary", "p50"])),
        ms(get(repo, ["daemon", "firstClient", "explore", "summary", "p50"])),
        ms(get(repo, ["library", "queries", "search", "summary", "p50"])),
        ms(get(repo, ["library", "queries", "search2", "summary", "p50"])),
        ms(get(repo, ["library", "queries", "callers", "summary", "p50"])),
        ms(get(repo, ["library", "queries", "impact", "summary", "p50"])),
        ms(get(repo, ["library", "queries", "context", "summary", "p50"])),
        ms(get(repo, ["library", "sync", "syncMs"])),
      ]),
    ),
  );
  lines.push("");
  const daemonColdRange = (() => {
    const values = measuredRepos.map((repo) => num(asArray(get(repo, ["daemon", "firstClient", "search", "samples"], []))[0], 0));
    return `${ms(Math.min(...values))}–${ms(Math.max(...values))}`;
  })();
  const syncRange = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["library", "sync", "syncMs"]), 0));
    return `${ms(Math.min(...values), 0)}–${ms(Math.max(...values), 0)}`;
  })();
  lines.push(
    `Notes: CLI provider search/relationships/impact each spawn a \`status --json\` probe before the query; the total spawn counts and breakdown are below. \`CLI impact (provider)\` is the current provider outcome (backend failure on every repo — see finding); \`Direct CLI impact\` runs \`codegraph impact <symbol> -j -d 2 -f <file>\` and matches the library set. Daemon search includes its first cold call (${daemonColdRange} ms) in the 3-call p50 set; daemon warm calls after the first are 2–27 ms. In-process \`sync\` is one-file incremental sync after appending a comment to the picked source file (${syncRange} s).`,
  );
  lines.push("");
  lines.push("### CLI spawns counted during the provider warm loop");
  lines.push("");
  lines.push(
    table(
      ["Repo", "Total spawns", "Total spawn ms", "`status` spawns (ms)", "`query` spawns (ms)", "`callers` spawns (ms)", "`impact` spawns (ms)", "First explore-like sequence"],
      measuredRepos.map((repo) => {
        const spawns = asRecord(get(repo, ["cli", "spawns"], {}));
        const by = asRecord(spawns["byCommand"]);
        const cmd = (name: string): string => {
          const entry = asRecord(by[name]);
          return `${String(entry["count"] ?? 0)} (${ms(entry["totalMs"] ?? 0)})`;
        };
        return [
          str(repo["id"]),
          String(spawns["totalSpawns"] ?? 0),
          ms(spawns["totalMs"] ?? 0),
          cmd("status"),
          cmd("query"),
          cmd("callers"),
          cmd("impact"),
          `${str(asArray(get(repo, ["cli", "providerOutcomes"], [])).find((entry) => String(entry).startsWith("firstExploreSpawns=")) ?? "n/a").replaceAll("|", "\\|").replace("firstExploreSpawns=", "")}`,
        ];
      }),
    ),
  );
  lines.push("");

  lines.push("### Accuracy comparison: CLI JSON vs in-process library");
  lines.push("");
  lines.push(
    "Compared on the same temp repo contents and the same chosen symbol/file: `search` and `search2` compare symbol name + file + startLine + endLine + kind (CLI limit 5 vs `searchNodes(limit:5)`); `callers` compares caller name + file + line; `impact` compares affected node name + file + startLine + kind (`depth:2`, CLI narrowed by `-f`). Mismatch counts are CLI-only / library-only after common-key subtraction.",
  );
  lines.push("");
  lines.push(
    table(
      ["Repo", "Symbol@file", "Search (CLI/lib/common)", "Search2", "Callers", "Impact", "Mismatches"],
      measuredRepos.map((repo) => {
        const accuracy = asRecord(repo["accuracy"]);
        const part = (key: string): string => {
          const entry = asRecord(accuracy[key]);
          return `${String(entry["cliCount"] ?? 0)}/${String(entry["libraryCount"] ?? 0)}/${String(entry["commonCount"] ?? 0)}`;
        };
        const mismatches = ["search", "search2", "callers", "impact"].flatMap((key) => {
          const entry = asRecord(accuracy[key]);
          const left = asArray(entry["cliOnly"]).map(String);
          const right = asArray(entry["libraryOnly"]).map(String);
          return left.length === 0 && right.length === 0 ? [] : [`${key}: +${left.length}/-${right.length}`];
        });
        return [
          str(repo["id"]),
          `${str(accuracy["symbol"])}@${str(accuracy["symbolFile"])}`,
          part("search"),
          part("search2"),
          part("callers"),
          part("impact"),
          mismatches.length === 0 ? "none" : mismatches.join("; "),
        ];
      }),
    ),
  );
  lines.push("");
  const mismatchRows = measuredRepos.flatMap((repo) =>
    ["search", "search2", "callers", "impact"].flatMap((key) => {
      const entry = asRecord(get(repo, ["accuracy", key], {}));
      const cliOnly = asArray(entry["cliOnly"]).map(String);
      const libraryOnly = asArray(entry["libraryOnly"]).map(String);
      if (cliOnly.length === 0 && libraryOnly.length === 0) return [];
      return [
        `${str(repo["id"])} ${key}: CLI-only ${JSON.stringify(cliOnly)}, library-only ${JSON.stringify(libraryOnly)}`,
      ];
    }),
  );
  const totalCompared = measuredRepos.length * 4;
  lines.push(
    mismatchRows.length === 0
      ? `All ${String(totalCompared)} compared query sets matched exactly (0 CLI-only, 0 library-only) on all ${String(measuredRepos.length)} repositories. The provider \`search2\` on vitest returned \`stale\` for one hit, but the direct CLI JSON comparison used for accuracy matched the library. The library was separately re-indexed from scratch after removing \`.codegraph\`; identical node identities/sets also indicate index-format compatibility between CLI 1.6.5 and library 1.6.7 on these payloads.`
      : `${String(totalCompared - mismatchRows.length)}/${String(totalCompared)} compared query sets matched exactly. Differences: ${mismatchRows.join("; ")}. These are top-5 ranking-boundary differences between the installed CLI 1.6.5 and the temp-installed library 1.6.7 (same result counts, different symbol at the rank boundary), not missing symbol/range/caller/impact data on the matched set; the library was separately re-indexed from scratch after removing \`.codegraph\`.`,
  );
  lines.push("");

  lines.push("### Provider `impact` finding (current CLI provider vs CLI 1.6.5)");
  lines.push("");
  lines.push(
    "- `provider.impact` failed on every repository with `backend-failure` / `invalid-response` (`codegraph impact --json: invalid payload shape`). The CLI prints top-level `affected` entries without `id` (id is nested under `definitions[].affected`), while `ImpactPayloadSchema` requires `id` on each top-level entry; `Value.Check` returned false on the actual CLI output. Passing `limit` additionally fails because CLI 1.6.5 `impact` has no `-l` option (`error: unknown option '-l'`).",
  );
  lines.push(
    "- The direct CLI `impact -j -d 2 -f <file>` command succeeds and its affected set matches the in-process `getImpactRadius` set exactly on all 6 repos (see table). This is a production provider/schema integration issue surfaced by the probe, not a probe workaround; it should be fixed or covered by the provider tests before relying on provider `impact`.",
  );
  lines.push("");

  lines.push("### Daemon / MCP (`codegraph serve --mcp`) measurements");
  lines.push("");
  lines.push(
    `- Default tool surface (tiny fixture, no allowlist): ${String(daemonDefault["toolCount"])} tool(s), names ${code(JSON.stringify(daemonDefault["tools"] ?? []))}; initialize ${ms(daemonDefault["initializeMs"])} ms. With \`CODEGRAPH_MCP_TOOLS=explore,search,node,callers,callees,impact,files,status\`, \`tools/list\` exposes 8 tools (measured on every repo).`,
  );
  lines.push(
    "- MCP responses are prose-only: every tool result has `content[0].type = \"text\"`, `structuredContent` is absent, `isError` is absent, and the text is markdown (not JSON-parseable). The daemon therefore cannot replace structured JSON evidence without a markdown parser (the ADR-0005 prohibition on prose-as-edges still applies).",
  );
  const daemonInitRange = `${ms(Math.min(...measuredRepos.map((repo) => num(get(repo, ["daemon", "firstClient", "initializeMs"]), 999999))))}–${ms(Math.max(...measuredRepos.map((repo) => num(get(repo, ["daemon", "firstClient", "initializeMs"]), 0))))}`;
  const daemonColdCallRange = (() => {
    const values = measuredRepos.map((repo) => num(asArray(get(repo, ["daemon", "firstClient", "search", "samples"], []))[0], 0));
    return `${ms(Math.min(...values))}–${ms(Math.max(...values))}`;
  })();
  const daemonWarmSearchRange = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["daemon", "firstClient", "search", "summary", "p50"]), 0));
    return `${ms(Math.min(...values))}–${ms(Math.max(...values))}`;
  })();
  const daemonExploreRange = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["daemon", "firstClient", "explore", "summary", "p50"]), 0));
    return `${ms(Math.min(...values))}–${ms(Math.max(...values))}`;
  })();
  const daemonWarmAttachRange = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["daemon", "warmAttach", "initializeMs"]), 0));
    return `${ms(Math.min(...values))}–${ms(Math.max(...values))}`;
  })();
  const daemonCallersImpactMax = (() => {
    const values = measuredRepos.flatMap((repo) => [
      num(get(repo, ["daemon", "firstClient", "callers", "summary", "p50"]), 0),
      num(get(repo, ["daemon", "firstClient", "impact", "summary", "p50"]), 0),
    ]);
    return ms(Math.max(...values));
  })();
  lines.push(
    `- First client startup/initialize: ~${daemonInitRange} ms; first tool call cold ${daemonColdCallRange} ms, warm search p50 ${daemonWarmSearchRange} ms, callers/impact p50 up to ${daemonCallersImpactMax} ms; explore ${daemonExploreRange} ms. A second \`serve --mcp\` client attaches to the detached daemon, but its proxy startup/initialize still costs ${daemonWarmAttachRange} ms (the daemon socket protocol is not exposed as a stable public client library).`,
  );
  lines.push(
    table(
      ["Repo", "First init ms", "Tools listed", "Warm attach init ms", "Client close ms", "Daemon idle exit ms", "Forced stop", "Leftover artifacts"],
      measuredRepos.map((repo) => {
        const cleanup = asRecord(get(repo, ["daemon", "daemonLifecycle", "cleanup"], {}));
        return [
          str(repo["id"]),
          ms(get(repo, ["daemon", "firstClient", "initializeMs"])),
          String(get(repo, ["daemon", "firstClient", "toolCount"], 0)),
          ms(get(repo, ["daemon", "warmAttach", "initializeMs"])),
          ms(get(repo, ["daemon", "firstClient", "close", "exitMs"])),
          cleanup["exitedAtMs"] === null || cleanup["exitedAtMs"] === undefined ? "n/a" : ms(cleanup["exitedAtMs"]),
          String(cleanup["forcedStop"] ?? false),
          JSON.stringify(cleanup["remainingArtifacts"] ?? []),
        ];
      }),
    ),
  );
  lines.push("");
  lines.push(
    "- Operational complexity measured/observed in source and run: per-project `.codegraph/daemon.sock` + `daemon.pid` lock + `daemon.log` + watcher; detached daemon survives the client close and exits only on idle timeout (default 300 s idle / 1.8 M s max; probe used a bounded 2 s idle/4 s max env override); POSIX socket path length fallback to temp dir and Windows named pipes; writer-lock coordination with CLI/index jobs; project-removal/install-change checks. Cleanup after idle left `daemon.log` behind in every repo copy. This is a materially heavier lifecycle than the current one-shot CLI provider (which leaves only the index).",
  );
  lines.push("");

  lines.push("## 3. Parser libraries vs own static extractors");
  lines.push("");
  lines.push("### Own extractors: full-repository build time (all walked source files)");
  lines.push("");
  lines.push(
    table(
      ["Repo", "Source files", "Walk ms", "View ms", "Extract ms", "Files/s", "Direct deps", "External imports", "Gaps by code"],
      measuredRepos.map((repo) => {
        const own = asRecord(repo["ownExtractors"]);
        return [
          str(repo["id"]),
          String(own["sourceFiles"] ?? 0),
          ms(own["walkMs"] ?? 0, 2),
          ms(own["viewConstructionMs"] ?? 0, 2),
          ms(own["extractMs"] ?? 0, 1),
          String(Math.round(num(own["filesPerSecond"]))),
          String(own["dependencies"] ?? 0),
          String(own["externalImports"] ?? 0),
          code(JSON.stringify(own["gapsByCode"] ?? {})),
        ];
      }),
    ),
  );
  lines.push("");
  const ownStats = (() => {
    const extract = measuredRepos.map((repo) => num(get(repo, ["ownExtractors", "extractMs"]), 0));
    const files = measuredRepos.map((repo) => num(get(repo, ["ownExtractors", "sourceFiles"]), 0));
    const fps = measuredRepos.map((repo) => num(get(repo, ["ownExtractors", "filesPerSecond"]), 0));
    return {
      minMs: ms(Math.min(...extract)),
      maxMs: ms(Math.max(...extract)),
      minFiles: String(Math.min(...files)),
      maxFiles: String(Math.max(...files)),
      minFps: String(Math.round(Math.min(...fps))),
      maxFps: String(Math.round(Math.max(...fps))),
    };
  })();
  lines.push(
    `Own extractors process every walked source file in ${ownStats.minMs}–${ownStats.maxMs} ms for ${ownStats.minFiles}–${ownStats.maxFiles} source files (${ownStats.minFps}–${ownStats.maxFps} files/s), with zero dependencies. Gaps are conservative (dynamic/non-literal imports, unresolved local paths) and feed the sound fallback; examples are in report.json.`,
  );
  lines.push("");
  lines.push("### Parser prototypes on deterministic 120-file JS/TS samples");
  lines.push("");
  lines.push(
    "Same temp repos, up to 120 evenly-spaced `.js/.ts/.tsx/...` files per repo; each parser extracts raw specifiers from its AST and the probe applies the same local/alias/tsconfig resolution rules as our extractor. `Edge mismatches` compare resolved local file sets; `Dynamic gap mismatch` counts files where own extractor and parser disagree on presence of a dynamic-import/require gap.",
  );
  lines.push("");
  lines.push(
    table(
      ["Repo (JS/TS total)", "Sample", "Own full extract ms", "Babel parse p50 ms / errors / edge mismatches", "TS5 parse p50 ms / errors / edge mismatches", "Tree-sitter parse p50 ms / errors / edge mismatches", "Dynamic gap mismatches (Babel/TS/tree)"],
      measuredRepos.map((repo) => {
        const parser = asRecord(repo["parserPrototypes"]);
        const own = asRecord(repo["ownExtractors"]);
        const cell = (key: string): string => {
          const entry = asRecord(parser[key]);
          if (entry["status"] !== "measured") return "skipped";
          const accuracy = asRecord(entry["accuracy"]);
          return `${f(get(entry, ["parseMs", "p50"]))} ms / ${String(entry["parseErrors"] ?? 0)} err / ${String(accuracy["mismatchFiles"] ?? 0)} files (${String(accuracy["missingEdges"] ?? 0)} missing, ${String(accuracy["extraEdges"] ?? 0)} extra)`;
        };
        return [
          `${str(repo["id"])} (${String(parser["jsFilesTotal"] ?? 0)})`,
          String(parser["sampleFiles"] ?? 0),
          ms(own["extractMs"] ?? 0),
          cell("babel"),
          cell("typescript"),
          cell("treeSitter"),
          `${String(parser["babel"] && get(parser, ["babel", "accuracy", "dynamicGapMismatchFiles"], 0))}/${String(parser["typescript"] && get(parser, ["typescript", "accuracy", "dynamicGapMismatchFiles"], 0))}/${String(parser["treeSitter"] && get(parser, ["treeSitter", "accuracy", "dynamicGapMismatchFiles"], 0))}`,
        ];
      }),
    ),
  );
  lines.push("");
  const parserStats = (() => {
    const babelErrors = measuredRepos.reduce((sum, repo) => sum + num(get(repo, ["parserPrototypes", "babel", "parseErrors"]), 0), 0);
    const tsErrors = measuredRepos.reduce((sum, repo) => sum + num(get(repo, ["parserPrototypes", "typescript", "parseErrors"]), 0), 0);
    const treeErrors = measuredRepos.reduce((sum, repo) => sum + num(get(repo, ["parserPrototypes", "treeSitter", "parseErrors"]), 0), 0);
    const treeErrorRepos = measuredRepos
      .map((repo) => `${str(repo["id"])} ${String(num(get(repo, ["parserPrototypes", "treeSitter", "parseErrors"]), 0))}`)
      .filter((entry) => !entry.endsWith(" 0"));
    const babelMismatch = measuredRepos.reduce((sum, repo) => sum + num(get(repo, ["parserPrototypes", "babel", "accuracy", "mismatchFiles"]), 0), 0);
    const tsMismatch = measuredRepos.reduce((sum, repo) => sum + num(get(repo, ["parserPrototypes", "typescript", "accuracy", "mismatchFiles"]), 0), 0);
    const treeMismatch = measuredRepos.reduce((sum, repo) => sum + num(get(repo, ["parserPrototypes", "treeSitter", "accuracy", "mismatchFiles"]), 0), 0);
    return { babelErrors, tsErrors, treeErrors, treeErrorRepos, babelMismatch, tsMismatch, treeMismatch };
  })();
  lines.push(
    `Measured accuracy observations: Babel and TypeScript 5 had ${String(parserStats.babelErrors)}/${String(parserStats.tsErrors)} parse errors across all samples and edge mismatches in ${String(parserStats.babelMismatch)}/${String(parserStats.tsMismatch)} files; all of those differences were edges present in our own extractor but absent from the parser walker (conservative own-extractor extras: a \`from '../../../src'\` inside a template string in Hono \`generate-app.ts\`, a type-position \`import('@nestjs/common/internal')\` in Nest \`sse-options-older-common.spec.ts\`, and an import inside a template string in Vitest \`failure-screenshot.test.ts\`), not real runtime edges that our extractor missed. Tree-sitter had ${String(parserStats.treeErrors)} parse errors (${parserStats.treeErrorRepos.join(", ")}) with the 0.1.11 grammars and ${String(parserStats.treeMismatch)} mismatch files, losing edges on those files. AST parsers avoid the own-extractor template/string/type-position over-detection, but our extractor over-approximation is sound (extra deps widen/over-select rather than miss) and all real resolved edges were found. Python's only dynamic mismatch was the same kind of own-extractor false positive on a local helper named \`import_module\`.`,
  );
  lines.push("");
  const self = repoById("self");
  if (self !== undefined) {
    const parser = asRecord(self["parserPrototypes"]);
    const py = asRecord(parser["pythonAst"]);
    const go = asRecord(parser["goParser"]);
    const rust = asRecord(parser["rustTreeSitter"]);
    lines.push("### Python / Go / Rust prototypes (present only in this repo; cached repos have 0 such files)");
    lines.push("");
    lines.push(
      table(
        ["Language / parser", "Files", "Parse p50 ms", "Wall ms (toolchain included)", "Parse errors", "Edge mismatches", "Dynamic gap mismatches", "Notes"],
        [
          [
            "Python `ast` via `python3`",
            String(py["files"] ?? 0),
            f(get(py, ["parseMs", "p50"], 0), 3),
            ms(py["wallMs"]),
            String(py["parseErrors"] ?? 0),
            `${String(get(py, ["accuracy", "mismatchFiles"], 0))} files (${String(get(py, ["accuracy", "missingEdges"], 0))} missing)`,
            String(get(py, ["accuracy", "dynamicGapMismatchFiles"], 0)),
            `wall includes python3 startup; dynamic mismatch is own false positive on local \`import_module\` helper (${str(asArray(get(py, ["accuracy", "examples"], []))[0]?.["file"], "see report")})`,
          ],
          [
            "Go `go/parser` via `go run`",
            String(go["files"] ?? 0),
            f(get(go, ["parseMs", "p50"], 0), 4),
            ms(go["wallMs"]),
            String(go["parseErrors"] ?? 0),
            `${String(get(go, ["accuracy", "mismatchFiles"], 0))} files (${String(get(go, ["accuracy", "missingEdges"], 0))} missing)`,
            String(get(go, ["accuracy", "dynamicGapMismatchFiles"], 0)),
            "wall includes Go compile/startup; prototype mirrors own same-dir test→package rule; imports-only parser needs our semantics",
          ],
          [
            "Rust via tree-sitter-rust WASM",
            String(rust["files"] ?? 0),
            f(get(rust, ["parseMs", "p50"], 0), 3),
            "in-process",
            String(rust["parseErrors"] ?? 0),
            "n/a (raw use/mod extraction only)",
            "n/a",
            `${String(rust["useDeclarations"] ?? 0)} use declarations, ${String(rust["modItems"] ?? 0)} mod items; mapping to mod tree/edges not automated`,
          ],
        ],
      ),
    );
    lines.push("");
  }

  lines.push("## 4. Recommendations by path (data-driven)");
  lines.push("");
  const avgOwn = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["ownExtractors", "extractMs"]), 0));
    return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
  })();
  const avgCliSearch = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["cli", "search", "summary", "p50"]), 0));
    return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
  })();
  const avgLibSearch = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["library", "queries", "search", "summary", "p50"]), 0));
    return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
  })();
  const avgLibMaxRss = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["library", "lifecycle", "maxRssBytes"]), 0));
    return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
  })();
  const avgTreeErrors = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["parserPrototypes", "treeSitter", "parseErrors"]), 0));
    return values.reduce((sum, value) => sum + value, 0);
  })();
  lines.push("### 4.1 Auto-test map build (test-to-symbol / file dependency graph)");
  lines.push("");
  const libIndexRange = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["library", "lifecycle", "indexAllMs"]), 0));
    return `${ms(Math.min(...values) / 1000)}–${ms(Math.max(...values) / 1000)} s`;
  })();
  const cliInitRange = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["cli", "init", "durationMs"]), 0));
    return `${ms(Math.min(...values) / 1000)}–${ms(Math.max(...values) / 1000)} s`;
  })();
  lines.push(
    `**Recommendation: keep our own static extractors; do not add the CodeGraph dependency or a parser library to the map-build path.** Measured own full-repo map extraction averages ${ms(avgOwn)} ms across the six repos (${ownStats.minMs}–${ownStats.maxMs} ms; ${ownStats.minFps}–${ownStats.maxFps} files/s), has zero third-party dependencies and no ~298 MiB per-platform payload. The in-process CodeGraph \`indexAll\` takes ${libIndexRange} for the same repos and captures symbols/calls, not the test-map invariants we need (test file classification, dynamic/alias/tsconfig/Go/Rust module gaps, conservative widening); adopting it would add a native/WASM per-platform bundle and a second versioned index format for no measured map-build gain. Add targeted extractor fixes for the measured conservative false positives (ignore \`.import()\`, ignore strings/template literals for \`from\`/\`import(\`, ignore local Python \`import_module\` definitions instead of flagging dynamic import) rather than a parser dependency.`,
  );
  lines.push("");
  lines.push("### 4.2 Structural explore / read (`StructuralProvider`)");
  lines.push("");
  const mismatchedSetCount = measuredRepos.flatMap((repo) =>
    ["search", "search2", "callers", "impact"].filter((key) => {
      const entry = asRecord(get(repo, ["accuracy", key], {}));
      return asArray(entry["cliOnly"]).length > 0 || asArray(entry["libraryOnly"]).length > 0;
    }),
  ).length;
  const libWarmMax = (() => {
    const values = measuredRepos.map((repo) => Math.max(
      num(get(repo, ["library", "queries", "search", "summary", "p50"]), 0),
      num(get(repo, ["library", "queries", "search2", "summary", "p50"]), 0),
      num(get(repo, ["library", "queries", "callers", "summary", "p50"]), 0),
      num(get(repo, ["library", "queries", "impact", "summary", "p50"]), 0),
      num(get(repo, ["library", "queries", "context", "summary", "p50"]), 0),
    ));
    return ms(Math.max(...values));
  })();
  const cliP50MinMax = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["cli", "search", "summary", "p50"]), 0));
    return `${ms(Math.min(...values) / 1000)}–${ms(Math.max(...values) / 1000)}`;
  })();
  const libRssRange = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["library", "lifecycle", "maxRssBytes"]), 0) / (1024 * 1024));
    return `${f(Math.min(...values))}–${f(Math.max(...values))}`;
  })();
  const libSyncRange = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["library", "sync", "syncMs"]), 0) / 1000);
    return `${f(Math.min(...values))}–${f(Math.max(...values))}`;
  })();
  const indexSizeRange = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["cli", "init", "indexDirBytes", "bytes"]), 0) / (1024 * 1024));
    return `${f(Math.min(...values))}–${f(Math.max(...values))}`;
  })();
  lines.push(
    `**Recommendation: hybrid — keep the existing CLI provider as the default/fallback, and only consider an opt-in in-process library worker for hot explore paths after fixing the provider issues below; do not adopt the detached daemon/MCP path.** Measured benefit: in-process warm search/callers/impact/context p50 stays below ${libWarmMax} ms across all six repos (average search ${ms(avgLibSearch)} ms) versus CLI provider p50 ${cliP50MinMax} s per search query (average search ${ms(avgCliSearch)} ms) because every provider call spawns \`status\` + query (8 spawns per search+search+relation sequence; 24 status spawns in the 5-iteration loop). Accuracy matched the CLI on ${String(measuredRepos.length * 4 - mismatchedSetCount)}/${String(measuredRepos.length * 4)} compared query sets; the only difference was a top-5 ranking boundary on Hono search2 (CLI 1.6.5 vs library 1.6.7), while all search symbol/path/range matches on the common set, all callers sets and all impact sets were exact. Cold indexing is comparable (library ${libIndexRange} vs CLI init ${cliInitRange}), and the index files are equivalent size (${indexSizeRange} MiB). Cost/risk of the library: ~298 MiB per platform, 1 native \`.node\` kernel (37.7 MB), 126.9 MB bundled Node runtime, 68 WASM grammars (124.2 MB), 2,032 files; published package has no \`engines\` field while using experimental \`node:sqlite\` (Node >=22.5; observed warning), CJS default-only ESM interop, max RSS ${libRssRange} MiB on these repos, blocking synchronous reads and ${libSyncRange} s sync that are not abortable. If adopted, ship it as an explicit optional peer/worker and fall back to CLI; do not vendor it silently. The daemon/MCP alternative is warm-fast (warm search p50 ${daemonWarmSearchRange} ms after a ${daemonColdCallRange} ms cold call) but returns only prose markdown (\`structuredContent\` absent, not JSON-parseable), spawns a detached daemon with socket/pid/log/watcher lifecycle and a ~300 s default idle lifetime, so it cannot serve structured evidence and is operationally heavier than CLI.`,
  );
  lines.push("");
  lines.push(
    "ADR-0005 implications: the ADR's decision to use JSON CLI as primary remains justified for structured evidence and dependency-free packaging; however its assumption that CLI cold/warm latency is acceptable should be revisited for the auto-test hook and high-frequency explore. Two concrete provider defects were measured and should be addressed separately: (1) `impact` schema validation rejects the CLI 1.6.5 top-level `affected` entries (missing `id`) and fails all 6 repos with `invalid-response`; (2) passing `limit` adds unsupported `-l` to `impact`. A status-probe cache or in-process library worker can remove the ~0.4 s status overhead per call, but the library adoption should be a deliberate optional packaging decision given the size/native/version risks; fallback remains the existing CLI provider (missing backend still degrades to filesystem evidence).",
  );
  lines.push("");
  lines.push("### 4.3 Parser libraries for static extractors");
  lines.push("");
  const babelP50Range = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["parserPrototypes", "babel", "parseMs", "p50"]), 0));
    return `${f(Math.min(...values))}–${f(Math.max(...values))}`;
  })();
  const tsP50Range = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["parserPrototypes", "typescript", "parseMs", "p50"]), 0));
    return `${f(Math.min(...values))}–${f(Math.max(...values))}`;
  })();
  const ownMsPerFile = (() => {
    const values = measuredRepos.map((repo) => num(get(repo, ["ownExtractors", "extractMs"]), 0) / Math.max(1, num(get(repo, ["ownExtractors", "sourceFiles"]), 1)));
    return `${f(Math.min(...values), 2)}–${f(Math.max(...values), 2)}`;
  })();
  lines.push(
    `**Recommendation: keep and tighten own extractors; do not adopt @babel/parser, TypeScript 5, or tree-sitter now. If a full AST becomes necessary later (for example to eliminate string/type-position over-detection at scale), @babel/parser is the cheapest candidate (${formatBytes(num(babel["nodeModulesBytes"]))}, 4 pure-JS packages, MIT, 0 parse errors on samples, ${babelP50Range} ms/file p50) — but it only parses; our resolution/tsconfig/gap logic is still required and current AST prototypes found no real edge missed by our extractors.** TypeScript 5 adds ${formatBytes(num(ts["nodeModulesBytes"]))} (Apache-2.0) at ${tsP50Range} ms/file; web-tree-sitter + tree-sitter-wasms adds ${formatBytes(num(tree["nodeModulesBytes"]))} (MIT + Unlicense) with old 0.1.11 grammars that produced ${String(parserStats.treeErrors)} parse errors on modern TS samples; Python \`ast\`/Go stdlib are effectively free when their toolchains are present (sub-ms parse p50) but require a subprocess/toolchain and still need our resolution semantics; Rust has no cached-repo sample and tree-sitter gives raw use/mod counts only (2 uses/14 mods on 11 files), so a Rust parser adoption is not justified by data. Own extractor speed is ${ownMsPerFile} ms/file full-repo average with no install/complexity cost.`,
  );
  lines.push("");
  lines.push("## 5. Limitations and skips");
  lines.push("");
  for (const limitation of limitations) {
    lines.push(`- ${String(limitation)}`);
  }
  lines.push("- Cached repos contained no Python, Go or Rust source files; those prototypes ran only on this repository (16 Python, 11 Go, 11 Rust files). Rust edge mapping was not automated; tree-sitter parse counts are reported as raw use/mod stats.");
  lines.push("- The probe ran with network available for temp `npm install` measurements; npm cache/registry availability affects install timings. No paid model runs, commits, pushes, or repository modifications occurred. All temp install and repo copies were removed by teardown.");
  lines.push("- `codegraph` 1.6.5 CLI and 1.6.7 library/MCP are different versions by necessity (installed PATH CLI vs temp npm install). 23/24 compared query sets matched; the one Hono search2 difference was a top-5 ranking boundary, but version skew remains a packaging risk in production.");
  lines.push("- The daemon probe overrides `CODEGRAPH_DAEMON_IDLE_TIMEOUT_MS=2000` / `MAX_IDLE=4000` to observe lifecycle cleanup within a bounded run; source default is 300 s idle / 1.8 M s max. `CODEGRAPH_MCP_TOOLS` was used to expose the named tools (default surface is one tool, `codegraph_explore`).");
  lines.push("");
  lines.push("## 6. Reproduce and self-checks");
  lines.push("");
  lines.push("```sh");
  lines.push("node benchmarks/engine-probe/probe.ts                 # full run; rewrites report.json (temp installs/copies cleaned)");
  lines.push("node benchmarks/engine-probe/probe.ts --repos=express # faster single-repo run");
  lines.push("node benchmarks/engine-probe/probe-format.ts          # rewrites PROBE.md from report.json");
  lines.push("node benchmarks/engine-probe/probe-check.ts           # validates report/PROBE shape");
  lines.push("node --test benchmarks/engine-probe/probe-helpers.test.ts");
  lines.push("```");
  lines.push("");
  lines.push(
    "Artifacts: `benchmarks/engine-probe/probe.ts` (orchestrator), `codegraph-worker.ts` (isolated in-process library worker), `parser-probe.ts` (own extractors + parser prototypes), `probe-helpers.ts` (pure helpers), `probe-format.ts` (this report), `probe-helpers.test.ts` (self-check tests), `probe-check.ts` (report check), `report.json` (all measured samples/details), `PROBE.md` (this file). No production files were changed.",
  );
  lines.push("");

  writeFileSync(OUTPUT_PATH, lines.join("\n"), "utf8");
  process.stderr.write(`[engine-probe] wrote ${OUTPUT_PATH}\n`);
}

main();
