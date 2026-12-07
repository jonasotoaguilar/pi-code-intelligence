import assert from "node:assert/strict";
import { test } from "node:test";

import {
  COMMAND_NAME,
  DOCTOR_ARGUMENT,
  formatDoctorReport,
  readPackageVersion,
  registerDoctorCommand,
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
