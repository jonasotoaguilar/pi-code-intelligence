/**
 * Shared support for the Gentle Shell compatibility probe (SPIKE-05).
 *
 * The reference checkout under `~/dev/upstream/gentle-shell` is read-only: every
 * helper here either reads a file, imports a pure module, or copies the files a host run
 * needs into a fresh `mkdtemp` root. Nothing writes, installs or builds in that checkout.
 * When the checkout is absent every suite skips with one clear message instead of failing.
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Default location of the reference checkout; `GENTLE_SHELL_ROOT` overrides it. */
export const DEFAULT_GENTLE_SHELL_ROOT = join(homedir(), "dev", "upstream", "gentle-shell");

export const GENTLE_SHELL_ROOT = process.env["GENTLE_SHELL_ROOT"] ?? DEFAULT_GENTLE_SHELL_ROOT;

/** The one skip diagnostic every compat suite uses. */
export const SKIP_REASON = `Gentle Shell checkout not found at ${GENTLE_SHELL_ROOT}: set GENTLE_SHELL_ROOT to run the SPIKE-05 compatibility probe`;

/** True when the reference checkout has a package manifest, i.e. the probe can run. */
export function gentleShellAvailable(): boolean {
  return existsSync(join(GENTLE_SHELL_ROOT, "package.json"));
}

/** Skips the current test when the checkout is absent; returns true when the caller may run. */
export function requireGentleShell(t: { skip: (message: string) => void }): boolean {
  if (gentleShellAvailable()) return true;
  t.skip(SKIP_REASON);
  return false;
}

/** The pinned commit the probe read, or `undefined` when git cannot report it. */
export function gentleShellCommit(): string | undefined {
  try {
    const out = execFileSync("git", ["-C", GENTLE_SHELL_ROOT, "log", "-1", "--format=%H"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /^[0-9a-f]{40}$/.test(out) ? out : undefined;
  } catch {
    return undefined;
  }
}

export function readGentleShellFile(relativePath: string): string {
  return readFileSync(join(GENTLE_SHELL_ROOT, relativePath), "utf8");
}

export function readGentleShellJson<T>(relativePath: string): T {
  return JSON.parse(readGentleShellFile(relativePath)) as T;
}

/** Refuses any external command whose cwd is not inside the OS temp directory. */
export function assertTempPath(path: string): void {
  const root = resolve(tmpdir());
  const candidate = resolve(path);
  assert.ok(
    candidate === root || candidate.startsWith(`${root}/`),
    `refusing to run an external tool outside the OS temp directory: ${candidate}`,
  );
}

export interface Scratch {
  root: string;
  path(...segments: string[]): string;
  dispose(): void;
}

/** A fresh temp root with a matching disposer; every path it hands out is asserted first. */
export function makeScratch(prefix: string): Scratch {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return {
    root,
    path(...segments: string[]): string {
      const target = join(root, ...segments);
      assertTempPath(target);
      return target;
    },
    dispose(): void {
      assertTempPath(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/**
 * Copies Gentle Shell's quiet-tools extension and the library and script modules it imports
 * into a scratch tree, so a real host run never executes code inside the reference checkout.
 * Returns the copied extension path.
 */
export function copyQuietTools(scratch: Scratch): string {
  const target = scratch.path("gentle");
  mkdirSync(join(target, "extensions"), { recursive: true });
  copyFileSync(
    join(GENTLE_SHELL_ROOT, "extensions", "quiet-tools.ts"),
    join(target, "extensions", "quiet-tools.ts"),
  );
  for (const directory of ["lib", "scripts"]) {
    cpSync(join(GENTLE_SHELL_ROOT, directory), join(target, directory), { recursive: true });
  }
  const extension = join(target, "extensions", "quiet-tools.ts");
  assertTempPath(extension);
  return extension;
}

/** Writes an extension module into the scratch tree and returns its absolute path. */
export function writeExtension(scratch: Scratch, name: string, source: string): string {
  const target = scratch.path("generated", `${name}.ts`);
  mkdirSync(join(scratch.root, "generated"), { recursive: true });
  writeFileSync(target, source, "utf8");
  return target;
}

/** Absolute path of the installed `pi`, or `undefined` when `pi --version` cannot run. */
export async function findPi(binary = process.env["PI_SPIKE_PI_BIN"] ?? "pi"): Promise<string | undefined> {
  return await new Promise<string | undefined>((resolvePromise) => {
    const child = spawn(binary, ["--version"], { cwd: tmpdir(), stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolvePromise(undefined);
    }, 30_000);
    child.once("error", () => {
      clearTimeout(timer);
      resolvePromise(undefined);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolvePromise(code === 0 ? binary : undefined);
    });
  });
}

/** The `tools:` list of a Gentle Shell agent definition's YAML frontmatter. */
export function frontmatterTools(markdown: string): string[] {
  const lines = markdown.split("\n");
  const open = lines.indexOf("---");
  const close = lines.indexOf("---", open + 1);
  assert.ok(open >= 0 && close > open, "agent definition has no frontmatter block");
  const tools: string[] = [];
  let inTools = false;
  for (const line of lines.slice(open + 1, close)) {
    if (/^tools:\s*$/.test(line)) {
      inTools = true;
      continue;
    }
    if (!inTools) continue;
    const item = /^\s*-\s+(.+)$/.exec(line);
    if (item?.[1] !== undefined) {
      tools.push(item[1].trim());
      continue;
    }
    if (/^\S/.test(line)) inTools = false;
  }
  return tools;
}

// --- pure launcher modules ----------------------------------------------------

/** The minimal shape of the launcher's `buildPiInvocation` this probe uses. */
export interface LauncherInvocation {
  command: string;
  args: string[];
  env: Record<string, string | undefined>;
}

export interface LauncherInput {
  runtime: { kind: string; command: string; args: string[] };
  home: { mode: string; dir: string; source: string };
  packageRoot: string;
  declaration: unknown;
  takeOver: boolean;
  otherPackagePaths: string[];
  looseExtensionEntries?: string[];
  passthrough: string[];
  piSubcommand?: string;
  baseEnv: Record<string, string | undefined>;
  platform?: string;
  bundled?: boolean;
  homedir: string;
  cwd: string;
}

export interface LooseFsEntry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
}

export interface LauncherModule {
  buildPiInvocation(input: LauncherInput): LauncherInvocation;
  discoverLooseExtensionEntries(
    dir: string,
    fs: { readdir(dir: string): LooseFsEntry[]; exists(path: string): boolean },
  ): string[];
}

export interface ChildPackageInjection {
  noExtensions: boolean;
  extensionPaths: string[];
}

export interface ChildInjectionModule {
  CHILD_PACKAGE_INJECTION_ENV: string;
  encodeChildPackageInjection(value: ChildPackageInjection): string;
  parseChildPackageInjection(env: Record<string, string | undefined>): ChildPackageInjection | undefined;
  childPackageExtensionArgs(injection: ChildPackageInjection): string[];
}

export interface ToolOverlayEntry {
  add: string[];
  remove: string[];
}

export interface ToolOverlayModule {
  loadToolOverlays(
    configHome: string,
    cwd: string,
  ): { entries: Record<string, ToolOverlayEntry>; notices: string[] };
  applyToolOverlay(tools: string[], overlay: ToolOverlayEntry | undefined): string[];
}

async function importOutside(specifier: string): Promise<unknown> {
  return await import(pathToFileURL(specifier).href);
}

export async function loadLauncherModule(): Promise<LauncherModule> {
  return (await importOutside(join(GENTLE_SHELL_ROOT, "runtime", "gentle-shell-launcher.mjs"))) as LauncherModule;
}

export async function loadChildInjectionModule(): Promise<ChildInjectionModule> {
  return (await importOutside(
    join(GENTLE_SHELL_ROOT, "runtime", "child-package-injection.mjs"),
  )) as ChildInjectionModule;
}

export async function loadToolOverlayModule(): Promise<ToolOverlayModule> {
  return (await importOutside(join(GENTLE_SHELL_ROOT, "lib", "agent-tool-overlay.ts"))) as ToolOverlayModule;
}
