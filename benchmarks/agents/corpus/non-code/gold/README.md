# Non-code reference answers

Test fixtures, never pilot input. Nothing here is copied into a cell worktree, shown to a model or
applied by the runner: `corpus/non-code/workspace.ts` copies only
`benchmarks/fixtures/non-code-repo`, and
`tests/unit/benchmarks/agents/non-code-non-vacuity.test.ts` proves both that no gold path reaches a
materialized worktree and that every probe fails without its reference and passes with it.

- `answers/<task-id>.json` is the reference `answer.json` for a task whose verifier reads an answer
  file — the file contents, not a patch.
- `solutions.ts` holds the reference patches for the two implementation tasks, as full file
  contents.
- `anchors.ts` binds each reference to the fixture bytes it claims, so a fixture edit that makes a
  gold answer false fails a test instead of silently changing what a probe accepts.

The non-code corpus is offline test data. It is not a result, and no report may quote these files
as one.
