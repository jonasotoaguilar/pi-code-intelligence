import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { Config } from "../../../../contracts/config.ts";
import {
  evaluateReplacementGate,
  GENTLE_SHELL_APP,
  IMPLEMENTED_REPLACEMENTS,
  planReplacementRegistration,
  QUIET_TOOLS_ENV,
  replacementGateDiagnostic,
  replacementGateReport,
  SHELL_MARKER_ENVS,
} from "../../../../lib/pi/compat/replacement-gate.ts";

/**
 * The pre-registration environment gate (ADR-0012, decision 2).
 *
 * The gate is the only guard available before registration: the host refuses `getAllTools()` while
 * extensions load, so ownership cannot be checked and the environment is the whole evidence. Every
 * case below is a decision the gate must make without touching the host, and every refusal is a
 * closed door: no name is registered and the reason is reported.
 */

const SAFE: Record<string, string | undefined> = {};
const NO_MARKER = "no Gentle Shell marker is set, so no same-name registrar is expected";
const REPLACEMENT: Config["integration"] = { mode: "replacement", replaceTools: ["read"] };

/** An environment with one unreadable entry, the "unreadable signal" the gate must refuse. */
function throwingEnv(name: string): Readonly<Record<string, string | undefined>> {
  return new Proxy({} as Record<string, string | undefined>, {
    get(_target, key) {
      if (key === name) {
        throw new Error(`cannot read ${name}`);
      }
      return undefined;
    },
  });
}

describe("the environment gate refuses to register beside a same-name registrar", () => {
  test("no Gentle Shell marker and quiet tools unset allows registration", () => {
    const decision = evaluateReplacementGate(SAFE);
    assert.equal(decision.status, "allowed");
    assert.deepEqual(decision.markers, []);
    assert.equal(decision.reason, NO_MARKER);
  });

  test("a marker nobody set to the launcher value is not a marker", () => {
    const decision = evaluateReplacementGate({ PI_PROGRAM_STATUS_APP: "plain-pi" });
    assert.equal(decision.status, "allowed");
    assert.deepEqual(decision.markers, []);
    assert.equal(decision.reason, NO_MARKER);
  });

  test("an empty marker value is absent, exactly as the provenance reader treats it", () => {
    const decision = evaluateReplacementGate({ GENTLE_PI_AGENT_HOME: "" });
    assert.equal(decision.status, "allowed");
    assert.equal(decision.reason, NO_MARKER);
  });

  test("the launcher marker with quiet tools unset declines and names the marker", () => {
    const decision = evaluateReplacementGate({ PI_PROGRAM_STATUS_APP: GENTLE_SHELL_APP });
    assert.equal(decision.status, "declined");
    assert.equal(decision.status === "declined" ? decision.code : undefined, "quiet-tools-beside-shell");
    assert.deepEqual(decision.markers, ["PI_PROGRAM_STATUS_APP"]);
    assert.equal(
      decision.reason,
      `Gentle Shell markers are set (PI_PROGRAM_STATUS_APP) and ${QUIET_TOOLS_ENV} is not 0, ` +
        "so Gentle Shell quiet tools are expected to register the same names",
    );
  });

  test("every quiet-tools-not-disabled value declines, including a non-zero string", () => {
    for (const value of ["1", "true", "", "00"]) {
      const decision = evaluateReplacementGate({ GENTLE_PI_AGENT_HOME: "/home/agent", [QUIET_TOOLS_ENV]: value });
      assert.equal(decision.status, "declined", `quiet tools "${value}" is not disabled`);
      assert.deepEqual(decision.markers, ["GENTLE_PI_AGENT_HOME"]);
    }
  });

  test("each of the three launcher markers alone is enough to decline", () => {
    const envs: Array<Record<string, string | undefined>> = [
      { PI_PROGRAM_STATUS_APP: GENTLE_SHELL_APP },
      { GENTLE_PI_AGENT_HOME: "/home/agent" },
      { GENTLE_SHELL_CHILD_PACKAGE_INJECTION: "[]" },
    ];
    for (const env of envs) {
      const decision = evaluateReplacementGate(env);
      assert.equal(decision.status, "declined");
      assert.deepEqual(decision.markers, [Object.keys(env)[0]]);
    }
    assert.deepEqual(
      [...SHELL_MARKER_ENVS].sort(),
      ["GENTLE_PI_AGENT_HOME", "GENTLE_SHELL_CHILD_PACKAGE_INJECTION", "PI_PROGRAM_STATUS_APP"],
    );
  });

  test("markers with quiet tools explicitly disabled allows registration", () => {
    const decision = evaluateReplacementGate({
      PI_PROGRAM_STATUS_APP: GENTLE_SHELL_APP,
      GENTLE_PI_AGENT_HOME: "/home/agent",
      [QUIET_TOOLS_ENV]: "0",
    });
    assert.equal(decision.status, "allowed");
    assert.deepEqual(decision.markers, ["PI_PROGRAM_STATUS_APP", "GENTLE_PI_AGENT_HOME"]);
    assert.equal(
      decision.reason,
      `Gentle Shell markers are set (PI_PROGRAM_STATUS_APP, GENTLE_PI_AGENT_HOME) and ` +
        `${QUIET_TOOLS_ENV}=0 disables quiet tools, so no same-name registrar is expected`,
    );
  });

  test("quiet tools disabled with no marker still reports the plain reason", () => {
    const decision = evaluateReplacementGate({ [QUIET_TOOLS_ENV]: "0" });
    assert.equal(decision.status, "allowed");
    assert.deepEqual(decision.markers, []);
    assert.equal(decision.reason, NO_MARKER);
  });

  test("an environment that cannot be read declines instead of assuming it is safe", () => {
    for (const name of [...SHELL_MARKER_ENVS, QUIET_TOOLS_ENV]) {
      const decision = evaluateReplacementGate(throwingEnv(name));
      assert.equal(decision.status, "declined");
      assert.equal(decision.status === "declined" ? decision.code : undefined, "unreadable-environment");
      assert.deepEqual(decision.markers, []);
      assert.equal(
        decision.reason,
        `the environment cannot be read (${name} threw when read: cannot read ${name}), ` +
          "so quiet-tools ownership cannot be proven absent",
      );
    }
  });

  test("a value that is not a string is an unreadable signal, not a disabled switch", () => {
    const decision = evaluateReplacementGate({
      [QUIET_TOOLS_ENV]: 0,
    } as unknown as Record<string, string | undefined>);
    assert.equal(decision.status, "declined");
    assert.equal(decision.status === "declined" ? decision.code : undefined, "unreadable-environment");
    assert.match(decision.reason, /GENTLE_PI_QUIET_TOOLS is not a string/);
  });
});

describe("the registration plan is the gate applied to the configured names", () => {
  test("a mode that is not replacement asks no question and registers nothing", () => {
    for (const mode of ["augmented", "additive"] as const) {
      const plan = planReplacementRegistration({ mode, replaceTools: [] }, SAFE);
      assert.equal(plan.mode, mode);
      assert.deepEqual(plan.requested, []);
      assert.deepEqual(plan.registered, []);
      assert.deepEqual(plan.skipped, []);
      assert.equal(plan.gate, undefined);
    }
  });

  test("read is registered under a settled gate", () => {
    const plan = planReplacementRegistration(REPLACEMENT, SAFE);
    assert.deepEqual(plan.requested, ["read"]);
    assert.deepEqual(plan.registered, ["read"]);
    assert.deepEqual(plan.skipped, []);
    assert.equal(plan.gate?.status, "allowed");
  });

  test("the admitted names are the ones whose replacement preserves the host's result object", () => {
    assert.deepEqual(IMPLEMENTED_REPLACEMENTS, ["read", "grep", "edit", "bash"]);
  });

  test("grep is registered under a settled gate: its replacement preserves the host's result object", () => {
    const plan = planReplacementRegistration({ mode: "replacement", replaceTools: ["read", "grep"] }, SAFE);
    assert.deepEqual(plan.registered, ["read", "grep"]);
    assert.deepEqual(plan.skipped, []);
  });

  test("bash is registered under a settled gate: its replacement delegates the whole result object", () => {
    const plan = planReplacementRegistration({ mode: "replacement", replaceTools: ["bash"] }, SAFE);
    assert.deepEqual(plan.requested, ["bash"]);
    assert.deepEqual(plan.registered, ["bash"]);
    assert.deepEqual(plan.skipped, []);
    assert.equal(plan.gate?.status, "allowed");
    // Augmented mode is the default and asks no question: the host keeps its own `bash` there.
    assert.deepEqual(planReplacementRegistration({ mode: "augmented", replaceTools: ["bash"] }, SAFE).registered, []);
  });

  test("a native name this package does not replace keeps the host's own tool", () => {
    const plan = planReplacementRegistration(
      { mode: "replacement", replaceTools: ["read", "bash", "edit", "write", "find", "ls"] },
      SAFE,
    );
    assert.deepEqual(plan.registered, ["read", "bash", "edit"]);
    assert.deepEqual(
      plan.skipped.map((entry) => entry.name),
      ["write", "find", "ls"],
    );
    for (const entry of plan.skipped) {
      assert.equal(
        entry.reason,
        `${entry.name} is not replaced by this package; only read, grep, edit and bash are implemented, so it stays the host's own tool`,
      );
    }
  });

  test("a declined gate registers no requested name and keeps the gate reason", () => {
    const plan = planReplacementRegistration(
      { mode: "replacement", replaceTools: ["read", "grep"] },
      { PI_PROGRAM_STATUS_APP: GENTLE_SHELL_APP },
    );
    assert.deepEqual(plan.registered, []);
    assert.equal(plan.gate?.status, "declined");
    assert.equal(plan.skipped.length, 2);
    assert.equal(plan.skipped[0]?.reason, plan.gate?.reason);
  });

  test("the reported form carries the decision, what registered and what was skipped", () => {
    const report = replacementGateReport(
      planReplacementRegistration({ mode: "replacement", replaceTools: ["read", "grep"] }, SAFE),
    );
    assert.ok(report);
    assert.equal(report.status, "allowed");
    assert.deepEqual(report.registered, ["read", "grep"]);
    assert.deepEqual(report.skipped, []);
    assert.equal(replacementGateReport(planReplacementRegistration({ mode: "augmented", replaceTools: [] }, SAFE)), undefined);
  });

  test("the declining diagnostic names the reason and both ways to proceed", () => {
    const decision = evaluateReplacementGate({ PI_PROGRAM_STATUS_APP: GENTLE_SHELL_APP });
    assert.equal(
      replacementGateDiagnostic(decision, ["read"]),
      "code-intelligence: same-name replacement was requested for read; the pre-registration gate " +
        "declined: " +
        decision.reason +
        ". No same-name tool was registered. Set GENTLE_PI_QUIET_TOOLS=0 to disable Gentle Shell " +
        'quiet tools, or keep integration.mode "augmented".',
    );
  });
});
