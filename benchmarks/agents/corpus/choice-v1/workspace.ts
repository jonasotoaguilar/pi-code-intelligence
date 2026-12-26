import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { assertTempPath } from "../../../retrieval/fixture.ts";

/**
 * Disposable materialization of one choice-v1 fixture (`fixtures/<taskId>`).
 *
 * Each prompt owns its own tiny synthetic project (S66/C1): no evaluated-repository names.
 * Every materialization is a fresh copy behind `assertTempPath` in a git repo; history tasks
 * get a scripted two-commit history (initial state, then the asked-about change) replayed with
 * fixed identity/dates, other tasks a single initial commit, so `git log` works uniformly.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
export const CHOICE_V1_FIXTURE_ROOT = resolve(HERE, "fixtures");

export function choiceFixtureDir(taskId: string): string {
  return resolve(CHOICE_V1_FIXTURE_ROOT, taskId);
}

export function listChoiceFixtureFiles(taskId: string, directory = choiceFixtureDir(taskId)): string[] {
  const files: string[] = [];
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const next = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(join(current, entry.name), next);
      else if (entry.isFile()) files.push(next);
    }
  };
  walk(directory, "");
  return files.sort();
}

function copyTree(source: string, target: string): void {
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    if (entry.isDirectory()) { mkdirSync(to, { recursive: true }); copyTree(from, to); }
    else if (entry.isFile()) writeFileSync(to, readFileSync(from));
  }
}

function git(cwd: string, args: readonly string[], env: Record<string, string> = {}): void {
  execFileSync("git", [...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LC_ALL: "C", ...env } });
}
function gitOut(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}
function commitDate(index: number): string {
  return new Date(Date.UTC(2026, 0, 1 + index, 12, 0, 0)).toISOString();
}
function commitAll(root: string, subject: string, index: number): void {
  git(root, ["add", "-A"]);
  const date = commitDate(index);
  git(root, ["-c", "user.name=Choice Fixture", "-c", "user.email=fixture@example.test", "commit", "-q", "-m", subject],
    { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
}

/** Extra scripted history for the two history-family prompts, keyed by task id. */
export const CHOICE_V1_HISTORY: Readonly<Record<string, { readonly initial: Readonly<Record<string, string>>; readonly changeSubject: string }>> = {
  "c1-09-default-locale-commit": {
    initial: {
      "src/i18n.ts": "export const DEFAULT_LOCALE = \"fr-FR\";\n\nexport function resolveLocale(requested?: string): string {\n  return requested && requested.length > 0 ? requested : DEFAULT_LOCALE;\n}\n",
    },
    changeSubject: "Change default locale to en-US",
  },
  "c1-10-retry-policy-commit": {
    initial: {
      "src/policy.ts": "export const MAX_RETRIES = 5;\nexport const BACKOFF_MS = 250;\n\nexport function shouldRetry(attempt: number): boolean {\n  return attempt < MAX_RETRIES;\n}\n",
    },
    changeSubject: "Tighten retry policy in src/policy.ts",
  },
};

export interface MaterializedChoiceFixture {
  readonly root: string;
  readonly fixtureCommit: string;
  cleanup(): void;
}

export async function materializeChoiceFixture(taskId: string): Promise<MaterializedChoiceFixture> {
  const source = choiceFixtureDir(taskId);
  const root = mkdtempSync(join(tmpdir(), "pi-pilot-choice-"));
  assertTempPath(root);
  copyTree(source, root);
  git(root, ["init", "-q"]);
  const history = CHOICE_V1_HISTORY[taskId];
  if (history === undefined) {
    commitAll(root, "initial commit", 0);
  } else {
    for (const [path, content] of Object.entries(history.initial)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    commitAll(root, "initial commit", 0);
    copyTree(source, root);
    commitAll(root, history.changeSubject, 1);
  }
  const fixtureCommit = gitOut(root, ["rev-parse", "HEAD"]);
  let cleaned = false;
  return {
    root,
    fixtureCommit,
    cleanup(): void {
      if (cleaned) return;
      cleaned = true;
      assertTempPath(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Content digest of a committed choice fixture, for identity assertions in tests. */
export function choiceFixtureDigest(taskId: string): string {
  const hash = createHash("sha256");
  for (const file of listChoiceFixtureFiles(taskId)) {
    hash.update(file); hash.update("\0"); hash.update(readFileSync(join(choiceFixtureDir(taskId), file))); hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}
