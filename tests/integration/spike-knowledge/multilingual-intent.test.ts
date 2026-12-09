/**
 * SPIKE-07 question (d): how does the current deterministic intent resolver behave on non-English
 * queries? The assertions are the resolver's actual output, not an expectation of what it should
 * do: term lists, shapes and the two-term retrieval budget are recorded so ADR-0011 can state
 * exactly what `E01b` has to change.
 *
 * The scenario is fixed: identifiers, paths and config keys are unchanged Latin text, and only the
 * surrounding prose is Spanish, Chinese, Japanese, Cyrillic, Arabic or German.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveIntent, structuralLookupTerms, wantsStructural } from "../../../lib/intelligence/intent/resolve.ts";
import { DEFAULT_EXPLORE_BUDGETS } from "../../../lib/intelligence/retrieval/budgets.ts";

/** What one query resolves to, for a compact assertion table. */
function resolved(query: string): {
  shape: string;
  mode: string;
  terms: readonly string[];
  structural: readonly string[];
  literal?: string;
} {
  const intent = resolveIntent(query);
  return {
    shape: intent.shape,
    mode: intent.mode,
    terms: intent.terms,
    structural: structuralLookupTerms(intent),
    ...(intent.literal === undefined ? {} : { literal: intent.literal }),
  };
}

test("an English question resolves to the identifier and two prose refinements", () => {
  assert.deepEqual(resolved("Where is refreshSession implemented?"), {
    shape: "question",
    mode: "hybrid",
    terms: ["refreshSession", "refresh", "Session"],
    structural: ["refreshSession"],
  });
});

test("Spanish prose contributes fragments of its own words as lookup terms", () => {
  // `¿Dónde` is split on the non-ASCII `¿` and `ó`, so `nde` survives as an identifier-like term.
  assert.deepEqual(resolved("¿Dónde se actualiza refreshSession?"), {
    shape: "question",
    mode: "hybrid",
    terms: ["refreshSession", "nde", "se", "actualiza", "refresh"],
    structural: ["refreshSession"],
  });
  // `¿Cómo` loses its first letter the same way.
  assert.deepEqual(resolved("¿Cómo funciona src/session.ts?"), {
    shape: "question",
    mode: "hybrid",
    terms: ["session.ts", "mo", "funciona", "src", "session"],
    structural: ["session.ts"],
  });
});

test("a Spanish query about a config key never looks the key up", () => {
  const query = "¿Dónde se define retries?";
  const intent = resolved(query);
  assert.deepEqual(intent, {
    shape: "question",
    mode: "hybrid",
    terms: ["nde", "se", "define", "retries"],
    structural: ["nde", "se", "define", "retries"],
  });
  // The pipeline looks up `maxTerms` terms structurally and the same number as text patterns
  // (lib/intelligence/retrieval/retrieve.ts), and both budgets are consumed by the fragments.
  const budget = DEFAULT_EXPLORE_BUDGETS.maxTerms;
  assert.equal(budget, 2);
  assert.deepEqual(intent.terms.slice(0, budget), ["nde", "se"]);
  assert.deepEqual(intent.structural.slice(0, budget), ["nde", "se"]);
  assert.equal(intent.structural.slice(0, budget).includes("retries"), false);
});

test("a path and a key survive Spanish prose, but the key still loses the budget", () => {
  const query = "¿Dónde se define retries en config/settings.json?";
  assert.deepEqual(resolved(query), {
    shape: "question",
    mode: "hybrid",
    terms: ["settings.json", "nde", "se", "define", "retries"],
    structural: ["settings.json"],
  });
  // `settings.json` is a strong term; the fragments beside it are not. The two-term budget then
  // spends one slot on a path and the other on a fragment, so the key is never looked up.
  const budget = DEFAULT_EXPLORE_BUDGETS.maxTerms;
  assert.deepEqual(resolved(query).terms.slice(0, budget), ["settings.json", "nde"]);
  assert.equal(resolved(query).terms.slice(0, budget).includes("retries"), false);
});

test("Chinese prose without a Latin identifier becomes one literal string", () => {
  const scan = resolved("如何找到会话刷新函数");
  assert.deepEqual(scan, {
    shape: "literal",
    mode: "textual",
    terms: ["如何找到会话刷新函数"],
    structural: ["如何找到会话刷新函数"],
    literal: "如何找到会话刷新函数",
  });
  // Only an ASCII `?` makes a question, so this is a literal and the whole sentence is the
  // lookup term: the tokenizer never splits it into searchable words.
  const intent = resolveIntent("如何找到会话刷新函数");
  assert.equal(wantsStructural(intent), true);
});

test("Chinese, Japanese, Cyrillic and Arabic prose add nothing; the identifier survives", () => {
  const cases: ReadonlyArray<readonly [string, string, readonly string[]]> = [
    ["如何找到 refreshSession 的定义?", "question", ["refreshSession", "refresh", "Session"]],
    ["refreshSession はどこで更新されますか？", "natural-language", ["refreshSession", "refresh", "Session"]],
    ["Где обновляется refreshSession?", "question", ["refreshSession", "refresh", "Session"]],
    ["أين يتم تحديث refreshSession؟", "natural-language", ["refreshSession", "refresh", "Session"]],
  ];
  for (const [query, shape, terms] of cases) {
    const intent = resolved(query);
    assert.equal(intent.shape, shape, `${query} should resolve to ${shape}`);
    assert.deepEqual(intent.terms, terms, `${query} terms`);
    assert.deepEqual(intent.structural, ["refreshSession"], `${query} structural terms`);
    // Every term the resolver keeps is ASCII: non-Latin prose is dropped, not tokenized.
    assert.ok(
      intent.terms.every((term) => /^[\x20-\x7E]+$/.test(term)),
      `${query} kept a non-ASCII term: ${intent.terms.join(",")}`,
    );
  }
});

test("German prose is kept whole, so function words become lookup terms", () => {
  assert.deepEqual(resolved("Wie funktioniert die Sitzung?"), {
    shape: "question",
    mode: "hybrid",
    terms: ["Wie", "funktioniert", "die", "Sitzung"],
    structural: ["Wie", "funktioniert", "die", "Sitzung"],
  });
  assert.deepEqual(resolved("Wo wird refreshSession aufgerufen?"), {
    shape: "question",
    mode: "hybrid",
    terms: ["refreshSession", "Wo", "wird", "aufgerufen", "refresh"],
    structural: ["refreshSession"],
  });
});

test("a Spanish sentence without punctuation falls back to a natural-language query", () => {
  assert.deepEqual(resolved("donde se actualiza refreshSession"), {
    shape: "natural-language",
    mode: "hybrid",
    terms: ["refreshSession", "donde", "se", "actualiza", "refresh"],
    structural: ["refreshSession"],
  });
});

test("accented Latin prose can lose the whole subject before the budget is applied", () => {
  // `límite` is fragmented into `mite`, and `reintentos` never fits in the five-term list.
  const intent = resolved("¿Dónde se define el límite de reintentos?");
  assert.deepEqual(intent.terms, ["nde", "se", "define", "el", "mite"]);
  assert.equal(intent.terms.includes("reintentos"), false);
  const budget = DEFAULT_EXPLORE_BUDGETS.maxTerms;
  assert.deepEqual(intent.terms.slice(0, budget), ["nde", "se"]);
});
