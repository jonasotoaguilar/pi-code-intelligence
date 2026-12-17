/**
 * CodeGraph CLI compatibility gate (S3).
 *
 * The running CLI version is the `version` field of `status --json`; it decides
 * compatibility, never the index's `builtWithVersion`. Only open/doctor may probe
 * `--version` when status omits a version, and an old, invalid or unknown running
 * version can never trigger init or sync mutations.
 */

import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { createCodegraphProvider } from "../../../lib/providers/codegraph.ts";
import { CODEGRAPH_STORE_ENV } from "../../../lib/workspace/codegraph-store.ts";
import {
  commandResult,
  contextFor as unitContextFor,
  makeTempTree,
  scriptedRunner,
  type ScriptedRunner,
} from "../workspace/support.ts";

const versionStoreRoot = mkdtempSync(join(tmpdir(), "pi-cg-version-store-"));
const previousStore = process.env[CODEGRAPH_STORE_ENV];
process.env[CODEGRAPH_STORE_ENV] = versionStoreRoot;
after(() => {
  if (previousStore === undefined) {
    delete process.env[CODEGRAPH_STORE_ENV];
  } else {
    process.env[CODEGRAPH_STORE_ENV] = previousStore;
  }
  rmSync(versionStoreRoot, { recursive: true, force: true });
});

interface PayloadOptions {
  initialized?: boolean;
  version?: string | null;
  projectPath?: string | null;
  builtWithVersion?: string;
  reindexRecommended?: boolean;
  pending?: { added: number; modified: number; removed: number };
  state?: string;
}

function statusPayload(root: string, options: PayloadOptions = {}): string {
  const initialized = options.initialized ?? true;
  const version = options.version === undefined ? "1.6.5" : options.version;
  const projectPath = options.projectPath === undefined ? root : options.projectPath;
  const payload: Record<string, unknown> = {
    initialized,
    ...(version === null ? {} : { version }),
    ...(projectPath === null ? {} : { projectPath }),
    lastIndexed: initialized ? "2026-01-01T00:00:00.000Z" : null,
  };
  if (initialized) {
    payload["fileCount"] = 1;
    payload["nodeCount"] = 1;
    payload["edgeCount"] = 0;
    payload["languages"] = ["typescript"];
    payload["pendingChanges"] = options.pending ?? { added: 0, modified: 0, removed: 0 };
    payload["rebuildInProgress"] = false;
    payload["index"] = {
      builtWithVersion: options.builtWithVersion ?? "1.6.5",
      state: options.state ?? "complete",
      reindexRecommended: options.reindexRecommended ?? false,
      filesWithParseErrors: 0,
      filesNeedingReindex: 0,
    };
  }
  return JSON.stringify(payload);
}

function contextFor(root: string) {
  return unitContextFor(root);
}

type Answer = () => ReturnType<typeof commandResult>;

function runnerWith(answers: Record<string, Answer>): ScriptedRunner {
  return scriptedRunner((_command, request) => {
    const verb = request.args[0] ?? "";
    const answer = answers[verb];
    if (answer === undefined) {
      throw new Error(`unexpected codegraph call: ${request.args.join(" ")}`);
    }
    return answer();
  });
}

function verbs(runner: ScriptedRunner): Array<string | undefined> {
  return runner.calls.map((call) => call.request.args[0]);
}

test("minimum, preferred and newer running CLI versions are supported without a version probe", async () => {
  for (const version of ["1.6.5", "1.6.7", "1.6.8", "2.0.0"]) {
    const tree = makeTempTree();
    try {
      mkdirSync(join(tree.root, ".codegraph"), { recursive: true });
      const runner = runnerWith({
        status: () => commandResult({ stdout: statusPayload(tree.root, { version, builtWithVersion: "1.5.0" }) }),
      });
      const opened = await createCodegraphProvider({ runner }).open(contextFor(tree.root));
      assert.equal(opened.status, "ready", `${version}: ${JSON.stringify(opened)}`);
      assert.ok(opened.status === "ready");
      assert.equal(opened.cliVersion, version);
      assert.equal(opened.minimumVersion, "1.6.5");
      assert.equal(opened.testedVersion, "1.6.7");
      assert.equal(opened.index.cliVersion, version);
      assert.equal(opened.index.indexVersion, "1.5.0");
      assert.deepEqual(verbs(runner), ["status"], `no extra --version spawn for ${version}`);
    } finally {
      tree.cleanup();
    }
  }
});

test("an old running CLI is refused and cannot disguise itself with a newer index builder version", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", "export function report(): number {\n  return 1;\n}\n");
    mkdirSync(join(tree.root, ".codegraph"), { recursive: true });
    const indexFile = join(tree.root, ".codegraph", "index.db");
    writeFileSync(indexFile, "stored-index-bytes");
    const before = readFileSync(indexFile, "utf8");
    const runner = runnerWith({
      status: () =>
        commandResult({
          stdout: statusPayload(tree.root, {
            version: "1.6.4",
            builtWithVersion: "1.6.7",
            pending: { added: 0, modified: 1, removed: 0 },
            state: "complete",
          }),
        }),
    });
    const provider = createCodegraphProvider({ runner, allowLazyIndex: true, syncBeforeQuery: true });
    const ctx = contextFor(tree.root);

    const opened = await provider.open(ctx);
    assert.equal(opened.status, "unavailable", JSON.stringify(opened));
    assert.ok(opened.status === "unavailable");
    assert.match(opened.detail, /1\.6\.4/);
    assert.match(opened.detail, /1\.6\.5/);
    assert.match(opened.detail, /codegraph upgrade/);
    assert.equal(opened.cliVersion, "1.6.4");

    const status = await provider.status(ctx);
    assert.equal(status.status, "unsupported", JSON.stringify(status));
    assert.ok(status.status === "unsupported");
    assert.match(status.detail, /1\.6\.4/);
    assert.match(status.detail, /1\.6\.5/);
    assert.match(status.detail, /codegraph upgrade/);

    const search = await provider.search(ctx, { term: "report" });
    assert.equal(search.status, "unsupported", JSON.stringify(search));
    assert.ok(search.status === "unsupported");
    assert.match(search.detail, /1\.6\.4/);

    const sync = await provider.synchronize(ctx);
    assert.equal(sync.status, "unsupported", JSON.stringify(sync));
    assert.ok(sync.status === "unsupported");

    assert.deepEqual(verbs(runner), ["status", "status", "status", "status"]);
    assert.equal(existsSync(indexFile), true);
    assert.equal(readFileSync(indexFile, "utf8"), before, "stored index bytes stay unchanged");
  } finally {
    tree.cleanup();
  }
});

test("an unparseable running CLI version is refused without a version probe or mutation", async () => {
  const tree = makeTempTree();
  try {
    mkdirSync(join(tree.root, ".codegraph"), { recursive: true });
    const runner = runnerWith({
      status: () =>
        commandResult({
          stdout: statusPayload(tree.root, { version: "not-a-version", builtWithVersion: "1.6.7" }),
        }),
    });
    const provider = createCodegraphProvider({ runner, allowLazyIndex: true });
    const opened = await provider.open(contextFor(tree.root));
    assert.equal(opened.status, "unavailable", JSON.stringify(opened));
    assert.ok(opened.status === "unavailable");
    assert.match(opened.detail, /not-a-version/);
    assert.match(opened.detail, /1\.6\.5/);
    assert.match(opened.detail, /codegraph upgrade/);
    assert.equal(opened.cliVersion, "not-a-version");
    assert.deepEqual(verbs(runner), ["status"]);
  } finally {
    tree.cleanup();
  }
});

test("open probes --version only when status omits the running version", async () => {
  const tree = makeTempTree();
  try {
    mkdirSync(join(tree.root, ".codegraph"), { recursive: true });
    const runner = runnerWith({
      status: () => commandResult({ stdout: statusPayload(tree.root, { version: null }) }),
      "--version": () => commandResult({ stdout: "1.6.6\n" }),
    });
    const opened = await createCodegraphProvider({ runner }).open(contextFor(tree.root));
    assert.equal(opened.status, "ready", JSON.stringify(opened));
    assert.ok(opened.status === "ready");
    assert.equal(opened.cliVersion, "1.6.6");
    assert.equal(opened.minimumVersion, "1.6.5");
    assert.equal(opened.testedVersion, "1.6.7");
    assert.deepEqual(verbs(runner), ["status", "--version"]);
  } finally {
    tree.cleanup();
  }
});

test("the --version fallback rejects old and invalid probes before any init", async () => {
  for (const [probe, pattern] of [
    ["1.6.4\n", /1\.6\.4/],
    ["garbage\n", /unparseable|invalid/i],
  ] as const) {
    const tree = makeTempTree();
    try {
      const runner = runnerWith({
        status: () => commandResult({ stdout: statusPayload(tree.root, { initialized: false, version: null }) }),
        "--version": () => commandResult({ stdout: probe }),
      });
      const provider = createCodegraphProvider({ runner, allowLazyIndex: true });
      const opened = await provider.open(contextFor(tree.root));
      assert.equal(opened.status, "unavailable", JSON.stringify(opened));
      assert.ok(opened.status === "unavailable");
      assert.match(opened.detail, pattern);
      assert.match(opened.detail, /1\.6\.5/);
      assert.match(opened.detail, /codegraph upgrade/);
      assert.deepEqual(verbs(runner), ["status", "--version"]);
      assert.equal(existsSync(join(tree.root, ".codegraph")), false);
    } finally {
      tree.cleanup();
    }
  }
});

test("query-only operations reject a missing running version without probing or mutating", async () => {
  const tree = makeTempTree();
  try {
    tree.write("src/format.ts", "export function report(): number {\n  return 1;\n}\n");
    mkdirSync(join(tree.root, ".codegraph"), { recursive: true });
    const indexFile = join(tree.root, ".codegraph", "index.db");
    writeFileSync(indexFile, "stored-index-bytes");
    const before = readFileSync(indexFile, "utf8");

    const lazyRunner = runnerWith({
      status: () => commandResult({ stdout: statusPayload(tree.root, { initialized: false, version: null }) }),
    });
    const lazy = createCodegraphProvider({ runner: lazyRunner, allowLazyIndex: true });
    const search = await lazy.search(contextFor(tree.root), { term: "report" });
    assert.equal(search.status, "unsupported", JSON.stringify(search));
    assert.ok(search.status === "unsupported");
    assert.match(search.detail, /unknown/i);
    assert.match(search.detail, /1\.6\.5/);
    assert.match(search.detail, /codegraph upgrade/);
    assert.deepEqual(verbs(lazyRunner), ["status"]);

    const syncRunner = runnerWith({
      status: () =>
        commandResult({
          stdout: statusPayload(tree.root, {
            version: null,
            pending: { added: 0, modified: 1, removed: 0 },
            state: "complete",
          }),
        }),
    });
    const sync = await createCodegraphProvider({ runner: syncRunner }).synchronize(contextFor(tree.root));
    assert.equal(sync.status, "unsupported", JSON.stringify(sync));
    assert.ok(sync.status === "unsupported");
    assert.match(sync.detail, /unknown/i);
    assert.deepEqual(verbs(syncRunner), ["status"]);
    assert.equal(readFileSync(indexFile, "utf8"), before, "stored index bytes stay unchanged");
  } finally {
    tree.cleanup();
  }
});

test("open passes a fallback running version through lazy init without a second version probe", async () => {
  const tree = makeTempTree();
  try {
    let initialized = false;
    const runner = runnerWith({
      status: () =>
        commandResult({
          stdout: statusPayload(tree.root, { initialized, version: null }),
        }),
      "--version": () => commandResult({ stdout: "1.6.6\n" }),
      init: () => {
        initialized = true;
        return commandResult({ stdout: "" });
      },
    });
    const provider = createCodegraphProvider({ runner, allowLazyIndex: true });
    const opened = await provider.open(unitContextFor(tree.root));
    assert.equal(opened.status, "ready", JSON.stringify(opened));
    assert.ok(opened.status === "ready");
    assert.equal(opened.cliVersion, "1.6.6");
    assert.deepEqual(verbs(runner), ["status", "--version", "init", "status"]);
  } finally {
    tree.cleanup();
  }
});

test("a missing binary stays honestly unavailable with minimum/tested hints and no version probe", async () => {
  const tree = makeTempTree();
  try {
    const runner = runnerWith({
      status: () => commandResult({ exitCode: null, spawnErrorCode: "ENOENT" }),
    });
    const opened = await createCodegraphProvider({ runner, allowLazyIndex: true }).open(contextFor(tree.root));
    assert.equal(opened.status, "unavailable");
    assert.ok(opened.status === "unavailable");
    assert.match(opened.detail, /not installed on PATH/);
    assert.equal(opened.minimumVersion, "1.6.5");
    assert.equal(opened.testedVersion, "1.6.7");
    assert.equal(opened.cliVersion, undefined);
    assert.deepEqual(verbs(runner), ["status"]);
  } finally {
    tree.cleanup();
  }
});

test("same-request fallback evidence never overrides an explicit running version or a fresh request", async () => {
  const tree = makeTempTree();
  try {
    mkdirSync(join(tree.root, ".codegraph"), { recursive: true });
    let explicitVersion: string | null = null;
    const runner = runnerWith({
      status: () =>
        commandResult({
          stdout: statusPayload(tree.root, { version: explicitVersion }),
        }),
      "--version": () => commandResult({ stdout: "1.6.5\n" }),
    });
    const provider = createCodegraphProvider({ runner, syncBeforeQuery: false });
    const ctx = contextFor(tree.root);
    const opened = await provider.open(ctx);
    assert.equal(opened.status, "ready", JSON.stringify(opened));
    assert.equal(opened.cliVersion, "1.6.5");
    assert.deepEqual(verbs(runner), ["status", "--version"]);

    const fresh = await provider.status(contextFor(tree.root));
    assert.equal(fresh.status, "unsupported", JSON.stringify(fresh));
    assert.match(fresh.status === "unsupported" ? fresh.detail : "", /unknown/i);
    assert.deepEqual(verbs(runner), ["status", "--version", "status"]);

    explicitVersion = "1.6.4";
    const old = await provider.search(ctx, { term: "report" });
    assert.equal(old.status, "unsupported", JSON.stringify(old));
    assert.match(old.status === "unsupported" ? old.detail : "", /1\.6\.4/);
    assert.deepEqual(verbs(runner), ["status", "--version", "status", "status"]);

    explicitVersion = "bad-version";
    const invalid = await provider.status(ctx);
    assert.equal(invalid.status, "unsupported", JSON.stringify(invalid));
    assert.match(invalid.status === "unsupported" ? invalid.detail : "", /bad-version/);
    assert.deepEqual(verbs(runner), ["status", "--version", "status", "status", "status"]);
  } finally {
    tree.cleanup();
  }
});
