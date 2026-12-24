/**
 * Optional structured issue/PR adapter seam (ADR-0019 P5b).
 *
 * The seam is an injected provider interface. The bundled implementation,
 * `createGhStructuredAdapter`, speaks only to the host's `gh` CLI using a
 * structured argument array (`gh issue list --json …` / `gh … view --json …`)
 * and parses the JSON it returns. It never scrapes prose, never runs a
 * shell, and is constructed only when the host explicitly supplies it —
 * local commits remain the default and only mandatory source. Any spawn
 * failure, non-zero exit, or malformed JSON is a named `unavailable`,
 * never fabricated items.
 *
 * State is labelled as reported by the host (`open`/`closed`/`merged`/
 * `draft`); an open proposal is not an approved decision, and the service
 * layer applies the pre-task cutoff and provenance labels on top.
 */

import type { CommandRunner } from "../../../contracts/ports.ts";
import { COMMIT_INDEX_ENV } from "./commit-index.ts";
import type { ActivityItemType, ActivityState } from "./types.ts";

export interface StructuredActivityItem {
  readonly id: string;
  readonly type: Extract<ActivityItemType, "issue" | "pull-request">;
  readonly title: string;
  readonly body?: string;
  readonly state: ActivityState;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly url?: string;
  readonly author?: string;
  readonly labels: readonly string[];
  readonly paths: readonly string[];
}

export type StructuredSearchOutcome =
  | { readonly status: "ok"; readonly items: readonly StructuredActivityItem[]; readonly limits?: readonly string[] }
  | { readonly status: "unavailable" | "invalid"; readonly detail: string };

export type StructuredGetOutcome =
  | { readonly status: "ok"; readonly item: StructuredActivityItem }
  | { readonly status: "not-found" | "unavailable" | "invalid"; readonly detail: string };

export interface StructuredSearchArgs {
  readonly query?: string;
  readonly types: readonly Extract<ActivityItemType, "issue" | "pull-request">[];
  readonly limit: number;
  readonly workdir: string;
  readonly signal?: AbortSignal;
}

export interface StructuredGetArgs {
  readonly workdir: string;
  readonly signal?: AbortSignal;
}

export interface StructuredActivityProvider {
  search(args: StructuredSearchArgs): Promise<StructuredSearchOutcome>;
  get(ref: string, args: StructuredGetArgs): Promise<StructuredGetOutcome>;
}

export const GH_JSON_FIELDS = "number,title,body,state,createdAt,updatedAt,url,author,labels" as const;

function stateFromGh(raw: unknown): ActivityState {
  if (typeof raw !== "string") return "unknown";
  switch (raw.toUpperCase()) {
    case "OPEN":
      return "open";
    case "CLOSED":
      return "closed";
    case "MERGED":
      return "merged";
    case "DRAFT":
      return "draft";
    default:
      return "unknown";
  }
}

/**
 * Validate and normalize one structured `gh` record. A record without a
 * numeric id or a title is refused (returns undefined) rather than guessed.
 */
export function parseGhItem(raw: unknown, type: StructuredActivityItem["type"]): StructuredActivityItem | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  const number = record["number"];
  const title = record["title"];
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) return undefined;
  if (typeof title !== "string" || title.trim() === "") return undefined;
  const body = typeof record["body"] === "string" && record["body"].trim() !== "" ? (record["body"] as string) : undefined;
  const createdAt = typeof record["createdAt"] === "string" ? record["createdAt"] : undefined;
  const updatedAt = typeof record["updatedAt"] === "string" ? record["updatedAt"] : undefined;
  const url = typeof record["url"] === "string" ? record["url"] : undefined;
  const authorRaw = record["author"];
  const author =
    authorRaw !== null && typeof authorRaw === "object" && typeof (authorRaw as Record<string, unknown>)["login"] === "string"
      ? String((authorRaw as Record<string, unknown>)["login"])
      : typeof authorRaw === "string"
        ? authorRaw
        : undefined;
  const labelsRaw = record["labels"];
  const labels: string[] = [];
  if (Array.isArray(labelsRaw)) {
    for (const entry of labelsRaw) {
      if (typeof entry === "string") labels.push(entry);
      else if (entry !== null && typeof entry === "object" && typeof (entry as Record<string, unknown>)["name"] === "string") {
        labels.push(String((entry as Record<string, unknown>)["name"]));
      }
    }
  }
  return {
    id: String(number),
    type,
    title,
    ...(body === undefined ? {} : { body }),
    state: stateFromGh(record["state"]),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(url === undefined ? {} : { url }),
    ...(author === undefined ? {} : { author }),
    labels,
    paths: [],
  };
}

export interface GhAdapterOptions {
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  /** Binary name; fixed to `gh` unless the host supplies its structured CLI. */
  readonly command?: string;
}

const REF_RE = /^(issue|pull-request|pr):(\d{1,9})$/;

export function createGhStructuredAdapter(runner: CommandRunner, options: GhAdapterOptions = {}): StructuredActivityProvider {
  const command = options.command ?? "gh";
  const timeoutMs =
    options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs >= 1
      ? Math.min(Math.floor(options.timeoutMs), 60_000)
      : 15_000;
  const maxOutputBytes =
    options.maxOutputBytes !== undefined && Number.isInteger(options.maxOutputBytes) && options.maxOutputBytes >= 1
      ? Math.min(options.maxOutputBytes, 8 * 1024 * 1024)
      : 2 * 1024 * 1024;

  async function runJson(args: readonly string[], workdir: string, signal?: AbortSignal) {
    const result = await runner.run(command, {
      args: [...args],
      cwd: workdir,
      timeoutMs,
      maxOutputBytes,
      env: { ...COMMIT_INDEX_ENV, GH_PROMPT_DISABLED: "1" },
      signal,
    });
    if (result.cancelled) return { ok: false as const, detail: "cancelled" };
    if (result.timedOut) return { ok: false as const, detail: `${command} timed out after ${timeoutMs}ms` };
    if (result.spawnErrorCode !== undefined) {
      return { ok: false as const, detail: `${command} could not be started (${result.spawnErrorCode})` };
    }
    if (result.exitCode !== 0) {
      const firstLine = (result.stderr.trim().split("\n")[0] ?? "").slice(0, 300);
      return { ok: false as const, detail: firstLine || `${command} exited with code ${result.exitCode}` };
    }
    try {
      return { ok: true as const, value: JSON.parse(result.stdout) as unknown };
    } catch {
      return { ok: false as const, detail: "malformed structured output: not valid JSON" };
    }
  }

  return {
    async search(args) {
      if (args.types.length === 0) return { status: "invalid", detail: "no structured types requested" };
      const items: StructuredActivityItem[] = [];
      const limits: string[] = [];
      for (const type of args.types) {
        const verb = type === "issue" ? "issue" : "pr";
        const argv = [verb, "list", "--json", GH_JSON_FIELDS, "--limit", String(Math.max(1, Math.min(args.limit, 100)))];
        if (args.query !== undefined && args.query.trim() !== "") {
          argv.push("--search", args.query);
        }
        const outcome = await runJson(argv, args.workdir, args.signal);
        if (!outcome.ok) {
          return { status: "unavailable", detail: `${type} adapter unavailable: ${outcome.detail}` };
        }
        if (!Array.isArray(outcome.value)) {
          return { status: "unavailable", detail: `malformed structured output: ${type} list is not a JSON array` };
        }
        let malformed = 0;
        for (const raw of outcome.value) {
          const item = parseGhItem(raw, type);
          if (item === undefined) malformed += 1;
          else items.push(item);
        }
        if (malformed > 0) limits.push(`malformed-records:${malformed}`);
      }
      return { status: "ok", items, limits };
    },

    async get(ref, args) {
      const match = REF_RE.exec(ref);
      if (match === null) return { status: "invalid", detail: `malformed structured ref: ${JSON.stringify(ref)}` };
      const kind = (match[1] as string) === "issue" ? "issue" : "pull-request";
      const verb = kind === "issue" ? "issue" : "pr";
      const outcome = await runJson([verb, "view", match[2] as string, "--json", GH_JSON_FIELDS], args.workdir, args.signal);
      if (!outcome.ok) {
        if (/not found|could not find|HTTP 404/i.test(outcome.detail)) {
          return { status: "not-found", detail: `${kind}:${match[2]} not found (${outcome.detail})` };
        }
        return { status: "unavailable", detail: `${kind} adapter unavailable: ${outcome.detail}` };
      }
      const item = parseGhItem(outcome.value, kind);
      if (item === undefined) return { status: "unavailable", detail: "malformed structured output: unrecognized item record" };
      return { status: "ok", item };
    },
  };
}
