import assert from "node:assert/strict";
import { test } from "node:test";

import { armById } from "../../../../benchmarks/agents/arms.ts";
import {
  TOOL_OWNER_RECORD_VERSION,
  assessOwnership,
  ownershipFromInventory,
  unknownOwnership,
} from "../../../../benchmarks/agents/ownership.ts";

/**
 * Ownership evidence: which implementation answered a native name in a cell.
 *
 * The stream's `toolsAdded` declarations carry a tool's name, description and parameters only, so
 * ownership has to come from the tool registry the host exposes to an extension. These cases read
 * that record as data: what makes a name ours, what still makes it the host's, and what stays
 * undecided instead of being guessed.
 */

const PACKAGE_EXTENSION = "/repo/extensions/index.ts";
const BENCH_GREP_EXTENSION = "/repo/benchmarks/agents/extensions/grep-v1.ts";

function record(tools: readonly unknown[]): unknown {
  return { version: TOOL_OWNER_RECORD_VERSION, tools };
}

test("a name owned by this package's entry point is recorded as the replacement", () => {
  const ownership = ownershipFromInventory(
    record([
      { name: "read", path: PACKAGE_EXTENSION },
      { name: "grep", path: PACKAGE_EXTENSION },
      { name: "edit", path: PACKAGE_EXTENSION },
      { name: "bash", path: PACKAGE_EXTENSION },
    ]),
    PACKAGE_EXTENSION,
  );
  assert.deepEqual(ownership, { read: "replacement", grep: "replacement", edit: "replacement", bash: "replacement" });
});

test("a name the host still owns is native, and the two halves of one record are read separately", () => {
  const ownership = ownershipFromInventory(
    record([
      { name: "read", path: "builtin:read" },
      { name: "grep", path: PACKAGE_EXTENSION },
      { name: "edit", path: "builtin:edit" },
    ]),
    PACKAGE_EXTENSION,
  );
  assert.deepEqual(ownership, { read: "native", grep: "replacement", edit: "native", bash: "unknown" });
});

test("a record that decides nothing is unknown for that name, never a guess", () => {
  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ["no record at all", undefined],
    ["an object with no tools", {}],
    ["a tools field that is not a list", { tools: "read" }],
    ["an entry with no path", record([{ name: "read" }])],
    ["an entry owned by another extension", record([{ name: "read", path: "/elsewhere/ext.ts" }])],
    ["an entry for a different name", record([{ name: "write", path: PACKAGE_EXTENSION }])],
  ];
  for (const [label, inventory] of cases) {
    assert.deepEqual(
      ownershipFromInventory(inventory, PACKAGE_EXTENSION),
      { read: "unknown", grep: "unknown", edit: "unknown", bash: "unknown" },
      label,
    );
  }
});

test("the zero state is all unknown, so a cell without the record says so", () => {
  assert.deepEqual(unknownOwnership(), { read: "unknown", grep: "unknown", edit: "unknown", bash: "unknown" });
});

test("an arm that claims replacements fails for every claimed name it did not get", () => {
  const arm = armById("R");
  const met = assessOwnership(
    arm,
    record([
      { name: "read", path: PACKAGE_EXTENSION },
      { name: "grep", path: PACKAGE_EXTENSION },
      { name: "edit", path: PACKAGE_EXTENSION },
      { name: "bash", path: PACKAGE_EXTENSION },
    ]),
    PACKAGE_EXTENSION,
  );
  assert.deepEqual(met.failures, []);

  const broken = assessOwnership(
    arm,
    record([
      { name: "read", path: "builtin:read" },
      { name: "grep", path: PACKAGE_EXTENSION },
      { name: "edit", path: "/elsewhere/ext.ts" },
      { name: "bash", path: PACKAGE_EXTENSION },
    ]),
    PACKAGE_EXTENSION,
  );
  assert.deepEqual(broken.ownership, { read: "native", grep: "replacement", edit: "unknown", bash: "replacement" });
  assert.equal(broken.failures.length, 2, "one line per unmet claim, never a summary that hides a name");
  assert.match(broken.failures[0] ?? "", /arm R claims to replace read, but the host's own tool answered/);
  assert.match(broken.failures[0] ?? "", /builtin:read/);
  assert.match(broken.failures[1] ?? "", /arm R claims to replace edit, but no ownership record decided it/);
  assert.match(broken.failures[1] ?? "", /\/elsewhere\/ext\.ts/);

  const missing = assessOwnership(arm, undefined, PACKAGE_EXTENSION);
  assert.equal(missing.failures.length, 4);
  assert.match(missing.failures[0] ?? "", /no ownership record decided it/);
  assert.match(missing.failures[0] ?? "", /no record was written/);
});

test("a GR arm whose single grep is owned by its declared bench extension is the replacement", () => {
  for (const id of ["GR0", "GR3", "GR4"] as const) {
    const arm = armById(id);
    const assessed = assessOwnership(arm, record([{ name: "grep", path: BENCH_GREP_EXTENSION }]), PACKAGE_EXTENSION);
    assert.equal(assessed.ownership.grep, "replacement", `${id}: bench grep-v1 owner accepted`);
    assert.deepEqual(assessed.failures, [], `${id}: no ownership failure`);
  }
});

test("a GR arm still fails when grep is owned by an unrelated path, and bench ownership does not leak to other arms", () => {
  const unrelated = assessOwnership(
    armById("GR3"),
    record([{ name: "grep", path: "/elsewhere/ext.ts" }]),
    PACKAGE_EXTENSION,
  );
  assert.equal(unrelated.ownership.grep, "unknown");
  assert.equal(unrelated.failures.length, 1);
  assert.match(unrelated.failures[0] ?? "", /\/elsewhere\/ext\.ts/);

  // Arm R claims every replacement through the package extension and declares no bench grep
  // extension, so the bench path must not become a replacement owner for it.
  const otherArm = assessOwnership(
    armById("R"),
    record([
      { name: "read", path: PACKAGE_EXTENSION },
      { name: "grep", path: BENCH_GREP_EXTENSION },
      { name: "edit", path: PACKAGE_EXTENSION },
      { name: "bash", path: PACKAGE_EXTENSION },
    ]),
    PACKAGE_EXTENSION,
  );
  assert.equal(otherArm.ownership.grep, "unknown");
  assert.equal(otherArm.failures.length, 1);
  assert.match(otherArm.failures[0] ?? "", /arm R claims to replace grep/);
});

test("a second grep registration still fails, even when one owner is the declared bench extension", () => {
  const assessed = assessOwnership(
    armById("GR0"),
    record([
      { name: "grep", path: BENCH_GREP_EXTENSION },
      { name: "grep", path: PACKAGE_EXTENSION },
    ]),
    PACKAGE_EXTENSION,
  );
  assert.equal(assessed.ownership.grep, "unknown", "two registrations decide no single owner");
  assert.equal(assessed.failures.length, 1);
  assert.match(assessed.failures[0] ?? "", /arm GR0 claims to replace grep/);
});

test("an arm that claims nothing never fails, and reports what it observed", () => {
  const native = assessOwnership(
    armById("A"),
    record([
      { name: "read", path: "builtin:read" },
      { name: "grep", path: "builtin:grep" },
      { name: "edit", path: "builtin:edit" },
      { name: "bash", path: "builtin:bash" },
    ]),
    PACKAGE_EXTENSION,
  );
  assert.deepEqual(native.failures, []);
  assert.deepEqual(native.ownership, { read: "native", grep: "native", edit: "native", bash: "native" });
  assert.deepEqual(assessOwnership(armById("A"), undefined, PACKAGE_EXTENSION), {
    ownership: unknownOwnership(),
    failures: [],
  });
});
