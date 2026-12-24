import type { CommandRequest, CommandResult, CommandRunner } from "../../../../contracts/ports.ts";

export interface FakeCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes?: number;
}

export interface FakeRunner {
  readonly runner: CommandRunner;
  readonly calls: FakeCall[];
}

export function result(partial: Partial<CommandResult> & { stdout?: string }): CommandResult {
  return {
    exitCode: 0,
    signal: null,
    stderr: "",
    durationMs: 1,
    timedOut: false,
    cancelled: false,
    truncated: false,
    ...partial,
    stdout: partial.stdout ?? "",
  };
}

export function createFakeRunner(
  handler: (call: FakeCall) => Partial<CommandResult> | undefined,
): FakeRunner {
  const calls: FakeCall[] = [];
  const runner: CommandRunner = {
    async run(command: string, request: CommandRequest): Promise<CommandResult> {
      const call: FakeCall = {
        command,
        args: request.args,
        cwd: request.cwd,
        timeoutMs: request.timeoutMs,
        maxOutputBytes: request.maxOutputBytes,
      };
      calls.push(call);
      const handled = handler(call);
      if (handled === undefined) return result({ exitCode: 1, stderr: "unhandled fake call" });
      return result(handled);
    },
  };
  return { runner, calls };
}

export interface SampleCommit {
  readonly sha: string;
  readonly shortSha: string;
  readonly author: string;
  readonly dateIso: string;
  readonly epoch: number;
  readonly subject: string;
  readonly parents: string;
  readonly body: string;
  readonly files: readonly string[];
}

export const SAMPLE_COMMITS: readonly SampleCommit[] = [
  {
    sha: "a".repeat(40),
    shortSha: "aaaaaaa",
    author: "Ada Lovelace",
    dateIso: "2026-01-03T10:00:00+00:00",
    epoch: 1767434400,
    subject: "feat(auth): add session refresh token rotation",
    parents: "b".repeat(40),
    body: "Refresh tokens rotate on every use.\n\nRefs: #42\nFixes: #7\nSigned-off-by: Ada Lovelace <ada@example.com>",
    files: ["lib/auth/session.ts", "lib/auth/token.ts"],
  },
  {
    sha: "b".repeat(40),
    shortSha: "bbbbbbb",
    author: "Ada Lovelace",
    dateIso: "2026-01-02T10:00:00+00:00",
    epoch: 1767348000,
    subject: "fix(auth): handle expired refresh token on resume",
    parents: "c".repeat(40),
    body: "Expired tokens now force a fresh login.\n\nRefs: #42",
    files: ["lib/auth/session.ts", "tests/auth/session.test.ts"],
  },
  {
    sha: "c".repeat(40),
    shortSha: "ccccccc",
    author: "Ben Bitdiddle",
    dateIso: "2026-01-01T10:00:00+00:00",
    epoch: 1767261600,
    subject: "docs: document lexical search setup",
    parents: "d".repeat(40),
    body: "Adds setup notes for fielded lexical search.",
    files: ["README.md", "docs/search.md"],
  },
  {
    sha: "d".repeat(40),
    shortSha: "ddddddd",
    author: "Ben Bitdiddle",
    dateIso: "2025-12-31T10:00:00+00:00",
    epoch: 1767175200,
    subject: "feat(search): add fielded ranking fields",
    parents: "",
    body: "Name, path and doc fields feed the ranking.",
    files: ["lib/search/rank.ts"],
  },
];

/** Output of `git log --format=%x1e%H%x1f%h%x1f%an%x1f%aI%x1f%ct%x1f%s%x1f%P%x1f%b`. */
export function sampleLogOutput(commits: readonly SampleCommit[] = SAMPLE_COMMITS): string {
  return commits
    .map((c) =>
      [
        `\x1e${c.sha}`,
        c.shortSha,
        c.author,
        c.dateIso,
        String(c.epoch),
        c.subject,
        c.parents,
        c.body,
      ].join("\x1f"),
    )
    .join("\n");
}

/** Output of `git log -z --format=%x1e%H --name-only`. */
export function sampleNameOnlyZ(commits: readonly SampleCommit[] = SAMPLE_COMMITS): string {
  return commits.map((c) => `\x1e${c.sha}\x00${c.files.join("\x00")}\x00`).join("");
}

/** Fake runner answering the commit-index git calls for the sample history. */
export function createSampleGitRunner(overrides: {
  readonly log?: string;
  readonly names?: string;
  readonly shallow?: string;
  readonly extra?: (call: FakeCall) => Partial<CommandResult> | undefined;
} = {}): FakeRunner {
  return createFakeRunner((call) => {
    const extra = overrides.extra?.(call);
    if (extra !== undefined) return extra;
    if (call.command !== "git") return undefined;
    if (call.args[0] === "log" && call.args.includes("--name-only")) {
      return { stdout: overrides.names ?? sampleNameOnlyZ() };
    }
    if (call.args[0] === "log" && call.args.some((a) => a.includes("%x1e%H"))) {
      return { stdout: overrides.log ?? sampleLogOutput() };
    }
    if (call.args[0] === "rev-parse" && call.args.some((a) => a.includes("is-shallow"))) {
      return { stdout: overrides.shallow ?? "false\n" };
    }
    return undefined;
  });
}

export const CUTOFF_ISO = "2026-01-02T12:00:00.000Z";
