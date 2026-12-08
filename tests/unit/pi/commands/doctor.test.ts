import assert from "node:assert/strict";
import { test } from "node:test";

import {
  COMMAND_NAME,
  DOCTOR_ARGUMENT,
  formatDoctorReport,
  readPackageVersion,
  registerDoctorCommand,
  type DoctorExploreState,
} from "../../../../lib/pi/commands/doctor.ts";
import {
  detectHostCapabilities,
  HOST_CAPABILITIES,
  type HostCapabilities,
} from "../../../../lib/pi/host/capabilities.ts";

const ALL_PRESENT: HostCapabilities = detectHostCapabilities(
  Object.fromEntries(HOST_CAPABILITIES.map((name) => [name, () => undefined])),
);

interface Registered {
  name: string;
  description: string | undefined;
  handler: (args: string, ctx: never) => Promise<void>;
}

function captureHost(): { registered: Registered[]; host: { registerCommand: unknown } } {
  const registered: Registered[] = [];
  const host = {
    registerCommand(name: string, options: { description?: string; handler: Registered["handler"] }) {
      registered.push({ name, description: options.description, handler: options.handler });
    },
  };
  return { registered, host };
}

function captureUi(): { messages: string[]; ctx: never } {
  const messages: string[] = [];
  const ctx = { ui: { notify: (message: string) => messages.push(message) } };
  return { messages, ctx: ctx as never };
}

test("formatDoctorReport renders the version and every host capability as plain text", () => {
  const report = formatDoctorReport({ version: "0.1.0", capabilities: ALL_PRESENT });

  assert.equal(
    report,
    [
      "pi-code-intelligence doctor",
      "package version: 0.1.0",
      "host capabilities:",
      "  registerTool: present",
      "  registerCommand: present",
      "  registerFlag: present",
      "  registerToolRenderer: present",
      "  getAllTools: present",
      "  getActiveTools: present",
      "  setActiveTools: present",
    ].join("\n"),
  );
});

test("formatDoctorReport marks missing capabilities as absent", () => {
  const capabilities = detectHostCapabilities({ registerCommand: () => undefined });
  const report = formatDoctorReport({ version: "9.9.9", capabilities });
  const lines = report.split("\n");

  assert.equal(lines[0], "pi-code-intelligence doctor");
  assert.equal(lines[1], "package version: 9.9.9");
  assert.deepEqual(
    lines.slice(3),
    HOST_CAPABILITIES.map(
      (name) => `  ${name}: ${name === "registerCommand" ? "present" : "absent"}`,
    ),
  );
});

test("registerDoctorCommand registers the code-intelligence command once", () => {
  const { registered, host } = captureHost();

  registerDoctorCommand(host as never);

  assert.equal(registered.length, 1);
  assert.equal(registered[0]?.name, COMMAND_NAME);
  assert.equal(COMMAND_NAME, "code-intelligence");
  assert.match(registered[0]?.description ?? "", /capabilit/i);
});

test("the doctor argument reports the live host capabilities and package version", async () => {
  const { registered, host } = captureHost();
  const { messages, ctx } = captureUi();
  registerDoctorCommand(host as never);
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler(DOCTOR_ARGUMENT, ctx);

  assert.equal(messages.length, 1);
  assert.equal(
    messages[0],
    formatDoctorReport({
      version: readPackageVersion(),
      capabilities: detectHostCapabilities(host),
    }),
  );
  assert.match(messages[0] ?? "", /\npackage version: \d+\.\d+\.\d+\n/);
});

test("an unknown or missing argument explains the supported arguments", async () => {
  const { registered, host } = captureHost();
  const { messages, ctx } = captureUi();
  registerDoctorCommand(host as never);
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler("", ctx);
  await handler("diagnose", ctx);

  assert.equal(messages.length, 2);
  for (const message of messages) {
    assert.match(message, /code-intelligence doctor/);
    assert.doesNotMatch(message, /package version:/);
  }
});

test("readPackageVersion reads this package's manifest version", () => {
  assert.match(readPackageVersion(), /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
});

test("formatDoctorReport lists the active feature flags and the recall store state", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { explore: false, recall: true, outputShaping: true },
    storage: { status: "opened" },
  });
  const lines = report.split("\n");

  assert.deepEqual(lines.slice(-5), [
    "feature flags:",
    "  explore: off",
    "  outputShaping: on",
    "  recall: on",
    "recall store: opened",
  ]);
});

test("a store that could not be opened is reported with its reason and no bytes are claimed", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { recall: true },
    storage: { status: "unavailable", reason: "database-open-failed" },
  });

  assert.match(report, /^recall store: unavailable \(database-open-failed\)$/m);
});

test("the recall store line distinguishes a disabled feature from an unavailable store", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { recall: false },
    storage: { status: "not-opened" },
  });

  assert.match(report, /^recall store: not opened \(recall is off, nothing was stored\)$/m);
});

test("the doctor command reports the live feature flags and store state", async () => {
  const { registered, host } = captureHost();
  const { messages, ctx } = captureUi();
  registerDoctorCommand(host as never, {
    features: () => ({ explore: false, recall: true, outputShaping: true }),
    storage: () => ({ status: "opened" }),
  });
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler(DOCTOR_ARGUMENT, ctx);

  assert.equal(messages.length, 1);
  assert.match(messages[0] ?? "", /^feature flags:$/m);
  assert.match(messages[0] ?? "", /^  recall: on$/m);
  assert.match(messages[0] ?? "", /^recall store: opened$/m);
});

test("the doctor command never throws when the live state cannot be read", async () => {
  const { registered, host } = captureHost();
  const { messages, ctx } = captureUi();
  registerDoctorCommand(host as never, {
    features: () => {
      throw new Error("no runtime");
    },
    storage: () => {
      throw new Error("no runtime");
    },
  });
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler(DOCTOR_ARGUMENT, ctx);

  assert.equal(messages.length, 1);
  assert.match(messages[0] ?? "", /^recall store: not opened/m);
});

test("formatDoctorReport states explore off without probing a provider", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { explore: false },
    explore: { enabled: false },
  });
  assert.match(report, /^explore: off \(flag off; provider not probed\)$/m);
  assert.doesNotMatch(report, /explore index/);
});

test("formatDoctorReport states the explore flag, provider readiness and index state", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { explore: true },
    explore: { enabled: true, provider: { status: "ready", indexState: "ready" } },
  });
  assert.match(report, /^explore: on \(codegraph: ready; index: ready\)$/m);
});

test("an unavailable or uninitialized provider is named with its reason", () => {
  const unavailable: DoctorExploreState = {
    enabled: true,
    provider: { status: "unavailable", detail: "codegraph is not installed on PATH" },
  };
  const missing: DoctorExploreState = {
    enabled: true,
    provider: { status: "missing", detail: "CodeGraph index is not initialized", indexState: "missing" },
  };
  assert.match(
    formatDoctorReport({ version: "0.1.0", capabilities: ALL_PRESENT, features: { explore: true }, explore: unavailable }),
    /^explore: on \(codegraph: unavailable — codegraph is not installed on PATH\)$/m,
  );
  assert.match(
    formatDoctorReport({ version: "0.1.0", capabilities: ALL_PRESENT, features: { explore: true }, explore: missing }),
    /^explore: on \(codegraph: not-initialized; index: missing — CodeGraph index is not initialized\)$/m,
  );
});

test("the doctor command reports live explore state alongside the store", async () => {
  const { registered, host } = captureHost();
  const { messages, ctx } = captureUi();
  registerDoctorCommand(host as never, {
    features: () => ({ explore: true, recall: true, outputShaping: true }),
    storage: () => ({ status: "opened" }),
    explore: async () => ({ enabled: true, provider: { status: "ready", indexState: "ready" } }),
  });
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler(DOCTOR_ARGUMENT, ctx);

  assert.match(messages[0] ?? "", /^explore: on \(codegraph: ready; index: ready\)$/m);
  assert.match(messages[0] ?? "", /^recall store: opened$/m);
});

test("a doctor explore probe that throws is reported without breaking the report", async () => {
  const { registered, host } = captureHost();
  const { messages, ctx } = captureUi();
  registerDoctorCommand(host as never, {
    features: () => ({ explore: true }),
    storage: () => ({ status: "not-opened" }),
    explore: async () => {
      throw new Error("probe exploded");
    },
  });
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler(DOCTOR_ARGUMENT, ctx);

  assert.match(messages[0] ?? "", /^explore: unknown \(status could not be read\)$/m);
  assert.match(messages[0] ?? "", /^recall store: not opened/m);
});
