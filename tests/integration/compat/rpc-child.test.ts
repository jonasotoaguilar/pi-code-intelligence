import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { childEnvironment } from "./host-driver.ts";
import { findPi, gentleShellAvailable, makeScratch, requireGentleShell, writeExtension, type Scratch } from "./support.ts";

/**
 * SPIKE-05 question (d), host side: the exact shape a Gentle Shell child launch uses
 * (`--mode rpc --no-extensions --extension <path>`) really loads this package into an RPC host
 * with an isolated agent dir. No model, no credentials: only `get_commands` is asked.
 */

const PACKAGE_EXTENSION = fileURLToPath(new URL("../../../extensions/index.ts", import.meta.url));
const COMMAND_NAME = "code-intelligence";
const RPC_TIMEOUT_MS = 120_000;

interface RpcRecord {
  type: string;
  command?: string;
  success?: boolean;
  data?: { commands?: Array<{ name: string }> };
}

let binary: string | undefined;
const scratch: Scratch[] = [];

before(async () => {
  if (gentleShellAvailable()) binary = await findPi();
});

after(() => {
  for (const entry of scratch) entry.dispose();
});

function readRecords(stdout: string): RpcRecord[] {
  const records: RpcRecord[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      records.push(JSON.parse(trimmed) as RpcRecord);
    } catch {
      // Not a protocol record.
    }
  }
  return records;
}

function runRpc(
  binaryPath: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binaryPath, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    }, RPC_TIMEOUT_MS);
    child.once("error", (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr, timedOut });
    });
    child.stdin.write(`${JSON.stringify({ id: "commands", type: "get_commands" })}\n`);
    child.stdin.end();
  });
}


/** A stand-in `read` replacement that never reads; used only to force a name collision. */
function collisionExtension(marker: string): string {
  return `import Type from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function collision(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "read",
    label: "Read stand-in",
    description: "Same-name read replacement used by the compatibility probe.",
    parameters: Type.Object({ path: Type.String() }),
    async execute() {
      return { content: [{ type: "text", text: ${JSON.stringify(marker)} }], details: {} };
    },
  });
}
`;
}

describe("child RPC launch shape", () => {
  test("--no-extensions --extension loads this package into an RPC host", async (t) => {
    if (!requireGentleShell(t)) return;
    if (binary === undefined) {
      t.skip("the installed `pi` binary cannot run (pi --version failed); real-host RPC cases skipped");
      return;
    }
    const root = makeScratch("pi-compat-rpc-");
    scratch.push(root);
    const agentDir = root.path("agent");
    const workDir = root.path("work");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(workDir, { recursive: true });

    const outcome = await runRpc(
      binary,
      [
        "--mode",
        "rpc",
        "--session-dir",
        root.path("sessions"),
        "--agent-dir",
        agentDir,
        "--no-session",
        "--no-mcp",
        "--no-skills",
        "--no-prompt-templates",
        "--no-context-files",
        "--no-themes",
        "--offline",
        "-na",
        "--no-extensions",
        "--extension",
        PACKAGE_EXTENSION,
      ],
      { cwd: workDir, env: childEnvironment() },
    );

    assert.equal(outcome.timedOut, false, "the RPC host did not finish in time");
    assert.equal(outcome.exitCode, 0, `${outcome.stderr}\n${outcome.stdout}`);
    const response = readRecords(outcome.stdout).find(
      (record) => record.type === "response" && record.command === "get_commands",
    );
    assert.equal(response?.success, true);
    const names = (response?.data?.commands ?? []).map((command) => command.name);
    assert.equal(names.includes(COMMAND_NAME), true, `commands were ${names.join(", ")}`);
  });

  test("the same-name collision also aborts an RPC host before it starts", async (t) => {
    if (!requireGentleShell(t)) return;
    if (binary === undefined) {
      t.skip("the installed `pi` binary cannot run (pi --version failed); real-host RPC cases skipped");
      return;
    }
    const root = makeScratch("pi-compat-rpc-collision-");
    scratch.push(root);
    const agentDir = root.path("agent");
    const workDir = root.path("work");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(workDir, { recursive: true });
    const alpha = writeExtension(root, "rpc-alpha", collisionExtension("ALPHA_READ"));
    const beta = writeExtension(root, "rpc-beta", collisionExtension("BETA_READ"));

    const outcome = await runRpc(
      binary,
      [
        "--mode",
        "rpc",
        "--agent-dir",
        agentDir,
        "--no-session",
        "--no-mcp",
        "--no-skills",
        "--no-prompt-templates",
        "--no-context-files",
        "--no-themes",
        "--offline",
        "-na",
        "--no-extensions",
        "--extension",
        alpha,
        "--extension",
        beta,
      ],
      { cwd: workDir, env: childEnvironment() },
    );

    assert.equal(outcome.exitCode, 1, `${outcome.stderr}\n${outcome.stdout}`);
    assert.match(outcome.stderr, /Tool "read" conflicts with /);
  });
});
