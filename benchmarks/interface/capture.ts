/**
 * Capture the tool declaration a real host request carries, at zero cost.
 *
 * The paid microbench answers "what does the model call"; this answers the precondition — "does the
 * variant's word actually reach the model" — with the real pinned host, an in-process scripted
 * provider, an isolated agent directory and no network or credential. That is the difference from
 * the recorded run: the transcript's system message lists a hidden declaration by contract, so the
 * request is the only place where "delivered" and "hidden" can be told apart.
 *
 * Every run is bounded, killed as its own process group member on timeout, and its scratch root is
 * removed before it returns. One process per variant; nothing per prompt.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { childEnvironment } from "../agents/runner.ts";
import { createLineFramer, type RpcRecord } from "../agents/rpc.ts";
import { assertTempPath } from "../agents/workspace.ts";
import {
  SURFACE_MODEL,
  SURFACE_OBSERVER_TOOL,
  SURFACE_OUT_ENV,
  SURFACE_PROVIDER,
} from "./extensions/interface-surface.ts";
import {
  surfaceLaunch,
  type SurfaceCapture,
  type SurfaceDeclaration,
  type SurfaceVariant,
} from "./surface.ts";
import { NATIVE_INTERFACE_TOOLS } from "./variants.ts";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CAPTURE_EXTENSION = "benchmarks/interface/extensions/interface-surface.ts";
const PINNED_HOST_BUNDLE = join(
  PACKAGE_ROOT,
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "dist",
  "bundle",
  "cli.js",
);
const PINNED_HOST_MANIFEST = join(
  PACKAGE_ROOT,
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "package.json",
);

const DEFAULT_TIMEOUT_MS = 90_000;
const EXIT_TIMEOUT_MS = 5_000;

/** The process that can host a capture: the pinned bundle, or the owner's `PI_BIN` override. */
export interface SurfaceHost {
  readonly command: string;
  readonly argv: readonly string[];
}

/**
 * The host cases skip with this when the pinned host cannot run. It states the cause so a skip is
 * never read as "the variant measured nothing".
 */
export const SURFACE_HOST_SKIP =
  "the pinned Pi host cannot run (its bundle is absent or `PI_BIN` is not executable), so the request-level surface cases were skipped";

/** The host for a capture run, or `undefined` when none can run here. */
export function findSurfaceHost(): SurfaceHost | undefined {
  const override = process.env["PI_BIN"];
  if (override !== undefined && override.length > 0) {
    return existsSync(override) ? { command: override, argv: [] } : undefined;
  }
  if (!existsSync(PINNED_HOST_BUNDLE)) {
    return undefined;
  }
  // Run the pinned bundle with this Node, so a global `pi` on PATH cannot be the host under test.
  return { command: process.execPath, argv: [PINNED_HOST_BUNDLE] };
}

function pinnedHostVersion(): string {
  try {
    const manifest = JSON.parse(readFileSync(PINNED_HOST_MANIFEST, "utf8")) as { version?: unknown };
    return typeof manifest.version === "string" ? manifest.version : "unknown";
  } catch {
    return "unknown";
  }
}

/** One observed JSONL line, as `extensions/interface-surface.ts` writes it. */
interface Observation {
  readonly event?: unknown;
  readonly guidelines?: unknown;
  readonly tools?: unknown;
  readonly systemPrompt?: unknown;
}

function stringAt(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function objectAt(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The declarations a capture observed: the request's own tool list, joined with the guidelines the
 * loadout hook resolved for it. A capture with no request is an error, never an empty surface.
 */
export function parseSurfaceCapture(
  variantId: SurfaceCapture["variantId"],
  lines: readonly string[],
): SurfaceCapture {
  const observations: Observation[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const parsed: unknown = JSON.parse(trimmed);
    const observation = objectAt(parsed);
    if (observation !== undefined) {
      observations.push(observation);
    }
  }

  let guidelines: Record<string, readonly string[]> = {};
  for (const observation of observations) {
    if (observation.event !== "loadout") {
      continue;
    }
    const resolved = objectAt(observation.guidelines);
    if (resolved === undefined) {
      continue;
    }
    const next: Record<string, readonly string[]> = {};
    for (const [name, value] of Object.entries(resolved)) {
      next[name] = Array.isArray(value) ? value.flatMap((item) => (stringAt(item) === undefined ? [] : [stringAt(item) as string])) : [];
    }
    guidelines = next;
  }

  const requests = observations.filter((observation) => observation.event === "request");
  const request = requests[requests.length - 1];
  if (request === undefined) {
    throw new Error(`the host made no model request for variant ${variantId}, so there is no surface to read`);
  }
  const tools = Array.isArray(request.tools) ? request.tools : [];
  const declarations: SurfaceDeclaration[] = tools.flatMap((tool) => {
    const entry = objectAt(tool);
    const name = entry === undefined ? undefined : stringAt(entry["name"]);
    if (entry === undefined || name === undefined) {
      return [];
    }
    return [
      {
        name,
        description: stringAt(entry["description"]) ?? "",
        promptGuidelines: guidelines[name] ?? [],
      },
    ];
  });
  if (declarations.length === 0) {
    throw new Error(`the request for variant ${variantId} declared no tool`);
  }

  return {
    variantId,
    declarations,
    systemPrompt: stringAt(request.systemPrompt) ?? "",
    hostVersion: pinnedHostVersion(),
  };
}

export interface CaptureOptions {
  /** The host to run; defaults to {@link findSurfaceHost}. */
  readonly host?: SurfaceHost;
  readonly packageRoot?: string;
  readonly timeoutMs?: number;
}

function waitForClose(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise<void>((closed) => {
    child.on("close", () => closed());
    child.on("error", () => closed());
  });
}

/** Runs the pinned host once for this variant and returns the declarations its request carried. */
export async function captureSurface(
  variant: SurfaceVariant,
  options: CaptureOptions = {},
): Promise<SurfaceCapture> {
  const host = options.host ?? findSurfaceHost();
  if (host === undefined) {
    throw new Error(SURFACE_HOST_SKIP);
  }
  const packageRoot = options.packageRoot ?? PACKAGE_ROOT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const scratch = mkdtempSync(join(tmpdir(), "pi-interface-surface-"));
  assertTempPath(scratch);
  const agentDir = join(scratch, "agent");
  const outDir = join(scratch, "out");
  const capturePath = join(outDir, "surface.jsonl");
  try {
    mkdirSync(outDir, { recursive: true });
    const launch = surfaceLaunch(variant, packageRoot);
    const tools = [...NATIVE_INTERFACE_TOOLS, ...launch.tools, SURFACE_OBSERVER_TOOL];
    const args = [
      ...host.argv,
      "--mode",
      "rpc",
      "--no-session",
      "--agent-dir",
      agentDir,
      "--provider",
      SURFACE_PROVIDER,
      "--model",
      SURFACE_MODEL,
      "--tools",
      tools.join(","),
    ];
    for (const extension of launch.extensions) {
      args.push("-e", extension);
    }
    args.push("-e", `${packageRoot}/${CAPTURE_EXTENSION}`);

    const child = spawn(host.command, args, {
      cwd: outDir,
      env: childEnvironment({
        HOME: scratch,
        [SURFACE_OUT_ENV]: capturePath,
      }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const closed = waitForClose(child);

    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4_000);
    });

    let settle: (() => void) | undefined;
    const settled = new Promise<void>((resolveSettled) => {
      settle = resolveSettled;
    });
    const framer = createLineFramer((record: RpcRecord) => {
      if (record.type === "agent_settled") {
        settle?.();
      }
    });
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => framer(chunk));

    child.stdin?.write(`${JSON.stringify({ id: "surface-1", type: "prompt", message: "Say done." })}\n`);

    const finite = new Promise<"timeout">((resolveTimeout) => {
      const timer = setTimeout(() => resolveTimeout("timeout"), timeoutMs);
      timer.unref?.();
    });
    const outcome = await Promise.race([
      settled.then(() => "settled" as const),
      closed.then(() => "closed" as const),
      finite,
    ]);
    child.stdin?.end();
    if (outcome === "timeout") {
      child.kill("SIGKILL");
      throw new Error(`the host did not settle within ${String(timeoutMs)} ms for variant ${variant.id}`);
    }
    await Promise.race([
      closed,
      new Promise<void>((resolveExit) => {
        const timer = setTimeout(resolveExit, EXIT_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);

    if (!existsSync(capturePath)) {
      throw new Error(
        `the capture extension wrote nothing for variant ${variant.id}; host stderr: ${stderr.trim().slice(-600)}`,
      );
    }
    return parseSurfaceCapture(variant.id, readFileSync(capturePath, "utf8").split("\n"));
  } finally {
    assertTempPath(scratch);
    rmSync(scratch, { recursive: true, force: true });
  }
}
