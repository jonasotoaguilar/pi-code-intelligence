import { hashLabel } from "./annotation.ts";

/**
 * E02: what a `read` result may claim about the span it returned, and the one constraint a document
 * may contribute.
 *
 * Every line here restates a fact the knowledge provider verified against the current bytes — a
 * heading ancestry, a key path, an exact line range and the hash it was checked against. Nothing is
 * inferred from an extension, a file name or the text alone, and a claim that cannot be verified is
 * absent instead of guessed.
 */

/** One verified unit, in the shape a caller reads straight off the provider's evidence. */
export interface VerifiedUnit {
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly contentHash: string;
  readonly parser: string;
  /** Markdown: the heading ancestry, outermost first, including the unit's own title. */
  readonly headingAncestry?: readonly string[];
  /** JSON/YAML/TOML: the recorded pointer or key path; `""` is the whole JSON document. */
  readonly propertyPath?: string;
}

/** The one line naming a document section or a configuration value, with its verified location. */
export function unitLine(unit: VerifiedUnit): string | undefined {
  const where = `verified lines ${unit.startLine}-${unit.endLine} (${unit.parser}, ${hashLabel(unit.contentHash)})`;
  if (unit.headingAncestry !== undefined && unit.headingAncestry.length > 0) {
    return `Document ${unit.relativePath}: section "${unit.headingAncestry.join(" > ")}" — ${where}`;
  }
  if (unit.propertyPath !== undefined) {
    const label =
      unit.propertyPath === "" ? 'the whole document (pointer "")' : `key path "${unit.propertyPath}"`;
    return `Configuration ${unit.relativePath}: ${label} — ${where}`;
  }
  return undefined;
}

/** A span as an evidence reference and an extracted unit carry it, plus where it was read. */
export interface VerifiedSpan {
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly contentHash: string;
  readonly unit: Pick<VerifiedUnit, "parser" | "headingAncestry" | "propertyPath">;
}

/**
 * The unit line of one verified span. Both halves of the owned `read` name a span through this, so a
 * selector result and a plain read can never describe the same span differently.
 */
export function spanUnitLine(span: VerifiedSpan): string | undefined {
  return unitLine({
    relativePath: span.relativePath,
    startLine: span.startLine,
    endLine: span.endLine,
    contentHash: span.contentHash,
    parser: span.unit.parser,
    ...(span.unit.headingAncestry === undefined ? {} : { headingAncestry: span.unit.headingAncestry }),
    ...(span.unit.propertyPath === undefined ? {} : { propertyPath: span.unit.propertyPath }),
  });
}

/* -------------------------------------------------------------------------- */
/* Related constraint                                                         */
/* -------------------------------------------------------------------------- */

/** Vocabulary a documented requirement uses. Prose without one of these is description, not a rule. */
const NORMATIVE = /\b(?:must|shall|required|requires|never|always|may\s+not|must\s+not|cannot)\b/iu;

/** A constraint is one short sentence, not a paragraph copied out of a document. */
export const MAX_CONSTRAINT_CHARS = 300;

export interface ConstraintDocument {
  readonly relativePath: string;
  readonly contentHash: string;
  /** The document's own verified text, as the provider returned it. */
  readonly text: string;
  /** 1-based line of the text's first line; absent means the document starts at line 1. */
  readonly startLine?: number;
}

export interface RelatedConstraintQuery {
  /** The one document this call already read; no second document is consulted. */
  readonly document: ConstraintDocument;
  /** Terms the returned bytes and the document must share. Empty means no suggestion at all. */
  readonly terms: readonly string[];
  /** What the tool returned, so a requirement it already carries is never repeated. */
  readonly returnedText: string;
}

function esc(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function mentions(text: string, term: string): boolean {
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{Nd}\\p{Pc}])${esc(term)}(?![\\p{L}\\p{M}\\p{Nd}\\p{Pc}])`, "iu").test(text);
}

/**
 * The first documented requirement the document carries that the returned bytes do not, or
 * `undefined`. At most one is ever returned, it always names the file, the line and the hash it was
 * verified against, and a document that states no requirement about the term contributes nothing.
 */
export function relatedConstraintLine(query: RelatedConstraintQuery): string | undefined {
  const terms = query.terms.filter((term) => term.length > 0);
  if (terms.length === 0) {
    return undefined;
  }
  const startLine = query.document.startLine ?? 1;
  const lines = query.document.text.replace(/\r\n?/gu, "\n").split("\n");
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line.length < 12 || line.length > MAX_CONSTRAINT_CHARS) {
      continue;
    }
    if (!NORMATIVE.test(line) || !terms.some((term) => mentions(line, term))) {
      continue;
    }
    if (query.returnedText.includes(line)) {
      continue;
    }
    return (
      `Related constraint ${query.document.relativePath} line ${startLine + index}: "${line}" ` +
      `(${hashLabel(query.document.contentHash)})`
    );
  }
  return undefined;
}

/* -------------------------------------------------------------------------- */
/* What a plain read may claim                                                */
/* -------------------------------------------------------------------------- */

/** One selector a plain read can be resolved by, from the range's own first line. */
export type ReadCandidate =
  | { readonly kind: "section"; readonly selector: { readonly section: string } }
  | { readonly kind: "key"; readonly selector: { readonly propertyPath: string } };

/** ATX heading, up to three spaces of indentation, optional closing sequence. */
const ATX_HEADING = /^ {0,3}#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*$/u;
/** A YAML/TOML key at column zero, or a TOML table header; both are addressable without escaping. */
const CONFIG_KEY = /^([A-Za-z_$][A-Za-z0-9_$-]*)[ \t]*[:=]/u;
const CONFIG_TABLE = /^\[([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\][ \t]*$/u;

/**
 * The unit a plain read begins at, when the range's first line is that unit's own heading or key.
 * This is a *candidate*: the provider decides whether it exists, and its verified range is what the
 * annotation states. A range that starts inside a unit carries no claim, because the provider's
 * published surface resolves named selectors and never enumerates a document.
 */
export function readCandidate(text: string): ReadCandidate | undefined {
  const first = (text.split("\n", 1)[0] ?? "").replace(/\r$/u, "");
  const heading = ATX_HEADING.exec(first);
  if (heading !== null) {
    const title = (heading[1] ?? "").trim();
    return title === "" ? undefined : { kind: "section", selector: { section: title } };
  }
  const table = CONFIG_TABLE.exec(first);
  if (table !== null) {
    const path = table[1] ?? "";
    return path === "" ? undefined : { kind: "key", selector: { propertyPath: path } };
  }
  const key = CONFIG_KEY.exec(first);
  if (key !== null) {
    const name = key[1] ?? "";
    return name === "" ? undefined : { kind: "key", selector: { propertyPath: name } };
  }
  return undefined;
}

const MIN_TERM_LENGTH = 3;
const MAX_TERMS = 2;

function pushTerm(terms: string[], candidate: string): void {
  const term = candidate.trim().toLowerCase();
  if (term.length < MIN_TERM_LENGTH || terms.includes(term)) {
    return;
  }
  terms.push(term);
}

/**
 * The discovery terms a constraint lookup may use: the leaf of a key path, or the words of the file
 * name. They are what a document has to mention for the constraint to be about this result.
 */
export function pathTerms(relativePath: string, propertyPath?: string): readonly string[] {
  const terms: string[] = [];
  if (propertyPath !== undefined) {
    const segments = propertyPath
      .split(/[./[\]]/u)
      .map((segment) => segment.replace(/\\(.)/gu, "$1"))
      .filter((segment) => segment.length > 0);
    const leaf = segments[segments.length - 1];
    if (leaf !== undefined) {
      pushTerm(terms, leaf);
    }
    return terms;
  }
  const base = relativePath.split("/").pop() ?? relativePath;
  const stem = base.replace(/\.[^.]*$/u, "");
  for (const part of stem.split(/[^A-Za-z0-9]+/u)) {
    if (terms.length >= MAX_TERMS) {
      break;
    }
    pushTerm(terms, part);
  }
  return terms;
}
