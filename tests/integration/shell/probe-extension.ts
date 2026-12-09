/**
 * SPIKE-03 host probe: a scripted model plus observer-only tool hooks.
 *
 * Loaded by the real Pi host (`pi -e <this file>`). It registers a faux provider
 * (credential-free, no network) whose scripted assistant messages issue tool
 * calls, so the REAL native `bash` tool executes the fixture scripts. The
 * `tool_result` and `tool_execution_end` handlers are observers: they return
 * `undefined` and record the observable shape of each result as one JSON line.
 *
 * Two environment variables configure a run:
 * - `PI_SPIKE_PLAN`: absolute path of the plan JSON (`ProbePlan`).
 * - `PI_SPIKE_OUT`: absolute path of the JSONL observation file.
 */

import { appendFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";

/** Provider, model and api the probe registers; `fauxAssistantMessage` stamps the same values. */
export const PROBE_PROVIDER = "faux";
export const PROBE_MODEL = "faux-1";
export const PROBE_API = "faux";

/** One model-issued call to the native `bash` tool. */
export interface BashProbeCall {
	tool: "bash";
	/** Fixture id carried through every observation of this call. */
	caseId: string;
	/** Tool-call id suffix; defaults to the case id. Distinct calls in one message need distinct ids. */
	callId?: string;
	/** Script handed to the native tool unchanged. */
	command: string;
	/** Native tool `timeout` argument, in seconds. */
	timeout?: number;
}

/** One model-issued call to the built-in `codemode` tool, whose script calls `bash` itself. */
export interface CodemodeProbeCall {
	tool: "codemode";
	caseId: string;
	/** Tool-call id suffix; defaults to the case id. */
	callId?: string;
	/** Raw JavaScript source for `codemode`. */
	code: string;
}

export type ProbeCall = BashProbeCall | CodemodeProbeCall;

/** One assistant message: a single call or a batch of concurrent calls. */
export interface ProbeStep {
	calls: ProbeCall[];
	/** Abort the run from the first `tool_execution_update` of this step (cancellation fixture). */
	abort?: boolean;
}

export interface ProbePlan {
	steps: ProbeStep[];
	/** Text of the final assistant message that ends the run. */
	finalText?: string;
}

/** Inline snippet width for recorded text: enough to prove the delivered bytes, never a dump. */
const SNIPPET_CHARS = 240;

function readPlan(): ProbePlan {
	const planPath = process.env["PI_SPIKE_PLAN"];
	if (!planPath) throw new Error("PI_SPIKE_PLAN is not set");
	const plan = JSON.parse(readFileSync(planPath, "utf8")) as ProbePlan;
	if (!Array.isArray(plan.steps) || plan.steps.length === 0) throw new Error("PI_SPIKE_PLAN has no steps");
	return plan;
}

function outPath(): string {
	const path = process.env["PI_SPIKE_OUT"];
	if (!path) throw new Error("PI_SPIKE_OUT is not set");
	return path;
}

export interface TextSummary {
	/** UTF-16 code units, as JavaScript reports `string.length`. */
	chars: number;
	/** UTF-8 bytes, as the shell actually wrote them. */
	bytes: number;
	lines: number;
	sha256: string;
	head: string;
	tail: string;
}

export function summarizeText(value: string): TextSummary {
	return {
		chars: value.length,
		bytes: Buffer.byteLength(value, "utf8"),
		lines: value.length === 0 ? 0 : value.split("\n").length,
		sha256: createHash("sha256").update(value, "utf8").digest("hex"),
		head: value.slice(0, SNIPPET_CHARS),
		tail: value.length > SNIPPET_CHARS ? value.slice(-SNIPPET_CHARS) : "",
	};
}

function describeContent(content: unknown): Record<string, unknown> {
	if (!Array.isArray(content)) return { present: false, type: typeof content };
	return {
		present: true,
		blockCount: content.length,
		blocks: content.map((block: unknown) => {
			if (typeof block !== "object" || block === null) return { type: typeof block };
			const record = block as Record<string, unknown>;
			const type = String(record["type"]);
			if (type === "text") return { type, text: summarizeText(String(record["text"] ?? "")) };
			return { type, keys: Object.keys(record).sort() };
		}),
	};
}

function stringOrUndefined(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

const TRUNCATION_FIELDS = [
	"truncated",
	"truncatedBy",
	"totalLines",
	"totalBytes",
	"outputLines",
	"outputBytes",
	"lastLinePartial",
	"firstLineExceedsLimit",
	"maxLines",
	"maxBytes",
] as const;

function describeTruncation(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const record = value as Record<string, unknown>;
	const result: Record<string, unknown> = {};
	for (const key of TRUNCATION_FIELDS) {
		if (key in record) result[key] = record[key];
	}
	return result;
}

function describeDetails(details: unknown): Record<string, unknown> {
	if (details === undefined) return { present: false };
	if (typeof details !== "object" || details === null) return { present: true, type: typeof details };
	const record = details as Record<string, unknown>;
	return {
		present: true,
		keys: Object.keys(record).sort(),
		fullOutputPath: stringOrUndefined(record["fullOutputPath"]),
		fullOutputError: stringOrUndefined(record["fullOutputError"]),
		truncation: describeTruncation(record["truncation"]),
	};
}

function describeStructuredContent(value: unknown): Record<string, unknown> {
	if (value === undefined) return { present: false };
	if (typeof value !== "object" || value === null) return { present: true, type: typeof value };
	const record = value as Record<string, unknown>;
	const output = record["output"];
	return {
		present: true,
		keys: Object.keys(record).sort(),
		exit_code: record["exit_code"] === undefined ? { absent: true } : record["exit_code"],
		truncated: record["truncated"] === undefined ? { absent: true } : record["truncated"],
		wall_time_seconds: record["wall_time_seconds"] === undefined ? { absent: true } : record["wall_time_seconds"],
		full_output_path: stringOrUndefined(record["full_output_path"]),
		full_output_error: stringOrUndefined(record["full_output_error"]),
		output: typeof output === "string" ? summarizeText(output) : { present: output !== undefined, type: typeof output },
	};
}

/** A tool result as both hooks expose it, normalized to the fields an adapter could consume. */
function describeResult(result: Record<string, unknown> | undefined): Record<string, unknown> {
	return {
		resultKeys: result === undefined ? undefined : Object.keys(result).sort(),
		content: describeContent(result?.["content"]),
		details: describeDetails(result?.["details"]),
		structuredContent: describeStructuredContent(result?.["structuredContent"]),
		/** `isError` on the result object itself; the events carry their own copy. */
		resultIsError: result?.["isError"],
	};
}

export default function probeExtension(pi: ExtensionAPI): void {
	const plan = readPlan();
	const target = outPath();
	const record = (line: Record<string, unknown>): void => {
		appendFileSync(target, `${JSON.stringify({ at: Date.now(), ...line })}\n`);
	};

	const caseOfCallId = new Map<string, string>();
	const abortingSteps = new Set<string>();
	for (const step of plan.steps) {
		for (const call of step.calls) {
			caseOfCallId.set(`spike-${call.callId ?? call.caseId}`, call.caseId);
			if (step.abort === true) abortingSteps.add(call.caseId);
		}
	}
	let aborted = false;
	/** Nested calls (`<parent>/<n>`) belong to the fixture of the call that made them. */
	const caseIdOf = (toolCallId: string, parentToolCallId?: string): string | undefined =>
		caseOfCallId.get(toolCallId) ?? (parentToolCallId === undefined ? undefined : caseOfCallId.get(parentToolCallId));

	const faux = fauxProvider({ api: PROBE_API, provider: PROBE_PROVIDER });
	pi.registerProvider(faux.provider);

	faux.setResponses([
		...plan.steps.map((step) =>
			fauxAssistantMessage(
				step.calls.map((call) =>
					call.tool === "codemode"
						? fauxToolCall("codemode", { code: call.code }, { id: `spike-${call.callId ?? call.caseId}` })
						: fauxToolCall(
								"bash",
								call.timeout === undefined
									? { command: call.command }
									: { command: call.command, timeout: call.timeout },
								{ id: `spike-${call.callId ?? call.caseId}` },
							),
				),
				{ stopReason: "toolUse" },
			),
		),
		fauxAssistantMessage(plan.finalText ?? "probe complete", { stopReason: "stop" }),
	]);

	pi.on("session_start", (_event, ctx) => {
		const tools = pi.getAllTools().map((tool) => ({ name: tool.name, sourceInfo: tool.sourceInfo }));
		record({ event: "session_start", cwd: ctx.cwd, model: ctx.model?.id, provider: ctx.model?.provider, tools });
		return undefined;
	});

	pi.on("tool_execution_start", (event) => {
		record({
			event: "tool_execution_start",
			caseId: caseIdOf(event.toolCallId, event.parentToolCallId),
			toolCallId: event.toolCallId,
			toolName: event.toolName,
			args: event.args,
			parentToolCallId: event.parentToolCallId,
		});
		return undefined;
	});

	pi.on("tool_execution_update", (event, ctx) => {
		const caseId = caseIdOf(event.toolCallId, event.parentToolCallId);
		const partial = describeResult(event.partialResult as Record<string, unknown> | undefined);
		record({ event: "tool_execution_update", caseId, toolCallId: event.toolCallId, partialResult: partial });
		// The first update precedes the spawn; aborting there proves nothing about cancellation.
		// Abort from the first update that carries output, so the command is provably mid-flight.
		const blocks = (partial["content"] as { blocks?: { text?: TextSummary }[] } | undefined)?.blocks ?? [];
		const started = blocks.some((block) => (block.text?.chars ?? 0) > 0);
		if (caseId !== undefined && abortingSteps.has(caseId) && started && !aborted) {
			aborted = true;
			record({ event: "abort_requested", caseId, toolCallId: event.toolCallId });
			ctx.abort();
		}
		return undefined;
	});

	pi.on("tool_result", (event) => {
		record({
			event: "tool_result",
			caseId: caseIdOf(event.toolCallId, event.parentToolCallId),
			toolCallId: event.toolCallId,
			toolName: event.toolName,
			input: event.input,
			isError: event.isError,
			parentToolCallId: event.parentToolCallId,
			...describeResult({
				content: event.content,
				details: event.details,
				structuredContent: event.structuredContent,
				isError: event.isError,
			}),
		});
		return undefined;
	});

	pi.on("tool_execution_end", (event) => {
		record({
			event: "tool_execution_end",
			caseId: caseIdOf(event.toolCallId, event.parentToolCallId),
			toolCallId: event.toolCallId,
			toolName: event.toolName,
			isError: event.isError,
			durationMs: event.durationMs,
			parentToolCallId: event.parentToolCallId,
			...describeResult(event.result as Record<string, unknown> | undefined),
		});
		return undefined;
	});

	pi.on("session_shutdown", () => {
		record({ event: "session_shutdown" });
		return undefined;
	});
}
