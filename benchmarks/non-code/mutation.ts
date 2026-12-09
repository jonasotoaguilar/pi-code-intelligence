import {
  addWorktree,
  commitInCopy,
  deleteInCopy,
  materializeNonCodeFixture,
  removeCopyPath,
  renameInCopy,
  writeInCopy,
} from "./fixture.ts";
import type { Harness, MeasuredCall } from "./measure.ts";
import type { MutationCheck } from "./types.ts";

/**
 * Worktree-mutation checks (BENCHMARKS §10.1, fixture class `worktree mutation`).
 *
 * These are hard checks, not scores: an edit, a deletion and a rename between two calls must change
 * what the second call answers, and two worktrees holding different content at the same path must
 * each answer from their own bytes. Nothing here re-indexes or reuses a cached extraction: the
 * question is exactly whether the evidence is the current bytes. A failure is reported, never
 * repaired by the benchmark.
 */

export interface MutationOptions {
  /** Builds a harness for one temp copy; the caller owns closing it. */
  readonly createHarness: (root: string) => Promise<Harness>;
}

function bytesOf(call: MeasuredCall, file: string): string {
  return call.items
    .filter((item) => item.file === file)
    .map((item) => item.bytes)
    .join("\n");
}

function filesOf(call: MeasuredCall): string[] {
  return [...new Set(call.items.map((item) => item.file))];
}

const SIZE_QUERY = "response size limit documentation";
const TIMEOUT_QUERY = "gateway shutdown timeout setting";
const GRACE_QUERY = "rotation grace window documentation";

/** The check ids this module runs, so the corpus can prove the class is covered. */
export const MUTATION_CHECK_IDS = ["mut-edit-doc", "mut-delete-config", "mut-rename-doc", "mut-two-worktrees"] as const;

export async function runMutationChecks(options: MutationOptions): Promise<MutationCheck[]> {
  const checks: MutationCheck[] = [];

  // ---- edit -----------------------------------------------------------------
  {
    const copy = await materializeNonCodeFixture();
    const harness = await options.createHarness(copy.root);
    try {
      const before = await harness.measure(SIZE_QUERY, "auto", "mutation-edit-before");
      writeInCopy(copy.root, "docs/limits.md", copy.read("docs/limits.md").replace("4 MiB", "8 MiB"));
      const after = await harness.measure(SIZE_QUERY, "auto", "mutation-edit-after");
      const beforeBytes = bytesOf(before, "docs/limits.md");
      const afterBytes = bytesOf(after, "docs/limits.md");
      const passed = beforeBytes.includes("4 MiB") && afterBytes.includes("8 MiB") && !afterBytes.includes("4 MiB");
      checks.push({
        id: "mut-edit-doc",
        query: SIZE_QUERY,
        content: "auto",
        mutation: "docs/limits.md: replaced 4 MiB with 8 MiB between the two calls",
        passed,
        detail: `before answered 4 MiB: ${String(beforeBytes.includes("4 MiB"))}; after answered 8 MiB: ${String(
          afterBytes.includes("8 MiB"),
        )}; after still answered 4 MiB: ${String(afterBytes.includes("4 MiB"))}`,
      });
    } finally {
      await harness.close();
      copy.cleanup();
    }
  }

  // ---- delete ---------------------------------------------------------------
  {
    const copy = await materializeNonCodeFixture();
    const harness = await options.createHarness(copy.root);
    try {
      const before = await harness.measure(TIMEOUT_QUERY, "auto", "mutation-delete-before");
      deleteInCopy(copy.root, "config/gateway.json");
      const after = await harness.measure(TIMEOUT_QUERY, "auto", "mutation-delete-after");
      const beforeFiles = filesOf(before);
      const afterFiles = filesOf(after);
      const passed = beforeFiles.includes("config/gateway.json") && !afterFiles.includes("config/gateway.json");
      checks.push({
        id: "mut-delete-config",
        query: TIMEOUT_QUERY,
        content: "auto",
        mutation: "config/gateway.json deleted between the two calls",
        passed,
        detail: `before named config/gateway.json: ${String(beforeFiles.includes("config/gateway.json"))}; after named it: ${String(
          afterFiles.includes("config/gateway.json"),
        )}; after files: ${afterFiles.join(", ") || "(none)"}`,
      });
    } finally {
      await harness.close();
      copy.cleanup();
    }
  }

  // ---- rename ---------------------------------------------------------------
  {
    const copy = await materializeNonCodeFixture();
    const harness = await options.createHarness(copy.root);
    try {
      const before = await harness.measure(GRACE_QUERY, "auto", "mutation-rename-before");
      renameInCopy(copy.root, "docs/quickstart.md", "docs/quickstart-v2.md");
      const after = await harness.measure(GRACE_QUERY, "auto", "mutation-rename-after");
      const beforeFiles = filesOf(before);
      const afterFiles = filesOf(after);
      const passed =
        beforeFiles.includes("docs/quickstart.md") &&
        !afterFiles.includes("docs/quickstart.md") &&
        afterFiles.includes("docs/quickstart-v2.md");
      checks.push({
        id: "mut-rename-doc",
        query: GRACE_QUERY,
        content: "auto",
        mutation: "docs/quickstart.md renamed to docs/quickstart-v2.md between the two calls",
        passed,
        detail: `before named docs/quickstart.md: ${String(beforeFiles.includes("docs/quickstart.md"))}; after named the old path: ${String(
          afterFiles.includes("docs/quickstart.md"),
        )}; after named the new path: ${String(afterFiles.includes("docs/quickstart-v2.md"))}`,
      });
    } finally {
      await harness.close();
      copy.cleanup();
    }
  }

  // ---- two worktrees, different content at the same path ---------------------
  {
    const first = await materializeNonCodeFixture();
    let second: string | undefined;
    let firstHarness: Harness | undefined;
    let secondHarness: Harness | undefined;
    try {
      second = await addWorktree(first, "bench-second");
      writeInCopy(second, "docs/limits.md", first.read("docs/limits.md").replace("4 MiB", "8 MiB"));
      await commitInCopy(second, "fixture: second worktree limit");
      firstHarness = await options.createHarness(first.root);
      secondHarness = await options.createHarness(second);
      const firstCall = await firstHarness.measure(SIZE_QUERY, "auto", "mutation-worktree-first");
      const secondCall = await secondHarness.measure(SIZE_QUERY, "auto", "mutation-worktree-second");
      const firstBytes = bytesOf(firstCall, "docs/limits.md");
      const secondBytes = bytesOf(secondCall, "docs/limits.md");
      const passed = firstBytes.includes("4 MiB") && secondBytes.includes("8 MiB") && !secondBytes.includes("4 MiB");
      checks.push({
        id: "mut-two-worktrees",
        query: SIZE_QUERY,
        content: "auto",
        mutation: "a second worktree holds docs/limits.md with 8 MiB while the first holds 4 MiB",
        passed,
        detail: `first worktree answered 4 MiB: ${String(firstBytes.includes("4 MiB"))}; second worktree answered 8 MiB: ${String(
          secondBytes.includes("8 MiB"),
        )}`,
      });
    } catch (error) {
      checks.push({
        id: "mut-two-worktrees",
        query: SIZE_QUERY,
        content: "auto",
        mutation: "a second worktree holds docs/limits.md with 8 MiB while the first holds 4 MiB",
        passed: false,
        detail: `the check could not run: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      if (firstHarness !== undefined) {
        await firstHarness.close();
      }
      if (secondHarness !== undefined) {
        await secondHarness.close();
      }
      if (second !== undefined) {
        removeCopyPath(second);
      }
      first.cleanup();
    }
  }

  return checks;
}
