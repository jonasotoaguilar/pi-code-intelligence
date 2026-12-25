import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const ROOT = resolve(process.cwd());

function srcFiles(directory: string, prefix = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const next = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...srcFiles(join(directory, entry.name), next));
      continue;
    }
    if (entry.isFile()) {
      files.push(next);
    }
  }
  return files.sort();
}

const MODULE_FILES = Array.from({ length: 18 }, (_, i) => `src/modules/mod-${String(i + 1).padStart(2, "0")}.mjs`);
const EXPECTED_RENAMED = [...MODULE_FILES, "src/shared.mjs"];

test("no old identifier remains under src/", () => {
  const offenders = srcFiles(join(ROOT, "src")).filter((file) =>
    readFileSync(join(ROOT, "src", file), "utf8").includes("legacyFee"),
  );
  assert.deepEqual(offenders, []);
});

test("every file that mentioned legacyFee now uses serviceFee", () => {
  for (const file of EXPECTED_RENAMED) {
    assert.ok(readFileSync(join(ROOT, file), "utf8").includes("serviceFee"), `${file} must use serviceFee`);
  }
});

test("behaviour is preserved in every module and the shared helper", async () => {
  for (let i = 1; i <= 18; i += 1) {
    const name = String(i).padStart(2, "0");
    const mod = (await import(pathToFileURL(join(ROOT, "src/modules", `mod-${name}.mjs`)).href)) as Record<
      string,
      (amount: number) => number
    >;
    assert.equal(mod[`feeFor${name}`]?.(1000), 1000 + i, `mod-${name} feeFor${name}`);
    assert.equal(mod[`feeAmount${name}`]?.(), i, `mod-${name} feeAmount${name}`);
  }
  const shared = (await import(pathToFileURL(join(ROOT, "src/shared.mjs")).href)) as {
    serviceFee?: number;
    addSharedFee?: (amount: number) => number;
  };
  assert.equal(shared.serviceFee, 100);
  assert.equal(shared.addSharedFee?.(1000), 1100);
});

test("src/ledger.ts is untouched by the rename", () => {
  const ledger = readFileSync(join(ROOT, "src/ledger.ts"), "utf8");
  assert.ok(ledger.includes("export function computeInvoiceTotal"));
  assert.equal(ledger.includes("serviceFee"), false, "ledger.ts never mentioned legacyFee");
  assert.equal(ledger.includes("legacyFee"), false);
});
