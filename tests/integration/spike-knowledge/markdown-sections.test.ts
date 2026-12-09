/**
 * SPIKE-07 question (b-i): can a bounded, dependency-free Markdown scanner return section ranges
 * that match the real bytes? Every expectation here is a line range read back from the fixture
 * text, never a re-rendered document. See ADR-0011.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { scanMarkdown, type MarkdownUnit } from "./markdown-probe.ts";
import { contentLines, countLines, lineAt } from "./support.ts";

/** Frontmatter, ATX, Setext, a fence, an indented-code line and duplicate headings by ancestry. */
const HANDBOOK = [
  "---",
  "title: Widget handbook",
  "tags:",
  "  - docs",
  "---",
  "# Project handbook",
  "",
  "Intro paragraph.",
  "",
  "## Configuration",
  "",
  "Set `retries` to three.",
  "",
  "```bash",
  "# not a heading",
  'echo "retries"',
  "```",
  "",
  "### Nested limits",
  "",
  "The retry budget is documented here.",
  "",
  "## Configuration",
  "",
  "Duplicate heading, different ancestry.",
  "",
  "Setext title",
  "-------------",
  "",
  "Setext body.",
  "",
  "    # indented code, not a heading",
  "",
  "## Setup",
  "",
  "### Retries",
  "",
  "Setup retries.",
  "",
  "## Deployment",
  "",
  "### Retries",
  "",
  "Deployment retries.",
  "",
].join("\n");

function units(source: string): readonly MarkdownUnit[] {
  return scanMarkdown(source).units;
}

function assertRange(source: string, unit: MarkdownUnit, expected: string): void {
  const actual = contentLines(source)
    .slice(unit.startLine - 1, unit.endLine)
    .join("\n");
  assert.equal(actual, expected, `${unit.title || unit.kind} range ${unit.startLine}-${unit.endLine}`);
}

test("every section range slices back to the fixture bytes", () => {
  const scan = scanMarkdown(HANDBOOK);
  const sections = scan.units.filter((unit) => unit.kind === "section");

  assert.deepEqual(
    sections.map((unit) => [unit.level, unit.title, [...unit.ancestry], unit.startLine, unit.endLine]),
    [
      [1, "Project handbook", [], 6, 44],
      [2, "Configuration", ["Project handbook"], 10, 22],
      [3, "Nested limits", ["Project handbook", "Configuration"], 19, 22],
      [2, "Configuration", ["Project handbook"], 23, 26],
      [2, "Setext title", ["Project handbook"], 27, 33],
      [2, "Setup", ["Project handbook"], 34, 39],
      [3, "Retries", ["Project handbook", "Setup"], 36, 39],
      [2, "Deployment", ["Project handbook"], 40, 44],
      [3, "Retries", ["Project handbook", "Deployment"], 42, 44],
    ],
  );

  // Heading lines are the file's own bytes: the ATX marker for ATX headings, the text line for
  // Setext headings (the underline is line 28, not part of the heading line).
  assert.equal(lineAt(HANDBOOK, 6), "# Project handbook");
  assert.match(lineAt(HANDBOOK, 6), /^# Project handbook$/);
  assert.equal(lineAt(HANDBOOK, 27), "Setext title");
  assert.equal(lineAt(HANDBOOK, 28), "-------------");

  // Every section starts with its title and the section body stays inside the range.
  for (const section of sections) {
    const first = lineAt(HANDBOOK, section.startLine);
    assert.ok(
      first.includes(section.title),
      `line ${section.startLine} should hold the heading ${JSON.stringify(section.title)}: ${JSON.stringify(first)}`,
    );
  }
  const firstConfiguration = sections[1];
  assert.ok(firstConfiguration !== undefined, "second section should be the first Configuration heading");
  assertRange(
    HANDBOOK,
    firstConfiguration,
    [
      "## Configuration",
      "",
      "Set `retries` to three.",
      "",
      "```bash",
      "# not a heading",
      'echo "retries"',
      "```",
      "",
      "### Nested limits",
      "",
      "The retry budget is documented here.",
      "",
    ].join("\n"),
  );
});

test("frontmatter is one leading unit and never a thematic break or Setext heading", () => {
  const scan = scanMarkdown(HANDBOOK);
  const frontmatter = scan.units[0];
  assert.deepEqual(frontmatter, {
    kind: "frontmatter",
    level: 0,
    title: "",
    ancestry: [],
    startLine: 1,
    endLine: 5,
    notes: [],
  });
  assert.deepEqual(scan.notes, ["frontmatter", "duplicate-heading-path:Project handbook > Configuration"]);
  // The closing `---` at line 5 is frontmatter, not a Setext underline for line 4.
  assert.ok(!scan.units.some((unit) => unit.title === "  - docs"));
  assert.equal(scan.units.filter((unit) => unit.kind === "section").length, 9);
});

test("fenced code is opaque: a `#` line inside it is not a heading", () => {
  const scan = scanMarkdown(HANDBOOK);
  assert.ok(!scan.units.some((unit) => unit.title === "not a heading"));
  // The fence belongs to the Configuration section, which ends after the nested subsection.
  const configuration = scan.units.find((unit) => unit.title === "Configuration" && unit.startLine === 10);
  assert.ok(configuration !== undefined, "first Configuration section is missing");
  assert.equal(configuration.endLine, 22);
});

test("an indented four-space line is code, not a heading", () => {
  const scan = scanMarkdown(HANDBOOK);
  assert.ok(!scan.units.some((unit) => unit.title.startsWith("indented code")));
});

test("a closer shorter than the opener, or of another character, does not close the fence", () => {
  const shorterCloser = ["# Title", "", "````md", "```js", "# still code", "````", "", "## After the fence", "", "tail"].join(
    "\n",
  );
  const scan = scanMarkdown(shorterCloser);
  assert.deepEqual(
    scan.units.map((unit) => [unit.level, unit.title, unit.startLine, unit.endLine]),
    [
      [1, "Title", 1, 10],
      [2, "After the fence", 8, 10],
    ],
  );
  assert.ok(!scan.units.some((unit) => unit.title === "still code"));
  assert.deepEqual(scan.notes, []);

  const tildeCloser = ["# Title", "", "```bash", "~~~", "# still code", "```", ""].join("\n");
  const tildeScan = scanMarkdown(tildeCloser);
  assert.deepEqual(
    tildeScan.units.map((unit) => [unit.level, unit.title, unit.startLine, unit.endLine]),
    [[1, "Title", 1, 6]],
  );
});

test("an unclosed fence runs to the end of the file and is reported", () => {
  const unclosed = ["# Title", "", "```bash", "echo a", "## not a heading", "tail"].join("\n");
  const scan = scanMarkdown(unclosed);
  assert.deepEqual(
    scan.units.map((unit) => [unit.level, unit.title, unit.startLine, unit.endLine]),
    [[1, "Title", 1, 6]],
  );
  assert.deepEqual(scan.notes, ["unterminated-fence:3"]);
});

test("CRLF and LF copies produce identical section ranges", () => {
  const lf = scanMarkdown(HANDBOOK);
  const crlfSource = HANDBOOK.replaceAll("\n", "\r\n");
  assert.ok(crlfSource.includes("\r\n"));
  assert.equal(countLines(crlfSource), countLines(HANDBOOK));
  const crlf = scanMarkdown(crlfSource);
  assert.deepEqual(crlf.units, lf.units);
  assert.deepEqual(crlf.notes, lf.notes);
});

test("a heading-free document is one unstructured unit covering the file", () => {
  const source = "A paragraph.\n\nMore text.\n";
  assert.deepEqual(units(source), [
    { kind: "unstructured", level: 0, title: "", ancestry: [], startLine: 1, endLine: 3, notes: [] },
  ]);
  assert.deepEqual(scanMarkdown(source).notes, ["heading-free"]);
});

test("ATX corners: #hashtag, seven hashes and a closing sequence", () => {
  const source = [
    "#hashtag is not a heading",
    "",
    "## Closing sequence ##",
    "",
    "####### seven hashes is not a heading",
    "",
    "#\tTab separated title",
    "",
  ].join("\n");
  assert.deepEqual(
    units(source).map((unit) => [unit.level, unit.title, unit.startLine, unit.endLine]),
    [
      [2, "Closing sequence", 3, 6],
      [1, "Tab separated title", 7, 7],
    ],
  );
});

test("duplicate headings with the same ancestry need the range to be identified", () => {
  const source = ["# Guide", "", "## Configuration", "", "one", "", "## Configuration", "", "two", ""].join("\n");
  const scan = scanMarkdown(source);
  const configurations = scan.units.filter((unit) => unit.title === "Configuration");
  assert.equal(configurations.length, 2);
  assert.deepEqual(
    configurations.map((unit) => [...unit.ancestry, unit.startLine, unit.endLine]),
    [
      ["Guide", 3, 6],
      ["Guide", 7, 9],
    ],
  );
  assert.deepEqual(scan.notes, ["duplicate-heading-path:Guide > Configuration"]);
});
