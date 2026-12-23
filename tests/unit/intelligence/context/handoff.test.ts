import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";

import {
  createBuiltInRereadRetriever,
  createHandoffBundle,
  handoffBundleKey,
  renderHandoffBundle,
  verifyHandoffBundle,
  type HandoffBundle,
  type HandoffSpan,
} from "../../../../lib/intelligence/context/handoff.ts";
import { gitFingerprint } from "../../../../lib/intelligence/context/project-wiring.ts";
import { createCommandRunner } from "../../../../lib/providers/exec.ts";
import { sha256Hex } from "../../../../lib/storage/hash.ts";
import { resolveWorkspaceIdentity } from "../../../../lib/workspace/identity.ts";

const execFileAsync = promisify(execFile);

const span: HandoffSpan = {
  relativePath: "src/main.go",
  language: "go",
  tier: "textual-partial",
  contentHash: "a".repeat(64),
  startLine: 1,
  endLine: 10,
};

function bundle(overrides: Partial<HandoffBundle> = {}): HandoffBundle {
  return {
    schemaVersion: 1,
    workspaceId: "ws-1",
    head: "head-1",
    dirtyFingerprint: "dirty-1",
    manifestRevision: 7,
    spans: [span],
    ...overrides,
  };
}

const current = {
  identity: { id: "ws-1", root: "/repo", head: "head-1" },
  revision: { head: "head-1", dirtyFingerprint: "dirty-1", manifestRevision: 7 },
};

describe("handoff bundle (slice 7)", () => {
  it("preserves language/tier labels exactly and never upgrades textual-partial", () => {
    const created = createHandoffBundle({
      identity: current.identity,
      revision: current.revision,
      spans: [span, { relativePath: "src/a.py", language: "python", tier: "verified-syntax" }],
    });
    assert.equal(created.spans[0]?.tier, "textual-partial");
    assert.equal(created.spans[0]?.language, "go");
    assert.equal(created.spans[1]?.tier, "verified-syntax");
    const rendered = renderHandoffBundle(created);
    assert.match(rendered, /textual-partial/);
    assert.match(rendered, /go/);
  });

  it("refuses absolute/traversal paths and dedupes identical refs", () => {
    const created = createHandoffBundle({
      identity: current.identity,
      revision: current.revision,
      spans: [
        span,
        span,
        { relativePath: "../escape.ts", language: "typescript", tier: "verified-syntax" },
        { relativePath: "/abs.ts", language: "typescript", tier: "verified-syntax" },
      ],
    });
    assert.deepEqual(created.spans.map((s) => s.relativePath), ["src/main.go"]);
  });

  it("key is bound to worktree identity + HEAD/dirty revision", () => {
    const base = bundle();
    assert.notEqual(handoffBundleKey(base), handoffBundleKey(bundle({ dirtyFingerprint: "dirty-2" })));
    assert.notEqual(handoffBundleKey(base), handoffBundleKey(bundle({ head: "head-2" })));
    assert.notEqual(handoffBundleKey(base), handoffBundleKey(bundle({ workspaceId: "ws-2" })));
    assert.equal(handoffBundleKey(base), handoffBundleKey(bundle()));
  });

  it("accepted when identity, revision and content hash all re-verify", async () => {
    const outcome = await verifyHandoffBundle(bundle(), current, {
      readContentHash: async () => "a".repeat(64),
    });
    assert.equal(outcome.status, "accepted");
    assert.equal(outcome.action, "reuse");
    assert.equal(outcome.spans[0]?.tier, "textual-partial");
  });

  it("hashless span is never accepted as verified: withheld and re-retrieved (blocker 4)", async () => {
    const hashless: HandoffSpan = { relativePath: "src/main.go", language: "go", tier: "textual-partial", startLine: 1, endLine: 10 };
    const hashlessBundle = bundle({ spans: [hashless] });
    // With a content reader available, a hashless span still cannot verify.
    const noRetriever = await verifyHandoffBundle(hashlessBundle, current, {
      readContentHash: async () => "a".repeat(64),
    });
    assert.equal(noRetriever.status, "re-retrieve");
    assert.deepEqual(noRetriever.spans, []);
    assert.equal(noRetriever.stale[0]?.relativePath, "src/main.go");
    assert.equal(noRetriever.stale[0]?.tier, "textual-partial", "label preserved on the withheld span");
    // With a retriever, fresh spans replace it; sender span never reused as verified.
    const fresh: HandoffSpan = { ...hashless, contentHash: "f".repeat(64) };
    const withRetriever = await verifyHandoffBundle(hashlessBundle, current, {
      readContentHash: async () => "a".repeat(64),
      retrieve: async () => [fresh],
    });
    assert.equal(withRetriever.status, "re-retrieve");
    assert.deepEqual(withRetriever.spans.map((s) => s.contentHash), ["f".repeat(64)]);
    assert.equal(withRetriever.spans[0]?.tier, "textual-partial", "labels never upgraded");
    // No reader at all: matching revision alone must not accept a hashless span.
    const noReader = await verifyHandoffBundle(hashlessBundle, current);
    assert.notEqual(noReader.status, "accepted");
    assert.equal(noReader.status, "re-retrieve");
    assert.deepEqual(noReader.spans, []);
    // Mixed: verified hashed span is reused (partial), hashless withheld.
    const mixed = await verifyHandoffBundle(bundle({ spans: [span, hashless] }), current, {
      readContentHash: async () => "a".repeat(64),
    });
    assert.equal(mixed.status, "partial");
    assert.deepEqual(mixed.spans.map((s) => s.contentHash), ["a".repeat(64)]);
    assert.equal(mixed.stale[0]?.contentHash, undefined);
  });

  it("re-retrieval reasons distinguish revision mismatch, unverified spans, and mixed causes", async () => {
    const hashless: HandoffSpan = { relativePath: "src/main.go", language: "go", tier: "textual-partial", startLine: 1, endLine: 10 };
    const fresh: HandoffSpan = { ...hashless, contentHash: "f".repeat(64) };
    const retrieve = async () => [fresh];
    // Hashless span under a MATCHING revision: re-retrieved, but no revision-mismatch claim.
    const hashlessOutcome = await verifyHandoffBundle(bundle({ spans: [hashless] }), current, { retrieve });
    assert.equal(hashlessOutcome.status, "re-retrieve");
    assert.deepEqual(hashlessOutcome.reasons, ["content-mismatch"]);
    const hashlessHeader = renderHandoffBundle({ ...bundle(), spans: hashlessOutcome.spans }, 4096, { retrieved: true, reasons: hashlessOutcome.reasons }).split("\n")[0];
    assert.match(hashlessHeader ?? "", /re-retrieved in this worktree after sender spans could not be verified; sender spans withheld; labels preserved, never upgraded/);
    assert.doesNotMatch(hashlessHeader ?? "", /revision mismatch/);
    // True revision mismatch alone keeps the original wording.
    const revisionOutcome = await verifyHandoffBundle(bundle(), {
      identity: current.identity,
      revision: { head: "head-1", dirtyFingerprint: "dirty-2", manifestRevision: 7 },
    }, { retrieve });
    assert.deepEqual(revisionOutcome.reasons, ["revision-mismatch"]);
    const revisionHeader = renderHandoffBundle(bundle(), 4096, { retrieved: true, reasons: revisionOutcome.reasons }).split("\n")[0];
    assert.equal(revisionHeader, "Handoff (re-retrieved in this worktree after revision mismatch; sender spans withheld; labels preserved, never upgraded)");
    // Mixed: revision mismatch AND a hashless (unverifiable) sender span.
    const mixedOutcome = await verifyHandoffBundle(bundle({ spans: [hashless] }), {
      identity: current.identity,
      revision: { head: "head-1", dirtyFingerprint: "dirty-2", manifestRevision: 7 },
    }, { retrieve });
    assert.equal(mixedOutcome.status, "re-retrieve");
    assert.deepEqual(mixedOutcome.reasons, ["revision-mismatch", "content-mismatch"]);
    const mixedHeader = renderHandoffBundle({ ...bundle(), spans: mixedOutcome.spans }, 4096, { retrieved: true, reasons: mixedOutcome.reasons }).split("\n")[0];
    assert.match(mixedHeader ?? "", /revision mismatch and unverified sender spans/);
    assert.match(mixedHeader ?? "", /sender spans withheld; labels preserved, never upgraded/);
  });

  it("cross-worktree bundle is rejected outright: retriever is never consulted and no span is delivered", async () => {
    let retrieverCalls = 0;
    const outcome = await verifyHandoffBundle(bundle(), {
      identity: { id: "ws-other", root: "/other" },
      revision: { dirtyFingerprint: "dirty-9" },
    }, {
      retrieve: async (refs) => { retrieverCalls += 1; return refs.map((r) => ({ relativePath: r.relativePath, language: "go", tier: "textual-partial" as const })); },
    });
    assert.equal(outcome.status, "re-retrieve");
    assert.equal(outcome.action, "re-retrieve");
    assert.equal(outcome.reason, "cross-worktree");
    assert.equal(retrieverCalls, 0, "cross-worktree bundles are rejected, never re-retrieved from sender refs");
    assert.deepEqual(outcome.spans, []);
  });

  it("revision mismatch re-retrieves in this worktree: only fresh retriever spans deliver, labels never upgraded", async () => {
    const outcome = await verifyHandoffBundle(bundle(), {
      identity: current.identity,
      revision: { head: "head-1", dirtyFingerprint: "dirty-2", manifestRevision: 7 },
    }, {
      retrieve: async (refs) => refs.map((r) => ({ ...r, tier: "textual-partial" as const, contentHash: "f".repeat(64) })),
    });
    assert.equal(outcome.status, "re-retrieve");
    assert.equal(outcome.action, "re-retrieve");
    assert.equal(outcome.spans.length, 1);
    assert.equal(outcome.spans[0]?.contentHash, "f".repeat(64), "fresh retriever hash, not the sender's");
    assert.equal(outcome.spans[0]?.tier, "textual-partial", "receiver never upgrades the producer label");
    assert.equal(outcome.stale[0]?.contentHash, "a".repeat(64), "sender span is reported stale only");
  });

  it("stale HEAD/dirty revision re-retrieves instead of reusing", async () => {
    const outcome = await verifyHandoffBundle(bundle(), {
      identity: current.identity,
      revision: { head: "head-2", dirtyFingerprint: "dirty-1", manifestRevision: 7 },
    });
    assert.equal(outcome.status, "re-retrieve");
    assert.deepEqual(outcome.spans, []);
  });

  it("content-hash mismatch marks only that span stale (partial), labels kept", async () => {
    const two = bundle({
      spans: [span, { relativePath: "src/b.py", language: "python", tier: "verified-syntax", contentHash: "b".repeat(64) }],
    });
    const outcome = await verifyHandoffBundle(two, current, {
      readContentHash: async (path) => (path.endsWith(".go") ? "c".repeat(64) : "b".repeat(64)),
    });
    assert.equal(outcome.status, "partial");
    assert.deepEqual(outcome.spans.map((s) => s.relativePath), ["src/b.py"]);
    assert.equal(outcome.stale?.[0]?.relativePath, "src/main.go");
    assert.equal(outcome.stale?.[0]?.tier, "textual-partial");
  });

  it("built-in reread withholds a deleted symbol (never re-emits it as verified) and re-retrieves present ones fresh", async () => {
    const pyPath = "src/app.py";
    const receiverText = "def newGo():\n    return 2\n";
    const retrieve = createBuiltInRereadRetriever(async (rel) =>
      rel === pyPath ? new TextEncoder().encode(receiverText) : undefined,
    );
    const deleted: HandoffSpan = {
      relativePath: pyPath, language: "python", tier: "verified-syntax",
      contentHash: "a".repeat(64), startLine: 1, endLine: 2, symbol: "oldGo",
    };
    // Deleted symbol: withheld entirely — no fresh span, nothing stale-as-verified.
    assert.deepEqual(await retrieve([deleted], current), []);
    // Symbol still present after a dirty edit elsewhere: fresh span, current
    // whole-file hash, producer label preserved exactly (never upgraded).
    const keptText = "def kept():\n    return 99  # dirty edit\n";
    const retrieveKept = createBuiltInRereadRetriever(async () => new TextEncoder().encode(keptText));
    const fresh = await retrieveKept([{ ...deleted, symbol: "kept", tier: "textual-partial" }], current);
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0]?.symbol, "kept");
    assert.equal(fresh[0]?.tier, "textual-partial", "label preserved, never upgraded");
    assert.equal(fresh[0]?.contentHash, sha256Hex(new TextEncoder().encode(keptText)));
    // Range beyond EOF (file shrank) and a missing file are both withheld.
    assert.deepEqual(await retrieveKept([{ ...deleted, startLine: 50, endLine: 60 }], current), []);
    const retrieveMissing = createBuiltInRereadRetriever(async () => undefined);
    assert.deepEqual(await retrieveMissing([deleted], current), []);
    // Through verify: revision mismatch + built-in reread of a deleted symbol
    // resolves to an honest re-retrieve with no spans delivered.
    const outcome = await verifyHandoffBundle(bundle({ spans: [deleted] }), {
      identity: current.identity, revision: { dirtyFingerprint: "dirty-2" },
    }, { retrieve });
    assert.equal(outcome.status, "re-retrieve");
    assert.deepEqual(outcome.spans, []);
    assert.equal(outcome.stale[0]?.symbol, "oldGo");
  });

  it("Unicode rename: oldGo renamed to oldGoé is withheld under the old name; exact Unicode symbol still matches", async () => {
    const goPath = "src/main.go";
    const renamed = createBuiltInRereadRetriever(async () => new TextEncoder().encode("package main\nfunc oldGoé() {}\n"));
    const oldRef: HandoffSpan = {
      relativePath: goPath, language: "go", tier: "verified-syntax",
      contentHash: "a".repeat(64), startLine: 1, endLine: 2, symbol: "oldGo",
    };
    // `é` continues the identifier: `oldGo` is only a prefix of `oldGoé`, never a boundary match.
    assert.deepEqual(await renamed([oldRef], current), [], "renamed-to-Unicode-suffixed symbol must be withheld");
    // No-range form obeys the same Unicode boundary.
    const { startLine: _s, endLine: _e, ...noRange } = oldRef;
    assert.deepEqual(await renamed([noRange], current), []);
    // A preceding Unicode letter also continues the identifier (`éoldGo` ≠ `oldGo`).
    const prefixed = createBuiltInRereadRetriever(async () => new TextEncoder().encode("package main\nvar éoldGo = 1\n"));
    assert.deepEqual(await prefixed([oldRef], current), []);
    // The exact present symbol still re-emits fresh, label preserved, hash current.
    const keptText = "package main\nfunc oldGo() {}\n";
    const kept = createBuiltInRereadRetriever(async () => new TextEncoder().encode(keptText));
    const fresh = await kept([{ ...oldRef, symbol: "oldGoé", tier: "textual-partial" }], current);
    assert.equal(fresh.length, 0, "oldGoé is not present in the oldGo file");
    const freshKept = await kept([oldRef], current);
    assert.equal(freshKept.length, 1);
    assert.equal(freshKept[0]?.contentHash, sha256Hex(new TextEncoder().encode(keptText)));
    const renamedPresent = await renamed([{ ...oldRef, symbol: "oldGoé" }], current);
    assert.equal(renamedPresent.length, 1, "the exact Unicode symbol matches at a real boundary");
  });

  it("does not re-hash an old symbol inside a renamed Unicode identifier", async () => {
    const ref: HandoffSpan = {
      relativePath: "probe.ts", language: "typescript", tier: "verified-syntax",
      symbol: "oldGo", startLine: 1, endLine: 1,
    };
    const reread = createBuiltInRereadRetriever(async () => "function oldGo\u203f() {}\n");
    assert.deepEqual(await reread([ref], {
      identity: { id: "same-worktree", root: "/repo" },
      revision: { dirtyFingerprint: "new" },
    }), []);
  });

  it("built-in reread withholds a span whose realpath escapes the workspace root", async () => {
    const root = await mkdtemp(join(tmpdir(), "pci-handoff-symlink-"));
    try {
      const ws = join(root, "ws");
      const sibling = join(root, "sibling.py");
      const bytes = "def sibling_marker(): pass\n";
      const { mkdir } = await import("node:fs/promises");
      await mkdir(ws, { recursive: true });
      await writeFile(sibling, bytes);
      await symlink(sibling, join(ws, "module.py"));
      // A naive readInside that follows the symlink must not save the span:
      // the retriever itself enforces realpath containment under ws.
      const naiveReadInside = async (rel: string) => readFile(join(ws, rel));
      const retrieve = createBuiltInRereadRetriever(naiveReadInside, ws);
      const ref: HandoffSpan = { relativePath: "module.py", symbol: "sibling_marker", language: "python", tier: "textual-partial", startLine: 1, endLine: 1 };
      assert.deepEqual(await retrieve([ref], current), [], "symlink escaping the workspace root is withheld, never read");
      assert.equal(await readFile(sibling, "utf8"), bytes);
      // A symlinked file whose realpath stays inside the root may be read.
      await writeFile(join(ws, "inside.py"), "def inside_marker(): pass\n");
      await symlink(join(ws, "inside.py"), join(ws, "alias.py"));
      const inside = await retrieve([{ ...ref, relativePath: "alias.py", symbol: "inside_marker" }], current);
      assert.equal(inside.length, 1, "realpath inside the root is allowed");
      assert.equal(inside[0]?.tier, "textual-partial", "label preserved");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("works against a real temp git repo: identity + fingerprint key the bundle", async () => {
    // Real git is the honest fixture here; without it the test abstains with a clear skip.
    try {
      await execFileAsync("git", ["--version"]);
    } catch {
      return;
    }
    const root = await mkdtemp(join(tmpdir(), "pci-handoff-"));
    try {
      const git = (args: string[]) =>
        execFileAsync("git", args, { cwd: root, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
      await git(["init", "-q"]);
      await git(["config", "user.email", "t@example.test"]);
      await git(["config", "user.name", "t"]);
      await writeFile(join(root, "main.go"), "package main\n", "utf8");
      await git(["add", "."]);
      await git(["commit", "-qm", "one"]);
      const runner = createCommandRunner();
      const resolution = await resolveWorkspaceIdentity({ cwd: root, runner });
      assert.equal(resolution.status, "resolved");
      if (resolution.status !== "resolved") return;
      const fingerprint = await gitFingerprint(runner, { workspaceRoot: resolution.workspace.root });
      assert.ok(fingerprint !== undefined);
      const hash = sha256Hex(await readFile(join(root, "main.go")));
      const created = createHandoffBundle({
        identity: resolution.workspace,
        revision: { head: resolution.workspace.head, dirtyFingerprint: fingerprint },
        spans: [{ relativePath: "main.go", language: "go", tier: "textual-partial", contentHash: hash }],
      });
      const accepted = await verifyHandoffBundle(created, {
        identity: resolution.workspace,
        revision: { head: resolution.workspace.head, dirtyFingerprint: fingerprint },
      }, { readContentHash: async () => sha256Hex(await readFile(join(root, "main.go"))) });
      assert.equal(accepted.status, "accepted");

      // Dirty the tree: the same bundle must now re-retrieve, not reuse.
      await writeFile(join(root, "main.go"), "package main\n// changed\n", "utf8");
      const dirty1 = await gitFingerprint(runner, { workspaceRoot: resolution.workspace.root });
      // A second dirty edit under the same porcelain status must still move
      // the revision (content hash, not status text alone).
      await writeFile(join(root, "main.go"), "package main\n// changed again\n", "utf8");
      const dirty = (await gitFingerprint(runner, { workspaceRoot: resolution.workspace.root })) ?? "unknown";
      assert.ok(dirty1 !== undefined && dirty !== dirty1, "second dirty edit changes the dirty fingerprint");
      const stale = await verifyHandoffBundle(created, {
        identity: resolution.workspace,
        revision: { head: resolution.workspace.head, dirtyFingerprint: dirty },
      });
      assert.equal(stale.status, "re-retrieve");
      assert.deepEqual(stale.spans, []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
