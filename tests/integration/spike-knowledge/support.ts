/**
 * Fixtures shared by the SPIKE-07 feasibility probes.
 *
 * Every fixture lives in its own `mkdtemp` root under the OS temp directory and removes it in
 * `cleanup`; the CodeGraph runner re-checks the root with the transport suite's
 * `assertTempPath`, so a real checkout's pre-existing `.codegraph` is never read, indexed or
 * mutated. No probe reaches the network and none calls a model.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  assertTempPath,
  codegraphAvailable,
  parseJson,
  runCodegraph,
  SKIP_REASON,
} from "../codegraph/support.ts";

export { assertTempPath, codegraphAvailable, parseJson, runCodegraph, SKIP_REASON };

export interface FixtureFile {
  readonly relativePath: string;
  readonly content: string;
}

export interface Fixture {
  readonly root: string;
  read(relativePath: string): string;
  cleanup(): void;
}

export function createFixture(prefix: string, files: readonly FixtureFile[]): Fixture {
  const root = mkdtempSync(join(tmpdir(), prefix));
  assertTempPath(root);
  const write = (relativePath: string, content: string): void => {
    const target = join(root, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  for (const file of files) {
    write(file.relativePath, file.content);
  }
  return {
    root,
    read: (relativePath: string) => readFileSync(join(root, relativePath), "utf8"),
    cleanup(): void {
      assertTempPath(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/**
 * One fixture for question (a): every format the amendment claims to cover, plus an OpenAPI
 * document, plus one TypeScript file that proves the index itself works. Each non-code file
 * carries the same marker so one query can prove whether the graph holds it at all.
 */
export const NON_CODE_MARKER = "spike07_marker";

export const NON_CODE_FILES: readonly FixtureFile[] = [
  {
    relativePath: "README.md",
    content: [
      "# Project handbook",
      "",
      `Intro paragraph: ${NON_CODE_MARKER}.`,
      "",
      "## Configuration",
      "",
      "Set `retries` to three.",
      "",
      "## Configuration",
      "",
      "A duplicate heading with different ancestry.",
      "",
    ].join("\n"),
  },
  {
    relativePath: "openapi.yaml",
    content: [
      "openapi: 3.1.0",
      "info:",
      "  title: Widget API",
      "  version: 1.0.0",
      "paths:",
      "  /widgets:",
      "    get:",
      "      operationId: listWidgets",
      "      responses:",
      "        '200':",
      "          description: A list of widgets",
      "",
    ].join("\n"),
  },
  {
    relativePath: "config/settings.json",
    content: [
      "{",
      '  "service": {',
      '    "name": "widget-service",',
      '    "marker": "spike07_marker",',
      '    "retries": 3',
      "  }",
      "}",
      "",
    ].join("\n"),
  },
  {
    relativePath: "config/values.yaml",
    content: ["service:", "  name: widget-service", `  marker: ${NON_CODE_MARKER}`, "  retries: 3", ""].join(
      "\n",
    ),
  },
  {
    relativePath: "config/pyproject.toml",
    content: ["[service]", 'name = "widget-service"', `marker = "${NON_CODE_MARKER}"`, "retries = 3", ""].join(
      "\n",
    ),
  },
  {
    relativePath: "notes.txt",
    content: `Widget pipeline notes: ${NON_CODE_MARKER} and the retry budget.\n`,
  },
  {
    relativePath: "page.mdx",
    content: [`# MDX page`, "", `<Callout>${NON_CODE_MARKER} retries are capped.</Callout>`, ""].join("\n"),
  },
  {
    relativePath: "config/setup.ini",
    content: ["[service]", `marker = ${NON_CODE_MARKER}`, "retries = 3", ""].join("\n"),
  },
  {
    relativePath: "Dockerfile",
    content: ["FROM node:26", `ENV MARKER=${NON_CODE_MARKER}`, "ENV RETRIES=3", ""].join("\n"),
  },
  {
    relativePath: "src/index.ts",
    content: ["export const RETRIES = 3;", "", "export function listWidgets(): string[] {", "  return [];", "}"].join(
      "\n",
    ),
  },
  {
    // Not in the amendment's format list: included because the probe found it is discovered
    // while Markdown and JSON are not, so the coverage statement would otherwise be incomplete.
    relativePath: "config/data.xml",
    content: `<widgets marker="${NON_CODE_MARKER}" />\n`,
  },
];

/**
 * Lines with a single trailing newline removed and CRLF normalised, so line numbers are the
 * same for an LF and a CRLF copy of a document.
 */
export function contentLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/** Number of real content lines: a single trailing newline does not add a line. */
export function countLines(text: string): number {
  return contentLines(text).length;
}

/** A 1-based inclusive line slice, exactly as the file stores it. */
export function sliceLines(text: string, startLine: number, endLine: number): string {
  const lines = text.split("\n");
  return lines.slice(startLine - 1, endLine).join("\n");
}

export function lineAt(text: string, line: number): string {
  const lines = text.split("\n");
  const value = lines[line - 1];
  if (value === undefined) {
    throw new Error(`line ${line} does not exist in a ${lines.length}-line text`);
  }
  return value;
}
