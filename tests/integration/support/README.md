# Integration test support

Shared harness for the integration suites. The entry points live in
[`host-harness.ts`](./host-harness.ts): `runTextHost` (one-shot `--mode text` runs),
`startHost`/`HostSession` (scripted `--mode rpc` sessions), `runProcess` (the one bounded
process runner) and `makeScratch` (caller-owned `mkdtemp` roots). Every run is offline,
scripted-provider only, and sanitizes the parent environment first.

## Opt-in run bundles

`runTextHost`, `startHost` and the compat driver's `runHost` accept an opt-in `bundle` option
(`run-bundle.ts`). When given, the run writes one bounded NDJSON artifact
(`run-bundle.jsonl`) into the caller-supplied directory:

- a `header` line with run metadata (command, mode, provider/model, tools, timeout, environment
  variable **names** only — never argv, so a text run's `-p` prompt never appears in a bundle);
- one `record` line per record the run already captured, in order, with sequence numbers
  (unique and strictly increasing across every line) and relative millisecond offsets (probe
  observations, RPC records, stdout/stderr tails);
- an optional `truncated` marker when the `maxBytes`/`maxLines` caps dropped records;
- a `summary` trailer (`complete: false` for timeout/abort/error partials).

A partial bundle is written when a run times out, is aborted, or fails to start (including an
RPC spawn ENOENT, after which the baseline diagnostic still propagates), so the failure can be
inspected without re-running. Everything is sanitized before writing: secret-looking keys,
secret-shaped keys (case-insensitive bearer credentials, token-shaped keys) and values, and
user-home/tmp paths are redacted, and environment values never appear. The byte cap is strict
even for degenerate caps and oversized trailers: enforcement sheds records, then the marker,
then long summary strings, then falls back to a minimal header+summary bundle. The requested
cap is honored exactly with no silent minimum — if it is below the smallest valid bundle
(roughly 180 bytes), nothing is written and the writer returns `undefined`, exactly like a
failed write. Writing is best-effort — a failed write returns `undefined` and never masks
the host result.

Without the opt-in (the default) nothing changes: no bundle file is written anywhere and the
existing artifacts/API are untouched.

```ts
const run = await runTextHost({ ..., bundle: { dir: scratch.path("bundle") } });
const parsed = readRunBundle(bundleFilePath({ dir: scratch.path("bundle") }));
```

Bundles are diagnosis artifacts for replaying what a run captured, not golden outputs: assert
on the run records themselves. Tests: `../compat/run-bundle.test.ts`.
