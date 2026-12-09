/**
 * SPIKE-07 question (d): how does the deterministic intent resolver behave on non-English
 * queries? The scenario is fixed: identifiers, paths and config keys are unchanged Latin text,
 * and only the surrounding prose is Spanish, Chinese, Japanese, Cyrillic, Arabic or German.
 *
 * These assertions pin the behaviour E01b requires: code signals are extracted first in every
 * script, accented and non-Latin words stay whole, and the question shape comes from the
 * punctuation rather than from an English word list. `tests/unit/intelligence/intent` covers the
 * same rules per script; this file keeps the end-to-end term sets on the shipped resolver.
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

test("Spanish prose is kept whole and the identifier still leads", () => {
  // `Dónde` and `Cómo` are single words; the accented letters never become fragment terms.
  assert.deepEqual(resolved("¿Dónde se actualiza refreshSession?"), {
    shape: "question",
    mode: "hybrid",
    terms: ["refreshSession", "actualiza", "refresh", "Session", "Dónde"],
    structural: ["refreshSession"],
  });
  assert.deepEqual(resolved("¿Cómo funciona src/session.ts?"), {
    shape: "question",
    mode: "hybrid",
    terms: ["session.ts", "funciona", "src", "session", "Cómo"],
    structural: ["session.ts"],
  });
});

test("a Spanish query about a config key keeps the key in the two-term budget", () => {
  const query = "¿Dónde se define retries?";
  const intent = resolved(query);
  assert.deepEqual(intent, {
    shape: "question",
    mode: "hybrid",
    terms: ["retries", "Dónde", "se"],
    structural: ["retries", "Dónde", "se"],
  });
  // The pipeline looks up `maxTerms` terms structurally and the same number as text patterns
  // (lib/intelligence/retrieval/retrieve.ts); the key now holds the first slot in both.
  const budget = DEFAULT_EXPLORE_BUDGETS.maxTerms;
  assert.equal(budget, 2);
  assert.deepEqual(intent.terms.slice(0, budget), ["retries", "Dónde"]);
  assert.deepEqual(intent.structural.slice(0, budget), ["retries", "Dónde"]);
  assert.equal(intent.structural.slice(0, budget).includes("retries"), true);
});

test("a path and a key both survive Spanish prose and the budget", () => {
  const query = "¿Dónde se define retries en config/settings.json?";
  assert.deepEqual(resolved(query), {
    shape: "question",
    mode: "hybrid",
    terms: ["settings.json", "retries", "config", "settings", "json"],
    structural: ["settings.json"],
  });
  // `settings.json` is the path shape, `retries` the config key: the two-term budget keeps both.
  const budget = DEFAULT_EXPLORE_BUDGETS.maxTerms;
  assert.deepEqual(resolved(query).terms.slice(0, budget), ["settings.json", "retries"]);
  assert.equal(resolved(query).terms.slice(0, budget).includes("retries"), true);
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
  // A space-free CJK run is one word; without `?` or `？` the query is not a question, and the
  // whole sentence is the lookup term. This is unchanged by E01b.
  const intent = resolveIntent("如何找到会话刷新函数");
  assert.equal(wantsStructural(intent), true);
});

test("Chinese, Japanese, Cyrillic and Arabic prose is tokenized as whole words beside the identifier", () => {
  const cases: ReadonlyArray<readonly [string, string, readonly string[]]> = [
    ["如何找到 refreshSession 的定义?", "question", ["refreshSession", "refresh", "Session", "如何找到", "的定义"]],
    ["refreshSession はどこで更新されますか？", "question", ["refreshSession", "refresh", "Session", "はどこで更新されますか"]],
    ["Где обновляется refreshSession?", "question", ["refreshSession", "refresh", "Session", "Где", "обновляется"]],
    ["أين يتم تحديث refreshSession؟", "question", ["refreshSession", "refresh", "Session", "أين", "يتم"]],
  ];
  for (const [query, shape, terms] of cases) {
    const intent = resolved(query);
    assert.equal(intent.shape, shape, `${query} should resolve to ${shape}`);
    assert.deepEqual(intent.terms, terms, `${query} terms`);
    assert.deepEqual(intent.structural, ["refreshSession"], `${query} structural terms`);
    // A non-Latin term is a whole word: it never mixes into an ASCII fragment of another word.
    const foreign = intent.terms.filter((term) => /[^\x00-\x7F]/.test(term));
    assert.ok(foreign.length > 0, `${query} should keep its own words`);
    assert.ok(
      foreign.every((term) => !/[A-Za-z]/.test(term)),
      `${query} split a non-Latin word into ASCII: ${foreign.join(",")}`,
    );
    assert.equal(intent.terms.includes("nde"), false, `${query} kept a fragment`);
  }
});

test("German prose is kept whole, so function words become lookup terms", () => {
  // German is pure ASCII, so the existing ordering rules apply unchanged.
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
  // This sentence is pure ASCII, so its terms are exactly what the ASCII rules always produced.
  assert.deepEqual(resolved("donde se actualiza refreshSession"), {
    shape: "natural-language",
    mode: "hybrid",
    terms: ["refreshSession", "donde", "se", "actualiza", "refresh"],
    structural: ["refreshSession"],
  });
});

test("accented Latin prose keeps the whole subject instead of fragments", () => {
  const intent = resolved("¿Dónde se define el límite de reintentos?");
  assert.deepEqual(intent.terms, ["reintentos", "Dónde", "límite", "se", "el"]);
  assert.ok(intent.terms.includes("límite"), intent.terms.join(","));
  for (const fragment of ["nde", "mite"]) {
    assert.equal(intent.terms.includes(fragment), false, `${fragment} is pushed out`);
  }
  const budget = DEFAULT_EXPLORE_BUDGETS.maxTerms;
  // The accented subject is whole; it is no longer a fragment that the budget can consume.
  assert.deepEqual(intent.terms.slice(0, budget), ["reintentos", "Dónde"]);
});
