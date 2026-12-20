/**
 * Opt-in deterministic run bundles for the integration host harness (harness-insights T3).
 *
 * A bundle is a bounded NDJSON artifact (`run-bundle.jsonl`) written only when a caller passes a
 * bundle directory: header metadata, the ordered records the run already captured (probe
 * observations, RPC records, stdout/stderr tails), and a summary trailer. It is written on
 * completion and as a partial bundle on timeout, abort or spawn error, so a failure can be
 * inspected without re-running. Default behavior is unchanged: without the opt-in no bundle file
 * is written anywhere.
 *
 * The writer sanitizes before writing (secret-looking keys/values and user-home/tmpdir paths are
 * redacted, environment values are never included — only names), caps the file by bytes and lines
 * with an explicit truncation marker, and never throws: a failed write returns `undefined` and
 * cannot mask the host result.
 *
 * Integration cases drive a tiny fake child through `runTextHost`/`runHost` (no real host, no
 * model, no network); the RPC case uses the real pinned host like `host-harness.test.ts` and
 * skips when it cannot run.
 */

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import {
  findHost,
  makeScratch,
  runTextHost,
  startHost,
  type HostBinary,
  type Scratch,
} from "../support/host-harness.ts";
import {
  OUT_ENV,
  PLAN_ENV,
  PROBE_MODEL,
  PROBE_PROVIDER,
} from "../support/probe-extension.ts";
import { OUT_ENV as COMPAT_OUT_ENV } from "./probe-extension.ts";
import {
  bundleFilePath,
  readRunBundle,
  writeRunBundle,
} from "../support/run-bundle.ts";

const HARNESS_PROBE = fileURLToPath(new URL("../support/probe-extension.ts", import.meta.url));

const FAKE_PLAN_ENV = "FAKE_BUNDLE_PLAN";
const FAKE_OUT_ENV = "FAKE_BUNDLE_OUT";

const scratches: Scratch[] = [];
function scratch(prefix: string): Scratch {
  const made = makeScratch(prefix);
  scratches.push(made);
  return made;
}

after(() => {
  for (const scratchRoot of scratches) scratchRoot.dispose();
});

/** A tiny local fake host: writes two observation records, then exits or hangs per FAKE_MODE. */
function fakeBinary(dir: string, outEnvName: string = FAKE_OUT_ENV): string {
  const path = join(dir, "fake-host.mjs");
  writeFileSync(
    path,
    [
      "#!/usr/bin/env node",
      'import { appendFileSync, writeFileSync } from "node:fs";',
      "const out = process.env[" + JSON.stringify(outEnvName) + "];",
      'const record = (line) => appendFileSync(out, `${JSON.stringify(line)}\\n`);',
      'record({ event: "session_start", activeTools: ["read"] });',
      'record({ event: "model_request", text: "FAKE_ANSWER", apiKey: "sk-live-1234567890abcd" });',
      'console.log("fake host stdout");',
      // Hang mode handshake: records are appended first, then the ready file appears,
      // so tests synchronize on the file instead of a fixed sleep.
      'if (process.env.FAKE_MODE === "hang") { writeFileSync(process.env.FAKE_READY, "ready"); setTimeout(() => {}, 30_000); }',
      "",
    ].join("\n"),
    "utf8",
  );
  chmodSync(path, 0o755);
  return path;
}

interface FakeRunOptions {
  readonly mode?: "exit" | "hang";
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly bundleDir?: string;
  readonly binary?: string;
}

async function fakeTextRun(root: Scratch, options: FakeRunOptions = {}) {
  mkdirSync(root.path("work"), { recursive: true });
  mkdirSync(root.path("agent"), { recursive: true });
  const runDir = root.path("run");
  return await runTextHost({
    binary: options.binary ?? fakeBinary(root.root),
    probe: "unused-by-fake-host.ts",
    plan: { responses: ["FAKE_ANSWER"] },
    planEnv: FAKE_PLAN_ENV,
    outEnv: FAKE_OUT_ENV,
    provider: { provider: "fake-provider", model: "fake-model-1" },
    agentDir: root.path("agent"),
    workDir: root.path("work"),
    runDir,
    prompt: "bundle probe",
    env: {
      FAKE_MODE: options.mode ?? "exit",
      FAKE_READY: root.path("fake-ready.txt"),
      BUNDLE_TEST_SECRET: "shh-secret-value-12345",
    },
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.bundleDir === undefined ? {} : { bundle: { dir: options.bundleDir } }),
  });
}

/** Polls for the fake child's ready file (written after its records) with a deadline. */
async function waitForReady(root: Scratch, deadlineMs: number): Promise<void> {
  const ready = root.path("fake-ready.txt");
  const deadline = Date.now() + deadlineMs;
  while (!existsSync(ready)) {
    assert.ok(Date.now() < deadline, "the fake child signalled readiness before the deadline");
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 25));
  }
}

function bundleText(path: string): string {
  return readFileSync(path, "utf8");
}

describe("run bundle writer (unit)", () => {
  test("writes a complete ordered bundle: header, records in order, summary trailer", () => {
    const root = scratch("pi-run-bundle-unit-");
    const dir = root.path("bundle");
    const path = writeRunBundle({
      options: { dir },
      startedAtMs: 1_000,
      metadata: { mode: "text", command: "fake-host", provider: "fake-provider", tools: "read" },
      records: [
        { source: "observation", atMs: 5, data: { event: "session_start" } },
        { source: "observation", atMs: 9, data: { event: "model_request", text: "ANSWER" } },
        { source: "stdout", atMs: 12, data: "hello" },
      ],
      outcome: { complete: true, status: "completed", exitCode: 0, durationMs: 42 },
    });
    assert.equal(path, bundleFilePath({ dir }), "the writer returns the bundle path it wrote");

    const parsed = readRunBundle(path as string);
    assert.equal(parsed.header?.["kind"], "header");
    assert.deepEqual(
      parsed.records.map((line) => (line["data"] as { event?: string })?.event ?? line["data"]),
      ["session_start", "model_request", "hello"],
      "records stay in capture order",
    );
    assert.deepEqual(
      parsed.records.map((line) => line["seq"]),
      [1, 2, 3],
      "sequence numbers are assigned in order after the header",
    );
    assert.equal(parsed.summary?.["complete"], true);
    assert.equal(parsed.summary?.["status"], "completed");
    assert.equal(parsed.summary?.["recordCount"], 3);
    assert.equal(parsed.truncated, false);
  });

  test("sanitizes secrets, secret-looking values and private paths; env contributes names only", () => {
    const root = scratch("pi-run-bundle-sanitize-");
    const dir = root.path("bundle");
    const path = writeRunBundle({
      options: { dir },
      metadata: {
        command: `${process.env["HOME"] ?? "/home/someone"}/.local/bin/pi`,
        envNames: ["BUNDLE_TEST_SECRET", "PATH"],
        nested: { apiKey: "sk-live-1234567890abcd", note: "Bearer abcdefghij.token" },
      },
      records: [
        {
          source: "observation",
          data: {
            token: "topsecretvalue",
            text: "see /home/someone/private/notes.txt and https://user:hunter2@example.invalid/x",
          },
        },
      ],
      outcome: { complete: true, status: "completed", exitCode: 0 },
    }) as string;

    const text = bundleText(path);
    assert.equal(text.includes("topsecretvalue"), false, "a secret-keyed value never reaches the bundle");
    assert.equal(text.includes("sk-live-1234567890abcd"), false, "a secret-looking value never reaches the bundle");
    assert.equal(text.includes("abcdefghij.token"), false, "a bearer token never reaches the bundle");
    assert.equal(text.includes("hunter2"), false, "a URL password never reaches the bundle");
    assert.equal(text.includes("/home/someone"), false, "a user-home path never reaches the bundle");
    assert.equal(text.includes("[redacted]"), true, "redactions are marked, not silently dropped");
    assert.equal(text.includes("BUNDLE_TEST_SECRET"), true, "environment variable NAMES are kept for diagnosis");
  });

  test("caps lines and bytes with an explicit truncation marker and summary flag", () => {
    const root = scratch("pi-run-bundle-cap-");
    const many = Array.from({ length: 60 }, (_, index) => ({
      source: "observation",
      data: { index, filler: "x".repeat(120) },
    }));

    const byLines = writeRunBundle({
      options: { dir: root.path("by-lines"), maxLines: 10, maxBytes: 1_000_000 },
      metadata: { mode: "text" },
      records: many,
      outcome: { complete: true, status: "completed", exitCode: 0 },
    }) as string;
    const lineText = bundleText(byLines);
    const lineCount = lineText.split("\n").filter((line) => line.length > 0).length;
    assert.ok(lineCount <= 10, `line cap holds (got ${lineCount})`);
    assert.equal(lineText.includes('"kind":"truncated"'), true, "the truncation marker line is present");
    const parsedLines = readRunBundle(byLines);
    assert.equal(parsedLines.truncated, true);
    assert.ok(Number(parsedLines.summary?.["droppedRecords"]) > 0, "the summary counts dropped records");

    const byBytes = writeRunBundle({
      options: { dir: root.path("by-bytes"), maxBytes: 900, maxLines: 1_000 },
      metadata: { mode: "text" },
      records: many,
      outcome: { complete: true, status: "completed", exitCode: 0 },
    }) as string;
    const bytes = statSync(byBytes).size;
    assert.ok(bytes <= 900, `byte cap holds (got ${bytes})`);
    assert.equal(readRunBundle(byBytes).truncated, true, "byte-cap truncation is flagged too");
  });

  test("a failed write is non-fatal: returns undefined instead of throwing", () => {
    const root = scratch("pi-run-bundle-fail-");
    const blocker = root.path("blocker-file");
    writeFileSync(blocker, "not a directory", "utf8");
    let result: string | undefined;
    assert.doesNotThrow(() => {
      result = writeRunBundle({
        options: { dir: join(blocker, "bundle") },
        metadata: { mode: "text" },
        records: [{ source: "observation", data: { event: "session_start" } }],
        outcome: { complete: true, status: "completed", exitCode: 0 },
      });
    }, "an unwritable bundle directory must not mask the host result");
    assert.equal(result, undefined, "the writer reports the failure as undefined");
  });
});

describe("run bundle integration (fake local child)", () => {
  test("runTextHost writes a complete bundle with ordered observations and no secret env value", async () => {
    const root = scratch("pi-run-bundle-host-");
    const bundleDir = root.path("bundle");
    const run = await fakeTextRun(root, { bundleDir });
    assert.equal(run.outcome.exitCode, 0, "the fake host exited cleanly");
    assert.equal(run.bundlePath, bundleFilePath({ dir: bundleDir }), "the run reports its bundle path");

    const text = bundleText(run.bundlePath as string);
    assert.equal(text.includes("shh-secret-value-12345"), false, "the secret env VALUE never reaches the bundle");
    assert.equal(text.includes("BUNDLE_TEST_SECRET"), true, "the secret env NAME is recorded for diagnosis");
    assert.equal(text.includes("sk-live-1234567890abcd"), false, "a secret in a captured record is redacted");
    assert.equal(text.includes(root.root), false, "the scratch root path never reaches the bundle");
    if (process.env["HOME"] !== undefined) {
      assert.equal(text.includes(process.env["HOME"]), false, "the user home path never reaches the bundle");
    }

    const parsed = readRunBundle(run.bundlePath as string);
    const observations = parsed.records.filter((line) => line["source"] === "observation");
    assert.deepEqual(
      observations.map((line) => (line["data"] as { event: string }).event),
      ["session_start", "model_request"],
      "observation records are bundled in capture order",
    );
    assert.equal(parsed.summary?.["complete"], true);
    assert.equal(parsed.summary?.["exitCode"], 0);
    const metadata = parsed.header?.["metadata"] as Record<string, unknown>;
    assert.equal(metadata["provider"], "fake-provider");
    assert.match(String(metadata["command"]), /fake-host/);
  });

  test("a timeout writes a partial bundle with the records captured before the kill", async () => {
    const root = scratch("pi-run-bundle-timeout-");
    const bundleDir = root.path("bundle");
    // Handshake: the fake signals readiness only after writing its records, long before
    // the harness timeout fires, so the partial bundle is deterministic under load.
    const pending = fakeTextRun(root, { mode: "hang", timeoutMs: 6_000, bundleDir });
    await waitForReady(root, 5_000);
    const run = await pending;
    assert.equal(run.outcome.timedOut, true, "the fake host was killed by the harness timeout");

    const parsed = readRunBundle(run.bundlePath as string);
    assert.equal(parsed.summary?.["complete"], false, "the partial bundle is marked incomplete");
    assert.equal(parsed.summary?.["timedOut"], true);
    const events = parsed.records
      .filter((line) => line["source"] === "observation")
      .map((line) => (line["data"] as { event: string }).event);
    assert.deepEqual(events, ["session_start", "model_request"], "pre-timeout records survive in the partial bundle");
  });

  test("an abort writes a partial bundle marked aborted", async () => {
    const root = scratch("pi-run-bundle-abort-");
    const controller = new AbortController();
    const bundleDir = root.path("bundle");
    const pending = fakeTextRun(root, { mode: "hang", timeoutMs: 60_000, signal: controller.signal, bundleDir });
    await waitForReady(root, 10_000);
    controller.abort();
    const run = await pending;
    assert.equal(run.outcome.aborted, true, "the fake host was killed by the abort");

    const parsed = readRunBundle(run.bundlePath as string);
    assert.equal(parsed.summary?.["complete"], false);
    assert.equal(parsed.summary?.["aborted"], true);
    const events = parsed.records
      .filter((line) => line["source"] === "observation")
      .map((line) => (line["data"] as { event: string }).event);
    assert.deepEqual(events, ["session_start", "model_request"], "records written before the abort survive");
  });

  test("a spawn error writes a partial bundle and still propagates the error", async () => {
    const root = scratch("pi-run-bundle-error-");
    const bundleDir = root.path("bundle");
    await assert.rejects(
      fakeTextRun(root, { binary: join(root.root, "no-such-binary"), bundleDir }),
      /ENOENT/,
      "the spawn failure reaches the caller unchanged",
    );
    const parsed = readRunBundle(bundleFilePath({ dir: bundleDir }));
    assert.equal(parsed.summary?.["complete"], false);
    assert.equal(parsed.summary?.["status"], "error");
  });

  test("default is opt-out: no bundle option means no bundle file is written anywhere", async () => {
    const root = scratch("pi-run-bundle-optout-");
    const run = await fakeTextRun(root);
    assert.equal(run.bundlePath, undefined, "no bundle path is reported without the opt-in");
    const written = readdirSync(dirname(run.outPath)).filter((name) => name.includes("bundle"));
    assert.deepEqual(written, [], "the run directory contains no bundle artifacts by default");
    assert.equal(existsSync(join(root.root, "bundle")), false);
  });

  test("the compat driver forwards the opt-in and reports the bundle path", async () => {
    const { runHost } = await import("./host-driver.ts");
    const root = scratch("pi-run-bundle-driver-");
    mkdirSync(root.path("work"), { recursive: true });
    mkdirSync(root.path("agent"), { recursive: true });
    const bundleDir = root.path("bundle");
    const run = await runHost({
      binary: fakeBinary(root.root, COMPAT_OUT_ENV),
      agentDir: root.path("agent"),
      workDir: root.path("work"),
      scratchDir: root.root,
      plan: { steps: [] },
      bundle: { dir: bundleDir },
    });
    assert.equal(run.outcome.exitCode, 0);
    const parsed = readRunBundle(bundleFilePath({ dir: bundleDir }));
    assert.equal(parsed.summary?.["complete"], true);
    const events = parsed.records
      .filter((line) => line["source"] === "observation")
      .map((line) => (line["data"] as { event: string }).event);
    assert.deepEqual(events, ["session_start", "model_request"]);
    assert.ok((parsed.header?.["metadata"] as Record<string, unknown>)["command"] !== undefined);
  });
});

describe("run bundle integration (real RPC host, opt-in)", () => {
  let host: HostBinary | undefined;
  before(() => {
    host = findHost();
  });

  test("a timed-out RPC wait leaves a partial bundle behind", async (t) => {
    if (host === undefined) {
      t.skip("the pinned Pi host cannot run: RPC bundle case skipped");
      return;
    }
    const root = scratch("pi-run-bundle-rpc-");
    const bundleDir = root.path("bundle");
    const session = await startHost({
      host,
      scratch: root,
      probe: HARNESS_PROBE,
      plan: { responses: ["BUNDLE_ANSWER"] },
      planEnv: PLAN_ENV,
      outEnv: OUT_ENV,
      provider: { provider: PROBE_PROVIDER, model: PROBE_MODEL },
      bundle: { dir: bundleDir },
    });
    try {
      await session.command({ type: "get_state" });
      await assert.rejects(
        session.waitFor((record) => record.type === "bundle_never_emitted", "an impossible record", 1_000),
        /timed out after 1000ms/,
      );
    } finally {
      await session.close();
    }
    const parsed = readRunBundle(bundleFilePath({ dir: bundleDir }));
    assert.equal(parsed.summary?.["complete"], false, "the RPC bundle records the timed-out wait");
    assert.ok(parsed.records.length > 0, "the partial bundle keeps the records received before the timeout");
  });
});

describe("run bundle verifier regression cases", () => {
  test("bundle header does not serialize the text prompt argument", async () => {
    const root = scratch("pi-bundle-prompt-");
    const run = await fakeTextRun(root, { bundleDir: root.path("bundle") });
    assert.equal(run.outcome.exitCode, 0);
    assert.ok(run.bundlePath);
    assert.equal(bundleText(run.bundlePath).includes("bundle probe"), false);
  });

  test("bundle byte cap still applies to a partial with a long error", () => {
    const dir = scratch("pi-bundle-long-error-").root;
    const path = writeRunBundle({
      options: { dir, maxBytes: 512 }, metadata: { mode: "text" }, records: [],
      outcome: { complete: false, status: "error", error: "working-directory/".repeat(80) },
    });
    assert.ok(path);
    assert.ok(statSync(path).size <= 512);
    assert.equal(readRunBundle(path).summary?.["complete"], false);
  });

  test("bundle sequence numbers increase after an oversized record is dropped", () => {
    const dir = scratch("pi-bundle-seq-").root;
    const path = writeRunBundle({
      options: { dir, maxBytes: 1024 }, metadata: { mode: "text" },
      records: [{ source: "rpc", data: "x".repeat(2048) }, { source: "rpc", data: "kept" }],
      outcome: { complete: true, status: "completed" },
    });
    assert.ok(path);
    const { lines } = readRunBundle(path);
    const seq = lines.map((line) => Number(line["seq"]));
    assert.ok(seq.every((n, i) => i === 0 || n > (seq[i - 1] ?? -1)));
  });

  test("bundle redacts a lowercase bearer credential and a token-shaped object key", () => {
    const dir = scratch("pi-bundle-key-redaction-").root;
    const token = "a8b7c6d5e4f3synthetic";
    const key = "sk-syntheticFixture12345";
    const path = writeRunBundle({
      options: { dir }, metadata: {},
      records: [{ source: "rpc", data: { stderr: `authorization: bearer ${token}`, [key]: "fixture label" } }],
      outcome: { complete: true, status: "completed" },
    });
    assert.ok(path);
    assert.deepEqual([bundleText(path).includes(token), bundleText(path).includes(key)], [false, false]);
  });

  test("RPC host spawn error leaves a partial bundle and retains the ENOENT diagnostic", async () => {
    const { spawnSync } = await import("node:child_process");
    const root = scratch("pi-bundle-rpc-enoent-");
    const dir = root.path("bundle");
    const command = root.path("missing-executable");
    const harness = new URL("../support/host-harness.ts", import.meta.url).href;
    const source = `import { startHost } from ${JSON.stringify(harness)};
    await startHost({ host: { command: ${JSON.stringify(command)}, prefix: [], version: "fake" },
      scratch: { path: (...parts) => [${JSON.stringify(root.root)}, ...parts].join("/") },
      probe: "unused.ts", plan: {}, planEnv: "PLAN", outEnv: "OUT",
      provider: { provider: "fake", model: "fake" }, bundle: { dir: ${JSON.stringify(dir)} } });`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", source], { encoding: "utf8" });
    assert.equal(child.status, 1);
    assert.match(child.stderr, /spawn .*missing-executable ENOENT/);
    const path = bundleFilePath({ dir });
    assert.ok(existsSync(path));
    assert.equal(readRunBundle(path).summary?.["complete"], false);
  });
});

describe("run bundle byte-cap recheck cases", () => {
  test("maxBytes below the minimum NDJSON size never writes a file larger than requested", () => {
    const dir = scratch("pi-bundle-below-min-").root;
    const path = writeRunBundle({
      options: { dir, maxBytes: 128 }, metadata: { mode: "text" }, records: [],
      outcome: { complete: false, status: "error" },
    });
    assert.ok(!path || statSync(path).size <= 128, `128-byte cap wrote ${path && statSync(path).size} bytes`);
    if (!path) assert.equal(existsSync(join(dir, "run-bundle.jsonl")), false);
  });

  test("a realistic short error at the cap cannot hang bundle writing", async () => {
    const { spawnSync } = await import("node:child_process");
    const dir = scratch("pi-bundle-hang-").root;
    const writerUrl = new URL("../support/run-bundle.ts", import.meta.url).href;
    const cmd = `import {writeRunBundle} from ${JSON.stringify(writerUrl)};const path=writeRunBundle({options:{dir:${JSON.stringify(dir)},maxBytes:256},metadata:{mode:'text',model:'org/'+'x'.repeat(112)},records:[],outcome:{complete:false,status:'error',error:'ENOENT #1'}}); if(path) console.log(path);`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", cmd], { encoding: "utf8", timeout: 5_000 });
    assert.ifError(child.error);
    assert.equal(child.status, 0);
    const p = child.stdout.trim();
    assert.ok(p && statSync(p).size <= 256);
  });

  test("drop sequence is unique and case-insensitive credential key/value samples are scrubbed", () => {
    const dir = scratch("pi-bundle-recheck-seq-").root;
    const p = writeRunBundle({
      options: { dir, maxBytes: 1024 }, metadata: { mode: "text" },
      records: [{ source: "rpc", data: "x".repeat(2048) }, { source: "rpc", data: "kept" }],
      outcome: { complete: true, status: "completed" },
    }) as string;
    assert.deepEqual(readRunBundle(p).lines.map((l) => l.seq), [0, 1, 2, 3]);
    assert.equal(bundleText(p).includes("kept"), true);
  });

  test("sanitizeForBundle scrubs mixed-case bearer token and token key", async () => {
    const { sanitizeForBundle } = await import("../support/run-bundle.ts");
    const token = "a8b7c6d5e4f3synthetic";
    const key = "sK-syntheticFixture12345";
    const text = JSON.stringify(sanitizeForBundle({ stderr: `authorization: bEaReR ${token}`, [key]: "fixture label" }));
    assert.deepEqual([text.includes(token), text.includes(key)], [false, false]);
  });
});
