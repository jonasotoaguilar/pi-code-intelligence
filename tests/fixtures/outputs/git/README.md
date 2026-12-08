# Captured Git output fixtures

Real output captured from git 2.56.1 on linux x64 in a throwaway repository created with
`git init` under a system temp directory. Paths in the fixtures are repository-relative, so no
absolute path from the capturing machine is stored. The test suite only reads this text; tests
never run git.

## Repository state used for the `status` fixtures

`file1.txt` modified, `file3.txt` staged and then modified again, `file2.txt` renamed to
`renamed.txt` with `git mv`, `gone.txt` deleted with `git rm`, `staged.txt` staged and then
rewritten, `my file.txt` modified (git quotes that path), `untracked.txt` untracked.

## Exact commands

```bash
git init -b main .                      # in a fresh temp directory
git config user.email dev@example.com
git config user.name "Fixture Dev"
# first commit: file1..file3.txt, gone.txt, staged.txt, "my file.txt"
git commit --allow-empty -m "Trigger rebuild cache"
# eight further commits, each adding one file, for the log fixtures
git log --oneline -8  > log-oneline-8.txt
git log --oneline -20 > log-oneline-12.txt
# then the modifications above, and:
git status --short > status-short.txt
git status -sb     > status-sb.txt
```

`log-oneline-3.txt` comes from the same repository while it held only three commits.

## What each fixture exercises

| Fixture | Exercised |
|---|---|
| `log-oneline-8.txt` | full window of 8, `-8` limit |
| `log-oneline-12.txt` | more records than a small `-8` window (window consistency check) |
| `log-oneline-3.txt` | fewer commits than the requested window |
| `status-short.txt` | unstaged (` M`), staged plus unstaged (`MM`), staged delete (`D `), quoted path, staged rename (`R ` with ` -> `), untracked (`??`) |
| `status-sb.txt` | the same entries with the `## main` branch line |
