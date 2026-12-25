import assert from "node:assert/strict";
import { test } from "node:test";

import { armById, featureLayerForArm } from "../../../../benchmarks/agents/arms.ts";
import {
  SEARCH_ACTIVITY_RULE_SECTION_KEY,
  SEARCH_ACTIVITY_RULE_TEXT,
  SEARCH_STRICT_RULE_SECTION_KEY,
  SEARCH_STRICT_RULE_TEXT,
  searchStrictRuleExtension,
} from "../../../../benchmarks/agents/extensions/search-strict-rule.ts";

/**
 * Arm SB: S base plus one strict prohibition-style section with bash→search/read bridge examples
 * and cost/turn-efficient search patterns (one combined regex, broad-term paging, context bodies,
 * scoped complete-within-scope trust-and-stop). Section only while `search` is selected,
 * byte-stable every turn, exactly 1199 UTF-8 bytes (budget 1200), exact production parameter
 * names, and trust only in the scoped coverage rule.
 */

interface EventLike {
  type: string;
  systemPrompt: string;
  systemPromptOptions: {
    sections: Record<string, string>;
    selectedTools: string[];
    hiddenTools: string[];
    toolSnippets: Record<string, string>;
    toolGuidelines: Record<string, string[]>;
    promptGuidelines: string[];
    appendSystemPrompt: string;
    cwd: string;
    contextFiles: unknown[];
    skills: unknown[];
  };
}

function event(selectedTools: string[], sections: Record<string, string> = {}): EventLike {
  return {
    type: "before_agent_start",
    systemPrompt: "base system prompt",
    systemPromptOptions: {
      sections: { ...sections },
      selectedTools: [...selectedTools],
      hiddenTools: [],
      toolSnippets: {},
      toolGuidelines: {},
      promptGuidelines: [],
      appendSystemPrompt: "",
      cwd: "/repo",
      contextFiles: [],
      skills: [],
    },
  };
}

function host(): {
  readonly pi: { on(name: string, handler: (event: EventLike) => unknown): () => void };
  readonly handlers: Map<string, Array<(event: EventLike) => unknown>>;
} {
  const handlers = new Map<string, Array<(event: EventLike) => unknown>>();
  return {
    handlers,
    pi: {
      on(name: string, handler: (event: EventLike) => unknown): () => void {
        const list = handlers.get(name) ?? [];
        list.push(handler);
        handlers.set(name, list);
        return () => undefined;
      },
    },
  };
}

function emit(fake: ReturnType<typeof host>, payload: EventLike): unknown {
  let last: unknown;
  for (const handler of fake.handlers.get("before_agent_start") ?? []) {
    last = handler(payload);
  }
  return last;
}

test("SB section: only while search is selected, stable, and removes only its own key when inactive", () => {
  const fake = host();
  searchStrictRuleExtension(fake.pi as never);

  const inactive = event(["read", "bash"], { [SEARCH_STRICT_RULE_SECTION_KEY]: "stale", other: "keep" });
  assert.equal(emit(fake, inactive), undefined);
  assert.equal(inactive.systemPromptOptions.sections[SEARCH_STRICT_RULE_SECTION_KEY], undefined);
  assert.equal(inactive.systemPromptOptions.sections.other, "keep");

  const active = event(["read", "bash", "search"], { other: "keep" });
  assert.equal(emit(fake, active), undefined, "never returns a forced systemPrompt");
  assert.equal(active.systemPrompt, "base system prompt");
  assert.equal(active.systemPromptOptions.sections[SEARCH_STRICT_RULE_SECTION_KEY], SEARCH_STRICT_RULE_TEXT);
  assert.equal(active.systemPromptOptions.sections.other, "keep");

  const before = JSON.stringify(active);
  emit(fake, active);
  assert.equal(JSON.stringify(active), before, "byte-identical on repeated turns");
});

test("the activity rule section is added only when activity_search is selected and removed otherwise", () => {
  const fake = host();
  searchStrictRuleExtension(fake.pi as never);
  const without = event(["read", "bash", "search"], { [SEARCH_ACTIVITY_RULE_SECTION_KEY]: "stale" });
  emit(fake, without);
  assert.equal(without.systemPromptOptions.sections[SEARCH_ACTIVITY_RULE_SECTION_KEY], undefined);
  const withActivity = event(["read", "bash", "search", "activity_search"]);
  emit(fake, withActivity);
  assert.equal(withActivity.systemPromptOptions.sections[SEARCH_ACTIVITY_RULE_SECTION_KEY], SEARCH_ACTIVITY_RULE_TEXT);
  assert.equal(withActivity.systemPromptOptions.sections[SEARCH_STRICT_RULE_SECTION_KEY], SEARCH_STRICT_RULE_TEXT);
  assert.match(SEARCH_ACTIVITY_RULE_TEXT, /bug fix\/triage/);
  assert.match(SEARCH_ACTIVITY_RULE_TEXT, /skip for direct known-file/);
});

test("SC reuses the SB strict rule: same extension, search selected, CIE provider layer only", () => {
  const sc = armById("SC");
  const sb = armById("SB");
  assert.deepEqual(sc.extensions, sb.extensions, "SC loads the identical strict-rule extension as SB");
  assert.ok(sc.tools.includes("search"), "SC selects search, so the section fires");
  assert.deepEqual(featureLayerForArm(sc), { providers: { structural: "cie" } });
  const fake = host();
  searchStrictRuleExtension(fake.pi as never);
  const active = event([...sc.tools]);
  emit(fake, active);
  assert.equal(
    active.systemPromptOptions.sections[SEARCH_STRICT_RULE_SECTION_KEY],
    SEARCH_STRICT_RULE_TEXT,
    "strict section applies under SC exactly as under SB",
  );
});

test("SB section: strict prohibition, bridge examples, exact production params, byte budget", () => {
  const text = SEARCH_STRICT_RULE_TEXT;
  const bytes = Buffer.byteLength(text, "utf8");
  assert.ok(bytes <= 1200, `section fits the 1200-byte budget (got ${bytes})`);
  assert.equal(bytes, 1198, "section is exactly the pinned 1198 UTF-8 bytes");
  assert.match(text, /NEVER/i, "prohibition-style strict rule");
  assert.match(text, /prohibit/i);
  for (const cmd of ["cat", "grep", "rg", "sed", "find", "ls", "awk"]) {
    assert.ok(text.includes(cmd), `names bash ${cmd}`);
  }
  assert.match(text, /builds, tests, git/i, "builds/tests/git remain bash");
  // Bridge examples with production parameter names.
  assert.ok(text.includes('search({query:"X"})'), "multi-grep exploration -> one search query");
  assert.ok(text.includes('search({query:"who calls X?"})'), "relation question form");
  assert.ok(
    text.includes('search({query:"who calls X and which tests cover X?"})'),
    "same-anchor definition+callers+tests in one combined query",
  );
  assert.ok(text.includes('search({query:"src/**/*.ts"})'), "path/glob listing form");
  assert.ok(text.includes('read({path:"big.ts",reads:[{outline:true}]})'), "outline form");
  assert.ok(
    text.includes('read({path:"big.ts",reads:[{offset:10,limit:20}]})'),
    "batched reads with offsets form",
  );
  // Cost/turn efficiency: combined regex, broad-term paging, context bodies (no per-anchor/per-scope loops).
  assert.ok(
    text.includes('search({query:"(stringify|toJSON)",regex:true,scope:"packages"})'),
    "multi-anchor in ONE combined regex query",
  );
  assert.match(
    text,
    /ONE combined regex for anchors, never loop search per package\/scope in codemode/,
    "never loop search per package/scope inside codemode",
  );
  assert.ok(
    text.includes('search({query:"X",output_mode:"files_with_matches"})'),
    "broad term starts with files_with_matches",
  );
  assert.match(
    text,
    /\(or count\), narrow scope\/limit; page limit\/offset, no repeat\/per-scope scans/,
    "broad term: count alternative, then narrow and page with limit/offset",
  );
  assert.ok(text.includes('search({query:"X",context:2})'), "source context via context:2");
  assert.match(text, /relations \(who calls X\?\) context:2/, "structural relations also use context:2");
  assert.match(
    text,
    /no follow-up reads if enough; don't read files\/results already shown/,
    "bodies returned in-context; do not re-read already-shown results",
  );
  assert.equal(/search_many/.test(text), false, "no search_many companion is claimed");
  assert.equal(/\bcommand:/.test(text), false, "no command knob guidance");
  // Caveats, and trust scoped to the coverage rule only.
  assert.match(text, /direct/, "direct-callers caveat");
  assert.match(text, /static/, "static-tests caveat");
  assert.equal(text.match(/trust/gi)?.length, 1, "trust appears only in the scoped coverage rule");
  assert.match(
    text,
    /trust complete-within-scope if no Limitations\/Unresolved, no failed\/unavailable provider/,
    "scoped trust: complete-within-scope with no Limitations/Unresolved and no failed/unavailable provider",
  );
  assert.match(text, /complete, stop, don't re-enumerate/, "scoped trust stops re-enumeration");
  assert.match(text, /Partial: obey named limit once, narrow\/page once/, "partial: obey named limit once, narrow/page once");
  assert.equal(
    /(?<![\w])mode:/.test(text),
    false,
    "no standalone mode parameter claimed (output_mode: is a real text parameter)",
  );
});
