/**
 * Bounded knowledge discovery (TECHNICAL_SPEC §3.2, ADR-0011).
 *
 * Discovery returns candidate locations only. It walks the authorized read roots, never leaves
 * one, never follows a symbolic link and never reads more than a bounded probe of a file. It
 * applies the ignore policy in `policy.ts`, keeps the order deterministic by codepoint path, and
 * reports every bound it hit instead of returning a silently short list.
 */

import { lstat, open, readdir } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";

import type {
  DenialReason,
  EvidenceResult,
  Outcome,
  ResourceCandidate,
  ResourceQuery,
} from "../../../contracts/evidence.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import { resolveReadablePath } from "../../workspace/scope.ts";
import { classifyByPath, classifyKnowledgePath, isForeignPath } from "./classify.ts";
import type { KnowledgeLimits } from "./limits.ts";
import { comparePaths, isIgnoredDirectory, isIneligibleEntry } from "./policy.ts";

type KnowledgeCandidates = Outcome<EvidenceResult<ResourceCandidate>>;

interface Start {
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly explicit: boolean;
}

interface Pending {
  readonly absolutePath: string;
  readonly depth: number;
  readonly relativePath: string;
}

function resultOf(
  items: readonly ResourceCandidate[],
  completeness: EvidenceResult<ResourceCandidate>["completeness"],
  unresolved: string[],
  limits: string[],
): EvidenceResult<ResourceCandidate> {
  return { items, completeness, unresolved, limits };
}

/** A bounded prefix read; the provider never loads a whole file to classify it. */
async function readProbe(absolutePath: string, maxBytes: number): Promise<string | undefined> {
  try {
    const handle = await open(absolutePath, "r");
    try {
      const buffer = Buffer.alloc(maxBytes);
      const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

/** Workspace-relative when the read root is inside it; otherwise relative to the read root. */
function relativeToWorkspace(ctx: RequestContext, absolutePath: string, readRoot: string): string {
  const candidate = relative(ctx.workspace.root, absolutePath).split("\\").join("/");
  if (candidate === "") {
    return ".";
  }
  if (!candidate.startsWith("..") && !isAbsolute(candidate)) {
    return candidate;
  }
  return relative(readRoot, absolutePath).split("\\").join("/");
}

function matchesTerms(relativePath: string, probe: string, terms: readonly string[]): boolean {
  const haystacks = [relativePath.toLowerCase(), probe.toLowerCase()];
  return terms.every((term) => haystacks.some((haystack) => haystack.includes(term.toLowerCase())));
}

export async function discoverResources(
  ctx: RequestContext,
  query: ResourceQuery,
  limits: KnowledgeLimits,
): Promise<KnowledgeCandidates> {
  if (ctx.signal.aborted) {
    return { status: "cancelled" };
  }
  const scope = ctx.authorizedScope;
  if (scope.readRoots.length === 0) {
    return {
      status: "denied",
      reason: "unknown-scope",
      detail: "no authorized read roots for this call",
    };
  }

  const startedAt = Date.now();
  const unresolved: string[] = [];
  const limitList: string[] = [];
  const candidates = new Map<string, ResourceCandidate>();
  let skipRemaining = false;
  let denial: { readonly reason: DenialReason; readonly detail: string } | undefined;
  let scanned = 0;
  let truncatedTermProbes = 0;

  const readRoots: string[] = [];
  for (const readRoot of scope.readRoots) {
    const guarded = await resolveReadablePath(scope, ctx.workspace, readRoot);
    if (guarded.status === "allowed") {
      readRoots.push(guarded.realPath);
    } else {
      denial ??= guarded;
      unresolved.push(`${readRoot}: ${guarded.reason}`);
    }
  }
  if (readRoots.length === 0) {
    return {
      status: "denied",
      reason: denial?.reason ?? "unknown-scope",
      detail: denial?.detail ?? "no authorized read root could be resolved",
    };
  }

  const starts: Start[] = [];
  if (query.paths !== undefined && query.paths.length > 0) {
    for (const requested of query.paths) {
      const guarded = await resolveReadablePath(scope, ctx.workspace, requested);
      if (guarded.status === "denied") {
        denial ??= guarded;
        unresolved.push(`${requested}: ${guarded.reason}`);
        continue;
      }
      starts.push({
        absolutePath: guarded.realPath,
        relativePath: relativeToWorkspace(ctx, guarded.realPath, guarded.readRoot),
        explicit: true,
      });
    }
    if (starts.length === 0) {
      return {
        status: "denied",
        reason: denial?.reason ?? "outside-scope",
        detail: denial?.detail ?? "no requested path is readable",
      };
    }
  } else {
    for (const readRoot of readRoots) {
      starts.push({ absolutePath: readRoot, relativePath: "", explicit: false });
    }
  }

  const pending: Pending[] = [];

  const maxCandidates = query.maxCandidates ?? limits.maxCandidates;
  const terms = query.terms;
  const kinds = new Set(query.kinds);

  const consider = async (pending: Pending, explicit: boolean): Promise<void> => {
    const info = await lstat(pending.absolutePath).catch(() => undefined);
    if (info === undefined || !info.isFile()) {
      unresolved.push(`unreadable:${pending.relativePath}`);
      return;
    }
    if (info.size > limits.maxFileBytes) {
      unresolved.push(`oversized:${pending.relativePath}`);
      return;
    }
    let classification = classifyByPath(pending.relativePath);
    let probe: string | undefined;
    if (classification === undefined) {
      if (isForeignPath(pending.relativePath)) {
        return;
      }
      probe = await readProbe(pending.absolutePath, Math.min(limits.maxProbeBytes, Math.max(info.size, 1)));
      if (probe === undefined) {
        unresolved.push(`unreadable:${pending.relativePath}`);
        return;
      }
      classification = classifyKnowledgePath(pending.relativePath, probe);
      if (classification === undefined) {
        return;
      }
    }
    if (kinds.size > 0 && !kinds.has(classification.contentKind)) {
      return;
    }
    if (terms.length > 0) {
      probe ??= await readProbe(pending.absolutePath, Math.min(limits.maxProbeBytes, Math.max(info.size, 1)));
      const matched = matchesTerms(pending.relativePath, probe ?? "", terms);
      if (!matched) {
        if (info.size > limits.maxProbeBytes) {
          truncatedTermProbes += 1;
        }
        return;
      }
    }
    candidates.set(pending.relativePath, {
      relativePath: pending.relativePath,
      contentKind: classification.contentKind,
      sizeBytes: info.size,
      discoveredBy: explicit ? "explicit-path" : "filesystem",
    });
  };

  for (const start of starts) {
    const info = await lstat(start.absolutePath).catch(() => undefined);
    if (info === undefined) {
      unresolved.push(`unreadable:${start.relativePath || "."}`);
      continue;
    }
    if (info.isSymbolicLink()) {
      continue;
    }
    if (info.isFile()) {
      scanned += 1;
      await consider(
        { absolutePath: start.absolutePath, depth: 0, relativePath: start.relativePath },
        start.explicit,
      );
      continue;
    }
    if (info.isDirectory()) {
      pending.push({ absolutePath: start.absolutePath, depth: 0, relativePath: start.relativePath });
      continue;
    }
    unresolved.push(`not-a-regular-file:${start.relativePath || "."}`);
  }

  while (pending.length > 0 && !skipRemaining) {
    if (ctx.signal.aborted) {
      return { status: "cancelled" };
    }
    if (Date.now() - startedAt > ctx.deadlineMs) {
      return { status: "timeout", deadlineMs: ctx.deadlineMs };
    }
    const current = pending.shift();
    if (current === undefined) {
      continue;
    }
    let entries;
    try {
      entries = await readdir(current.absolutePath, { withFileTypes: true });
    } catch {
      unresolved.push(`unreadable:${current.relativePath || "."}`);
      continue;
    }
    entries.sort((left, right) => comparePaths(left.name, right.name));
    for (const entry of entries) {
      const relativePath =
        current.relativePath === "" ? entry.name : `${current.relativePath}/${entry.name}`;
      scanned += 1;
      if (scanned > limits.maxScanEntries) {
        limitList.push(`max-scan-entries:${limits.maxScanEntries}`);
        skipRemaining = true;
        break;
      }
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        if (current.depth + 1 > limits.maxDepth) {
          limitList.push(`max-depth:${limits.maxDepth}`);
          continue;
        }
        if (isIgnoredDirectory(entry.name)) {
          continue;
        }
        pending.push({
          absolutePath: join(current.absolutePath, entry.name),
          depth: current.depth + 1,
          relativePath,
        });
        continue;
      }
      if (!entry.isFile() || isIneligibleEntry(entry.name)) {
        continue;
      }
      await consider(
        { absolutePath: join(current.absolutePath, entry.name), depth: current.depth + 1, relativePath },
        false,
      );
    }
  }

  if (ctx.signal.aborted) {
    return { status: "cancelled" };
  }

  if (truncatedTermProbes > 0) {
    limitList.push(`term-probe-truncated:${truncatedTermProbes}`);
  }

  const ordered = [...candidates.values()].sort((left, right) => comparePaths(left.relativePath, right.relativePath));
  const bounded = ordered.slice(0, maxCandidates);
  if (ordered.length > maxCandidates) {
    limitList.push(`max-candidates:${maxCandidates}`);
  }

  if (bounded.length === 0) {
    if (starts.length > 0 && starts.every((start) => start.explicit) && denial !== undefined) {
      return { status: "denied", reason: denial.reason, detail: denial.detail };
    }
    return {
      status: "no-matches",
      value: resultOf([], "complete-within-scope", unresolved, limitList),
    };
  }

  if (limitList.length > 0) {
    return {
      status: "partial",
      value: resultOf(bounded, "partial", unresolved, limitList),
      limits: limitList,
    };
  }
  return { status: "ok", value: resultOf(bounded, "complete-within-scope", unresolved, []) };
}
