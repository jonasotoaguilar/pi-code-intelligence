import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { NATIVE_TOOL_NAMES, type Config } from "../../../../contracts/config.ts";
import {
  PACKAGE_TOOL_NAMES,
  readToolInventory,
  reportIntegrationMode,
} from "../../../../lib/pi/compat/mode.ts";

/**
 * The compatibility adapter reports the mode that is actually in effect for the running host.
 * Replacement is claimed only from observed ownership in the host's own tool inventory, never from
 * configuration; a host that cannot answer yields an explicit unknown (A-09, ADR-0009).
 */

const PACKAGE_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

/** A path inside this package, the way the host reports a tool this package registered. */
const OWN_EXTENSION = `${PACKAGE_ROOT}extensions/index.ts`;
/** A sibling directory outside the package that only shares part of its path; not this package. */
const SIBLING_EXTENSION = join(PACKAGE_ROOT, "..", "other-package", "extensions", "index.ts");
const OTHER_EXTENSION = "/tmp/quiet-tools/extensions/quiet-tools.ts";

const AUGMENTED: Config["integration"] = { mode: "augmented", replaceTools: [], hideTools: [] };
const ADDITIVE: Config["integration"] = { mode: "additive", replaceTools: [], hideTools: [] };
const REPLACEMENT: Config["integration"] = { mode: "replacement", replaceTools: ["read", "grep"], hideTools: [] };
const HIDE_GREP_FIND_LS: Config["integration"] = { mode: "replacement", replaceTools: ["read"], hideTools: ["grep", "find", "ls"] };

interface ToolLike {
  name: string;
  path?: string;
  exposure?: string;
}

function hostWith(tools: readonly ToolLike[]): unknown {
  return {
    getAllTools: () =>
      tools.map((tool) => ({
        name: tool.name,
        description: "probe",
        parameters: {},
        exposure: tool.exposure ?? "direct",
        ...(tool.path === undefined
          ? {}
          : { sourceInfo: { path: tool.path, source: "local", scope: "user", origin: "top-level" } }),
      })),
  };
}

/** The host's own native tools plus this package's two uniquely named ones. */
function nativeHost(): readonly ToolLike[] {
  return [
    ...NATIVE_TOOL_NAMES.map((name) => ({ name, path: `builtin:${name}` })),
    ...PACKAGE_TOOL_NAMES.map((name) => ({ name, path: OWN_EXTENSION })),
  ];
}

test("a host without getAllTools reports an explicit unknown instead of a mode", () => {
  const read = readToolInventory({ registerTool: () => undefined });
  assert.equal(read.status, "unknown");
  assert.match(read.status === "unknown" ? read.detail : "", /getAllTools is absent/);

  const report = reportIntegrationMode({ registerTool: () => undefined }, AUGMENTED);
  assert.equal(report.mode, "unknown");
  assert.equal(report.replaced.length, 0);
  assert.match(report.reason, /getAllTools is absent/);
});

test("a throwing or malformed inventory is unknown, never a guess", () => {
  const throwing = {
    getAllTools: () => {
      throw new Error("no runtime");
    },
  };
  assert.equal(readToolInventory(throwing).status, "unknown");
  assert.match(reportIntegrationMode(throwing, REPLACEMENT).reason, /getAllTools threw/);

  for (const answer of [undefined, "read", { read: true }, [null], [{ description: "no name" }], [{ name: "" }]]) {
    const host = { getAllTools: () => answer };
    const read = readToolInventory(host);
    assert.equal(read.status, "unknown", JSON.stringify(answer));
    assert.equal(reportIntegrationMode(host, AUGMENTED).mode, "unknown");
  }
});

test("a hole in the reported inventory is unknown, so no permission is read through it", () => {
  const holey: unknown[] = [];
  holey[1] = { name: "read" };
  const read = readToolInventory({ getAllTools: () => holey });
  assert.equal(read.status, "unknown");
});

test("the configured additive and augmented modes are reported when this package owns no native name", () => {
  const host = hostWith(nativeHost());

  const augmented = reportIntegrationMode(host, AUGMENTED);
  assert.equal(augmented.mode, "augmented");
  assert.equal(augmented.configured, "augmented");
  assert.deepEqual(augmented.replaced, []);
  assert.deepEqual(augmented.preserved, [...NATIVE_TOOL_NAMES]);
  assert.match(augmented.reason, /no same-name tool/);

  const additive = reportIntegrationMode(host, ADDITIVE);
  assert.equal(additive.mode, "additive");
  assert.deepEqual(additive.replaced, []);
});

test("replacement is reported only when this package owns a native name in the host inventory", () => {
  const host = hostWith([
    { name: "read", path: OWN_EXTENSION },
    { name: "grep", path: OWN_EXTENSION },
    { name: "bash", path: "builtin:bash" },
    { name: "edit", path: "builtin:edit" },
    { name: "write", path: "builtin:write" },
    { name: "find", path: "builtin:find" },
    { name: "ls", path: "builtin:ls" },
    ...PACKAGE_TOOL_NAMES.map((name) => ({ name, path: OWN_EXTENSION })),
  ]);

  const report = reportIntegrationMode(host, REPLACEMENT);
  assert.equal(report.mode, "replacement");
  assert.deepEqual(report.replaced, ["read", "grep"]);
  assert.deepEqual(report.preserved, ["bash", "edit", "write", "find", "ls"]);
  assert.match(report.reason, /actively replaces read, grep/);
});

test("replacement is never claimed from configuration alone", () => {
  const report = reportIntegrationMode(hostWith(nativeHost()), REPLACEMENT);

  assert.equal(report.mode, "augmented");
  assert.equal(report.configured, "replacement");
  assert.deepEqual(report.replaced, []);
  assert.deepEqual(report.preserved, [...NATIVE_TOOL_NAMES]);
  assert.match(report.reason, /replacement was requested for read, grep/);
  assert.match(report.reason, /registered no same-name tool/);
});

test("an owned bash is reported as replaced, the same way an owned read is", () => {
  const host = hostWith([
    { name: "bash", path: OWN_EXTENSION },
    { name: "read", path: "builtin:read" },
  ]);
  const report = reportIntegrationMode(host, REPLACEMENT);
  assert.equal(report.mode, "replacement");
  assert.deepEqual(report.replaced, ["bash"]);
  assert.equal(report.preserved.includes("bash"), false, "a replaced name is never also reported as preserved");
});

test("another extension's same-name tool is not this package's replacement", () => {  const host = hostWith([
    { name: "read", path: OTHER_EXTENSION },
    { name: "grep", path: "builtin:grep" },
  ]);

  const report = reportIntegrationMode(host, REPLACEMENT);
  assert.equal(report.mode, "augmented");
  assert.deepEqual(report.replaced, []);
  assert.deepEqual(report.preserved, ["read", "grep"]);
});

test("only paths inside this package count as its own registration", () => {
  const host = hostWith([{ name: "read", path: SIBLING_EXTENSION }]);
  assert.equal(reportIntegrationMode(host, REPLACEMENT).mode, "augmented");
});

test("an entry the host reports without a source path is never treated as this package's tool", () => {
  const host = hostWith([{ name: "read" }, { name: "grep" }]);
  const report = reportIntegrationMode(host, REPLACEMENT);
  assert.equal(report.mode, "augmented");
  assert.deepEqual(report.preserved, ["read", "grep"]);
});

test("the package's own unique names never count as a replacement", () => {
  const host = hostWith(PACKAGE_TOOL_NAMES.map((name) => ({ name, path: OWN_EXTENSION })));
  const report = reportIntegrationMode(host, REPLACEMENT);
  assert.equal(report.mode, "augmented");
  assert.deepEqual(report.replaced, []);
  assert.deepEqual(report.preserved, []);
});

/* -------------------------------------------------------------------------- */
/* The pre-registration gate's decision travels with the mode report           */
/* -------------------------------------------------------------------------- */

test("a declined gate is named in the reason, not left looking like an accident", () => {
  const report = reportIntegrationMode(hostWith(nativeHost()), REPLACEMENT, {
    status: "declined",
    reason: "Gentle Shell markers are set (PI_PROGRAM_STATUS_APP) and GENTLE_PI_QUIET_TOOLS is not 0",
    registered: [],
    skipped: [
      { name: "read", reason: "Gentle Shell markers are set (PI_PROGRAM_STATUS_APP) and GENTLE_PI_QUIET_TOOLS is not 0" },
      { name: "write", reason: "write is not replaced by this package; only read, grep, edit and bash are implemented" },
    ],
  });

  assert.equal(report.mode, "augmented");
  assert.equal(report.replacement?.status, "declined");
  assert.deepEqual(report.replacement?.registered, []);
  assert.match(report.reason, /registered no same-name tool/);
  assert.match(report.reason, /the pre-registration gate declined registration \(Gentle Shell markers are set/);
});

test("a settled gate reports what registered and what stayed native", () => {
  const host = hostWith([
    { name: "read", path: OWN_EXTENSION },
    { name: "bash", path: "builtin:bash" },
    ...PACKAGE_TOOL_NAMES.map((name) => ({ name, path: OWN_EXTENSION })),
  ]);
  const report = reportIntegrationMode(host, REPLACEMENT, {
    status: "allowed",
    reason: "no Gentle Shell marker is set, so no same-name registrar is expected",
    registered: ["read"],
    skipped: [{ name: "write", reason: "write is not replaced by this package; only read, grep, edit and bash are implemented" }],
  });

  assert.equal(report.mode, "replacement");
  assert.deepEqual(report.replaced, ["read"]);
  assert.equal(report.replacement?.status, "allowed");
  assert.deepEqual(report.replacement?.registered, ["read"]);
  assert.equal(report.replacement?.skipped[0]?.name, "write");
});

test("hidden same-name tools are reported separately from active replacements", () => {
  const host = hostWith([
    { name: "read", path: OWN_EXTENSION },
    { name: "grep", path: OWN_EXTENSION, exposure: "hidden" },
    { name: "find", path: OWN_EXTENSION, exposure: "hidden" },
    { name: "ls", path: OWN_EXTENSION, exposure: "hidden" },
    { name: "bash", path: "builtin:bash" },
  ]);
  const report = reportIntegrationMode(host, HIDE_GREP_FIND_LS, {
    status: "allowed",
    reason: "no Gentle Shell marker is set",
    registered: ["read"],
    hidden: ["grep", "find", "ls"],
    skipped: [],
  });
  assert.equal(report.mode, "replacement");
  assert.deepEqual(report.replaced, ["read"]);
  assert.deepEqual(report.hidden, ["grep", "find", "ls"]);
  assert.deepEqual(report.preserved, ["bash"]);
  assert.match(report.reason, /hidden: grep, find, ls/);
});

test("a declined gate leaves requested hidden tools native and names them skipped", () => {
  const report = reportIntegrationMode(hostWith(nativeHost()), HIDE_GREP_FIND_LS, {
    status: "declined",
    reason: "quiet tools expected",
    registered: [],
    hidden: [],
    hiddenSkipped: [{ name: "grep", reason: "quiet tools expected" }],
    skipped: [],
  });
  assert.deepEqual(report.hidden, []);
  assert.deepEqual(report.hiddenSkipped, [{ name: "grep", reason: "quiet tools expected" }]);
  assert.ok(report.preserved.includes("grep"));
});

test("a mode that asks for no replacement reports no gate decision at all", () => {
  const report = reportIntegrationMode(hostWith(nativeHost()), AUGMENTED);
  assert.equal(report.replacement, undefined);
});
