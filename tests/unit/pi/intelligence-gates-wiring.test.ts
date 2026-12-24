import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { resolveConfig } from "../../../contracts/config.ts";
import {
  recordBashVerification,
  structuralProviders,
  verificationStoreFor,
} from "../../../lib/pi/index.ts";
import type { BashFacts } from "../../../lib/pi/hooks/bash-result.ts";

/**
 * ADR-0020/0021/0022 composition wiring: the three gates ship off. Off, no verification
 * store exists, nothing is recorded, and the composed structural provider carries no
 * gate seam properties. On, the bash-result observer path records into the session
 * store and the structural provider carries the retrieval seam flags.
 */

type State = Parameters<typeof structuralProviders>[0];

function stateFor(features: Record<string, boolean>): State {
  return {
    config: resolveConfig({ projectTrusted: true, session: { features } }).config,
    cwd: "/repo",
  } as unknown as State;
}

function bashFacts(overrides: Partial<BashFacts> = {}): BashFacts {
  return {
    command: "npm test",
    visibleText: "12 passed",
    capturedText: "12 passed",
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    spilled: false,
    ...overrides,
  };
}

describe("verification context wiring (ADR-0021)", () => {
  test("gate off: no store is created and bash results record nothing", () => {
    const state = stateFor({});
    assert.equal(verificationStoreFor(state), undefined);
    assert.equal(recordBashVerification(state, bashFacts()), undefined);
    assert.equal(verificationStoreFor(state), undefined, "gate-off capture must not create a store");
  });

  test("gate on: an existing bash result is captured once; clearAll empties the session store", () => {
    const state = stateFor({ verificationContext: true });
    const record = recordBashVerification(state, bashFacts());
    assert.ok(record, "gate-on capture returns the stored record");
    assert.equal(record.command, "npm test");
    assert.equal(record.state, "completed");
    assert.equal(record.provenance, "observed");
    const store = verificationStoreFor(state);
    assert.ok(store);
    assert.equal(store.size(), 1);
    assert.equal(store.list()[0]?.ref, record.ref);
    store.clearAll();
    assert.equal(store.size(), 0, "compact/tree/start/shutdown clearing works through clearAll");
    // Coverage honesty: an untouched required check is not proven by an unrelated record.
    const coverage = store.checkRequiredCoverage({ checks: [{ name: "tsc", kind: "typecheck" }] });
    assert.equal(coverage.checks[0]?.status, "not-proven");
  });

  test("gate on: a failing bash result is captured as failed, output never retained as evidence text", () => {
    const state = stateFor({ verificationContext: true });
    const record = recordBashVerification(state, bashFacts({ command: "npm run typecheck", exitCode: 2, capturedText: "error TS1: secret-ish output", visibleText: "error TS1" }));
    assert.ok(record);
    assert.equal(record.state, "failed");
    assert.equal(record.exitCode, 2);
    assert.doesNotMatch(JSON.stringify(record), /secret-ish/, "raw captured output must not be retained in the record");
  });
});

describe("test/semantic gate seam on the structural composition (ADR-0020/0022)", () => {
  test("gate off: the composed provider carries no seam properties", async () => {
    const provider = structuralProviders(stateFor({}));
    assert.ok(provider);
    const seam = provider as unknown as Record<string, unknown>;
    assert.equal(seam["testIntelligence"], undefined);
    assert.equal(seam["semanticIntelligence"], undefined);
    await provider.close();
  });

  test("gates on: the composed provider carries exactly the enabled seam flags", async () => {
    const provider = structuralProviders(stateFor({ testIntelligence: true, semanticIntelligence: true }));
    assert.ok(provider);
    const seam = provider as unknown as Record<string, unknown>;
    assert.equal(seam["testIntelligence"], true);
    assert.equal(seam["semanticIntelligence"], true);
    await provider.close();
  });
});
