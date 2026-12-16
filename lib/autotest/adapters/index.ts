/**
 * Toolchain note for the MVP adapters (verified in this environment): Node,
 * python3, go and cargo are present; pytest, vitest, jest and java are not
 * installed. `node.ts` has a real `node --test` integration test against a temp
 * fixture; the Vitest/Jest/pytest/Go/Rust report parsers and argv builders are
 * verified with deterministic fixtures and a fake-runner shim, without
 * executing untrusted repository configs or scripts during detection/indexing.
 */

import type { Adapter } from "./types.ts";
import { createGoAdapter, type GoAdapterOptions } from "./go.ts";
import { createJestAdapter, type JestAdapterOptions } from "./jest.ts";
import { createNodeTestAdapter, type NodeTestAdapterOptions } from "./node.ts";
import { createPytestAdapter, type PytestAdapterOptions } from "./pytest.ts";
import { createRustAdapter, type RustAdapterOptions } from "./rust.ts";
import { createVitestAdapter, type VitestAdapterOptions } from "./vitest.ts";

export * from "./types.ts";
export * from "./shared.ts";
export * from "./node.ts";
export * from "./vitest.ts";
export * from "./jest.ts";
export * from "./pytest.ts";
export * from "./go.ts";
export * from "./rust.ts";

export interface AdapterRegistryOptions {
  readonly node?: NodeTestAdapterOptions;
  readonly vitest?: VitestAdapterOptions;
  readonly jest?: JestAdapterOptions;
  readonly pytest?: PytestAdapterOptions;
  readonly go?: GoAdapterOptions;
  readonly rust?: RustAdapterOptions;
}

/** Six MVP adapters in a deterministic order. Detection is static and side-effect free. */
export function createDefaultAdapters(options: AdapterRegistryOptions = {}): readonly Adapter[] {
  return [
    createNodeTestAdapter(options.node),
    createVitestAdapter(options.vitest),
    createJestAdapter(options.jest),
    createPytestAdapter(options.pytest),
    createGoAdapter(options.go),
    createRustAdapter(options.rust),
  ];
}
