import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createGrepToolDefinition, type ExtensionAPI, type ToolDefinition } from "@earendil-works/pi-coding-agent";

import { resolveConfig } from "../../../../contracts/config.ts";
import {
  ARMS,
  GXP_GREP_ARMS,
  armById,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import {
  GREP_V1_ENV,
  GXP_GREP_PENDING_ARMS,
  assertGrepV1CatalogOrder,
  createGrepV1ToolHandle,
  grepV1Extension,
} from "../../../../benchmarks/agents/extensions/grep-v1.ts";
import { SUITES } from "../../../../benchmarks/agents/plan.ts";
import {
  A_CATALOG_ORDER,
  GR_ISOLATED_LAYER,
} from "../../../../benchmarks/agents/variants/grep-v1.ts";
import type { ArmDefinition } from "../../../../benchmarks/agents/types.ts";
import {
  GREP_PROMPT_GUIDELINES,
  GREP_PROMPT_SNIPPET,
} from "../../../../lib/pi/tools/grep.ts";

interface RegisteredTool {
  readonly name: string;
  readonly label?: string;
  readonly description?: string;
  readonly promptSnippet?: string;
  readonly promptGuidelines?: readonly string[];
  readonly parameters?: { readonly properties?: Record<string, unknown> };
  execute?: ToolDefinition["execute"];
}

function loadExtension(arm: ArmDefinition): RegisteredTool[] {
  const tools: RegisteredTool[] = [];
  const pi = {
    registerTool(tool: RegisteredTool) {
      tools.push(tool);
      return () => undefined;
    },
    on() {
      return () => undefined;
    },
    getAllTools() {
      return tools;
    },
  };
  const previous = process.env[GREP_V1_ENV];
  const variant = arm.cellEnv?.[GREP_V1_ENV];
  if (variant !== undefined) process.env[GREP_V1_ENV] = variant;
  else delete process.env[GREP_V1_ENV];
  try {
    grepV1Extension(pi as unknown as ExtensionAPI);
  } finally {
    if (previous === undefined) delete process.env[GREP_V1_ENV];
    else process.env[GREP_V1_ENV] = previous;
  }
  return tools;
}

function nativeGrep(cwd: string): RegisteredTool {
  return createGrepToolDefinition(cwd) as unknown as RegisteredTool;
}

function propertyNames(tool: RegisteredTool): string[] {
  return Object.keys(tool.parameters?.properties ?? {});
}

const NATIVE_FIELDS = ["pattern", "path", "glob", "ignoreCase", "literal", "context", "limit"];

test("GXP_GREP_ARMS registers GR0/GR1/GR2 and the GR3/GR4 structural family plus GR5, pending arms stay unregistered with reasons", () => {
  assert.deepEqual(GXP_GREP_ARMS.map((arm) => arm.id), ["GR0", "GR1", "GR2", "GR3", "GR3N", "GR3E", "GR4", "GR4N", "GR4E", "GR5", "GR3F", "GR4F"]);
  assert.deepEqual(
    GXP_GREP_PENDING_ARMS.map((pending) => pending.id),
    ["GR2B", "GN_G", "GN_S"],
  );
  for (const pending of GXP_GREP_PENDING_ARMS) {
    assert.ok(pending.reason.length > 0, `${pending.id} pending reason`);
    assert.throws(
      () => armById(pending.id as never),
      new RegExp(`unknown arm ${pending.id}`),
      `${pending.id} is not registered before its behaviour exists`,
    );
  }
  for (const arm of GXP_GREP_ARMS) {
    assert.equal(armById(arm.id), arm, `${arm.id} resolves by id`);
    assert.equal(ARMS.some((candidate) => candidate.id === arm.id), false, `${arm.id} never in ARMS`);
    assert.equal(ARMS.some((candidate) => candidate.id === "A"), true);
  }
});

test("GR arms are selectable on workflow/tooling/arch/hard/repos/large-v1 and in no default plan", () => {
  for (const arm of GXP_GREP_ARMS) {
    for (const suiteName of ["workflow", "tooling", "arch", "hard", "repos", "large-v1"] as const) {
      const suite = SUITES[suiteName];
      assert.equal(suite.arms.some((candidate) => candidate.id === arm.id), false, `${arm.id} in no ${suiteName} default plan`);
      assert.ok(suite.selectableArms?.some((candidate) => candidate.id === arm.id), `${arm.id} selectable on ${suiteName}`);
    }
    assert.equal(
      SUITES.agents.selectableArms?.some((candidate) => candidate.id === arm.id) ?? false,
      false,
      `${arm.id} not selectable on agents`,
    );
  }
});

test("effective config layer of every implemented GR arm equals the GR_ISOLATED_LAYER literal and resolves cleanly", () => {
  for (const arm of GXP_GREP_ARMS) {
    const layer = featureLayerForArm(arm);
    assert.deepEqual(JSON.parse(JSON.stringify(layer)), JSON.parse(JSON.stringify(GR_ISOLATED_LAYER)), `${arm.id} layer`);
    const resolved = resolveConfig({ global: layer, projectTrusted: false });
    assert.equal(resolved.diagnostics.length, 0, `${arm.id}: ${JSON.stringify(resolved.diagnostics)}`);
    assert.equal(resolved.config.features.search, false, `${arm.id} search off`);
    assert.equal(resolved.config.features.rewrite, false, `${arm.id} rewrite off`);
    assert.equal(resolved.config.features.explore, false, `${arm.id} explore off`);
    assert.equal(resolved.config.integration.mode, "replacement", `${arm.id} replacement mode`);
    assert.deepEqual([...resolved.config.integration.replaceTools], ["grep"], `${arm.id} replaces grep only`);
    assert.deepEqual([...(resolved.config.integration.hideTools ?? [])], [], `${arm.id} hides nothing`);
  }
});

test("effective catalog order equals A_CATALOG_ORDER with find and ls present, exactly one grep owner", () => {
  const nativeA = armById("A");
  assert.deepEqual([...A_CATALOG_ORDER], [...nativeA.tools], "A_CATALOG_ORDER is arm A's order");
  for (const arm of GXP_GREP_ARMS) {
    assert.deepEqual([...arm.tools], [...A_CATALOG_ORDER], `${arm.id} tools equal A order`);
    assert.equal(new Set(arm.tools).size, arm.tools.length, `${arm.id} no duplicate tools`);
    assert.equal(arm.tools.filter((name) => name === "grep").length, 1, `${arm.id} one grep`);
    assert.ok(arm.tools.includes("find"), `${arm.id} find present`);
    assert.ok(arm.tools.includes("ls"), `${arm.id} ls present`);
    assert.equal(arm.tools.includes("search"), false, `${arm.id} no search`);
    assert.equal(arm.tools.includes("rewrite"), false, `${arm.id} no rewrite`);
    assert.doesNotThrow(() => assertGrepV1CatalogOrder(arm.tools), `${arm.id} catalog verifier`);
    assert.deepEqual(arm.integration, { mode: "replacement", replaceTools: ["grep"] }, `${arm.id} integration claim`);
    assert.deepEqual(arm.extensions, ["benchmarks/agents/extensions/grep-v1.ts"], `${arm.id} loads only the bench grep extension (product registration suppressed)`);
    assert.equal(arm.cellEnv?.[GREP_V1_ENV], arm.id, `${arm.id} variant selected by cellEnv before registration`);
  }
  assert.throws(() => assertGrepV1CatalogOrder(["read", "grep"]), /catalog/, "short catalog fails loudly");
  assert.throws(
    () => assertGrepV1CatalogOrder([...A_CATALOG_ORDER, "search"]),
    /search/,
    "an extra search tool fails loudly",
  );
});

test("extension registers exactly one grep and no search/rewrite for every implemented GR arm", () => {
  for (const arm of GXP_GREP_ARMS) {
    const tools = loadExtension(arm);
    assert.equal(tools.length, 1, `${arm.id} registers exactly one tool`);
    assert.deepEqual(tools.map((tool) => tool.name), ["grep"], `${arm.id} sole tool is grep`);
    assert.equal(tools.some((tool) => tool.name === "search"), false, `${arm.id} no hidden search`);
    assert.equal(tools.some((tool) => tool.name === "rewrite"), false, `${arm.id} no hidden rewrite`);
  }
});

test("GR0 effective profile: schema, description, snippet and guidelines byte-identical to native", () => {
  const dir = mkdtempSync(join(tmpdir(), "grep-v1-gr0-"));
  try {
    writeFileSync(join(dir, "config.ts"), "export function parseConfig() { return 1; }\n");
    const native = nativeGrep(dir);
    const [gr0] = loadExtension(armById("GR0"));
    assert.ok(gr0 !== undefined);
    assert.deepEqual(propertyNames(native), NATIVE_FIELDS, "native field order pinned");
    assert.deepEqual(propertyNames(gr0), propertyNames(native), "GR0 schema property names identical to native");
    assert.deepEqual(gr0.parameters, native.parameters, "GR0 parameters identical to native");
    assert.equal(gr0.description, native.description, "GR0 description identical to native");
    assert.equal(gr0.promptSnippet, native.promptSnippet, "GR0 snippet identical to native");
    assert.deepEqual(gr0.promptGuidelines, native.promptGuidelines, "GR0 guidelines identical to native");
    assert.equal(gr0.label, native.label, "GR0 label identical to native");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GR0 delegates once per call to native grep with the call cwd and propagates the result unwrapped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grep-v1-gr0-exec-"));
  try {
    writeFileSync(join(dir, "config.ts"), "export function parseConfig() { return 1; }\n");
    const handle = createGrepV1ToolHandle("GR0");
    const native = nativeGrep(dir);
    const ctx = { cwd: dir } as never;
    const params = { pattern: "parseConfig" };
    const viaGr0 = await handle.tool.execute("call-1", params, undefined, undefined, ctx);
    const viaNative = await native.execute!("call-1", params, undefined, undefined, ctx);
    assert.equal(handle.delegations(), 1, "exactly one delegation for one call");
    assert.deepEqual(viaGr0, viaNative, "result (content and details) unwrapped and identical to native");

    // Errors propagate unwrapped: a missing search path fails the same way in both.
    const bad = { pattern: "parseConfig", path: join(dir, "does-not-exist") };
    const gr0Error = await handle.tool.execute("call-2", bad, undefined, undefined, ctx).then(
      () => undefined,
      (error: unknown) => error,
    );
    const nativeError = await native.execute!("call-2", bad, undefined, undefined, ctx).then(
      () => undefined,
      (error: unknown) => error,
    );
    assert.equal(handle.delegations(), 2, "one delegation per call, including the failing one");
    assert.ok(gr0Error instanceof Error, "GR0 propagates the native error");
    assert.equal(String(gr0Error), String(nativeError), "error text identical to native");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GR1 is the product enriched grep: same name/schema, product snippet and guidelines, native text preserved", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grep-v1-gr1-"));
  try {
    writeFileSync(join(dir, "config.ts"), "export function parseConfig() { return 1; }\n");
    const native = nativeGrep(dir);
    const [gr1] = loadExtension(armById("GR1"));
    assert.ok(gr1 !== undefined);
    assert.equal(gr1.name, "grep");
    assert.deepEqual(propertyNames(gr1), propertyNames(native), "GR1 schema property names identical to native");
    assert.equal(gr1.description, native.description, "GR1 keeps the native description");
    assert.equal(gr1.promptSnippet, GREP_PROMPT_SNIPPET, "GR1 snippet is the product enriched snippet");
    assert.deepEqual(gr1.promptGuidelines, [...GREP_PROMPT_GUIDELINES], "GR1 guidelines are the product enriched guidelines");

    const viaGr1 = await gr1.execute!("call-1", { pattern: "parseConfig" }, undefined, undefined, { cwd: dir } as never);
    const viaNative = await native.execute!("call-1", { pattern: "parseConfig" }, undefined, undefined, { cwd: dir } as never);
    const gr1Text = (viaGr1.content as Array<{ text: string }>)[0]?.text ?? "";
    const nativeText = (viaNative.content as Array<{ text: string }>)[0]?.text ?? "";
    assert.ok(nativeText.length > 0, "native produced text");
    assert.ok(gr1Text.startsWith(nativeText), "GR1 preserves the native answer byte for byte as its prefix");
    assert.deepEqual(viaGr1.details, viaNative.details, "GR1 keeps native details");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no guideline text references the absent search or rewrite tools", () => {
  for (const arm of GXP_GREP_ARMS) {
    const [tool] = loadExtension(arm);
    assert.ok(tool !== undefined);
    const texts = [tool.description ?? "", tool.promptSnippet ?? "", ...(tool.promptGuidelines ?? [])];
    for (const text of texts) {
      // The English verb "search" in prose is not a tool reference (GXP section 3); a tool
      // reference is the name used as a callable/command, e.g. `search`, search( or "the search tool".
      assert.equal(/\bsearch\s*\(/.test(text), false, `${arm.id} text calls absent search: ${text}`);
      assert.equal(/`search`|"search"|'search'/.test(text), false, `${arm.id} text names absent search: ${text}`);
      assert.equal(/\brewrite\s*\(/.test(text), false, `${arm.id} text calls absent rewrite: ${text}`);
      assert.equal(/`rewrite`|"rewrite"|'rewrite'/.test(text), false, `${arm.id} text names absent rewrite: ${text}`);
    }
    for (const guideline of tool.promptGuidelines ?? []) {
      assert.equal(/\b(search|rewrite)\b/.test(guideline), false, `${arm.id} guideline names an absent tool: ${guideline}`);
    }
  }
});

test("extension fails loudly on a missing or pending variant selection", () => {
  const pi = {
    registerTool() { return () => undefined; },
    on() { return () => undefined; },
    getAllTools() { return []; },
  };
  const previous = process.env[GREP_V1_ENV];
  try {
    delete process.env[GREP_V1_ENV];
    assert.throws(() => grepV1Extension(pi as never), new RegExp(GREP_V1_ENV), "missing selection fails loudly");
    process.env[GREP_V1_ENV] = "GN_G";
    assert.throws(() => grepV1Extension(pi as never), /GN_G/, "pending variant fails loudly instead of approximating");
    process.env[GREP_V1_ENV] = "GR2B";
    assert.throws(() => grepV1Extension(pi as never), /GR2B/, "GR2B lazy init is pending, not approximated");
  } finally {
    if (previous === undefined) delete process.env[GREP_V1_ENV];
    else process.env[GREP_V1_ENV] = previous;
  }
});
