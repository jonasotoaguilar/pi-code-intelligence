/**
 * ADR-0018 T3 provider integration: fieldedLexical gate default-off parity,
 * explanatory routing to inferred candidates, code-shaped queries unchanged,
 * comments never upgraded to verified.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

import { createCodeIntelligenceProvider } from "../../../lib/providers/code-intelligence.ts";
import { contextFor, makeTempTree } from "../workspace/support.ts";

const AUTH = [
  "/**",
  " * Validates session tokens before refresh and checks expiry.",
  " * @param token raw bearer token",
  " */",
  "export function validateSessionToken(token: string): boolean {",
  "  // TODO: replace regex expiry check GH-12",
  "  return token.length > 0;",
  "}",
  "",
].join("\n");
const CART = "export function computeCartTotal(items: number[]): number { return items.reduce((a, b) => a + b, 0); }\n";
const PY = [
  "def check_expiry(token):",
  '    """Return True when the bearer token expired."""',
  "    return not token",
  "",
].join("\n");

function fixture() {
  const tree = makeTempTree();
  tree.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
  tree.write("src/auth.ts", AUTH);
  tree.write("src/cart.ts", CART);
  tree.write("src/auth.py", PY);
  return tree;
}

type AnyRecord = Record<string, unknown>;

function itemsOf(outcome: unknown): AnyRecord[] {
  assert.ok(typeof outcome === "object" && outcome !== null && "value" in outcome, JSON.stringify(outcome).slice(0, 400));
  const value = (outcome as { value: { items: AnyRecord[] } }).value;
  return value.items;
}

describe("fieldedLexical gate off: byte-identical parity", () => {
  test("explanatory and code-shaped searches are identical with gate off vs absent", async () => {
    const tree = fixture();
    try {
      const off = createCodeIntelligenceProvider();
      const unset = createCodeIntelligenceProvider({});
      for (const term of ["validateSessionToken", "session token expiry before refresh", "TODO expiry"]) {
        const a = await off.search(contextFor(tree.root), { term });
        const b = await unset.search(contextFor(tree.root), { term });
        assert.equal(JSON.stringify(a), JSON.stringify(b), `gate-off parity for ${term}`);
      }
      // explanatory prose finds nothing structurally when gate is off
      const prose = itemsOf(await off.search(contextFor(tree.root), { term: "session token expiry before refresh" }));
      assert.ok(!prose.some((i) => i["name"] === "validateSessionToken"));
    } finally { tree.cleanup(); }
  });

  test("searchLexical is typed-unsupported when the gate is off", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider();
    try {
      const out = await provider.searchLexical(contextFor(tree.root), { term: "session token expiry" });
      assert.equal(out.status, "unsupported");
    } finally { tree.cleanup(); await provider.close(); }
  });
});

describe("fieldedLexical gate on", () => {
  test("code-shaped search is unchanged (no comment noise, no extra limits)", async () => {
    const tree = fixture();
    try {
      const off = createCodeIntelligenceProvider({ fieldedLexical: false });
      const on = createCodeIntelligenceProvider({ fieldedLexical: true });
      const a = await off.search(contextFor(tree.root), { term: "validateSessionToken" });
      const b = await on.search(contextFor(tree.root), { term: "validateSessionToken" });
      assert.equal(JSON.stringify(a), JSON.stringify(b));
    } finally { tree.cleanup(); }
  });

  test("explanatory prose finds the documented declaration as inferred, never verified", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider({ fieldedLexical: true });
    try {
      const outcome = await provider.search(contextFor(tree.root), { term: "validates session tokens before refresh expiry" });
      assert.ok("value" in outcome);
      const items = itemsOf(outcome);
      const hit = items.find((i) => i["name"] === "validateSessionToken");
      assert.ok(hit, `expected validateSessionToken hit, got ${JSON.stringify(items).slice(0, 600)}`);
      assert.equal(hit["confidence"], "inferred");
      const prov = hit["provenance"] as AnyRecord;
      assert.ok(String(prov["operation"]).includes("fielded-lexical"), `operation=${String(prov["operation"])}`);
      assert.equal(outcome.status, "partial", "lexical candidates never claim complete structural coverage");
    } finally { tree.cleanup(); await provider.close(); }
  });

  test("TODO tag query surfaces the comment as a text-match, never a verified symbol", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider({ fieldedLexical: true });
    try {
      const outcome = await provider.search(contextFor(tree.root), { term: "TODO expiry handling" });
      const items = itemsOf(outcome);
      const textHit = items.find((i) => i["kind"] === "text-match" && String(i["preview"] ?? "").includes("TODO"));
      assert.ok(textHit, `expected TODO text-match, got ${JSON.stringify(items).slice(0, 900)}`);
      assert.equal(textHit["confidence"], "inferred");
    } finally { tree.cleanup(); await provider.close(); }
  });

  test("searchLexical returns verified-ref inferred candidates and writes no store files", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider({ fieldedLexical: true });
    try {
      const out = await provider.searchLexical(contextFor(tree.root), { term: "bearer token expired return true" });
      assert.ok("value" in out, JSON.stringify(out).slice(0, 400));
      const items = itemsOf(out);
      assert.ok(items.length > 0);
      for (const item of items) {
        assert.equal(item["confidence"], "inferred");
        const refs = item["refs"] as AnyRecord[];
        assert.ok(refs[0]?.["relativePath"]);
        assert.ok(typeof refs[0]?.["contentHash"] === "string");
      }
      // in-memory prototype: no CIE store/index files appear in the workspace
      assert.equal(existsSync(join(tree.root, ".cie")), false);
      assert.equal(existsSync(join(tree.root, "node_modules", ".cie")), false);
    } finally { tree.cleanup(); await provider.close(); }
  });
});
