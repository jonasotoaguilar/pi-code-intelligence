import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildInterfacePlan,
  evaluateInterfaceLaunch,
  selectVariants,
} from "../../../../benchmarks/interface/plan.ts";
import { PROMPTS, promptById } from "../../../../benchmarks/interface/prompts.ts";
import {
  DESCRIPTION_PROBE_TOOL,
  DESCRIPTION_REWRITES,
  RUNNABLE_VARIANTS,
  VARIANTS,
  variantById,
  variantLaunch,
  verifyVariantApplication,
} from "../../../../benchmarks/interface/variants.ts";

/**
 * Which variants are honest, which are refused, and why — as data the plan can act on.
 *
 * A variant is runnable only when this package can apply it through a seam ADR-0012 observed
 * working. Everything else must be refused at plan time: a variant that silently degrades to `I0`
 * would score the baseline twice and report the difference as an interface effect.
 */

test("I0 and I1 are the runnable variants; every other variant carries its refusal", () => {
  assert.deepEqual(
    RUNNABLE_VARIANTS.map((variant) => variant.id),
    ["I0", "I1"],
  );
  const refused = VARIANTS.filter((variant) => variant.application === undefined);
  assert.deepEqual(
    refused.map((variant) => variant.id),
    ["I2", "I3", "I4", "I5", "I6"],
  );
  for (const variant of refused) {
    assert.ok((variant.refusal ?? "").length > 40, `${variant.id} says why it is refused`);
  }
});

test("I1 rewrites descriptions only, through the observed prepareLoadout seam", () => {
  const described = variantById("I1");
  assert.equal(described.application?.kind, "description-rewrite");
  const application = described.application;
  assert.ok(application?.kind === "description-rewrite");
  assert.deepEqual(Object.keys(application.rewrites).sort(), ["grep", "read"]);
  assert.equal(application.extension, "benchmarks/interface/extensions/interface-descriptions.ts");
  for (const description of Object.values(DESCRIPTION_REWRITES)) {
    assert.ok(description.length > 40);
  }
});

test("a variant's launch additions are its extension and its carrier, and nothing for I0", () => {
  const native = variantLaunch(variantById("I0"), "/repo");
  assert.deepEqual(native, { extensions: [], tools: [] });

  const described = variantLaunch(variantById("I1"), "/repo");
  assert.deepEqual(described.extensions, [
    "/repo/benchmarks/interface/extensions/interface-descriptions.ts",
  ]);
  // The hook only runs for an *active* tool: with the carrier out of the allowlist the host never
  // calls `prepareLoadout` and the declarations keep the host's own words (observed on Pi 1.8.0,
  // both in the second recorded attempt and in `tests/unit/benchmarks/interface/surface.test.ts`).
  // Allowlisting it is safe because the variant's own `hiddenDeclarations` keeps it out of the
  // request — which is where the model reads the tool set, not the transcript.
  assert.deepEqual(described.tools, [DESCRIPTION_PROBE_TOOL], "the carrier is active, so its hook runs");

  assert.throws(() => variantLaunch(variantById("I2"), "/repo"), /is refused and cannot be launched/);
});

test("a description variant is confirmed from the declarations, never assumed", () => {
  const described = variantById("I1");
  const declarations = [
    { name: "read", description: DESCRIPTION_REWRITES["read"] ?? "" },
    { name: "grep", description: DESCRIPTION_REWRITES["grep"] ?? "" },
    { name: "find", description: "the host's own find description" },
  ];
  const applied = verifyVariantApplication(described, declarations);
  assert.equal(applied.applied, true, applied.evidence);

  const unchanged = verifyVariantApplication(described, [
    { name: "read", description: "the host's own read description" },
    { name: "grep", description: DESCRIPTION_REWRITES["grep"] ?? "" },
  ]);
  assert.equal(unchanged.applied, false);
  assert.match(unchanged.evidence, /`read` kept its own description/);

  const undeclared = verifyVariantApplication(described, [
    { name: "find", description: "the host's own find description" },
  ]);
  assert.equal(undeclared.applied, false);
  assert.match(undeclared.evidence, /was not declared/);

  // The transcript records the active set, hidden declarations included (`types.d.ts`), so a
  // carrier listed there is expected; the request omits it, which the surface capture proves.
  const carrierRecorded = verifyVariantApplication(described, [
    ...declarations,
    { name: DESCRIPTION_PROBE_TOOL, description: "the transcript still declares the active set" },
  ]);
  assert.equal(carrierRecorded.applied, true, carrierRecorded.evidence);

  const unhidden = verifyVariantApplication(
    {
      ...described,
      application: {
        kind: "description-rewrite",
        extension: "benchmarks/interface/extensions/interface-descriptions.ts",
        probeTool: DESCRIPTION_PROBE_TOOL,
        rewrites: DESCRIPTION_REWRITES,
        hiddenDeclarations: [],
      },
    },
    declarations,
  );
  assert.equal(unhidden.applied, false, "a carrier the variant does not hide would reach the model");
  assert.match(unhidden.evidence, /does not hide its carrier/);

  const silent = verifyVariantApplication(described, []);
  assert.equal(silent.applied, false, "no declaration means no confirmation");

  assert.equal(verifyVariantApplication(variantById("I0"), []).applied, true);
  assert.equal(verifyVariantApplication(variantById("I2"), declarations).applied, false);
});

test("an unknown or refused variant is a selection error, not a smaller plan", () => {
  assert.equal(selectVariants(undefined).ok, true);

  const unknown = selectVariants("I7");
  assert.equal(unknown.ok, false);
  assert.match(unknown.ok ? "" : unknown.reason, /unknown variant I7/);

  const empty = selectVariants(" , ");
  assert.equal(empty.ok, false);

  const duplicated = selectVariants("I0,I0,I1");
  assert.equal(duplicated.ok, true);
  assert.deepEqual(
    duplicated.ok ? duplicated.variants.map((variant) => variant.id) : [],
    ["I0", "I1"],
  );
});

test("the plan rotates the variant order per prompt and holds every other input constant", () => {
  const prompts = PROMPTS.slice(0, 3);
  const plan = buildInterfacePlan({
    prompts,
    variants: [variantById("I0"), variantById("I1")],
    model: "example/model",
  });
  assert.equal(plan.cells.length, 6);
  const firstOfEachPrompt = prompts.map(
    (prompt) => plan.cells.find((cell) => cell.promptId === prompt.id)?.variantId,
  );
  assert.deepEqual(firstOfEachPrompt, ["I0", "I1", "I0"], "the rotation counterbalances the order");
  for (const prompt of prompts) {
    const cells = plan.cells.filter((cell) => cell.promptId === prompt.id);
    assert.deepEqual(cells.map((cell) => cell.variantId).sort(), ["I0", "I1"]);
  }
});

test("a plan that names a refused variant is refused before anything starts", () => {
  const plan = buildInterfacePlan({
    prompts: [promptById("commit-count")],
    variants: [variantById("I0"), variantById("I3")],
    model: "example/model",
  });
  const decision = evaluateInterfaceLaunch({
    plan,
    options: { dryRun: false, model: "example/model", maxAttempts: 10, budgetUsd: 5 },
    env: { PI_CI_PILOT_APPROVED: "1" },
  });
  assert.equal(decision.allowed, false);
  assert.match(decision.refusals.join("\n"), /variant I3 cannot be applied on this host/);
  assert.match(decision.refusals.join("\n"), /refused instead of run as I0/);
});

test("a plan larger than the attempt cap is refused and never granted a larger cap", () => {
  const plan = buildInterfacePlan({
    prompts: PROMPTS.slice(0, 2),
    variants: [variantById("I0"), variantById("I1")],
    model: "example/model",
  });
  const decision = evaluateInterfaceLaunch({
    plan,
    options: { dryRun: false, model: "example/model", maxAttempts: 3, budgetUsd: 5 },
    env: { PI_CI_PILOT_APPROVED: "1" },
  });
  assert.equal(decision.allowed, false);
  assert.match(decision.refusals.join("\n"), /needs 4 attempts .* but --max-attempts is 3/);
});

test("the caps and the approval are required by name, with no default", () => {
  const plan = buildInterfacePlan({
    prompts: [promptById("commit-count")],
    variants: [variantById("I0")],
    model: "",
  });
  const bare = evaluateInterfaceLaunch({
    plan,
    options: { dryRun: false },
    env: {},
  });
  assert.equal(bare.allowed, false);
  const reasons = bare.refusals.join("\n");
  assert.match(reasons, /--model/);
  assert.match(reasons, /PI_CI_PILOT_APPROVED=1/);
  assert.match(reasons, /--max-attempts/);
  assert.match(reasons, /--budget-usd/);
});
