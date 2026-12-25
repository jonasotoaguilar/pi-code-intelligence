/**
 * The `rewrite` façade (T2, S1-S2/S4): the typed tool definition the composition registers when
 * `features.rewrite` is on, binding the preview factory (`rewrite.ts`) and frozen-plan apply
 * engine (`rewrite-apply.ts`) into one flat lifecycle without owning either engine's rules.
 *
 * Forms are mutually exclusive and enforced here, not by a root schema union: `{scope, oldText,
 * newText}` previews a literal replacement, `{scope, pattern, replacement}` previews a
 * syntax-aware (AST) replacement in the registered grammars' files (see `ast-languages.ts`), and `{planRef}` applies
 * the one pending frozen plan a preview issued. A caller never supplies the frozen plan
 * itself — a raw plan, an unknown field, or preview fields beside `planRef` are a typed error
 * that changes nothing, pending plan included.
 *
 * Plan lifecycle: one pending plan per tool instance, bound to the workspace resolved for its
 * preview. A matching `planRef` is consumed synchronously, before any awaited revalidation or
 * apply, so a concurrent duplicate can only be denied. A new preview replaces the pending plan
 * (even when it issues none), and a generation counter invalidates a preview that resolves after
 * `clearPendingPlan()` or a newer preview raced it; the composition calls `clearPendingPlan()`
 * on session start/shutdown/tree navigation. Clearing also aborts the session-lifetime signal
 * captured by an already-consumed apply before its authorization await (paired with the host
 * call signal and passed through the engine), so a cleared session can never write afterwards;
 * the controller then rotates for the next session, and edits already committed stay reported
 * as edited — cancellation never rolls back. No plan is issued for incomplete coverage, no
 * matches, or a target whose transformed size exceeds the preview bound.
 *
 * Admission is explicit and fails closed: the composition supplies `activeWorkspace`, which
 * resolves only the current active workspace (no caller-named workdir). Each call
 * resolves it fresh, exactly once; that one root is injected into the preview factory and handed
 * to the apply engine as its authorization, so preview and apply cannot name different roots.
 *
 * Every outcome returns bounded `structuredContent` discriminated by `outcome`
 * (`preview`/`applied`/`denied`/`error`) mirroring the host result in `details`, with friendly
 * text from the engines. Snapshot hashes, the frozen plan and canonical absolute roots never
 * enter the typed output; a partial apply is an `error` whose files say edited/failed/
 * notAttempted honestly (the later mutation observer consumes the same per-file list).
 * The composition owns registration, the feature flag and session-boundary clearing; this
 * factory itself registers nothing.
 */

import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";

import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import Type, { type Static } from "typebox";

import type { WorkspaceIdentity } from "../../../contracts/workspace.ts";
import { isWorkspaceIdentity } from "../../../contracts/workspace.ts";
import {
  applyRewriteFrozenPlan,
  createRewriteFrozenPlan,
  type RewriteApplyOptions,
  type RewriteFrozenPlan,
} from "./rewrite-apply.ts";
import type { AstBackendLoader } from "./rewrite-ast.ts";
import { cwdOf } from "./session-context.ts";
import {
  createRewritePreviewTool,
  REWRITE_AST_TEXT_TYPE_MESSAGE,
  REWRITE_OLD_TEXT_TYPE_MESSAGE,
  REWRITE_SCOPE_REQUIRED_MESSAGE,
  REWRITE_TOOL_NAME,
  type RewritePreviewDetails,
} from "./rewrite.ts";

const strict = { additionalProperties: false } as const;
const nonEmpty = Type.String({ minLength: 1 });

/** Input fields of the one flat root; the handler enforces exactly one of the two forms. */
export const RewriteToolInputSchema = Type.Object(
  {
    scope: Type.Optional(
      Type.String({
        minLength: 1,
        description:
          "Workspace-relative dir/file to preview; required; no whole-workspace default.",
      }),
    ),
    oldText: Type.Optional(
      Type.String({ description: "Literal text to find (case-sensitive; every occurrence; preview form)." }),
    ),
    newText: Type.Optional(
      Type.String({ description: "Literal replacement (preview form)." }),
    ),
    pattern: Type.Optional(
      Type.String({
        description:
          "AST pattern matching one node with $NAME/$$NAME captures (registered grammars only; not with oldText/newText).",
      }),
    ),
    replacement: Type.Optional(
      Type.String({
        description:
          "AST replacement template ($NAME captures; empty deletes; preview form).",
      }),
    ),
    planRef: Type.Optional(
      Type.String({
        minLength: 1,
        description:
          "planRef from a preview result (apply form; alone; never with preview fields).",
      }),
    ),
  },
  strict,
);
export type RewriteToolInput = Static<typeof RewriteToolInputSchema>;

/** One previewed target as published: where, how often, bounded snippets — never its snapshot hash. */
export const RewriteToolPreviewTargetSchema = Type.Object(
  {
    path: nonEmpty,
    occurrences: Type.Integer({ minimum: 1 }),
    beforePreview: Type.String(),
    afterPreview: Type.String(),
    previewTruncated: Type.Boolean(),
    omittedBeforeChars: Type.Integer({ minimum: 0 }),
    omittedOriginalAfterChars: Type.Integer({ minimum: 0 }),
    omittedAfterChars: Type.Integer({ minimum: 0 }),
    transformedLengthChars: Type.Integer({ minimum: 0 }),
    outputExceedsBound: Type.Boolean(),
    /** AST form only: nested/overlapping matches skipped in favor of the outermost match. */
    skippedNestedMatches: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  strict,
);
export type RewriteToolPreviewTarget = Static<typeof RewriteToolPreviewTargetSchema>;

/** One entry the preview surfaced but did not open, with the policy/inspection reason. */
export const RewriteToolIneligibleSchema = Type.Object({ path: nonEmpty, reason: nonEmpty }, strict);
export type RewriteToolIneligible = Static<typeof RewriteToolIneligibleSchema>;

/** One planned file's apply outcome; a failed file never claims the ones after it were attempted. */
export const RewriteToolFileSchema = Type.Object(
  {
    path: nonEmpty,
    status: Type.Union([Type.Literal("edited"), Type.Literal("failed"), Type.Literal("notAttempted")]),
    occurrences: Type.Optional(Type.Integer({ minimum: 1 })),
    error: Type.Optional(Type.String()),
  },
  strict,
);
export type RewriteToolFile = Static<typeof RewriteToolFileSchema>;

const rewritePreviewFields = {
  /** Present only for the syntax-aware preview form. */
  mode: Type.Optional(Type.Union([Type.Literal("literal"), Type.Literal("ast")])),
  scope: nonEmpty,
  complete: Type.Boolean(),
  capped: Type.Boolean(),
  capReason: Type.Optional(nonEmpty),
  coverageIncomplete: Type.Boolean(),
  incompleteReason: Type.Optional(nonEmpty),
  targets: Type.Array(RewriteToolPreviewTargetSchema),
  ineligible: Type.Array(RewriteToolIneligibleSchema),
  /** Entries past the published ineligible bound, counted so truncation is never silent. */
  omittedIneligible: Type.Integer({ minimum: 0 }),
  scannedFiles: Type.Integer({ minimum: 0 }),
  scannedBytes: Type.Integer({ minimum: 0 }),
  /** Present only when this preview issued the pending plan an apply call must name. */
  planRef: Type.Optional(nonEmpty),
} as const;

const rewriteAppliedFields = {
  files: Type.Array(RewriteToolFileSchema, { minItems: 1 }),
  edited: Type.Integer({ minimum: 0 }),
  failed: Type.Integer({ minimum: 0 }),
  notAttempted: Type.Integer({ minimum: 0 }),
} as const;

/**
 * The typed result of every call, success or refusal: a preview (with or without a plan), an
 * applied plan, a denial before anything ran, or an error — including a partial apply, whose
 * `files` carry the honest per-file outcomes. No snapshot hash, frozen plan or absolute root is
 * ever a field here.
 */
export const RewriteToolOutputSchema = Type.Union([
  Type.Object({ outcome: Type.Literal("preview"), ...rewritePreviewFields }, strict),
  Type.Object({ outcome: Type.Literal("applied"), ...rewriteAppliedFields }, strict),
  Type.Object({ outcome: Type.Literal("denied"), message: nonEmpty }, strict),
  Type.Object(
    {
      outcome: Type.Literal("error"),
      message: nonEmpty,
      files: Type.Optional(Type.Array(RewriteToolFileSchema)),
      edited: Type.Optional(Type.Integer({ minimum: 0 })),
      failed: Type.Optional(Type.Integer({ minimum: 0 })),
      notAttempted: Type.Optional(Type.Integer({ minimum: 0 })),
    },
    strict,
  ),
]);
export type RewriteToolOutput = Static<typeof RewriteToolOutputSchema>;
export type RewriteToolPreviewOutput = Extract<RewriteToolOutput, { outcome: "preview" }>;
export type RewriteToolAppliedOutput = Extract<RewriteToolOutput, { outcome: "applied" }>;

/** Ineligible entries published per preview; the engine's own entry bound stays the outer limit. */
export const REWRITE_PROMPT_SNIPPET = "Rewrite with rewrite: preview a scope, then apply {planRef}";

export const REWRITE_PROMPT_GUIDELINES: readonly string[] = [
  "For a multi-file rename/AST change across unknown or many files (a python/sed loop): rewrite preview then {planRef} apply; for one/few known files use edit files[]/replace_all.",
];

export const REWRITE_TOOL_MAX_INELIGIBLE = 100;

const OPERATION_ABORTED = "Operation aborted";

export const REWRITE_TOOL_PLAN_UNKNOWN_MESSAGE =
  "rewrite: planRef does not name the pending preview plan (unknown, already consumed, or cleared); " +
  "nothing was applied. Preview again and apply the new planRef.";

export const REWRITE_TOOL_PLAN_REF_TYPE_MESSAGE =
  'rewrite: "planRef" must be the non-empty string issued by a preview; a raw plan is never accepted.';

export const REWRITE_TOOL_SESSION_CLEARED_MESSAGE =
  "rewrite: the session was cleared while this apply was awaiting authorization, so nothing was applied; " +
  "preview again in the current session.";

export const REWRITE_TOOL_FORM_MESSAGE =
  'rewrite: the only forms are {scope, oldText, newText} or {scope, pattern, replacement} to preview, ' +
  'or {planRef} to apply; "planRef" is mutually exclusive with "scope", "oldText", "newText", "pattern" ' +
  'and "replacement", and the literal and syntax-aware pairs are mutually exclusive; nothing was changed.';

/** The one admission refusal, worded for the form that was denied and leaking no resolved path. */
export function rewriteToolAdmissionDeniedMessage(action: "previewed" | "applied"): string {
  return (
    `rewrite: no current active workspace is available, so nothing was ${action}; ` +
    "the call was denied before any file was touched."
  );
}

export interface RewriteToolDeps {
  /**
   * The current active workspace, resolved fresh by the host composition on every call.
   * `cwd` is the host-reported call working directory (`undefined` when the host reported none),
   * passed through so the composition resolves that exact cwd instead of falling back to
   * `process.cwd()`; it is never model-controlled, and a caller still cannot name an arbitrary
   * workdir. `undefined`, a throw, or a malformed identity denies the call before any file is touched.
   */
  activeWorkspace(cwd: string | undefined): Promise<WorkspaceIdentity | undefined>;
  /** Test seam only, passed to the apply engine; the composition never supplies it. */
  beforeWrite?: RewriteApplyOptions["beforeWrite"];
  /** Test seam only, passed to both engines; the composition never supplies it. */
  loadAstBackend?: AstBackendLoader;
  /** Session read-snapshot registry (T1), forwarded to the apply engine's refresh. */
  snapshots?: RewriteApplyOptions["snapshots"];
}

/**
 * What the composition wires: `definition` is the tool registered behind the feature flag and
 * host permissions, and `clearPendingPlan()` is called on session start, shutdown and tree
 * navigation so no plan outlives the transcript position that issued it.
 */
export interface RewriteToolHandle {
  readonly definition: ToolDefinition<typeof RewriteToolInputSchema, RewriteToolOutput>;
  clearPendingPlan(): void;
}

interface PendingPlan {
  readonly planRef: string;
  readonly plan: RewriteFrozenPlan;
}

const INPUT_FIELDS: ReadonlySet<string> = new Set(["scope", "oldText", "newText", "pattern", "replacement", "planRef"]);

type FormCheck =
  | { readonly kind: "preview"; readonly scope: string; readonly oldText: string; readonly newText: string }
  | { readonly kind: "previewAst"; readonly scope: string; readonly pattern: string; readonly replacement: string }
  | { readonly kind: "apply"; readonly planRef: string }
  | { readonly kind: "invalid"; readonly message: string };

function invalid(message: string): FormCheck {
  return { kind: "invalid", message };
}

/**
 * The flat-root form rule, checked synchronously before any state changes: exactly the preview
 * triple or a lone string `planRef`, and no field outside the published schema (a raw plan
 * included). A refused form consumes nothing — a pending plan survives a malformed call.
 */
function checkForm(params: unknown): FormCheck {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return invalid(REWRITE_TOOL_FORM_MESSAGE);
  }
  const record = params as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!INPUT_FIELDS.has(key)) {
      return invalid(
        `rewrite: unknown field "${key}"; the only forms are {scope, oldText, newText} or ` +
          '{scope, pattern, replacement} to preview or {planRef} to apply, and a raw plan is never accepted; nothing was changed.',
      );
    }
  }
  const present = (field: string): boolean => record[field] !== undefined;
  if (present("planRef")) {
    if (
      present("scope") ||
      present("oldText") ||
      present("newText") ||
      present("pattern") ||
      present("replacement")
    ) {
      return invalid(REWRITE_TOOL_FORM_MESSAGE);
    }
    const planRef = record["planRef"];
    if (typeof planRef !== "string" || planRef.trim() === "") return invalid(REWRITE_TOOL_PLAN_REF_TYPE_MESSAGE);
    return { kind: "apply", planRef };
  }
  const scope = record["scope"];
  if (typeof scope !== "string" || scope.trim() === "") return invalid(REWRITE_SCOPE_REQUIRED_MESSAGE);
  const hasLiteral = present("oldText") || present("newText");
  const hasAst = present("pattern") || present("replacement");
  if (hasLiteral && hasAst) return invalid(REWRITE_TOOL_FORM_MESSAGE);
  if (hasAst) {
    const pattern = record["pattern"];
    const replacement = record["replacement"];
    if (typeof pattern !== "string" || typeof replacement !== "string") return invalid(REWRITE_AST_TEXT_TYPE_MESSAGE);
    return { kind: "previewAst", scope, pattern, replacement };
  }
  const oldText = record["oldText"];
  const newText = record["newText"];
  if (typeof oldText !== "string" || typeof newText !== "string") return invalid(REWRITE_OLD_TEXT_TYPE_MESSAGE);
  return { kind: "preview", scope, oldText, newText };
}

/** Strips a resolved root (and roots under it) out of engine text so no canonical path is published. */
function scrubRoots(value: string, roots: readonly string[]): string {
  let out = value;
  for (const root of roots) {
    if (root === "") continue;
    out = out.split(`${root}/`).join("");
    out = out.split(root).join(".");
  }
  return out;
}

/** A message safe to publish: roots scrubbed, length bounded. */
function boundedMessage(message: string, roots: readonly string[]): string {
  const scrubbed = scrubRoots(message, roots);
  return scrubbed.length <= 2_048 ? scrubbed : `${scrubbed.slice(0, 2_048)}…`;
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Whether a preview-engine refusal is a confinement denial rather than a plain error. The
 * engine's scope-denied sentence is its public refusal; matching its distinctive clause keeps
 * validation failures (empty oldText, identical pair, …) as errors.
 */
function isScopeDenial(message: string): boolean {
  return message.includes("is outside the workspace or resolves through a symlink");
}

function compactPreviewText(details: RewritePreviewDetails, planLine: string): string {
  const totalOccurrences = details.targets.reduce((sum, target) => sum + target.occurrences, 0);
  const overBound = details.targets.filter((target) => target.outputExceedsBound).length;
  const lines = [
    `[rewrite preview: ${String(details.targets.length)} target(s), ${String(totalOccurrences)} occurrence(s); scope ${details.scope}; complete=${String(details.complete)}${details.capped ? `, capped=${details.capReason ?? "yes"}` : ""}${details.coverageIncomplete ? `, coverage-incomplete=${details.incompleteReason ?? "yes"}` : ""}${overBound > 0 ? `, over-bound=${String(overBound)}` : ""}]`,
  ];
  for (const target of details.targets.slice(0, 20)) {
    lines.push(`- ${target.path}: ${String(target.occurrences)} occurrence(s)`);
  }
  if (details.targets.length > 20) lines.push(`- ... +${String(details.targets.length - 20)} target(s)`);
  if (details.ineligible.length > 0) {
    const shown = details.ineligible.slice(0, 5).map((entry) => `${entry.path} (${entry.reason})`).join(", ");
    lines.push(`Ineligible: ${shown}${details.ineligible.length > 5 ? ` +${String(details.ineligible.length - 5)} more` : ""}`);
  }
  lines.push(planLine);
  return lines.join("\n");
}

function previewOutput(
  details: RewritePreviewDetails,
  planRef: string | undefined,
): RewriteToolPreviewOutput {
  const ineligible = details.ineligible.slice(0, REWRITE_TOOL_MAX_INELIGIBLE);
  return {
    outcome: "preview",
    ...(details.mode === undefined ? {} : { mode: details.mode }),
    scope: details.scope,
    complete: details.complete,
    capped: details.capped,
    ...(details.capReason === undefined ? {} : { capReason: details.capReason }),
    coverageIncomplete: details.coverageIncomplete,
    ...(details.incompleteReason === undefined ? {} : { incompleteReason: details.incompleteReason }),
    targets: details.targets.map((target) => ({
      path: target.path,
      occurrences: target.occurrences,
      beforePreview: target.beforePreview,
      afterPreview: target.afterPreview,
      previewTruncated: target.previewTruncated,
      omittedBeforeChars: target.omittedBeforeChars,
      omittedOriginalAfterChars: target.omittedOriginalAfterChars,
      omittedAfterChars: target.omittedAfterChars,
      transformedLengthChars: target.transformedLengthChars,
      outputExceedsBound: target.outputExceedsBound,
      ...(target.skippedNestedMatches === undefined
        ? {}
        : { skippedNestedMatches: target.skippedNestedMatches }),
    })),
    ineligible: ineligible.map((entry) => ({ path: entry.path, reason: entry.reason })),
    omittedIneligible: details.ineligible.length - ineligible.length,
    scannedFiles: details.scannedFiles,
    scannedBytes: details.scannedBytes,
    ...(planRef === undefined ? {} : { planRef }),
  };
}

function applyFiles(
  entries: readonly { path: string; status: string; occurrences?: number; error?: string }[],
  roots: readonly string[],
): RewriteToolFile[] {
  return entries.map((entry) => ({
    path: entry.path,
    status: entry.status as RewriteToolFile["status"],
    ...(entry.occurrences === undefined ? {} : { occurrences: entry.occurrences }),
    ...(entry.error === undefined ? {} : { error: boundedMessage(entry.error, roots).slice(0, 512) }),
  }));
}

/**
 * The façade factory. It registers nothing itself: the composition registers `definition` behind
 * the default-on feature flag and host permissions and calls `clearPendingPlan()` on session
 * start, shutdown and tree navigation.
 */
export function createRewriteTool(deps: RewriteToolDeps): RewriteToolHandle {
  let pending: PendingPlan | undefined;
  let generation = 0;
  // One controller per session lifetime: an apply captures its signal before awaiting
  // authorization, and clearing aborts that signal then rotates in a fresh controller.
  let sessionController = new AbortController();

  const freshWorkspace = async (cwd: string | undefined): Promise<WorkspaceIdentity | undefined> => {
    try {
      const active = (deps as RewriteToolDeps | undefined)?.activeWorkspace;
      if (typeof active !== "function") return undefined;
      const workspace = await active.call(deps, cwd);
      if (!isWorkspaceIdentity(workspace) || !isAbsolute(workspace.root)) return undefined;
      return workspace;
    } catch {
      return undefined;
    }
  };

  const clearPendingPlan = (): void => {
    pending = undefined;
    generation += 1;
    sessionController.abort();
    sessionController = new AbortController();
  };

  const resultFor = (
    output: RewriteToolOutput,
    text: string,
  ): Record<string, unknown> => ({
    content: [{ type: "text", text }],
    details: output,
    structuredContent: output,
    ...(output.outcome === "denied" || output.outcome === "error" ? { isError: true } : {}),
  });

  const denied = (message: string, roots: readonly string[] = []): Record<string, unknown> => {
    const clean = boundedMessage(message, roots);
    return resultFor({ outcome: "denied", message: clean }, clean);
  };

  const errored = (
    message: string,
    roots: readonly string[] = [],
    extra: Partial<Extract<RewriteToolOutput, { outcome: "error" }>> = {},
    text?: string,
  ): Record<string, unknown> => {
    const clean = boundedMessage(message, roots);
    // The optional text is an engine's own bounded rendering; only its roots are scrubbed.
    return resultFor({ outcome: "error", message: clean, ...extra }, text === undefined ? clean : scrubRoots(text, roots));
  };

  const runPreview = async (
    form: Extract<FormCheck, { kind: "preview" | "previewAst" }>,
    toolCallId: string,
    signal: AbortSignal | undefined,
    cwd: string | undefined,
  ): Promise<Record<string, unknown>> => {
    // Latest-preview-wins: this call becomes the generation every earlier in-flight
    // preview must match to issue a plan, taken before any await.
    const ownGeneration = (generation += 1);
    const workspace = await freshWorkspace(cwd);
    if (workspace === undefined) return denied(rewriteToolAdmissionDeniedMessage("previewed"));
    const roots = [workspace.root];
    if (signal?.aborted === true) return errored(OPERATION_ABORTED, roots);

    // Factory injection: the preview reads only through this call's one fresh root.
    const previewTool = createRewritePreviewTool({
      resolveWorkspace: async () => ({ status: "resolved", workspace }),
      ...(deps.loadAstBackend === undefined ? {} : { loadAstBackend: deps.loadAstBackend }),
    });
    let details: RewritePreviewDetails;
    try {
      const previewResult = await previewTool.execute(
        toolCallId,
        form.kind === "previewAst"
          ? { scope: form.scope, pattern: form.pattern, replacement: form.replacement }
          : { scope: form.scope, oldText: form.oldText, newText: form.newText },
        signal,
        undefined,
        { cwd: workspace.root } as never,
      );
      details = previewResult.details as RewritePreviewDetails;
    } catch (error) {
      const message = errorMessageOf(error);
      return isScopeDenial(message) ? denied(message, roots) : errored(message, roots);
    }

    const raced = ownGeneration !== generation;
    let planRef: string | undefined;
    let noPlanReason: string | undefined;
    if (raced) {
      noPlanReason = "this preview was superseded or cleared while it resolved";
    } else {
      // A completed new preview replaces the previous plan even when it issues none; the
      // generation is checked and the old plan dropped in the same synchronous step, so a
      // newer preview that already stored its plan can never be cleared by this one.
      pending = undefined;
      const oversized = details.targets.some((target) => target.outputExceedsBound);
      if (details.complete && details.targets.length > 0 && !oversized) {
        try {
          const canonicalRoot = await realpath(workspace.root);
          if (ownGeneration === generation) {
            const plan =
              form.kind === "previewAst"
                ? createRewriteFrozenPlan({
                    workspace: { id: workspace.id, canonicalRoot },
                    targets: details.targets.map((target) => ({
                      path: target.path,
                      contentHash: target.snapshot.contentHash,
                      byteLength: target.snapshot.byteLength,
                      occurrences: target.occurrences,
                      ...(target.spanSignature === undefined ? {} : { spanSignature: target.spanSignature }),
                    })),
                    form: "ast",
                    pattern: form.pattern,
                    replacement: form.replacement,
                  })
                : createRewriteFrozenPlan({
                    workspace: { id: workspace.id, canonicalRoot },
                    targets: details.targets.map((target) => ({
                      path: target.path,
                      contentHash: target.snapshot.contentHash,
                      byteLength: target.snapshot.byteLength,
                      occurrences: target.occurrences,
                    })),
                    oldText: form.oldText,
                    newText: form.newText,
                  });
            planRef = randomUUID();
            pending = { planRef, plan };
          } else {
            noPlanReason = "this preview was superseded or cleared while it resolved";
          }
        } catch (error) {
          return errored(errorMessageOf(error), roots);
        }
      } else if (!details.complete) {
        noPlanReason = "coverage is incomplete, so absence from the targets is not proof of no match";
      } else if (details.targets.length === 0) {
        noPlanReason = "nothing matched";
      } else {
        noPlanReason = "a transformed target exceeds the output bound";
      }
    }

    const output = previewOutput(details, planRef);
    const planLine =
      planRef !== undefined
        ? `[rewrite preview: planRef "${planRef}" — apply exactly this preview with {"planRef": "${planRef}"}; no files were changed]`
        : `[rewrite preview: no plan was issued (${noPlanReason ?? "no plan"}); preview again to apply]`;
    return resultFor(output, scrubRoots(compactPreviewText(details, planLine), roots));
  };

  const runApply = async (
    form: Extract<FormCheck, { kind: "apply" }>,
    signal: AbortSignal | undefined,
    cwd: string | undefined,
  ): Promise<Record<string, unknown>> => {
    // Synchronous consumption, before any await: a duplicate call — concurrent or later —
    // finds no pending plan and is denied, whatever revalidation then decides. The session
    // signal is captured in the same synchronous step, before the authorization await below.
    if (pending === undefined || pending.planRef !== form.planRef) {
      return denied(REWRITE_TOOL_PLAN_UNKNOWN_MESSAGE);
    }
    const plan = pending.plan;
    const sessionSignal = sessionController.signal;
    pending = undefined;
    generation += 1;
    const roots = [plan.workspace.canonicalRoot];
    const applySignal = signal === undefined ? sessionSignal : AbortSignal.any([sessionSignal, signal]);
    const workspace = await freshWorkspace(cwd);
    // A clear during authorization refuses the apply, even if the same workspace returned.
    if (sessionSignal.aborted) return denied(REWRITE_TOOL_SESSION_CLEARED_MESSAGE, roots);
    if (applySignal.aborted) return errored(OPERATION_ABORTED, roots);
    if (workspace === undefined) return denied(rewriteToolAdmissionDeniedMessage("applied"), roots);
    roots.push(workspace.root);

    let applyResult;
    try {
      applyResult = await applyRewriteFrozenPlan(
        plan,
        { workspace },
        {
          signal: applySignal,
          ...(deps.beforeWrite === undefined ? {} : { beforeWrite: deps.beforeWrite }),
          ...(deps.loadAstBackend === undefined ? {} : { loadAstBackend: deps.loadAstBackend }),
          ...(deps.snapshots === undefined ? {} : { snapshots: deps.snapshots }),
        },
      );
    } catch (error) {
      const message = errorMessageOf(error);
      // An engine throw happens before any committed edit (partials return instead).
      if (sessionSignal.aborted && message === OPERATION_ABORTED) {
        return denied(REWRITE_TOOL_SESSION_CLEARED_MESSAGE, roots);
      }
      return message.includes("does not match the frozen plan's workspace")
        ? denied(message, roots)
        : errored(message, roots);
    }

    const files = applyFiles(applyResult.entries, roots);
    const text = scrubRoots(applyResult.text, roots);
    if (applyResult.failed > 0 || applyResult.notAttempted > 0) {
      const aborted = applyResult.aborted === true ? " The apply was aborted." : "";
      return errored(
        `rewrite apply partially failed: ${String(applyResult.edited)} edited, ${String(applyResult.failed)} failed, ` +
          `${String(applyResult.notAttempted)} not attempted; not atomic — edited files stay edited and there is no rollback.${aborted}`,
        roots,
        {
          files,
          edited: applyResult.edited,
          failed: applyResult.failed,
          notAttempted: applyResult.notAttempted,
        },
        text,
      );
    }
    return resultFor(
      {
        outcome: "applied",
        files,
        edited: applyResult.edited,
        failed: applyResult.failed,
        notAttempted: applyResult.notAttempted,
      },
      text,
    );
  };

  const execute = async (
    toolCallId: string,
    params: RewriteToolInput,
    signal: AbortSignal | undefined,
    _onUpdate: unknown,
    ctx: unknown,
  ): Promise<Record<string, unknown>> => {
    const form = checkForm(params as unknown);
    if (form.kind === "invalid") return errored(form.message);
    // The host-reported cwd (never model input) is the only cwd admission ever sees.
    const cwd = cwdOf(ctx);
    // The second branch is reached only after the synchronous consumption inside runApply's
    // opening step — runApply runs synchronously up to its first await, so no duplicate
    // apply call can interleave before the pending plan is gone.
    return form.kind === "apply" ? runApply(form, signal, cwd) : runPreview(form, toolCallId, signal, cwd);
  };

  const definition = {
    name: REWRITE_TOOL_NAME,
    label: "Rewrite",
    description:
      "Preview a scoped replacement, then apply {planRef}. Use rewrite for a multi-file rename/AST rewrite across unknown/many files (what a python/sed loop would do): preview names files/counts/snippets and writes nothing; {planRef} alone applies that exact set and revalidates files. For one/few known files use edit (files[]/replace_all). Literal preview: {scope,oldText,newText}; AST preview: {scope,pattern,replacement} matches one node ($NAME/$$$NAME captures) in registered grammars; others ineligible. Examples: rewrite({scope:\"src\",oldText:\"foo\",newText:\"bar\"}); rewrite({scope:\"src\",pattern:\"console.log($A)\",replacement:\"logger.log($A)\"}); rewrite({planRef}). PHP/Vue syntax-aware is unsupported. Forms are mutually exclusive; raw plans are refused; apply is not atomic and reports edited/failed/notAttempted.",
    promptSnippet: REWRITE_PROMPT_SNIPPET,
    promptGuidelines: [...REWRITE_PROMPT_GUIDELINES],
    parameters: RewriteToolInputSchema,
    outputSchema: RewriteToolOutputSchema,
    execute,
  } as unknown as ToolDefinition<typeof RewriteToolInputSchema, RewriteToolOutput>;

  return { definition, clearPendingPlan };
}
