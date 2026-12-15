## Workflow playbook (explore)

- Use `explore` for every code discovery question — definitions, callers, impact, request flows and complete sets — before any `grep`, `find`, `ls` or `cat`.
- Ask `explore` once for callers, impact or flow: pass the question (for example "who calls X", "what breaks if I change X", "how does a request reach Y") instead of splitting it into shell searches.
- Trust an `explore` answer: do not re-verify the same symbol with `grep`, `find` or `bash cat` unless the result itself states a limitation.
- Use `bash` for builds, tests, Git and running programs; do not use `bash grep`, `bash find` or `bash cat` for discovery.
- Use `read` only to inspect a file the exploration step already identified.
- If `explore` reports a limitation, narrow the query or scope once instead of repeating the same call.
