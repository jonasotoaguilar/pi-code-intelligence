import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export function makeTempDir(t: { after(fn: () => void): void }, prefix = "autotest-adapters-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function readFixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
}

export function writeWorkspaceFile(root: string, relativePath: string, content: string): string {
  const target = join(root, relativePath);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, content, "utf8");
  return target;
}

export interface FakeRunnerOptions {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
  readonly argsLogName?: string;
}

export interface FakeRunner {
  readonly binDir: string;
  readonly binary: string;
  readonly argsLog: string;
  readonly pathEnv: string;
}

/**
 * Writes a deterministic fake runner executable into a temp bin directory. The
 * script records its argv as JSON and emits fixed stdout/stderr; it never parses
 * or executes repository content. Tests spawn it via `spawnSync` with `shell:false`.
 */
export function writeFakeRunner(tempDir: string, name: string, options: FakeRunnerOptions = {}): FakeRunner {
  const binDir = join(tempDir, "bin");
  mkdirSync(binDir, { recursive: true });
  const binary = join(binDir, name);
  const argsLog = join(tempDir, `${options.argsLogName ?? name}.args.json`);
  const script = `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(process.argv.slice(2)));
process.stdout.write(${JSON.stringify(options.stdout ?? "")});
process.stderr.write(${JSON.stringify(options.stderr ?? "")});
process.exit(${options.exitCode ?? 0});
`;
  writeFileSync(binary, script, "utf8");
  chmodSync(binary, 0o755);
  return { binDir, binary, argsLog, pathEnv: `${binDir}${delimiter}${process.env.PATH ?? ""}` };
}
