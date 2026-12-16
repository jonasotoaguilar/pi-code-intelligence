#!/usr/bin/env node
// Deterministic Vitest/Jest CLI shim for the autotest oracle matrix.
// Emulates each runner's argv and JSON report shape while executing the
// fixture test files with Node's real built-in test runner.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const runner = process.argv[2];
if (runner !== "vitest" && runner !== "jest") {
  process.stderr.write(`unsupported shim runner: ${String(runner)}\n`);
  process.exit(2);
}
const args = process.argv.slice(3);
const cwd = process.cwd();

let testNamePattern;
const files = [];
for (let index = 0; index < args.length; index += 1) {
  const token = args[index];
  if (token === "-t" || token === "--testNamePattern" || token === "--test-name-pattern") {
    testNamePattern = args[index + 1];
    index += 1;
    continue;
  }
  if (token.startsWith("-t") && token.length > 2 && !token.startsWith("--")) {
    testNamePattern = token.slice(2);
    continue;
  }
  if (token === "--reporter" || token === "--outputFile") {
    index += 1;
    continue;
  }
  if (token.startsWith("-")) continue;
  files.push(token);
}

function walk(dir, out) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).sort()) {
    if (["node_modules", "target", ".git", "dist", "build", ".pi-autotest"].includes(name)) continue;
    const absolute = join(dir, name);
    const info = statSync(absolute);
    if (info.isDirectory()) walk(absolute, out);
    else if (/\.(?:spec|test|check)\.[cm]?[jt]sx?$/.test(name)) out.push(relative(cwd, absolute).split("\\").join("/"));
  }
}

if (files.length === 0) {
  walk(join(cwd, "tests"), files);
}

function parseTap(stdout) {
  const lines = stdout.replaceAll("\r\n", "\n").split("\n");
  const assertions = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const match = /^(not ok|ok)\s+\d+\s+-\s+(.*)$/.exec(line);
    if (match === null) continue;
    let name = match[2];
    let directive;
    const directiveMatch = /\s+#\s*(SKIP|TODO)\b.*$/i.exec(name);
    if (directiveMatch !== null) {
      directive = directiveMatch[1].toUpperCase();
      name = name.slice(0, directiveMatch.index);
    }
    name = name.trim();
    let durationMs = 0;
    for (let look = index + 1; look < lines.length; look += 1) {
      const candidate = lines[look];
      if (/^(?:not ok|ok)\s+\d+\s+-/.test(candidate)) break;
      const durationMatch = /^\s*duration_ms:\s*([0-9.]+)/.exec(candidate);
      if (durationMatch !== null) durationMs = Number(durationMatch[1]);
    }
    let status = match[1] === "ok" ? "passed" : "failed";
    if (directive === "SKIP" || directive === "TODO") status = "pending";
    assertions.push({ name, status, durationMs: Number.isFinite(durationMs) ? durationMs : 0 });
  }
  return assertions;
}

function matchesPattern(name) {
  if (testNamePattern === undefined || testNamePattern.length === 0) return true;
  try {
    return new RegExp(testNamePattern).test(name);
  } catch {
    return name.includes(testNamePattern);
  }
}

const childEnv = { ...process.env };
delete childEnv.NODE_TEST_CONTEXT;
let failed = false;
const testResults = [];

for (const file of files.sort((left, right) => left.localeCompare(right))) {
  const absolute = resolve(cwd, file);
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", file], {
    cwd,
    env: childEnv,
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  let assertions = parseTap(run.stdout ?? "");
  if (assertions.length === 0 && (run.status !== 0 || run.error !== undefined)) {
    assertions = [
      {
        name: `${file} (failed to execute)`,
        status: "failed",
        durationMs: 0,
        failureMessage: `${run.stdout ?? ""}\n${run.stderr ?? ""}`.trim(),
      },
    ];
  }
  assertions = assertions.filter((entry) => matchesPattern(entry.name));
  const fileFailed = run.status !== 0 || assertions.some((entry) => entry.status === "failed");
  if (fileFailed) failed = true;
  testResults.push({
    name: absolute,
    status: fileFailed ? "failed" : "passed",
    message: fileFailed ? `${run.stderr ?? ""}` : "",
    assertionResults: assertions.map((entry) => ({
      ancestorTitles: [],
      fullName: entry.name,
      title: entry.name,
      status: entry.status,
      duration: entry.durationMs,
      failureMessages: entry.status === "failed" ? [entry.failureMessage ?? "test failed"] : [],
    })),
  });
}

const allAssertions = testResults.flatMap((entry) => entry.assertionResults);
const failedTests = allAssertions.filter((entry) => entry.status === "failed").length;
const pendingTests = allAssertions.filter((entry) => entry.status === "pending").length;
const passedTests = allAssertions.filter((entry) => entry.status === "passed").length;
const report = {
  numTotalTestSuites: testResults.length,
  numPassedTestSuites: testResults.filter((entry) => entry.status === "passed").length,
  numFailedTestSuites: testResults.filter((entry) => entry.status === "failed").length,
  numTotalTests: allAssertions.length,
  numPassedTests: passedTests,
  numFailedTests: failedTests,
  numPendingTests: pendingTests,
  success: !failed && failedTests === 0,
  testResults,
};
process.stdout.write(`${JSON.stringify(report)}\n`);
process.exit(failed || failedTests > 0 ? 1 : 0);
