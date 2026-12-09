/**
 * Arm B's real extension, prepared for the pilot's real-host tests (T13).
 *
 * The extension under test is `benchmarks/agents/extensions/codegraph-tools.ts`, the thin
 * `codegraph` CLI pass-through the pilot supplies through `PI_PILOT_CODEGRAPH_EXTENSION`. These
 * helpers copy the committed fixture to a scratch directory, index that copy with the installed
 * CLI, and stand in a slow CLI to prove the timeout. Every path passes `assertTempPath`, so no
 * other `.codegraph` directory is read, indexed, queried or stopped.
 *
 * `STAND_IN_EXTENSION` is the old stand-in registration. `arm-b.test.ts` still imports it to prove
 * Pi's declared-tool behaviour without a CLI; that file is outside this task's edit surfaces, so
 * the stand-in is kept as test-only support and is not what the pilot loads.
 */

import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import Type from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { CONVENTIONAL_CODEGRAPH_TOOLS } from "../../../../benchmarks/agents/arms.ts";
import { FIXTURE_DIR, assertTempPath } from "../../../../benchmarks/agents/workspace.ts";
import type { Scratch } from "./host.ts";

/** The pilot's extension under test. */
export const CODEGRAPH_EXTENSION = fileURLToPath(
  new URL("../../../../benchmarks/agents/extensions/codegraph-tools.ts", import.meta.url),
);

/** Diagnostic used when the installed CLI cannot run. */
export const SKIP_CODEGRAPH =
  "the installed `codegraph` CLI cannot run (`codegraph --version` failed): arm B extension cases skipped";

/** The directory `runDirectHost` uses as the host's working directory. */
const HOST_WORK_DIR = "work";

/** The installed CLI's version, or `undefined` when it cannot start. */
export function codegraphVersion(): string | undefined {
  try {
    const stdout = execFileSync("codegraph", ["--version"], {
      encoding: "utf8",
      timeout: 60_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const first = stdout.split("\n")[0]?.trim() ?? "";
    return /^\d+\.\d+\.\d+/.test(first) ? first : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Copies the committed fixture into the host's working directory and refuses to start if the
 * repository fixture carries an index (nothing there may be read or written).
 */
export function copyWorktree(scratch: Scratch): string {
  if (existsSync(join(FIXTURE_DIR, ".codegraph"))) {
    throw new Error(`the repository fixture carries a .codegraph directory: ${FIXTURE_DIR}`);
  }
  const worktree = scratch.path(HOST_WORK_DIR);
  cpSync(FIXTURE_DIR, worktree, {
    recursive: true,
    filter: (source) => !source.includes(".codegraph"),
  });
  assertTempPath(worktree);
  return worktree;
}

/**
 * Adds one generated source file whose functions all call `hub`, so a `callers` answer for `hub`
 * is larger than the extension's bound without a second index.
 */
export function writeBulkCallers(worktree: string, count: number): void {
  const lines = ["export function hub(): number {", "  return 0;", "}", ""];
  for (let index = 0; index < count; index += 1) {
    const name = `bulk${String(index).padStart(4, "0")}`;
    lines.push(`export function ${name}(): number {`, "  return hub();", "}", "");
  }
  writeFileSync(join(worktree, "src", "bulk.ts"), lines.join("\n"));
}

/**
 * Indexes the temp copy with the installed CLI. `HOME` points into the scratch root and
 * `DO_NOT_TRACK` is set, so the CLI neither reads nor writes the user's `~/.codegraph` and sends
 * no telemetry.
 */
export function indexWorktree(worktree: string, scratch: Scratch): void {
  assertTempPath(worktree);
  const home = scratch.path("home");
  mkdirSync(home, { recursive: true });
  try {
    execFileSync("codegraph", ["init", "-y", "."], {
      cwd: worktree,
      encoding: "utf8",
      timeout: 300_000,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, HOME: home, NO_COLOR: "1", DO_NOT_TRACK: "1" },
    });
  } catch (error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    throw new Error(`codegraph init failed in ${worktree}: ${typeof stderr === "string" ? stderr : String(error)}`);
  }
  if (!existsSync(join(worktree, ".codegraph"))) {
    throw new Error(`codegraph init did not index ${worktree}`);
  }
}

/** A `codegraph` that never answers, to prove the extension's hard timeout. */
export function installSlowBinary(scratch: Scratch): string {
  const bin = scratch.path("slow-bin");
  mkdirSync(bin, { recursive: true });
  const script = join(bin, "codegraph");
  writeFileSync(
    script,
    ["#!/bin/sh", "# A CLI that never answers: proves the extension stops it at the hard timeout.", "exec sleep 30", ""].join(
      "\n",
    ),
  );
  chmodSync(script, 0o755);
  return bin;
}

/** Everything the CLI left in the temp index, so a daemon or lock marker cannot go unnoticed. */
export function indexEntries(worktree: string): string[] {
  const directory = join(worktree, ".codegraph");
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory).sort();
}

/**
 * Stand-in used only by `arm-b.test.ts`: it registers the three tool names without a CLI.
 * The pilot never loads it.
 */
export const STAND_IN_EXTENSION = fileURLToPath(new URL("./codegraph-extension.ts", import.meta.url));

export default function codegraphStandInExtension(pi: ExtensionAPI): void {
  for (const name of CONVENTIONAL_CODEGRAPH_TOOLS) {
    pi.registerTool({
      name,
      label: `Stand-in ${name}`,
      description: "Test stand-in for the external conventional CodeGraph tools.",
      parameters: Type.Object({ query: Type.Optional(Type.String()) }),
      async execute() {
        return { content: [{ type: "text", text: `stand-in:${name}` }], details: {} };
      },
    });
  }
}
