// Node/TS reference for the same scan/hash/line probe as the Rust spike.
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const root = process.argv[2] ?? ".";
const skip = new Set([".git", "node_modules", "dist", "build", "target", ".codegraph"]);
const exts = new Set(["ts", "tsx", "js", "jsx", "mjs", "cjs"]);
let files = 0;
let bytes = 0;
let lines = 0;
let hash = 0xcbf29ce484222325n;
const MASK = 0xffffffffffffffffn;

function walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (skip.has(entry.name)) continue;
      walk(path.join(dir, entry.name));
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).slice(1);
    if (!exts.has(ext)) continue;
    let data;
    try {
      data = fs.readFileSync(path.join(dir, entry.name));
    } catch {
      continue;
    }
    files += 1;
    bytes += data.length;
    for (const b of data) {
      if (b === 0x0a) lines += 1;
      hash = (hash ^ BigInt(b)) * 1099511628211n & MASK;
      if (hash === 0n) hash = 0xcbf29ce484222325n;
    }
  }
}

const start = performance.now();
walk(root);
const ms = performance.now() - start;
console.log(
  JSON.stringify({
    impl: "node-ts",
    root,
    files,
    bytes,
    lines,
    fnv1a: hash.toString(16).padStart(16, "0"),
    elapsed_ms: Math.round(ms * 100) / 100,
    max_rss_kb: process.resourceUsage().maxRSS,
  }),
);
