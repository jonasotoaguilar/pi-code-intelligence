import type { AgentTask } from "../../types.ts";

/**
 * The `large-v1` suite (T6/S14–S16): six implementation tasks re-derived from real historical
 * commits on pinned repositories, two per ecosystem available offline (Go, Rust, JavaScript).
 *
 * Each workspace is materialised at the reference change's PARENT commit, and the cell's git
 * history is pruned to that parent by `materializeRepository` (`isolateHistoryAtPinnedCommit` in
 * `workspace.ts`), so the reference change — and anything after it — is unreachable from inside a
 * cell. The prompt states only the observable behaviour the change introduced: no tool names, no
 * file paths, no commit-message wording. The verifier is independent by construction: each probe
 * (under `corpus/probes/large-*.test.ts`, the convention every suite uses) checks that the task's
 * editable files changed against HEAD, then exercises the behaviour through the repository's own
 * toolchain with test code adapted from the reference change's tests, applied only after the
 * protected-path comparison has run. `protectedPaths: ["."]` plus the `editable` list means every
 * untouched file must stay byte-identical.
 *
 * Metadata per task: `change.files`/`netLines` count the reference change's source files and its
 * signed line delta; `grossLines` is inserted+deleted across those source files; `repoLoc` is the
 * repository's source LOC at the pinned parent (counted with `git ls-files` at the parent, lines
 * of tracked source files, tests excluded); `changeCommit` records provenance for this file only —
 * it never appears in a prompt or a cell.
 */

const LIMITS = { maxTurns: 32, wallTimeMs: 1_200_000 } as const;

function task(
  input: Omit<AgentTask, "taskClass" | "limits" | "tier" | "front"> & { readonly title: string },
): AgentTask {
  return {
    taskClass: "multi-file-refactor",
    limits: LIMITS,
    tier: "large",
    front: "implementation",
    ...input,
  };
}

export const ZOEKT = "https://github.com/sourcegraph/zoekt";
export const AST_GREP = "https://github.com/ast-grep/ast-grep";
export const FASTIFY = "https://github.com/fastify/fastify";

export const LARGE_V1_TASKS: readonly AgentTask[] = [
  {
    ...task({
      id: "large-zoekt-replacement-char",
      title: "Invalid UTF-8 bytes match the replacement character in case-sensitive queries",
      prompt: [
        "You are working inside a copy of a code-indexing repository. Work only inside it.",
        "",
        "Indexed text and file names may contain bytes that are not valid UTF-8. The index stores",
        "each such byte as the unicode replacement character (U+FFFD), so a query pattern that",
        "contains U+FFFD ought to match at exactly those positions — in document text and in file",
        "names alike. Case-insensitive matching already gets this right; case-sensitive matching",
        "misses it, because the stored form of the byte is shorter than the pattern's encoding of",
        "U+FFFD. For example, content holding the latin-1 bytes of \"Café\" must match the pattern",
        "Caf followed by U+FFFD, case-sensitive or not, reporting a four-byte match.",
        "",
        "Make both modes match at those positions, at the end of a document and in its middle,",
        "with the match length measured in stored bytes. No other matching behaviour may change.",
        "Do not change any file outside the ones this behaviour requires.",
        "Turn limit: 32 turns. Time limit: 20 minutes.",
      ].join("\n"),
      verifier: {
        probe: "large-zoekt-fffd.test.ts",
        protectedPaths: ["."],
        editable: ["index/bits.go", "index/indexdata.go", "index/matchiter.go"],
      },
      repo: { url: ZOEKT, commit: "a6b078d6ad0fbde5dede18b284897351bf9246ac" },
      change: {
        files: 3,
        netLines: 35,
        grossLines: 53,
        repoLoc: 46_307,
        changeCommit: "e395e038331864ef5b8bc3d641f13891fca19447",
        testCommand: "go test ./index/ -run TestLargeV1ReplacementCharacter -count=1",
      },
    }),
  },
  {
    ...task({
      id: "large-zoekt-bm25-regexp-terms",
      title: "BM25 ranking counts regexp and short terms as separate terms",
      prompt: [
        "You are working inside a copy of a code-indexing repository. Work only inside it.",
        "",
        "With BM25 scoring enabled, ranking is wrong for disjunctive queries whose terms are",
        "matched by patterns rather than plain substrings. BM25 adds a saturating score per",
        "distinct term, so a same-length document matching two different terms once each must",
        "outrank a document matching one term three times. Today that holds for plain substrings",
        "but breaks when a term is given as a pattern, when a term is shorter than an ngram and",
        "is therefore also pattern-matched, or when case-sensitivity makes two spellings of a",
        "pattern distinct terms: those matches are lumped together and the counts collapse.",
        "",
        "Make pattern-matched and short terms contribute as separate terms, with and without",
        "chunked match reporting, and for case-sensitive patterns the two case variants count as",
        "the two distinct terms they are. Plain substring ranking must not change.",
        "Do not change any file outside the ones this behaviour requires.",
        "Turn limit: 32 turns. Time limit: 20 minutes.",
      ].join("\n"),
      verifier: {
        probe: "large-zoekt-bm25.test.ts",
        protectedPaths: ["."],
        editable: ["index/matchiter.go", "index/matchtree.go"],
      },
      repo: { url: ZOEKT, commit: "e395e038331864ef5b8bc3d641f13891fca19447" },
      change: {
        files: 2,
        netLines: 24,
        grossLines: 46,
        repoLoc: 46_342,
        changeCommit: "f03e5ebe8327a496c5f170377338de5f375cee81",
        testCommand: "go test ./index/ -run TestSearchBM25CountsRegexpTermsSeparately -count=1",
      },
    }),
  },
  {
    ...task({
      id: "large-astgrep-outline-signature",
      title: "Outline signatures for decorated declarations anchor on the declaration line",
      prompt: [
        "You are working inside a copy of a structural-pattern tooling repository. Work only inside it.",
        "",
        "The tooling derives an outline of a source file: one entry per top-level declaration,",
        "each with a one-line signature. When a declaration is preceded by a decorator on its own",
        "line — a class field carrying a decorator attribute, say — and no explicit signature",
        "template is configured, the entry's signature currently comes from the first line of the",
        "whole matched node, which is the decorator line, so the declaration reads as if it were",
        "the decorator itself.",
        "",
        "When the configured name capture is the entire matched shape, the fallback signature must",
        "instead come from the line that declares the captured name: a decorated field should",
        "present as just its own declaration (name, plus its type annotation in TypeScript), and a",
        "decorated class as its class line. Entries with an explicit signature template, and",
        "undecorated declarations, must keep their current signatures.",
        "Do not change any file outside the ones this behaviour requires.",
        "Turn limit: 32 turns. Time limit: 20 minutes.",
      ].join("\n"),
      verifier: {
        probe: "large-astgrep-outline.test.ts",
        protectedPaths: ["."],
        editable: ["crates/core/src/replacer/template.rs", "crates/outline/src/extractor.rs"],
      },
      repo: { url: AST_GREP, commit: "6cf4957f5151ec68c4434127d4d9cc0f35992a87" },
      change: {
        files: 2,
        netLines: 136,
        grossLines: 144,
        repoLoc: 39_697,
        changeCommit: "9b4fa64ea712c4b1e02c93360ef273b91cb15bc8",
        testCommand:
          "cargo test -p ast-grep-outline --test javascript_outline_rules --test typescript_outline_rules -q",
      },
    }),
  },
  {
    ...task({
      id: "large-astgrep-verify-snapshot-ids",
      title: "Snapshot test runs refuse path-like IDs and preserve orphaned snapshots",
      prompt: [
        "You are working inside a copy of a structural-pattern tooling repository. Work only inside it.",
        "",
        "The tooling ships a test runner for its rules: cases carry an id, and each case's",
        "expected output is kept in a snapshot file named after that id. Two defects need fixing.",
        "",
        "First, ids are used as file names without validation, so an id containing path",
        "separators, \".\" or \"..\" segments, or an absolute path escapes the snapshot directory",
        "when snapshots are created or updated. Such ids must be refused before anything is",
        "created or changed, in every mode (plain run, update-all, and interactive update alike),",
        "failing with exit code 8, no stdout, and an error that names the offending id in the form",
        "Invalid snapshot ID `<id>`, states that snapshot IDs must be single file names, and names",
        "the test file the id came from. A valid case elsewhere in the same run must not be",
        "half-applied: refusal happens before any snapshot is touched.",
        "",
        "Second, updating snapshots must leave alone any snapshot file whose test case no longer",
        "exists: today that situation crashes the update instead of skipping the orphan. Snapshots",
        "for cases that do exist must still be created and updated as before, and ordinary valid",
        "ids keep working unchanged.",
        "Do not change any file outside the ones this behaviour requires.",
        "Turn limit: 32 turns. Time limit: 20 minutes.",
      ].join("\n"),
      verifier: {
        probe: "large-astgrep-verify.test.ts",
        protectedPaths: ["."],
        editable: [
          "crates/cli/src/utils/error_context.rs",
          "crates/cli/src/verify.rs",
          "crates/cli/src/verify/find_file.rs",
        ],
      },
      repo: { url: AST_GREP, commit: "2933140ae4ab8f58152f567e1a3e2eec92ee6771" },
      change: {
        files: 3,
        netLines: 13,
        grossLines: 39,
        repoLoc: 42_212,
        changeCommit: "f32036f2ca2b4d78f3eb330d782588d8173daeba",
        testCommand:
          "cargo test -p ast-grep --test verify_test -- test_sg_test_rejects_paths_in_snapshot_ids test_sg_test_preserves_orphaned_snapshots",
      },
    }),
  },
  {
    ...task({
      id: "large-fastify-query-empty-body",
      title: "An empty QUERY body reaches the handler when the media type allows it",
      prompt: [
        "You are working inside a copy of a web-framework repository. Work only inside it.",
        "",
        "The framework supports the QUERY request method (RFC 10008), which carries a body like",
        "other payload methods. Today a QUERY request that declares a media type but carries no",
        "body at all is refused with a dedicated 400 error before the handler runs. That refusal",
        "is wrong when the declared media type allows an empty body: a QUERY with Content-Type",
        "text/plain and no payload must reach its handler with an empty body and succeed.",
        "",
        "Retire the dedicated missing-content refusal entirely: remove its error code from the",
        "registry (and the public type surface) along with the check that raised it. Everything",
        "around it stays: a QUERY without a Content-Type header is still refused as before, a",
        "JSON body that is empty still fails in the JSON parser as before, and QUERY requests",
        "with a real payload behave exactly as they do now.",
        "Do not change any file outside the ones this behaviour requires.",
        "Turn limit: 32 turns. Time limit: 20 minutes.",
      ].join("\n"),
      verifier: {
        probe: "large-fastify-query.test.ts",
        protectedPaths: ["."],
        editable: ["lib/errors.js", "lib/handle-request.js", "types/errors.d.ts"],
      },
      repo: { url: FASTIFY, commit: "c3051e5b60c0e0e95ac0638fae342e82099fe534", install: true },
      change: {
        files: 3,
        netLines: -19,
        grossLines: 33,
        repoLoc: 10_467,
        changeCommit: "bc25b7499acedb803ef3cef644d0d56cf4e7c725",
        testCommand: "probe injects QUERY requests through the framework's own inject API",
      },
    }),
  },
  {
    ...task({
      id: "large-fastify-error-status-clamp",
      title: "Error status codes outside 400-599 fall back to 500",
      prompt: [
        "You are working inside a copy of a web-framework repository. Work only inside it.",
        "",
        "When a handler throws, the framework derives the response status from the error's",
        "statusCode or status property. Today any value of 400 or more is used verbatim, so an",
        "error carrying 600 (or anything larger) leaks through as the response status — a status",
        "outside the range HTTP plumbing and diagnostics expect, and reported inconsistently",
        "between the response and observability events.",
        "",
        "Clamp the derivation: only values between 400 and 599 inclusive are honoured, from",
        "either property, with statusCode taking precedence when both are present and in range;",
        "anything else — above 599, below 400, or absent — falls back to 500. Valid error codes",
        "keep working exactly as before, and the error payload still reports the final status.",
        "Do not change any file outside the ones this behaviour requires.",
        "Turn limit: 32 turns. Time limit: 20 minutes.",
      ].join("\n"),
      verifier: {
        probe: "large-fastify-clamp.test.ts",
        protectedPaths: ["."],
        editable: ["lib/error-handler.js", "lib/error-status.js"],
      },
      repo: { url: FASTIFY, commit: "f736849a10a9b2ca57fb09437feb8294cda76234", install: true },
      change: {
        files: 2,
        netLines: 2,
        grossLines: 14,
        repoLoc: 10_564,
        changeCommit: "9e9f61a6bf092bbd3cf8d10b792432aa8be085af",
        testCommand: "probe injects throwing handlers through the framework's own inject API",
      },
    }),
  },
];
