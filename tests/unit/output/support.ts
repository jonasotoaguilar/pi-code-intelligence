import { readFileSync } from "node:fs";

/** Fixtures are captured real output; every fixture directory has a README.md saying how. */
const fixtures = new URL("../../fixtures/outputs/", import.meta.url);

/** Adapter fixtures for the O01 slice; `tests/unit/output/fixtures/README.md` says how each was made. */
const adapterFixtures = new URL("./fixtures/", import.meta.url);

export function fixture(relativePath: string): string {
  return readFileSync(new URL(relativePath, fixtures), "utf8");
}

export function adapterFixture(relativePath: string): string {
  return readFileSync(new URL(relativePath, adapterFixtures), "utf8");
}

/** Deterministic pseudo-random numbers, so generated variations are reproducible. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Replace a fixture line range with nothing, to build truncated variants. */
export function withoutLines(text: string, predicate: (line: string) => boolean): string {
  return text
    .split("\n")
    .filter((line) => !predicate(line))
    .join("\n");
}
