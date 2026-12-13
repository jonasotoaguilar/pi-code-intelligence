/**
 * The model-free selection probe: prompts x tool-surface variants, first tool choice, zero cost.
 *
 *   node benchmarks/interface/probe.ts
 *   node benchmarks/interface/probe.ts --out "$(mktemp -d)/probe"
 *
 * It captures each variant's declarations from the real pinned host through the scripted provider
 * in `extensions/interface-surface.ts` (no network, no credential, no paid model), then reports, per
 * variant, which tool the surface steers each prompt toward and how often. Deterministic: the same
 * host and the same variants produce the same report, so it can run in CI as a regression check on
 * the interface itself.
 *
 * Exit codes: 0 when the report was produced, {@link EXIT_HOST_UNAVAILABLE} when the pinned host
 * cannot run — a probe that captured nothing must not report success.
 */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { assertTempPath } from "../agents/workspace.ts";
import {
  captureSurface,
  findSurfaceHost,
  SURFACE_HOST_SKIP,
  type SurfaceHost,
} from "./capture.ts";
import {
  PROBE_PROMPTS,
  SURFACE_VARIANTS,
  buildProbeReport,
  formatProbeReport,
  type ProbeReport,
} from "./surface.ts";

/** The report could not be produced because the pinned host is not runnable here. */
export const EXIT_HOST_UNAVAILABLE = 2;

const USAGE = [
  "usage: node benchmarks/interface/probe.ts [--out <temp dir>]",
  "",
  "  Captures every tool-surface variant from the pinned host and reports the first tool each",
  "  prompt is steered toward. No model, no network, no API cost.",
].join("\n");

export interface ProbeDependencies {
  readonly host: SurfaceHost | undefined;
  readonly packageRoot: string;
  readonly capture: typeof captureSurface;
}

export interface ProbeContext {
  readonly deps: ProbeDependencies;
  readonly write: (line: string) => void;
  readonly writeError: (line: string) => void;
}

function parseArguments(argv: readonly string[]): { outDir?: string } | string {
  let outDir: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === "--out") {
      if (value === undefined) {
        return "--out needs a value";
      }
      outDir = value;
      index += 1;
      continue;
    }
    return `unknown argument ${String(flag)}`;
  }
  return outDir === undefined ? {} : { outDir };
}

/** Runs every variant's capture and builds the report; nothing here talks to a provider. */
export async function runProbe(
  deps: ProbeDependencies,
  options: { readonly write: (line: string) => void; readonly outDir?: string },
): Promise<{ readonly report: ProbeReport; readonly path: string } | { readonly refusal: string }> {
  if (deps.host === undefined) {
    return { refusal: SURFACE_HOST_SKIP };
  }
  const captures = [];
  for (const variant of SURFACE_VARIANTS) {
    captures.push(
      await deps.capture(variant, { host: deps.host, packageRoot: deps.packageRoot }),
    );
  }
  const report = buildProbeReport(PROBE_PROMPTS, captures);
  for (const line of formatProbeReport(report)) {
    options.write(line);
  }
  const outDir =
    options.outDir === undefined
      ? mkdtempSync(join(tmpdir(), "pi-interface-probe-"))
      : resolve(options.outDir);
  assertTempPath(outDir);
  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, "probe.json");
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  return { report, path };
}

export async function main(argv: readonly string[], context: ProbeContext): Promise<number> {
  const parsed = parseArguments(argv);
  if (typeof parsed === "string") {
    context.writeError(parsed);
    context.writeError(USAGE);
    return EXIT_HOST_UNAVAILABLE;
  }

  const result = await runProbe(context.deps, {
    write: context.write,
    ...(parsed.outDir === undefined ? {} : { outDir: parsed.outDir }),
  });
  if ("refusal" in result) {
    context.writeError(`probe refused: ${result.refusal}`);
    return EXIT_HOST_UNAVAILABLE;
  }
  context.write(
    `probe: ${String(result.report.cells.length)} cells, ${String(result.report.prompts.length)} prompts x ${String(result.report.variants.length)} variants, no API cost, report: ${result.path}`,
  );
  return 0;
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && pathToFileURL(invokedPath).href === import.meta.url) {
  const packageRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  process.exitCode = await main(process.argv.slice(2), {
    deps: { host: findSurfaceHost(), packageRoot, capture: captureSurface },
    write: (line) => {
      process.stdout.write(`${line}\n`);
    },
    writeError: (line) => {
      process.stderr.write(`${line}\n`);
    },
  });
}
