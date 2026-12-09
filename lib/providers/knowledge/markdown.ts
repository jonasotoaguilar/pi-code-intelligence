/**
 * Bounded Markdown section scanner for the knowledge provider (ADR-0011 (b-i)).
 *
 * Rules, chosen so every returned range is the file's own bytes:
 * - ATX headings `#`..`######`, up to three spaces of indentation, optional closing sequence;
 *   `#hashtag` and `#######` are not headings.
 * - Setext headings: a paragraph line directly followed by a `=`/`-` underline.
 * - A leading YAML frontmatter block (`---` on line 1 closed by `---` or `...`) is one leading
 *   unit and is never a thematic break or a Setext heading.
 * - Fenced code is opaque: a closer uses the same character as the opener and is at least as
 *   long, so a `#` line inside a fence is not a heading.
 * - A four-space or tab indented line is code, never a heading.
 * - A section runs from its heading line to the line before the next heading of the same or
 *   higher level, so nested subsections stay inside their parent.
 * - Duplicate headings are distinguished by ancestry; two headings with the same ancestry path
 *   stay two units and the path is reported, because identity is ancestry plus the line range.
 *
 * Deliberately not handled (recorded limits): headings inside blockquotes or list items, HTML
 * blocks, reference definitions, tab-stop indentation and inline spans inside a title.
 */

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const THEMATIC_BREAK = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const LIST_MARKER = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/;

export interface MarkdownUnit {
  readonly kind: "frontmatter" | "section" | "unstructured";
  readonly level: number;
  readonly title: string;
  /** Outermost first, without the unit's own title. */
  readonly ancestry: readonly string[];
  readonly startLine: number;
  readonly endLine: number;
  /** The raw heading line, so extraction can re-verify the returned slice. */
  readonly headingLine: string;
  readonly notes: readonly string[];
}

export interface MarkdownScan {
  readonly units: readonly MarkdownUnit[];
  readonly notes: readonly string[];
}

interface Heading {
  readonly line: number;
  readonly level: number;
  readonly title: string;
  readonly style: "atx" | "setext";
}

/** `---` on line 1 closed by `---`/`...`: a frontmatter block, not a thematic break. */
function frontmatterClose(lines: readonly string[]): number {
  if (lines[0]?.trim() !== "---") {
    return -1;
  }
  for (let index = 1; index < lines.length; index += 1) {
    const trimmed = lines[index]?.trim();
    if (trimmed === "---" || trimmed === "...") {
      return index;
    }
  }
  return -1;
}

function fenceOpen(line: string): { char: string; length: number } | undefined {
  const match = FENCE_OPEN.exec(line);
  if (match === null) {
    return undefined;
  }
  const run = match[1] ?? "";
  const info = match[2] ?? "";
  // A backtick fence's info string may not contain a backtick (CommonMark).
  if (run.startsWith("`") && info.includes("`")) {
    return undefined;
  }
  return { char: run[0] ?? "`", length: run.length };
}

function isFenceClose(line: string, open: { char: string; length: number }): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (match === null) {
    return false;
  }
  const run = match[1] ?? "";
  return run[0] === open.char && run.length >= open.length;
}

function atxTitle(rest: string | undefined): string {
  return (rest ?? "").replace(/[ \t]+#+[ \t]*$/, "").trim();
}

function collectHeadings(lines: readonly string[], from: number, notes: string[]): Heading[] {
  const headings: Heading[] = [];
  let fence: { char: string; length: number; line: number } | undefined;
  let paragraphLine: number | undefined;

  for (let index = from; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (fence !== undefined) {
      if (isFenceClose(line, fence)) {
        fence = undefined;
      }
      continue;
    }
    const open = fenceOpen(line);
    if (open !== undefined) {
      fence = { ...open, line: index };
      paragraphLine = undefined;
      continue;
    }
    if (line.trim() === "") {
      paragraphLine = undefined;
      continue;
    }
    const atx = ATX.exec(line);
    if (atx !== null) {
      headings.push({
        line: index,
        level: (atx[1] ?? "#").length,
        title: atxTitle(atx[2]),
        style: "atx",
      });
      paragraphLine = undefined;
      continue;
    }
    const underline = SETEXT_UNDERLINE.exec(line);
    if (underline !== null && paragraphLine !== undefined) {
      headings.push({
        line: paragraphLine,
        level: (underline[1] ?? "=").startsWith("=") ? 1 : 2,
        title: (lines[paragraphLine] ?? "").trim(),
        style: "setext",
      });
      paragraphLine = undefined;
      continue;
    }
    if (
      /^(?: {4}|\t)/.test(line) ||
      THEMATIC_BREAK.test(line) ||
      LIST_MARKER.test(line) ||
      line.startsWith(">")
    ) {
      paragraphLine = undefined;
      continue;
    }
    paragraphLine = index;
  }

  if (fence !== undefined) {
    notes.push(`unterminated-fence:${fence.line + 1}`);
  }
  return headings;
}

/** Lines with a single trailing newline removed and CRLF normalised, so ranges match both copies. */
function contentLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/** `Outer > Inner > Title`: the qualified form a `section` selector may use. */
export function headingPath(ancestry: readonly string[], title: string): string {
  return [...ancestry, title].join(" > ");
}

export function scanMarkdown(source: string): MarkdownScan {
  const lines = contentLines(source);
  const notes: string[] = [];
  const units: MarkdownUnit[] = [];

  if (lines.length === 0) {
    return { units: [], notes: ["empty-document"] };
  }

  let bodyFrom = 0;
  const close = frontmatterClose(lines);
  if (close >= 0) {
    units.push({
      kind: "frontmatter",
      level: 0,
      title: "",
      ancestry: [],
      startLine: 1,
      endLine: close + 1,
      headingLine: "",
      notes: [],
    });
    notes.push("frontmatter");
    bodyFrom = close + 1;
  } else if (lines[0]?.trim() === "---") {
    notes.push("unterminated-frontmatter");
  }

  const headings = collectHeadings(lines, bodyFrom, notes);
  const stack: Heading[] = [];
  const sections: MarkdownUnit[] = [];

  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index];
    if (heading === undefined) {
      continue;
    }
    let endLine = lines.length;
    for (let next = index + 1; next < headings.length; next += 1) {
      const candidate = headings[next];
      if (candidate !== undefined && candidate.level <= heading.level) {
        endLine = candidate.line;
        break;
      }
    }
    while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= heading.level) {
      stack.pop();
    }
    const ancestry = stack.map((entry) => entry.title);
    stack.push(heading);
    sections.push({
      kind: "section",
      level: heading.level,
      title: heading.title,
      ancestry,
      startLine: heading.line + 1,
      endLine,
      headingLine: (lines[heading.line] ?? "").trim(),
      notes: heading.style === "setext" ? ["setext"] : [],
    });
  }

  const byPath = new Map<string, MarkdownUnit[]>();
  for (const section of sections) {
    const key = headingPath(section.ancestry, section.title);
    byPath.set(key, [...(byPath.get(key) ?? []), section]);
  }
  for (const [path, group] of byPath) {
    if (group.length > 1) {
      notes.push(`duplicate-heading-path:${path}`);
    }
  }

  units.push(...sections);
  if (sections.length === 0) {
    const startLine = bodyFrom + 1;
    if (startLine <= lines.length) {
      units.push({
        kind: "unstructured",
        level: 0,
        title: "",
        ancestry: [],
        startLine,
        endLine: lines.length,
        headingLine: "",
        notes: [],
      });
      notes.push("heading-free");
    }
  }

  return { units, notes };
}
