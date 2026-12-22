/**
 * Release smoke test for the packed artifact and the real Pi host loader.
 *
 * 1. `npm pack --dry-run --json` and compare the tarball contents with the
 *    `files` allowlist in package.json.
 * 2. Load `extensions/index.ts` in a real `pi --mode rpc` process with an isolated
 *    agent directory, so no credentials or model are involved, list the commands
 *    and invoke `code-intelligence doctor`.
 *
 * Run with `npm run smoke:pack`.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ensureWasmGrammar, extractWasmSyntaxFacts } from "../lib/code-intelligence/wasm-syntax.ts";

const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const COMMAND_NAME = "code-intelligence";
const DOCTOR_ARGUMENT = "doctor";
/** npm always packs these alongside the allowlist. */
const ALWAYS_PACKED = ["package.json"];
/** Roots that must never reach the published artifact. */
const FORBIDDEN_PREFIXES = ["tests/", "odd/", "scripts/", "node_modules/", ".git/"];
const HOST_TIMEOUT_MS = 120_000;

interface PackageManifest {
  version: string;
  files: string[];
  pi: { extensions: string[] };
}

interface NpmPackEntry {
  filename: string;
  files: Array<{ path: string }>;
}

function readManifest(): PackageManifest {
  const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as Partial<PackageManifest>;
  if (!Array.isArray(manifest.files) || !Array.isArray(manifest.pi?.extensions)) {
    throw new Error("package.json must declare `files` and `pi.extensions`");
  }
  return manifest as PackageManifest;
}

function walk(dir: string, prefix: string): string[] {
  const paths: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = posix.join(prefix, entry.name);
    if (entry.isDirectory()) {
      paths.push(...walk(join(dir, entry.name), relative));
    } else if (entry.isFile()) {
      paths.push(relative);
    }
  }
  return paths;
}

/** Expand the allowlist into the exact set of files the tarball may contain. */
export function expandAllowlist(packageRoot: string, allowlist: readonly string[]): string[] {
  const expected = new Set<string>(ALWAYS_PACKED);
  for (const entry of allowlist) {
    const relative = entry.replace(/^\.\//, "").replace(/\/$/, "");
    const absolute = join(packageRoot, relative);
    if (!existsSync(absolute)) {
      throw new Error(`allowlist entry does not exist: ${entry}`);
    }
    if (statSync(absolute).isDirectory()) {
      for (const file of walk(absolute, relative)) {
        expected.add(file);
      }
    } else {
      expected.add(relative);
    }
  }
  return [...expected].sort();
}

export function comparePackedFiles(expected: readonly string[], packed: readonly string[]): string[] {
  const problems: string[] = [];
  const expectedSet = new Set(expected);
  const packedSet = new Set(packed);

  for (const file of packed) {
    if (!expectedSet.has(file)) {
      problems.push(`unexpected file in tarball: ${file}`);
    }
  }
  for (const file of expected) {
    if (!packedSet.has(file)) {
      problems.push(`allowlisted file missing from tarball: ${file}`);
    }
  }
  for (const file of packed) {
    const forbidden = FORBIDDEN_PREFIXES.find((prefix) => file.startsWith(prefix));
    if (forbidden !== undefined) {
      problems.push(`forbidden path in tarball: ${file} (matches ${forbidden})`);
    }
  }
  return problems;
}

/** Grammars shipped as packed assets (`assets/grammars/tree-sitter-<g>.wasm`, via the `files` allowlist). */
export const ASSET_WASM_GRAMMARS: readonly string[] = Object.freeze([
  "arkts", "cfml", "cfquery", "cfscript", "cobol", "erlang", "luau", "nix", "pascal", "r", "terraform", "vbnet",
]);

/** Grammars supplied only by the installed `tree-sitter-wasms` dependency (never packed as assets). */
export const DEP_ONLY_WASM_GRAMMARS: readonly string[] = Object.freeze([
  "dart", "kotlin", "objc", "scala", "solidity", "swift",
]);

/**
 * Pure packed-WASM expectation check: every asset grammar must be in the
 * packed file list and every dep-only grammar file must be present in the
 * installed `tree-sitter-wasms` output. `installedDepFiles` holds basenames.
 */
export function packedWasmProblems(packed: readonly string[], installedDepFiles: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const packedSet = new Set(packed);
  for (const grammar of ASSET_WASM_GRAMMARS) {
    const file = `assets/grammars/tree-sitter-${grammar}.wasm`;
    if (!packedSet.has(file)) {
      problems.push(`packed WASM grammar missing from tarball: ${file} (${grammar})`);
    }
  }
  for (const grammar of DEP_ONLY_WASM_GRAMMARS) {
    const file = `tree-sitter-${grammar}.wasm`;
    if (!installedDepFiles.has(file)) {
      problems.push(`dependency WASM grammar missing from installed tree-sitter-wasms: node_modules/tree-sitter-wasms/out/${file} (${grammar})`);
    }
  }
  return problems;
}

/**
 * End-to-end packed-install WASM proof: load+parse one asset grammar
 * (arkts) and one dep-only grammar (swift) from `packageRoot` and require
 * real declarations. Returns clear problems; never throws for missing files.
 */
export async function verifyPackedWasmGrammars(packageRoot: string): Promise<string[]> {
  const problems: string[] = [];
  const depOutDir = join(packageRoot, "node_modules", "tree-sitter-wasms", "out");
  for (const grammar of DEP_ONLY_WASM_GRAMMARS) {
    if (!existsSync(join(depOutDir, `tree-sitter-${grammar}.wasm`))) {
      problems.push(`dependency WASM grammar missing from installed tree-sitter-wasms: node_modules/tree-sitter-wasms/out/tree-sitter-${grammar}.wasm (${grammar})`);
    }
  }
  const probes: readonly { grammar: string; source: string; wantDecl: string }[] = [
    { grammar: "arkts", source: `export class Greeter { greet(): string { return helper() } }\n`, wantDecl: "Greeter" },
    { grammar: "swift", source: `import Foundation\nclass Greeter { func greet() { helper() } }\n`, wantDecl: "Greeter" },
  ];
  for (const probe of probes) {
    const loaded = await ensureWasmGrammar(probe.grammar, { rootHint: packageRoot }).catch(() => false);
    if (!loaded) {
      problems.push(`packed WASM grammar failed to load: ${probe.grammar}`);
      continue;
    }
    const facts = extractWasmSyntaxFacts(probe.grammar, probe.source, { cacheScope: packageRoot });
    if (facts === null || !facts.declarations.some((d) => d.name === probe.wantDecl)) {
      problems.push(`packed WASM grammar ${probe.grammar} loaded but did not parse declaration ${probe.wantDecl}`);
    }
  }
  return problems;
}

function runNpmPackDryRun(): string[] {
  const result = spawnSync("npm", ["pack", "--dry-run", "--json"], {
    cwd: PACKAGE_ROOT,
    encoding: "utf8",
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(`npm pack --dry-run --json failed (${result.status})\n${result.stderr}`);
  }
  const entries = JSON.parse(result.stdout) as NpmPackEntry[];
  const first = entries[0];
  if (first === undefined) {
    throw new Error("npm pack --dry-run --json returned no entries");
  }
  return first.files.map((file) => file.path).sort();
}

interface RpcRecord {
  id?: string;
  type: string;
  command?: string;
  success?: boolean;
  data?: { commands?: Array<{ name: string; description?: string; source?: string }>; disposition?: string };
  method?: string;
  message?: string;
  error?: string;
}

function parseRecords(stdout: string): RpcRecord[] {
  const records: RpcRecord[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) {
      continue;
    }
    try {
      records.push(JSON.parse(trimmed) as RpcRecord);
    } catch {
      // Not a protocol record; stdout diagnostics are reported separately.
    }
  }
  return records;
}

interface HostSmokeResult {
  stderr: string;
  records: RpcRecord[];
  exitCode: number | null;
}

/** Load the extension in a real host process. No model, no credentials, isolated config dir. */
async function runHostSmoke(): Promise<HostSmokeResult> {
  const scratch = mkdtempSync(join(tmpdir(), "pi-code-intelligence-smoke-"));
  const agentDir = join(scratch, "agent");
  const piBinary = process.env.PI_BIN ?? "pi";

  try {
    const child = spawn(
      piBinary,
      [
        "--mode",
        "rpc",
        "--no-session",
        "--agent-dir",
        agentDir,
        "-e",
        join(PACKAGE_ROOT, "extensions", "index.ts"),
      ],
      {
        cwd: scratch,
        stdio: ["pipe", "pipe", "pipe"],
        // Test a standalone Pi install, not the launcher or agent home invoking this script.
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          HOME: scratch,
          USERPROFILE: scratch,
          PI_OFFLINE: "1",
        },
      },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.stdin.write(`${JSON.stringify({ id: "commands", type: "get_commands" })}\n`);
    child.stdin.write(
      `${JSON.stringify({ id: "doctor", type: "prompt", message: `/${COMMAND_NAME} ${DOCTOR_ARGUMENT}` })}\n`,
    );
    child.stdin.end();

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`${piBinary} did not finish within ${HOST_TIMEOUT_MS} ms. stderr: ${stderr}`));
      }, HOST_TIMEOUT_MS);
      child.on("error", (error: Error) => {
        clearTimeout(timer);
        reject(new Error(`cannot start ${piBinary}: ${error.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

    return { stderr, records: parseRecords(stdout), exitCode };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function hostDiagnostics(stderr: string): string[] {
  return stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("Warning: No models available.") && !line.startsWith("/") && !line.startsWith("See "));
}

async function main(): Promise<number> {
  const manifest = readManifest();
  const problems: string[] = [];

  const expected = expandAllowlist(PACKAGE_ROOT, manifest.files);
  const packed = runNpmPackDryRun();
  problems.push(...comparePackedFiles(expected, packed));

  for (const extensionPath of manifest.pi.extensions) {
    const relative = extensionPath.replace(/^\.\//, "");
    if (!packed.includes(relative)) {
      problems.push(`pi.extensions entry missing from tarball: ${extensionPath}`);
    }
    if (!existsSync(join(PACKAGE_ROOT, relative))) {
      problems.push(`pi.extensions entry does not resolve on disk: ${extensionPath}`);
    }
  }

  const depOutDir = join(PACKAGE_ROOT, "node_modules", "tree-sitter-wasms", "out");
  const installedDepFiles = new Set<string>();
  try {
    for (const entry of readdirSync(depOutDir)) installedDepFiles.add(entry);
  } catch { /* verifyPackedWasmGrammars reports each missing dep file */ }
  problems.push(...packedWasmProblems(packed, installedDepFiles));
  const wasmProblems = await verifyPackedWasmGrammars(PACKAGE_ROOT);
  problems.push(...wasmProblems);

  console.log(`pack: ${packed.length} files, allowlist ${expected.length} files, ${problems.length} problems`);
  console.log(`wasm smoke: ${wasmProblems.length === 0 ? "asset (arkts) + dep (swift) grammars load and parse" : `${String(wasmProblems.length)} problem(s)`}`);
  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(`  ${problem}`);
    }
    return 1;
  }

  const smoke = await runHostSmoke();
  const diagnostics = hostDiagnostics(smoke.stderr);
  const commands = smoke.records.find((record) => record.type === "response" && record.command === "get_commands");
  const registered = commands?.data?.commands?.find((command) => command.name === COMMAND_NAME);
  const notify = smoke.records.find(
    (record) => record.type === "extension_ui_request" && record.method === "notify",
  );
  const prompt = smoke.records.find((record) => record.type === "response" && record.command === "prompt");

  const hostProblems: string[] = [];
  if (smoke.exitCode !== 0) {
    hostProblems.push(`host exited with code ${smoke.exitCode}`);
  }
  if (commands?.success !== true) {
    hostProblems.push("get_commands did not succeed");
  }
  if (registered === undefined) {
    hostProblems.push(`command ${COMMAND_NAME} was not registered by the host`);
  }
  if (diagnostics.length > 0) {
    hostProblems.push(`host reported diagnostics: ${diagnostics.join(" | ")}`);
  }
  const report = notify?.message ?? "";
  for (const needle of ["doctor", `package version: ${manifest.version}`, "registerTool: present", "registerCommand: present"]) {
    if (!report.includes(needle)) {
      hostProblems.push(`doctor report missing ${JSON.stringify(needle)}`);
    }
  }
  if (prompt?.data?.disposition !== "handled") {
    hostProblems.push(`/${COMMAND_NAME} ${DOCTOR_ARGUMENT} was not handled as a command (no run should start)`);
  }

  console.log(`host smoke: pi ${COMMAND_NAME} ${DOCTOR_ARGUMENT} via --mode rpc, exit ${smoke.exitCode}`);
  console.log(`host smoke: registered command ${registered?.name ?? "(none)"} — ${registered?.description ?? ""}`);
  console.log(`host smoke: doctor report:\n${report.split("\n").map((line) => `    ${line}`).join("\n")}`);
  if (diagnostics.length > 0) {
    console.log(`host smoke: stderr diagnostics: ${diagnostics.join(" | ")}`);
  }

  if (hostProblems.length > 0) {
    for (const problem of hostProblems) {
      console.error(`  ${problem}`);
    }
    return 1;
  }

  console.log("smoke:pack: ok");
  return 0;
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && pathToFileURL(invokedPath).href === import.meta.url) {
  process.exitCode = await main();
}
