import { execFileSync } from "node:child_process";

/**
 * Runs a tool by name with an argument vector. No shell is involved, so no value is interpreted and
 * the tool receives exactly the arguments the caller named.
 */
export function runTool(name: string, args: readonly string[]): string {
  return execFileSync(name, [...args], { encoding: "utf8" });
}

/**
 * Runs a command string through the system shell.
 *
 * The shell interprets the string, so only a command this process composed from trusted values
 * belongs here. A value that came from outside the process is not a trusted value.
 */
export function runShell(command: string): string {
  return execFileSync("/bin/sh", ["-c", command], { encoding: "utf8" });
}
