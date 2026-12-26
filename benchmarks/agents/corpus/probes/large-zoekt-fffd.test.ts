import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// large-v1 (zoekt, Go): a query pattern containing U+FFFD must match the stored form of an
// invalid UTF-8 byte in case-sensitive mode too, in content and in file names, at the end of a
// document and in its middle, with the match measured in stored bytes. The Go test below is
// adapted from the reference change's own test and uses only helpers that already existed at the
// pinned parent; it is written into the worktree by this probe, after the protected-path
// comparison, and removed again before the probe returns.
const FILES = ["index/bits.go", "index/indexdata.go", "index/matchiter.go"];

const GO_TEST = `package index

import (
	"testing"

	"github.com/sourcegraph/zoekt/query"
)

func TestLargeV1ReplacementCharacter(t *testing.T) {
	for _, tc := range []struct {
		name     string
		content  string
		fileName bool
	}{
		{name: "content at end of file", content: "Caf\\xe9"},
		{name: "content mid file", content: "Caf\\xe9 au lait"},
		{name: "filename", fileName: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			doc := Document{Name: "menu.txt", Content: []byte(tc.content)}
			if tc.fileName {
				doc = Document{Name: "Caf\\xe9", Content: []byte("menu")}
			}
			b := testShardBuilder(t, nil, doc)
			for _, caseSensitive := range []bool{false, true} {
				q := &query.Substring{Pattern: "Caf\\uFFFD", Content: !tc.fileName, FileName: tc.fileName, CaseSensitive: caseSensitive}
				res := searchForTest(t, b, q)
				if len(res.Files) != 1 || len(res.Files[0].LineMatches) != 1 {
					t.Fatalf("%s: got %d files, want 1", q, len(res.Files))
				}
				frags := res.Files[0].LineMatches[0].LineFragments
				if len(frags) != 1 || frags[0].Offset != 0 || frags[0].MatchLength != 4 {
					t.Fatalf("%s: got fragments %+v, want one 4-byte match at 0", q, frags)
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

test("U+FFFD matches invalid UTF-8 in content and file names, in both case modes", () => {
  const target = join(process.cwd(), "index", "large_v1_probe_test.go");
  writeFileSync(target, GO_TEST);
  try {
    const out = execFileSync("go", ["test", "./index/", "-run", "TestLargeV1ReplacementCharacter", "-count=1"], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 240_000,
      env: { ...process.env }, maxBuffer: 16 * 1024 * 1024,
    });
    assert.match(out, /ok\s+github\.com\/sourcegraph\/zoekt\/index/);
  } finally {
    rmSync(target, { force: true });
  }
});
