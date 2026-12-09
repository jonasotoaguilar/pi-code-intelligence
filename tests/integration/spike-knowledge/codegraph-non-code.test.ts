/**
 * SPIKE-07 question (a): what does the installed CodeGraph actually index of non-code files?
 *
 * The fixture is a fresh temp project holding every format the amendment names plus one OpenAPI
 * document, one XML control and one TypeScript file that proves the index works. Every path
 * handed to the CLI passes the transport suite's `assertTempPath`, so no other checkout's
 * `.codegraph` is touched. The suite skips with the transport diagnostic when the CLI is absent.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import {
  createFixture,
  NON_CODE_FILES,
  NON_CODE_MARKER,
  parseJson,
  runCodegraph,
  SKIP_REASON,
  type Fixture,
} from "./support.ts";
import { codegraphAvailable } from "./support.ts";
import { countLines, sliceLines } from "./support.ts";

interface NodePayload {
  kind: string;
  name: string;
  qualifiedName: string;
  filePath: string;
  language: string;
  startLine: number;
  endLine: number;
}

interface QueryHitPayload {
  node: NodePayload;
  score: number;
}

interface FilePayload {
  path: string;
  isTest: boolean;
  language: string;
  nodeCount: number;
  size: number;
  errors: string[];
}

interface NonCodeStatusPayload {
  initialized: boolean;
  version?: string;
  fileCount?: number;
  nodeCount?: number;
  nodesByKind?: Record<string, number>;
  languages?: string[];
  filesByLanguage?: Record<string, number>;
  parsedFilesByLanguage?: Record<string, number>;
  unparsedLanguages?: string[];
  pendingChanges: { added: number; modified: number; removed: number };
  index: { state: string; filesWithParseErrors: number };
}

const available = await codegraphAvailable();
const skip = available ? false : SKIP_REASON;

let fixture: Fixture | undefined;

function root(): string {
  assert.ok(fixture !== undefined, "fixture was not created");
  return fixture.root;
}

function read(relativePath: string): string {
  assert.ok(fixture !== undefined, "fixture was not created");
  return fixture.read(relativePath);
}

async function status(): Promise<NonCodeStatusPayload> {
  const result = await runCodegraph(["status", "--json", root()], { cwd: root() });
  assert.equal(result.code, 0, `codegraph status failed: ${result.stderr}`);
  return parseJson<NonCodeStatusPayload>(result, "status");
}

async function files(): Promise<FilePayload[]> {
  const result = await runCodegraph(["files", "--json", "-p", root()], { cwd: root() });
  assert.equal(result.code, 0, `codegraph files failed: ${result.stderr}`);
  return parseJson<FilePayload[]>(result, "files");
}

async function query(term: string): Promise<QueryHitPayload[]> {
  const result = await runCodegraph(["query", "--json", "-p", root(), term], { cwd: root() });
  assert.equal(result.code, 0, `codegraph query ${term} failed: ${result.stderr}`);
  return parseJson<QueryHitPayload[]>(result, `query ${term}`);
}

before(async () => {
  // The fixture is written even when the CLI is missing, so the format matrix is still asserted;
  // every case that needs the index skips instead.
  fixture = createFixture("cg-spike07-noncode-", NON_CODE_FILES);
  if (!available) {
    return;
  }
  const init = await runCodegraph(["init", "-y", fixture.root], { cwd: fixture.root });
  assert.equal(init.code, 0, `codegraph init failed: ${init.stderr}`);
});

after(() => {
  fixture?.cleanup();
});

test("the fixture holds every probed format", () => {
  assert.deepEqual(
    NON_CODE_FILES.map((file) => file.relativePath).sort(),
    [
      "Dockerfile",
      "README.md",
      "config/data.xml",
      "config/pyproject.toml",
      "config/settings.json",
      "config/setup.ini",
      "config/values.yaml",
      "notes.txt",
      "openapi.yaml",
      "page.mdx",
      "src/index.ts",
    ],
  );
  assert.ok(read("README.md").includes(NON_CODE_MARKER));
  assert.ok(read("config/settings.json").includes(NON_CODE_MARKER));
});

test("only code, YAML and XML files are discovered and reported", { skip }, async () => {
  const listed = await files();
  assert.deepEqual(
    listed.map((entry) => [entry.path, entry.language, entry.nodeCount]),
    [
      ["config/data.xml", "xml", 1],
      ["config/values.yaml", "yaml", 0],
      ["openapi.yaml", "yaml", 0],
      ["src/index.ts", "typescript", 3],
    ],
  );

  const current = await status();
  assert.equal(current.initialized, true);
  assert.match(current.version ?? "", /^1\.6\./);
  assert.equal(current.fileCount, 4);
  assert.equal(current.nodeCount, 4);
  assert.deepEqual(current.nodesByKind, { constant: 1, function: 1, file: 2 });
  assert.deepEqual(current.languages, ["typescript", "xml", "yaml"]);
  assert.deepEqual(current.filesByLanguage, { typescript: 1, xml: 1, yaml: 2 });
  // YAML and XML produce no parsed symbols, yet they are not reported as unparsed languages.
  assert.deepEqual(current.parsedFilesByLanguage, { typescript: 1 });
  assert.deepEqual(current.unparsedLanguages, []);
  assert.equal(current.index.state, "complete");
  assert.deepEqual(current.pendingChanges, { added: 0, modified: 0, removed: 0 });

  // `--strict` exits 0, so it does not flag the unparsed YAML/XML files either.
  const strict = await runCodegraph(["status", "--strict", root()], { cwd: root() });
  assert.equal(strict.code, 0, `status --strict should accept this index: ${strict.stderr}`);
});

test("Markdown, JSON, TOML, plain text, MDX, INI and extensionless files are invisible", { skip }, async () => {
  // One marker appears in every non-code file, so an empty answer is a statement about indexing.
  assert.deepEqual(await query(NON_CODE_MARKER), []);
  for (const term of ["Configuration", "retries", "values", "openapi", "operationId", "widget-service"]) {
    const hits = await query(term);
    for (const hit of hits) {
      assert.notEqual(hit.node.filePath, "config/values.yaml");
      assert.notEqual(hit.node.filePath, "openapi.yaml");
    }
  }
  // The only `retries`-like node is the TypeScript constant; no document or config node exists.
  const retries = await query("retries");
  assert.deepEqual(
    retries.map((hit) => [hit.node.kind, hit.node.name, hit.node.filePath, hit.node.startLine, hit.node.endLine]),
    [["constant", "RETRIES", "src/index.ts", 1, 1]],
  );
  assert.deepEqual(await query("values"), []);
  assert.deepEqual(await query("openapi"), []);
  assert.deepEqual(await query("operationId"), []);
});

test("code ranges are accurate and file nodes carry the known +1 endLine quirk", { skip }, async () => {
  const hits = await query("listWidgets");
  const hit = hits[0];
  assert.ok(hit !== undefined, "listWidgets should be found");
  assert.deepEqual(
    [hit.node.kind, hit.node.filePath, hit.node.startLine, hit.node.endLine],
    ["function", "src/index.ts", 3, 5],
  );
  const source = read("src/index.ts");
  assert.equal(sliceLines(source, hit.node.startLine, hit.node.endLine), "export function listWidgets(): string[] {\n  return [];\n}");
  assert.ok(sliceLines(source, hit.node.startLine, hit.node.endLine).includes("listWidgets"));

  // This fixture's TypeScript file has no trailing newline, so its `file` node range is exact.
  assert.equal(countLines(source), 5);
  assert.equal(source.endsWith("\n"), false);
  const fileHits = await query("index");
  const fileNode = fileHits.find((entry) => entry.node.kind === "file");
  assert.ok(fileNode !== undefined, "the TypeScript file node should be found");
  assert.deepEqual([fileNode.node.startLine, fileNode.node.endLine], [1, 5]);

  // The XML file ends with a newline, and its `file` node ends one line past the last content
  // line: the `endLine = lines + 1` quirk ADR-0007 recorded applies to the phantom last line.
  const xml = read("config/data.xml");
  assert.equal(countLines(xml), 1);
  assert.equal(xml.endsWith("\n"), true);
  const xmlHits = await query("data");
  const xmlNode = xmlHits.find((entry) => entry.node.kind === "file" && entry.node.filePath === "config/data.xml");
  assert.ok(xmlNode !== undefined, "the XML file node should be found");
  assert.deepEqual([xmlNode.node.startLine, xmlNode.node.endLine], [1, 2]);
});

test("a YAML document is reported by `files` but cannot be queried", { skip }, async () => {
  const listed = await files();
  const yaml = listed.filter((entry) => entry.language === "yaml");
  assert.deepEqual(
    yaml.map((entry) => entry.path),
    ["config/values.yaml", "openapi.yaml"],
  );
  assert.ok(yaml.every((entry) => entry.nodeCount === 0 && entry.errors.length === 0));
  // No node exists for the YAML file, so a query for its base name returns the code files only.
  assert.deepEqual(await query("values.yaml"), []);
  assert.deepEqual(await query("widget-service"), []);
});
