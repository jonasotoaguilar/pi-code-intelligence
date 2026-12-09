import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { DEFAULT_CONFIG, NATIVE_TOOL_NAMES, type Config } from "../../../../contracts/config.ts";
import {
  readCompatibilityReport,
  readSessionProvenance,
  resolveSessionIdentity,
  type OverlayProbe,
} from "../../../../lib/pi/compat/session.ts";
import { resolveModelProfile, type ModelSignal } from "../../../../lib/policy/models.ts";
import { resolveRole, type RoleSignal } from "../../../../lib/policy/roles.ts";

/**
 * Session provenance and role mapping. Provenance comes only from the signals Gentle Shell's
 * launcher sets (ADR-0009) and from the overlay sources it reads; the role and model profile come
 * from the one policy resolver, not from a second copy of its rules.
 */

const HOME = "/tmp/gentle-shell-home";
const CWD = "/tmp/project";
const DROP_IN_DIR = join(HOME, "agent-overlays.d");
const HOME_TOOLS = join(HOME, "tools.json");
const PROJECT_TOOLS = join(CWD, ".pi", "gentle-ai", "tools.json");

function probe(files: Record<string, readonly string[]>): OverlayProbe {
  return {
    exists: (path) => files[path] !== undefined,
    list: (path) => files[path] ?? [],
  };
}

const NO_OVERLAY = probe({});

test("a vanilla Pi host with no Gentle Shell or child marker reports the plain session", () => {
  const provenance = readSessionProvenance({ env: {}, cwd: CWD, probe: NO_OVERLAY });

  assert.equal(provenance.host, "pi");
  assert.equal(provenance.child, false);
  assert.equal(provenance.overlay, "absent");
  assert.deepEqual(provenance.overlaySources, []);
  assert.deepEqual(provenance.markers, []);
});

test("Gentle Shell markers, a child marker and the overlay sources are recorded as names", () => {
  const provenance = readSessionProvenance({
    env: {
      PI_PROGRAM_STATUS_APP: "gentle-shell",
      GENTLE_PI_AGENT_HOME: HOME,
      GENTLE_PI_AGENTS_CHILD: "1",
      GENTLE_SHELL_CHILD_PACKAGE_INJECTION: JSON.stringify({ version: 1, noExtensions: true, extensionPaths: ["/pkg"] }),
    },
    cwd: CWD,
    home: HOME,
    probe: probe({ [DROP_IN_DIR]: ["10-worker.json", "notes.txt"], [PROJECT_TOOLS]: [] }),
  });

  assert.equal(provenance.host, "gentle-shell");
  assert.equal(provenance.child, true);
  assert.equal(provenance.overlay, "present");
  // Gentle Shell's documented precedence: drop-ins, then the home file, then the project file.
  assert.deepEqual(provenance.overlaySources, ["agent-overlays.d", "project tools.json"]);
  assert.deepEqual(provenance.markers, [
    "PI_PROGRAM_STATUS_APP",
    "GENTLE_PI_AGENT_HOME",
    "GENTLE_PI_AGENTS_CHILD",
    "GENTLE_SHELL_CHILD_PACKAGE_INJECTION",
  ]);
  assert.doesNotMatch(JSON.stringify(provenance), /extensionPaths/, "marker values are never recorded");
});

test("the home overlay file alone is reported as an overlay source", () => {
  const provenance = readSessionProvenance({
    env: { GENTLE_PI_AGENT_HOME: HOME },
    cwd: CWD,
    home: HOME,
    probe: probe({ [HOME_TOOLS]: [] }),
  });

  assert.equal(provenance.host, "gentle-shell");
  assert.equal(provenance.child, false);
  assert.equal(provenance.overlay, "present");
  assert.deepEqual(provenance.overlaySources, ["tools.json"]);
});

test("a Gentle Shell host with no overlay file reports an absent overlay", () => {
  const provenance = readSessionProvenance({
    env: { PI_PROGRAM_STATUS_APP: "gentle-shell", GENTLE_PI_AGENT_HOME: HOME },
    cwd: CWD,
    home: HOME,
    probe: NO_OVERLAY,
  });

  assert.equal(provenance.overlay, "absent");
  assert.deepEqual(provenance.overlaySources, []);
});

test("a Gentle Shell host whose agent home is unresolved reports an unknown overlay with its reason", () => {
  const provenance = readSessionProvenance({
    env: { PI_PROGRAM_STATUS_APP: "gentle-shell" },
    cwd: CWD,
    probe: NO_OVERLAY,
  });

  assert.equal(provenance.host, "gentle-shell");
  assert.equal(provenance.overlay, "unknown");
  assert.match(provenance.overlayDetail ?? "", /agent home was not resolved/);
});

test("an overlay probe that cannot read its sources is unknown, not absent", () => {
  const provenance = readSessionProvenance({
    env: { GENTLE_PI_AGENT_HOME: HOME },
    cwd: CWD,
    home: HOME,
    probe: {
      exists: () => {
        throw new Error("permission denied");
      },
      list: () => [],
    },
  });

  assert.equal(provenance.overlay, "unknown");
  assert.match(provenance.overlayDetail ?? "", /permission denied/);
});

interface IdentityCase {
  name: string;
  roles?: Config["roles"];
  modelProfiles?: Config["modelProfiles"];
  signal?: { role?: RoleSignal; model?: ModelSignal };
}

const IDENTITY_CASES: readonly IdentityCase[] = [
  { name: "no signal at all" },
  { name: "explicit role", signal: { role: { explicitRole: "reviewer" } } },
  {
    name: "agent name routed to a role",
    roles: { default: "default", routing: { worker: "coder" } },
    signal: { role: { agentName: "worker" } },
  },
  { name: "invalid explicit role", signal: { role: { explicitRole: "Not A Role" } } },
  {
    name: "unrouted agent name",
    roles: { default: "default", routing: { worker: "coder" } },
    signal: { role: { agentName: "explorer" } },
  },
  {
    name: "provider-qualified model routing",
    modelProfiles: { default: "universal", routing: { "example/fast": "concise" } },
    signal: { model: { provider: "example", modelId: "fast" } },
  },
  {
    name: "unrouted model",
    modelProfiles: { default: "universal", routing: { "example/fast": "concise" } },
    signal: { model: { modelId: "slow" } },
  },
];

test("the session identity is exactly what the policy resolvers compute", () => {
  for (const identityCase of IDENTITY_CASES) {
    const config = {
      roles: identityCase.roles ?? DEFAULT_CONFIG.roles,
      modelProfiles: identityCase.modelProfiles ?? DEFAULT_CONFIG.modelProfiles,
    };
    const identity = resolveSessionIdentity(config, identityCase.signal ?? {});

    assert.deepEqual(identity.role, resolveRole(identityCase.signal?.role ?? {}, config.roles), identityCase.name);
    assert.deepEqual(
      identity.modelProfile,
      resolveModelProfile(identityCase.signal?.model ?? {}, config.modelProfiles),
      identityCase.name,
    );
  }
});

test("with no role or model signal the identity falls back to the configured defaults", () => {
  const identity = resolveSessionIdentity(DEFAULT_CONFIG);
  assert.equal(identity.role.source, "default");
  assert.equal(identity.role.role, DEFAULT_CONFIG.roles.default);
  assert.equal(identity.modelProfile.source, "default");
  assert.equal(identity.modelProfile.profile, DEFAULT_CONFIG.modelProfiles.default);
});

test("the compatibility report reads the mode, the provenance and the identity from one call", () => {
  const host = {
    getAllTools: () => NATIVE_TOOL_NAMES.map((name) => ({ name, sourceInfo: { path: `builtin:${name}` } })),
  };

  const report = readCompatibilityReport({
    host,
    config: DEFAULT_CONFIG,
    cwd: CWD,
    home: HOME,
    env: { GENTLE_PI_AGENT_HOME: HOME, GENTLE_PI_AGENTS_CHILD: "1" },
    probe: NO_OVERLAY,
  });

  assert.equal(report.mode.mode, "augmented");
  assert.deepEqual(report.mode.preserved, [...NATIVE_TOOL_NAMES]);
  assert.equal(report.provenance.host, "gentle-shell");
  assert.equal(report.provenance.child, true);
  assert.equal(report.provenance.overlay, "absent");
  assert.equal(report.identity.role.source, "default");
  assert.equal(report.identity.modelProfile.source, "default");
});

test("a host that cannot report its inventory still yields provenance and role mapping", () => {
  const report = readCompatibilityReport({ host: {}, config: DEFAULT_CONFIG, cwd: CWD, env: {}, probe: NO_OVERLAY });

  assert.equal(report.mode.mode, "unknown");
  assert.equal(report.provenance.host, "pi");
  assert.equal(report.identity.role.role, DEFAULT_CONFIG.roles.default);
});
