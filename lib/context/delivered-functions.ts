/**
 * Session-scoped registry of complete source blocks already delivered to the agent (S9–S10).
 *
 * `search` records a whole symbol/function block only when its snippet showed the block's
 * complete `[startLine, endLine]` range, uncropped. `read` may then skip re-delivering that
 * exact block — and only that whole block — when the current bytes at the range still hash to
 * the recorded fingerprint. Nothing here is persisted and there is no cross-session singleton:
 * the composition creates one instance per session and injects it into the tools it wires.
 *
 * Visibility is session state, so it dies with the session's context: the composition must call
 * `clearAll()` (or the scoped `clear`) when the context is compacted, the session restarts, or
 * visibility otherwise becomes uncertain. Until it does, the fingerprint check in `read` keeps a
 * stale entry from ever eliding changed bytes, but only clearing honours the case where the
 * model has genuinely lost the lines. Pure in-memory logic: no clock, no I/O.
 */

import { createHash } from "node:crypto";
import { resolve as resolvePath } from "node:path";

/** One complete block delivered in full: its file lines and the hash of exactly those lines. */
export interface DeliveredBlock {
  readonly startLine: number;
  readonly endLine: number;
  readonly symbol?: string;
  readonly fingerprint: string;
  /** T8: the shared evidence id when this block was also mirrored into the evidence registry. */
  readonly evidenceId?: string;
  /** F15: generation the producing operation started in; stale generations are dropped on record. */
  readonly generation?: number;
}

/** The session registry `search` writes and `read` consults; one instance per session. */
export interface DeliveredFunctions {
  /** Records (or replaces, for the same range) a block delivered in full for one file. */
  record(workspaceRoot: string, relativePath: string, block: DeliveredBlock): void;
  /** The blocks recorded for one file, startLine order; empty when visibility is unknown. */
  lookup(workspaceRoot: string, relativePath: string): readonly DeliveredBlock[];
  /**
   * Drops recorded blocks: one file when both arguments are given, one workspace when only the
   * root is, and everything when neither is. Call this on compaction / session restart.
   */
  clear(workspaceRoot?: string, relativePath?: string): void;
  /** Drops every recorded block; the compaction/session-restart invalidation hook. */
  clearAll(): void;
  /** F15: current context generation; advanced by `clearAll()`/`advanceGeneration()`. */
  generation(): number;
  /** F15: voids in-flight writes that captured an earlier generation. */
  advanceGeneration(): number;
}

/**
 * Splits delivered source text into its lines, the way the source readers count them: a trailing
 * newline terminates the last line, it does not add an empty one.
 */
export function splitDeliveredLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const lines = text.split("\n");
  if (text.endsWith("\n")) {
    lines.pop();
  }
  return lines;
}

/**
 * The fingerprint of exactly these delivered lines: sha256 over the lines joined with `\n`, the
 * same bytes whether the lines came from a search snippet or from the file itself (`\r` of a
 * CRLF line stays inside its line, so CRLF files fingerprint distinctly and consistently).
 */
export function fingerprintDeliveredLines(lines: readonly string[]): string {
  return createHash("sha256").update(lines.join("\n"), "utf8").digest("hex");
}

/** Snippets and file reads address paths differently (`a/b.ts` vs `./a/b.ts`); one key shape. */
function fileKey(workspaceRoot: string, relativePath: string): string {
  const root = resolvePath(workspaceRoot);
  let path = relativePath.replace(/\\/g, "/");
  while (path.startsWith("./")) {
    path = path.slice(2);
  }
  return `${root}\n${path}`;
}

/** Session caps mirror the sibling evidence/snapshot caches so long sessions cannot grow without bound. */
const MAX_DELIVERED_FILES = 512;
const MAX_BLOCKS_PER_FILE = 512;

export function createDeliveredFunctions(): DeliveredFunctions {
  const byFile = new Map<string, DeliveredBlock[]>();
  let generation = 0;

  return {
    record(workspaceRoot, relativePath, block) {
      if (block.generation !== undefined && block.generation !== generation) return; // late write (F15)
      if (!(block.startLine >= 1 && block.endLine >= block.startLine) || block.fingerprint.length === 0) {
        return;
      }
      const key = fileKey(workspaceRoot, relativePath);
      const kept = (byFile.get(key) ?? []).filter(
        (existing) => !(existing.startLine === block.startLine && existing.endLine === block.endLine),
      );
      kept.push({ ...block });
      kept.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
      // FIFO eviction: refresh the touched file's insertion order, then bound the file map and per-file blocks.
      byFile.delete(key);
      byFile.set(key, kept.length > MAX_BLOCKS_PER_FILE ? kept.slice(-MAX_BLOCKS_PER_FILE) : kept);
      while (byFile.size > MAX_DELIVERED_FILES) {
        const oldest = byFile.keys().next().value;
        if (oldest === undefined) break;
        byFile.delete(oldest);
      }
    },

    lookup(workspaceRoot, relativePath) {
      return (byFile.get(fileKey(workspaceRoot, relativePath)) ?? []).map((block) => ({ ...block }));
    },

    clear(workspaceRoot, relativePath) {
      if (workspaceRoot === undefined) {
        byFile.clear();
        return;
      }
      if (relativePath === undefined) {
        const prefix = `${resolvePath(workspaceRoot)}\n`;
        for (const key of [...byFile.keys()]) {
          if (key.startsWith(prefix)) {
            byFile.delete(key);
          }
        }
        return;
      }
      byFile.delete(fileKey(workspaceRoot, relativePath));
    },

    clearAll() {
      byFile.clear();
      generation += 1; // compact/tree/session-change voids late writes (F15)
    },

    generation() {
      return generation;
    },

    advanceGeneration() {
      generation += 1;
      return generation;
    },
  };
}
