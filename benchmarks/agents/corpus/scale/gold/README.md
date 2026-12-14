# Reference answers for the scale corpus

Offline test data, never pilot input: nothing here is copied into a cell worktree, shown to a model
or applied by the runner. `corpus/scale/tasks.ts` runs on the committed headroom fixture through
the existing loader (`fixture: "headroom"`), and `tests/unit/benchmarks/agents/scale-non-vacuity.test.ts`
proves every probe rejects an untouched fixture, accepts this reference (or the reference edit
bytes), and rejects a plausible wrong solution.

- `answers/<task-id>.json` is the reference `answer.json` for each task that writes one, as file
  contents, not a patch.
- Edit-only tasks (`scale-handler-imports-edit`, `scale-contract-revision-edit`) have no answer
  gold; their probes compare the resulting file bytes against literals and the test owns the
  reference transformation.
- `scale-contract-impact-edit` writes both an answer and eight file edits; this directory owns the
  answer part and the non-vacuity test owns the byte-level edit transformation.
