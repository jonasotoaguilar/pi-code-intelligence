import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { resolveIntent, structuralLookupTerms } from "../../../../lib/intelligence/intent/resolve.ts";
import { DEFAULT_EXPLORE_BUDGETS } from "../../../../lib/intelligence/retrieval/budgets.ts";

/**
 * E01b: the resolver extracts code signals in every script. Identifiers, paths and keys keep the
 * same shape they have in code, accented Latin prose stays whole, non-Latin prose is one term per
 * word, and the English tables only refine whole Latin-script words.
 *
 * The scenario mirrors the multilingual fixtures: the code signal is unchanged Latin text and only
 * the surrounding prose changes language.
 */

function intent(query: string) {
  return resolveIntent(query);
}

function terms(query: string): readonly string[] {
  return intent(query).terms;
}

function budgeted(query: string): readonly string[] {
  return terms(query).slice(0, DEFAULT_EXPLORE_BUDGETS.maxTerms);
}

describe("Unicode term extraction", () => {
  test("keeps accented Latin words whole instead of emitting ASCII fragments", () => {
    assert.deepEqual(terms("¿Dónde se define retries?"), ["retries", "Dónde", "se"]);

    const limit = terms("¿Dónde se define el límite de reintentos?");
    assert.ok(limit.includes("límite"), limit.join(","));
    assert.ok(limit.includes("Dónde"), limit.join(","));
    for (const fragment of ["nde", "mite", "reintento"]) {
      assert.equal(limit.includes(fragment), false, `${fragment} is a fragment, not a word`);
    }

    // A decomposed accent is one word too: the mark belongs to the letter it modifies.
    assert.ok(terms("¿Do\u0301nde se define retries?").includes("Do\u0301nde"));
  });

  test("tokenizes a non-Latin run as whole words instead of splitting or dropping it", () => {
    assert.deepEqual(terms("如何找到 会话刷新"), ["如何找到", "会话刷新"]);
    assert.deepEqual(terms("Где обновляется refreshSession?"), [
      "refreshSession",
      "refresh",
      "Session",
      "Где",
      "обновляется",
    ]);
  });

  test("never lets the English stopword table decide a word in another script", () => {
    // `中the` is one word in a mixed run; it is not the English stopword `the`.
    const mixed = terms("中the retries 查询");
    assert.ok(mixed.includes("中the"), mixed.join(","));
    assert.equal(mixed.includes("the"), false);
    assert.equal(mixed[0], "retries", mixed.join(","));

    // Camel-case splitting is a Latin-word rule too: `中The` is not a word plus `The`.
    const uppercase = terms("中The retries");
    assert.ok(uppercase.includes("中The"), uppercase.join(","));
    assert.equal(uppercase.includes("The"), false);
  });

  test("ranks a bare key ahead of prose in every script", () => {
    const queries = [
      "¿Dónde se define retries?",
      "如何设置 retries?",
      "Где настраивается retries?",
      "أين يتم تعيين retries؟",
    ];
    for (const query of queries) {
      assert.equal(budgeted(query).includes("retries"), true, `${query} budget: ${budgeted(query).join(",")}`);
      assert.equal(structuralLookupTerms(intent(query))[0], "retries", `${query} structural`);
    }
  });

  test("a path and a key both fit the two-term budget", () => {
    assert.equal(DEFAULT_EXPLORE_BUDGETS.maxTerms, 2);
    const query = "¿Dónde se define retries en config/gateway.json?";
    assert.deepEqual(budgeted(query), ["gateway.json", "retries"]);
    assert.deepEqual(intent(query).terms, ["gateway.json", "retries", "config", "gateway", "json"]);
  });

  test("mixed-language queries keep the same identifier and path terms as English (E-13)", () => {
    const english = "Where is retries defined in config/gateway.json?";
    const translations = [
      "¿Dónde se define retries en config/gateway.json?",
      "如何设置 retries 在 config/gateway.json 中?",
      "أين يتم تعيين retries في config/gateway.json؟",
    ];
    for (const query of translations) {
      assert.deepEqual(budgeted(query), budgeted(english), `${query} budget`);
      assert.deepEqual(
        structuralLookupTerms(intent(query)),
        structuralLookupTerms(intent(english)),
        `${query} structural`,
      );
    }

    // A key without a path has no surrounding path to share a budget with.
    for (const query of ["Where is retries defined?", "¿Dónde se define retries?", "如何设置 retries?"]) {
      assert.equal(terms(query)[0], "retries", `${query} terms: ${terms(query).join(",")}`);
    }
  });

  test("detects a question from the punctuation of every script", () => {
    const questions = [
      "Where is refreshSession implemented?",
      "¿Dónde se actualiza refreshSession?",
      "如何找到 refreshSession 的定义?",
      "这个函数做什么？",
      "refreshSession はどこで更新されますか？",
      "أين يتم تحديث refreshSession؟",
    ];
    for (const query of questions) {
      assert.equal(intent(query).shape, "question", `${query} shape`);
    }
    // Without its question mark the same sentence is prose, not a question.
    assert.equal(intent("أين يتم تحديث refreshSession").shape, "natural-language");
  });

  test("preserves the existing ordering rules for ASCII queries", () => {
    assert.deepEqual(terms("how does the session refresh middleware work"), ["session", "refresh", "middleware"]);
    assert.deepEqual(terms("what breaks if I rename rotateToken?"), ["rotateToken", "rotate", "Token"]);
    assert.deepEqual(terms("Where is refreshSession implemented?"), ["refreshSession", "refresh", "Session"]);
    assert.deepEqual(terms("where is src/session.ts implemented?"), ["session.ts", "src", "session"]);
    assert.deepEqual(terms("Wie funktioniert die Sitzung?"), ["Wie", "funktioniert", "die", "Sitzung"]);
  });
});
