/**
 * Scripted git history for the pilot fixture. Materialization copies the committed fixture, then
 * replays these commits with fixed identities and dates, so the git-history task has real,
 * deterministic history without committing a nested repository into this one.
 *
 * The last commit restores the committed fixture tree, so HEAD equals `fixtures/agents-repo`.
 */

export interface ScriptedCommit {
  readonly subject: string;
  /** Files written by this commit; `{ fixture }` takes the committed HEAD content. */
  readonly files: Readonly<Record<string, string | { readonly fixture: string }>>;
  /** Files this commit does not create; they appear in a later commit. */
  readonly absent?: readonly string[];
}

/** Subject the git-history task asks for: the commit that reduced the retry attempt cap. */
export const CAP_CHANGE_SUBJECT = "tighten retry cap";

const RETRY_BEFORE_BACKOFF = `/** Attempt cap for the pipeline retry loop. */
export const MAX_ATTEMPTS = 5;

/** Whether another attempt is allowed after \`attempt\` failed. */
export function shouldRetry(attempt: number, maxAttempts: number = MAX_ATTEMPTS): boolean {
  return attempt < maxAttempts;
}
`;

const RETRY_WITH_BACKOFF = `/** Attempt cap for the pipeline retry loop. */
export const MAX_ATTEMPTS = 5;

/** Delay before the next attempt: 200 ms, then 400 ms, then 800 ms. */
export function backoffMs(attempt: number): number {
  return 200 * attempt;
}

/** Whether another attempt is allowed after \`attempt\` failed. */
export function shouldRetry(attempt: number, maxAttempts: number = MAX_ATTEMPTS): boolean {
  return attempt < maxAttempts;
}
`;

const STAGES_BEFORE_EVENTS = `export interface Stage {
  readonly name: string;
  readonly weight: number;
}

/** Builds the ordered stage list; the weight is the one-based position. */
export function buildStages(names: readonly string[]): readonly Stage[] {
  return names.map((name, index) => ({ name, weight: index + 1 }));
}
`;

export const HISTORY: readonly ScriptedCommit[] = [
  {
    subject: "init pipeline",
    files: {
      "src/pipeline/retry.ts": RETRY_BEFORE_BACKOFF,
      "src/pipeline/stages.ts": STAGES_BEFORE_EVENTS,
    },
    absent: ["src/generated/events.generated.ts", "codegraph.json"],
  },
  {
    subject: "add retry backoff",
    files: { "src/pipeline/retry.ts": RETRY_WITH_BACKOFF },
  },
  {
    subject: CAP_CHANGE_SUBJECT,
    files: { "src/pipeline/retry.ts": { fixture: "src/pipeline/retry.ts" } },
  },
  {
    subject: "emit generated stage events",
    files: {
      "src/pipeline/stages.ts": { fixture: "src/pipeline/stages.ts" },
      "src/generated/events.generated.ts": { fixture: "src/generated/events.generated.ts" },
      "codegraph.json": { fixture: "codegraph.json" },
    },
  },
];
