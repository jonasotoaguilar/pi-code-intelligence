import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import {
  frontmatterTools,
  GENTLE_SHELL_ROOT,
  gentleShellAvailable,
  gentleShellCommit,
  loadChildInjectionModule,
  loadLauncherModule,
  loadToolOverlayModule,
  makeScratch,
  readGentleShellFile,
  readGentleShellJson,
  requireGentleShell,
  type ChildInjectionModule,
  type LauncherInput,
  type LauncherModule,
  type Scratch,
  type ToolOverlayModule,
} from "./support.ts";

/**
 * Source-level half of SPIKE-05: how Gentle Shell loads, what its launcher injects into the
 * parent and into delegated children, and how role overlays and agent tool lists decide which
 * tools exist. Everything here reads the pinned checkout or calls its pure modules; no host
 * process and no model runs.
 */

interface GentlePiManifest {
  name: string;
  version: string;
  pi: { extensions: string[] };
}

let launcher: LauncherModule;
let injection: ChildInjectionModule;
let overlays: ToolOverlayModule;
const scratch: Scratch[] = [];

function tracked(): Scratch {
  const created = makeScratch("pi-compat-source-");
  scratch.push(created);
  return created;
}

function launcherInput(overrides: Partial<LauncherInput>): LauncherInput {
  return {
    runtime: { kind: "path", command: "/usr/bin/pi", args: [] },
    home: { mode: "isolated", dir: "/tmp/gentle-case/.gentle-shell/agent", source: "default" },
    packageRoot: "/tmp/packages/gentle-pi",
    declaration: undefined,
    takeOver: false,
    otherPackagePaths: [],
    passthrough: [],
    baseEnv: { PATH: "/usr/bin", GENTLE_SHELL_CHILD_PACKAGE_INJECTION: "stale-inherited-value" },
    homedir: "/home/user",
    cwd: "/tmp/gentle-case",
    ...overrides,
  };
}

before(async () => {
  if (!gentleShellAvailable()) return;
  launcher = await loadLauncherModule();
  injection = await loadChildInjectionModule();
  overlays = await loadToolOverlayModule();
});

after(() => {
  for (const entry of scratch) entry.dispose();
});

describe("Gentle Shell loading contract", () => {
  test("the manifest loads every top-level extension file in ./extensions", (t) => {
    if (!requireGentleShell(t)) return;
    const manifest = readGentleShellJson<GentlePiManifest>("package.json");
    assert.equal(manifest.name, "gentle-pi");
    assert.deepEqual(manifest.pi.extensions, ["./extensions"]);
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/);

    // The declared entry is a directory, not a file: Pi's directory discovery loads the
    // direct *.ts files one level deep, in host order, with no nesting beyond it.
    const quietTools = readGentleShellFile("extensions/quiet-tools.ts");
    assert.match(quietTools, /export default function quietTools\(/, "quiet-tools is a direct extension entry");
    for (const name of ["gentle-shell.ts", "gentle-agents.ts", "gentle-ai.ts", "pi-pretty.ts"]) {
      assert.ok(readGentleShellFile(`extensions/${name}`).length > 0, `${name} is a direct extension entry`);
    }
    assert.equal(
      existsSync(join(GENTLE_SHELL_ROOT, "extensions", "index.ts")),
      false,
      "./extensions has no index.ts that would compete with per-file discovery",
    );
  });

  test("the launcher injects its own package with -e when settings declare no gentle-pi", async (t) => {
    if (!requireGentleShell(t)) return;
    const home = join(tracked().root, "home");
    const invocation = launcher.buildPiInvocation(launcherInput({ home: { mode: "isolated", dir: home, source: "default" } }));

    assert.deepEqual(invocation.args, ["-e", "/tmp/packages/gentle-pi"]);
    assert.equal(invocation.env["PI_CODING_AGENT_DIR"], home);
    assert.equal(invocation.env["GENTLE_PI_AGENT_HOME"], home);
    assert.equal(invocation.env["PI_PROGRAM_STATUS_APP"], "gentle-shell");

    const parsed = injection.parseChildPackageInjection(invocation.env);
    assert.deepEqual(parsed, { noExtensions: false, extensionPaths: ["/tmp/packages/gentle-pi"] });
  });

  test("a declaration the launcher accepts means no injection at all", (t) => {
    if (!requireGentleShell(t)) return;
    const invocation = launcher.buildPiInvocation(
      launcherInput({ declaration: { path: "/tmp/packages/gentle-pi" }, passthrough: ["--mode", "rpc"] }),
    );

    assert.deepEqual(invocation.args, ["--mode", "rpc"]);
    assert.equal(invocation.env[injection.CHILD_PACKAGE_INJECTION_ENV], undefined);
  });

  test("a takeover loads --no-extensions and re-injects every package, then itself last", (t) => {
    if (!requireGentleShell(t)) return;
    const invocation = launcher.buildPiInvocation(
      launcherInput({
        takeOver: true,
        declaration: { path: "/elsewhere/gentle-pi" },
        otherPackagePaths: ["/tmp/packages/other", "/tmp/packages/gentle-pi"],
        looseExtensionEntries: ["/home/user/.pi/agent/extensions/a.ts", "/home/user/.pi/agent/extensions/a.ts"],
        passthrough: ["--mode", "rpc"],
      }),
    );

    // Another package, then the loose entry once, then the launcher's own root: every path
    // injected at most once even when a caller repeats it.
    assert.deepEqual(invocation.args, [
      "--no-extensions",
      "-e",
      "/tmp/packages/other",
      "-e",
      "/tmp/packages/gentle-pi",
      "-e",
      "/home/user/.pi/agent/extensions/a.ts",
      "--mode",
      "rpc",
    ]);
    assert.deepEqual(injection.parseChildPackageInjection(invocation.env), {
      noExtensions: true,
      extensionPaths: ["/tmp/packages/other", "/tmp/packages/gentle-pi", "/home/user/.pi/agent/extensions/a.ts"],
    });
  });

  test("a pi subcommand gets no injection and no inherited child signal", (t) => {
    if (!requireGentleShell(t)) return;
    const invocation = launcher.buildPiInvocation(
      launcherInput({ piSubcommand: "install", passthrough: ["install", "npm:x"] }),
    );

    assert.deepEqual(invocation.args, ["install", "npm:x"]);
    assert.equal(invocation.env[injection.CHILD_PACKAGE_INJECTION_ENV], undefined);
  });

  test("loose extension discovery is name-sorted and skips hidden and declaration files", (t) => {
    if (!requireGentleShell(t)) return;
    const dir = "/home/user/.pi/agent/extensions";
    const entries = [
      { name: "z.ts", isFile: true, isDirectory: false },
      { name: "a.ts", isFile: true, isDirectory: false },
      { name: ".hidden.ts", isFile: true, isDirectory: false },
      { name: "types.d.ts", isFile: true, isDirectory: false },
      { name: "notes.md", isFile: true, isDirectory: false },
      { name: "nested", isFile: false, isDirectory: true },
    ];
    const discovered = launcher.discoverLooseExtensionEntries(dir, {
      readdir: () => entries,
      exists: (path) => path === `${dir}/nested/index.ts`,
    });

    assert.deepEqual(discovered, [`${dir}/a.ts`, `${dir}/nested/index.ts`, `${dir}/z.ts`]);
  });

  test("the pinned commit the probe reads is a full hash", (t) => {
    if (!requireGentleShell(t)) return;
    assert.match(gentleShellCommit() ?? "", /^[0-9a-f]{40}$/);
  });
});

describe("child agent propagation", () => {
  test("the injected extension set reaches every child as explicit --extension flags", (t) => {
    if (!requireGentleShell(t)) return;
    const value = { noExtensions: true, extensionPaths: ["/tmp/packages/gentle-pi", "/tmp/packages/pi-code-intelligence"] };
    const encoded = injection.encodeChildPackageInjection(value);
    assert.deepEqual(injection.parseChildPackageInjection({ [injection.CHILD_PACKAGE_INJECTION_ENV]: encoded }), value);

    const args = injection.childPackageExtensionArgs(value);
    assert.deepEqual(args, [
      "--no-extensions",
      "--extension",
      "/tmp/packages/gentle-pi",
      "--extension",
      "/tmp/packages/pi-code-intelligence",
    ]);
  });

  test("an invalid or relative child signal degrades to no forwarding", (t) => {
    if (!requireGentleShell(t)) return;
    const env = injection.CHILD_PACKAGE_INJECTION_ENV;
    for (const raw of [
      "",
      "not json",
      JSON.stringify({ version: 2, noExtensions: true, extensionPaths: ["/abs"] }),
      JSON.stringify({ version: 1, noExtensions: "yes", extensionPaths: ["/abs"] }),
      JSON.stringify({ version: 1, noExtensions: true, extensionPaths: ["relative/path"] }),
      JSON.stringify({ version: 1, noExtensions: true, extensionPaths: [] }),
    ]) {
      assert.equal(injection.parseChildPackageInjection({ [env]: raw }), undefined, raw);
    }
  });
});

describe("role tool overlays and packaged agent tool lists", () => {
  test("overlays merge drop-ins, global and project sources and can remove an internal tool", async (t) => {
    if (!requireGentleShell(t)) return;
    const root = tracked().root;
    const configHome = join(root, "config");
    const cwd = join(root, "project");
    mkdirSync(join(configHome, "agent-overlays.d"), { recursive: true });
    mkdirSync(join(cwd, ".pi", "gentle-ai"), { recursive: true });
    writeFileSync(join(configHome, "agent-overlays.d", "10-first.json"), JSON.stringify({ worker: { add: ["explore"] } }));
    writeFileSync(join(configHome, "tools.json"), JSON.stringify({ worker: { remove: ["explore"], add: ["recall"] } }));
    writeFileSync(join(cwd, ".pi", "gentle-ai", "tools.json"), JSON.stringify({ worker: { remove: ["recall"], add: ["grep"] } }));

    const loaded = overlays.loadToolOverlays(configHome, cwd);
    assert.deepEqual(loaded.notices, []);
    const worker = loaded.entries["worker"];
    assert.ok(worker);
    assert.deepEqual([...worker.add].sort(), ["grep"]);
    assert.deepEqual([...worker.remove].sort(), ["explore", "recall"]);
    assert.deepEqual(overlays.applyToolOverlay(["read", "grep", "explore", "recall"], worker), ["read", "grep"]);
  });

  test("no packaged agent declares explore or recall, and the deny-all sentinel is preserved", (t) => {
    if (!requireGentleShell(t)) return;
    const names = ["gentle-ai-worker", "gentle-ai-explore", "gentle-ai-verify", "jd-judge-a", "jd-judge-b"];
    for (const name of names) {
      const tools = frontmatterTools(readGentleShellFile(`assets/agents/${name}.md`));
      assert.equal(tools.includes("explore"), false, `${name} declares no explore tool`);
      assert.equal(tools.includes("recall"), false, `${name} declares no recall tool`);
      assert.equal(tools.includes("read"), true, `${name} declares read`);
    }

    const worker = frontmatterTools(readGentleShellFile("assets/agents/gentle-ai-worker.md"));
    assert.deepEqual(worker, ["read", "grep", "find", "edit", "write", "bash", "codemode", "mem_save"]);

    const verifier = frontmatterTools(readGentleShellFile("assets/agents/gentle-ai-verify.md"));
    assert.equal(verifier.includes("bash"), true);
    assert.equal(verifier.includes("edit"), false);

    // The packaged judg(es) carry a literal deny-all entry; the runner strips it before --tools.
    const judge = frontmatterTools(readGentleShellFile("assets/agents/jd-judge-a.md"));
    assert.equal(judge[0], '"*": false');
    assert.deepEqual(
      judge.filter((tool) => tool !== '"*": false'),
      ["read", "grep", "find", "bash"],
    );
  });
});
