import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// large-v1 (ast-grep, Rust): the rule test runner must refuse snapshot IDs that are not single
// file names (path separators, "." / ".." segments, absolute paths) before touching any snapshot
// file — exit 8, error naming the ID and the required shape, in plain, --update-all and
// interactive update modes — and must preserve snapshot files whose test case no longer exists
// during an update instead of crashing. This probe appends the reference change's two new
// integration tests (which drive the built binary through the test harness that already existed
// at the pinned parent) after the protected-path comparison, then runs them with cargo.
const FILES = [
  "crates/cli/src/utils/error_context.rs",
  "crates/cli/src/verify.rs",
  "crates/cli/src/verify/find_file.rs",
];

const APPENDED = `
#[test]
fn test_sg_test_preserves_orphaned_snapshots() -> Result<()> {
  let dir = setup()?;
  let snapshots = dir.path().join("rule-tests/__snapshots__");
  std::fs::create_dir(&snapshots)?;
  let orphan = snapshots.join("old-snapshot.yml");
  let original = "id: nested/foo\\nsnapshots: {}\\n";
  std::fs::write(&orphan, original)?;
  Command::new(cargo_bin!())
    .current_dir(dir.path())
    .args(["test", "--update-all"])
    .assert()
    .success();
  assert_eq!(std::fs::read_to_string(orphan)?, original);
  assert!(snapshots.join("test-rule-snapshot.yml").is_file());
  Ok(())
}

#[test]
fn test_sg_test_rejects_paths_in_snapshot_ids() -> Result<()> {
  let root = TempDir::new()?;
  let absolute = root.path().join("test-rule");
  for id in [
    "../test-rule",
    "nested/../test-rule",
    "nested/test-rule",
    "./test-rule",
    absolute.to_str().unwrap(),
  ] {
    let rule = RULE.replace("test-rule", id);
    let test = TEST.replace("test-rule", id);
    // Include a valid case to check that updates fail before any writes.
    let dir = setup()?;
    std::fs::write(dir.path().join("rules/other.yml"), rule)?;
    std::fs::write(dir.path().join("rule-tests/other-test.yml"), test)?;
    for flag in [None, Some("--update-all"), Some("-i")] {
      Command::new(cargo_bin!())
        .current_dir(dir.path())
        .arg("test")
        .args(flag)
        .assert()
        .code(8)
        .stdout(predicates::str::is_empty())
        .stderr(contains(format!("Invalid snapshot ID \`{id}\`")))
        .stderr(contains("Snapshot IDs must be single file names"))
        .stderr(contains("other-test.yml"));
    }
    assert!(!dir.path().join("rule-tests/__snapshots__").exists());
    assert!(
      !dir
        .path()
        .join("rule-tests/test-rule-snapshot.yml")
        .exists()
    );
    assert!(!root.path().join("test-rule-snapshot.yml").exists());
  }
  Ok(())
}
`;

// S16: equivalent subset solutions must pass. The behavioural tests below are the gate;
// this only proves a real mutation reached an editable file (protected paths are
// checked separately by the runner). No single file is required: validation/refusal
// behaviour can be implemented from any of these files.
test("at least one editable file changed", () => {
  const changed = FILES.filter((file) => {
    const committed = execFileSync("git", ["show", `HEAD:${file}`], { cwd: process.cwd(), encoding: "utf8" });
    return readFileSync(join(process.cwd(), file), "utf8") !== committed;
  });
  assert.ok(changed.length >= 1, `at least one of ${FILES.join(", ")} must be edited`);
});

test("path-like snapshot IDs are refused before any write; orphaned snapshots survive updates", () => {
  const target = join(process.cwd(), "crates/cli/tests/verify_test.rs");
  const before = readFileSync(target, "utf8");
  if (!before.includes("test_sg_test_rejects_paths_in_snapshot_ids")) {
    appendFileSync(target, APPENDED);
  }
  const out = execFileSync(
    "cargo",
    [
      "test",
      "-p",
      "ast-grep",
      "--test",
      "verify_test",
      "--",
      "test_sg_test_rejects_paths_in_snapshot_ids",
      "test_sg_test_preserves_orphaned_snapshots",
    ],
    { cwd: process.cwd(), encoding: "utf8", timeout: 900_000, env: { ...process.env }, maxBuffer: 16 * 1024 * 1024 },
  );
  assert.match(out, /test result: ok/);
  assert.doesNotMatch(out, /FAILED/);
});
