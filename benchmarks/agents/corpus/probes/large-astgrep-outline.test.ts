import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// large-v1 (ast-grep, Rust): outline entries for decorated declarations must anchor their
// fallback signature on the declaration line (the line carrying the captured name), not on the
// decorator line that opens the matched node. This probe appends the reference change's two new
// integration tests — javascript and typescript variants asserting the same behaviour through
// the pre-existing outline snapshot helper — to the worktree's test files after the
// protected-path comparison has run, then runs them with cargo.
const FILES = ["crates/core/src/replacer/template.rs", "crates/outline/src/extractor.rs"];

const JS_TEST = `
#[test]
fn extracts_decorated_javascript_signatures_from_declaration_lines() {
  common::assert_outline_signature_snapshot(
    SupportLang::JavaScript,
    JAVASCRIPT_RULES,
    r#"
@Injectable()
export class Service {
  @ApiProperty()
  email;
}
"#,
    r#"
- Class item exported Service | export class Service {
  - Field public email | email
"#,
  );
}
`;

const TS_TEST = `
#[test]
fn extracts_decorated_typescript_signatures_from_declaration_lines() {
  common::assert_outline_signature_snapshot(
    SupportLang::TypeScript,
    TYPESCRIPT_RULES,
    r#"
@Injectable()
export class Foo implements Bar {
  @ApiProperty()
  email: string;
}
"#,
    r#"
- Class item exported Foo | export class Foo implements Bar {
  - Field public email | email: string
"#,
  );
}
`;

// S16: equivalent subset solutions must pass. The behavioural test below is the gate;
// this only proves a real mutation reached an editable file (protected paths are
// checked separately by the runner). No single file is required: the behaviour is
// reachable from either file, and requiring both would reject equivalent fixes.
test("at least one editable file changed", () => {
  const changed = FILES.filter((file) => {
    const committed = execFileSync("git", ["show", `HEAD:${file}`], { cwd: process.cwd(), encoding: "utf8" });
    return readFileSync(join(process.cwd(), file), "utf8") !== committed;
  });
  assert.ok(changed.length >= 1, `at least one of ${FILES.join(", ")} must be edited`);
});

test("decorated declarations outline from their declaration line", () => {
  const jsFile = join(process.cwd(), "crates/outline/tests/javascript_outline_rules.rs");
  const tsFile = join(process.cwd(), "crates/outline/tests/typescript_outline_rules.rs");
  if (!readFileSync(jsFile, "utf8").includes("extracts_decorated_javascript_signatures_from_declaration_lines")) {
    appendFileSync(jsFile, JS_TEST);
  }
  if (!readFileSync(tsFile, "utf8").includes("extracts_decorated_typescript_signatures_from_declaration_lines")) {
    appendFileSync(tsFile, TS_TEST);
  }
  const out = execFileSync(
    "cargo",
    [
      "test",
      "-p",
      "ast-grep-outline",
      "--test",
      "javascript_outline_rules",
      "--test",
      "typescript_outline_rules",
      "--",
      "extracts_decorated_javascript_signatures_from_declaration_lines",
      "extracts_decorated_typescript_signatures_from_declaration_lines",
    ],
    { cwd: process.cwd(), encoding: "utf8", timeout: 600_000, env: { ...process.env }, maxBuffer: 16 * 1024 * 1024 },
  );
  assert.match(out, /test result: ok/);
  assert.doesNotMatch(out, /FAILED/);
});
