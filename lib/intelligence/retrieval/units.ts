import type { Evidence } from "../../../contracts/evidence.ts";
import { isConfigurationKey, type KnowledgeKind } from "./routing.ts";

/**
 * What non-code evidence says, read for the two ranking extensions of plan §6 E01: the vocabulary
 * an expansion signal may rest on (step four) and the novelty of a unit that restates code
 * evidence the answer already carries.
 *
 * Only extracted units are read, and only their verified text: a heading, a key path or an explicit
 * line range. Nothing here fetches, re-reads or interprets a document, so the same units always
 * yield the same vocabulary and the same restatements.
 */

/** One extracted non-code unit, kept beside the candidate its evidence produced. */
export interface KnowledgeUnit {
  /** The evidence id, which is also the candidate id the pipeline collected. */
  readonly id: string;
  readonly kind: KnowledgeKind;
  readonly relativePath: string;
  readonly text: string;
}

/** Names a document can reference; tokens are split where no word can continue in any script. */
const TOKEN_SPLIT = /[^\p{L}\p{M}\p{Nd}\p{Pc}$.:-]+/u;

/** An identifier may carry a path separator (`Session::refresh`) or a qualifier (`session.Store`). */
const NAMED_TOKEN = /^[A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)*$/;

function tokens(text: string): string[] {
  return text
    .split(TOKEN_SPLIT)
    .map((token) => token.replace(/^[.:-]+|[.:-]+$/g, ""))
    .filter((token) => token.length > 0);
}

/**
 * A token a document references as a name rather than a word. The resolver's own code-shape rule
 * (`lib/intelligence/intent/resolve.ts`) is not exported and is outside this change's edit surface,
 * so the reader restates it here for text found in a document: an underscore, a digit, a case hump
 * or a qualification marks a name, and an ordinary lowercase English word never does.
 */
export function isNamedIdentifier(token: string): boolean {
  if (token.length < 4 || !NAMED_TOKEN.test(token)) {
    return false;
  }
  if (token.includes("::")) {
    return true;
  }
  if (/[_$]/.test(token) || /\d/.test(token) || /[a-z][A-Z]/.test(token)) {
    return true;
  }
  // `session.Store` and `workers.permissions` are qualified; each segment must be a word.
  return token.includes(".") && token.split(/\.|::/).every((part) => part.length >= 2);
}

function mentions(text: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(?<![\\p{L}\\p{M}\\p{Nd}\\p{Pc}])${escaped}(?![\\p{L}\\p{M}\\p{Nd}\\p{Pc}])`,
    "iu",
  ).test(text);
}

/** The extracted units one knowledge pool answered with, in the order the pool collected them. */
export function knowledgeUnits(items: readonly Evidence[]): KnowledgeUnit[] {
  const units: KnowledgeUnit[] = [];
  for (const item of items) {
    if (item.kind !== "document-section" && item.kind !== "configuration") {
      continue;
    }
    const ref = item.refs[0];
    const kind = ref?.contentKind;
    if (ref === undefined || (kind !== "docs" && kind !== "config")) {
      continue;
    }
    units.push({ id: item.id, kind, relativePath: ref.relativePath, text: item.text });
  }
  return units;
}

/** What the retrieved units say that an expansion signal can rest on. */
export interface UnitVocabulary {
  /** Queried terms a unit names as a whole word, in query order. */
  readonly terms: readonly string[];
  /** Configuration keys a unit mentions, in text order. */
  readonly keys: readonly string[];
  /** Names a unit references, in text order; a key is a key, not a name. */
  readonly identifiers: readonly string[];
}

/** The vocabulary of the units this call retrieved. An empty list yields an empty vocabulary. */
export function unitVocabulary(
  units: readonly KnowledgeUnit[],
  terms: readonly string[],
): UnitVocabulary {
  const named: string[] = [];
  const keys: string[] = [];
  const identifiers: string[] = [];

  for (const term of terms) {
    if (units.some((unit) => mentions(unit.text, term))) {
      named.push(term);
    }
  }
  for (const unit of units) {
    for (const token of tokens(unit.text)) {
      if (isConfigurationKey(token)) {
        if (!keys.includes(token)) {
          keys.push(token);
        }
        continue;
      }
      if (isNamedIdentifier(token) && !identifiers.includes(token)) {
        identifiers.push(token);
      }
    }
  }
  return { terms: named, keys, identifiers };
}

/**
 * Units that restate a symbol the code evidence already answers, mapped to that symbol. A unit that
 * repeats a name already returned as primary evidence adds no new evidence, so it is a novelty
 * signal for the ranker, not a second answer. The comparison is a whole-token, case-insensitive
 * match, so a document that merely shares a substring never counts as a restatement.
 */
export function restatingUnits(
  units: readonly KnowledgeUnit[],
  codeNames: ReadonlyMap<string, string>,
): Map<string, string> {
  const restating = new Map<string, string>();
  if (codeNames.size === 0) {
    return restating;
  }
  for (const unit of units) {
    const present = new Set(tokens(unit.text).map((token) => token.toLowerCase()));
    for (const [lowered, symbol] of codeNames) {
      if (present.has(lowered)) {
        restating.set(unit.id, symbol);
        break;
      }
    }
  }
  return restating;
}
