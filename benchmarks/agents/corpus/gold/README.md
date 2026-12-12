# Reference solutions

Test fixtures, never pilot input. Nothing here is copied into a cell worktree, shown to a model or
applied by the runner: `benchmarks/agents/workspace.ts` copies only `fixtures/agents-repo`, and
`tests/unit/benchmarks/agents/non-vacuity.test.ts` proves both that no gold path reaches a
materialized worktree and that every probe fails without its reference and passes with it.

- `answers/<task-id>.json` is the reference `answer.json` for a task whose verifier reads an answer
  file. It is the file contents, not a patch.
- The eight original tasks keep their reference solutions in
  `benchmarks/agents/corpus/solutions.ts`, which already had them before this directory existed;
  copying them here would be a second owner of the same fixture.

The corpus is offline test data. It is not a result, and no report may quote these files as one.
