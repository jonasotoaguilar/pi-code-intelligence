import assert from "node:assert/strict";
import { test } from "node:test";

import { TOOL_ROUTING_TEXT } from "../../../../benchmarks/agents/extensions/tool-routing.ts";
import {
  TASK_ROUTING_RECIPES,
  TASK_ROUTING_SECTION_KEY,
  classifyTaskPrompt,
  taskRoutingExtension,
  taskRoutingTextFor,
} from "../../../../benchmarks/agents/extensions/task-routing.ts";

test("classifies general work shapes from task text without project names", () => {
  assert.equal(classifyTaskPrompt("Which commit reduced the retry cap in `src/retry.ts`?"), "history");
  assert.equal(
    classifyTaskPrompt("Rename the exported identifier `legacyFee` to `serviceFee` across every file."),
    "rename",
  );
  assert.equal(
    classifyTaskPrompt("Which bundled extensions re-export a factory from a sibling file? Give the inventory."),
    "inventory",
  );
  assert.equal(
    classifyTaskPrompt("Report the exact facts: the definition line range and the JSON key value."),
    "facts",
  );
  assert.equal(classifyTaskPrompt("Fix the source so the failing test passes; only `src/order.mjs` may change."), "fix");
  assert.equal(
    classifyTaskPrompt("Add a timeout validator in `lib/utils.js` and `lib/response.js`; all three files change."),
    "namedEdit",
  );
  assert.equal(classifyTaskPrompt(""), "general");
  for (const recipe of Object.values(TASK_ROUTING_RECIPES)) {
    assert.doesNotMatch(recipe, /Hono|Express|formatCents|order\.mjs|refreshSession|legacyFee/i);
  }
});

test("taskRoutingTextFor adds one recipe only for a recognised mode", () => {
  const general = taskRoutingTextFor("How does this project work?");
  assert.equal(general, TOOL_ROUTING_TEXT);
  const rename = taskRoutingTextFor("Rename the identifier `legacyFee` to `serviceFee` across every file.");
  assert.ok(rename.startsWith(`${TOOL_ROUTING_TEXT}\n`));
  assert.match(rename, /rewrite\(\{scope, oldText, newText\}\)/);
  assert.match(rename, /do NOT search\/ls\/read first/);
  const inventory = taskRoutingTextFor("Which extensions re-export a factory?");
  assert.match(inventory, /regex:true/);
  assert.match(inventory, /include:/);
  assert.match(inventory, /no bash find\/grep\/cat\/sed loops|do NOT use bash find\/grep\/cat\/sed loops/i);
});

function extensionHarness() {
  const handlers: Array<(event: unknown) => unknown> = [];
  const pi = {
    on(name: string, handler: (event: unknown) => unknown) {
      if (name === "before_agent_start") handlers.push(handler);
      return () => {};
    },
  };
  taskRoutingExtension(pi as never);
  return (event: Record<string, unknown>) => handlers[0]?.(event);
}

test("extension injects a stable section while search is selected and clears it otherwise", () => {
  const emit = extensionHarness();
  const sections: Record<string, string> = {};
  const options = { selectedTools: ["search", "read"], sections };
  const prompt = "Rename the identifier `legacyFee` to `serviceFee` across every file.";
  emit({ type: "before_agent_start", messageType: "user", prompt, systemPromptOptions: options });
  assert.equal(sections[TASK_ROUTING_SECTION_KEY], taskRoutingTextFor(prompt));
  const first = sections[TASK_ROUTING_SECTION_KEY];
  emit({ type: "before_agent_start", messageType: "custom", message: { role: "custom" }, systemPromptOptions: options });
  assert.equal(sections[TASK_ROUTING_SECTION_KEY], first, "custom turn keeps the same task bytes");
  const inactive = { selectedTools: ["read"], sections: { [TASK_ROUTING_SECTION_KEY]: "stale" } };
  emit({ type: "before_agent_start", messageType: "user", prompt, systemPromptOptions: inactive });
  assert.equal(inactive.sections[TASK_ROUTING_SECTION_KEY], undefined);
});

test("task-routing arms are selectable with expected configuration layers", async () => {
  const { armById, featureLayerForArm } = await import("../../../../benchmarks/agents/arms.ts");
  const { SUITES } = await import("../../../../benchmarks/agents/plan.ts");
  const tgi = armById("TGI");
  const cfqi = armById("CFQI");
  assert.equal(tgi.extensions.some((path) => path.endsWith("task-routing.ts")), true);
  assert.equal(cfqi.extensions.some((path) => path.endsWith("task-routing.ts")), true);
  assert.deepEqual(featureLayerForArm(tgi), {});
  const cfqiLayer = featureLayerForArm(cfqi) as { features?: Record<string, unknown> };
  assert.equal(cfqiLayer.features?.projectContext, true);
  for (const name of ["workflow", "tooling"] as const) {
    const ids = (SUITES[name].selectableArms ?? []).map((arm) => arm.id);
    for (const id of ["TGI", "CFQI"] as const) {
      assert.ok(ids.includes(id), `${name} selects ${id}`);
    }
  }
});
