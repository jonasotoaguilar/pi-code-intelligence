## Workflow playbook (unified search)

- Use `search` for all discovery: `mode: "text"` for content, `mode: "path"` for files and directories, `mode: "symbol"` for definitions, `mode: "callers"`, `mode: "impact"` and `mode: "flow"` for relations, and `mode: "related"` for one bundled context answer; `mode: "auto"` chooses when unsure.
- Prefer one `search` call over `bash grep`, `bash find`, `bash ls` or `bash cat`; those shell commands are not the discovery path in this session.
- Trust a `search` answer: do not re-verify the same result with `grep`, `find`, `read` or bash unless it reports a limit.
- For callers, impact, flow or related context, call `search` once with the right mode before reading files.
- Use `read` only to inspect a range a search already identified; use `bash` for builds, tests, Git and programs, not file discovery.
