import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CommandResult } from "../../../../contracts/ports.ts";
import {
  createCapturedDiagnosticsStore,
  produceFromCaptured,
  produceFromConfiguredCommand,
  renderStaticEvidenceLines,
  unavailableProducer,
} from "../../../../lib/intelligence/context/static-wiring.ts";

function fakeRunner(result: Partial<CommandResult>) {
  const calls: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
  return {
    calls,
    async run(command: string, request: { args: readonly string[]; cwd: string }): Promise<CommandResult> {
      calls.push({ command, args: request.args, cwd: request.cwd });
      return {
        exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1,
        timedOut: false, cancelled: false, truncated: false, ...result,
      };
    },
  };
}

describe("static producer from captured output (slice 3)", () => {
  it("normalizes tsc captures generically with provenance and static mode", () => {
    const out = produceFromCaptured({
      text: "src/a.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.\n",
      exitCode: 2,
    });
    assert.equal(out.recognized, true);
    assert.equal(out.mode, "static");
    assert.equal(out.format, "tsc");
    assert.equal(out.diagnostics.diagnostics.length, 1);
    assert.equal(out.diagnostics.diagnostics[0]?.code, "TS2322");
    assert.equal(out.diagnostics.diagnostics[0]?.file, "src/a.ts");
    assert.equal(out.diagnostics.counts.errors, 1);
    assert.match(out.provenance, /captured/);
  });

  it("normalizes SARIF + ESLint JSON captures (language-agnostic formats)", () => {
    const sarif = produceFromCaptured({
      text: JSON.stringify({
        version: "2.1.0",
        runs: [{
          tool: { driver: { name: "example-tool", version: "1.0", rules: [{ id: "R1" }] } },
          results: [{
            ruleId: "R1", level: "error",
            message: { text: "bad thing" },
            locations: [{ physicalLocation: { artifactLocation: { uri: "src/main.go" }, region: { startLine: 7, startColumn: 2 } } }],
          }],
        }],
      }),
      exitCode: 1,
    });
    assert.equal(sarif.format, "sarif");
    assert.equal(sarif.mode, "static");
    assert.equal(sarif.diagnostics.diagnostics[0]?.file, "src/main.go");

    const eslint = produceFromCaptured({
      text: JSON.stringify([{ filePath: "/repo/src/b.ts", messages: [{ line: 1, column: 2, severity: 2, message: "nope", ruleId: "x/y" }] }]),
      exitCode: 1,
      workspaceRoot: "/repo",
    });
    assert.equal(eslint.format, "eslint-json");
    assert.equal(eslint.diagnostics.diagnostics[0]?.file, "src/b.ts");
  });

  it("distinguishes executed test evidence from static diagnostics", () => {
    const out = produceFromCaptured({
      text: "FAIL src/widget.test.ts\n  widget renders\nTest Suites: 1 failed, 1 total\n",
      exitCode: 1,
    });
    assert.equal(out.mode, "executed-test");
    assert.equal(out.format, "test-failures");
    assert.equal(out.diagnostics.diagnostics[0]?.kind, "test");

    const lines = renderStaticEvidenceLines(out);
    assert.ok(lines.some((l) => /executed/i.test(l)));
    assert.ok(!lines.some((l) => /not executed/i.test(l)));
  });

  it("empty capture with exit 0 is complete-zero only for a known format; unknown formats stay honest", () => {
    const known = produceFromCaptured({ text: "", exitCode: 0, format: "tsc" });
    assert.equal(known.status, "complete");
    assert.equal(known.diagnostics.diagnostics.length, 0);

    const unknown = produceFromCaptured({ text: "some unstructured prose\n", exitCode: 0 });
    assert.equal(unknown.recognized, false);
    assert.equal(unknown.status, "unknown");
    assert.ok(unknown.limits.some((l) => l.includes("unrecognized") || l.includes("unknown")));

    const noExit = produceFromCaptured({ text: "", format: "tsc" });
    assert.equal(noExit.status, "unknown", "empty without exit 0 is never clean");
  });

  it("a truncated recognized capture is partial with a named limit, never a clean complete zero", () => {
    // Full whitespace capture + truncated flag, known format, exit 0: previously
    // this returned `complete` and rendered `0 error(s), 0 warning(s)` clean.
    const out = produceFromCaptured({ text: "  \n\t \n", exitCode: 0, format: "tsc", truncated: true });
    assert.equal(out.recognized, true);
    assert.equal(out.status, "partial");
    assert.equal(out.mode, "static", "static label preserved");
    assert.equal(out.diagnostics.status, "partial");
    assert.equal(out.diagnostics.truncated, true);
    assert.ok(out.limits.some((l) => l.includes("truncated")), out.limits.join("; "));
    const lines = renderStaticEvidenceLines(out);
    const joined = lines.join("\n");
    assert.match(joined, /truncated|incomplete/i, joined);
    assert.doesNotMatch(joined.split("\n")[0] ?? "", /\bcomplete\b(?!-)/i);
    // Truncated executed-test evidence keeps its executed label, still partial.
    const executed = produceFromCaptured({ text: "FAIL src/widget.test.ts\n  boom\n", exitCode: 1, truncated: true });
    assert.equal(executed.mode, "executed-test");
    assert.equal(executed.status, "partial");
    assert.match(renderStaticEvidenceLines(executed).join("\n"), /executed/i);
    assert.match(renderStaticEvidenceLines(executed).join("\n"), /truncated|incomplete/i);
    // Untruncated known-format empty stays a clean complete zero (preserved).
    const clean = produceFromCaptured({ text: "", exitCode: 0, format: "tsc" });
    assert.equal(clean.status, "complete");
    assert.equal(clean.diagnostics.truncated, false);
  });

  it("unavailable producer is honest, never clean", () => {
    const out = unavailableProducer("no configured command and no captured output");
    assert.equal(out.status, "unavailable");
    assert.equal(out.recognized, false);
    assert.deepEqual(out.diagnostics.diagnostics, []);
    assert.match(renderStaticEvidenceLines(out).join("\n"), /unavailable/);
  });
});

describe("static producer from configured commands (slice 3)", () => {
  it("runs the configured argv via the injected runner (no shell) and normalizes output", async () => {
    const runner = fakeRunner({ exitCode: 1, stdout: "src/a.ts(1,1): error TS1000: broken\n" });
    const out = await produceFromConfiguredCommand({
      argv: ["cargo", "clippy"],
      cwd: "/repo",
      runner,
      format: "tsc",
    });
    assert.equal(runner.calls.length, 1);
    assert.equal(runner.calls[0]?.command, "cargo");
    assert.deepEqual(runner.calls[0]?.args, ["clippy"]);
    assert.equal(out.diagnostics.diagnostics.length, 1);
    assert.match(out.provenance, /configured-command/);
  });

  it("stdout progress banner does not hide the real stderr diagnostic (combined sniff)", async () => {
    const runner = fakeRunner({
      exitCode: 1,
      stdout: "$ npm run lint\n> progress 42%\n",
      stderr: "src/a.ts(1,1): error TS1000: broken\n",
    });
    const out = await produceFromConfiguredCommand({ argv: ["npm", "run", "lint"], cwd: "/repo", runner, format: "tsc" });
    assert.equal(out.diagnostics.diagnostics.length, 1, JSON.stringify(out.diagnostics.parseIssues));
    assert.equal(out.diagnostics.diagnostics[0]?.code, "TS1000");
    assert.equal(out.recognized, true);
  });

  it("auto format sniffs the combined streams; wholly unrecognized output stays unknown, never clean", async () => {
    const runner = fakeRunner({
      exitCode: 1,
      stdout: "building...\n",
      stderr: "src/b.ts(2,3): error TS2000: nope\n",
    });
    const out = await produceFromConfiguredCommand({ argv: ["tool"], cwd: "/repo", runner, format: "auto" as never });
    assert.equal(out.diagnostics.diagnostics.length, 1);
    assert.equal(out.format, "tsc");

    const prose = fakeRunner({ exitCode: 0, stdout: "all good, trust me\n", stderr: "" });
    const unknown = await produceFromConfiguredCommand({ argv: ["tool"], cwd: "/repo", runner: prose, format: "auto" as never });
    assert.equal(unknown.status, "unknown");
    assert.equal(unknown.diagnostics.diagnostics.length, 0);
    assert.equal(unknown.recognized, false);
  });

  it("a truncated configured-command capture is partial, never clean complete zero", async () => {
    const runner = fakeRunner({ exitCode: 0, stdout: "   \n\t\n", stderr: "", truncated: true });
    const out = await produceFromConfiguredCommand({ argv: ["npm", "run", "lint"], cwd: "/repo", runner, format: "tsc" });
    assert.equal(out.status, "partial");
    assert.equal(out.diagnostics.truncated, true);
    assert.ok(out.limits.some((l) => l.includes("truncated")), out.limits.join("; "));
    assert.match(renderStaticEvidenceLines(out).join("\n"), /truncated|incomplete/i);
    const withDiag = fakeRunner({ exitCode: 1, stdout: "src/a.ts(1,1): error TS1000: broken\n", truncated: true });
    const diag = await produceFromConfiguredCommand({ argv: ["tool"], cwd: "/repo", runner: withDiag, format: "tsc" });
    assert.equal(diag.status, "partial");
    assert.equal(diag.mode, "static");
    assert.equal(diag.diagnostics.diagnostics.length, 1);
  });

  it("spawn failure / timeout / shell-shaped argv are unavailable, never clean", async () => {
    const spawnFail = fakeRunner({ exitCode: null, spawnErrorCode: "ENOENT" });
    const a = await produceFromConfiguredCommand({ argv: ["missing-tool"], cwd: "/repo", runner: spawnFail, format: "eslint-text" });
    assert.equal(a.status, "unavailable");

    const timedOut = fakeRunner({ exitCode: null, timedOut: true });
    const b = await produceFromConfiguredCommand({ argv: ["slow"], cwd: "/repo", runner: timedOut, format: "tsc", timeoutMs: 1000 });
    assert.equal(b.status, "unavailable");

    const shell = fakeRunner({});
    const c = await produceFromConfiguredCommand({ argv: ["cargo test; rm -rf x"], cwd: "/repo", runner: shell, format: "tsc" });
    assert.equal(c.status, "unavailable");
    assert.equal(shell.calls.length, 0, "shell-shaped argv never reaches the runner");
  });
});

describe("captured diagnostics store (slice 3)", () => {
  it("feeds verification-shaped diagnostics and failed test outcomes, deduped and bounded", () => {
    const store = createCapturedDiagnosticsStore({ maxRuns: 4 });
    store.record(produceFromCaptured({ text: "src/a.ts(3,5): error TS2322: nope\n", exitCode: 2 }));
    store.record(produceFromCaptured({ text: "src/a.ts(3,5): error TS2322: nope\n", exitCode: 2 }));
    store.record(produceFromCaptured({ text: "FAIL tests/test_app.py\n  boom\n", exitCode: 1 }));
    const diagnostics = store.diagnostics();
    assert.ok(diagnostics.some((d) => d.code === "TS2322"));
    assert.equal(new Set(diagnostics.map((d) => d.key)).size, diagnostics.length, "deduped");
    const outcomes = store.testOutcomes();
    assert.ok(outcomes.some((o) => o.status === "failed" && o.file === "tests/test_app.py"));
    store.clear();
    assert.deepEqual(store.diagnostics(), []);
  });
});
