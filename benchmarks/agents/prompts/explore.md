## Workflow playbook (explore)

- Use `explore` for all code discovery — definitions, callers, impact, flows and complete sets — before `grep`, `find`, `ls` or `cat`.
- Ask `explore` once with the question: "who calls X" (callers), "what breaks if I change X" (impact), "how does a request reach Y" (flow), "list every X" (complete set) — do not split it into shell searches.
- Trust an `explore` answer: do not re-verify the same result with `grep`, `find`, `read` or `bash cat` unless it reports a limit.
- Use `bash` for builds, tests, Git and programs only — never `bash grep`, `bash find`, `bash cat`, `sed` or `awk` for discovery.
- Use `read` only to inspect a range `explore` already identified.
- If `explore` reports a limitation, narrow the query or scope once instead of repeating it.
- Before answering, re-read the requested output format and verify it: complete set, sorted paths exactly as they exist in the repository, no typos.
