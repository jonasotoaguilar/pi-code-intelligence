import assert from "node:assert/strict";
import { test } from "node:test";

import { runStorageProbe } from "../../benchmarks/storage/storage-probe.ts";

test("storage probe: small synthetic corpus, report shape and invariants", async () => {
  const report = await runStorageProbe({
    syntheticFileCount: 12,
    includeRepo: false,
    iterations: 50,
  });

  assert.equal(typeof report.generatedAt, "string");
  assert.ok(report.nodeVersion.startsWith("v"), report.nodeVersion);
  assert.ok(report.sqliteVersion.length > 0, report.sqliteVersion);
  assert.equal(report.scratchDirsRemoved, true);

  const corpus = report.synthetic.corpus;
  assert.equal(corpus.fileCount, 12);
  assert.ok(corpus.totalBytes > 0);
  assert.ok(Number.isFinite(corpus.coldBuildMs) && corpus.coldBuildMs >= 0);
  assert.ok(Number.isFinite(corpus.warmReopenReadMs));

  // Incremental manifest invariants (S58 / eb346f4): no-change writes nothing
  // and keeps the revision; one changed file bumps revision by one, writes
  // exactly one row, and leaves every unchanged row untouched.
  assert.equal(corpus.manifestNoChange.revisionAfter, corpus.manifestNoChange.revisionBefore);
  assert.equal(corpus.manifestNoChange.rowsWritten, 0);
  assert.equal(
    corpus.manifestOneChange.revisionAfter,
    corpus.manifestOneChange.revisionBefore + 1,
  );
  assert.equal(corpus.manifestOneChange.rowsWritten, 1);
  assert.equal(corpus.manifestOneChange.unchangedRowsRewritten, 0);

  // Fact persistence happened and is counted.
  assert.equal(corpus.facts.count, 12);
  assert.ok(corpus.facts.apiCalls >= 12);
  assert.ok(Number.isFinite(corpus.facts.perFileWriteMs));
  assert.ok(Number.isFinite(corpus.facts.perFileLookupMs));

  // Database on disk, WAL handling measured.
  assert.ok(corpus.storage.dbBytes > 0, `dbBytes=${corpus.storage.dbBytes}`);
  assert.ok(Number.isFinite(corpus.storage.checkpointMs));
  assert.ok(corpus.storage.walBytesAfterCheckpoint <= corpus.storage.walBytesBeforeCheckpoint);

  // Warm read / fact lookup latencies are finite percentiles.
  for (const lat of [corpus.latency.manifestRead, corpus.latency.factLookup]) {
    assert.equal(lat.n, 50);
    assert.ok(Number.isFinite(lat.p50), `p50=${lat.p50}`);
    assert.ok(Number.isFinite(lat.p95), `p95=${lat.p95}`);
    assert.ok(lat.p95 >= lat.p50 || lat.p50 === 0);
  }

  // Event loop + memory measured and finite.
  assert.ok(Number.isFinite(report.eventLoop.p95Ms));
  assert.ok(Number.isFinite(report.eventLoop.maxMs));
  assert.ok(report.memory.rssPeakMb >= report.memory.rssBeforeMb - 1);

  // FTS5: either measured (bundled SQLite exposes it) or skipped with a reason.
  if (report.fts5.available) {
    assert.ok((report.fts5.queryLatency?.p50 ?? Number.NaN) >= 0);
    assert.ok(Number.isFinite(report.fts5.buildMs ?? Number.NaN));
    assert.ok((report.fts5.dbBytes ?? 0) > 0);
  } else {
    assert.ok(report.fts5.skippedReason && report.fts5.skippedReason.length > 0);
  }

  // Indexer section is present (available, or an honest unavailable note).
  assert.equal(typeof report.synthetic.indexer.available, "boolean");
  if (report.synthetic.indexer.available) {
    assert.equal(report.synthetic.indexer.warmParsed, 0, "warm refresh must reuse facts");
    assert.equal(report.synthetic.indexer.oneModifiedParsed, 1, "one modified file must reparse exactly one blob");
  } else {
    assert.ok(report.synthetic.indexer.note);
  }

  // Single-transaction comparison ran and counted its statements.
  assert.ok(corpus.comparison.rawStatements > 0);
  assert.ok(Number.isFinite(corpus.comparison.singleTxBatchFactsMs));
});
