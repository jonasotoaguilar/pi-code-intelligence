import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { DEFAULT_CONFIG, NATIVE_TOOL_NAMES, type Config } from "../../../../contracts/config.ts";
import type { TelemetryEvent } from "../../../../contracts/telemetry.ts";
import {
  CLEANUP_ARGUMENT,
  COMMAND_NAME,
  DOCTOR_ARGUMENT,
  formatDoctorReport,
  readPackageVersion,
  registerDoctorCommand,
  type DoctorConfigState,
  type DoctorDescriptionLoadoutState,
  type DoctorExploreState,
  type DoctorPrefetchState,
  type DoctorVisibilityState,
} from "../../../../lib/pi/commands/doctor.ts";
import {
  readCompatibilityReport,
  type CompatibilityReport,
  type IdentitySignal,
  type OverlayProbe,
} from "../../../../lib/pi/compat/session.ts";
import { resolveModelProfile } from "../../../../lib/policy/models.ts";
import { resolveRole } from "../../../../lib/policy/roles.ts";
import { estimateTokens, sanitizeProviderUsage } from "../../../../lib/telemetry/redaction.ts";
import {
  detectHostCapabilities,
  HOST_CAPABILITIES,
  type HostCapabilities,
} from "../../../../lib/pi/host/capabilities.ts";

const ALL_PRESENT: HostCapabilities = detectHostCapabilities(
  Object.fromEntries(HOST_CAPABILITIES.map((name) => [name, () => undefined])),
);

const PACKAGE_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
/** A path inside this package, the way the host reports a tool this package registered. */
const OWN_EXTENSION = join(PACKAGE_ROOT, "extensions", "index.ts");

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

function captureUi(): { messages: string[]; levels: string[]; ctx: never } {
  const messages: string[] = [];
  const levels: string[] = [];
  const ctx = {
    ui: {
      notify: (message: string, level: string) => {
        messages.push(message);
        levels.push(level);
      },
    },
  };
  return { messages, levels, ctx: ctx as never };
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
  assert.match(report, /^explore: on \(structural: ready; index: ready\)$/m);
});

test("a structural provider that was not probed reports that honestly", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { explore: true },
    explore: { enabled: true },
  });
  assert.match(report, /^explore: on \(structural provider not probed\)$/m);
});

test("an unavailable or uninitialized provider is named with its reason", () => {
  const unavailable: DoctorExploreState = {
    enabled: true,
    provider: { status: "unavailable", detail: "structural backend is not installed on PATH" },
  };
  const missing: DoctorExploreState = {
    enabled: true,
    provider: { status: "missing", detail: "structural index is not initialized", indexState: "missing" },
  };
  assert.match(
    formatDoctorReport({ version: "0.1.0", capabilities: ALL_PRESENT, features: { explore: true }, explore: unavailable }),
    /^explore: on \(structural: unavailable — structural backend is not installed on PATH\)$/m,
  );
  assert.match(
    formatDoctorReport({ version: "0.1.0", capabilities: ALL_PRESENT, features: { explore: true }, explore: missing }),
    /^explore: on \(structural: not-initialized; index: missing — structural index is not initialized\)$/m,
  );
});

test("formatDoctorReport reports running CLI, minimum/tested and index build diagnostics", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { explore: true },
    explore: {
      enabled: true,
      provider: {
        status: "ready",
        indexState: "ready",
        cliVersion: "1.6.5",
        minimumVersion: "1.6.5",
        testedVersion: "1.6.7",
        indexVersion: "1.6.5",
        reindexRecommended: true,
      },
    },
  });
  assert.match(
    report,
    /^explore: on \(structural: ready; index: ready; cli: 1\.6\.5 \(min 1\.6\.5, tested 1\.6\.7\); built with: 1\.6\.5; reindex recommended: yes\)$/m,
  );
});

test("an old CLI is reported with found version, minimum and upgrade guidance", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { explore: true },
    explore: {
      enabled: true,
      provider: {
        status: "unavailable",
        detail: "structural CLI 1.6.4 is below the required minimum 1.6.5; run `structural upgrade`",
        cliVersion: "1.6.4",
        minimumVersion: "1.6.5",
        testedVersion: "1.6.7",
      },
    },
  });
  assert.match(
    report,
    /^explore: on \(structural: unavailable; cli: 1\.6\.4 \(min 1\.6\.5, tested 1\.6\.7\) — structural CLI 1\.6\.4 .*structural upgrade.*\)$/m,
  );
});

test("a missing CLI stays unavailable and still reports minimum/tested hints", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { explore: true },
    explore: {
      enabled: true,
      provider: {
        status: "unavailable",
        detail: "structural backend is not installed on PATH",
        minimumVersion: "1.6.5",
        testedVersion: "1.6.7",
      },
    },
  });
  assert.match(
    report,
    /^explore: on \(structural: unavailable; cli: unavailable \(min 1\.6\.5, tested 1\.6\.7\) — structural backend is not installed on PATH\)$/m,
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

  assert.match(messages[0] ?? "", /^explore: on \(structural: ready; index: ready\)$/m);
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

test("the doctor command reports the live compatibility state", async () => {
  const { registered, host } = captureHost();
  const { messages, ctx } = captureUi();
  registerDoctorCommand(host as never, {
    features: () => ({ explore: false, recall: false, outputShaping: false }),
    storage: () => ({ status: "not-opened" }),
    config: () => configState({ integration: { mode: "augmented", replaceTools: [] } }),
    compat: () => compatState({ patch: { integration: { mode: "augmented", replaceTools: [] } } }),
  });
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler(DOCTOR_ARGUMENT, ctx);

  assert.match(
    messages[0] ?? "",
    /^tool ownership: augmented \(package adds: search, explore, recall; host keeps: read, grep, bash, edit, write, find, ls\)$/m,
  );
  assert.match(messages[0] ?? "", /^compat: pi host, top-level session, overlay: absent$/m);
});

test("a compatibility read that throws leaves the rest of the report intact", async () => {
  const { registered, host } = captureHost();
  const { messages, ctx } = captureUi();
  registerDoctorCommand(host as never, {
    features: () => ({ explore: false }),
    storage: () => ({ status: "not-opened" }),
    config: () => configState(),
    compat: () => {
      throw new Error("no host");
    },
  });
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler(DOCTOR_ARGUMENT, ctx);

  assert.match(messages[0] ?? "", /^recall store: not opened/m);
  assert.match(messages[0] ?? "", /^config source: /m);
  assert.doesNotMatch(messages[0] ?? "", /^tool ownership:/m);
});

function resolvedConfig(patch: Partial<Config> = {}): Config {
  return { ...structuredClone(DEFAULT_CONFIG), ...patch };
}

function configState(
  patch: Partial<Config> = {},
  state: Partial<Omit<DoctorConfigState, "config">> = {},
): DoctorConfigState {
  return { config: resolvedConfig(patch), layers: ["global", "project"], projectTrusted: true, ...state };
}

interface ToolLike {
  name: string;
  path?: string;
}

/** A host double that reports a tool inventory, with no process behind it. */
function hostWith(tools: readonly ToolLike[]): unknown {
  return {
    getAllTools: () =>
      tools.map((tool) => ({
        name: tool.name,
        ...(tool.path === undefined ? {} : { sourceInfo: { path: tool.path } }),
      })),
  };
}

/** The host's own native tools plus this package's two uniquely named ones. */
const NATIVE_HOST = hostWith([
  ...NATIVE_TOOL_NAMES.map((name) => ({ name, path: `builtin:${name}` })),
  { name: "explore", path: "/tmp/pi-code-intelligence/extensions/index.ts" },
  { name: "recall", path: "/tmp/pi-code-intelligence/extensions/index.ts" },
]);

const NO_OVERLAY: OverlayProbe = { exists: () => false, list: () => [] };

interface CompatOptions {
  patch?: Partial<Config>;
  host?: unknown;
  signal?: IdentitySignal;
  env?: Record<string, string | undefined>;
  cwd?: string;
  home?: string;
  probe?: OverlayProbe;
}

/** The report `doctor` receives, read through the same adapter the extension uses. */
function compatState(options: CompatOptions = {}): CompatibilityReport {
  return readCompatibilityReport({
    host: options.host ?? NATIVE_HOST,
    config: resolvedConfig(options.patch ?? {}),
    cwd: options.cwd ?? "/tmp/project",
    home: options.home ?? "/tmp/agent-home",
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    env: options.env ?? {},
    probe: options.probe ?? NO_OVERLAY,
  });
}

function telemetryEvent(overrides: Partial<TelemetryEvent> = {}): TelemetryEvent {
  const outputBytes = overrides.outputBytes ?? 0;
  return {
    schemaVersion: 1,
    runId: "session-wiring",
    sessionId: "session-wiring",
    callId: "call-1",
    nested: false,
    operation: "explore",
    outcome: "ok",
    durationMs: 1,
    outputBytes,
    tokenEstimate: estimateTokens(outputBytes),
    recordedAt: "2026-01-01T00:00:00.000Z",
    fallbacks: [],
    limitations: [],
    ...overrides,
  };
}

test("a healthy session reports the source, mapping, ownership, bounds, schema and metric counts", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    explore: { enabled: true, provider: { status: "ready", indexState: "ready" } },
    features: { explore: true, recall: true, outputShaping: true },
    storage: { status: "opened", schemaVersion: 2, warnings: [] },
    config: configState({ integration: { mode: "augmented", replaceTools: [] } }),
    compat: compatState({ patch: { integration: { mode: "augmented", replaceTools: [] } } }),
    metrics: {
      events: [
        telemetryEvent({ callId: "explore-1", outputBytes: 400 }),
        telemetryEvent({ callId: "recall-1", operation: "recall", outputBytes: 100 }),
        telemetryEvent({
          callId: "explore-1:child:1",
          operation: "cie",
          nested: true,
          parentCallId: "explore-1",
        }),
      ],
    },
  });

  assert.equal(
    report,
    [
      "pi-code-intelligence doctor",
      "package version: 0.1.0",
      "explore: on (structural: ready; index: ready)",
      "host capabilities:",
      "  registerTool: present",
      "  registerCommand: present",
      "  registerFlag: present",
      "  registerToolRenderer: present",
      "  getAllTools: present",
      "  getActiveTools: present",
      "  setActiveTools: present",
      "feature flags:",
      "  explore: on",
      "  outputShaping: on",
      "  recall: on",
      "recall store: opened",
      "store schema: version 2, warnings: none",
      "config source: global file, project file",
      "project config: trusted",
      "role mapping: default -> default",
      "model profile mapping: default -> universal",
      "tool ownership: augmented (package adds: search, explore, recall; host keeps: read, grep, bash, edit, write, find, ls)",
      "compat: pi host, top-level session, overlay: absent",
      "prefetch: off (prompts.enabled is off; no prompt hook is registered)",
      "output: safe (max delta chain: 3, raw retention: off, retention days: 7, store MiB: 128)",
      "telemetry: on (events: 3, calls: 2, backend calls: 1, bytes: 500)",
      "  token ledger: 500 delivered bytes, 125 estimated tokens (bytes/4, telemetry-only; no cutoff)",
      "  ledger provider/cie: 1 entry, 0 bytes, 0 tokens",
      "  ledger tool/explore: 1 entry, 400 bytes, 100 tokens",
      "  ledger tool/recall: 1 entry, 100 bytes, 25 tokens",
      "  explore: calls: 1, bytes: 400",
      "  recall: calls: 1, bytes: 100",
      "  cie: calls: 1, bytes: 0",
    ].join("\n"),
  );
});

test("an unavailable store reports no schema and claims no measurement", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { explore: true, recall: true },
    storage: { status: "unavailable", reason: "database-open-failed" },
    explore: {
      enabled: true,
      provider: { status: "missing", detail: "structural index is not initialized", indexState: "missing" },
    },
    config: configState(),
  });

  assert.match(report, /^recall store: unavailable \(database-open-failed\)$/m);
  assert.match(
    report,
    /^explore: on \(structural: not-initialized; index: missing — structural index is not initialized\)$/m,
  );
  assert.match(report, /^telemetry: on \(no measurements: the store is not open\)$/m);
  assert.doesNotMatch(report, /^store schema:/m);
  assert.doesNotMatch(report, /^  \w.*: calls: /m);
});

test("telemetry off is reported without any metric line", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { explore: false },
    storage: { status: "not-opened" },
    config: configState({ telemetry: { enabled: false, includeSource: false, includePrompts: false } }),
    metrics: { events: [telemetryEvent({ outputBytes: 400 })] },
  });

  assert.match(report, /^telemetry: off \(telemetry.enabled is off; no metrics recorded\)$/m);
  assert.doesNotMatch(report, /^telemetry: on/m);
  assert.doesNotMatch(report, /^  explore: calls: /m);
});

test("an untrusted project is named with the defaults it fell back to", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { explore: false },
    config: configState({}, { layers: [], projectTrusted: false }),
  });

  assert.match(report, /^config source: defaults$/m);
  assert.match(report, /^project config: ignored \(the project is not trusted\)$/m);
});

test("a discarded invalid config layer is surfaced beside the effective source, naming only layer, field and code", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { explore: false },
    config: configState({}, {
      layers: [],
      projectTrusted: true,
      discardedConfig: ["global config providers.structural (invalid)"],
    }),
  });
  assert.match(report, /^config source: defaults$/m);
  assert.match(report, /^config discarded: global config providers\.structural \(invalid\)$/m);
  assert.doesNotMatch(report, /discarded.*bogus|bogus-provider/);
});

test("valid cie/none selections (no discarded layer) stay silent", () => {
  for (const structural of ["cie", "none"] as const) {
    const report = formatDoctorReport({
      version: "0.1.0",
      capabilities: ALL_PRESENT,
      config: configState({ providers: { structural, textual: "ripgrep" } }, { layers: ["global"] }),
    });
    assert.match(report, /^config source: global file$/m);
    assert.doesNotMatch(report, /^config discarded:/m);
  }
});

test("a trusted project with no file reports plain defaults as trusted", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    config: configState({}, { layers: [], projectTrusted: true }),
  });

  assert.match(report, /^config source: defaults$/m);
  assert.match(report, /^project config: trusted$/m);
});

test("replacement ownership is reported when the host shows this package owning the native names", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    config: configState({ integration: { mode: "replacement", replaceTools: ["read", "grep"] } }),
    compat: compatState({
      patch: { integration: { mode: "replacement", replaceTools: ["read", "grep"] } },
      host: hostWith([
        { name: "read", path: OWN_EXTENSION },
        { name: "grep", path: OWN_EXTENSION },
        ...NATIVE_TOOL_NAMES.filter((name) => name !== "read" && name !== "grep").map((name) => ({
          name,
          path: `builtin:${name}`,
        })),
      ]),
    }),
  });

  assert.match(
    report,
    /^tool ownership: replacement \(package adds: search, explore, recall; package replaces: read, grep; host keeps: bash, edit, write, find, ls\)$/m,
  );
});

test("a configured replacement that registered no same-name tool is reported as augmented", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    config: configState({ integration: { mode: "replacement", replaceTools: ["read", "grep"] } }),
    compat: compatState({ patch: { integration: { mode: "replacement", replaceTools: ["read", "grep"] } } }),
  });

  assert.match(
    report,
    /^tool ownership: augmented \(package adds: search, explore, recall; host keeps: read, grep, bash, edit, write, find, ls\) — replacement was requested for read, grep but this package registered no same-name tool; the session runs augmented$/m,
  );
  assert.doesNotMatch(report, /package replaces:/);
});

test("a host that cannot report its tools is reported as an unknown mode", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    config: configState(),
    compat: compatState({ host: {} }),
  });

  assert.match(report, /^tool ownership: unknown \(the host did not report its tool inventory \(getAllTools is absent\)\)$/m);
  assert.doesNotMatch(report, /host keeps:/);
});

test("overlay and child provenance is one bounded line naming what was observed", () => {
  const home = "/tmp/gentle-home";
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    config: configState(),
    compat: compatState({
      env: {
        PI_PROGRAM_STATUS_APP: "gentle-shell",
        GENTLE_PI_AGENT_HOME: home,
        GENTLE_PI_AGENTS_CHILD: "1",
      },
      home,
      probe: {
        exists: (path) => path === join(home, "tools.json"),
        list: () => [],
      },
    }),
  });

  assert.match(report, /^compat: gentle-shell host, delegated child session, overlay: present \(tools.json\)$/m);
  assert.equal(report.split("\n").filter((line) => line.startsWith("compat:")).length, 1);
});

test("role and model profile mapping come from the policy resolvers, not a second copy", () => {
  const config = resolvedConfig({
    roles: { default: "default", routing: { worker: "coder" } },
    modelProfiles: { default: "universal", routing: { "example/fast": "concise" } },
  });
  const role = resolveRole({ agentName: "worker" }, config.roles);
  const modelProfile = resolveModelProfile({ provider: "example", modelId: "fast" }, config.modelProfiles);

  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    config: { config, layers: [], projectTrusted: true },
    compat: compatState({
      patch: { roles: config.roles, modelProfiles: config.modelProfiles },
      signal: { role: { agentName: "worker" }, model: { provider: "example", modelId: "fast" } },
    }),
  });

  assert.equal(role.source, "routing");
  assert.equal(modelProfile.source, "routing");
  assert.match(report, new RegExp(`^role mapping: ${role.source} -> ${role.role}$`, "m"));
  assert.match(
    report,
    new RegExp(`^model profile mapping: ${modelProfile.source} -> ${modelProfile.profile}$`, "m"),
  );
});

test("the output line states the mode and every retention bound", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    config: configState({
      output: { mode: "adaptive", maxDeltaChain: 5, retainRaw: true, retentionDays: 30, maxStoreMiB: 512 },
    }),
  });

  assert.match(
    report,
    /^output: adaptive \(max delta chain: 5, raw retention: on, retention days: 30, store MiB: 512\)$/m,
  );
});

test("metric counts are aggregated per name and disclose what was not retained", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    storage: { status: "opened", schemaVersion: 2 },
    config: configState(),
    metrics: {
      events: [
        telemetryEvent({ callId: "explore-1", outputBytes: 400 }),
        telemetryEvent({ callId: "explore-2", outputBytes: 100 }),
        telemetryEvent({ callId: "recall-1", operation: "recall", outputBytes: 50 }),
        telemetryEvent({ callId: "explore-1:child:1", operation: "cie", nested: true }),
        telemetryEvent({ callId: "telemetry-1", operation: "telemetry", outcome: "partial", dropped: 2 }),
      ],
      omitted: 5,
    },
  });

  assert.match(
    report,
    /^telemetry: on \(events: 4, calls: 3, backend calls: 1, bytes: 550, dropped: 2, not retained: 5\)$/m,
  );
  assert.deepEqual(report.split("\n").slice(-3), [
    "  explore: calls: 2, bytes: 500",
    "  recall: calls: 1, bytes: 50",
    "  cie: calls: 1, bytes: 0",
  ]);
  assert.match(report, /^store schema: version 2, warnings: none$/m);
});

test("store warnings are shown by their codes", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    storage: { status: "opened", schemaVersion: 2, warnings: ["wal-unavailable"] },
  });

  assert.match(report, /^store schema: version 2, warnings: wal-unavailable$/m);
});

test("a session that has not started yet reports no configuration lines", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    features: { explore: false },
    storage: { status: "not-opened" },
  });

  assert.doesNotMatch(report, /^config source:/m);
  assert.doesNotMatch(report, /^telemetry:/m);
});

test("the cleanup argument runs the sweep and reports exactly what it deleted", async () => {
  const { registered, host } = captureHost();
  const { messages, levels, ctx } = captureUi();
  registerDoctorCommand(host as never, {
    features: () => ({ explore: false, recall: true, outputShaping: true }),
    storage: () => ({ status: "opened" }),
    cleanup: () => ({ status: "cleaned", deletedBlobs: 1, deletedOrphanFiles: 0, deletedTempFiles: 2 }),
  });
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler(CLEANUP_ARGUMENT, ctx);

  assert.deepEqual(messages, [
    "cleanup: deleted expired blobs: 1, orphan files: 0, stale temp files: 2",
  ]);
  assert.deepEqual(levels, ["info"]);
});

test("cleanup without a store runtime refuses and deletes nothing", async () => {
  const { registered, host } = captureHost();
  const { messages, levels, ctx } = captureUi();
  registerDoctorCommand(host as never, {
    features: () => ({ recall: false }),
    storage: () => ({ status: "not-opened" }),
  });
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler(CLEANUP_ARGUMENT, ctx);

  assert.deepEqual(messages, [
    "cleanup: refused (no store runtime in this session; nothing was deleted)",
  ]);
  assert.deepEqual(levels, ["warning"]);
});

test("a cleanup that throws is reported instead of escaping the command", async () => {
  const { registered, host } = captureHost();
  const { messages, levels, ctx } = captureUi();
  registerDoctorCommand(host as never, {
    features: () => ({ recall: false }),
    storage: () => ({ status: "not-opened" }),
    cleanup: () => {
      throw new Error("sweep exploded");
    },
  });
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler(CLEANUP_ARGUMENT, ctx);

  assert.deepEqual(messages, [
    "cleanup: refused (error: sweep exploded; the sweep may be incomplete)",
  ]);
  assert.deepEqual(levels, ["warning"]);
});

test("the usage text names the supported arguments", async () => {
  const { registered, host } = captureHost();
  const { messages, ctx } = captureUi();
  registerDoctorCommand(host as never);
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler("", ctx);

  assert.match(messages[0] ?? "", /^\/code-intelligence doctor — /m);
  assert.match(messages[0] ?? "", /^\/code-intelligence cleanup — /m);
});

// --- Context visibility (O05) -------------------------------------------------------------

const VISIBILITY_CONFIG: DoctorConfigState = {
  config: DEFAULT_CONFIG,
  layers: [],
  projectTrusted: false,
};

test("the doctor report prints one bounded visibility line with what the registry holds", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    config: VISIBILITY_CONFIG,
    visibility: {
      deliveries: 2,
      observations: 3,
      latest: {
        id: "call-alpha",
        state: { state: "unknown", reason: "parallel-unattributed", note: "a parallel batch straddled it" },
      },
    },
  });

  assert.match(
    report,
    /^visibility: registry on \(2 delivered, 3 observations; newest claim: unknown \(parallel-unattributed\)\)$/m,
  );
});

test("the visibility line names the claim it can make, or that there is none yet", () => {
  const cases: Array<[DoctorVisibilityState["latest"], string]> = [
    [undefined, "none yet"],
    [
      { id: "call-a", state: { state: "present", request: 4, branchId: "branch-1", boundary: "pre-request-transcript", note: "note" } },
      "present at request 4 (pre-request transcript only)",
    ],
    [{ id: "call-a", state: { state: "pending", note: "note" } }, "pending (no later request observed)"],
    [{ id: "call-a", state: { state: "absent", request: 2, branchId: "branch-1", note: "note" } }, "absent at request 2"],
    [
      { id: "call-a", state: { state: "invalidated", reason: "compaction", note: "note" } },
      "invalidated (compaction)",
    ],
    [
      { id: "call-a", state: { state: "unknown", reason: "not-recorded", note: "note" } },
      "unknown (not-recorded)",
    ],
  ];

  for (const [latest, expected] of cases) {
    const report = formatDoctorReport({
      version: "0.1.0",
      capabilities: ALL_PRESENT,
      config: VISIBILITY_CONFIG,
      visibility: { deliveries: 1, observations: 1, ...(latest === undefined ? {} : { latest }) },
    });
    assert.match(report, new RegExp(`newest claim: ${expected.replace(/[()]/g, "\\$&")}\\)$`, "m"), expected);
  }
});

test("recorder failures are reported only when a recording step actually failed", () => {
  const quiet = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    config: VISIBILITY_CONFIG,
    visibility: { deliveries: 1, observations: 1 },
  });
  assert.match(quiet, /^visibility: registry on \(1 delivered, 1 observations; newest claim: none yet\)$/m);
  assert.doesNotMatch(quiet, /recorder errors/);

  const failing = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    config: VISIBILITY_CONFIG,
    visibility: { deliveries: 1, observations: 1, failures: 2 },
  });
  assert.match(failing, /^visibility: registry on \(1 delivered, 1 observations, 2 recorder errors; /m);
});

test("the doctor command reads the visibility registry through its dependencies", async () => {
  const { registered, host } = captureHost();
  const { messages, ctx } = captureUi();
  registerDoctorCommand(host as never, {
    features: () => ({ recall: true }),
    storage: () => ({ status: "opened" }),
    visibility: () => ({
      deliveries: 1,
      observations: 2,
      latest: { id: "call-alpha", state: { state: "present", request: 2, branchId: "branch-1", boundary: "pre-request-transcript", note: "note" } },
    }),
  });
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler(DOCTOR_ARGUMENT, ctx);

  assert.match(messages[0] ?? "", /^visibility: registry on \(1 delivered, 2 observations; newest claim: present at request 2/m);
});

test("a visibility read that throws leaves the line out instead of failing the report", async () => {
  const { registered, host } = captureHost();
  const { messages, ctx } = captureUi();
  registerDoctorCommand(host as never, {
    features: () => ({ recall: false }),
    storage: () => ({ status: "not-opened" }),
    visibility: () => {
      throw new Error("registry exploded");
    },
  });
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler(DOCTOR_ARGUMENT, ctx);

  assert.doesNotMatch(messages[0] ?? "", /visibility:/);
  assert.match(messages[0] ?? "", /pi-code-intelligence doctor/);
});

// --- Scoped task prefetch (E03) -----------------------------------------------------------

const PREFETCH_CONFIG: DoctorConfigState = {
  config: {
    ...DEFAULT_CONFIG,
    prompts: { ...DEFAULT_CONFIG.prompts, enabled: true },
    features: { ...DEFAULT_CONFIG.features, prefetch: true },
  },
  layers: [],
  projectTrusted: false,
};

function prefetchReport(prefetch: DoctorPrefetchState | undefined, config = PREFETCH_CONFIG): string {
  return formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    config,
    ...(prefetch === undefined ? {} : { prefetch }),
  });
}

test("the prefetch line reports the arm as off when prompts or the flag are off", () => {
  const promptsOff = prefetchReport(undefined, {
    config: { ...PREFETCH_CONFIG.config, prompts: { ...PREFETCH_CONFIG.config.prompts, enabled: false } },
    layers: [],
    projectTrusted: false,
  });
  assert.match(promptsOff, /^prefetch: off \(prompts\.enabled is off; no prompt hook is registered\)$/m);

  const flagOff = prefetchReport(undefined, {
    config: { ...PREFETCH_CONFIG.config, features: { ...PREFETCH_CONFIG.config.features, prefetch: false } },
    layers: [],
    projectTrusted: false,
  });
  assert.match(flagOff, /^prefetch: off \(features\.prefetch is off; the arm is not asked\)$/m);
});

test("the prefetch line says when the arm is on but no task has been observed", () => {
  assert.match(prefetchReport(undefined), /^prefetch: on \(no task observed yet in this session\)$/m);
});

test("the prefetch line states an injection with its size and what it spent", () => {
  const report = prefetchReport({
    decision: { status: "injected", items: 3, bytes: 412, text: "evidence" },
    gathers: 1,
    queries: 2,
    reused: false,
  });
  assert.match(report, /^prefetch: on \(task: injected 3 locations \(412 bytes\); gathers: 1, queries: 2\)$/m);

  const reused = prefetchReport({
    decision: { status: "injected", items: 3, bytes: 412, text: "evidence" },
    gathers: 1,
    queries: 2,
    reused: true,
  });
  assert.match(reused, /reused for this turn\)$/m);
});

test("nothing to prefetch and a failed prefetch are different lines", () => {
  const nothing = prefetchReport({
    decision: { status: "skipped", reason: "nothing-named", detail: "the task names no path or symbol" },
    gathers: 1,
    queries: 0,
    reused: false,
  });
  assert.match(
    nothing,
    /^prefetch: on \(task: nothing to prefetch: the task names no path or symbol; the task names no path or symbol; gathers: 1, queries: 0\)$/m,
  );

  const weak = prefetchReport({
    decision: {
      status: "skipped",
      reason: "weak-match",
      detail: "every match is a configuration or documentation mention",
    },
    gathers: 1,
    queries: 1,
    reused: false,
  });
  assert.match(weak, /^prefetch: on \(task: nothing to prefetch: the only matches are configuration or documentation;/m);

  const failed = prefetchReport({
    decision: { status: "skipped", reason: "failed", detail: "ripgrep is unavailable: backend failure (missing-backend)" },
    gathers: 1,
    queries: 1,
    reused: false,
  });
  assert.match(failed, /^prefetch: on \(task: prefetch failed; ripgrep is unavailable: backend failure \(missing-backend\); gathers: 1, queries: 1\)$/m);
});

test("the prefetch line is bounded, whatever a provider reported", () => {
  const report = prefetchReport({
    decision: { status: "skipped", reason: "failed", detail: "x".repeat(500) },
    gathers: 1,
    queries: 1,
    reused: false,
  });
  const line = report.split("\n").find((entry) => entry.startsWith("prefetch: ")) ?? "";
  assert.ok(line.length <= 200, line);
  assert.match(line, /…$/);
});

/* -------------------------------------------------------------------------- */
/* the loadout description seam (T4) and its carrier                          */
/* -------------------------------------------------------------------------- */

function descriptionLoadoutReport(state: DoctorDescriptionLoadoutState): string {
  return formatDoctorReport({ version: "0.1.0", capabilities: ALL_PRESENT, descriptionLoadout: state });
}

function descriptionLoadoutLine(report: string): string {
  return report.split("\n").find((line) => line.startsWith("loadout descriptions: ")) ?? "";
}

test("the loadout line says the arm is off when features.augmentation is off", () => {
  const line = descriptionLoadoutLine(
    descriptionLoadoutReport({ enabled: false, carriers: ["surface_descriptions"], admitted: [], active: [] }),
  );
  assert.equal(line, "loadout descriptions: off (features.augmentation is off; no line is added)");
});

test("the loadout line names the owned tool that carries the seam, not an extra tool", () => {
  const line = descriptionLoadoutLine(
    descriptionLoadoutReport({
      enabled: true,
      carriers: ["read", "grep"],
      admitted: ["read", "grep"],
      active: ["read", "grep"],
    }),
  );
  assert.equal(line, "loadout descriptions: on (carried by read, grep)");
});

test("a carrier the host's tool selection does not admit is reported inert, with both measured invocations", () => {
  const line = descriptionLoadoutLine(
    descriptionLoadoutReport({ enabled: true, carriers: ["surface_descriptions"], admitted: [], active: [] }),
  );
  assert.equal(
    line,
    "loadout descriptions: inert (the host's tool selection does not admit surface_descriptions; " +
      'add it with --tools "…,surface_descriptions" or -t "+surface_descriptions")',
  );
  // The two invocations the request-level cases measured, quoted as a user would type them.
  assert.match(line, /--tools "…,surface_descriptions"/);
  assert.match(line, /-t "\+surface_descriptions"/);
});

test("the loadout line names the owned carriers when none of them is admitted either", () => {
  const line = descriptionLoadoutLine(
    descriptionLoadoutReport({ enabled: true, carriers: ["read", "grep"], admitted: [], active: [] }),
  );
  assert.match(line, /^loadout descriptions: inert \(the host's tool selection does not admit read or grep; /);
  assert.match(line, /--tools "…,read" or -t "\+read"/);
});

test("a host that cannot report its tool inventory is unknown, never inert and never on", () => {
  const line = descriptionLoadoutLine(
    descriptionLoadoutReport({ enabled: true, carriers: ["surface_descriptions"], admitted: "unknown", active: [] }),
  );
  assert.equal(
    line,
    "loadout descriptions: unknown (the host did not report its tool inventory, so admission cannot be checked)",
  );
});

test("a carrier the session deactivated is inactive, never on: the registry is not what the session declares", () => {
  const line = descriptionLoadoutLine(
    descriptionLoadoutReport({ enabled: true, carriers: ["read"], admitted: ["read"], active: [] }),
  );
  assert.equal(
    line,
    "loadout descriptions: inactive (read is registered and admitted, and this session does not declare it; " +
      "re-activate it in this session's tool selection to carry the line)",
  );
  assert.doesNotMatch(line, /^loadout descriptions: on/);
});

test("one carrier of several staying active is still on, and names only what the session declares", () => {
  const line = descriptionLoadoutLine(
    descriptionLoadoutReport({
      enabled: true,
      carriers: ["read", "grep"],
      admitted: ["read", "grep"],
      active: ["grep"],
    }),
  );
  assert.equal(line, "loadout descriptions: on (carried by grep)");
});

test("a host that cannot report its active tool set is unknown, never on", () => {
  const line = descriptionLoadoutLine(
    descriptionLoadoutReport({ enabled: true, carriers: ["read"], admitted: ["read"], active: "unknown" }),
  );
  assert.equal(
    line,
    "loadout descriptions: unknown (the host did not report its active tool set, so the session's declarations cannot be read)",
  );
});

test("the doctor command reports the seam's carrier state from the live runtime", async () => {
  const { registered, host } = captureHost();
  const { messages, ctx } = captureUi();
  registerDoctorCommand(host as never, {
    features: () => ({}),
    storage: () => ({ status: "not-opened" }),
    descriptionLoadout: () => ({ enabled: true, carriers: ["surface_descriptions"], admitted: [], active: [] }),
  });
  const handler = registered[0]?.handler;
  assert.ok(handler);

  await handler(DOCTOR_ARGUMENT, ctx);
  assert.match(messages[0] ?? "", /^loadout descriptions: inert \(the host's tool selection does not admit surface_descriptions; /m);
});

function responseEvent(overrides: Record<string, unknown> = {}): never {
  return {
    schemaVersion: 1,
    runId: "session-wiring",
    sessionId: "session-wiring",
    callId: "response-1",
    nested: false,
    operation: "provider-response",
    outcome: "ok",
    durationMs: 900,
    outputBytes: 0,
    tokenEstimate: estimateTokens(0),
    recordedAt: "2026-01-01T00:00:00.000Z",
    fallbacks: [],
    limitations: [],
    ...overrides,
  } as never;
}

test("doctor reports provider tokens, cost sources and TTFT only for observed responses", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    storage: { status: "opened", schemaVersion: 2 },
    config: configState(),
    metrics: {
      events: [
        telemetryEvent({ callId: "explore-1", outputBytes: 400 }),
        responseEvent({
          callId: "response-1",
          ttftMs: 250,
          turnDurationMs: 900,
          providerUsage: sanitizeProviderUsage({
            input: 120, output: 45, cacheRead: 30, cacheWrite: 10, reasoning: 12, totalTokens: 205,
            cost: { total: 0.0046, totalFromProvider: true },
          }),
        }),
        responseEvent({
          callId: "response-2",
          outcome: "partial",
          limitations: ["provider-usage-unreported", "ttft-unreported"],
        }),
      ],
    },
  });

  assert.match(report, /^  provider responses: 2 \(1 reported, 1 unreported\)$/m);
  assert.match(report, /^  provider tokens: input 120, output 45, cache read 30, cache write 10, reasoning 12, total 205$/m);
  assert.match(report, /^  provider cost \(provider-reported\): \$0\.0046 over 1 response\(s\)$/m);
  assert.match(report, /^  provider cost: unknown for 1 response\(s\)$/m);
  assert.match(report, /^  ttft: avg 250 ms over 1 response\(s\), max 250 ms$/m);
  assert.match(report, /^  turn duration: avg 900 ms over 1 response\(s\), max 900 ms$/m);
  assert.match(report, /^  token estimate: 100 \(bytes\/4, not billing\)$/m);
  // Slice 5: the token ledger rides the same telemetry block, telemetry-only (no cutoff).
  assert.match(report, /^  token ledger: 400 delivered bytes, 100 estimated tokens/m);
  assert.match(report, /ledger tool\/explore: 1 entry, 400 bytes, 100 tokens/);
  assert.match(report, /token ledger cache: read 30 over 1 report\(s\), write 10 over 1 report\(s\)/);
});

test("doctor reports the slice 6 memory boundary and slice 7 handoff only when wired", () => {
  const bare = formatDoctorReport({ version: "0.1.0", capabilities: ALL_PRESENT });
  assert.doesNotMatch(bare, /^memory:/m);
  assert.doesNotMatch(bare, /^handoff:/m);

  const off = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    memory: { enabled: false, clientInjected: false, writesEnabled: false },
  });
  assert.match(off, /^memory: off .*writes off/m);

  const unavailable = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    memory: { enabled: true, clientInjected: false, writesEnabled: false },
    handoff: { status: "rejected", spans: 0 },
  });
  assert.match(unavailable, /^memory: unavailable \(no host-supplied client/m);
  assert.match(unavailable, /^handoff: rejected/m);
});

test("doctor keeps estimated catalog cost distinct from provider-reported and bytes/4", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    storage: { status: "opened", schemaVersion: 2 },
    config: configState(),
    metrics: {
      events: [
        responseEvent({
          callId: "response-1",
          providerUsage: sanitizeProviderUsage({
            input: 10, output: 5, totalTokens: 15, cost: { total: 0.0003 },
          }),
        }),
      ],
    },
  });
  assert.match(report, /^  provider cost \(catalog-estimated\): \$0\.0003 over 1 response\(s\)$/m);
  assert.doesNotMatch(report, /provider cost \(provider-reported\)/);
  assert.match(report, /^  ttft: unreported for 1 response\(s\)$/m);
});

test("doctor counts a component-only cost with no usable total as unknown cost", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    storage: { status: "opened", schemaVersion: 2 },
    config: configState(),
    metrics: {
      events: [
        responseEvent({
          callId: "response-1",
          providerUsage: sanitizeProviderUsage({
            input: 9, cost: { input: 0.001, total: Number.NaN, totalFromProvider: true },
          }),
        }),
      ],
    },
  });
  assert.match(report, /^  provider cost: unknown for 1 response\(s\)$/m);
  assert.doesNotMatch(report, /provider cost \(catalog-estimated\)/);
  assert.doesNotMatch(report, /provider cost \(provider-reported\)/);
});

test("doctor shows no provider block when no response was recorded", () => {
  const report = formatDoctorReport({
    version: "0.1.0",
    capabilities: ALL_PRESENT,
    storage: { status: "opened", schemaVersion: 2 },
    config: configState(),
    metrics: { events: [telemetryEvent({ callId: "explore-1", outputBytes: 400 })] },
  });
  assert.doesNotMatch(report, /provider responses:/);
  assert.doesNotMatch(report, /ttft:/);
});
