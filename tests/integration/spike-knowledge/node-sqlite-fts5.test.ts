/**
 * SPIKE-07 question (c): is SQLite FTS5 available in the built-in `node:sqlite` on the runtime
 * that runs the suite? The same script was run by hand on Node 22.23.4 and 26.8.1; this case is
 * the executable record for whichever of them runs `npm run test:integration`.
 *
 * It also records the tokenizer behaviour that a future multilingual index would inherit, because
 * "FTS5 is available" and "FTS5 can search these languages" are different claims. See ADR-0011.
 */

import assert from "node:assert/strict";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { test } from "node:test";

type Row = Record<string, SQLOutputValue>;

function text(row: Row, column: string): string {
  const value = row[column];
  assert.equal(typeof value, "string", `column ${column} is not text: ${String(value)}`);
  return value as string;
}

function number(row: Row, column: string): number {
  const value = row[column];
  assert.equal(typeof value, "number", `column ${column} is not numeric: ${String(value)}`);
  return value as number;
}

test("node:sqlite creates an FTS5 table and bm25() ranks without a flag", () => {
  // The suite runs `node --test`, so reaching this line already proves no flag is required.
  assert.deepEqual(
    process.execArgv.filter((argument) => argument.includes("sqlite")),
    [],
    `the suite must not load node:sqlite behind a flag: ${process.execArgv.join(" ")}`,
  );

  const database = new DatabaseSync(":memory:");
  try {
    database.exec(
      "CREATE VIRTUAL TABLE docs USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2')",
    );
    const insert = database.prepare("INSERT INTO docs(title, body) VALUES (?, ?)");
    insert.run("Config", "Set retries to three");
    insert.run("Guía", "La actualización de la sesión");
    insert.run("会话", "如何刷新会话");
    insert.run("Arabic", "تحديث الجلسة");

    const ranked = database
      .prepare("SELECT rowid, bm25(docs) AS score FROM docs WHERE docs MATCH ? ORDER BY score")
      .all("retries OR actualizacion");
    assert.deepEqual(
      ranked.map((row) => [number(row, "rowid"), number(row, "score") < 0]),
      [
        [1, true],
        [2, true],
      ],
    );
    const scores = ranked.map((row) => number(row, "score"));
    assert.ok(
      (scores[0] ?? 0) <= (scores[1] ?? 0),
      `bm25 scores should order best first: ${JSON.stringify(scores)}`,
    );

    // `bm25()` only exists for an FTS5 table, so its answer is the availability proof.
    assert.deepEqual(
      database
        .prepare("SELECT rowid FROM docs WHERE docs MATCH ?")
        .all("actualizacion")
        .map((row) => number(row, "rowid")),
      [2],
    );

    const compileOptions = database
      .prepare("PRAGMA compile_options")
      .all()
      .map((row) => text(row, "compile_options"));
    assert.ok(
      compileOptions.includes("ENABLE_FTS5"),
      `the bundled SQLite should report ENABLE_FTS5: ${compileOptions.join(",")}`,
    );
  } finally {
    database.close();
  }
});

test("the unicode61 tokenizer folds accents but keeps a run of CJK characters as one token", () => {
  const database = new DatabaseSync(":memory:");
  try {
    database.exec("CREATE VIRTUAL TABLE docs USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2')");
    const insert = database.prepare("INSERT INTO docs(title, body) VALUES (?, ?)");
    insert.run("Config", "Set retries to three");
    insert.run("Guía", "La actualización de la sesión");
    insert.run("会话", "如何刷新会话");
    database.exec("CREATE VIRTUAL TABLE vocab USING fts5vocab(docs, 'row')");
    const terms = database
      .prepare("SELECT term FROM vocab ORDER BY term")
      .all()
      .map((row) => text(row, "term"));

    // Accents are folded, so an unaccented query matches accented content.
    assert.ok(terms.includes("actualizacion"), `accent folding failed: ${terms.join(",")}`);
    assert.ok(terms.includes("sesion"), `accent folding failed: ${terms.join(",")}`);
    assert.ok(terms.includes("guia"), `accent folding failed: ${terms.join(",")}`);
    // A Chinese sentence without spaces stays one token, so a substring query cannot match it.
    assert.ok(terms.includes("如何刷新会话"), `CJK run should be one token: ${terms.join(",")}`);
    assert.deepEqual(
      database
        .prepare("SELECT rowid FROM docs WHERE docs MATCH ?")
        .all("刷新")
        .map((row) => number(row, "rowid")),
      [],
    );
    assert.deepEqual(
      database
        .prepare("SELECT rowid FROM docs WHERE docs MATCH ?")
        .all("会话")
        .map((row) => number(row, "rowid")),
      [3],
    );
  } finally {
    database.close();
  }
});
