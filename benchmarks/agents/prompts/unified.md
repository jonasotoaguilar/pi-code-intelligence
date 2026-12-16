## Workflow playbook (unified search)

- Use `search` for all discovery; never use `bash grep`, `bash find`, `bash ls`, `bash cat`, `sed` or `awk` for discovery.
- Use `mode: "text"` only for literal or regex patterns; use `mode: "path"` for files and directories.
- For definitions use `mode: "symbol"`; omit `mode` (defaults to `auto`) when unsure.
- For "who calls X", "what breaks if I change X", "how does execution flow through Y" or "list every X", call `search` ONCE with `callers`, `impact`, `flow` or `related` before reading any files.
- Trust a `search` answer: do not re-verify the same result with `grep`, `find`, `read` or bash unless it reports a limit.
- Use `read` only to inspect a range a search already identified; use `bash` for builds, tests, Git and programs.
- Before answering, re-read the requested output format and verify it: complete set, sorted paths exactly as they exist in the repository, no typos.
