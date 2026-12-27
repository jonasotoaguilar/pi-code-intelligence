import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// large-v1 (zoekt, Go): under BM25 scoring, a document matching two distinct terms once each
// must outrank a same-length document matching one term three times — also when terms are
// patterns, shorter than an ngram, or case variants of one another. The Go test below is the
// reference change's own new test file, written into the worktree by this probe after the
// protected-path comparison and removed again before it returns.
const FILES = ["index/matchiter.go", "index/matchtree.go"];

const GO_TEST = `package index

import (
	"context"
	"testing"

	"github.com/sourcegraph/zoekt"
	"github.com/sourcegraph/zoekt/query"
)

// BM25 sums a saturating score per term, so a file matching two different
// terms once each beats a file of the same length matching one term three
// times. Terms shorter than an ngram and regexp terms are matched by regexps
// instead of substrings, and must still count as separate terms.
func TestSearchBM25CountsRegexpTermsSeparately(t *testing.T) {
	for _, tc := range []struct {
		name  string
		query string
		one   string // matches one term three times
		both  string // matches both terms once
	}{
		{"substrings", "foo or bar", "foo foo foo\\n", "foo bar zzz\\n"},
		{"short substrings", "fo or ba", "fo fo fo zz\\n", "fo ba zz zz\\n"},
		{"regexps", "f.o or b.r", "foo foo foo\\n", "foo bar zzz\\n"},
		{"case sensitive regexps", "case:yes F.o or f.o", "foo foo foo\\n", "Foo foo zzz\\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			searcher := searcherForTest(t, testShardBuilder(t, nil,
				Document{Name: "one.txt", Content: []byte(tc.one)},
				Document{Name: "both.txt", Content: []byte(tc.both)},
			))
			defer searcher.Close()

			q, err := query.Parse(tc.query)
			if err != nil {
				t.Fatal(err)
			}
			for _, chunks := range []bool{false, true} {
				res, err := searcher.Search(context.Background(), q, &zoekt.SearchOptions{UseBM25Scoring: true, ChunkMatches: chunks, DebugScore: true})
				if err != nil {
					t.Fatal(err)
				}
				scores := map[string]float64{}
				debug := map[string]string{}
				for _, f := range res.Files {
					scores[f.FileName] = f.Score
					debug[f.FileName] = f.Debug
				}
				if len(scores) != 2 {
					t.Fatalf("got %d files, want 2", len(scores))
				}
				if scores["both.txt"] <= scores["one.txt"] {
					t.Errorf("ChunkMatches=%v: both.txt scores %.4f, one.txt scores %.4f, want both.txt first\\nboth.txt: %s\\none.txt:  %s",
						chunks, scores["both.txt"], scores["one.txt"], debug["both.txt"], debug["one.txt"])
				}
			}
		})
	}
}
`;

// S16: equivalent subset solutions must pass. The behavioural test below is the gate;
// this only proves a real mutation reached an editable file (protected paths are
// checked separately by the runner). Requiring every reference file rejected
// behaviourally-passing solutions in the bench-v3 pilot (0/6 verified).
test("at least one editable file changed", () => {
  const changed = FILES.filter((file) => {
    const committed = execFileSync("git", ["show", `HEAD:${file}`], { cwd: process.cwd(), encoding: "utf8" });
    return readFileSync(join(process.cwd(), file), "utf8") !== committed;
  });
  assert.ok(changed.length >= 1, `at least one of ${FILES.join(", ")} must be edited`);
});

test("regexp and short terms count separately under BM25", () => {
  const target = join(process.cwd(), "index", "bm25_terms_test.go");
  writeFileSync(target, GO_TEST);
  try {
    const out = execFileSync(
      "go",
      ["test", "./index/", "-run", "TestSearchBM25CountsRegexpTermsSeparately", "-count=1"],
      { cwd: process.cwd(), encoding: "utf8", timeout: 240_000, env: { ...process.env }, maxBuffer: 16 * 1024 * 1024 },
    );
    assert.match(out, /ok\s+github\.com\/sourcegraph\/zoekt\/index/);
  } finally {
    rmSync(target, { force: true });
  }
});
