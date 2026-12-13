/**
 * (a) The seam delivers the variant into the tool declaration the host really sends.
 *
 * This suite answers the question the paid run could not: after `prepareLoadout` rewrites a
 * description, does the **request** the model is given carry it? It reads the declarations from
 * the request itself, through a credential-free scripted provider loaded into the real pinned
 * host, so it costs nothing and never reaches a network or a credential.
 *
 * That distinction is the recorded failure: the transcript's system message still lists a tool a
 * variant declares hidden (`types.d.ts`: "the transcript still declares them"), so an instrument
 * that verifies from the transcript refuses a variant that was in fact delivered. Here the same
 * rewrite is read where the model reads it, and the carrier is confirmed absent from the request
 * instead of absent from the transcript.
 *
 * The host cases skip with {@link SURFACE_HOST_SKIP} when the pinned host cannot run.
 */

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import {
  captureSurface,
  findSurfaceHost,
  SURFACE_HOST_SKIP,
  type SurfaceHost,
} from "../../../../benchmarks/interface/capture.ts";
import { surfaceById, surfaceLaunch } from "../../../../benchmarks/interface/surface.ts";
import {
  DESCRIPTION_PROBE_TOOL,
  DESCRIPTION_REWRITES,
  variantById,
  variantLaunch,
} from "../../../../benchmarks/interface/variants.ts";

const REPO_ROOT = new URL("../../../../", import.meta.url).pathname.replace(/\/$/, "");

let host: SurfaceHost | undefined;

before(() => {
  host = findSurfaceHost();
});

after(() => {
  host = undefined;
});

describe("the interface seam as the request carries it", () => {
  test("(a) the description variant's text is in the host-visible tool declaration, and its carrier is not", async (t) => {
    if (host === undefined) {
      t.skip(SURFACE_HOST_SKIP);
      return;
    }

    const baseline = await captureSurface(surfaceById("P0"), { host, packageRoot: REPO_ROOT });
    const described = await captureSurface(surfaceById("P1"), { host, packageRoot: REPO_ROOT });

    const nativeRead = baseline.declarations.find((tool) => tool.name === "read");
    const nativeGrep = baseline.declarations.find((tool) => tool.name === "grep");
    assert.ok(nativeRead !== undefined && nativeGrep !== undefined, "the baseline declares read and grep");
    assert.notEqual(nativeRead.description, DESCRIPTION_REWRITES["read"]);
    assert.notEqual(nativeGrep.description, DESCRIPTION_REWRITES["grep"]);

    for (const [name, expected] of Object.entries(DESCRIPTION_REWRITES)) {
      const delivered = described.declarations.find((tool) => tool.name === name);
      assert.ok(delivered !== undefined, `${name} is still declared`);
      assert.equal(delivered.description, expected, `the request carries the rewritten description of ${name}`);
    }

    // The carrier must be active for the hook to run, and absent from the request: the transcript
    // is the wrong place to look for that, the request is the right one.
    assert.ok(
      variantLaunch(variantById("I1"), REPO_ROOT).tools.includes(DESCRIPTION_PROBE_TOOL),
      "the carrier is allowlisted, which is what makes its prepareLoadout hook run at all",
    );
    assert.equal(
      described.declarations.some((tool) => tool.name === DESCRIPTION_PROBE_TOOL),
      false,
      "the carrier is declared hidden, so the request does not carry it",
    );
    assert.deepEqual(
      described.declarations.map((tool) => tool.name).sort(),
      baseline.declarations.map((tool) => tool.name).sort(),
      "the description variant changes words, not the tool set",
    );
  });

  test("a guideline variant reaches the host as a declared tool with its bullets in the prompt", async (t) => {
    if (host === undefined) {
      t.skip(SURFACE_HOST_SKIP);
      return;
    }

    const baseline = await captureSurface(surfaceById("P0"), { host, packageRoot: REPO_ROOT });
    const explored = await captureSurface(surfaceById("P2"), { host, packageRoot: REPO_ROOT });

    const declared = explored.declarations.find((tool) => tool.name === "explore");
    assert.ok(declared !== undefined, "the explore surface is declared to the model");
    assert.deepEqual(
      baseline.declarations.map((tool) => tool.name).sort(),
      explored.declarations
        .map((tool) => tool.name)
        .filter((name) => name !== "explore")
        .sort(),
      "the guideline variant adds one declaration and changes none of the others",
    );

    assert.ok(declared.promptGuidelines.length > 0, "the declaration carries guidelines");
    assert.ok(declared.promptGuidelines.length <= 3, "S7: at most three bullets per tool");
    for (const guideline of declared.promptGuidelines) {
      assert.match(guideline, /`explore`/, "S7: every bullet names the tool explicitly");
    }
    assert.match(explored.systemPrompt, /explore/, "the prompt channel carries the tool too");
  });

  test("the same variant is captured twice identically, so the probe cannot drift", async (t) => {
    if (host === undefined) {
      t.skip(SURFACE_HOST_SKIP);
      return;
    }
    const first = await captureSurface(surfaceById("P2"), { host, packageRoot: REPO_ROOT });
    const second = await captureSurface(surfaceById("P2"), { host, packageRoot: REPO_ROOT });
    assert.deepEqual(second.declarations, first.declarations);
    assert.deepEqual(
      surfaceLaunch(surfaceById("P2"), REPO_ROOT).tools,
      ["explore"],
      "a guideline variant adds exactly its own tool",
    );
  });
});
