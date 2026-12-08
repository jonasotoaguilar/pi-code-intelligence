# Captured Vitest output fixtures

Real output from **vitest 5.1.2** on linux x64 / Node 26.8.1, default reporter, non-TTY (so no ANSI
colors, exactly what the bash tool delivers when output is piped). Duration and start time vary per
run; the parser ignores them.

## How they were captured

One-off manual capture; the test suite only reads the saved text, it never installs or runs vitest.

```bash
D=$(mktemp -d)
cd "$D"
printf '{ "name": "shape-fixtures", "private": true, "type": "module", "version": "0.0.0" }\n' > package.json
npm install --no-audit --no-fund vitest@5.1.2
# then, for each project directory P (sources below):
cd "$D/P" && "$D/node_modules/.bin/vitest" run > out.txt 2>&1
```

`out.txt` is stdout and stderr merged, like the host's combined capture. Before saving, every
occurrence of the absolute temp root was replaced with `/workspace`, so no absolute user path is
stored. `npx vitest run` (the `run` subcommand, never watch mode) is the only invocation captured.

## Projects and what each fixture proves

| Fixture | Project | Proves |
|---|---|---|
| `passing.txt` | `passing`: `src/math.test.ts` (3 tests), `src/string.test.ts` (2 tests) | all-passing run, 2 files, 5 tests |
| `failing-5-of-100.txt` | `failing`: 5 files x 20 tests, one failure per file (scalar `toBe`, `toEqual` object diff, thrown `Error` with stack, string mismatch, rejected async) | 5 failed of 100, four diagnostic shapes, assertion diff and stack |
| `import-error.txt` | `import-error`: a passing file, a file importing a missing module, a file with a syntax error | `Failed Suites` section, transform and resolution diagnostics |
| `duplicate-names.txt` | `duplicates2`: `src/panel-a.test.ts` and `src/panel-b.test.ts` both define `renders the panel`, both fail | identical test names in different files stay distinct records |
| `skipped-todo.txt` | `skipped`: 2 passed, 1 skipped, 1 todo | skipped and todo counts in the totals line |
| `nested-describes.txt` | `nested`: `session store > expiry > ...` | qualified names in `FAIL` headers and nested per-file sections |

`failing-5-of-100.txt` is the 5-of-100 shape: totals read `Tests 5 failed | 95 passed (100)`.

## Fixture project sources

`passing`

```ts
// src/math.ts
export function add(a: number, b: number): number { return a + b; }
export function multiply(a: number, b: number): number { return a * b; }
// src/math.test.ts
test("adds two numbers", () => { expect(add(1, 2)).toBe(3); });
test("adds negative numbers", () => { expect(add(-1, -2)).toBe(-3); });
test("multiplies", () => { expect(multiply(3, 4)).toBe(12); });
// src/string.test.ts
test("trims whitespace", () => { expect("  x  ".trim()).toBe("x"); });
test("builds a message", () => { expect(`a${1}b`).toBe("a1b"); });
```

`failing` (five files, 20 tests each, generated): in file `N` only test `case N-07/13/09/02/18`
fails, one per file — `expect(response.status).toBe(401)` against `200`,
`expect({id,state:"open",tags:["a"]}).toEqual({id,state:"closed",tags:["a","b"]})`,
`parse("")` throwing `new Error("empty token")`, `expect("hello").toBe("hello world")`, and an
async `load()` rejecting with `new Error("token store unavailable")`. The other 19 per file are
`expect(cases[i]).toBe(i)`.

`import-error`

```ts
// src/looks-fine.test.ts — passing test
// src/imports-missing.test.ts
import { absent } from "./does-not-exist.ts";
test("uses the absent export", () => { expect(absent).toBe(1); });
// src/broken-syntax.test.ts
test("never parses" () => { expect(1).toBe(1); });
```

`duplicates2`

```ts
// src/panel-a.test.ts and src/panel-b.test.ts
test("renders the panel", () => { expect("a").toBe("A"); }); // and "b" / "B"
```

`skipped`

```ts
test("passes", () => { expect(1).toBe(1); });
test.skip("skipped case", () => { expect(1).toBe(2); });
test.todo("todo case");
test("also passes", () => { expect(2).toBe(2); });
```

`nested`

```ts
describe("session store", () => {
  describe("expiry", () => {
    test("rejects expired sessions", () => { expect(401).toBe(400); });
    test("accepts fresh sessions", () => { expect(200).toBe(200); });
  });
  test("rejects unknown sessions", () => { expect("denied").toBe("allowed"); });
});
```
