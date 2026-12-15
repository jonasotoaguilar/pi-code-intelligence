import { execFileSync } from "node:child_process";

/** Runs a program with an argument array and returns its standard output. */
export function runProcess(program, args) {
  return execFileSync(program, args, { encoding: "utf8" });
}
