/**
 * The `read` same-name replacement (A02): the host's own read contract, plus `section` and `key`.
 *
 * ADR-0012 is the permission: one extension registering a built-in's name supersedes it silently
 * and keeps `structuredContent` and `details`, while the host compares neither against the native
 * tool. This tool therefore *is* the contract: `path`, `offset` and `limit` are delegated to the
 * host's own definition — schema objects, description, prompt text, renderers, output schema and
 * error messages included — so the native half cannot drift.
 *
 * `section` and `key` are additions. They resolve through the knowledge provider's public surface,
 * never a second parser, and return either the exact current bytes of one verified span or a
 * reported state: a contradictory combination is rejected by name, and a span that does not verify
 * against the current bytes is reported as stale instead of being returned as current.
 *
 * Registered only by the composition, only in `integration.mode: "replacement"`, and only after the
 * pre-registration environment gate allowed it (`lib/pi/compat/replacement-gate.ts`).
 */

import { isAbsolute, relative, resolve as resolvePath } from "node:path";

import {
  createReadToolDefinition,
  type ExtensionAPI,
  type ReadToolDetails,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import Type, { type Static } from "typebox";

import type { Evidence, EvidenceOutcome, ExtractedUnit, ExtractionState } from "../../../contracts/evidence.ts";
import type { KnowledgeProvider } from "../../../contracts/ports.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import { createKnowledgeProvider } from "../../providers/knowledge/index.ts";
import type { WorkspaceResolution } from "../../workspace/identity.ts";
import { cwdOf, sessionIdsOf, type ToolSessionContext } from "./session-context.ts";

export const READ_REPLACEMENT_TOOL_NAME = "read";

/**
 * The host's own definition, read once for the parts that must not diverge: the parameter objects,
 * the description, the prompt snippet and guidelines, the renderers and the output schema.
 */
const nativeRead = createReadToolDefinition(process.cwd());

export const READ_SECTION_PARAMETER_DESCRIPTION =
  "Markdown heading to return, as its title or as its ancestry joined by ` > ` from the outermost " +
  "title (for example `Project handbook > Configuration`). Returns that heading's exact current bytes.";

export const READ_KEY_PARAMETER_DESCRIPTION =
  'Configuration value to return: an RFC 6901 JSON Pointer for JSON (`""` is the whole document) or ' +
  "the documented key path for YAML and TOML. Returns that value's exact current bytes.";

/** The one sentence added to the host's own description; the native text stays byte-identical. */
export const READ_SELECTOR_DESCRIPTION_SUFFIX =
  "In replacement mode it also returns one Markdown `section` or one configuration `key` sliced from " +
  "the file's current bytes; a selector cannot be combined with offset or limit.";

const readParameters = {
  ...nativeRead.parameters.properties,
  section: Type.Optional(Type.String({ minLength: 1, description: READ_SECTION_PARAMETER_DESCRIPTION })),
  // Empty is a real selector (`""` is the JSON root pointer), so only absence means "no key".
  key: Type.Optional(Type.String({ description: READ_KEY_PARAMETER_DESCRIPTION })),
} as const;

export const ReadReplacementInputSchema = Type.Object(readParameters);
export type ReadReplacementInput = Static<typeof ReadReplacementInputSchema>;

/**
 * The verified span a selector returned. It is the provider's own reference, so a reader can check
 * the bytes against the same hash and range the provider verified.
 */
export interface ReadSelectorDetails {
  readonly selector: "section" | "key";
  readonly value: string;
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly contentHash: string;
  readonly parser: string;
  readonly extraction: ExtractionState;
  /** Markdown only: the heading ancestry, outermost first, that this span was addressed by. */
  readonly headingAncestry?: readonly string[];
  /** YAML and TOML only: the documented key path this span was addressed by. */
  readonly propertyPath?: string;
}

export type ReadReplacementDetails = ReadToolDetails | ReadSelectorDetails | undefined;

/**
 * The deadline a selector read declares. The knowledge provider enforces cancellation through the
 * request signal and its own size bounds; this value exists because `RequestContext` requires one.
 */
export const READ_SELECTOR_DEADLINE_MS = 30_000;

const DEFAULT_DEFAULTS = Object.freeze({ role: "default", modelProfile: "universal" } as const);

export interface ReadReplacementDeps {
  /** Canonical workspace of the call cwd; the composition reuses its own resolver cache. */
  resolveWorkspace(cwd: string): Promise<WorkspaceResolution>;
  /** The knowledge provider factory; the shipped one by default, so there is one parser only. */
  knowledge?(): KnowledgeProvider;
  /** Role and model profile recorded on the request; configuration owns the values. */
  defaults?(): { readonly role: string; readonly modelProfile: string };
}

type Rejected = { readonly status: "rejected"; readonly message: string };

function reject(message: string): Rejected {
  return { status: "rejected", message };
}

type SelectorRequest =
  | { readonly status: "none" }
  | Rejected
  | { readonly status: "selector"; readonly kind: "section" | "key"; readonly value: string };

const PAGING_FIELDS = ["offset", "limit"] as const;

/**
 * Which read a call asks for. A selector is a different request, not a filter on a paged read, so
 * every combination that would leave the answer ambiguous is rejected here, before any read.
 */
function selectorOf(input: ReadReplacementInput): SelectorRequest {
  const hasSection = input.section !== undefined;
  const hasKey = input.key !== undefined;
  if (hasSection && hasKey) {
    return reject('read: "section" and "key" are mutually exclusive; pass exactly one of them.');
  }
  if (!hasSection && !hasKey) {
    return { status: "none" };
  }
  const kind = hasSection ? "section" : "key";
  const paging = PAGING_FIELDS.filter((field) => input[field] !== undefined);
  if (paging.length > 0) {
    const names = paging.map((field) => `"${field}"`).join(" and ");
    return reject(
      `read: "${kind}" cannot be combined with ${names}; a selector returns one whole current span, ` +
        "and offset/limit page a plain read only.",
    );
  }
  return { status: "selector", kind, value: (hasSection ? input.section : input.key) ?? "" };
}

interface SelectorTarget {
  readonly kind: "section" | "key";
  readonly value: string;
  readonly relativePath: string;
}

type SelectorOutcome =
  | { readonly status: "resolved"; readonly text: string; readonly details: ReadSelectorDetails }
  | Rejected
  | { readonly status: "cancelled" };

function labelOf(kind: "section" | "key", value: string): string {
  return `${kind} "${value}"`;
}

function unresolvedNote(unresolved: readonly string[]): string {
  return unresolved.length === 0 ? "" : ` (${unresolved.join(", ")})`;
}

function staleDetail(stale: readonly { readonly reason: string; readonly detail: string }[]): string {
  return stale.map((location) => `${location.reason} (${location.detail})`).join("; ");
}

/**
 * Two headings with the same ancestry path stay two units in the provider, so a duplicate is a
 * reported ambiguity with the ancestry-qualified paths that address each one. An ambiguous answer is
 * never resolved by picking a unit.
 */
function ambiguousMessage(
  target: SelectorTarget,
  items: readonly Evidence[],
): string {
  if (target.kind === "section") {
    const candidates = items.map((item) => item.refs[0]?.unit?.headingAncestry?.join(" > ") ?? target.value);
    return (
      `read: section "${target.value}" is ambiguous in ${target.relativePath}: ${items.length} headings ` +
      `share that title; address one by ancestry: ${candidates.map((candidate) => `"${candidate}"`).join(", ")}`
    );
  }
  const lines = items
    .map((item) => item.refs[0]?.startLine)
    .filter((line): line is number => line !== undefined);
  return (
    `read: key "${target.value}" is ambiguous in ${target.relativePath}: ${items.length} units report ` +
    `that path (lines ${lines.join(", ")}); the provider does not choose between duplicates`
  );
}

function notFoundMessage(target: SelectorTarget, unresolved: readonly string[]): string {
  return (
    `read: ${labelOf(target.kind, target.value)} was not found in ${target.relativePath}` +
    unresolvedNote(unresolved)
  );
}

/** Maps one provider outcome onto the tool's answer, and never returns an unverified span. */
function translate(outcome: EvidenceOutcome, target: SelectorTarget): SelectorOutcome {
  const label = labelOf(target.kind, target.value);
  switch (outcome.status) {
    case "cancelled":
      return { status: "cancelled" };
    case "unsupported":
      return reject(`read: ${label} cannot be resolved from ${target.relativePath}: ${outcome.detail}`);
    case "denied":
      return reject(
        `read: ${label} cannot be resolved from ${target.relativePath}: the path is outside the ` +
          `authorized read roots (${outcome.reason}): ${outcome.detail}`,
      );
    case "timeout":
      return reject(
        `read: ${label} could not be resolved from ${target.relativePath}: the knowledge provider ` +
          `timed out after ${outcome.deadlineMs} ms`,
      );
    case "backend-failure":
      return reject(
        `read: ${label} could not be resolved from ${target.relativePath}: the knowledge provider ` +
          `failed (${outcome.reason}): ${outcome.detail}`,
      );
    case "stale":
      return reject(
        `read: ${label} does not verify against the current bytes of ${target.relativePath}: ` +
          staleDetail(outcome.stale),
      );
    case "no-matches":
      return reject(notFoundMessage(target, outcome.value.unresolved));
    case "ok":
    case "partial":
      break;
  }

  const items = outcome.value.items;
  // A `partial` outcome carries the same limits on the outcome and inside its value; one list is
  // enough, and a reported reason must not be repeated.
  const limits = [...new Set([...outcome.value.limits, ...(outcome.status === "partial" ? outcome.limits : [])])];
  if (items.length === 0) {
    return reject(notFoundMessage(target, outcome.value.unresolved));
  }
  if (items.length > 1 || items.some((item) => item.confidence === "ambiguous")) {
    return reject(ambiguousMessage(target, items));
  }
  const item = items[0];
  if (item === undefined) {
    return reject(notFoundMessage(target, outcome.value.unresolved));
  }
  const ref = item.refs[0];
  if (ref === undefined) {
    return reject(
      `read: ${label} in ${target.relativePath} carried no source reference, so its span cannot be verified`,
    );
  }
  // A span whose first line no longer matches the scanned one degraded to exact lines: the bytes are
  // real, but they are not proof that this is still the unit that was asked for.
  const mismatch = limits.filter(
    (limit) => limit.startsWith("span-mismatch:") || limit.startsWith("json-span-mismatch:"),
  );
  if (mismatch.length > 0) {
    return reject(
      `read: ${label} in ${target.relativePath} did not verify against the current bytes ` +
        `(${mismatch.join(", ")}); the span is reported as stale, not returned as current`,
    );
  }
  const unit: ExtractedUnit | undefined = ref.unit;
  if (unit?.truncated === true) {
    const cut = limits.find((limit) => limit.startsWith("max-lines:") || limit.startsWith("max-bytes:"));
    return reject(
      `read: the ${target.kind} "${target.value}" in ${target.relativePath} is larger than the ` +
        `knowledge provider bound (${cut ?? "unknown bound"}); it is not returned as exact current ` +
        "bytes, use a plain read with offset/limit",
    );
  }
  if (item.kind !== "source" && item.kind !== "document-section" && item.kind !== "configuration") {
    return reject(
      `read: ${label} in ${target.relativePath} resolved to ${item.kind} evidence, which carries no ` +
        "source text; the span is not returned as current bytes",
    );
  }
  return {
    status: "resolved",
    text: item.text,
    details: {
      selector: target.kind,
      value: target.value,
      relativePath: target.relativePath,
      startLine: ref.startLine,
      endLine: ref.endLine,
      contentHash: ref.contentHash,
      parser: unit?.parser ?? "unknown/0",
      extraction: unit?.extraction ?? "structured",
      ...(unit?.headingAncestry === undefined ? {} : { headingAncestry: [...unit.headingAncestry] }),
      ...(unit?.propertyPath === undefined ? {} : { propertyPath: unit.propertyPath }),
    },
  };
}

interface SelectorCall {
  readonly toolCallId: string;
  readonly input: ReadReplacementInput;
  readonly kind: "section" | "key";
  readonly value: string;
  readonly signal: AbortSignal | undefined;
  readonly ctx: unknown;
}

async function resolveSelector(deps: ReadReplacementDeps, call: SelectorCall): Promise<SelectorOutcome> {
  const { kind, value } = call;
  if (call.signal?.aborted === true) {
    return { status: "cancelled" };
  }
  const cwd = cwdOf(call.ctx);
  if (cwd === undefined) {
    return reject(`read: the host did not provide a working directory, so ${labelOf(kind, value)} cannot be resolved`);
  }
  const resolution = await deps.resolveWorkspace(cwd);
  if (resolution.status !== "resolved") {
    return reject(
      `read: the workspace of ${cwd} cannot be resolved (${resolution.reason}): ${resolution.detail}`,
    );
  }
  const workspace = resolution.workspace;
  // The path is resolved the way the native tool resolves it — against the call cwd — and then
  // expressed from the workspace root. A path that leaves the root is refused by the provider's own
  // read authorization instead of being read around it.
  const absolute = isAbsolute(call.input.path) ? resolvePath(call.input.path) : resolvePath(cwd, call.input.path);
  const target: SelectorTarget = { kind, value, relativePath: relative(workspace.root, absolute) || "." };
  const defaults = deps.defaults?.() ?? DEFAULT_DEFAULTS;
  const { sessionId, branchId } = sessionIdsOf(call.ctx as ToolSessionContext | undefined);
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  call.signal?.addEventListener("abort", abort, { once: true });
  const request: RequestContext = {
    workspace,
    sessionId,
    branchId,
    callId: call.toolCallId,
    role: defaults.role,
    modelProfile: defaults.modelProfile,
    authorizedScope: {
      readRoots: [workspace.root],
      allowedTools: [READ_REPLACEMENT_TOOL_NAME],
      policyVersion: "read:selector",
    },
    deadlineMs: READ_SELECTOR_DEADLINE_MS,
    signal: controller.signal,
  };
  const provider = (deps.knowledge ?? createKnowledgeProvider)();
  try {
    const outcome = await provider.extract(
      request,
      kind === "section"
        ? { relativePath: target.relativePath, selector: { section: value } }
        : { relativePath: target.relativePath, selector: { propertyPath: value } },
    );
    return translate(outcome, target);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return reject(`read: ${labelOf(kind, value)} could not be resolved from ${target.relativePath}: ${detail}`);
  } finally {
    call.signal?.removeEventListener("abort", abort);
  }
}

/**
 * The replacement. Everything the host defines is inherited from its own definition; only the
 * parameter set (two added selectors) and the execution differ, and the native execution is what
 * answers a call that names neither selector.
 */
export function createReadReplacementTool(
  deps: ReadReplacementDeps,
): ToolDefinition<typeof ReadReplacementInputSchema, ReadReplacementDetails> {
  const execute: ToolDefinition<typeof ReadReplacementInputSchema, ReadReplacementDetails>["execute"] =
    async (toolCallId, params, signal, onUpdate, ctx) => {
      const selector = selectorOf(params);
      if (selector.status === "rejected") {
        throw new Error(selector.message);
      }
      if (selector.status === "none") {
        const definition = createReadToolDefinition(cwdOf(ctx) ?? process.cwd());
        return await definition.execute(
          toolCallId,
          {
            path: params.path,
            ...(params.offset === undefined ? {} : { offset: params.offset }),
            ...(params.limit === undefined ? {} : { limit: params.limit }),
          },
          signal,
          onUpdate,
          ctx,
        );
      }
      const outcome = await resolveSelector(deps, {
        toolCallId,
        input: params,
        kind: selector.kind,
        value: selector.value,
        signal,
        ctx,
      });
      if (outcome.status === "cancelled") {
        // The host's own cancellation outcome for `read`, byte for byte.
        throw new Error("Operation aborted");
      }
      if (outcome.status === "rejected") {
        throw new Error(outcome.message);
      }
      return {
        content: [{ type: "text", text: outcome.text }],
        details: outcome.details,
        // The native read's structured content is its text; a selector keeps that shape.
        structuredContent: outcome.text,
      };
    };

  const definition = {
    ...nativeRead,
    description: `${nativeRead.description} ${READ_SELECTOR_DESCRIPTION_SUFFIX}`,
    parameters: ReadReplacementInputSchema,
    execute,
  };
  /**
   * One cast, at the seam: the host's own renderers are typed for its details, and they read only
   * their own fields, so a selector result draws exactly as a native one does. Everything else is
   * the host's definition unchanged, and a divergence in the native half fails the fixtures.
   */
  return definition as unknown as ToolDefinition<typeof ReadReplacementInputSchema, ReadReplacementDetails>;
}

/** Registers the tool; the composition decides whether the mode and the gate allow it. */
export function registerReadReplacementTool(
  pi: Pick<ExtensionAPI, "registerTool">,
  deps: ReadReplacementDeps,
): { registered: boolean } {
  pi.registerTool(createReadReplacementTool(deps));
  return { registered: true };
}
