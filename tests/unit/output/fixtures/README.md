# Adapter fixtures for the O01 slice

Saved output text for the exact-search, JavaScript test-runner and TypeScript adapters. The test
suite only reads these files; it never runs a tool to produce them, and no test executes a shell
script.

## Captured fixtures

Captured once by hand on linux x64 with the toolchain this repository pins (Node 22.23.3,
ripgrep 14.1.1, TypeScript 7.0.2), then saved verbatim. Absolute paths from the capturing machine
were replaced with `/workspace` and no other byte was changed.

| Fixture | Command | What it exercises |
|---|---|---|
| `exact-search/default.txt` | `rg -n timeout .` | the default `path:line:text` shape, three matches in two files |
| `exact-search/vimgrep.txt` | `rg -n --vimgrep timeout .` | the `path:line:column:text` shape |
| `exact-search/no-match.txt` | `rg -n zzz .` | an empty capture; ripgrep exits 1 when nothing matches |
| `node-test/failing-flat.tap.txt` | `node --test a.test.mjs b.test.mjs` | a flat TAP stream: two passes, one failure, a plan of 3 |
| `node-test/mixed-results.tap.txt` | `node --test sum.test.mjs` | one pass, one failure, one `# SKIP`, one `# TODO` |
| `node-test/nested.tap.txt` | `node --test nested.test.mjs` | `describe` subtests: indented `# Subtest:` labels, a failing leaf, an aggregate suite failure |
| `node-test/load-error.tap.txt` | `node --test broken.test.mjs` | a module that cannot be imported: leading `#` diagnostics plus one failing file-level result |
| `typescript/errors.txt` | `tsc -p .` with three type errors | three located `error TS…` diagnostics across two files, no summary line |
| `typescript/project-wide.txt` | `tsc -p .` with `types:"nonexistent-types"` | the located-less `error TS2688:` form with its indented continuation lines |
| `typescript/clean.txt` | `tsc -p .` on a clean project | empty output; tsc exits 0 |

The fixture projects were throwaway directories under the system temp directory; only their
output text is stored. TypeScript 7.0.2 prints no `Found N errors` summary line, so no captured
fixture has one and the parser does not accept one.

The TAP fixtures came from these project files (a throwaway directory, removed after capture):

```js
// a.test.mjs
test("passes", () => { assert.equal(1, 1); });
test("fails", () => { assert.equal(1, 2); });
// b.test.mjs
test("also passes", () => { assert.equal(2, 2); });
```

```js
// sum.test.mjs
test("adds two numbers", () => { assert.equal(1 + 1, 2); });
test("subtracts", () => { assert.equal(1 - 1, 1); });
test.skip("skipped case", () => { assert.equal(1, 2); });
test.todo("todo case");
```

```js
// nested.test.mjs
describe("session store", () => {
  describe("expiry", () => {
    test("rejects expired sessions", () => { assert.equal(401, 400); });
    test("accepts fresh sessions", () => { assert.equal(200, 200); });
  });
});
```

```js
// broken.test.mjs
import { absent } from "./does-not-exist.mjs";
test("uses the absent export", () => { assert.equal(absent, 1); });
```

## Jest fixtures are a documented-format sample, not a capture

Jest is not a dependency of this package and the phase may not install one, so
`jest/failing.txt`, `jest/passing.txt` and `jest/suite-load-error.txt` are written by hand from
Jest's default reporter format (`PASS`/`FAIL` suite lines, `● suite › test` failure blocks,
`Test Suites:`/`Tests:` summaries, `● Test suite failed to run` for an unloadable file). They are
the weakest evidence in this directory: they prove the parser handles that documented grammar, not
that a real Jest process printed these exact bytes. Capturing real Jest output is follow-up work.
