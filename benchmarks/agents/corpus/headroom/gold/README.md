# Reference answers for the headroom corpus

Test fixtures, never pilot input. Nothing here is copied into a cell worktree, shown to a model or
applied by the runner: `corpus/headroom/workspace.ts` copies only `benchmarks/fixtures/headroom-repo`,
and `tests/unit/benchmarks/agents/headroom-non-vacuity.test.ts` proves that no gold path reaches a
materialized worktree and that every probe fails without its answer and passes with it.

These live here rather than in `corpus/gold/answers/` because that directory is owned by the `agents`
suite: its non-vacuity test asserts every file in it belongs to one of that suite's sixteen tasks, and
a headroom answer there would be a second owner of the same fixture.

- `answers/<task-id>.json` is the reference `answer.json` for a task, as file contents, not a patch.
- The planted-chain ground truth is not duplicated here: `corpus/headroom/findings.ts` owns it and the
  detection task's answer is derived from it, so a line number has one owner.

The corpus is offline test data. It is not a result, and no report may quote these files as one.
